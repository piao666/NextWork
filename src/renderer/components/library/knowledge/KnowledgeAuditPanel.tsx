/**
 * 本地知识入库前的冲突检查面板。
 *
 * - 多批次全量展示：所有未完成/未上传的检测任务按批次分组，
 *   新提交批次不会“顶掉”旧批次（任务仍参与比较，UI 始终可见）；
 * - 冲突确认卡片：先见文档 A / 文档 B（名称），再见「冲突详情」，
 *   两侧事实与冲突判定集中一处展示，蓝白色调；
 *   用户四选一：保留 A、保留 B、保留全部、都不保留；
 * - 入库清单：勾选保留的文档后加入本地知识库；天问上传只由文档列表的「解析」触发；
 * - 删除即清理：清单里的「删除」连着任务、关系与本地事实缓存
 *   一起移除（不再单独展示本地知识缓存；天问已上传文档不受影响）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  isBlockingRelation,
  isKnowledgeAuditInboxJob,
  KnowledgeAuditErrorCode,
  type KnowledgeAuditJobDetail,
  KnowledgeAuditStatus,
  KnowledgeDecisionAction,
  type KnowledgeEvidenceView,
  type KnowledgeRelationView,
} from '../../../../shared/knowledgeAudit/constants';
import { i18nService } from '../../../services/i18n';

const t = (key: string): string => i18nService.t(key);

const STATUS_LABEL_KEYS: Record<string, string> = {
  [KnowledgeAuditStatus.Pending]: 'knowledgeAuditStatusPending',
  [KnowledgeAuditStatus.Hashing]: 'knowledgeAuditStatusHashing',
  [KnowledgeAuditStatus.Parsing]: 'knowledgeAuditStatusParsing',
  [KnowledgeAuditStatus.Extracting]: 'knowledgeAuditStatusExtracting',
  [KnowledgeAuditStatus.Comparing]: 'knowledgeAuditStatusComparing',
  [KnowledgeAuditStatus.AwaitingReview]: 'knowledgeAuditStatusAwaitingReview',
  [KnowledgeAuditStatus.ReadyForSelection]: 'knowledgeAuditStatusReadyForSelection',
  [KnowledgeAuditStatus.Uploading]: 'knowledgeAuditStatusUploading',
  [KnowledgeAuditStatus.Uploaded]: 'knowledgeAuditStatusUploaded',
  [KnowledgeAuditStatus.PartiallyUploaded]: 'knowledgeAuditStatusPartiallyUploaded',
  [KnowledgeAuditStatus.Failed]: 'knowledgeAuditStatusFailed',
  [KnowledgeAuditStatus.Cancelled]: 'knowledgeAuditStatusCancelled',
};

/** 主进程错误码 → 渲染端 i18n 文案（主进程消息仅作诊断）。 */
const ERROR_MESSAGE_KEYS: Record<string, string> = {
  hash_changed: 'knowledgeAuditErrorHashChanged',
  file_missing: 'knowledgeAuditErrorFileMissing',
  unresolved_conflict: 'knowledgeAuditErrorUnresolvedConflict',
  not_ready_for_upload: 'knowledgeAuditErrorNotReady',
  tianwen_not_configured: 'knowledgeAuditErrorTianwenNotConfigured',
  tianwen_upload_failed: 'knowledgeAuditErrorTianwenUploadFailed',
  parse_failed: 'knowledgeAuditStatusFailed',
  unsupported_format: 'knowledgeAuditErrorUnsupportedFormat',
  [KnowledgeAuditErrorCode.LocalAdmissionFailed]: 'knowledgeAuditAddToLocalFailed',
};

const busyStatuses = new Set<string>([
  KnowledgeAuditStatus.Pending,
  KnowledgeAuditStatus.Hashing,
  KnowledgeAuditStatus.Parsing,
  KnowledgeAuditStatus.Extracting,
  KnowledgeAuditStatus.Comparing,
]);

/** 冲突卡片的用户四选一动作（保留 A / 保留 B / 保留全部 / 都不保留）。 */
const ConflictKeepChoice = {
  A: 'a',
  B: 'b',
  Both: 'both',
  None: 'none',
} as const;
type ConflictKeepChoice = (typeof ConflictKeepChoice)[keyof typeof ConflictKeepChoice];

/** 四选一 → 决策动作：保留一侧记“新版替代”，双侧保留记 keep_both，都不保留记 excluded。 */
const CONFLICT_CHOICE_ACTIONS: Record<ConflictKeepChoice, KnowledgeDecisionAction> = {
  [ConflictKeepChoice.A]: KnowledgeDecisionAction.SupersedesOld,
  [ConflictKeepChoice.B]: KnowledgeDecisionAction.SupersedesOld,
  [ConflictKeepChoice.Both]: KnowledgeDecisionAction.KeepBoth,
  [ConflictKeepChoice.None]: KnowledgeDecisionAction.Excluded,
};

interface KnowledgeAuditPanelProps {
  /** 最近一次提交的批次（排序置顶高亮用；面板展示全部批次）。 */
  currentBatchId?: string;
  /** 本地入库完成后刷新父组件；保留旧 prop 名称以兼容已有调用方。 */
  onUploaded: () => void;
}

interface ConflictGroup {
  topic: string;
  members: KnowledgeRelationView[];
}

/** 冲突卡片中单个文档侧（文档 A / 文档 B）的身份展示：先见文档，名称与状态小标签。 */
interface ConflictDocSideProps {
  /** 侧标签（文档 A / 文档 B）。 */
  label: string;
  fileName: string;
  /** 文件名旁的状态小标签。 */
  badges?: Array<{ text: string; className: string; title?: string }>;
}

function ConflictDocSide({ label, fileName, badges = [] }: ConflictDocSideProps) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/5 px-2 py-1.5">
      <span className="shrink-0 rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-white">
        {label}
      </span>
      <span className="min-w-0 truncate text-xs font-medium text-foreground" title={fileName}>
        {fileName}
      </span>
      {badges.map((badge) => (
        <span key={badge.text} className={`shrink-0 text-[10px] ${badge.className}`} title={badge.title}>
          {badge.text}
        </span>
      ))}
    </div>
  );
}

/** 每侧只展示冲突原文，不混入提取后的事实值或模型判断。 */
interface ConflictFactSideProps {
  label: string;
  evidence: KnowledgeEvidenceView[];
}

function ConflictFactSide({ label, evidence }: ConflictFactSideProps) {
  const texts = [...new Set(evidence.map((item) => item.text).filter((text) => text.trim()))];
  return (
    <div className="flex min-w-0 items-start gap-2 text-xs leading-5">
      <span className="shrink-0 font-medium text-foreground">{label}:</span>
      <div className="min-w-0 flex-1 space-y-1 whitespace-pre-wrap break-words text-foreground">
        {texts.length > 0
          ? texts.map((text, index) => <p key={index}>{text}</p>)
          : <p className="text-secondary">{t('knowledgeAuditOriginalMissing')}</p>}
      </div>
    </div>
  );
}

export function KnowledgeAuditPanel({ currentBatchId, onUploaded }: KnowledgeAuditPanelProps) {
  const audit = window.electron?.knowledgeAudit;
  const [jobs, setJobs] = useState<KnowledgeAuditJobDetail[]>([]);
  const [admitting, setAdmitting] = useState(false);
  const [retryingJobIds, setRetryingJobIds] = useState<Set<string>>(new Set());
  const [deletingJobId, setDeletingJobId] = useState<string | null>(null);

  const refreshRequestRef = useRef(0);
  const refresh = useCallback(async (): Promise<KnowledgeAuditJobDetail[]> => {
    const requestId = ++refreshRequestRef.current;
    if (!audit?.list) return [];
    try {
      const list = await audit.list({});
      if (requestId !== refreshRequestRef.current) return [];
      const active = (list ?? []).filter(isKnowledgeAuditInboxJob);
      const details = await Promise.all(active.map((job) => audit.get(job.jobId)));
      if (requestId !== refreshRequestRef.current) return [];
      const next = details.filter((detail): detail is KnowledgeAuditJobDetail => (
        detail !== null && isKnowledgeAuditInboxJob(detail)
      ));
      setJobs(next);
      return next;
    } catch {
      // 列表失败静默；onChanged 会再次触发刷新。
      return [];
    }
  }, [audit]);

  useEffect(() => {
    void refresh();
    return () => { refreshRequestRef.current += 1; };
  }, [refresh]);

  // 主进程推送 → 刷新（任一批次变化都刷新，保证多批次视图同步）。
  useEffect(() => {
    if (!audit) return;
    return audit.onChanged(() => {
      void refresh();
    });
  }, [audit, refresh]);

  const relations = useMemo(() => {
    const map = new Map<string, KnowledgeRelationView>();
    for (const job of jobs) {
      for (const relation of job.relations) map.set(relation.relationId, relation);
    }
    return Array.from(map.values());
  }, [jobs]);

  const unresolvedRelations = useMemo(
    () => relations.filter((relation) => (
      !relation.resolved && isBlockingRelation(relation.relationType, relation.confidence)
    )),
    [relations],
  );

  const conflictGroups = useMemo<ConflictGroup[]>(() => {
    const groups = new Map<string, ConflictGroup>();
    for (const relation of unresolvedRelations) {
      const topic = `${relation.subject}·${relation.predicate}`;
      const existing = groups.get(topic);
      if (existing) existing.members.push(relation);
      else groups.set(topic, { topic, members: [relation] });
    }
    return Array.from(groups.values());
  }, [unresolvedRelations]);

  // 批次分组：当前批次置顶，其余按创建时间倒序。
  const batches = useMemo(() => {
    const map = new Map<string, KnowledgeAuditJobDetail[]>();
    for (const job of jobs) {
      const existing = map.get(job.batchId);
      if (existing) existing.push(job);
      else map.set(job.batchId, [job]);
    }
    return Array.from(map.entries())
      .map(([batchId, batchJobs]) => ({ batchId, batchJobs }))
      .sort((a, b) => {
        if (a.batchId === currentBatchId) return -1;
        if (b.batchId === currentBatchId) return 1;
        const aTime = a.batchJobs[0]?.createdAt ?? 0;
        const bTime = b.batchJobs[0]?.createdAt ?? 0;
        return bTime - aTime;
      });
  }, [jobs, currentBatchId]);

  const hasBusy = jobs.some((job) => busyStatuses.has(job.status));

  // 面板级单入口：跨批次的勾选汇总。
  const checkedAdmittableJobs = jobs.filter(
    (job) => job.selected && !job.uploaded && !job.hasUnresolvedBlocking
      && job.status === KnowledgeAuditStatus.ReadyForSelection,
  );
  const checkedDeletableJobs = jobs.filter((job) => job.selected && !job.uploaded);

  if (!audit) return null;
  if (jobs.length === 0) return null;

  const showToast = (message: string) => {
    window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
  };

  /**
   * 冲突决策四选一（保留 A / 保留 B / 保留全部 / 都不保留）。
   * 只做决策和勾选，不入库——加入本地知识库统一回清单确认。
   * 勾选是文档级单一状态：后决策覆盖先决策（最后说了算），
   * 多冲突场景不会互相冲突。
   */
  const handleConflictChoice = async (relation: KnowledgeRelationView, choice: ConflictKeepChoice) => {
    if (!audit) return;
    const leftJobId = relation.jobId;
    const rightJobId = relation.rightIsHistory ? undefined : relation.rightJobId;
    const batchId = jobs.find((job) => job.jobId === relation.jobId)?.batchId ?? '';

    const selections: Array<{ jobId: string; selected: boolean }> = [];
    if (choice === ConflictKeepChoice.A) {
      if (leftJobId) selections.push({ jobId: leftJobId, selected: true });
      if (rightJobId) selections.push({ jobId: rightJobId, selected: false });
    } else if (choice === ConflictKeepChoice.B) {
      if (rightJobId) selections.push({ jobId: rightJobId, selected: true });
      if (leftJobId) selections.push({ jobId: leftJobId, selected: false });
    } else if (choice === ConflictKeepChoice.Both) {
      if (leftJobId) selections.push({ jobId: leftJobId, selected: true });
      if (rightJobId) selections.push({ jobId: rightJobId, selected: true });
    } else {
      // 都不保留：审核中的未上传任务也必须取消勾选，留在收件箱供删除。
      if (leftJobId && sideSelectable(leftJobId)) selections.push({ jobId: leftJobId, selected: false });
      if (rightJobId && sideSelectable(rightJobId)) selections.push({ jobId: rightJobId, selected: false });
    }
    if (selections.length > 0) {
      await audit.selectUploads({ batchId, selections });
    }
    await audit.resolve({
      relationId: relation.relationId,
      action: CONFLICT_CHOICE_ACTIONS[choice],
    });
    void refresh();
  };

  /** 审核中的两侧也允许更新保留选择；仅排除不存在或已上传的任务。 */
  const sideSelectable = (jobId?: string): boolean => {
    if (!jobId) return false;
    const job = jobs.find((item) => item.jobId === jobId);
    return Boolean(job && !job.uploaded);
  };

  const handleToggle = async (batchId: string, jobId: string, selected: boolean) => {
    if (!audit) return;
    await audit.selectUploads({ batchId, selections: [{ jobId, selected }] });
    void refresh();
  };

  const handleRetry = async (jobId: string) => {
    if (!audit?.retry || retryingJobIds.has(jobId)) return;
    setRetryingJobIds(prev => new Set(prev).add(jobId));
    try {
      await audit.retry(jobId);
    } finally {
      setRetryingJobIds(prev => {
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
      void refresh();
    }
  };

  /** 面板级本地入库：跨批次按各自 batchId 分组调用。 */
  const handleAddAllSelected = async () => {
    if (!audit) return;
    const byBatch = new Map<string, string[]>();
    for (const job of checkedAdmittableJobs) {
      const ids = byBatch.get(job.batchId) ?? [];
      ids.push(job.jobId);
      byBatch.set(job.batchId, ids);
    }
    if (byBatch.size === 0) return;
    setAdmitting(true);
    try {
      let okCount = 0;
      let failCount = 0;
      let missingCount = 0;
      for (const [batchId, fileIds] of byBatch) {
        const result = await audit.addToLocal({ batchId, fileIds });
        okCount += result.results.filter((item) => item.ok && !item.skipped).length;
        missingCount += result.results.filter((item) => !item.ok && item.errorCode === KnowledgeAuditErrorCode.FileMissing).length;
        failCount += result.results.filter((item) => !item.ok && item.errorCode !== KnowledgeAuditErrorCode.FileMissing).length;
      }
      if (okCount > 0) {
        showToast(t('knowledgeAuditAddToLocalDone').replace('{count}', String(okCount)));
        onUploaded();
      }
      if (failCount > 0) {
        showToast(t('knowledgeAuditAddToLocalPartialFail').replace('{count}', String(failCount)));
      }
      if (missingCount > 0) {
        showToast(t('knowledgeAuditAddToLocalFilesMissing').replace('{count}', String(missingCount)));
      }
    } catch (error) {
      console.error('[KnowledgeAudit] failed to add selected documents to local knowledge:', error);
      showToast(t('knowledgeAuditAddToLocalFailed'));
    } finally {
      setAdmitting(false);
      void refresh();
    }
  };

  const handleAddSelected = async (batchId: string, fileIdsOverride?: string[]) => {
    if (!audit) return;
    const fileIds = jobs
      .filter((job) => job.batchId === batchId && !job.uploaded && !job.hasUnresolvedBlocking
        && job.status === KnowledgeAuditStatus.ReadyForSelection
        && (fileIdsOverride ? fileIdsOverride.includes(job.jobId) : job.selected))
      .map((job) => job.jobId);
    if (fileIds.length === 0) return;
    setAdmitting(true);
    try {
      await audit.selectUploads({ batchId, selections: fileIds.map((jobId) => ({ jobId, selected: true })) });
      const result = await audit.addToLocal({ batchId, fileIds });
      const okCount = result.results.filter((item) => item.ok && !item.skipped).length;
      const missingCount = result.results.filter((item) => !item.ok && item.errorCode === KnowledgeAuditErrorCode.FileMissing).length;
      const failCount = result.results.filter((item) => !item.ok && item.errorCode !== KnowledgeAuditErrorCode.FileMissing).length;
      if (okCount > 0) {
        showToast(t('knowledgeAuditAddToLocalDone').replace('{count}', String(okCount)));
        onUploaded();
      }
      if (failCount > 0) {
        showToast(t('knowledgeAuditAddToLocalPartialFail').replace('{count}', String(failCount)));
      }
      if (missingCount > 0) {
        showToast(t('knowledgeAuditAddToLocalFilesMissing').replace('{count}', String(missingCount)));
      }
    } catch (error) {
      console.error('[KnowledgeAudit] failed to add selected documents to local knowledge:', error);
      showToast(t('knowledgeAuditAddToLocalFailed'));
    } finally {
      setAdmitting(false);
      void refresh();
    }
  };

  /** 删除任务（含本地事实缓存与关系）—— 本地入库列表的“删除”。 */
  const handleDeleteJob = async (...jobIds: string[]) => {
    if (!audit?.deleteJob || jobIds.length === 0) return;
    setDeletingJobId(jobIds[0]);
    try {
      let okCount = 0;
      for (const jobId of jobIds) {
        const result = await audit.deleteJob(jobId);
        if (result?.success) okCount += 1;
      }
      showToast(
        okCount > 0
          ? t('knowledgeAuditJobDeletedCount').replace('{count}', String(okCount))
          : t('knowledgeAuditHistoryDeleteFailed'),
      );
      void refresh();
    } finally {
      setDeletingJobId(null);
    }
  };

  return (
    <div className="mb-3 rounded-xl border border-border bg-surface-raised p-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-medium text-foreground">
          {t('knowledgeAuditPanelTitle')}
          {hasBusy && <span className="ml-2 text-secondary">{t('knowledgeAuditDetecting')}</span>}
        </h3>
        <div className="flex items-center gap-1.5">
          {checkedAdmittableJobs.length > 0 && (
            <button
              type="button"
              onClick={() => void handleAddAllSelected()}
              disabled={admitting}
              className="inline-flex h-7 items-center rounded-lg bg-primary px-2.5 text-xs text-white transition-colors hover:bg-primary-hover disabled:opacity-60"
              title={t('knowledgeAuditAddToLocalSelectedTooltip')}
            >
              {admitting
                ? t('knowledgeAuditAddingToLocal')
                : `${t('knowledgeAuditAddToLocalSelected')} (${checkedAdmittableJobs.length})`}
            </button>
          )}
          {checkedDeletableJobs.length > 0 && (
            <button
              type="button"
              onClick={() => void handleDeleteJob(...checkedDeletableJobs.map((job) => job.jobId))}
              disabled={deletingJobId !== null}
              className="inline-flex h-7 items-center rounded-lg border border-border px-2.5 text-xs text-secondary transition-colors hover:bg-surface hover:text-foreground disabled:opacity-60"
              title={t('knowledgeAuditDeleteSelectedTooltip')}
            >
              {`${t('knowledgeAuditDeleteSelected')} (${checkedDeletableJobs.length})`}
            </button>
          )}
        </div>
      </div>

      {/* 冲突确认卡片：先见文档 A / 文档 B，再见冲突详情（蓝白色四选一操作） */}
      {conflictGroups.length > 0 && (
        <div className="mb-2 space-y-2">
          {conflictGroups.length >= 2 && (
            <div className="text-xs font-medium text-primary">
              {t('knowledgeAuditConflictGroupSummary').replace('{count}', String(conflictGroups.length))}
            </div>
          )}
          {conflictGroups.map((group) => (
            <div
              key={group.topic}
              className="rounded-lg border border-primary/25 bg-primary/5 p-2.5"
            >
              {group.members.length > 1 && (
                <div className="mb-2 text-[10px] text-secondary">
                  {t('knowledgeAuditConflictGroupMemberCount').replace(
                    '{count}',
                    String(group.members.length),
                  )}
                </div>
              )}
              {group.members.map((relation) => {
                const leftUploadable = sideSelectable(relation.jobId);
                const rightUploaded = !relation.rightIsHistory
                  && Boolean(jobs.find((job) => job.jobId === relation.rightJobId)?.uploaded);
                return (
                  <div key={relation.relationId} className="mb-3 last:mb-0">
                    {/* 先见文档：文档 A / 文档 B 身份（名称 + 状态小标签） */}
                    <div className="grid grid-cols-2 gap-2">
                      <ConflictDocSide
                        label={t('knowledgeAuditDocA')}
                        fileName={relation.leftFileName}
                        badges={
                          leftUploadable
                            ? [{ text: t('knowledgeAuditSideCurrent'), className: 'text-primary' }]
                            : []
                        }
                      />
                      <ConflictDocSide
                        label={t('knowledgeAuditDocB')}
                        fileName={relation.rightFileName}
                        badges={[
                          ...(relation.rightIsHistory
                            ? [{ text: t('knowledgeAuditHistoryDoc'), className: 'text-secondary' }]
                            : []),
                          ...(rightUploaded
                            ? [{ text: t('knowledgeAuditStatusUploaded'), className: 'text-emerald-600 dark:text-emerald-400' }]
                            : []),
                        ]}
                      />
                    </div>
                    {/* 详情只保留两侧原文，完整换行展示。 */}
                    <div className="mt-1.5 rounded-lg border border-primary/20 bg-surface px-3 py-2">
                      <div className="mb-1.5 text-xs font-medium text-secondary">
                        {t('knowledgeAuditConflictDetails')}
                      </div>
                      <div className="space-y-2">
                        <ConflictFactSide label={t('knowledgeAuditDocA')} evidence={relation.leftEvidence} />
                        <ConflictFactSide label={t('knowledgeAuditDocB')} evidence={relation.rightEvidence} />
                      </div>
                    </div>
                    {/* 四选一：保留 A / 保留 B / 保留全部 / 都不保留（蓝白色调） */}
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleConflictChoice(relation, ConflictKeepChoice.A)}
                        className="rounded-md bg-primary px-2 py-0.5 text-xs text-white transition-colors hover:bg-primary-hover"
                        title={t('knowledgeAuditKeepDocATooltip')}
                      >
                        {t('knowledgeAuditKeepDocA')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleConflictChoice(relation, ConflictKeepChoice.B)}
                        className="rounded-md bg-primary px-2 py-0.5 text-xs text-white transition-colors hover:bg-primary-hover"
                        title={t('knowledgeAuditKeepDocBTooltip')}
                      >
                        {t('knowledgeAuditKeepDocB')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleConflictChoice(relation, ConflictKeepChoice.Both)}
                        className="rounded-md border border-primary/40 bg-white px-2 py-0.5 text-xs text-primary transition-colors hover:bg-primary/10 dark:bg-transparent"
                        title={t('knowledgeAuditKeepAllTooltip')}
                      >
                        {t('knowledgeAuditKeepAllDocs')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleConflictChoice(relation, ConflictKeepChoice.None)}
                        className="rounded-md border border-border px-2 py-0.5 text-xs text-secondary transition-colors hover:bg-surface hover:text-foreground"
                        title={t('knowledgeAuditKeepNoneTooltip')}
                      >
                        {t('knowledgeAuditKeepNeitherDoc')}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {/* 入库清单：按批次分组，当前批次置顶；保留的文档确认后加入本地知识库 */}
      {batches.map(({ batchId, batchJobs }) => {
        const isCurrent = batchId === currentBatchId;
        return (
          <div key={batchId} className="mb-2 last:mb-0">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs text-secondary">
                {isCurrent
                  ? t('knowledgeAuditCurrentBatch')
                  : t('knowledgeAuditBatchHistory').replace(
                      '{time}',
                      new Date(batchJobs[0]?.createdAt ?? Date.now()).toLocaleString(),
                    )}
              </span>
            </div>
            <div className="space-y-1">
              {batchJobs.map((job) => {
                const errorKey = job.errorCode ? ERROR_MESSAGE_KEYS[job.errorCode] : undefined;
                return (
                  <label
                    key={job.jobId}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 hover:bg-surface"
                  >
                    <input
                      type="checkbox"
                      checked={job.selected}
                      disabled={job.uploaded || busyStatuses.has(job.status) || job.status === KnowledgeAuditStatus.AwaitingReview}
                      onChange={(e) => void handleToggle(job.batchId, job.jobId, e.target.checked)}
                      className="h-3.5 w-3.5"
                    />
                    <span
                      className="flex-1 truncate text-xs text-foreground"
                      title={errorKey ? t(errorKey) : job.errorMessage}
                    >
                      {job.fileName}
                    </span>
                    {job.detectionTruncated && !job.uploaded && (
                      <span
                        className="shrink-0 text-[10px] text-amber-700 dark:text-amber-300"
                        title={t('knowledgeAuditTruncatedTooltip')}
                      >
                        {t('knowledgeAuditTruncated')}
                      </span>
                    )}
                    <span
                      className={`shrink-0 text-[10px] ${
                        job.uploaded ? 'text-emerald-600 dark:text-emerald-400' : 'text-secondary'
                      }`}
                    >
                      {job.uploaded
                        ? t('knowledgeAuditStatusUploaded')
                        : t(STATUS_LABEL_KEYS[job.status] ?? 'knowledgeAuditStatusPending')}
                    </span>
                    {job.status === KnowledgeAuditStatus.Failed && (
                      <button
                        type="button"
                        disabled={retryingJobIds.has(job.jobId)}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleRetry(job.jobId);
                        }}
                        className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-secondary hover:bg-surface disabled:opacity-60"
                      >
                        {t('retry')}
                      </button>
                    )}
                    {!job.uploaded && (
                      <button
                        type="button"
                        disabled={admitting || job.hasUnresolvedBlocking || job.status !== KnowledgeAuditStatus.ReadyForSelection}
                        title={
                          job.status === KnowledgeAuditStatus.ReadyForSelection
                            ? t('knowledgeAuditAddToLocalOne')
                            : t(STATUS_LABEL_KEYS[job.status] ?? 'knowledgeAuditStatusPending')
                        }
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleAddSelected(job.batchId, [job.jobId]);
                        }}
                        className="shrink-0 rounded border border-primary/40 px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/10 disabled:opacity-40"
                      >
                        {t('knowledgeAuditAddToLocal')}
                      </button>
                    )}
                    {!job.uploaded && (
                      <button
                        type="button"
                        disabled={deletingJobId === job.jobId}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleDeleteJob(job.jobId);
                        }}
                        title={t('knowledgeAuditDeleteJobLocalTooltip')}
                        className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-secondary hover:bg-surface disabled:opacity-60"
                      >
                        {t('knowledgeAuditHistoryDelete')}
                      </button>
                    )}
                    {job.uploaded && (
                      <button
                        type="button"
                        disabled={deletingJobId === job.jobId}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleDeleteJob(job.jobId);
                        }}
                        title={t('knowledgeAuditDeleteJobUploadedTooltip')}
                        className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-secondary hover:bg-surface disabled:opacity-60"
                      >
                        {t('knowledgeAuditHistoryDelete')}
                      </button>
                    )}
                    {errorKey && !job.uploaded && (
                      <span
                        className="shrink-0 text-[10px] text-amber-700 dark:text-amber-300"
                        title={job.errorMessage}
                      >
                        {t(errorKey)}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
