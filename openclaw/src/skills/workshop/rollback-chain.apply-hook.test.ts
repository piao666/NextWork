import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openOpenClawStateDatabase } from "../../state/openclaw-state-db.js";
import { resolveOpenClawStateSqlitePath } from "../../state/openclaw-state-db.paths.js";
import { createTrackedTempDirs } from "../../test-utils/tracked-temp-dirs.js";
import { writeSkill } from "../test-support/e2e-test-helpers.js";
import { applySkillProposal, listSkillProposals, proposeUpdateSkill } from "./service.js";
import { listRollbackChain, readActiveRollbackChainEntry } from "./rollback-chain.js";

/**
 * 1118 自进化 S4 C1 收口：apply 流程接入多级回退链。
 * 验证真实 apply（update 型提案）会往 skill_workshop_rollback_chain 追加
 * 带内容快照的链记录；同提案幂等、多提案链按 sequence 递增。
 */
const tempDirs = createTrackedTempDirs();
const stateDirs = createTrackedTempDirs();
let testEnv: NodeJS.ProcessEnv;
let stateDir = "";

beforeAll(async () => {
  stateDir = await stateDirs.make("openclaw-rollback-apply-hook-state-");
  testEnv = {
    ...process.env,
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_CONFIG_PATH: path.join(stateDir, "openclaw.json"),
    OPENCLAW_AGENT_DIR: undefined,
  };
  await listSkillProposals({ env: testEnv });
});

beforeEach(async () => {
  const database = openOpenClawStateDatabase({ env: testEnv });
  database.db.exec(`
    DELETE FROM skill_workshop_proposal_events;
    DELETE FROM skill_workshop_proposal_rollbacks;
    DELETE FROM skill_workshop_rollback_chain;
    DELETE FROM skill_workshop_proposals;
  `);
  await fs.rm(path.join(stateDir, "skill-workshop"), { recursive: true, force: true });
});

afterEach(async () => {
  await tempDirs.cleanup();
});

afterAll(async () => {
  const { closeOpenClawStateDatabaseByPath } = await import("../../state/openclaw-state-db.js");
  closeOpenClawStateDatabaseByPath(resolveOpenClawStateSqlitePath(testEnv));
  await stateDirs.cleanup();
});

describe("apply → rollback chain integration", () => {
  /**
   * 1127 根因回归：复刻测试机的真实局面 —— 链表**根本不存在**。
   *
   * 修复前：apply 走到 appendRollbackChainEntry，见表不存在静默 return null，
   * 采纳「成功」但一条链记录都没留下，之后永远回退不了（上线以来所有已采纳
   * 提案都中招）。既有用例发现不了，因为测试环境由全局 schema 预建了全表。
   *
   * 这里先 DROP 链表再走完整的 propose → apply，断言链记录被写进去 —— 这是
   * 「今后新采纳的提案能不能回退」的直接保障。
   */
  it("链表不存在时 apply 仍能写入链记录（真实建表路径）", async () => {
    const database = openOpenClawStateDatabase({ env: testEnv });
    database.db.exec("DROP TABLE IF EXISTS skill_workshop_rollback_chain;");
    const exists = (): boolean =>
      Boolean(
        database.db
          .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?")
          .get("skill_workshop_rollback_chain"),
      );
    expect(exists()).toBe(false);

    const workspaceDir = await tempDirs.make("openclaw-rollback-apply-hook-real-");
    const skillDir = path.join(workspaceDir, "skills", "chain-skill");
    await writeSkill({
      dir: skillDir,
      name: "chain-skill",
      description: "test skill",
      body: "v1 body\n",
    });
    const skillFile = path.join(skillDir, "SKILL.md");

    const proposal = await proposeUpdateSkill({
      workspaceDir,
      env: testEnv,
      skillName: "chain-skill",
      content: "---\nname: chain-skill\ndescription: test skill\n---\n\nv2 body\n",
    });
    await applySkillProposal({
      workspaceDir,
      env: testEnv,
      proposalId: proposal.record.id,
      eventActor: { type: "gateway" },
    });

    expect(exists()).toBe(true);
    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testEnv });
    expect(chain).toHaveLength(1);
    expect(chain[0]?.proposalId).toBe(proposal.record.id);
    expect(chain[0]?.previousContent).toContain("v1 body");
  });

  it("applies an update and appends a chain entry with the pre-apply snapshot", async () => {
    const workspaceDir = await tempDirs.make("openclaw-rollback-apply-hook-");
    const skillDir = path.join(workspaceDir, "skills", "chain-skill");
    await writeSkill({
      dir: skillDir,
      name: "chain-skill",
      description: "test skill",
      body: "v1 body\n",
    });
    const skillFile = path.join(skillDir, "SKILL.md");

    const proposal = await proposeUpdateSkill({
      workspaceDir,
      env: testEnv,
      skillName: "chain-skill",
      content: "---\nname: chain-skill\ndescription: test skill\n---\n\nv2 body\n",
    });
    await applySkillProposal({
      workspaceDir,
      env: testEnv,
      proposalId: proposal.record.id,
      eventActor: { type: "gateway" },
    });

    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testEnv });
    expect(chain).toHaveLength(1);
    expect(chain[0]?.proposalId).toBe(proposal.record.id);
    // 快照 = apply 之前磁盘内容（frontmatter 保留）。
    expect(chain[0]?.previousContent).toContain("v1 body");
    expect(chain[0]?.sequence).toBe(1);
    expect(chain[0]?.rolledBackAt).toBeNull();
  });

  it("appends one entry per apply (multi-proposal chain grows by sequence)", async () => {
    const workspaceDir = await tempDirs.make("openclaw-rollback-apply-hook-");
    const skillDir = path.join(workspaceDir, "skills", "chain-skill");
    await writeSkill({
      dir: skillDir,
      name: "chain-skill",
      description: "test skill",
      body: "v1 body\n",
    });
    const skillFile = path.join(skillDir, "SKILL.md");

    const first = await proposeUpdateSkill({
      workspaceDir,
      env: testEnv,
      skillName: "chain-skill",
      content: "---\nname: chain-skill\ndescription: test skill\n---\n\nv2 body\n",
    });
    await applySkillProposal({
      workspaceDir,
      env: testEnv,
      proposalId: first.record.id,
      eventActor: { type: "gateway" },
    });
    const second = await proposeUpdateSkill({
      workspaceDir,
      env: testEnv,
      skillName: "chain-skill",
      content: "---\nname: chain-skill\ndescription: test skill\n---\n\nv3 body\n",
    });
    await applySkillProposal({
      workspaceDir,
      env: testEnv,
      proposalId: second.record.id,
      eventActor: { type: "gateway" },
    });

    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testEnv });
    expect(chain.map((entry) => entry.sequence)).toEqual([1, 2]);
    expect(chain[1]?.previousContent).toContain("v2 body");
    expect(
      readActiveRollbackChainEntry({ targetSkillFile: skillFile }, { env: testEnv })?.sequence,
    ).toBe(2);
  });
});

describe("market merge baseline (1118 算法口径 Q1)", () => {
  it("融合基线走 propose+apply → 产生 seq=1 快照（previousContent = 融合前磁盘内容）", async () => {
    const workspaceDir = await tempDirs.make("openclaw-merge-baseline-");
    const skillDir = path.join(workspaceDir, "skills", "market-skill");
    await writeSkill({
      dir: skillDir,
      name: "market-skill",
      description: "test skill",
      body: "本地自进化改进 v1\n",
    });
    const skillFile = path.join(skillDir, "SKILL.md");

    // 模拟网关 mergeMarket handler 的基线落地：proposeUpdateSkill(融合后内容)
    // + applySkillProposal —— apply 内部自动追加回退链。
    const { proposeUpdateSkill, applySkillProposal } = await import("./service.js");
    const baseline = await proposeUpdateSkill({
      workspaceDir,
      env: testEnv,
      skillName: "market-skill",
      content: "---\nname: market-skill\ndescription: test skill\n---\n\n市场版 + 本地改进融合结果\n",
      description: "marketplace-merge: 市场版本与本地改进的融合基线",
    });
    await applySkillProposal({
      workspaceDir,
      env: testEnv,
      proposalId: baseline.record.id,
      expectedRevisionHash: baseline.revisionHash,
      eventActor: { type: "gateway" },
    });

    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testEnv });
    expect(chain).toHaveLength(1);
    // 快照 = 融合前的磁盘内容（含本地自进化改进）——「最底线可回退」。
    expect(chain[0]?.previousContent).toContain("本地自进化改进 v1");
    // 磁盘已是融合基线。
    expect(await fs.readFile(skillFile, "utf8")).toContain("融合结果");
  });
});
