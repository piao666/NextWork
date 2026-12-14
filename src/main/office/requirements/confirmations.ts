/**
 * 补遗关系可信用户确认通道（§12.3 产品侧入口；P2.0c 一致性修订）。
 *
 * 信任模型：确认决定只能来自渲染层 IPC（用户点击确认卡片），经 preload contextBridge
 * 到达主进程；模型经 MCP 提交的 userConfirmed 一律剥离（requirementsMcp）。
 *
 * 一致性（P2.0c）：pending/decided 纳入版本快照，与台账**同一次 saveTaskFiles 原子提交**；
 * 首决定生效；同决定重复点击幂等返回现状；相反决定拒绝（如需反转须新提交关系）。
 * 进程中断后加载恢复一致状态（指针/备份机制复用 workspace）。
 */
import fs from 'fs';

import {
  ConfirmationDecision,
} from '../../../shared/office/requirements/constants';
import type {
  PendingRelationConfirmation,
  RequirementsTaskReport,
  VersionRelation,
} from '../../../shared/office/requirements/types';
import { confirmationFingerprint, verifyEvidence } from './merge';
import { submitWithFiles } from './taskEntry';
import { loadTask, workspaceRoot } from './workspace';

export function relationKeyOf(relation: VersionRelation): string {
  return `${relation.addendumRequirementId}→${relation.supersedesRequirementId}`;
}

/** 读取某任务当前快照的待确认队列（复用完整快照校验与备份恢复；损坏不可恢复时抛错而非显示空队列）。 */
function readPendingSnapshot(cwd: string, taskId: string): PendingRelationConfirmation[] {
  const files = loadTask(cwd, taskId);
  if (!files) throw new Error(`task snapshot unreadable: ${taskId}`);
  return files.pending;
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
    out.push(...readPendingSnapshot(cwd, name));
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

export interface ResolveConfirmationResult {
  decision: ConfirmationDecision;
  relationKey: string;
  report: RequirementsTaskReport | null;
  /** 重复同决定点击时为 true（幂等，无新提交） */
  idempotent?: boolean;
}

/**
 * 用户决定（仅渲染层 IPC 调用）：
 *  - confirm：以可信内部通道应用覆盖（manually_resolved），出队+决定记录+台账同 commit；
 *  - reject：出队+决定记录同 commit，开放冲突保留；
 *  - 同决定重复：幂等返回现状；相反决定：拒绝（首决定生效）。
 *  - 审查 A：渲染层须回传 candidateRevision + fingerprint；主进程重读当前快照、按当前条款
 *    重算指纹，任一不一致（含缺版本信息的旧客户端）返回「条款已更新，请重新核对」，不写决定。
 */
export function resolveConfirmation(
  cwd: string,
  taskId: string,
  relationKey: string,
  decision: ConfirmationDecision,
  candidateRevision?: number,
  fingerprint?: string,
): ResolveConfirmationResult {
  if (decision !== ConfirmationDecision.Confirm && decision !== ConfirmationDecision.Reject) {
    throw new Error(`非法确认决定: ${String(decision)}`);
  }
  const files = loadTask(cwd, taskId);
  if (!files) throw new Error(`task not found: ${taskId}`);
  const entry = files.pending.find(p => p.relationKey === relationKey);
  if (!entry) {
    const prior = [...files.decided].reverse().find(d => d.relationKey === relationKey && d.fingerprint);
    if (prior && ((candidateRevision !== undefined && candidateRevision !== prior.candidateRevision)
      || (fingerprint !== undefined && fingerprint !== prior.fingerprint))) {
      throw new Error('条款已更新，请重新核对');
    }
    if (prior && prior.decision === decision) {
      return { decision, relationKey, report: files.report, idempotent: true };
    }
    if (prior) {
      throw new Error(`关系已有相反决定（${prior.decision}），首决定生效；如需反转须新提交关系: ${relationKey}`);
    }
    throw new Error(`待确认关系不存在或已处理: ${relationKey}`);
  }

  // 审查 A：版本化确认——候选版本与内容指纹必须匹配当前快照重算值。
  // 旧客户端缺版本信息（candidateRevision 或 fingerprint 未回传）→ 要求刷新，不得退化为仅按 ID 确认。
  if (candidateRevision === undefined || fingerprint === undefined) {
    throw new Error('条款已更新，请重新核对（旧客户端缺少候选版本信息）');
  }
  if (entry.candidateRevision !== candidateRevision) {
    throw new Error('条款已更新，请重新核对（候选版本不匹配）');
  }
  const byId = new Map(files.requirements.map(r => [r.id, r]));
  const prev = byId.get(entry.relation.supersedesRequirementId);
  const next = byId.get(entry.relation.addendumRequirementId);
  if (!prev || !next) {
    throw new Error('条款已更新，请重新核对（关系指向的条款已不存在）');
  }
  const freshFingerprint = confirmationFingerprint(entry.relation, prev, next, {
    documents: files.task.documents,
    blocks: files.blocks,
  });
  if (entry.fingerprint !== fingerprint || fingerprint !== freshFingerprint) {
    throw new Error('条款已更新，请重新核对（内容指纹不匹配）');
  }

  const context = { documents: files.task.documents, blocks: files.blocks };
  if (decision === ConfirmationDecision.Confirm) {
    if (!entry.relation.evidence) throw new Error('缺少匹配的新依据，请补证后再确认');
    const issue = verifyEvidence(entry.relation.evidence, context, prev, next);
    if (issue) throw new Error(issue);
    if (files.task.reviewUpdates?.some(r => r.id === prev.id || r.id === next.id)) {
      throw new Error('条款有未解决的修改，请先复核');
    }
  }
  files.pending = files.pending.filter(p => p.relationKey !== relationKey);
  files.decided.push({
    relationKey, decision, decidedAt: Date.now(), candidateRevision, fingerprint,
    evidenceFingerprint: confirmationFingerprint({ ...entry.relation, basis: '' }, prev, next, context),
  });

  if (decision === ConfirmationDecision.Reject) {
    const result = submitWithFiles(files, []);
    return { decision, relationKey, report: result.report };
  }
  // 可信置位：唯一允许 userConfirmed=true 的路径（来源是渲染层用户点击，非模型）；
  // 关系生效与队列出队在同一次 submitWithFiles commit 内。
  // 审查 A：确认时把当前条款指纹写入关系，下次提交重算不符则旧确认失效。
  const result = submitWithFiles(files, [], [{
    ...entry.relation,
    userConfirmed: true,
    confirmedFingerprint: freshFingerprint,
  }]);
  return { decision, relationKey, report: result.report };
}