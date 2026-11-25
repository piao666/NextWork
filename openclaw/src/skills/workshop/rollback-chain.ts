/**
 * 2026-11-17/18 技能自进化 S4（算法 §4.7）：多级链式版本回退。
 * 2026-11-25 口径修订（用户拍板）：
 *   - 「已进化过」→ 回退到上一版，结果带 `restoredVersion`（上一条提案的
 *     proposedVersion，与看板卡片 V2.0 同口径），前端弹「已经回退至 V1.0 版本」；
 *   - 「未被进化过 / 首次进化」→ 回退走**撤销这次进化**路线（`revoked: true`）：
 *     update 恢复进化前内容、create 删除这次进化新建的技能目录；被回退的提案
 *     applied → **rejected（不采纳）**（用户口径：与看板「不采纳」按钮同一
 *     终态），等于这次进化作废；
 *   - 链空 ≠ 无可回退：apply 从来都同时写一张单条快照老表
 *     （skill_workshop_proposal_rollbacks），旧 runtime 应用 / 链追加失败（只
 *     warn）的技能快照仍在老表里 —— 链空时走老表兜底，就是「撤销」路线；
 *   - 修复逐级回退 bug：活跃版本此前取链尾（chain[length-1]），第一次回退后
 *     链尾已标 rolled_back_at，第二次必命中「all versions already rolled
 *     back」防御分支 —— 注释宣称的 V4→V3→V2 第二跳就断。改为取最后一条
 *     「未回退」的链行。
 *
 * 场景：用户审批提案 → 技能改到磁盘 → 用了一阵发现改坏了 → 退回到上一版本。
 *
 * 链条表达（为什么不是改老表主键）：
 * 算法原文写「`skill_workshop_proposal_rollbacks` 主键从 `proposal_id` 改为
 * `(target_skill_file, sequence)`」，但改主键是破坏性 schema 变更，违反
 * `openclaw/AGENTS.md` 的 additive 同版本前提。2026-11-17 用户拍板「新建表，
 * 老表不动」—— 老表继续服务现有的单条快照读写（并成为链空时的撤销兜底），
 * 本文件写的 `skill_workshop_rollback_chain` 只承载「多级链」。
 *
 * 四个安全约束（算法原文）：
 * 1. 只有 applied 状态可回退；
 * 2. 超过 30 天的版本不可回退（月窗口，按 **applied_at** 判 —— 不是 written_at，
 *    后者是快照写入时刻，pending 期可达数天）；
 * 3. 回退后计数从回退时刻重新开始（清 `skill_usage_sessions.applied_status`）；
 * 4. 首次应用写入 seq=1（市场原始版本快照），保证最底线可回退。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { canonicalizePath } from "../../agents/utils/paths.js";
import { removePathWithinRoot } from "../../infra/fs-safe-remove.js";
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
import { bumpSkillsSnapshotVersion } from "../runtime/refresh-state.js";
import {
  applyWorkspaceSkillMutation,
  assertInsideWorkspace,
  prepareWorkspaceSkillMutation,
  readWorkspaceSkillFile,
} from "../lifecycle/workspace-skill-write.js";
import { createSkillProposalEvent } from "./plugin-hooks.js";
import { parseSkillProposalRow, readStoredProposal, updateProposal } from "./store-sqlite-record.js";
import { appendSkillProposalEvent } from "./store-sqlite-event.js";
import { readSkillProposalRollback } from "./store-sqlite-rollback.js";
import { withSkillProposalTargetLock } from "./target-lock.js";
import { transitionPendingSkillProposalToStale } from "./apply-transition.js";
import { isEncryptedSkillFileSync } from "../loading/skill-crypto.js";
// service-query.js 已被 service.ts 等静态导入，动态导入无法懒加载（只会触发
// tsdown 构建闸的 INEFFECTIVE_DYNAMIC_IMPORT 判词），这里统一改静态。
import { inspectSkillProposal, listSkillProposals } from "./service-query.js";
import type { SkillProposalRecord, SkillProposalRollback } from "./types.js";

const log = createSubsystemLogger("skills/workshop");

/** 月窗口：只能回退到最近 30 天内应用过的版本（算法 §4.7）。 */
export const ROLLBACK_CHAIN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;

type RollbackChainDatabase = Pick<
  OpenClawStateDatabase,
  "skill_workshop_rollback_chain" | "skill_workshop_proposals"
>;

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
 * 活跃链行的下标：`rolled_back_at IS NULL` 里 sequence 最大的那条。
 *
 * 「活跃」= 尚未被回退掉的那一版。全部都被回退掉（理论上不会发生，因为回退是
 * 逐级退）时返回 -1。
 */
function findActiveRollbackChainIndex(chain: RollbackChainEntry[]): number {
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const entry = chain[index];
    if (entry && entry.rolledBackAt === null) {
      return index;
    }
  }
  return -1;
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
  const index = findActiveRollbackChainIndex(chain);
  return index >= 0 ? chain[index] : undefined;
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
  | {
      status: "ok";
      /** 被退掉的链行（老表兜底路径没有链行）。 */
      restoredFrom?: RollbackChainEntry;
      /** 被退掉的链序号（老表兜底路径没有）。 */
      restoredSequence?: number;
      /**
       * 回退后生效的版本标签（如 "v2"）—— 与看板卡片外显的
       * record.proposedVersion 同口径，前端补成 V2.0 展示。
       */
      restoredVersion?: string;
      /** 撤销语义：这次进化被整体作废（首次进化 / create 删除）。 */
      revoked?: boolean;
    }
  | {
      /**
       * 1125（用户口径）：撤销路线（最后一个版本）先要用户确认。首次请求
       * 不带 confirmRevoke 时遇到撤销场景返回本状态——**不执行任何动作**，
       * 磁盘与提案状态原封不动；前端弹确认框，确认后带 confirmRevoke 重发。
       * revokeKind 告诉前端文案口径：create = 删除技能，update = 恢复进化前。
       */
      status: "needsConfirm";
      revokeKind: "create" | "update";
    }
  | { status: "skipped"; reason: string };

/**
 * 执行一次回退：把当前活跃版本标记 `rolled_back_at`，并把**上一版**的
 * `previous_content` 写回 SKILL.md。
 *
 * 逐级语义（算法 §4.7「每次回到上一版本」）：链尾（最新）那版退掉，恢复到它
 * 之前的那版内容。也就是「V4→V3」这一跳；再点一次，活跃变成 V3，恢复的就是
 * V2 的产出（逐级回退）。1125 修复：活跃行取「最后一条未回退的」而非链尾，
 * 否则第二跳必命中「all versions already rolled back」。
 *
 * 撤销语义（1125 口径）：首次进化（链上没有更早的行 / 链空走老表）时恢复的是
 * 进化前原始内容 —— revoked: true，前端弹「已撤销这次进化」；create 提案
 * （apply 前磁盘无文件）撤销 = 删除这次进化新建的技能目录。被回退的提案
 * applied → rejected（不采纳，与看板「不采纳」按钮同终态）。
 *
 * 链空时走老表兜底（skill_workshop_proposal_rollbacks，apply 从来都写）：
 * 旧 runtime 应用 / 链追加失败（只 warn）的技能快照在老表里 —— 这正是
 * 「该技能还没有可回退的历史版本」那批报障的真身。老表也没有才真无可回退。
 *
 * 校验顺序（都在写盘之前，失败即中止且不改任何状态）：
 * 1. 链非空（或老表有快照）；
 * 2. 活跃版本必须在 30 天窗口内（`applied_at` 距今）；
 * 3. update 路径必须有快照内容；create 路径目标文件必须在磁盘上。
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
  /**
   * 1125（用户口径）：撤销路线（最后一个版本）执行前需要用户确认。首次
   * 请求不带本参数（或 false）时，撤销场景返回 needsConfirm 且不执行；
   * 前端弹确认框后带 true 重发才真执行。
   */
  confirmRevoke?: boolean;
  env?: NodeJS.ProcessEnv;
  now?: number;
}): Promise<RollbackOutcome> {
  // 1125b 现场修复（skill file must stay inside the workspace）：**不要**对
  // targetSkillFile 做 canonicalize/realpath 后再 assertInsideWorkspace。
  // workspace-main/skills 是指向市场目录 NextWorkDev\SKILLs 的 symlink，
  // realpath 后技能文件落在 workspace 之外 ⇒ 必炸。正常 apply 的口径正是
  // 用原始路径（path.resolve 归一正反斜杠）做边界判定，symlink 交给
  // prepareWorkspaceSkillMutation 内部的白名单闸。canonicalize 只用于
  // 链表主键对齐（apply 写链时 canonicalize 过，读链必须同口径）。
  const rawSkillFile = path.resolve(params.targetSkillFile);
  const skillFile = canonicalizePath(params.targetSkillFile);
  // 1119（加密分支合并对齐）：加密技能不可回退——磁盘是 OCENC1 密文，没有
  // 可写的明文版本可恢复；不拦的话读盘会撞 G3（readWorkspaceSkillFile 的
  // ENCRYPTED_SKILL_NOT_EDITABLE throw），这里提前给出 rollback 语义的 skipped。
  if (isEncryptedSkillFileSync(rawSkillFile)) {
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
        // 1125：链空 ≠ 无可回退，先试老表快照兜底。
        return await rollbackViaLegacySnapshot(params, store, now);
      }
      // 1125 修复：活跃版本 = 最后一条「未回退」的链行，不是链尾。
      const activeIndex = findActiveRollbackChainIndex(chain);
      const active = activeIndex >= 0 ? chain[activeIndex] : undefined;
      if (!active) {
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
      // previous_content 为 null = apply 前磁盘上没有这个文件（create 首次应用）。
      // 1125 口径：不是「无快照不可回退」，而是撤销这次进化 —— 删掉它新建的技能。
      // 撤销要删文件，先要用户确认（needsConfirm 两段式）。
      if (active.previousContent === null) {
        if (!params.confirmRevoke) {
          return {
            status: "needsConfirm",
            revokeKind: "create",
          } satisfies RollbackOutcome;
        }
        return await revokeCreatedSkill(params, {
          store,
          proposalId: active.proposalId,
          sequence: active.sequence,
        });
      }

      // 版本标签（1125 口径）：恢复的内容是「链上前一行那条提案」的产出 ——
      // 取它的 proposedVersion，与看板卡片外显同口径。链上没有更早的行 =
      // 恢复的是进化前原始版本 ⇒ revoked（撤销这次进化），不带版本号。
      // 1125（用户口径）：撤销路线要先弹确认（needsConfirm 两段式）——
      // 判定挪到写盘之前，未确认时磁盘与链状态原封不动。
      const previousEntry = activeIndex > 0 ? chain[activeIndex - 1] : undefined;
      const revoked = !previousEntry;
      if (revoked && !params.confirmRevoke) {
        return {
          status: "needsConfirm",
          revokeKind: "update",
        } satisfies RollbackOutcome;
      }

      // 边界判定 + 读写盘用原始路径（见函数头 1125b 注释）；链主键用 skillFile。
      assertInsideWorkspace(params.workspaceDir, rawSkillFile, "skill file");
      const currentContent = await readWorkspaceSkillFile(rawSkillFile);
      if (currentContent === null) {
        return { status: "skipped", reason: "target skill is missing" } satisfies RollbackOutcome;
      }

      // 写回上一版内容（走同一套 prepare → apply，保证 symlink 策略与
      // 支持文件校验和正常 apply 一致）。
      const mutation = await prepareWorkspaceSkillMutation({
        workspaceDir: params.workspaceDir,
        skillDir: params.proposal.target.skillDir,
        skillFile: rawSkillFile,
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

      await finalizeRollbackEffects(params, {
        skillFile: rawSkillFile,
        store,
        undoneProposalId: active.proposalId,
      });

      const restoredVersion = previousEntry
        ? readProposalProposedVersion(previousEntry.proposalId, store)
        : undefined;

      log.info(`rolled back ${skillFile} from sequence ${active.sequence}`);
      return {
        status: "ok",
        restoredFrom: active,
        restoredSequence: active.sequence,
        ...(restoredVersion ? { restoredVersion } : {}),
        ...(revoked ? { revoked: true } : {}),
      } satisfies RollbackOutcome;
    },
    store,
  );
}

/**
 * 链空时的老表兜底：`skill_workshop_proposal_rollbacks`（apply 一向会写，
 * S4 之前与之后都是）。快照在 → 恢复 apply 前内容（update）/ 删除新建技能
 * （create）；老表也没有 → 真·无可回退（沿用 "no rollback chain" reason，
 * 前端文案不变）。
 */
async function rollbackViaLegacySnapshot(
  params: {
    workspaceDir: string;
    targetSkillFile: string;
    agentId?: string;
    proposal: SkillProposalRecord;
    symlinkPolicy: {
      allowWrites: boolean;
      allowedTargetRealPaths: readonly string[];
    };
    confirmRevoke?: boolean;
    env?: NodeJS.ProcessEnv;
  },
  store: OpenClawStateDatabaseOptions,
  now: number,
): Promise<RollbackOutcome> {
  // 原始路径做边界/读写（1125b symlink 修复，见 rollbackSkillVersion 头注释）。
  const rawSkillFile = path.resolve(params.targetSkillFile);
  const legacy = await readSkillProposalRollback(params.proposal.id, { env: store.env });
  if (!legacy) {
    return {
      status: "skipped",
      reason: "no rollback chain for this skill",
    } satisfies RollbackOutcome;
  }
  // 月窗口同款：按被回退提案的 applied_at 判（record 上有）。
  const appliedAtMs = params.proposal.appliedAt
    ? Date.parse(params.proposal.appliedAt)
    : Number.NaN;
  if (Number.isFinite(appliedAtMs) && now - appliedAtMs > ROLLBACK_CHAIN_MAX_AGE_MS) {
    return {
      status: "skipped",
      reason: "active version is older than the 30-day rollback window",
    } satisfies RollbackOutcome;
  }

  if (legacy.previousContent != null) {
    // 撤销路线（无更早 applied 提案 = 进化前原始版本）先要用户确认。
    const restoredVersion = readPreviousAppliedProposalVersion({
      skillFile: canonicalizePath(params.targetSkillFile),
      excludeProposalId: params.proposal.id,
      ...(params.proposal.appliedAt ? { beforeAppliedAt: params.proposal.appliedAt } : {}),
      store,
    });
    if (!restoredVersion && !params.confirmRevoke) {
      return {
        status: "needsConfirm",
        revokeKind: "update",
      } satisfies RollbackOutcome;
    }

    assertInsideWorkspace(params.workspaceDir, rawSkillFile, "skill file");
    const currentContent = await readWorkspaceSkillFile(rawSkillFile);
    if (currentContent === null) {
      return { status: "skipped", reason: "target skill is missing" } satisfies RollbackOutcome;
    }
    const mutation = await prepareWorkspaceSkillMutation({
      workspaceDir: params.workspaceDir,
      skillDir: params.proposal.target.skillDir,
      skillFile: rawSkillFile,
      content: legacy.previousContent,
      mode: "update",
      symlinkPolicy: params.symlinkPolicy,
    });
    await applyWorkspaceSkillMutation(mutation);

    await finalizeRollbackEffects(params, {
      skillFile: rawSkillFile,
      store,
      undoneProposalId: params.proposal.id,
    });

    log.info(`rolled back ${rawSkillFile} via legacy snapshot`);
    return {
      status: "ok",
      ...(restoredVersion ? { restoredVersion } : { revoked: true }),
    } satisfies RollbackOutcome;
  }

  // create（apply 前磁盘无此文件）：撤销 = 删除这次进化新建的技能目录。
  // 删文件，先要用户确认（needsConfirm 两段式）。
  if (!params.confirmRevoke) {
    return {
      status: "needsConfirm",
      revokeKind: "create",
    } satisfies RollbackOutcome;
  }
  return await revokeCreatedSkill(params, {
    store,
    proposalId: params.proposal.id,
    legacySupportFiles: legacy.supportFiles,
  });
}

/**
 * 撤销一次 create 进化：删除这次进化新建的 SKILL.md（+ 老表记着的、由本次
 * 进化新建的支持文件），目录清空则一并删掉（留用户后放进去的文件 ——
 * ENOTEMPTY/EEXIST/ENOENT 吞掉，collection-rollback 同款手法）。
 */
async function revokeCreatedSkill(
  params: {
    workspaceDir: string;
    targetSkillFile: string;
    agentId?: string;
    proposal: SkillProposalRecord;
    env?: NodeJS.ProcessEnv;
  },
  context: {
    store: OpenClawStateDatabaseOptions;
    proposalId: string;
    sequence?: number;
    legacySupportFiles?: SkillProposalRollback["supportFiles"];
  },
): Promise<RollbackOutcome> {
  // 原始路径做边界/删除（1125b symlink 修复）：canonicalize 会把穿过
  // workspace-main/skills symlink 的路径解析到市场目录，边界判定必炸。
  const rawSkillFile = path.resolve(params.targetSkillFile);
  const skillDir = path.resolve(params.proposal.target.skillDir);
  assertInsideWorkspace(params.workspaceDir, rawSkillFile, "skill file");
  assertInsideWorkspace(params.workspaceDir, skillDir, "skill directory");
  // 链主键（链行存在则标记回退）用 canonicalize 口径。
  const chainSkillFile = canonicalizePath(params.targetSkillFile);
  const currentContent = await readWorkspaceSkillFile(rawSkillFile);
  if (currentContent === null) {
    return { status: "skipped", reason: "target skill is missing" } satisfies RollbackOutcome;
  }

  // 删 SKILL.md —— removePathWithinRoot 是 junction 安全原语（不会穿 root），
  // 与 collection-rollback 删目录同一套。
  await removePathWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: relativeWorkspacePath(params.workspaceDir, rawSkillFile),
    recursive: false,
    force: false,
  });
  // 老表记着的支持文件：existed:false = 本次进化新建的，一并移除（best-effort）。
  for (const file of context.legacySupportFiles ?? []) {
    if (file.existed) continue;
    const supportPath = path.join(skillDir, ...file.path.split("/"));
    await removePathWithinRoot({
      rootDir: params.workspaceDir,
      relativePath: relativeWorkspacePath(params.workspaceDir, supportPath),
      recursive: false,
      force: true,
    }).catch((error: unknown) => {
      log.warn(`remove rolled-back support file ${file.path} failed: ${String(error)}`);
    });
  }
  // 目录清空才删（fs.rmdir 对非空目录报 ENOTEMPTY —— 吞掉，等于「留用户文件」）。
  await fs.rmdir(skillDir).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") {
      throw error;
    }
  });

  // 链行存在则一并标记回退（链上 create 首次应用的路径）。
  const sequence = context.sequence;
  if (sequence !== undefined) {
    const rolledBackAt = new Date().toISOString();
    runOpenClawStateWriteTransaction(({ db }) => {
      const tx = getNodeSqliteKysely<RollbackChainDatabase>(db);
      executeSqliteQuerySync(
        db,
        tx
          .updateTable("skill_workshop_rollback_chain")
          .set({ rolled_back_at: rolledBackAt })
          .where("target_skill_file", "=", chainSkillFile)
          .where("sequence", "=", sequence),
      );
    }, context.store);
  }

  await finalizeRollbackEffects(params, {
    skillFile: rawSkillFile,
    store: context.store,
    undoneProposalId: context.proposalId,
  });

  log.info(`revoked create evolution ${rawSkillFile} (proposal ${context.proposalId})`);
  return {
    status: "ok",
    revoked: true,
    ...(sequence !== undefined ? { restoredSequence: sequence } : {}),
  } satisfies RollbackOutcome;
}

/**
 * 回退/撤销成功后的统一收尾（链上与老表兜底共用）：
 * - 被退掉的这次进化 applied → **rejected（不采纳）**（1125 用户口径：已应用
 *   的提案点回退、且已是最早版本时 = 对这条进化说「不采纳」，与看板「不采纳」
 *   按钮同一终态；正常逐级回退退掉的提案同理——它的产出已不在磁盘上）。
 *   rejectedAt + statusReason 留痕，事件 type "rejected"；
 * - 清计数（约束 3）；
 * - 该技能的 pending 提案全部置 stale（1118 口径，防 apply 撤销用户的回退）；
 * - bump 技能快照版本，让引擎侧技能列表感知磁盘变化（apply 同款；此前
 *   rollback 漏了这一步）。
 */
async function finalizeRollbackEffects(
  params: {
    workspaceDir: string;
    targetSkillFile: string;
    agentId?: string;
    proposal: SkillProposalRecord;
    env?: NodeJS.ProcessEnv;
  },
  context: {
    skillFile: string;
    store: OpenClawStateDatabaseOptions;
    undoneProposalId: string;
  },
): Promise<void> {
  markAppliedProposalRejectedAfterRollback(context.undoneProposalId, context.store);
  clearAppliedVerdictsForSkill(context.skillFile, context.store);
  await markPendingProposalsStaleAfterRollback(
    {
      workspaceDir: params.workspaceDir,
      targetSkillFile: params.targetSkillFile,
      proposal: params.proposal,
      ...(params.agentId ? { agentId: params.agentId } : {}),
      ...(params.env ? { env: params.env } : {}),
    },
    context.store,
  );
  bumpSkillsSnapshotVersion({
    workspaceDir: params.workspaceDir,
    reason: "workshop",
    changedPath: context.skillFile,
  });
}

/** applied → rejected（回退 = 不采纳这次进化）。其他状态不动（pending 由 markPending…收口）。 */
function markAppliedProposalRejectedAfterRollback(
  proposalId: string,
  store: OpenClawStateDatabaseOptions,
): boolean {
  const stored = readStoredProposal(proposalId, { env: store.env });
  if (!stored || stored.record.status !== "applied") {
    return false;
  }
  const now = new Date().toISOString();
  const rejected: SkillProposalRecord = {
    ...stored.record,
    status: "rejected",
    updatedAt: now,
    rejectedAt: now,
    statusReason: "Rolled back: this evolution was rejected by rollback.",
  };
  const event = createSkillProposalEvent({
    record: rejected,
    type: "rejected",
    occurredAt: now,
  });
  runOpenClawStateWriteTransaction(({ db }) => {
    updateProposal(db, stored.row, rejected);
    appendSkillProposalEvent(db, event);
  }, store);
  return true;
}

/** 读一条提案的 proposedVersion（record 缺失 / 解析失败返回 undefined）。 */
function readProposalProposedVersion(
  proposalId: string,
  store: OpenClawStateDatabaseOptions,
): string | undefined {
  return readStoredProposal(proposalId, { env: store.env })?.record.proposedVersion;
}

/**
 * 老表兜底路径的版本标签：同一目标文件上、applied_at 早于被回退提案的
 * **最近一条 applied 提案** 的 proposedVersion（它的产出就是即将恢复的内容）。
 * 没有 ⇒ 进化前原始版本（撤销语义，无版本号）。
 */
function readPreviousAppliedProposalVersion(params: {
  skillFile: string;
  excludeProposalId: string;
  beforeAppliedAt?: string;
  store: OpenClawStateDatabaseOptions;
}): string | undefined {
  const { database, kysely } = chainDb(params.store);
  if (!tableExists(database.db, "skill_workshop_proposals")) {
    return undefined;
  }
  const rows = executeSqliteQuerySync(
    database.db,
    kysely.selectFrom("skill_workshop_proposals").selectAll(),
  ).rows;
  let best: { appliedAt: string; version: string } | undefined;
  for (const row of rows) {
    const record = parseSkillProposalRow(row);
    if (!record || record.id === params.excludeProposalId) continue;
    if (record.status !== "applied") continue;
    if (path.resolve(record.target.skillFile) !== path.resolve(params.skillFile)) continue;
    if (!record.appliedAt) continue;
    if (params.beforeAppliedAt && record.appliedAt >= params.beforeAppliedAt) continue;
    if (!best || record.appliedAt > best.appliedAt) {
      best = { appliedAt: record.appliedAt, version: record.proposedVersion };
    }
  }
  return best?.version;
}

/** 目标路径必须位于 workspace 内，返回相对路径（供 removePathWithinRoot）。 */
function relativeWorkspacePath(workspaceDir: string, target: string): string {
  const relativePath = path.relative(path.resolve(workspaceDir), path.resolve(target));
  if (
    !relativePath ||
    relativePath === ".." ||
    path.isAbsolute(relativePath) ||
    relativePath.startsWith(`..${path.sep}`)
  ) {
    throw new Error(`Path must be inside the workspace: ${target}`);
  }
  return relativePath;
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
