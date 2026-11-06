/**
 * 入云前本地知识审计面板（开发方案 §17）。
 *
 * - 多批次全量展示：所有未完成/未上传的检测任务按批次分组，
 *   新提交批次不会“顶掉”旧批次（任务仍参与比较，UI 始终可见）；
 * - 冲突确认卡片：按主题分组的双侧证据 + 用户操作；
 * - 上传清单：每批次独立勾选与上传（唯一触发天问上传的入口）；
 * - 本地知识缓存管理：列出/删除本地历史事实缓存
 *   （只删本地，不影响天问已上传文档）。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  type KnowledgeAuditJobDetail,
  KnowledgeAuditStatus,
  KnowledgeDecisionAction,
  type KnowledgeHistoryDocumentView,
  KnowledgeRelationType,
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

const RELATION_LABEL_KEYS: Record<string, string> = {
  [KnowledgeRelationType.SameFact]: 'knowledgeAuditRelationSameFact',
  [KnowledgeRelationType.Supports]: 'knowledgeAuditRelationSupports',
  [KnowledgeRelationType.Complements]: 'knowledgeAuditRelationComplements',
  [KnowledgeRelationType.Related]: 'knowledgeAuditRelationRelated',
  [KnowledgeRelationType.Contradicts]: 'knowledgeAuditRelationContradicts',
  [KnowledgeRelationType.Supersedes]: 'knowledgeAuditRelationSupersedes',
  [KnowledgeRelationType.Uncertain]: 'knowledgeAuditRelationUncertain',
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
};

const busyStatuses = new Set<string>([
  KnowledgeAuditStatus.Pending,
  KnowledgeAuditStatus.Hashing,
  KnowledgeAuditStatus.Parsing,
  KnowledgeAuditStatus.Extracting,
  KnowledgeAuditStatus.Comparing,
]);

interface KnowledgeAuditPanelProps {
  /** 最近一次提交的批次（排序置顶高亮用；面板展示全部批次）。 */
  currentBatchId?: string;
  /** 上传完成后回调（父组件刷新天问文档列表）。 */
  onUploaded: () => void;
}

interface ConflictGroup {
  topic: string;
  members: KnowledgeRelationView[];
}

export function KnowledgeAuditPanel({ currentBatchId, onUploaded }: KnowledgeAuditPanelProps) {
  const audit = window.electron?.knowledgeAudit;
  const [jobs, setJobs] = useState<KnowledgeAuditJobDetail[]>([]);
  const [historyDocs, setHistoryDocs] = useState<KnowledgeHistoryDocumentView[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [retryingJobIds, setRetryingJobIds] = useState<Set<string>>(new Set());
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const [deletingJobId, setDeletingJobId] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<KnowledgeAuditJobDetail[]> => {
    if (!audit?.list) return [];
    try {
      const list = await audit.list({});
      // 活跃任务：未上传且未取消（已上传/已取消的不再占 UI）。
      const active = (list ?? []).filter(
        (job) => !job.uploaded && job.status !== KnowledgeAuditStatus.Cancelled,
      );
      const details = await Promise.all(active.map((job) => audit.get(job.jobId)));
      const next = details.filter((detail): detail is KnowledgeAuditJobDetail => detail !== null);
      setJobs(next);
      if (audit.listHistory) {
        const history = await audit.listHistory();
        setHistoryDocs(history ?? []);
      }
      return next;
    } catch {
      // 列表失败静默；onChanged 会再次触发刷新。
      return [];
    }
  }, [audit]);

  useEffect(() => {
    void refresh();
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
    () => relations.filter((relation) => !relation.resolved),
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
  const checkedUploadableJobs = jobs.filter(
    (job) => job.selected && !job.uploaded && job.status === KnowledgeAuditStatus.ReadyForSelection,
  );
  const checkedDeletableJobs = jobs.filter((job) => job.selected && !job.uploaded);

  if (!audit) return null;
  if (jobs.length === 0 && historyDocs.length === 0) return null;

  const showToast = (message: string) => {
    window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
  };

  /**
   * 冲突决策：选择保留某侧（§11.2）。
   * 只做决策和勾选，不上传——上传统一回清单（行级/批次级按钮）。
   * 勾选是文档级单一状态：后决策覆盖先决策（最后说了算），
   * 多冲突场景不会互相冲突。
   */
  const handlePickSide = async (relation: KnowledgeRelationView, side: 'left' | 'right') => {
    if (!audit) return;
    const pickJobId = side === 'left' ? relation.jobId : relation.rightJobId;
    if (!pickJobId) return;
    const otherJobId = side === 'left' ? relation.rightJobId : relation.jobId;
    const batchId = jobs.find((job) => job.jobId === relation.jobId)?.batchId ?? '';

    const selections: Array<{ jobId: string; selected: boolean }> = [{ jobId: pickJobId, selected: true }];
    if (otherJobId && !relation.rightIsHistory) {
      selections.push({ jobId: otherJobId, selected: false });
    }
    await audit.selectUploads({ batchId, selections });
    await audit.resolve({ relationId: relation.relationId, action: KnowledgeDecisionAction.SupersedesOld });
    void refresh();
  };

  /**
   * 忽略此条冲突（§11.2 暂不上传）：解除阻断但确保两侧都不勾选，
   * 留在本地入库里以后再决定；勾选可随时在清单中手动改。
   */
  const handleSkipRelation = async (relation: KnowledgeRelationView) => {
    if (!audit) return;
    const batchId = jobs.find((job) => job.jobId === relation.jobId)?.batchId ?? '';
    const selections: Array<{ jobId: string; selected: boolean }> = [];
    if (sideUploadable(relation.jobId)) {
      selections.push({ jobId: relation.jobId, selected: false });
    }
    if (relation.rightJobId && !relation.rightIsHistory && sideUploadable(relation.rightJobId)) {
      selections.push({ jobId: relation.rightJobId, selected: false });
    }
    if (selections.length > 0) {
      await audit.selectUploads({ batchId, selections });
    }
    await audit.resolve({ relationId: relation.relationId, action: KnowledgeDecisionAction.KeepBoth });
    void refresh();
  };

  /** 关系某侧当前是否可选上传（任务存在且未上传；状态在 pick 流程中推进）。 */
  const sideUploadable = (jobId?: string): boolean => {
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

  /** 面板级上传：跨批次按各自 batchId 分组调用。 */
  const handleUploadAllSelected = async () => {
    if (!audit) return;
    const byBatch = new Map<string, string[]>();
    for (const job of checkedUploadableJobs) {
      const ids = byBatch.get(job.batchId) ?? [];
      ids.push(job.jobId);
      byBatch.set(job.batchId, ids);
    }
    if (byBatch.size === 0) return;
    setUploading(true);
    try {
      let okCount = 0;
      let failCount = 0;
      for (const [batchId, fileIds] of byBatch) {
        const result = await audit.uploadSelected({ batchId, fileIds });
        okCount += result.results.filter((item) => item.ok).length;
        failCount += result.results.filter((item) => !item.ok).length;
      }
      if (okCount > 0) {
        showToast(t('knowledgeAuditUploadDone').replace('{count}', String(okCount)));
        onUploaded();
      }
      if (failCount > 0) {
        showToast(t('knowledgeAuditUploadPartialFail').replace('{count}', String(failCount)));
      }
    } finally {
      setUploading(false);
      void refresh();
    }
  };

  const handleUploadSelected = async (batchId: string, fileIdsOverride?: string[]) => {
    if (!audit) return;
    const fileIds = fileIdsOverride ?? jobs
      .filter((job) => job.batchId === batchId && job.selected && !job.uploaded)
      .map((job) => job.jobId);
    if (fileIds.length === 0) return;
    setUploading(true);
    try {
      const result = await audit.uploadSelected({ batchId, fileIds });
      const okCount = result.results.filter((item) => item.ok).length;
      const failCount = result.results.length - okCount;
      if (okCount > 0) {
        showToast(t('knowledgeAuditUploadDone').replace('{count}', String(okCount)));
        onUploaded();
      }
      if (failCount > 0) {
        showToast(t('knowledgeAuditUploadPartialFail').replace('{count}', String(failCount)));
      }
    } finally {
      setUploading(false);
      void refresh();
    }
  };

  const handleDeleteHistory = async (fileId: string) => {
    if (!audit?.deleteHistoryDocument || deletingFileId) return;
    setDeletingFileId(fileId);
    try {
      const result = await audit.deleteHistoryDocument(fileId);
      showToast(result?.success ? t('knowledgeAuditHistoryDeleted') : t('knowledgeAuditHistoryDeleteFailed'));
      void refresh();
    } finally {
      setDeletingFileId(null);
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
          {checkedUploadableJobs.length > 0 && (
            <button
              type="button"
              onClick={() => void handleUploadAllSelected()}
              disabled={uploading || hasBusy || unresolvedRelations.length > 0}
              className="inline-flex h-7 items-center rounded-lg bg-primary px-2.5 text-xs text-white transition-colors hover:bg-primary-hover disabled:opacity-60"
              title={t('knowledgeAuditUploadSelectedTooltip')}
            >
              {uploading
                ? t('knowledgeAuditUploading')
                : `${t('knowledgeAuditUploadSelected')} (${checkedUploadableJobs.length})`}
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
          <button
            type="button"
            onClick={() => setHistoryOpen(v => !v)}
            className="text-xs text-secondary hover:text-foreground"
          >
            {t('knowledgeAuditHistorySectionTitle')}
            {historyDocs.length > 0 && ` (${historyDocs.length})`}
          </button>
        </div>
      </div>

      {/* 冲突确认卡片（§17.2 简化版：两侧 + 值 + 一句话证据 + 操作） */}
      {conflictGroups.length > 0 && (
        <div className="mb-2 space-y-2">
          {conflictGroups.length >= 2 && (
            <div className="text-xs font-medium text-amber-700 dark:text-amber-300">
              {t('knowledgeAuditConflictGroupSummary').replace('{count}', String(conflictGroups.length))}
            </div>
          )}
          {conflictGroups.map((group) => (
            <div
              key={group.topic}
              className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5"
            >
              <div className="mb-1.5 flex items-center gap-2 border-b border-amber-500/20 pb-1.5">
                <span className="max-w-[16rem] truncate text-xs font-medium text-amber-700 dark:text-amber-300">
                  {group.topic}
                </span>
                <span className="text-[10px] text-secondary">{group.members.length}</span>
              </div>
              {group.members.map((relation) => {
                const leftUploadable = sideUploadable(relation.jobId);
                const rightUploadable = !relation.rightIsHistory && sideUploadable(relation.rightJobId);
                const rightUploaded = !relation.rightIsHistory
                  && Boolean(jobs.find((job) => job.jobId === relation.rightJobId)?.uploaded);
                return (
                  <div key={relation.relationId} className="mb-2 text-xs last:mb-0">
                    <div className="mb-1 flex items-center gap-2 font-medium text-amber-700 dark:text-amber-300">
                      <span>{t(RELATION_LABEL_KEYS[relation.relationType] ?? 'knowledgeAuditRelationUncertain')}</span>
                      {relation.reason && (
                        <span className="font-normal text-secondary opacity-80">{relation.reason}</span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-secondary">
                      <div>
                        <div className="font-medium text-foreground">
                          {relation.leftFileName}
                          {leftUploadable && (
                            <span className="ml-1 text-[10px] text-primary">{t('knowledgeAuditSideCurrent')}</span>
                          )}
                        </div>
                        <div>{relation.leftValue}</div>
                      </div>
                      <div>
                        <div className="font-medium text-foreground">
                          {relation.rightFileName}
                          {relation.rightIsHistory && (
                            <span className="ml-1 text-[10px] text-secondary">
                              ({t('knowledgeAuditHistoryDocDeleted')})
                            </span>
                          )}
                          {rightUploaded && (
                            <span className="ml-1 text-[10px] text-emerald-600 dark:text-emerald-400">
                              {t('knowledgeAuditStatusUploaded')}
                            </span>
                          )}
                        </div>
                        <div>{relation.rightValue}</div>
                      </div>
                    </div>
                  {/* 明确选择：上传可上传的一侧；两侧都不可传时只剩跳过 */}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {leftUploadable && (
                      <button
                        type="button"
                        onClick={() => void handlePickSide(relation, 'left')}
                        className="rounded-md border border-primary/40 px-2 py-0.5 text-primary hover:bg-primary/10"
                        title={t('knowledgeAuditPickSideTooltip')}
                      >
                        {t('knowledgeAuditKeepSide').replace('{name}', relation.leftFileName)}
                      </button>
                    )}
                    {rightUploadable && relation.rightJobId && (
                      <button
                        type="button"
                        onClick={() => void handlePickSide(relation, 'right')}
                        className="rounded-md border border-primary/40 px-2 py-0.5 text-primary hover:bg-primary/10"
                        title={t('knowledgeAuditPickSideTooltip')}
                      >
                        {t('knowledgeAuditKeepSide').replace('{name}', relation.rightFileName)}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleSkipRelation(relation)}
                      className="rounded-md border border-border px-2 py-0.5 hover:bg-surface"
                      title={t('knowledgeAuditSkipRelationTooltip')}
                    >
                      {t('knowledgeAuditSkipRelation')}
                    </button>
                  </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {/* 上传清单：按批次分组（§17.3），当前批次置顶；上传/删除为面板级单入口 */}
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
                        disabled={uploading || job.status !== KnowledgeAuditStatus.ReadyForSelection}
                        title={
                          job.status === KnowledgeAuditStatus.ReadyForSelection
                            ? t('knowledgeAuditUploadOne')
                            : t(STATUS_LABEL_KEYS[job.status] ?? 'knowledgeAuditStatusPending')
                        }
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleUploadSelected(job.batchId, [job.jobId]);
                        }}
                        className="shrink-0 rounded border border-primary/40 px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/10 disabled:opacity-40"
                      >
                        {t('knowledgeAuditUpload')}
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

      {/* 本地知识缓存管理（§6.2：用户可清理本地旧知识，不影响天问） */}
      {historyOpen && (
        <div className="mt-2 border-t border-border pt-2">
          <div className="mb-1 text-[10px] text-secondary">{t('knowledgeAuditHistoryHint')}</div>
          {historyDocs.length === 0 ? (
            <div className="text-xs text-secondary">{t('knowledgeAuditHistoryEmpty')}</div>
          ) : (
            <div className="max-h-40 space-y-0.5 overflow-y-auto">
              {historyDocs.map((doc) => (
                <div
                  key={doc.fileId}
                  className="flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-surface"
                  title={doc.filePath}
                >
                  <span className="flex-1 truncate text-xs text-foreground">{doc.fileName}</span>
                  <span className="shrink-0 text-[10px] text-secondary">
                    {t('knowledgeAuditHistoryClaimsCount').replace('{count}', String(doc.claimsCount))}
                  </span>
                  <span
                    className={`shrink-0 text-[10px] ${
                      doc.uploaded ? 'text-emerald-600 dark:text-emerald-400' : 'text-secondary'
                    }`}
                  >
                    {t(doc.uploaded ? 'knowledgeAuditHistoryUploaded' : 'knowledgeAuditHistoryNotUploaded')}
                  </span>
                  {doc.fileMissing && (
                    <span
                      className="shrink-0 text-[10px] text-amber-700 dark:text-amber-300"
                      title={t('knowledgeAuditHistoryFileMissingTooltip')}
                    >
                      {t('knowledgeAuditHistoryFileMissing')}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={deletingFileId === doc.fileId}
                    onClick={() => void handleDeleteHistory(doc.fileId)}
                    className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-secondary hover:bg-surface disabled:opacity-60"
                  >
                    {t('knowledgeAuditHistoryDelete')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
