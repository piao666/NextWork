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
import path from 'path';

import {
  ConfirmationDecision,
} from '../../../shared/office/requirements/constants';
import type {
  PendingRelationConfirmation,
  RequirementsTaskReport,
  VersionRelation,
} from '../../../shared/office/requirements/types';
import { submitWithFiles } from './taskEntry';
import { assertValidTaskId, loadTask, saveTaskFiles, workspaceRoot } from './workspace';

export function relationKeyOf(relation: VersionRelation): string {
  return `${relation.addendumRequirementId}→${relation.supersedesRequirementId}`;
}

/** 读取某任务当前快照的待确认队列（不触发迁移写）。 */
function readPendingSnapshot(cwd: string, taskId: string): PendingRelationConfirmation[] {
  assertValidTaskId(taskId);
  const dir = path.join(workspaceRoot(cwd), taskId);
  const pointerPath = path.join(dir, 'current.json');
  try {
    const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf8')) as { storageVersion?: number };
    if (Number.isSafeInteger(pointer.storageVersion)) {
      const file = path.join(dir, `v${pointer.storageVersion}`, 'pending.json');
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return Array.isArray(parsed) ? parsed as PendingRelationConfirmation[] : [];
    }
  } catch {
    //  fallthrough 到旧布局
  }
  try {
    const legacy = JSON.parse(fs.readFileSync(path.join(dir, 'pending.json'), 'utf8')) as { pending?: unknown };
    return Array.isArray(legacy.pending) ? legacy.pending as PendingRelationConfirmation[] : [];
  } catch {
    return [];
  }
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
  const files = loadTask(cwd, taskId);
  if (!files) throw new Error(`task not found: ${taskId}`);
  const entry = files.pending.find(p => p.relationKey === relationKey);
  if (!entry) {
    const prior = files.decided.find(d => d.relationKey === relationKey);
    if (prior && prior.decision === decision) {
      return { decision, relationKey, report: files.report, idempotent: true };
    }
    if (prior) {
      throw new Error(`关系已有相反决定（${prior.decision}），首决定生效；如需反转须新提交关系: ${relationKey}`);
    }
    throw new Error(`待确认关系不存在或已处理: ${relationKey}`);
  }

  files.pending = files.pending.filter(p => p.relationKey !== relationKey);
  files.decided = [...files.decided, { relationKey, decision, decidedAt: Date.now() }];

  if (decision === ConfirmationDecision.Reject) {
    saveTaskFiles(files); // 队列+决定单 commit；台账不变
    return { decision, relationKey, report: files.report };
  }
  // 可信置位：唯一允许 userConfirmed=true 的路径（来源是渲染层用户点击，非模型）；
  // 关系生效与队列出队在同一次 submitWithFiles commit 内。
  const result = submitWithFiles(files, [], [{ ...entry.relation, userConfirmed: true }]);
  return { decision, relationKey, report: result.report };
}