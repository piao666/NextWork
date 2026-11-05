/**
 * 入云前本地知识审计面板（开发方案 §17）。
 *
 * 显示“待检测 → 需要确认 → 待上传 → 上传中/完成”的本地入库区，
 * 与天问正式文档有明显状态区别：
 * - 批次任务列表（状态徽章 + 勾选）；
 * - 冲突确认卡片（双方证据 + 用户操作）；
 * - 上传选中文档（唯一触发天问上传的入口）。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  type KnowledgeAuditJobDetail,
  type KnowledgeAuditJobView,
  KnowledgeAuditStatus,
  KnowledgeDecisionAction,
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

const busyStatuses = new Set<string>([
  KnowledgeAuditStatus.Pending,
  KnowledgeAuditStatus.Hashing,
  KnowledgeAuditStatus.Parsing,
  KnowledgeAuditStatus.Extracting,
  KnowledgeAuditStatus.Comparing,
]);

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

interface KnowledgeAuditPanelProps {
  /** 当前激活批次；undefined 时隐藏面板。 */
  batchId?: string;
  /** 上传完成后回调（父组件刷新天问文档列表）。 */
  onUploaded: () => void;
}

export function KnowledgeAuditPanel({ batchId, onUploaded }: KnowledgeAuditPanelProps) {
  const audit = window.electron?.knowledgeAudit;
  const [jobs, setJobs] = useState<KnowledgeAuditJobView[]>([]);
  const [relations, setRelations] = useState<KnowledgeRelationView[]>([]);
  const [uploading, setUploading] = useState(false);
  /** 正在重试的 jobId（防止并发点击）。 */
  const [retryingJobIds, setRetryingJobIds] = useState<Set<string>>(new Set());

  const refresh = useCallback(async () => {
    if (!audit || !batchId) return;
    try {
      const list = await audit.list({ batchId });
      const details = await Promise.all(
        (list ?? []).map((job) => audit.get(job.jobId)),
      );
      const validDetails = details.filter(
        (detail): detail is KnowledgeAuditJobDetail => detail !== null,
      );
      setJobs(validDetails);
      const relationMap = new Map<string, KnowledgeRelationView>();
      for (const detail of validDetails) {
        for (const relation of detail.relations) {
          relationMap.set(relation.relationId, relation);
        }
      }
      setRelations(Array.from(relationMap.values()));
    } catch {
      // 列表失败静默；onChanged 会再次触发刷新。
    }
  }, [audit, batchId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 主进程推送 → 刷新（进度状态实时更新）。
  useEffect(() => {
    if (!audit || !batchId) return;
    return audit.onChanged((payload) => {
      if (payload.batchId && payload.batchId !== batchId) return;
      void refresh();
    });
  }, [audit, batchId, refresh]);

  const unresolvedRelations = useMemo(
    () => relations.filter((relation) => !relation.resolved),
    [relations],
  );
  // 冲突按“主题（subject · predicate）”分组（开发方案 §11.1）。
  const conflictGroups = useMemo(() => {
    const groups = new Map<string, KnowledgeRelationView[]>();
    for (const relation of unresolvedRelations) {
      const topic = `${relation.subject}·${relation.predicate}`;
      const members = groups.get(topic);
      if (members) {
        members.push(relation);
      } else {
        groups.set(topic, [relation]);
      }
    }
    return Array.from(groups.entries(), ([topic, members]) => ({ topic, members }));
  }, [unresolvedRelations]);
  const pendingJobs = jobs.filter((job) => !job.uploaded);
  const hasBusy = pendingJobs.some((job) => busyStatuses.has(job.status));
  const selectableJobs = pendingJobs.filter(
    (job) => job.status === KnowledgeAuditStatus.ReadyForSelection,
  );

  if (!batchId || jobs.length === 0) return null;

  const handleResolve = async (relationId: string, action: string) => {
    if (!audit) return;
    await audit.resolve({ relationId, action });
    void refresh();
  };

  // 修改后重新检测（开发方案 §11.2）。
  const handleRetry = async (jobId: string) => {
    if (!audit || retryingJobIds.has(jobId)) return;
    setRetryingJobIds((prev) => new Set(prev).add(jobId));
    try {
      await audit.retry(jobId);
    } finally {
      setRetryingJobIds((prev) => {
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
      void refresh();
    }
  };

  const handleToggle = async (jobId: string, selected: boolean) => {
    if (!audit || !batchId) return;
    await audit.selectUploads({
      batchId,
      selections: [{ jobId, selected }],
    });
    void refresh();
  };

  const handleUploadSelected = async () => {
    if (!audit || !batchId) return;
    const fileIds = jobs.filter((job) => job.selected && !job.uploaded).map((job) => job.jobId);
    if (fileIds.length === 0) return;
    setUploading(true);
    try {
      const result = await audit.uploadSelected({ batchId, fileIds });
      const okCount = result.results.filter((item) => item.ok).length;
      const failCount = result.results.length - okCount;
      if (okCount > 0) {
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: t('knowledgeAuditUploadDone').replace('{count}', String(okCount)),
          }),
        );
        onUploaded();
      }
      if (failCount > 0) {
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: t('knowledgeAuditUploadPartialFail').replace('{count}', String(failCount)),
          }),
        );
      }
    } finally {
      setUploading(false);
      void refresh();
    }
  };

  return (
    <div className="mb-3 rounded-xl border border-border bg-surface-raised p-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-medium text-foreground">
          {t('knowledgeAuditPanelTitle')}
          {hasBusy && <span className="ml-2 text-secondary">{t('knowledgeAuditDetecting')}</span>}
        </h3>
        <div className="flex items-center gap-2">
          {selectableJobs.length > 0 && (
            <button
              type="button"
              onClick={() => void handleUploadSelected()}
              disabled={uploading || hasBusy || unresolvedRelations.length > 0}
              className="inline-flex h-7 items-center rounded-lg bg-primary px-2.5 text-xs text-white transition-colors hover:bg-primary-hover disabled:opacity-60"
            >
              {uploading
                ? t('knowledgeAuditUploading')
                : t('knowledgeAuditUploadSelected')}
            </button>
          )}
        </div>
      </div>

      {/* 冲突确认卡片（§17.2；按主题分组 §11.1） */}
      {unresolvedRelations.length > 0 && (
        <div className="mb-2 space-y-2">
          {conflictGroups.length >= 2 && (
            <div className="text-xs text-amber-700 dark:text-amber-300">
              {t('knowledgeAuditConflictGroupSummary').replace('{count}', String(conflictGroups.length))}
            </div>
          )}
          {conflictGroups.map((group) => (
            <div
              key={group.topic}
              className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5 text-xs"
            >
              <div className="mb-2 flex items-center gap-2 border-b border-amber-500/20 pb-1.5 font-medium text-amber-700 dark:text-amber-300">
                <span className="truncate">{group.topic}</span>
                <span className="shrink-0 text-secondary">{group.members.length}</span>
              </div>
              <div className="space-y-2">
                {group.members.map((relation) => (
                  <div key={relation.relationId}>
                    <div className="mb-1 flex items-center gap-2 font-medium text-amber-700 dark:text-amber-300">
                      <span>{t(RELATION_LABEL_KEYS[relation.relationType] ?? 'knowledgeAuditRelationUncertain')}</span>
                      <span className="text-secondary">
                        {t('knowledgeAuditConfidence').replace('{value}', relation.confidence.toFixed(2))}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-secondary">
                      <div>
                        <div className="font-medium text-foreground">{relation.leftFileName}</div>
                        <div>{relation.leftValue}</div>
                        {relation.leftEvidence.slice(0, 1).map((evidence) => (
                          <div key={evidence.text} className="mt-0.5 line-clamp-2 opacity-80">
                            {t('knowledgeAuditEvidence')}{evidence.text}
                          </div>
                        ))}
                      </div>
                      <div>
                        <div className="font-medium text-foreground">
                          {relation.rightFileName}
                          {relation.rightIsHistory && (
                            <span className="ml-1 text-secondary">({t('knowledgeAuditHistoryDoc')})</span>
                          )}
                        </div>
                        <div>{relation.rightValue}</div>
                        {relation.rightEvidence.slice(0, 1).map((evidence) => (
                          <div key={evidence.text} className="mt-0.5 line-clamp-2 opacity-80">
                            {t('knowledgeAuditEvidence')}{evidence.text}
                          </div>
                        ))}
                      </div>
                    </div>
                    {(relation.timeOverlap || relation.reason) && (
                      <div className="mt-1 text-secondary opacity-80">
                        {relation.timeOverlap && (
                          <span className="mr-2">{t(`knowledgeAuditTimeOverlap${relation.timeOverlap === 'yes' ? 'Yes' : relation.timeOverlap === 'no' ? 'No' : 'Uncertain'}`)}</span>
                        )}
                        {relation.reason}
                      </div>
                    )}
                    {relation.recommendation === 'request_confirmation' && (
                      <div className="mt-1 text-amber-700 dark:text-amber-300">
                        {t('knowledgeAuditRecommendReview')}
                      </div>
                    )}
                    {relation.recommendation === 'suggest_supersedes' && (
                      <div className="mt-1 text-amber-700 dark:text-amber-300">
                        {t('knowledgeAuditRecommendSupersedes')}
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleResolve(relation.relationId, KnowledgeDecisionAction.SupersedesOld)}
                        className="rounded-md border border-border px-2 py-0.5 hover:bg-surface"
                      >
                        {t('knowledgeAuditActionSupersedesOld')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResolve(relation.relationId, KnowledgeDecisionAction.KeepBoth)}
                        className="rounded-md border border-border px-2 py-0.5 hover:bg-surface"
                      >
                        {t('knowledgeAuditActionKeepBoth')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResolve(relation.relationId, KnowledgeDecisionAction.DifferentScope)}
                        className="rounded-md border border-border px-2 py-0.5 hover:bg-surface"
                      >
                        {t('knowledgeAuditActionDifferentScope')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResolve(relation.relationId, KnowledgeDecisionAction.OverrideWarning)}
                        className="rounded-md border border-border px-2 py-0.5 text-amber-700 hover:bg-surface dark:text-amber-300"
                      >
                        {t('knowledgeAuditActionOverrideWarning')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 上传清单（§17.3） */}
      <div className="space-y-1">
        {jobs.map((job) => {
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
                onChange={(e) => void handleToggle(job.jobId, e.target.checked)}
                className="h-3.5 w-3.5"
              />
              <span className="flex-1 truncate text-xs text-foreground" title={errorKey ? t(errorKey) : job.errorMessage}>
                {job.fileName}
              </span>
              <span
                className={`shrink-0 text-[10px] ${
                  job.uploaded ? 'text-emerald-600 dark:text-emerald-400' : 'text-secondary'
                }`}
              >
                {job.uploaded
                  ? t('knowledgeAuditStatusUploaded')
                  : t(STATUS_LABEL_KEYS[job.status] ?? 'knowledgeAuditStatusPending')}
              </span>
              {job.detectionTruncated && (
                <span
                  className="shrink-0 text-[10px] text-amber-700 dark:text-amber-300"
                  title={t('knowledgeAuditTruncatedTooltip')}
                >
                  {t('knowledgeAuditTruncated')}
                </span>
              )}
              {job.status === KnowledgeAuditStatus.Failed && (
                <button
                  type="button"
                  onClick={() => void handleRetry(job.jobId)}
                  disabled={retryingJobIds.has(job.jobId)}
                  className="shrink-0 rounded-md border border-border px-1.5 py-0.5 text-[10px] text-secondary hover:bg-surface disabled:opacity-60"
                >
                  {t('retry')}
                </button>
              )}
              {errorKey && !job.uploaded && (
                <span className="shrink-0 text-[10px] text-amber-700 dark:text-amber-300" title={job.errorMessage}>
                  {t(errorKey)}
                </span>
              )}
            </label>
          );
        })}
      </div>
    </div>
  );
}
