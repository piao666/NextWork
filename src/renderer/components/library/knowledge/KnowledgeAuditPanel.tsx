/**
 * 入云前本地知识审计面板（开发方案 §17）。
 *
 * - 多批次全量展示：所有未完成/未上传的检测任务按批次分组，
 *   新提交批次不会“顶掉”旧批次（任务仍参与比较，UI 始终可见）；
 * - 冲突确认卡片：先见文档 A / 文档 B（名称），再见「冲突详情」，
 *   两侧事实与冲突判定集中一处展示，蓝白色调；
 *   用户四选一：保留 A、保留 B、保留全部、都不保留；
 * - 上传清单：每批次独立勾选与上传（唯一触发天问上传的入口）；
 * - 本地知识缓存管理：列出/删除本地历史事实缓存
 *   （只删本地，不影响天问已上传文档；已删除文件不再保留缓存）。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  type KnowledgeAuditJobDetail,
  KnowledgeAuditStatus,
  KnowledgeDecisionAction,
  type KnowledgeEvidenceView,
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
  /** 上传完成后回调（父组件刷新天问文档列表）。 */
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

/** 冲突详情中的单侧事实（文档 A / 文档 B）：事实值 + 原文证据，列与其上方所属文档对齐。 */
interface ConflictFactSideProps {
  /** 侧标签（文档 A / 文档 B）。 */
  label: string;
  /** 该侧的事实值（关键结论）。 */
  fact?: string;
  /** 该侧的原文证据片段。 */
  evidence: KnowledgeEvidenceView[];
}

function ConflictFactSide({ label, fact, evidence }: ConflictFactSideProps) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1">
        <span className="shrink-0 rounded bg-primary/10 px-1 py-0.5 text-[10px] font-medium text-primary">
          {label}
        </span>
        <span className="shrink-0 text-[11px] text-secondary">{t('knowledgeAuditFactValueLabel')}</span>
      </div>
      <div className="mt-1 break-words text-xs font-medium text-foreground">{fact ?? '—'}</div>
      {evidence.length > 0 && (
        <div className="mt-1">
          <div className="text-[11px] text-secondary">{t('knowledgeAuditEvidence')}</div>
          <ul className="mt-0.5 space-y-0.5">
            {evidence.slice(0, 2).map((item, index) => (
              <li key={index} className="truncate text-[11px] leading-4 text-secondary" title={item.text}>
                {item.text}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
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
   * 冲突决策四选一（保留 A / 保留 B / 保留全部 / 都不保留）。
   * 只做决策和勾选，不上传——上传统一回清单（行级/批次级按钮）。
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
      // 都不保留：解除阻断并取消两侧勾选，文件留在本地入库以后再决定。
      if (leftJobId && sideUploadable(leftJobId)) selections.push({ jobId: leftJobId, selected: false });
      if (rightJobId && sideUploadable(rightJobId)) selections.push({ jobId: rightJobId, selected: false });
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
                const leftUploadable = sideUploadable(relation.jobId);
                const rightUploaded = !relation.rightIsHistory
                  && Boolean(jobs.find((job) => job.jobId === relation.rightJobId)?.uploaded);
                const confidenceLabel = t('knowledgeAuditConfidence').replace(
                  '{value}',
                  `${Math.round(relation.confidence * 100)}%`,
                );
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
                    {/* 再见冲突详情：主题 + 两侧事实 + 冲突判定，全部集中在此展示 */}
                    <div className="mt-1.5 rounded-lg border border-primary/20 bg-surface px-2 py-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="shrink-0 rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-white">
                          {t('knowledgeAuditConflictDetails')}
                        </span>
                        <span className="shrink-0 text-[11px] text-secondary">
                          {t('knowledgeAuditConflictTopic')}
                        </span>
                        <span
                          className="min-w-0 flex-1 truncate text-[11px] font-medium text-primary"
                          title={group.topic}
                        >
                          {group.topic}
                        </span>
                      </div>
                      {/* 两侧事实与证据，列与上方所属文档对齐 */}
                      <div className="mt-1.5 grid grid-cols-2 gap-2">
                        <ConflictFactSide
                          label={t('knowledgeAuditDocA')}
                          fact={relation.leftValue}
                          evidence={relation.leftEvidence}
                        />
                        <ConflictFactSide
                          label={t('knowledgeAuditDocB')}
                          fact={relation.rightValue}
                          evidence={relation.rightEvidence}
                        />
                      </div>
                      {/* 冲突判定：关系类型 + 置信度 + 判定理由 */}
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 border-t border-primary/15 pt-1.5 text-xs">
                        <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
                          {t(RELATION_LABEL_KEYS[relation.relationType] ?? 'knowledgeAuditRelationUncertain')}
                        </span>
                        <span className="shrink-0 text-secondary">{confidenceLabel}</span>
                        {relation.reason && (
                          <span className="min-w-0 flex-1 text-secondary opacity-80">{relation.reason}</span>
                        )}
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
