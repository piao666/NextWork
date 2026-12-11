/**
 * 补遗关系可信用户确认通道（§12.3 产品侧入口）。
 *
 * 信任模型：确认决定只能来自渲染层 IPC（用户点击确认卡片），经 preload contextBridge
 * 到达主进程；模型经 MCP 提交的 userConfirmed 一律剥离（requirementsMcp）。
 * 队列存储：<taskId>/pending.json（活动队列，独立于版本化台账快照）。
 * 已拒绝的关系键不再重复入队（决定持久化）；确认后经内部 submitRequirements
 * 以 userConfirmed=true 应用（唯一可信置位路径）。
 */
import fs from 'fs';
import path from 'path';

import {
  ConfirmationDecision,
  RelationConfirmationStatus,
} from '../../../shared/office/requirements/constants';
import type {
  PendingRelationConfirmation,
  RequirementsTaskReport,
  VersionRelation,
} from '../../../shared/office/requirements/types';
import { submitRequirements } from './taskEntry';
import { assertValidTaskId, workspaceRoot } from './workspace';

export interface RelationDecisionRecord {
  relationKey: string;
  decision: ConfirmationDecision;
  decidedAt: number;
}

interface PendingStore {
  pending: PendingRelationConfirmation[];
  decided: RelationDecisionRecord[];
}

export function relationKeyOf(relation: VersionRelation): string {
  return `${relation.addendumRequirementId}→${relation.supersedesRequirementId}`;
}

function pendingPath(cwd: string, taskId: string): string {
  assertValidTaskId(taskId);
  return path.join(workspaceRoot(cwd), taskId, 'pending.json');
}

function readStore(cwd: string, taskId: string): PendingStore {
  try {
    const parsed = JSON.parse(fs.readFileSync(pendingPath(cwd, taskId), 'utf8')) as PendingStore;
    return { pending: parsed.pending ?? [], decided: parsed.decided ?? [] };
  } catch {
    return { pending: [], decided: [] };
  }
}

function writeStore(cwd: string, taskId: string, store: PendingStore): void {
  const file = pendingPath(cwd, taskId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/** 提交后同步待确认队列：新候选入队（已拒绝键除外），已接受/已决定键出队。 */
export function syncPendingAfterSubmit(
  cwd: string,
  taskId: string,
  candidates: Array<{ relation: VersionRelation; supersededQuote: string; addendumQuote: string }>,
  acceptedRelations: readonly VersionRelation[],
): PendingRelationConfirmation[] {
  const store = readStore(cwd, taskId);
  const acceptedKeys = new Set(acceptedRelations.map(relationKeyOf));
  const rejectedKeys = new Set(store.decided.filter(d => d.decision === ConfirmationDecision.Reject).map(d => d.relationKey));
  const kept = store.pending.filter(p => !acceptedKeys.has(p.relationKey) && !rejectedKeys.has(p.relationKey));
  const keptKeys = new Set(kept.map(p => p.relationKey));
  for (const candidate of candidates) {
    const key = relationKeyOf(candidate.relation);
    if (rejectedKeys.has(key) || acceptedKeys.has(key) || keptKeys.has(key)) continue;
    kept.push({
      taskId,
      relationKey: key,
      relation: candidate.relation,
      supersededQuote: candidate.supersededQuote,
      addendumQuote: candidate.addendumQuote,
      createdAt: Date.now(),
    });
    keptKeys.add(key);
  }
  writeStore(cwd, taskId, { pending: kept, decided: store.decided });
  return kept;
}

/** 列出某工作目录下所有任务的待确认关系（渲染层确认卡片数据源）。 */
export function listPendingConfirmations(cwd: string): PendingRelationConfirmation[] {
  const root = workspaceRoot(cwd);
  let names: string[] = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out: PendingRelationConfirmation[] = [];
  for (const name of names) {
    if (!/^req-[0-9a-f]{8}$/.test(name)) continue;
    out.push(...readStore(cwd, name).pending);
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

export interface ResolveConfirmationResult {
  decision: ConfirmationDecision;
  relationKey: string;
  report: RequirementsTaskReport | null;
}

/**
 * 用户决定（仅渲染层 IPC 调用）：
 *  - confirm：以可信内部通道应用覆盖（manually_resolved），出队；
 *  - reject：出队并持久化拒绝决定，开放冲突保留。
 */
export function resolveConfirmation(
  cwd: string,
  taskId: string,
  relationKey: string,
  decision: ConfirmationDecision,
): ResolveConfirmationResult {
  if (decision !== ConfirmationDecision.Confirm && decision !== ConfirmationDecision.Reject) {
    throw new Error(`非法确认决定: ${String(decision)}`);
  }
  const store = readStore(cwd, taskId);
  const entry = store.pending.find(p => p.relationKey === relationKey);
  if (!entry) throw new Error(`待确认关系不存在或已处理: ${relationKey}`);
  const remaining = store.pending.filter(p => p.relationKey !== relationKey);
  const decided = [...store.decided, { relationKey, decision, decidedAt: Date.now() }];
  writeStore(cwd, taskId, { pending: remaining, decided });

  if (decision === ConfirmationDecision.Reject) {
    return { decision, relationKey, report: null };
  }
  // 可信置位：唯一允许 userConfirmed=true 的路径（来源是渲染层用户点击，非模型）
  const { report } = submitRequirements(
    cwd,
    taskId,
    [],
    [{ ...entry.relation, userConfirmed: true }],
  );
  return { decision, relationKey, report };
}

export { RelationConfirmationStatus };