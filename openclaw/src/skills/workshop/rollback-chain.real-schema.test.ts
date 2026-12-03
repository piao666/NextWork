/**
 * 1127 回归测试：回退链表在真实环境「从未被建出来过」的根因修复。
 *
 * 【为什么需要这个文件】
 * 测试环境由全局 schema 预建了**全部**表，所以 rollback-chain.test.ts /
 * rollback-chain.apply-hook.test.ts / service.test.ts 这些既有用例从头到尾
 * 都有链表可用 —— 这正是 bug 能藏 10 天的原因：生产路径（表不存在 → 工坊自己
 * 建表）在测试里从来没被走到过。
 *
 * 这里每个用例都先把链表 **DROP 掉**，复刻测试机的真实局面（1127 取证：
 * limengke Intel Mac，库里工坊四张表齐全、唯独没有 skill_workshop_rollback_chain），
 * 再走正常的读写链流程，断言表被建出来、旧快照被回填。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeOpenClawStateDatabaseForTest } from "../../state/openclaw-state-db.js";
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../test-utils/openclaw-test-state.js";
import { openOpenClawStateDatabase } from "../../state/openclaw-state-db.js";
import { ensureSkillWorkshopSchema } from "./store-sqlite-schema.js";
import {
  appendRollbackChainEntry,
  listRollbackChain,
  rollbackSkillVersion,
} from "./rollback-chain.js";
import type { SkillProposalRecord } from "./types.js";

let testState: OpenClawTestState;

beforeEach(async () => {
  testState = await createOpenClawTestState({
    layout: "workspace",
    prefix: "openclaw-rollback-chain-real-",
  });
});

afterEach(async () => {
  closeOpenClawStateDatabaseForTest();
  await testState.cleanup();
});

const CHAIN_TABLE = "skill_workshop_rollback_chain";

/** 复刻测试机局面：把链表删掉，模拟「工坊从没建过这张表」。 */
function dropChainTable(): void {
  const database = openOpenClawStateDatabase({ env: testState.env });
  database.db.exec(`DROP TABLE IF EXISTS ${CHAIN_TABLE};`);
}

function chainTableExists(): boolean {
  const database = openOpenClawStateDatabase({ env: testState.env });
  const row = database.db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?")
    .get(CHAIN_TABLE) as { ok?: number } | undefined;
  return row?.ok === 1;
}

/** 造一条已采纳提案 + 旧表里的快照（= 修复上线前每次 apply 留下的痕迹）。 */
function seedAppliedProposalWithLegacySnapshot(params: {
  skillFile: string;
  proposalId: string;
  previousContent: string;
  writtenAt: string;
  appliedAt?: string;
}): SkillProposalRecord {
  const skillDir = path.dirname(params.skillFile);
  const now = new Date().toISOString();
  const record = {
    schema: "openclaw.skill-workshop.proposal.v1",
    id: params.proposalId,
    kind: "update",
    status: "applied",
    title: "daily-brief",
    description: "每日简报",
    createdAt: now,
    updatedAt: now,
    proposedVersion: "v1",
    draftHash: "hash",
    draftFile: "PROPOSAL.md",
    ...(params.appliedAt ? { appliedAt: params.appliedAt } : {}),
    target: { skillName: "daily-brief", skillKey: "daily-brief", skillDir, skillFile: params.skillFile },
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
    .run(
      params.proposalId,
      JSON.stringify(record),
      path.dirname(skillDir),
      now,
      now,
      params.appliedAt ?? now,
    );
  database.db
    .prepare(
      `INSERT INTO skill_workshop_proposal_rollbacks (
        proposal_id, written_at, target_skill_file, action, previous_content
      ) VALUES (?, ?, ?, 'update', ?)`,
    )
    .run(params.proposalId, params.writtenAt, params.skillFile, params.previousContent);
  return record as unknown as SkillProposalRecord;
}

async function writeSkill(workspaceDir: string, body: string): Promise<string> {
  const skillDir = path.join(workspaceDir, "skills", "daily-brief");
  await fs.mkdir(skillDir, { recursive: true });
  const skillFile = path.join(skillDir, "SKILL.md");
  await fs.writeFile(skillFile, body, "utf8");
  return skillFile;
}

const symlinkPolicy = { allowWrites: false, allowedTargetRealPaths: [] as string[] };

describe("回退链表建表（真实路径：表原本不存在）", () => {
  it("ensureSkillWorkshopSchema 把链表建出来", () => {
    dropChainTable();
    expect(chainTableExists()).toBe(false);

    ensureSkillWorkshopSchema({ env: testState.env });

    expect(chainTableExists()).toBe(true);
  });

  it("appendRollbackChainEntry 自带建表保证，不依赖调用顺序", async () => {
    dropChainTable();
    expect(chainTableExists()).toBe(false);
    const skillFile = path.join(testState.path("skills", "daily-brief"), "SKILL.md");
    const record = seedAppliedProposalWithLegacySnapshot({
      skillFile,
      proposalId: "p-self-ensure",
      previousContent: "v0",
      writtenAt: new Date().toISOString(),
    });
    void record;

    const written = await appendRollbackChainEntry(
      { targetSkillFile: skillFile, proposalId: "p-self-ensure", previousContent: "v0" },
      { env: testState.env },
    );

    // 修复前：表不存在 ⇒ 静默 return null，快照永久丢失。
    expect(written).not.toBeNull();
    expect(written?.sequence).toBe(1);
    expect(chainTableExists()).toBe(true);
  });

  it("listRollbackChain 自带建表保证", () => {
    dropChainTable();
    const skillFile = path.join(testState.path("skills", "daily-brief"), "SKILL.md");

    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env });

    expect(chain).toEqual([]);
    expect(chainTableExists()).toBe(true);
  });
});

describe("存量回填（1127 测试机场景）", () => {
  it("ensure 把旧表快照回填进链，回退成功并恢复旧内容", async () => {
    const workspaceDir = testState.path("workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    const skillFile = await writeSkill(workspaceDir, "# 进化后\n");
    dropChainTable();
    const clicked = seedAppliedProposalWithLegacySnapshot({
      skillFile,
      proposalId: "cc-20261126-v4",
      previousContent: "# 进化前（V3）\n",
      writtenAt: "2026-11-26T12:34:16.548Z",
    });

    // 用户点「回退上一版」。修复前这里返回 skipped: no rollback chain。
    // 注意：这里**不**先手动 ensure —— 回退函数自己会建表 + 回填，这是生产路径。
    const outcome = await rollbackSkillVersion({
      workspaceDir,
      targetSkillFile: skillFile,
      proposal: clicked,
      symlinkPolicy,
      env: testState.env,
    });

    expect(outcome.status).toBe("ok");
    expect(await fs.readFile(skillFile, "utf8")).toContain("# 进化前（V3）");
    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env });
    expect(chain).toHaveLength(1);
    expect(chain[0]?.proposalId).toBe("cc-20261126-v4");
  });

  it("回填幂等：重复 ensure 不产生重复行", async () => {
    const skillFile = await writeSkill(testState.path("workspace"), "# x\n");
    dropChainTable();
    seedAppliedProposalWithLegacySnapshot({
      skillFile,
      proposalId: "cc-idem",
      previousContent: "# old\n",
      writtenAt: "2026-11-26T00:00:00.000Z",
    });

    ensureSkillWorkshopSchema({ env: testState.env });
    // 第二次：换一个「新连接」视角 —— ensuredDatabases 缓存按连接记，同一连接
    // 不会重跑。这里直接再调一次回填函数本体验证幂等。
    const { backfillRollbackChainFromLegacy } = await import("./rollback-chain-backfill.js");
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db.exec("SAVEPOINT sp_idem");
    const again = backfillRollbackChainFromLegacy(database.db);
    database.db.exec("RELEASE SAVEPOINT sp_idem");

    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env });
    expect(chain).toHaveLength(1);
    expect(again).toEqual({ backfilled: 0, skipped: 1 });
  });

  it("只回填已采纳的提案：被拒/过时的快照不进链", async () => {
    const skillFile = await writeSkill(testState.path("workspace"), "# x\n");
    dropChainTable();
    seedAppliedProposalWithLegacySnapshot({
      skillFile,
      proposalId: "cc-applied",
      previousContent: "# before applied\n",
      writtenAt: "2026-11-20T00:00:00.000Z",
    });
    // 第二条提案：被拒（rejected），旧表里也留有快照。
    seedAppliedProposalWithLegacySnapshot({
      skillFile,
      proposalId: "cc-rejected",
      previousContent: "# before rejected\n",
      writtenAt: "2026-11-21T00:00:00.000Z",
    });
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db
      .prepare("UPDATE skill_workshop_proposals SET status='rejected' WHERE proposal_id=?")
      .run("cc-rejected");

    ensureSkillWorkshopSchema({ env: testState.env });

    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env });
    expect(chain.map((row) => row.proposalId)).toEqual(["cc-applied"]);
  });

  it("回填的行按时间排在已有链行之前", async () => {
    const skillFile = await writeSkill(testState.path("workspace"), "# x\n");
    // 场景：修复上线前采纳过 legacy-old（只在旧表），上线后又采纳了 chain-new。
    // appendRollbackChainEntry 内部自带 ensure ⇒ 回填发生在 append **之前**，
    // 所以 legacy-old 先进链拿 seq 1，chain-new 追加拿 seq 2 —— 顺序天然正确。
    seedAppliedProposalWithLegacySnapshot({
      skillFile,
      proposalId: "legacy-old",
      previousContent: "# v1\n",
      writtenAt: "2026-11-20T00:00:00.000Z",
    });
    seedAppliedProposalWithLegacySnapshot({
      skillFile,
      proposalId: "chain-new",
      previousContent: "# v2\n",
      writtenAt: "2026-11-26T00:00:00.000Z",
    });

    const appended = await appendRollbackChainEntry({
      targetSkillFile: skillFile,
      proposalId: "chain-new",
      previousContent: "# v2\n",
      appliedAt: "2026-11-26T00:00:00.000Z",
    });

    expect(appended?.sequence).toBe(2);
    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env });
    // 老提案排在前面（seq 1），新提案在链尾（seq 2）—— 回退时活跃版本是新的那条。
    expect(chain.map((row) => [row.sequence, row.proposalId])).toEqual([
      [1, "legacy-old"],
      [2, "chain-new"],
    ]);
  });

  it("链上已有被回退过的行时，不回填该技能", async () => {
    const skillFile = await writeSkill(testState.path("workspace"), "# x\n");
    seedAppliedProposalWithLegacySnapshot({
      skillFile,
      proposalId: "touched-p2",
      previousContent: "# v2\n",
      writtenAt: "2026-11-21T00:00:00.000Z",
    });
    // 链上只有 p2，且已被回退过。
    await appendRollbackChainEntry({
      targetSkillFile: skillFile,
      proposalId: "touched-p2",
      previousContent: "# v2\n",
      appliedAt: "2026-11-21T00:00:00.000Z",
    });
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db
      .prepare(`UPDATE skill_workshop_rollback_chain SET rolled_back_at=? WHERE proposal_id='touched-p2'`)
      .run(new Date().toISOString());
    // **之后**旧表里才出现一条新的历史快照（模拟：用户用旧包回退过，又降级采纳过）。
    seedAppliedProposalWithLegacySnapshot({
      skillFile,
      proposalId: "late-legacy",
      previousContent: "# v1\n",
      writtenAt: "2026-11-20T00:00:00.000Z",
    });

    const { backfillRollbackChainFromLegacy } = await import("./rollback-chain-backfill.js");
    database.db.exec("SAVEPOINT sp_touched");
    const result = backfillRollbackChainFromLegacy(database.db);
    database.db.exec("RELEASE SAVEPOINT sp_touched");

    // 这条链被人动过，宁可不回填也不能打乱顺序。
    expect(result.backfilled).toBe(0);
    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testState.env });
    expect(chain.map((row) => row.proposalId)).toEqual(["touched-p2"]);
  });
});

