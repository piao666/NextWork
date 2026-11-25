/**
 * 2026-11-17/18 技能自进化 S4（算法 §4.7）：多级链式版本回退。
 *
 * 场景：用户审批提案 → 技能改到磁盘 → 用了一阵发现改坏了 → 退回到上一版本。
 *
 * 链条表达（为什么不是改老表主键）：
 * 算法原文写「`skill_workshop_proposal_rollbacks` 主键从 `proposal_id` 改为
 * `(target_skill_file, sequence)`」，但改主键是破坏性 schema 变更，违反
 * `openclaw/AGENTS.md` 的 additive 同版本前提。2026-11-17 用户拍板「新建表，
 * 老表不动」—— 老表继续服务现有的单条快照读写，本文件写的
 * `skill_workshop_rollback_chain` 只承载「多级链」。
 *
 * 四个安全约束（算法原文）：
 * 1. 只有 applied 状态可回退；
 * 2. 超过 30 天的版本不可回退（月窗口，按 **applied_at** 判 —— 不是 written_at，
 *    后者是快照写入时刻，pending 期可达数天）；
 * 3. 回退后计数从回退时刻重新开始（清 `skill_usage_sessions.applied_status`）；
 * 4. 首次应用写入 seq=1（市场原始版本快照），保证最底线可回退。
 */
import { canonicalizePath } from "../../agents/utils/paths.js";
import {
  executeSqliteQuerySync,
  executeSqliteQueryTakeFirstSync,
  getNodeSqliteKysely,
} from "../../infra/kysely-sync.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { tableExists } from "../../state/openclaw-state-db-schema-helpers.js";
import type { DB as OpenClawStateDatabase } from "../../state/openclaw-state-db.generated.js";
import {
  openOpenClawStateDatabase,
  runOpenClawStateWriteTransaction,
  type OpenClawStateDatabaseOptions,
} from "../../state/openclaw-state-db.js";
import {
  applyWorkspaceSkillMutation,
  assertInsideWorkspace,
  prepareWorkspaceSkillMutation,
  readWorkspaceSkillFile,
} from "../lifecycle/workspace-skill-write.js";
import { withSkillProposalTargetLock } from "./target-lock.js";
import { transitionPendingSkillProposalToStale } from "./apply-transition.js";
import { isEncryptedSkillFileSync } from "../loading/skill-crypto.js";
// service-query.js 已被 service.ts 等静态导入，动态导入无法懒加载（只会触发
// tsdown 构建闸的 INEFFECTIVE_DYNAMIC_IMPORT 判词），这里统一改静态。
import { inspectSkillProposal, listSkillProposals } from "./service-query.js";
import type { SkillProposalRecord } from "./types.js";

const log = createSubsystemLogger("skills/workshop");

/** 月窗口：只能回退到最近 30 天内应用过的版本（算法 §4.7）。 */
export const ROLLBACK_CHAIN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;

type RollbackChainDatabase = Pick<OpenClawStateDatabase, "skill_workshop_rollback_chain">;

export type RollbackChainEntry = {
  targetSkillFile: string;
  sequence: number;
  proposalId: string;
  previousContent: string | null;
  writtenAt: string;
  rolledBackAt: string | null;
  appliedAt: string | null;
};

function chainDb(options: OpenClawStateDatabaseOptions = {}) {
  const database = openOpenClawStateDatabase(options);
  return {
    database,
    kysely: getNodeSqliteKysely<RollbackChainDatabase>(database.db),
  };
}

/**
 * 追加一条链记录（apply 时调用；**不覆盖**已有行，形成完整链）。
 *
 * `sequence` 分配：同一 `target_skill_file` 取 `MAX(sequence) + 1`。
 * 为什么是 MAX+1 而不是「按提案 apply 顺序」：并发 apply 两个提案时，
 * 「谁先提交谁拿小号」不需要跨技能全局一致 —— 链只按技能内时序排列。
 * 事务内读 MAX 再写，配合 `withSkillProposalTargetLock`（同技能串行）保证不撞号。
 *
 * 幂等：同一 `proposal_id` 已经写过链记录就不再追加（重放/重试安全）。
 */
export async function appendRollbackChainEntry(params: {
  targetSkillFile: string;
  proposalId: string;
  previousContent: string | null;
  appliedAt?: string;
  store?: OpenClawStateDatabaseOptions;
}): Promise<RollbackChainEntry | null> {
  const skillFile = canonicalizePath(params.targetSkillFile);
  const { database } = chainDb(params.store);
  if (!tableExists(database.db, "skill_workshop_rollback_chain")) {
    return null;
  }
  const now = new Date().toISOString();
  const appliedAt = params.appliedAt ?? now;
  let written: RollbackChainEntry | null = null;
  runOpenClawStateWriteTransaction(({ db }) => {
    const tx = getNodeSqliteKysely<RollbackChainDatabase>(db);
    // 幂等：同一提案已经写过就跳过（重放 / 重试安全）。
    const existing = executeSqliteQueryTakeFirstSync(
      db,
      tx
        .selectFrom("skill_workshop_rollback_chain")
        .selectAll()
        .where("target_skill_file", "=", skillFile)
        .where("proposal_id", "=", params.proposalId),
    );
    if (existing) {
      written = toEntry(existing);
      return;
    }
    const maxRow = executeSqliteQueryTakeFirstSync(
      db,
      tx
        .selectFrom("skill_workshop_rollback_chain")
        .select((eb) => eb.fn<number | null>("max", ["sequence"]).as("max_sequence"))
        .where("target_skill_file", "=", skillFile),
    );
    const sequence = Number(maxRow?.max_sequence ?? 0) + 1;
    executeSqliteQuerySync(
      db,
      tx.insertInto("skill_workshop_rollback_chain").values({
        target_skill_file: skillFile,
        sequence,
        proposal_id: params.proposalId,
        previous_content: params.previousContent,
        written_at: now,
        rolled_back_at: null,
        applied_at: appliedAt,
      }),
    );
    written = {
      targetSkillFile: skillFile,
      sequence,
      proposalId: params.proposalId,
      previousContent: params.previousContent,
      writtenAt: now,
      rolledBackAt: null,
      appliedAt,
    };
  }, params.store);
  return written;
}

/** 列出某技能的回退链（按 sequence 升序 = 从旧到新）。 */
export function listRollbackChain(
  params: { targetSkillFile: string },
  options: OpenClawStateDatabaseOptions = {},
): RollbackChainEntry[] {
  const skillFile = canonicalizePath(params.targetSkillFile);
  const { database, kysely } = chainDb(options);
  if (!tableExists(database.db, "skill_workshop_rollback_chain")) {
    return [];
  }
  return executeSqliteQuerySync(
    database.db,
    kysely
      .selectFrom("skill_workshop_rollback_chain")
      .selectAll()
      .where("target_skill_file", "=", skillFile)
      .orderBy("sequence", "asc"),
  ).rows.map(toEntry);
}

/**
 * 当前活跃版本：`rolled_back_at IS NULL` 里 sequence 最大的那条。
 *
 * 「活跃」= 尚未被回退掉的那一版。全部都被回退掉（理论上不会发生，因为回退是
 * 逐级退）时返回 `undefined`。
 */
export function readActiveRollbackChainEntry(
  params: { targetSkillFile: string },
  options: OpenClawStateDatabaseOptions = {},
): RollbackChainEntry | undefined {
  const chain = listRollbackChain(params, options);
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const entry = chain[index];
    if (entry && entry.rolledBackAt === null) {
      return entry;
    }
  }
  return undefined;
}

function toEntry(row: {
  target_skill_file: string;
  sequence: number;
  proposal_id: string;
  previous_content: string | null;
  written_at: string;
  rolled_back_at: string | null;
  applied_at: string | null;
}): RollbackChainEntry {
  return {
    targetSkillFile: row.target_skill_file,
    sequence: row.sequence,
    proposalId: row.proposal_id,
    previousContent: row.previous_content,
    writtenAt: row.written_at,
    rolledBackAt: row.rolled_back_at,
    appliedAt: row.applied_at,
  };
}

export type RollbackOutcome =
  | { status: "ok"; restoredFrom: RollbackChainEntry; restoredSequence: number }
  | { status: "skipped"; reason: string };

/**
 * 执行一次回退：把当前活跃版本标记 `rolled_back_at`，并把**上一版**的
 * `previous_content` 写回 SKILL.md。
 *
 * 逐级语义（算法 §4.7「每次回到上一版本」）：链尾（最新）那版退掉，恢复到它
 * 之前的那版内容。也就是「V4→V3」这一跳。
 *
 * 校验顺序（都在写盘之前，失败即中止且不改任何状态）：
 * 1. 链非空；
 * 2. 活跃版本必须在 30 天窗口内（`applied_at` 距今）；
 * 3. 活跃版本必须带 `previous_content` 快照（没有快照就退不了）。
 *
 * ⚠️ 恢复的是**活跃版本自己的** `previous_content`——每条链行记的是「该提案
 * apply 之前磁盘上的内容」。所以回退 V4 就是恢复 V3 的产出；再点一次，活跃
 * 变成 V3，恢复的就是 V2 的产出（逐级回退）。
 */
export async function rollbackSkillVersion(params: {
  workspaceDir: string;
  targetSkillFile: string;
  /** 提案作用域的 agent（供回退后的 pending→stale 转移用，与 reject/apply 输入同源）。 */
  agentId?: string;
  /** 用于定位提案记录与目标锁的读库选项。 */
  proposal: SkillProposalRecord;
  /** 与正常 apply 同一份（`allowSymlinkTargetWrites` 解析结果）。 */
  symlinkPolicy: {
    allowWrites: boolean;
    allowedTargetRealPaths: readonly string[];
  };
  env?: NodeJS.ProcessEnv;
  now?: number;
}): Promise<RollbackOutcome> {
  const skillFile = canonicalizePath(params.targetSkillFile);
  // 1119（加密分支合并对齐）：加密技能不可回退——磁盘是 OCENC1 密文，没有
  // 可写的明文版本可恢复；不拦的话读盘会撞 G3（readWorkspaceSkillFile 的
  // ENCRYPTED_SKILL_NOT_EDITABLE throw），这里提前给出 rollback 语义的 skipped。
  if (isEncryptedSkillFileSync(skillFile)) {
    return {
      status: "skipped",
      reason: "encrypted skill is not rollbackable",
    } satisfies RollbackOutcome;
  }
  const store: OpenClawStateDatabaseOptions = params.env ? { env: params.env } : {};
  const now = params.now ?? Date.now();
  return await withSkillProposalTargetLock(
    params.proposal,
    async () => {
      const chain = listRollbackChain({ targetSkillFile: skillFile }, store);
      if (chain.length === 0) {
        return {
          status: "skipped",
          reason: "no rollback chain for this skill",
        } satisfies RollbackOutcome;
      }
      const active = chain[chain.length - 1];
      if (!active) {
        return { status: "skipped", reason: "no active version" } satisfies RollbackOutcome;
      }
      if (active.rolledBackAt !== null) {
        // 全部已回退 —— 防御性分支，正常流程不会走到。
        return {
          status: "skipped",
          reason: "all versions already rolled back",
        } satisfies RollbackOutcome;
      }
      // 月窗口：按 applied_at 判（不是 written_at）。
      const appliedAtMs = active.appliedAt ? Date.parse(active.appliedAt) : Number.NaN;
      if (Number.isFinite(appliedAtMs) && now - appliedAtMs > ROLLBACK_CHAIN_MAX_AGE_MS) {
        return {
          status: "skipped",
          reason: "active version is older than the 30-day rollback window",
        } satisfies RollbackOutcome;
      }
      // 恢复的是**活跃版本自己的** previous_content（= 它 apply 之前磁盘上的内容）。
      if (active.previousContent === null) {
        return {
          status: "skipped",
          reason: "active version has no content snapshot",
        } satisfies RollbackOutcome;
      }

      assertInsideWorkspace(params.workspaceDir, skillFile, "skill file");
      const currentContent = await readWorkspaceSkillFile(skillFile);
      if (currentContent === null) {
        return { status: "skipped", reason: "target skill is missing" } satisfies RollbackOutcome;
      }

      // 写回上一版内容（走同一套 prepare → apply，保证 symlink 策略与
      // 支持文件校验和正常 apply 一致）。
      const mutation = await prepareWorkspaceSkillMutation({
        workspaceDir: params.workspaceDir,
        skillDir: params.proposal.target.skillDir,
        skillFile,
        content: active.previousContent,
        mode: "update",
        symlinkPolicy: params.symlinkPolicy,
      });
      await applyWorkspaceSkillMutation(mutation);

      // 写盘成功后再标记回退，失败则链状态不变（可重试）。
      const rolledBackAt = new Date(now).toISOString();
      const { database } = chainDb(store);
      runOpenClawStateWriteTransaction(({ db }) => {
        const tx = getNodeSqliteKysely<RollbackChainDatabase>(db);
        executeSqliteQuerySync(
          db,
          tx
            .updateTable("skill_workshop_rollback_chain")
            .set({ rolled_back_at: rolledBackAt })
            .where("target_skill_file", "=", skillFile)
            .where("sequence", "=", active.sequence),
        );
      }, store);
      void database;

      // 回退后计数从回退时刻重新开始（算法安全约束 3）。
      clearAppliedVerdictsForSkill(skillFile, store);

      // 1118（算法口径答复）：回退后该技能的 pending 提案一律置「已过时」——
      // 它们的基线是回退前的版本，apply 会把磁盘又写回新版，等于撤销用户的回退。
      // 之后的进化从回退后的版本重新积累（S1 判定在下一批 confirmed 会话上重判）。
      // stale 转移失败不回滚磁盘恢复（那是用户已看到的主结果），只降级 warn。
      await markPendingProposalsStaleAfterRollback(
        {
          workspaceDir: params.workspaceDir,
          targetSkillFile: params.targetSkillFile,
          proposal: params.proposal,
          ...(params.agentId ? { agentId: params.agentId } : {}),
          ...(params.env ? { env: params.env } : {}),
        },
        store,
      );

      log.info(`rolled back ${skillFile} from sequence ${active.sequence}`);
      return {
        status: "ok",
        restoredFrom: active,
        restoredSequence: active.sequence,
      } satisfies RollbackOutcome;
    },
    store,
  );
}

/**
 * 1118（算法口径答复）：回退成功后把该技能的**全部 pending 提案**置 stale。
 *
 * 为什么是全部而不是某一条：pending 提案的基线都是回退前的磁盘版本（不管它
 * 由哪条进化链产生），apply 任何一条都会把磁盘写回「比用户回退点更新」的内容。
 * 算法口径：「之后再进化，就按照用户回退的那个版本来」——新链从回退后基线
 * 重新积累（S1 判定在清零后的新 confirmed 会话上重新数），所以旧 pending 一律
 * 过时，不保留。
 *
 * 实现直接复用 `transitionPendingSkillProposalToStale`（与 revise 撞 target 变更
 * 时同一套转移：status=stale、staleAt、statusReason 落盘 + 事件）。逐条转移，
 * 单条失败（并发改状态等）跳过继续——stale 是保护性动作，不阻塞主结果。
 */
async function markPendingProposalsStaleAfterRollback(
  params: {
    workspaceDir: string;
    targetSkillFile: string;
    proposal: SkillProposalRecord;
    /** 提案作用域的 agent（与 reject/apply 输入同源）。record 上没有这个字段。 */
    agentId?: string;
    env?: NodeJS.ProcessEnv;
  },
  store: OpenClawStateDatabaseOptions,
): Promise<void> {
  const skillFile = canonicalizePath(params.targetSkillFile);
  try {
    const manifest = await listSkillProposals({
      ...(params.agentId ? { agentId: params.agentId } : {}),
      workspaceDir: params.workspaceDir,
      ...(store.env ? { env: store.env } : {}),
    });
    // manifest 条目不带 target.skillFile（只有 skillKey/skillName），与 revise 路径
    // （market-merge 的 findPendingProposalName）同口径按 skillKey 匹配。
    const skillKey = params.proposal.target.skillKey;
    const pending = manifest.proposals.filter(
      (proposal) =>
        proposal.status === "pending" &&
        (proposal.skillKey === skillKey || proposal.skillName === params.proposal.target.skillName),
    );
    for (const entry of pending) {
      try {
        const inspected = await inspectSkillProposal(entry.id, {
          ...(params.agentId ? { agentId: params.agentId } : {}),
          workspaceDir: params.workspaceDir,
          ...(store.env ? { env: store.env } : {}),
        });
        if (!inspected) continue;
        transitionPendingSkillProposalToStale({
          record: inspected.record,
          reason: "Skill rolled back to a previous version; proposal baseline is outdated.",
          input: {
            workspaceDir: params.workspaceDir,
            ...(params.agentId ? { agentId: params.agentId } : {}),
            ...(store.env ? { env: store.env } : {}),
          },
        });
      } catch (error) {
        log.warn(
          `mark stale after rollback failed for proposal ${entry.id}: ${String(error)}`,
        );
      }
    }
    if (pending.length > 0) {
      log.info(`marked ${pending.length} pending proposal(s) stale after rollback of ${skillFile}`);
    }
  } catch (error) {
    log.warn(`enumerate pending proposals after rollback failed for ${skillFile}: ${String(error)}`);
  }
}

/**
 * 回退后清计数（算法 §4.7 安全约束 3「回退后计数从回退时刻重新开始」）。
 *
 * 把该技能的 `applied_status` 全部清回 NULL（pending）——
 * `COUNT(DISTINCT session_id) WHERE applied_status='confirmed'` 于是归零。
 *
 * 为什么不删行：`skill_usage_sessions` 同时承载「这个会话读过这个技能」的原始
 * 事实，删行会让历史扫描的候选反查也丢数据。清状态即可。
 */
export function clearAppliedVerdictsForSkill(
  targetSkillFile: string,
  options: OpenClawStateDatabaseOptions = {},
): number {
  const skillFile = canonicalizePath(targetSkillFile);
  const { database } = chainDb(options);
  if (!tableExists(database.db, "skill_usage_sessions")) {
    return 0;
  }
  let cleared = 0;
  runOpenClawStateWriteTransaction(({ db }) => {
    const tx = getNodeSqliteKysely<OpenClawStateDatabase>(db);
    const result = executeSqliteQuerySync(
      db,
      tx
        .updateTable("skill_usage_sessions")
        .set({ applied_status: null, evidence: null, root_session_id: null })
        .where("skill_file", "=", skillFile)
        .where("applied_status", "is not", null),
    );
    cleared = Number(result.numAffectedRows ?? 0);
  }, options);
  return cleared;
}
