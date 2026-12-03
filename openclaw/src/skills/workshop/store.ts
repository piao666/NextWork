import crypto from "node:crypto";
import path from "node:path";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { FsSafeError, root, type ReadResult, type Root } from "../../infra/fs-safe.js";
import {
  executeSqliteQuerySync,
  executeSqliteQueryTakeFirstSync,
  getNodeSqliteKysely,
} from "../../infra/kysely-sync.js";
import { logWarn } from "../../logger.js";
import { runOpenClawStateWriteTransaction } from "../../state/openclaw-state-db.js";
import { OpenClawStateLeaseError } from "../../state/openclaw-state-lease.js";
import { normalizeSkillIndexName } from "../discovery/skill-index.js";
import {
  assertInsideWorkspace,
  assertWorkspaceSkillSupportPathSetIsFileOnly,
  MAX_WORKSPACE_SKILL_SUPPORT_FILE_BYTES,
  normalizeWorkspaceSkillSupportPath,
  readWorkspaceSkillFile,
} from "../lifecycle/workspace-skill-write.js";
import {
  cleanupSkillProposalGenerations,
  discardSkillProposalGeneration,
  proposalBundleRelativePath,
  resolveSkillWorkshopStateDir,
  stageSkillProposalGeneration,
} from "./proposal-generation.js";
import { hashSkillProposalContent } from "./proposal-hash.js";
import { reconcileInterruptedSkillProposalApply } from "./reconcile-transition.js";
import { rubricGateRejectsProposalContent } from "./rubric-compare-evaluator.js";
import { hashSkillProposalRevision } from "./revision-hash.js";
import {
  assertProposalId,
  MAX_PROPOSAL_SUPPORT_FILES,
  PROPOSAL_DRAFT_FILE,
} from "./store-record.js";
import { appendSkillProposalEvent, type NewSkillProposalEvent } from "./store-sqlite-event.js";
import {
  insertProposal,
  parseSkillProposalRow,
  readStoredProposal,
  updateProposal,
} from "./store-sqlite-record.js";
import { readSkillProposalRollback } from "./store-sqlite-rollback.js";
import {
  databaseOptions,
  ensureSkillWorkshopSchema,
  openSkillWorkshopStore,
  type SkillProposalRow,
  type SkillWorkshopDatabase,
  type SkillWorkshopStoreOptions,
} from "./store-sqlite-schema.js";
import {
  commitPendingSkillProposalTransition,
  readCommittedSkillProposalTransition,
} from "./store-sqlite-transition.js";
import { TARGET_LEASE_READ_WAIT_MS, withSkillProposalTargetLock } from "./target-lock.js";
import {
  SKILL_WORKSHOP_MANIFEST_SCHEMA,
  type PreparedSkillProposalSupportFile,
  type SkillProposalManifest,
  type SkillProposalManifestEntry,
  type SkillProposalReadResult,
  type SkillProposalRecord,
  type SkillProposalRollback,
  type SkillProposalSupportFileInput,
  type SkillProposalEvent,
} from "./types.js";

const MAX_PROPOSAL_BYTES = 1024 * 1024;
const MAX_PROPOSAL_SUPPORT_FILES_TOTAL_BYTES = 2 * 1024 * 1024;
export {
  MAX_PROPOSAL_SUPPORT_FILES,
  validateSkillProposalRecord,
  validateSkillProposalRollback,
} from "./store-record.js";
export { hashSkillProposalContent } from "./proposal-hash.js";
export { readSkillProposalRollback };
export { withSkillProposalTargetLock };

type SkillProposalLookupScope = {
  agentId?: string;
  workspaceDir?: string;
};

type SkillProposalReadOptions = {
  config?: OpenClawConfig;
  reconcile?: boolean;
  /**
   * 拿不到目标锁时，降级为「返回库里现存的内容」而不是报错。
   *
   * 【2026-12-01】默认 false，行为不变。只有**页面读取**（列表 / 详情）传 true。
   *
   * 为什么需要它：`readSkillProposal` 默认在目标锁里读（保证读到的是一致状态）。
   * 但模型在对话里建 / 改提案时，会长时间占着同一个技能的锁（一个对话能跑十几分钟，
   * 且每 20 秒续租）。这期间页面来读 ——
   *   · 读列表会对**每一条待处理提案**各拿一次锁，其中一条被占 ⇒ 整个列表卡住；
   *   · 客户端 20 秒超时放弃，引擎侧实测等了 146 秒才报错。
   * 后果就是「采纳按钮一直灰、提示数据没读取到」，测试完全没法操作。
   *
   * 为什么降级是安全的：锁保护的是**技能文件**，不是提案记录。提案的标题 / 描述 /
   * 版本号存在库里，读库不需要锁。在锁里读防的是「正在应用的那一瞬间读到半截状态」，
   * 而这种不一致由两道既有机制兜住：
   *   ① `reconcileInterruptedApply` 在拿锁**之前**已经跑过（见函数体）；
   *   ② 真正要改技能文件的操作（apply / revise / rollback）自己会拿锁，并在锁内
   *      用 `reconcile: false` 重读（service-query.ts:254），不依赖这里的强一致。
   * 对账晚一次没有坏处：最坏是页面上多显示一会儿「已过期」的旧状态，下次读到再更正。
   *
   * ⚠️ 只识别「等锁超时」这一种（`OPENCLAW_STATE_LEASE_TIMEOUT`）。
   *    锁存储本身坏了（`…_STORAGE_FAILED`）、被中止（`…_ABORTED`）仍然照旧抛错，
   *    不能把「读不出来」也包装成「读到了」。
   */
  tolerateLockTimeout?: boolean;
};

/** Creates a stable proposal id from skill name, date, and random suffix. */
export function createSkillProposalId(name: string, now = new Date()): string {
  const normalized = normalizeSkillIndexName(name) || "skill";
  const date = now.toISOString().slice(0, 10).replaceAll("-", "");
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  return `${normalized.slice(0, 60)}-${date}-${suffix}`;
}

function contentSizeBytes(content: string): number {
  return Buffer.byteLength(content, "utf8");
}

function assertSkillProposalContentSize(content: string): void {
  if (contentSizeBytes(content) > MAX_PROPOSAL_BYTES) {
    throw new Error("Skill proposal is too large.");
  }
}

export function prepareSkillProposalSupportFiles(
  input: readonly SkillProposalSupportFileInput[] | undefined,
): PreparedSkillProposalSupportFile[] {
  if (!input || input.length === 0) {
    return [];
  }
  if (input.length > MAX_PROPOSAL_SUPPORT_FILES) {
    throw new Error(`A skill proposal can include at most ${MAX_PROPOSAL_SUPPORT_FILES} files.`);
  }
  const seen = new Set<string>();
  let totalBytes = 0;
  const files: PreparedSkillProposalSupportFile[] = [];
  for (const file of input) {
    const filePath = normalizeWorkspaceSkillSupportPath(file.path);
    if (seen.has(filePath)) {
      throw new Error(`Duplicate support file path: ${filePath}`);
    }
    seen.add(filePath);
    const sizeBytes = contentSizeBytes(file.content);
    if (sizeBytes > MAX_WORKSPACE_SKILL_SUPPORT_FILE_BYTES) {
      throw new Error(`Support file is too large: ${filePath}`);
    }
    if (file.content.includes("\0")) {
      throw new Error(`Support files must be UTF-8 text: ${filePath}`);
    }
    totalBytes += sizeBytes;
    if (totalBytes > MAX_PROPOSAL_SUPPORT_FILES_TOTAL_BYTES) {
      throw new Error("Skill proposal support files exceed the total size limit.");
    }
    files.push({
      path: filePath,
      sizeBytes,
      hash: hashSkillProposalContent(file.content),
      content: file.content,
    });
  }
  assertWorkspaceSkillSupportPathSetIsFileOnly(files.map((file) => file.path));
  return files;
}

export function resolveSkillProposalTarget(params: { workspaceDir: string; skillName: string }): {
  skillKey: string;
  skillDir: string;
  skillFile: string;
} {
  const skillKey = normalizeSkillIndexName(params.skillName);
  if (!skillKey) {
    throw new Error("Skill name must contain at least one letter or number.");
  }
  const skillDir = path.resolve(params.workspaceDir, "skills", skillKey);
  const skillFile = path.join(skillDir, "SKILL.md");
  assertInsideWorkspace(params.workspaceDir, skillDir, "skill directory");
  assertInsideWorkspace(params.workspaceDir, skillFile, "skill file");
  return { skillKey, skillDir, skillFile };
}

function isStoredProposalVisible(row: SkillProposalRow, scope: SkillProposalLookupScope): boolean {
  if (!scope.agentId) {
    return scope.workspaceDir
      ? path.resolve(row.workspace_dir) === path.resolve(scope.workspaceDir)
      : true;
  }
  if (row.owner_agent_id === scope.agentId) {
    return true;
  }
  return (
    row.owner_agent_id === null &&
    scope.workspaceDir !== undefined &&
    path.resolve(row.workspace_dir) === path.resolve(scope.workspaceDir)
  );
}

export class SkillProposalDraftMissingError extends Error {
  constructor(
    readonly proposalId: string,
    options?: ErrorOptions,
  ) {
    super(`Skill proposal draft is missing: ${proposalId}. Reject and re-propose it.`, options);
  }
}

export async function readSkillProposal(
  proposalId: string,
  options: SkillWorkshopStoreOptions = {},
  scope: SkillProposalLookupScope = {},
  readOptions: SkillProposalReadOptions = {},
): Promise<SkillProposalReadResult | null> {
  let stored = readStoredProposal(proposalId, options);
  if (!stored || !isStoredProposalVisible(stored.row, scope)) {
    return null;
  }
  if (readOptions.reconcile === false) {
    return await readSkillProposalBundle(stored.record, options);
  }
  if (await reconcileInterruptedApply(proposalId, options, readOptions.config)) {
    stored = readStoredProposal(proposalId, options);
    if (!stored || !isStoredProposalVisible(stored.row, scope)) {
      return null;
    }
  }
  // 读之前再取一次库里的记录：对账可能已经改了它（例如标成 stale）。
  const readUnderLock = async (): Promise<SkillProposalReadResult | null> => {
    const current = readStoredProposal(proposalId, options);
    return current && isStoredProposalVisible(current.row, scope)
      ? await readSkillProposalBundle(current.record, options)
      : null;
  };
  try {
    // 降级读取用短等待：锁空闲就照常在锁内读，被占就马上降级，不在每条提案上耗 5 秒。
    return await withSkillProposalTargetLock(
      stored.record,
      readUnderLock,
      options,
      readOptions.tolerateLockTimeout === true ? TARGET_LEASE_READ_WAIT_MS : undefined,
    );
  } catch (error) {
    // 【2026-12-01】页面读取 + 只是「等锁超时」⇒ 降级为读库里现存的内容（理由见
    // `tolerateLockTimeout` 的注释）。其余错误（锁存储坏了 / 被中止 / 读文件失败）照旧抛。
    if (
      readOptions.tolerateLockTimeout === true &&
      error instanceof OpenClawStateLeaseError &&
      error.code === "OPENCLAW_STATE_LEASE_TIMEOUT"
    ) {
      logWarn(
        `skill workshop: target lease busy for ${stored.record.target.skillKey}; serving stored proposal without re-reading under lock`,
      );
      return await readSkillProposalBundle(stored.record, options);
    }
    throw error;
  }
}

export async function readSkillProposalRecord(
  proposalId: string,
  options: SkillWorkshopStoreOptions = {},
  scope: SkillProposalLookupScope = {},
  readOptions: SkillProposalReadOptions = {},
): Promise<SkillProposalRecord | null> {
  let stored = readStoredProposal(proposalId, options);
  if (!stored || !isStoredProposalVisible(stored.row, scope)) {
    return null;
  }
  if (readOptions.reconcile !== false) {
    await reconcileInterruptedApply(proposalId, options, readOptions.config);
  }
  stored = readStoredProposal(proposalId, options);
  return stored && isStoredProposalVisible(stored.row, scope) ? stored.record : null;
}

/**
 * 同一目标技能上已有的**最高**提案版本号（任何状态都算）。
 *
 * 2026-10-31 需求方口径：「更新版本号」。此前每条 update 提案都从 `v1` 起算，
 * 于是同一个技能在库里会出现 v1/v2/v1/v2 这种交错（真机 pptx 的 5 条 pending 就是这样），
 * 用户在卡片上根本看不出哪条更新。改成接着该技能的既有历史往下排：
 * 已应用过 v2 的技能，下一条新提案就是 v3，与 revise 的 `nextProposalVersion` 同一条链。
 *
 * 找不到任何历史时返回 `undefined`，调用方按 `v1` 起算。
 */
export function readLatestProposalVersionForTarget(params: {
  workspaceDir: string;
  skillFile: string;
  store?: SkillWorkshopStoreOptions;
}): string | undefined {
  const { database, kysely } = openSkillWorkshopStore(params.store ?? {});
  // 2026-11-01 现场事故（单测暴露）：这里精简 select 写了 `proposed_version`，但那列
  // 只在 skill_workshop_proposal_events 表上（proposals 表没有），SQL 直接炸
  // `no such column: "proposed_version"`。且 parseSkillProposalRow 还要校验
  // kind/status/created_at 等行内列，精简列会让校验全判 null ⇒ 照 listStoredProposals
  // 用 selectAll()，proposedVersion 本来就从 record_json 里解析。
  const rows = executeSqliteQuerySync(
    database.db,
    kysely
      .selectFrom("skill_workshop_proposals")
      .selectAll()
      .where("workspace_dir", "=", path.resolve(params.workspaceDir)),
  ).rows;
  const targetFile = path.resolve(params.skillFile);
  let best: { version: string; rank: number } | undefined;
  for (const row of rows) {
    const parsed = parseSkillProposalRow(row);
    if (!parsed || path.resolve(parsed.target.skillFile) !== targetFile) {
      continue;
    }
    const rank = /^v(\d+)$/i.exec(parsed.proposedVersion.trim());
    const value = rank ? Number.parseInt(rank[1] ?? "0", 10) : 0;
    if (!Number.isSafeInteger(value)) {
      continue;
    }
    if (!best || value > best.rank) {
      best = { version: parsed.proposedVersion, rank: value };
    }
  }
  return best?.version;
}

/**
 * 2026-11-25（用户拍板，对齐《自进化对接方案》§六.1）：评分门控主闸——提案落库前
 * 对 candidate（提案正文全文）与 baseline（磁盘 SKILL.md 当前内容）跑 8 维静态
 * 对比，Δ < −8 抛错拒绝（提案不落库、不进列表；审阅 run 的模型收到错误反馈可
 * 换方向重拟）。降级放行：baseline 读不到（create 型目标技能未落盘、文件读失败）
 * 或评分器异常——与 apply 侧兜底 evaluator（rubric-compare-evaluator）同一口径。
 */
async function assertRubricGateForProposalContent(params: {
  targetSkillFile: string;
  candidateText: string;
}): Promise<void> {
  let baselineText: string | null = null;
  try {
    baselineText = await readWorkspaceSkillFile(params.targetSkillFile);
  } catch {
    return;
  }
  const gate = rubricGateRejectsProposalContent({
    candidateText: params.candidateText,
    baselineText,
  });
  if (gate?.blocked) {
    throw new Error(gate.reason);
  }
}

export async function writeSkillProposal(params: {
  record: SkillProposalRecord;
  content: string;
  supportFiles?: readonly PreparedSkillProposalSupportFile[];
  workspaceDir: string;
  ownerAgentId?: string;
  maxPending: number;
  event: NewSkillProposalEvent;
  store?: SkillWorkshopStoreOptions;
}): Promise<SkillProposalEvent> {
  assertProposalId(params.record.id);
  assertSkillProposalContentSize(params.content);
  ensureSkillWorkshopSchema(params.store);
  await stageSkillProposalGeneration(params);
  // 2026-11-25（用户拍板，对齐《自进化对接方案》§六.1）：评分门控主闸前移到
  // 落库前——Δ < -8 的提案「不进提案」（不落库），替代原先「落库后 apply 时
  // block」的形态（提案挂在列表里点不动，用户感知为 bug）。降级口径不变：
  // baseline 读不到（create 型目标技能未落盘/读失败）或评分异常一律放行。
  await assertRubricGateForProposalContent({
    targetSkillFile: params.record.target.skillFile,
    candidateText: params.content,
  });

  try {
    return runOpenClawStateWriteTransaction(
      ({ db }) => {
        const kysely = getNodeSqliteKysely<SkillWorkshopDatabase>(db);
        const existing = executeSqliteQueryTakeFirstSync(
          db,
          kysely
            .selectFrom("skill_workshop_proposals")
            .select("proposal_id")
            .where("proposal_id", "=", params.record.id),
        );
        if (existing) {
          throw new Error(`Skill proposal already exists: ${params.record.id}`);
        }
        const count = executeSqliteQueryTakeFirstSync(
          db,
          kysely
            .selectFrom("skill_workshop_proposals")
            .select((eb) => eb.fn.countAll<number>().as("count"))
            .where("workspace_dir", "=", path.resolve(params.workspaceDir))
            .where("status", "in", ["pending", "quarantined"]),
        );
        if ((count?.count ?? 0) >= params.maxPending) {
          throw new Error(`Skill Workshop pending proposal limit reached (${params.maxPending}).`);
        }
        // 【2026-10-31 现场事故】同一目标技能只允许一条 pending 提案。
        //
        // 现场：1 分钟测试档下，pptx 在 07:41~07:55 攒出 **5 条 pending** update 提案，
        // 待处理页一屏全是同一个技能，而每条都绑定的是同一份 live body —— 用户无论采纳
        // 哪一条，其余四条立刻变成过时垃圾。根因是审阅官每轮都新建，从来不会去 revise
        // 已存在的那条（提示词里写了「有 pending 就 revise」，但模型并不总是照做）。
        // 提示词不可靠 ⇒ 在这里落硬约束：撞到已有 pending 时把**该提案 id** 告诉它，
        // 让它走 action=revise，而不是再开一条。
        //
        // 只对 update 生效：create 的 target 是尚不存在的技能，同一 slug 撞车本身就该由
        // 「Skill already exists」挡住；而 revise 走 replaceSkillProposalDraft，不经过这里。
        if (params.record.kind === "update") {
          // 用 JS 侧比对 target.skillFile 而不是在 SQL 里 json_extract：
          // Kysely 的 where 不接受裸表达式，而这个仓库里没有 sql`` 的既有用法，
          // pending 行本来就有上限（maxPending），全取回来比对代价可以忽略。
          //
          // 必须 selectAll() 而不是只取两列：`parseSkillProposalRow` 要拿整行做
          // record_json 与列值的交叉校验，少列直接是类型错（也会漏掉校验）。
          const pendingRows = executeSqliteQuerySync(
            db,
            kysely
              .selectFrom("skill_workshop_proposals")
              .selectAll()
              .where("workspace_dir", "=", path.resolve(params.workspaceDir))
              .where("status", "=", "pending"),
          ).rows;
          const targetFile = path.resolve(params.record.target.skillFile);
          const duplicate = pendingRows.find((row) => {
            const parsed = parseSkillProposalRow(row);
            return parsed ? path.resolve(parsed.target.skillFile) === targetFile : false;
          });
          if (duplicate) {
            throw new Error(
              `A pending proposal already exists for ${params.record.target.skillKey}: ${duplicate.proposal_id}. `
                + "Use action=revise with that proposal_id instead of creating another one.",
            );
          }
        }
        insertProposal(db, {
          record: params.record,
          ownerAgentId: params.ownerAgentId ?? params.record.origin?.agentId ?? null,
          workspaceDir: params.workspaceDir,
        });
        return appendSkillProposalEvent(db, params.event);
      },
      databaseOptions(params.store),
      { operationLabel: "skill-workshop.proposal.create" },
    );
  } catch (error) {
    const committed = readCommittedSkillProposalTransition({
      record: params.record,
      event: params.event,
      store: params.store,
    });
    if (committed) {
      return committed.event;
    }
    const authoritative = readStoredProposal(params.record.id, params.store);
    if (authoritative?.row.record_json === JSON.stringify(params.record)) {
      throw new Error("Created Skill Workshop proposal is missing its committed event.", {
        cause: error,
      });
    }
    await discardSkillProposalGeneration(params.record, params.store).catch(() => undefined);
    throw error;
  }
}

export async function replaceSkillProposalDraft(params: {
  expected: SkillProposalRecord;
  record: SkillProposalRecord;
  content: string;
  supportFiles?: readonly PreparedSkillProposalSupportFile[];
  event: NewSkillProposalEvent;
  store?: SkillWorkshopStoreOptions;
}): Promise<SkillProposalEvent> {
  assertProposalId(params.record.id);
  assertSkillProposalContentSize(params.content);
  await cleanupSkillProposalGenerations(params.expected, params.store).catch((error: unknown) => {
    logWarn(`skill-workshop: failed to clean unowned proposal generations: ${String(error)}`);
  });
  await stageSkillProposalGeneration(params);
  // 2026-11-25（用户拍板，同 writeSkillProposal 门控）：revise 草稿替换前同闸拦截
  // ——否则 V2 降分内容照样进提案列表，apply 被兜底 evaluator 拒绝时用户感知
  // 与新建提案被 block 完全同款（挂一个点不动的提案）。降级口径同上。
  await assertRubricGateForProposalContent({
    targetSkillFile: params.record.target.skillFile,
    candidateText: params.content,
  });

  let commit;
  try {
    commit = commitPendingSkillProposalTransition({
      expected: params.expected,
      record: params.record,
      event: params.event,
      store: params.store,
      operationLabel: "skill-workshop.revision.commit",
      invalidateRollback: true,
    });
  } catch (error) {
    const committed = readCommittedSkillProposalTransition({
      record: params.record,
      event: params.event,
      store: params.store,
    });
    if (!committed) {
      const authoritative = readStoredProposal(params.record.id, params.store);
      if (authoritative?.row.record_json === JSON.stringify(params.record)) {
        throw new Error("Revised Skill Workshop proposal is missing its committed event.", {
          cause: error,
        });
      }
      await discardSkillProposalGeneration(params.record, params.store).catch(() => undefined);
      throw error;
    }
    commit = committed;
  }
  if (commit.state === "conflict") {
    await discardSkillProposalGeneration(params.record, params.store).catch(() => undefined);
    throw new Error("Skill proposal changed before revision commit.");
  }
  await cleanupSkillProposalGenerations(params.record, params.store).catch((error: unknown) => {
    logWarn(`skill-workshop: failed to retire prior proposal generation: ${String(error)}`);
  });
  return commit.event;
}

export async function updateSkillProposalRecord(params: {
  record: SkillProposalRecord;
  store?: SkillWorkshopStoreOptions;
  invalidateRollback?: boolean;
  event?: NewSkillProposalEvent;
}): Promise<SkillProposalEvent | undefined> {
  assertProposalId(params.record.id);
  ensureSkillWorkshopSchema(params.store);
  return runOpenClawStateWriteTransaction(
    ({ db }) => {
      const kysely = getNodeSqliteKysely<SkillWorkshopDatabase>(db);
      const current = executeSqliteQueryTakeFirstSync(
        db,
        kysely
          .selectFrom("skill_workshop_proposals")
          .selectAll()
          .where("proposal_id", "=", params.record.id),
      );
      if (!current || !parseSkillProposalRow(current)) {
        throw new Error(`Skill proposal not found: ${params.record.id}`);
      }
      if (params.invalidateRollback) {
        executeSqliteQuerySync(
          db,
          kysely
            .deleteFrom("skill_workshop_proposal_rollbacks")
            .where("proposal_id", "=", params.record.id),
        );
      }
      updateProposal(db, current, params.record);
      return params.event ? appendSkillProposalEvent(db, params.event) : undefined;
    },
    databaseOptions(params.store),
    { operationLabel: "skill-workshop.proposal.update" },
  );
}

function listStoredProposals(
  options: SkillWorkshopStoreOptions,
  scope: SkillProposalLookupScope,
): Array<{ record: SkillProposalRecord; row: SkillProposalRow }> {
  const { database, kysely } = openSkillWorkshopStore(options);
  let query = kysely.selectFrom("skill_workshop_proposals").selectAll();
  if (scope.agentId) {
    query = query.where((eb) =>
      eb.or([
        eb("owner_agent_id", "=", scope.agentId!),
        ...(scope.workspaceDir
          ? [
              eb.and([
                eb("owner_agent_id", "is", null),
                eb("workspace_dir", "=", path.resolve(scope.workspaceDir)),
              ]),
            ]
          : []),
      ]),
    );
  } else if (scope.workspaceDir) {
    query = query.where("workspace_dir", "=", path.resolve(scope.workspaceDir));
  }
  return executeSqliteQuerySync(
    database.db,
    query.orderBy("updated_at", "desc").orderBy("proposal_id", "asc"),
  ).rows.flatMap((row) => {
    const record = parseSkillProposalRow(row);
    return record ? [{ record, row }] : [];
  });
}

export async function readSkillProposalManifest(
  options: SkillWorkshopStoreOptions = {},
  scope: SkillProposalLookupScope = {},
): Promise<SkillProposalManifest> {
  const before = listStoredProposals(options, scope);
  await Promise.all(
    before
      .filter(({ record }) => record.status === "pending")
      .map(({ record }) => reconcileInterruptedApply(record.id, options)),
  );
  const proposals = listStoredProposals(options, scope).map(({ record, row }) =>
    manifestEntryFromRecord(record, row.workspace_dir, scope.workspaceDir),
  );
  return {
    schema: SKILL_WORKSHOP_MANIFEST_SCHEMA,
    updatedAt: proposals[0]?.updatedAt ?? new Date(0).toISOString(),
    proposals,
  };
}

async function reconcileInterruptedApply(
  proposalId: string,
  options: SkillWorkshopStoreOptions,
  config?: OpenClawConfig,
): Promise<boolean> {
  const stored = readStoredProposal(proposalId, options);
  if (!stored || stored.record.status !== "pending") {
    return false;
  }
  // Avoid acquiring the target lock on ordinary reads. Apply and revise reread
  // proposals while already holding that lock.
  if (!(await readSkillProposalRollback(proposalId, options))) {
    return false;
  }
  let draftContent: string;
  try {
    const stateRoot = await root(resolveSkillWorkshopStateDir(options));
    const draft = await stateRoot.read(
      proposalBundleRelativePath(stored.record, PROPOSAL_DRAFT_FILE),
      { hardlinks: "reject", maxBytes: MAX_PROPOSAL_BYTES, symlinks: "reject" },
    );
    draftContent = draft.buffer.toString("utf8");
  } catch {
    return false;
  }
  return await reconcileInterruptedSkillProposalApply({
    record: stored.record,
    expectedRecordJson: stored.row.record_json,
    draftContent,
    workspaceDir: stored.row.workspace_dir,
    ...(config ? { config } : {}),
    store: options,
  });
}

async function readProposalSupportFiles(
  record: SkillProposalRecord,
  stateRoot: Root,
): Promise<PreparedSkillProposalSupportFile[]> {
  const out: PreparedSkillProposalSupportFile[] = [];
  for (const file of record.supportFiles ?? []) {
    const filePath = normalizeWorkspaceSkillSupportPath(file.path);
    const read = await stateRoot.read(proposalBundleRelativePath(record, filePath), {
      hardlinks: "reject",
      maxBytes: MAX_WORKSPACE_SKILL_SUPPORT_FILE_BYTES,
      symlinks: "reject",
    });
    const content = read.buffer.toString("utf8");
    const sizeBytes = contentSizeBytes(content);
    const hash = hashSkillProposalContent(content);
    if (file.sizeBytes !== sizeBytes || file.hash !== hash) {
      throw new Error(`Proposal support file changed without updating metadata: ${filePath}`);
    }
    out.push({ path: filePath, sizeBytes, hash, content });
  }
  assertWorkspaceSkillSupportPathSetIsFileOnly(out.map((file) => file.path));
  return out;
}

async function readSkillProposalBundle(
  record: SkillProposalRecord,
  options: SkillWorkshopStoreOptions,
): Promise<SkillProposalReadResult> {
  const stateRoot = await root(resolveSkillWorkshopStateDir(options));
  let draft: ReadResult;
  try {
    draft = await stateRoot.read(proposalBundleRelativePath(record, PROPOSAL_DRAFT_FILE), {
      hardlinks: "reject",
      maxBytes: MAX_PROPOSAL_BYTES,
      symlinks: "reject",
    });
  } catch (error) {
    if (error instanceof FsSafeError && error.code === "not-found") {
      throw new SkillProposalDraftMissingError(record.id, { cause: error });
    }
    throw error;
  }
  const supportFiles = await readProposalSupportFiles(record, stateRoot);
  return {
    record,
    revisionHash: hashSkillProposalRevision(record),
    content: draft.buffer.toString("utf8"),
    ...(supportFiles.length > 0 ? { supportFiles } : {}),
  };
}

export function importLegacySkillProposal(params: {
  record: SkillProposalRecord;
  rollback?: SkillProposalRollback;
  ownerAgentId?: string;
  workspaceDir: string;
  store?: SkillWorkshopStoreOptions;
}): "imported" | "already-imported" {
  assertProposalId(params.record.id);
  ensureSkillWorkshopSchema(params.store);
  return runOpenClawStateWriteTransaction(
    ({ db }) => {
      const kysely = getNodeSqliteKysely<SkillWorkshopDatabase>(db);
      const current = executeSqliteQueryTakeFirstSync(
        db,
        kysely
          .selectFrom("skill_workshop_proposals")
          .selectAll()
          .where("proposal_id", "=", params.record.id),
      );
      if (current) {
        const existing = parseSkillProposalRow(current);
        if (
          !existing ||
          existing.draftHash !== params.record.draftHash ||
          existing.target.skillFile !== params.record.target.skillFile
        ) {
          throw new Error(`Legacy skill proposal conflicts with SQLite: ${params.record.id}`);
        }
      } else {
        insertProposal(db, {
          record: params.record,
          ownerAgentId: params.ownerAgentId ?? params.record.origin?.agentId ?? null,
          workspaceDir: params.workspaceDir,
        });
      }
      if (params.rollback) {
        executeSqliteQuerySync(
          db,
          kysely
            .insertInto("skill_workshop_proposal_rollbacks")
            .values({
              proposal_id: params.record.id,
              written_at: params.rollback.writtenAt,
              target_skill_file: params.rollback.targetSkillFile,
              action: params.rollback.action,
              previous_content_hash: params.rollback.previousContentHash ?? null,
              previous_content: params.rollback.previousContent ?? null,
              support_files_json: params.rollback.supportFiles
                ? JSON.stringify(params.rollback.supportFiles)
                : null,
            })
            .onConflict((conflict) => conflict.column("proposal_id").doNothing()),
        );
      }
      return current ? "already-imported" : "imported";
    },
    databaseOptions(params.store),
    { operationLabel: "doctor.skill-workshop.import" },
  );
}

function manifestEntryFromRecord(
  record: SkillProposalRecord,
  boundWorkspaceDir: string,
  currentWorkspaceDir?: string,
): SkillProposalManifestEntry {
  const workspaceMismatch =
    currentWorkspaceDir !== undefined &&
    path.resolve(boundWorkspaceDir) !== path.resolve(currentWorkspaceDir);
  return {
    id: record.id,
    kind: record.kind,
    status: record.status,
    title: record.title,
    description: record.description,
    skillName: record.target.skillName,
    skillKey: record.target.skillKey,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    scanState: record.scan.state,
    ...(workspaceMismatch ? { workspaceMismatch: true } : {}),
  };
}
