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
 */
function seedProposalRow(skillFile: string, proposalId: string): SkillProposalRecord {
  const skillDir = path.dirname(skillFile);
  const now = new Date().toISOString();
  const record = {
    schema: "openclaw.skill-workshop.proposal.v1",
    id: proposalId,
    kind: "update",
    status: "applied",
    title: "daily-brief",
    description: "每日简报",
    createdAt: now,
    updatedAt: now,
    draftHash: "hash",
    draftFile: "PROPOSAL.md",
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
    .run(proposalId, JSON.stringify(record), path.dirname(skillDir), now, now, now);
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

  it("活跃版本没有内容快照时跳过", async () => {
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const skillFile = await writeSkill(workspaceDir, "daily-brief", "# 当前版本\n");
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
