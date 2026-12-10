// Embedded run entry integration tests cover persisted runtime skill entries.
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempDirTracker } from "../../../test/helpers/temp-dir.js";
import type { OpenClawConfig } from "../../config/config.js";
import { resolveSkillsPrompt } from "../loading/workspace-skill-prompt.js";
import { writeSkill } from "../test-support/e2e-test-helpers.js";
import { writePluginWithSkill } from "../test-support/skill-plugin-fixtures.test-support.js";
import { resolveEmbeddedRunSkillEntries } from "./embedded-run-entries.js";
import { resolveReusableWorkspaceSkillSnapshot } from "./session-snapshot.js";

const tempDirs = createTempDirTracker();
const originalBundledDir = process.env.OPENCLAW_BUNDLED_PLUGINS_DIR;

function restoreBundledPluginsDir() {
  if (originalBundledDir === undefined) {
    delete process.env.OPENCLAW_BUNDLED_PLUGINS_DIR;
    return;
  }
  process.env.OPENCLAW_BUNDLED_PLUGINS_DIR = originalBundledDir;
}

async function setupBundledDiffsPlugin() {
  const bundledPluginsDir = tempDirs.make("openclaw-bundled-");
  const workspaceDir = tempDirs.make("openclaw-workspace-");
  const pluginRoot = path.join(bundledPluginsDir, "diffs");

  await writePluginWithSkill({
    pluginRoot,
    pluginId: "diffs",
    skillId: "diffs",
    skillDescription: "runtime integration test",
  });

  return { bundledPluginsDir, workspaceDir };
}

async function resolveBundledDiffsSkillEntries(config?: OpenClawConfig) {
  const { bundledPluginsDir, workspaceDir } = await setupBundledDiffsPlugin();
  process.env.OPENCLAW_BUNDLED_PLUGINS_DIR = bundledPluginsDir;

  return resolveEmbeddedRunSkillEntries({ workspaceDir, ...(config ? { config } : {}) });
}

afterEach(() => {
  restoreBundledPluginsDir();
  tempDirs.cleanup();
});

describe("resolveEmbeddedRunSkillEntries (integration)", () => {
  it("matches snapshot skill roots when a snapshot-less run uses a different execution directory", async () => {
    const agentWorkspaceDir = tempDirs.make("openclaw-agent-workspace-");
    const executionWorkspaceDir = tempDirs.make("openclaw-execution-workspace-");
    const executionSkillsDir = path.join(executionWorkspaceDir, "skills");
    for (const [workspaceDir, name, description] of [
      [agentWorkspaceDir, "fallback-agent", "Agent only"],
      [agentWorkspaceDir, "fallback-shared", "Agent wins"],
      [executionWorkspaceDir, "fallback-execution", "Execution only"],
      [executionWorkspaceDir, "fallback-shared", "Execution loses"],
    ] as const) {
      await writeSkill({
        dir: path.join(workspaceDir, "skills", name),
        name,
        description,
      });
    }
    const skillNames = ["fallback-agent", "fallback-shared", "fallback-execution"];
    const snapshot = resolveReusableWorkspaceSkillSnapshot({
      workspaceDir: agentWorkspaceDir,
      executionSkillsDir,
      config: {},
      skillFilter: skillNames,
      watch: false,
      snapshotVersion: 1,
    }).snapshot;

    const fallback = resolveEmbeddedRunSkillEntries({
      workspaceDir: agentWorkspaceDir,
      executionSkillsDir,
      config: {},
    });
    const fallbackSkills = fallback.skillEntries.filter((entry) =>
      skillNames.includes(entry.skill.name),
    );

    expect(fallbackSkills.map((entry) => entry.skill.name)).toEqual(
      snapshot.skills.map((skill) => skill.name),
    );
    expect(
      fallbackSkills.find((entry) => entry.skill.name === "fallback-shared")?.skill,
    ).toMatchObject({
      description: "Agent wins",
      filePath: path.join(agentWorkspaceDir, "skills", "fallback-shared", "SKILL.md"),
    });
  });

  it("keeps agent skills ahead of execution skills in a constrained fallback prompt", async () => {
    const agentWorkspaceDir = tempDirs.make("openclaw-agent-workspace-");
    const executionWorkspaceDir = tempDirs.make("openclaw-execution-workspace-");
    const executionSkillsDir = path.join(executionWorkspaceDir, "skills");
    const agentSkillName = "z-agent-priority";
    const executionSkillName = "a-execution-priority";
    await writeSkill({
      dir: path.join(agentWorkspaceDir, "skills", agentSkillName),
      name: agentSkillName,
      description: "Agent priority",
    });
    await writeSkill({
      dir: path.join(executionSkillsDir, executionSkillName),
      name: executionSkillName,
      description: "Execution priority",
    });
    const config: OpenClawConfig = { skills: { limits: { maxSkillsInPrompt: 1 } } };
    const snapshotPrompt = resolveReusableWorkspaceSkillSnapshot({
      workspaceDir: agentWorkspaceDir,
      executionSkillsDir,
      config,
      skillFilter: [agentSkillName, executionSkillName],
      watch: false,
      snapshotVersion: 1,
    }).snapshot.prompt;
    const fallback = resolveEmbeddedRunSkillEntries({
      workspaceDir: agentWorkspaceDir,
      executionSkillsDir,
      config,
      workspaceOnly: true,
    });
    const fallbackPrompt = resolveSkillsPrompt({
      entries: fallback.skillEntries,
      workspaceDir: agentWorkspaceDir,
      config,
      preserveEntryOrder: fallback.preserveEntryOrder,
    });

    expect(fallbackPrompt).toBe(snapshotPrompt);
    expect(fallbackPrompt).toContain(agentSkillName);
    expect(fallbackPrompt).not.toContain(executionSkillName);
  });

  it("loads bundled diffs skill when explicitly enabled in config", async () => {
    const config: OpenClawConfig = {
      plugins: {
        entries: {
          diffs: { enabled: true },
        },
      },
    };

    const result = await resolveBundledDiffsSkillEntries(config);

    expect(result.shouldLoadSkillEntries).toBe(true);
    expect(result.skillEntries.map((entry) => entry.skill.name)).toContain("diffs");
  });

  it("skips bundled diffs skill when config is missing", async () => {
    const result = await resolveBundledDiffsSkillEntries();

    expect(result.shouldLoadSkillEntries).toBe(true);
    expect(result.skillEntries.map((entry) => entry.skill.name)).not.toContain("diffs");
  });

  /**
   * 【2026-12-09 算法口径】「使用了哪个技能」以模型实际读取的技能文件为准。
   * 记账需要一份**不带过滤**的完整清单：本轮指定了 A、模型却改读 B 时要能认出 B。
   */
  it("keeps every workspace skill in the unfiltered list when the run designates one skill", async () => {
    const workspaceDir = tempDirs.make("openclaw-designated-");
    for (const [name, description] of [
      ["designated-a", "Designated skill"],
      ["other-b", "Skill the model may switch to"],
    ] as const) {
      await writeSkill({
        dir: path.join(workspaceDir, "skills", name),
        name,
        description,
      });
    }

    const result = resolveEmbeddedRunSkillEntries({
      workspaceDir,
      config: {},
      skillsSnapshot: {
        resolvedSkills: [
          {
            name: "designated-a",
            filePath: path.join(workspaceDir, "skills", "designated-a", "SKILL.md"),
            baseDir: path.join(workspaceDir, "skills", "designated-a"),
          },
        ],
        skillFilter: ["designated-a"],
      } as never,
    });

    // 指定了技能 ⇒ 引擎依旧不为提示词加载全集（原有行为不变）
    expect(result.shouldLoadSkillEntries).toBe(false);
    expect(result.skillEntries).toEqual([]);
    // 但记账用的不过滤清单必须包含全部工作区技能
    const unfiltered = result.loadAllSkillEntries().map((entry) => entry.skill.name);
    expect(unfiltered).toContain("designated-a");
    expect(unfiltered).toContain("other-b");
    // 重复调用返回同一份，不重新加载
    expect(result.loadAllSkillEntries()).toBe(result.loadAllSkillEntries());
  });

  it("does not load the unfiltered list until it is asked for", async () => {
    const workspaceDir = tempDirs.make("openclaw-lazy-");
    await writeSkill({
      dir: path.join(workspaceDir, "skills", "lazy-skill"),
      name: "lazy-skill",
      description: "Lazy",
    });

    const result = resolveEmbeddedRunSkillEntries({ workspaceDir, config: {} });

    // 构造返回值时不触发不过滤清单的加载（避免每轮多一次扫描）
    expect(result.loadAllSkillEntries().map((entry) => entry.skill.name)).toContain("lazy-skill");
  });
});
