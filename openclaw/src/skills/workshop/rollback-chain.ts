/**
 * 2026-11-17/18 技能自进化 S4（算法 §4.7）：多级链式版本回退。
 *
 * 2026-11-25 修订：
 *   - ok 时结果带 `restoredVersion`（上一条提案的 proposedVersion，与看板
 *     卡片外显的 V2.0 同口径），前端弹「已经回退至 V1.0 版本」；
 *   - 修复逐级回退 bug：活跃版本此前取链尾（chain[length-1]），第一次回退后
 *     链尾已标 rolled_back_at，第二次必命中「all versions already rolled
 *     back」防御分支 —— 注释宣称的 V4→V3→V2 第二跳就断。改为取最后一条
 *     「未回退」的链行；
 *   - 1125b：边界判定/读写盘用**原始** skillFile（workspace-main/skills 是
 *     指向市场目录 NextWorkDev\SKILLs 的 symlink，canonicalize 后必炸
 *     "must stay inside the workspace"）；canonicalizePath 只用于链表主键
 *     对齐（apply 写链时 canonicalize 过，读链必须同口径）；
 *   - 1125c（产品推翻撤销线）：最后一个版本（链空 / 无快照）回退维持**原版**
 *     行为——skipped 带原 reason（no rollback chain / no content snapshot），
 *     前端照旧弹灰提示；不做撤销/不采纳、不删技能、提案状态不变（保持
 *     applied）。此前实现过的 revoked / needsConfirm / confirmRevoke /
 *     老表兜底 / 回退后置 rejected 整条「不采纳」线已删除。
 *
 * 场景：用户审批提案 → 技能改到磁盘 → 用了一阵发现改坏了 → 退回到上一版本。
 *
 * 链条表达（为什么不是改老表主键）：
 * 算法原文写「`skill_workshop_proposal_rollbacks` 主键从 `proposal_id` 改为
 * `(target_skill_file, sequence)`」，但改主键是破坏性 schema 变更，违反
 * `openclaw/AGENTS.md` 的 additive 同版本前提。2026-11-17 用户拍板「新建表，
 * 老表不动」—— 老表继续服务现有的单条快照读写，
 * 本文件写的 `skill_workshop_rollback_chain` 只承载「多级链」。
 *
 * 四个安全约束（算法原文）：
 * 1. 只有 applied 状态可回退；
 * 2. 超过 30 天的版本不可回退（月窗口，按 **applied_at** 判 —— 不是 written_at，
 *    后者是快照写入时刻，pending 期可达数天）；
 * 3. 回退后计数从回退时刻重新开始（清 `skill_usage_sessions.applied_status`）；
 * 4. 首次应用写入 seq=1（市场原始版本快照），保证最底线可回退。
 */
import path from "node:path";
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
import { bumpSkillsSnapshotVersion } from "../runtime/refresh-state.js";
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
import { readStoredProposal } from "./store-sqlite-record.js";
import { ensureSkillWorkshopSchema } from "./store-sqlite-schema.js";
import type { SkillProposalRecord, SkillProposalRollbackChainSummary } from "./types.js";

const log = createSubsystemLogger("skills/workshop");

/** 月窗口：只能回退到最近 30 天内应用过的版本（算法 §4.7）。 */
export const ROLLBACK_CHAIN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;

type RollbackChainDatabase = Pick<
  OpenClawStateDatabase,
  "skill_workshop_rollback_chain"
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
 * 1127：读写链之前先保证链表存在（治本的另一半）。
 *
 * 只补建表语句还不够 —— 链表的读写函数此前**不自带**建表保证，全靠「之前有
 * 别的调用顺带触发过 `ensureSkillWorkshopSchema`」这个隐含前提。前提一旦不成立
 * （新装机器首次调用、调用顺序调整），就会重演「静默跳过、数据不丢但永远读不到」。
 * 所以这里显式 ensure，读写链的路径自给自足。
 *
 * 走 `ensureSkillWorkshopSchema`（而不是只调链表专用的那个）：链表的
 * proposal_id 有外键指向 skill_workshop_proposals，全新机器首次调用时必须先把
 * 工坊全表建齐。它内部在「本连接已建过」的缓存命中时会再调一次**不看缓存**的
 * `ensureRollbackChainTable` —— 所以每次走到这里，链表都真的存在。
 *
 * 传了外部 `database` 句柄或只读打开时不能建表（外部句柄的调用方自己负责建表，
 * 只读场景读不到就按空处理）—— 这两种情况原样返回。
 */
function ensureChainSchema(options: OpenClawStateDatabaseOptions = {}): void {
  if (options.database || options.readOnly) {
    return;
  }
  ensureSkillWorkshopSchema(options.env ? { env: options.env } : {});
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
  ensureChainSchema(params.store);
  const { database } = chainDb(params.store);
  if (!tableExists(database.db, "skill_workshop_rollback_chain")) {
    // 1127：走到这里说明 ensure 没能建出表（只读句柄 / 传了外部 database）。
    // 以前这里静默 return null —— 正是链表十年没人发现的洞。必须留痕。
    log.warn(
      `rollback chain table unavailable; skip chain entry for proposal ${params.proposalId} ` +
        `(store readOnly=${Boolean(params.store?.readOnly)} externalDb=${Boolean(params.store?.database)})`,
    );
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
  ensureChainSchema(options);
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

/**
 * 1127：给详情接口组装「回退链摘要」—— 前端点「回退上一版」前的唯一判据来源。
 *
 * 为什么必须由引擎给（而不是前端从清单推断）：渲染层对提案清单做过
 * `dedupeProposals`，每个技能只留最新一条已采纳提案。前端据此判断「有没有
 * 更早的已采纳版本」时，旧版本（v3）根本不在清单里 ⇒ 误判成「最后一版」⇒
 * 绕过确认窗直接调 rollback，而本模块的链是完整的，于是真把版本退掉了。
 * 界面清单 ≠ 回退链，两边数据源本来就不同，不能互相推断。
 *
 * 口径与 `rollbackSkillVersion` 完全同一套（同一个 `listRollbackChain`、同一个
 * `findActiveRollbackChainIndex`），保证「确认窗说能退」和「引擎实际能退」一致：
 * - active  = 最后一条未回退的链行（全部已回退时省略）；
 * - previous = active 在链上的前一条（active 已是第一条 = 最后一版时省略）。
 *
 * 版本号一律读提案记录里真实存储的 `proposedVersion`，不做任何推算
 * （版本号是标签不是算术：v0.34 减一没有意义，算出来的版本也可能根本不存在）。
 * 提案记录缺失 / 解析失败时省略 version，前端只显示能读到的那部分。
 *
 * 纯读、不改任何状态；链表读不到（只读句柄等）返回 undefined。
 */
export function buildRollbackChainSummary(
  targetSkillFile: string,
  options: OpenClawStateDatabaseOptions & { now?: number } = {},
): SkillProposalRollbackChainSummary | undefined {
  const skillFile = canonicalizePath(targetSkillFile);
  const chain = listRollbackChain({ targetSkillFile: skillFile }, options);
  if (chain.length === 0) {
    return undefined;
  }
  const versionOf = (proposalId: string): string | undefined => {
    try {
      const version = readStoredProposal(proposalId, { env: options.env })?.record.proposedVersion;
      return version?.trim() ? version.trim() : undefined;
    } catch {
      // 单条提案记录坏了不该拖垮整个详情；这一条就不带版本号。
      return undefined;
    }
  };
  const toVersionRef = (entry: RollbackChainEntry) => {
    const version = versionOf(entry.proposalId);
    return {
      sequence: entry.sequence,
      proposalId: entry.proposalId,
      ...(version ? { version } : {}),
    };
  };
  const activeIndex = findActiveRollbackChainIndex(chain);
  const active = activeIndex >= 0 ? chain[activeIndex] : undefined;
  const entries = chain.map((entry) => {
    const version = versionOf(entry.proposalId);
    return {
      sequence: entry.sequence,
      proposalId: entry.proposalId,
      ...(version ? { version } : {}),
      appliedAt: entry.appliedAt,
      rolledBackAt: entry.rolledBackAt,
    };
  });
  if (!active) {
    // 整条链都已回退：没有活跃版本 ⇒ 退不了。
    return { entries, canRollback: false };
  }
  const previousEntry = activeIndex > 0 ? chain[activeIndex - 1] : undefined;

  // —— 以下闸逐条对应 rollbackSkillVersion 里 return ok 之前的判定，口径必须一致 ——
  // 1128 产品口径：回退只有两种表现 —— 能退 ⇒ 弹确认窗；不能退 ⇒ 弹
  // 「该技能暂无可回退的版本」。不允许出现「不弹窗、直接回退、toast 报成功」。
  // 此前判据是「活跃版本前面还有链记录」，比回退函数严：市场自带技能的首次
  // 进化（update 型 v1）链上只有一条、却带着采纳前内容的快照 ⇒ 前端不弹窗、
  // 引擎真退了（1128 现场 pdf）。
  // 闸 b) 月窗口：按 applied_at 判（与回退函数同一个常量、同一种比较）。
  const appliedAtMs = active.appliedAt ? Date.parse(active.appliedAt) : Number.NaN;
  const now = options.now ?? Date.now();
  const withinWindow = !(
    Number.isFinite(appliedAtMs) &&
    now - appliedAtMs > ROLLBACK_CHAIN_MAX_AGE_MS
  );
  // 闸 c) 有快照：previousContent === null = create 首次应用，无可恢复内容。
  const hasSnapshot = active.previousContent !== null;
  const canRollback = withinWindow && hasSnapshot;

  if (!canRollback) {
    return {
      entries,
      active: toVersionRef(active),
      canRollback: false,
      ...(previousEntry ? { previous: toVersionRef(previousEntry) } : {}),
    };
  }
  // 能退：target 指向退回去的那一版。
  //   前面有链记录 ⇒ 前一条的 proposedVersion（V4.0 → V3.0）；
  //   是链上第一条但有快照 ⇒ 退回采纳前的初始内容，没有提案版本号 ⇒ isInitial。
  const target = previousEntry
    ? { ...toVersionRef(previousEntry), isInitial: false }
    : { sequence: 0, proposalId: "", isInitial: true };
  return {
    entries,
    active: toVersionRef(active),
    ...(previousEntry ? { previous: toVersionRef(previousEntry) } : {}),
    canRollback: true,
    target,
  };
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
      restoredFrom: RollbackChainEntry;
      restoredSequence: number;
      /**
       * 回退后生效的版本标签（如 "v2"）—— 与看板卡片外显的
       * record.proposedVersion 同口径，前端补成 V2.0 展示。
       */
      restoredVersion?: string;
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
 * 链空 / 活跃版本无快照（1125c 产品口径：维持原版行为）：skipped 带原 reason
 * —— 前端照旧弹「该技能还没有可回退的历史版本」/「上一版本没有保存快照，
 * 无法回退」灰提示；磁盘与提案状态不动，不做撤销/不采纳。
 *
 * 校验顺序（都在写盘之前，失败即中止且不改任何状态）：
 * 1. 链非空；
 * 2. 活跃版本必须在 30 天窗口内（`applied_at` 距今）；
 * 3. 活跃版本必须带 `previous_content` 快照（没有快照就退不了）。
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
  // 1127：出口统一留痕。回退被跳过（skipped）以前**一行日志都不打**，排查
  // 「暂无可回退的版本」时网关日志里查不到任何线索，只能靠取证脚本翻库。
  // ok / skipped 都在这里记一笔；不改任何分支的判定与返回值。
  const outcome = await rollbackSkillVersionUnlogged(params);
  if (outcome.status === "skipped") {
    log.info(
      `rollback skipped for ${path.resolve(params.targetSkillFile)}: ${outcome.reason}`,
    );
  }
  return outcome;
}

async function rollbackSkillVersionUnlogged(params: {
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
        return {
          status: "skipped",
          reason: "no rollback chain for this skill",
        } satisfies RollbackOutcome;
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
      // 无快照 = create 首次应用（apply 前磁盘上没有这个文件）—— 无可恢复
      // 内容（1125c：原版行为，不做撤销删技能）。
      if (active.previousContent === null) {
        return {
          status: "skipped",
          reason: "active version has no content snapshot",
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

      // 回退后计数从回退时刻重新开始（算法安全约束 3）。
      clearAppliedVerdictsForSkill(rawSkillFile, store);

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

      // bump 技能快照版本，让引擎侧技能列表感知磁盘变化（apply 同款；1125 补，
      // 此前 rollback 漏了这一步）。
      bumpSkillsSnapshotVersion({
        workspaceDir: params.workspaceDir,
        reason: "workshop",
        changedPath: rawSkillFile,
      });

      // 版本标签（1125 口径）：恢复的内容是「链上前一行那条提案」的产出 ——
      // 取它的 proposedVersion，与看板卡片外显同口径；链上没有更早的行
      // （首次进化）就不带版本号，前端弹「已回退到上一版！」。
      const previousEntry = activeIndex > 0 ? chain[activeIndex - 1] : undefined;
      const restoredVersion = previousEntry
        ? readProposalProposedVersion(previousEntry.proposalId, store)
        : undefined;

      log.info(`rolled back ${skillFile} from sequence ${active.sequence}`);
      return {
        status: "ok",
        restoredFrom: active,
        restoredSequence: active.sequence,
        ...(restoredVersion ? { restoredVersion } : {}),
      } satisfies RollbackOutcome;
    },
    store,
  );
}

/** 读一条提案的 proposedVersion（record 缺失 / 解析失败返回 undefined）。 */
function readProposalProposedVersion(
  proposalId: string,
  store: OpenClawStateDatabaseOptions,
): string | undefined {
  return readStoredProposal(proposalId, { env: store.env })?.record.proposedVersion;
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
