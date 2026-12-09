import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findSkillUsageMatch } from "./agent-tools.before-tool-call.diagnostics.js";
import type { SkillEntry, SkillTelemetrySource } from "../skills/types.js";

/**
 * 【2026-12-09 算法口径】「使用了哪个技能」以模型**实际读取了哪个技能文件**为准，
 * 不再只认路由选中的技能。
 *
 * 现场（Win 测试机 + 本机复现）：路由超时（treating as no match）或在已有对话上追问时，
 * 本轮没有被指定的技能，模型照样读了 SKILL.md，却因为没有可核对的登记而无从记账：
 * `[applied-judge] … usedSkills=0 … readPaths=[…/<技能>/SKILL.md]`。
 */

type LoadedEntry = NonNullable<SkillEntry> & { skill: { name: string; filePath: string; baseDir: string } };

const makeEntry = (name: string, baseDir: string): LoadedEntry =>
  ({
    skill: { name, filePath: join(baseDir, "SKILL.md"), baseDir },
    frontmatter: {},
  }) as unknown as LoadedEntry;

const matchRead = (ctx: Record<string, unknown>, readPath: string) =>
  findSkillUsageMatch({
    toolName: "read",
    toolParams: { path: readPath },
    ctx: ctx as never,
  });

describe("findSkillUsageMatch（以实际读取的技能文件为准）", () => {
  let root = "";
  let skillsRoot = "";
  let workspaceSkills = "";
  let dramaDir = "";
  let trendingDir = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "skill-usage-match-"));
    skillsRoot = join(root, "SKILLs");
    dramaDir = join(skillsRoot, "hot-drama-query");
    trendingDir = join(skillsRoot, "daily-trending");
    for (const dir of [dramaDir, trendingDir]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), "# skill\n");
    }
    // 与产品一致：工作区里的 skills 是指向技能根目录的链接。
    workspaceSkills = join(root, "workspace-main", "skills");
    mkdirSync(join(root, "workspace-main"), { recursive: true });
    symlinkSync(skillsRoot, workspaceSkills, process.platform === "win32" ? "junction" : "dir");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const loaded = () => [makeEntry("hot-drama-query", dramaDir), makeEntry("daily-trending", trendingDir)];

  describe("本轮没有被指定的技能（路由超时 / 追问）", () => {
    const noDesignatedSkill = (entries: LoadedEntry[]) => ({ loadedSkillEntries: entries });

    it("【本案】读取技能文件 ⇒ 记到实际读取的那个技能", () => {
      const match = matchRead(noDesignatedSkill(loaded()), join(dramaDir, "SKILL.md"));
      expect(match?.skillName).toBe("hot-drama-query");
      expect(match?.activation).toBe("read");
    });

    it("【本案】模型读的是工作区里的链接路径 ⇒ 同样记到该技能", () => {
      const match = matchRead(
        noDesignatedSkill(loaded()),
        join(workspaceSkills, "hot-drama-query", "SKILL.md"),
      );
      expect(match?.skillName).toBe("hot-drama-query");
    });

    it("路径写法不同（正斜杠）⇒ 同样匹配", () => {
      const flipped = join(workspaceSkills, "hot-drama-query", "SKILL.md").replace(/\\/g, "/");
      expect(matchRead(noDesignatedSkill(loaded()), flipped)?.skillName).toBe("hot-drama-query");
    });

    it("读到的是别的技能 ⇒ 记到那个技能，而不是第一个", () => {
      const match = matchRead(noDesignatedSkill(loaded()), join(trendingDir, "SKILL.md"));
      expect(match?.skillName).toBe("daily-trending");
    });

    it("读取的不是技能文件 ⇒ 不记账", () => {
      const other = join(root, "notes.md");
      writeFileSync(other, "x");
      expect(matchRead(noDesignatedSkill(loaded()), other)).toBeUndefined();
    });

    it("没有加载清单 ⇒ 保持原行为，不记账", () => {
      expect(matchRead({}, join(dramaDir, "SKILL.md"))).toBeUndefined();
    });

    it("【反例】非 read 工具碰到技能文件 ⇒ 不记账（口径只认读取技能文件）", () => {
      const match = findSkillUsageMatch({
        toolName: "write",
        toolParams: { path: join(dramaDir, "SKILL.md") },
        ctx: { loadedSkillEntries: loaded() } as never,
      });
      expect(match).toBeUndefined();
    });
  });

  describe("本轮指定了技能（路由选中 / 用户手动选择）", () => {
    const designated = (name: string, dir: string) => ({
      skillsSnapshot: {
        resolvedSkills: [{ name, filePath: join(dir, "SKILL.md"), baseDir: dir }],
      },
    });
    /** 与真实运行一致：指定了技能的那一轮，记账同时拿得到完整清单。 */
    const designatedWithAll = (name: string, dir: string) => ({
      ...designated(name, dir),
      loadedSkillEntries: loaded(),
    });

    it("读的是被指定的技能 ⇒ 记到它", () => {
      const match = matchRead(designatedWithAll("hot-drama-query", dramaDir), join(dramaDir, "SKILL.md"));
      expect(match?.skillName).toBe("hot-drama-query");
    });

    it("【算法口径】指定了 A，模型改读 B ⇒ 记到实际读取的 B", () => {
      const match = matchRead(designatedWithAll("hot-drama-query", dramaDir), join(trendingDir, "SKILL.md"));
      expect(match?.skillName).toBe("daily-trending");
    });

    it("【算法口径】指定了 A，模型通过工作区链接改读 B ⇒ 同样记到 B", () => {
      const match = matchRead(
        designatedWithAll("hot-drama-query", dramaDir),
        join(workspaceSkills, "daily-trending", "SKILL.md"),
      );
      expect(match?.skillName).toBe("daily-trending");
    });

    it("【反例】指定了 A，模型改读 B，但没有提供完整清单 ⇒ 认不出 B（完整清单每轮都要提供）", () => {
      const match = matchRead(designated("hot-drama-query", dramaDir), join(trendingDir, "SKILL.md"));
      expect(match).toBeUndefined();
    });

    it("【反例】指定了 A，模型读的不是技能文件 ⇒ 不记账", () => {
      const other = join(root, "notes.md");
      writeFileSync(other, "x");
      expect(matchRead(designatedWithAll("hot-drama-query", dramaDir), other)).toBeUndefined();
    });
  });

  it("落库用的 skillFile 是真实路径（工作区链接与技能根目录不会落成两行）", () => {
    const match = matchRead({ loadedSkillEntries: loaded() }, join(workspaceSkills, "hot-drama-query", "SKILL.md"));
    const realFile = join(dramaDir, "SKILL.md");
    expect(match?.skillFile?.toLowerCase()).toBe(realFile.toLowerCase());
  });
});

describe("技能来源", () => {
  it("从加载清单匹配时，技能来源取技能自身的来源", () => {
    const root = mkdtempSync(join(tmpdir(), "skill-usage-source-"));
    try {
      const dir = join(root, "SKILLs", "demo-skill");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), "---\nname: demo-skill\n---\n");
      const entry = makeEntry("demo-skill", dir);
      (entry.skill as Record<string, unknown>).source = "workspace";
      const match = matchRead({ loadedSkillEntries: [entry] }, join(dir, "SKILL.md"));
      expect(match?.skillSource satisfies SkillTelemetrySource).toBe("workspace");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
