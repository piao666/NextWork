import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeOpenClawStateDatabaseForTest,
  openOpenClawStateDatabase,
} from "../../state/openclaw-state-db.js";
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../test-utils/openclaw-test-state.js";
import {
  appendRollbackChainEntry,
  buildRollbackChainSummary,
  clearAppliedVerdictsForSkill,
  listRollbackChain,
  readActiveRollbackChainEntry,
  rollbackSkillVersion,
  ROLLBACK_CHAIN_MAX_AGE_MS,
} from "./rollback-chain.js";
import type { SkillProposalRecord } from "./types.js";

let testState: OpenClawTestState;

beforeEach(async () => {
  testState = await createOpenClawTestState({
    layout: "workspace",
    prefix: "openclaw-rollback-chain-",
  });
});

afterEach(async () => {
  closeOpenClawStateDatabaseForTest();
  await testState.cleanup();
});

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * 链表的 `proposal_id` 有外键指向 `skill_workshop_proposals`（算法 DDL 原文），
 * 所以每条链记录都要先有对应的提案行。测试里统一走这个 helper 造。
 * proposedVersion / appliedAt 供 1125 回退口径（版本标签 + 撤销语义）断言用。
 */
function seedProposalRow(
  skillFile: string,
  proposalId: string,
  overrides: { proposedVersion?: string; appliedAt?: string } = {},
): SkillProposalRecord {
  const skillDir = path.dirname(skillFile);
  const now = new Date().toISOString();
  // proposedVersion 必给默认值：markAppliedProposalStaleAfterRollback 落事件时
  // skill_workshop_proposal_events.proposed_version 是 NOT NULL 列（生产 record
  // 该字段必有；测试种子此前漏了）。
  const record = {
    schema: "openclaw.skill-workshop.proposal.v1",
    id: proposalId,
    kind: "update",
    status: "applied",
    title: "daily-brief",
    description: "每日简报",
    createdAt: now,
    updatedAt: now,
    proposedVersion: overrides.proposedVersion ?? "v1",
    draftHash: "hash",
    draftFile: "PROPOSAL.md",
    ...(overrides.appliedAt ? { appliedAt: overrides.appliedAt } : {}),
    target: {
      skillName: "daily-brief",
      skillKey: "daily-brief",
      skillDir,
      skillFile,
    },
    scan: {},
  };
  const database = openOpenClawStateDatabase({ env: testState.env });
  database.db
    .prepare(
      `INSERT INTO skill_workshop_proposals (
        proposal_id, record_json, workspace_dir, kind, status,
        created_at, updated_at, draft_hash, applied_at
      ) VALUES (?, ?, ?, 'update', 'applied', ?, ?, 'hash', ?)`,
    )
    .run(proposalId, JSON.stringify(record), path.dirname(skillDir), now, now, overrides.appliedAt ?? null);
  return record as unknown as SkillProposalRecord;
}

function makeProposal(skillFile: string): SkillProposalRecord {
  return seedProposalRow(skillFile, "daily-brief-20261118-abc123");
}

async function writeSkill(workspaceDir: string, name: string, body: string): Promise<string> {
  const skillDir = path.join(workspaceDir, "skills", name);
  await fs.mkdir(skillDir, { recursive: true });
  const skillFile = path.join(skillDir, "SKILL.md");
  await fs.writeFile(skillFile, body, "utf8");
  return skillFile;
}

const symlinkPolicy = { allowWrites: false, allowedTargetRealPaths: [] as string[] };

describe("appendRollbackChainEntry", () => {
  it("按 MAX(sequence)+1 追加，形成完整链", async () => {
    const skillFile = path.join(testState.path("skills", "daily-brief"), "SKILL.md");
    seedProposalRow(skillFile, "daily-brief-p1");
    seedProposalRow(skillFile, "daily-brief-p2");
    const first = await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p1", previousContent: "v1" },
      { env: testState.env },
    );
    const second = await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p2", previousContent: "v2" },
      { env: testState.env },
    );
    expect(first?.sequence).toBe(1);
    expect(second?.sequence).toBe(2);
    expect(listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env })).toHaveLength(
      2,
    );
  });

  it("幂等：同一提案重复追加不产生新行", async () => {
    const skillFile = path.join(testState.path("skills", "daily-brief"), "SKILL.md");
    seedProposalRow(skillFile, "daily-brief-p1");
    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p1", previousContent: "v1" },
      { env: testState.env },
    );
    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p1", previousContent: "v1" },
      { env: testState.env },
    );
    expect(listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env })).toHaveLength(
      1,
    );
  });
});

describe("readActiveRollbackChainEntry", () => {
  it("返回 rolled_back_at 为 NULL 里 sequence 最大的", async () => {
    const skillFile = path.join(testState.path("skills", "daily-brief"), "SKILL.md");
    seedProposalRow(skillFile, "daily-brief-p1");
    seedProposalRow(skillFile, "daily-brief-p2");
    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p1", previousContent: "v1" },
      { env: testState.env },
    );
    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p2", previousContent: "v2" },
      { env: testState.env },
    );
    const active = readActiveRollbackChainEntry(
      { targetSkillFile: skillFile },
      { env: testState.env },
    );
    expect(active?.sequence).toBe(2);
  });
});

describe("rollbackSkillVersion", () => {
  it("写回上一版内容并标记 rolled_back_at", async () => {
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const skillFile = await writeSkill(workspaceDir, "daily-brief", "# 当前版本\n");
    const proposal = makeProposal(skillFile);
    seedProposalRow(skillFile, "daily-brief-p1");
    seedProposalRow(skillFile, "daily-brief-p2");

    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p1", previousContent: "# 最初版本\n" },
      { env: testState.env },
    );
    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p2", previousContent: "# 上一版本\n" },
      { env: testState.env },
    );

    const outcome = await rollbackSkillVersion({
      workspaceDir,
      targetSkillFile: skillFile,
      proposal,
      symlinkPolicy,
      env: testState.env,
    });
    expect(outcome.status).toBe("ok");
    if (outcome.status === "ok") {
      // 恢复的是活跃版本（seq 2）自己的 previous_content = "# 上一版本"。
      expect(outcome.restoredSequence).toBe(2);
    }

    // 磁盘内容已回到「上一版本」。
    expect(await fs.readFile(skillFile, "utf8")).toContain("# 上一版本");

    // 链尾已标记回退，活跃版本变成 seq 1。
    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env });
    expect(chain[1]?.rolledBackAt).not.toBeNull();
    expect(
      readActiveRollbackChainEntry({ targetSkillFile: skillFile }, { env: testState.env })
        ?.sequence,
    ).toBe(1);
  });

  it("链为空时跳过", async () => {
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const skillFile = await writeSkill(workspaceDir, "daily-brief", "# 当前版本\n");

    const outcome = await rollbackSkillVersion({
      workspaceDir,
      targetSkillFile: skillFile,
      proposal: makeProposal(skillFile),
      symlinkPolicy,
      env: testState.env,
    });
    expect(outcome.status).toBe("skipped");
  });

  it("超过 30 天窗口时跳过（按 applied_at 判）", async () => {
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const skillFile = await writeSkill(workspaceDir, "daily-brief", "# 当前版本\n");
    const oldAppliedAt = new Date(Date.now() - ROLLBACK_CHAIN_MAX_AGE_MS - DAY_MS).toISOString();
    seedProposalRow(skillFile, "daily-brief-p1");
    seedProposalRow(skillFile, "daily-brief-p2");

    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p1", previousContent: "# 最初版本\n" },
      { env: testState.env },
    );
    await appendRollbackChainEntry(
      {
        targetSkillFile: skillFile,
        proposalId: "daily-brief-p2",
        previousContent: "# 上一版本\n",
        appliedAt: oldAppliedAt,
      },
      { env: testState.env },
    );

    const outcome = await rollbackSkillVersion({
      workspaceDir,
      targetSkillFile: skillFile,
      proposal: makeProposal(skillFile),
      symlinkPolicy,
      env: testState.env,
    });
    expect(outcome.status).toBe("skipped");
    if (outcome.status === "skipped") {
      expect(outcome.reason).toContain("30-day");
    }
    // 磁盘未变。
    expect(await fs.readFile(skillFile, "utf8")).toContain("# 当前版本");
  });

  // 1125c（产品推翻撤销线）：previousContent 为 null = create 首次应用 ——
  // 维持**原版**行为：skipped「no content snapshot」，磁盘不动、提案状态不变。
  it("create 首次应用无快照：skipped（no content snapshot）", async () => {
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const skillFile = await writeSkill(workspaceDir, "daily-brief", "# 进化新建的技能\n");
    seedProposalRow(skillFile, "daily-brief-p1");
    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p1", previousContent: null },
      { env: testState.env },
    );

    const outcome = await rollbackSkillVersion({
      workspaceDir,
      targetSkillFile: skillFile,
      proposal: makeProposal(skillFile),
      symlinkPolicy,
      env: testState.env,
    });
    expect(outcome.status).toBe("skipped");
    if (outcome.status === "skipped") {
      expect(outcome.reason).toContain("no content snapshot");
    }
    // 磁盘未动、提案状态保持 applied。
    expect(await fs.readFile(skillFile, "utf8")).toContain("# 进化新建的技能");
    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env });
    expect(chain[0]?.rolledBackAt).toBeNull();
    const database = openOpenClawStateDatabase({ env: testState.env });
    const row = database.db
      .prepare("SELECT status FROM skill_workshop_proposals WHERE proposal_id = ?")
      .get("daily-brief-p1") as { status: string } | undefined;
    expect(row?.status).toBe("applied");
  });

  // 1125c（产品推翻撤销线）：首次进化回退 = 正常回退（原版行为）——恢复
  // 进化前内容，不带 revoked / 版本号（链上无更早行 ⇒ 前端弹「已回退到上一版！」）。
  it("首次进化回退：恢复进化前内容，ok 不带版本号", async () => {
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const skillFile = await writeSkill(workspaceDir, "daily-brief", "# 进化后\n");
    seedProposalRow(skillFile, "daily-brief-p1", { proposedVersion: "v1" });
    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p1", previousContent: "# 进化前原始版\n" },
      { env: testState.env },
    );

    const outcome = await rollbackSkillVersion({
      workspaceDir,
      targetSkillFile: skillFile,
      proposal: makeProposal(skillFile),
      symlinkPolicy,
      env: testState.env,
    });
    expect(outcome.status).toBe("ok");
    if (outcome.status === "ok") {
      expect(outcome.restoredVersion).toBeUndefined();
    }
    expect(await fs.readFile(skillFile, "utf8")).toContain("# 进化前原始版");
  });

  // 1125 修复：逐级回退第二跳。此前活跃版本取链尾，第一次回退后链尾已标
  // rolled_back_at，第二次必命中「all versions already rolled back」——
  // V4→V3→V2 的第二跳就断。现在第二跳恢复的是 seq1 的 previousContent。
  it("逐级回退：第二次回退恢复更早一版（不再卡死在链尾）", async () => {
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const skillFile = await writeSkill(workspaceDir, "daily-brief", "# V3\n");
    seedProposalRow(skillFile, "daily-brief-p1", { proposedVersion: "v1" });
    seedProposalRow(skillFile, "daily-brief-p2", { proposedVersion: "v2" });
    seedProposalRow(skillFile, "daily-brief-p3", { proposedVersion: "v3" });

    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p1", previousContent: "# 原始\n" },
      { env: testState.env },
    );
    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p2", previousContent: "# V1\n" },
      { env: testState.env },
    );
    await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "daily-brief-p3", previousContent: "# V2\n" },
      { env: testState.env },
    );

    // 第一跳：V3 → V2（恢复 seq3 的 previousContent），版本标签 = 上一条提案 v2。
    // 点击用的提案记录造一次复用（第二次回退同一条卡也能再点 —— 逐级语义）。
    const clicked = makeProposal(skillFile);
    const first = await rollbackSkillVersion({
      workspaceDir,
      targetSkillFile: skillFile,
      proposal: clicked,
      symlinkPolicy,
      env: testState.env,
    });
    expect(first.status).toBe("ok");
    if (first.status === "ok") {
      expect(first.restoredVersion).toBe("v2");
    }
    expect(await fs.readFile(skillFile, "utf8")).toContain("# V2");

    // 第二跳：V2 → V1（恢复 seq2 的 previousContent），版本标签 = v1。
    const second = await rollbackSkillVersion({
      workspaceDir,
      targetSkillFile: skillFile,
      proposal: clicked,
      symlinkPolicy,
      env: testState.env,
    });
    expect(second.status).toBe("ok");
    if (second.status === "ok") {
      expect(second.restoredVersion).toBe("v1");
    }
    expect(await fs.readFile(skillFile, "utf8")).toContain("# V1");
  });

  // 1127 翻案（原「链空时 skipped，老表有快照也一样」）：
  // 1125c 那条断言的前提是「链是唯一真相，链空 = 没有历史」。但 1127 查明链表
  // 自 11-17 上线起**从未在真实环境被建出来过**（见 store-sqlite-schema.ts 的
  // ensureRollbackChainSchema）—— 所谓「链空」其实是建表遗漏的 bug，旧表里的
  // 快照才是真实存在的历史。修复后 ensure 会把旧表快照回填进链，于是这个
  // 场景（= 测试机的真实局面：已采纳 + 旧表有快照 + 链上没行）回退**成功**，
  // 恢复的正是旧表快照的内容。
  it("链空但老表有快照：回填后回退成功，恢复旧表快照内容", async () => {
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const skillFile = await writeSkill(workspaceDir, "daily-brief", "# 进化后\n");
    seedProposalRow(skillFile, "daily-brief-p1", {
      proposedVersion: "v1",
      appliedAt: new Date(Date.now() - 2 * DAY_MS).toISOString(),
    });
    const clicked = makeProposal(skillFile);
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db
      .prepare(
        `INSERT INTO skill_workshop_proposal_rollbacks (
          proposal_id, written_at, target_skill_file, action, previous_content
        ) VALUES (?, ?, ?, 'update', ?)`,
      )
      .run(clicked.id, new Date().toISOString(), skillFile, "# 上一条提案的产出\n");

    const outcome = await rollbackSkillVersion({
      workspaceDir,
      targetSkillFile: skillFile,
      proposal: clicked,
      symlinkPolicy,
      env: testState.env,
    });
    expect(outcome.status).toBe("ok");
    // 恢复的是旧表快照里的内容，不是凭空造的。
    expect(await fs.readFile(skillFile, "utf8")).toContain("# 上一条提案的产出");
    // 回填出来的链行此刻已被这次回退标记。
    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env });
    expect(chain).toHaveLength(1);
    expect(chain[0]?.proposalId).toBe(clicked.id);
    expect(chain[0]?.rolledBackAt).not.toBeNull();
    // 提案状态保持 applied（回退不改提案状态 —— 1125c 口径）。
    const row = database.db
      .prepare("SELECT status FROM skill_workshop_proposals WHERE proposal_id = ?")
      .get(clicked.id) as { status: string } | undefined;
    expect(row?.status).toBe("applied");
  });

  // 真正的「没有历史」：链空、老表也没快照 —— 仍 skipped（初始版本提示框）。
  it("链空且老表也没有快照：skipped（no rollback chain）", async () => {
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const skillFile = await writeSkill(workspaceDir, "daily-brief", "# 当前版本\n");
    // 只造被点击的提案行（不重复 makeProposal —— 同 id 会撞 UNIQUE）。
    const clicked = seedProposalRow(skillFile, "daily-brief-20261118-abc123");

    const outcome = await rollbackSkillVersion({
      workspaceDir,
      targetSkillFile: skillFile,
      proposal: clicked,
      symlinkPolicy,
      env: testState.env,
    });
    expect(outcome.status).toBe("skipped");
    if (outcome.status === "skipped") {
      expect(outcome.reason).toContain("no rollback chain");
    }
    expect(await fs.readFile(skillFile, "utf8")).toContain("# 当前版本");
  });
});

describe("clearAppliedVerdictsForSkill", () => {
  it("把该技能的 applied 状态清回 NULL，计数归零", async () => {
    const skillFile = path.join(testState.path("skills", "daily-brief"), "SKILL.md");
    const database = openOpenClawStateDatabase({ env: testState.env });
    for (const sessionId of ["s1", "s2"]) {
      database.db
        .prepare(
          `INSERT INTO skill_usage_sessions (
            skill_file, session_id, first_used_at_ms, last_used_at_ms, agent_id, use_count,
            applied_status, evidence, root_session_id, session_key
          ) VALUES (?, ?, 1, 1, 'main', 1, 'confirmed', 'e', 'r', 'k')`,
        )
        .run(skillFile, sessionId);
    }

    expect(clearAppliedVerdictsForSkill(skillFile, { env: testState.env })).toBe(2);
    const rows = database.db
      .prepare("SELECT applied_status, evidence, root_session_id FROM skill_usage_sessions")
      .all() as Array<{
      applied_status: string | null;
      evidence: string | null;
      root_session_id: string | null;
    }>;
    expect(rows.every((row) => row.applied_status === null)).toBe(true);
    expect(rows.every((row) => row.evidence === null)).toBe(true);
    expect(rows.every((row) => row.root_session_id === null)).toBe(true);
  });

  it("缺表时返回 0", () => {
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db.exec("DROP TABLE IF EXISTS skill_usage_sessions");
    expect(
      clearAppliedVerdictsForSkill(path.join(testState.path("skills", "x"), "SKILL.md"), {
        env: testState.env,
      }),
    ).toBe(0);
  });
});

/**
 * 1127/1128 回退链摘要：前端点「回退上一版」前的唯一判据来源。
 *
 * 现场事故一（1127）：渲染层清单做过 dedupeProposals（每技能只留最新一条已采纳
 * 提案），前端据此判断「有没有上一版」时把 v3 漏掉 ⇒ 误判最后一版 ⇒ 绕过确认窗
 * 真把 v4 退了。
 *
 * 现场事故二（1128）：判据曾是「活跃版本前面还有链记录」，比回退函数严。
 * 市场自带技能的首次进化（update 型 v1）链上只有一条、却带着采纳前内容的快照
 * ⇒ 前端认为不能退、不弹窗，引擎认为能退、真退了（pdf）。
 *
 * 产品口径：回退只有两种表现 —— canRollback=true ⇒ 弹确认窗；false ⇒ 弹
 * 「该技能暂无可回退的版本」。所以 canRollback 必须与 rollbackSkillVersion
 * 的闸逐条一致，每条用例都直接断言它。
 */
describe("buildRollbackChainSummary", () => {
  const skillFileOf = () => path.join(testState.path("skills", "docx"), "SKILL.md");
  const DAY_MS = 24 * 60 * 60 * 1_000;

  async function seedChain(
    rows: Array<{ id: string; version: string; previousContent?: string | null; appliedAt?: string }>,
  ): Promise<string> {
    const skillFile = skillFileOf();
    for (const row of rows) {
      seedProposalRow(skillFile, row.id, {
        proposedVersion: row.version,
        ...(row.appliedAt ? { appliedAt: row.appliedAt } : {}),
      });
      await appendRollbackChainEntry(
        {
          targetSkillFile: skillFile,
          proposalId: row.id,
          previousContent: row.previousContent === undefined ? `before-${row.id}` : row.previousContent,
          // appliedAt 必须传到这里：摘要与回退函数读的是**链表**的 applied_at
          // （不是提案表的 applied_at）。
          ...(row.appliedAt ? { appliedAt: row.appliedAt } : {}),
        },
        { env: testState.env },
      );
    }
    return skillFile;
  }

  function markRolledBack(proposalId: string): void {
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db
      .prepare("UPDATE skill_workshop_rollback_chain SET rolled_back_at = ? WHERE proposal_id = ?")
      .run(new Date().toISOString(), proposalId);
  }

  it("两级链都未回退：能退，active=v4、target=v3（弹确认窗 V4.0 → V3.0）", async () => {
    const skillFile = await seedChain([
      { id: "docx-p-v3", version: "v3" },
      { id: "docx-p-v4", version: "v4" },
    ]);
    const summary = buildRollbackChainSummary(skillFile, { env: testState.env });
    expect(summary?.canRollback).toBe(true);
    expect(summary?.entries).toHaveLength(2);
    expect(summary?.active).toMatchObject({ sequence: 2, proposalId: "docx-p-v4", version: "v4" });
    expect(summary?.target).toMatchObject({
      sequence: 1,
      proposalId: "docx-p-v3",
      version: "v3",
      isInitial: false,
    });
    expect(summary?.entries.every((entry) => entry.rolledBackAt === null)).toBe(true);
  });

  it("1128 pdf 现场：链上只有一条、但有快照（市场自带技能的首次进化）⇒ 能退，退回初始版本", async () => {
    // 旧判据在这里返回「没有 previous ⇒ 不能退」，与引擎实际能退不一致。
    const skillFile = await seedChain([{ id: "pdf-p-v1", version: "v1", previousContent: "市场原始内容" }]);
    const summary = buildRollbackChainSummary(skillFile, { env: testState.env });
    expect(summary?.canRollback).toBe(true);
    expect(summary?.active).toMatchObject({ sequence: 1, proposalId: "pdf-p-v1", version: "v1" });
    // 链上没有前一条：退回的是采纳前的初始内容，没有提案版本号。
    expect(summary?.previous).toBeUndefined();
    expect(summary?.target).toMatchObject({ isInitial: true });
    expect(summary?.target?.version).toBeUndefined();
  });

  it("create 首次应用（无快照）：不能退", async () => {
    const skillFile = await seedChain([{ id: "docx-p-v1", version: "v1", previousContent: null }]);
    const summary = buildRollbackChainSummary(skillFile, { env: testState.env });
    expect(summary?.canRollback).toBe(false);
    expect(summary?.active).toMatchObject({ sequence: 1, version: "v1" });
    expect(summary?.target).toBeUndefined();
  });

  it("最新一版被退掉后：活跃版本落到 v3，v3 的快照仍可退 ⇒ 能退，退回初始版本", async () => {
    // docx 现场的真实形态：v3、v4 的快照是同一份市场原始内容。
    const skillFile = await seedChain([
      { id: "docx-p-v3", version: "v3", previousContent: "市场原始内容" },
      { id: "docx-p-v4", version: "v4", previousContent: "市场原始内容" },
    ]);
    markRolledBack("docx-p-v4");
    const summary = buildRollbackChainSummary(skillFile, { env: testState.env });
    expect(summary?.active).toMatchObject({ sequence: 1, proposalId: "docx-p-v3", version: "v3" });
    expect(summary?.canRollback).toBe(true);
    expect(summary?.target).toMatchObject({ isInitial: true });
  });

  it("整条链都已回退：不能退，无 active", async () => {
    const skillFile = await seedChain([{ id: "docx-p-v1", version: "v1" }]);
    markRolledBack("docx-p-v1");
    const summary = buildRollbackChainSummary(skillFile, { env: testState.env });
    expect(summary?.canRollback).toBe(false);
    expect(summary?.active).toBeUndefined();
    expect(summary?.target).toBeUndefined();
    expect(summary?.entries).toHaveLength(1);
    expect(summary?.entries[0]?.rolledBackAt).toBeTruthy();
  });

  it("活跃版本超过 30 天窗口：不能退（与回退函数同一道闸）", async () => {
    const now = Date.now();
    const skillFile = await seedChain([
      {
        id: "docx-p-v1",
        version: "v1",
        previousContent: "有快照也不行",
        appliedAt: new Date(now - 31 * DAY_MS).toISOString(),
      },
    ]);
    const summary = buildRollbackChainSummary(skillFile, { env: testState.env, now });
    expect(summary?.canRollback).toBe(false);
  });

  it("窗口边缘：29 天能退、31 天不能退", async () => {
    const now = Date.now();
    const skillFile = await seedChain([
      { id: "docx-p-fresh", version: "v1", appliedAt: new Date(now - 29 * DAY_MS).toISOString() },
    ]);
    expect(buildRollbackChainSummary(skillFile, { env: testState.env, now })?.canRollback).toBe(true);
    markRolledBack("docx-p-fresh");
    await seedChain([
      { id: "docx-p-old", version: "v2", appliedAt: new Date(now - 31 * DAY_MS).toISOString() },
    ]);
    expect(buildRollbackChainSummary(skillFile, { env: testState.env, now })?.canRollback).toBe(false);
  });

  it("版本号照真实存储读、不做任何推算（v0.34 这类版本号原样返回）", async () => {
    const skillFile = await seedChain([
      { id: "docx-p-a", version: "v0.34" },
      { id: "docx-p-b", version: "v0.35" },
    ]);
    const summary = buildRollbackChainSummary(skillFile, { env: testState.env });
    expect(summary?.active?.version).toBe("v0.35");
    // 是读出来的 "v0.34"，不是算出来的别的数。
    expect(summary?.target?.version).toBe("v0.34");
  });

  it("没有链记录：返回 undefined", () => {
    expect(buildRollbackChainSummary(skillFileOf(), { env: testState.env })).toBeUndefined();
  });

  it("canRollback 与 rollbackSkillVersion 的实际结果一致（逐场景对拍）", async () => {
    // 同一份链数据：摘要说能退的，回退函数必须真的 ok；说不能退的必须 skipped。
    // 这条直接守住「回退只有两种表现」—— 两边一旦不一致，这里立刻红。
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const cases: Array<{
      name: string;
      skill: string;
      rows: Parameters<typeof seedChain>[0];
      rollBack?: string[];
    }> = [
      {
        name: "两级未回退",
        skill: "rt-two",
        rows: [{ id: "rt-a1", version: "v1" }, { id: "rt-a2", version: "v2" }],
      },
      { name: "单级有快照（pdf 现场）", skill: "rt-one", rows: [{ id: "rt-b1", version: "v1" }] },
      {
        name: "单级无快照（create 首次应用）",
        skill: "rt-nosnap",
        rows: [{ id: "rt-c1", version: "v1", previousContent: null }],
      },
      {
        name: "两级、最新一版已回退",
        skill: "rt-after",
        rows: [{ id: "rt-d1", version: "v1" }, { id: "rt-d2", version: "v2" }],
        rollBack: ["rt-d2"],
      },
      { name: "全部已回退", skill: "rt-all", rows: [{ id: "rt-e1", version: "v1" }], rollBack: ["rt-e1"] },
      {
        name: "超 30 天窗口",
        skill: "rt-old",
        rows: [
          { id: "rt-f1", version: "v1", appliedAt: new Date(Date.now() - 31 * DAY_MS).toISOString() },
        ],
      },
    ];
    for (const testCase of cases) {
      const skillFile = await writeSkill(workspaceDir, testCase.skill, "# 当前版本\n");
      const proposals = new Map<string, ReturnType<typeof seedProposalRow>>();
      for (const row of testCase.rows) {
        proposals.set(row.id, seedProposalRow(skillFile, row.id, { proposedVersion: row.version }));
        await appendRollbackChainEntry(
          {
            targetSkillFile: skillFile,
            proposalId: row.id,
            previousContent: row.previousContent === undefined ? "# 上一版本\n" : row.previousContent,
            ...(row.appliedAt ? { appliedAt: row.appliedAt } : {}),
          },
          { env: testState.env },
        );
      }
      for (const rolledBack of testCase.rollBack ?? []) {
        markRolledBack(rolledBack);
      }
      const summary = buildRollbackChainSummary(skillFile, { env: testState.env });
      // 回退函数用的是「活跃版本」，proposal 只用于定位记录与目标锁。
      const activeId = summary?.active?.proposalId ?? testCase.rows[0]!.id;
      const outcome = await rollbackSkillVersion({
        workspaceDir,
        targetSkillFile: skillFile,
        proposal: proposals.get(activeId) ?? makeProposal(skillFile),
        symlinkPolicy,
        env: testState.env,
      });
      expect(
        outcome.status,
        `场景「${testCase.name}」：摘要 canRollback=${summary?.canRollback}，回退结果=${outcome.status}` +
          (outcome.status === "skipped" ? `（${outcome.reason}）` : ""),
      ).toBe(summary?.canRollback ? "ok" : "skipped");
    }
  });
});
