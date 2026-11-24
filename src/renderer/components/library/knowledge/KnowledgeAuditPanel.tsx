/**
 * 本地知识冲突确认面板：四选一由主进程原子处理，全部冲突解决后自动本地入库。
 * 只展示冲突原文、检测中摘要和异常诊断；不提供文件清单或云端上传入口。
 */

import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  isBlockingRelation,
  isKnowledgeAuditInboxJob,
  KnowledgeAuditErrorCode,
  type KnowledgeAuditJobDetail,
  type KnowledgeAuditResolveRequest,
  KnowledgeAuditStatus,
  KnowledgeConflictKeepChoice,
  KnowledgeDecisionAction,
  type KnowledgeEvidenceView,
  KnowledgeRelationType,
  type KnowledgeRelationView,
} from '../../../../shared/knowledgeAudit/constants';
import type { TianwenConfig } from '../../../../shared/tianwen/constants';
import { i18nService } from '../../../services/i18n';
import { resolveKnowledgeAuditProgress } from '../../../services/knowledgeAuditProgress';

const t = (key: string): string => i18nService.t(key);

/** 主进程错误码 → 渲染端 i18n 文案（主进程消息仅作诊断）。 */
const ERROR_MESSAGE_KEYS: Record<string, string> = {
  [KnowledgeAuditErrorCode.HashChanged]: 'knowledgeAuditErrorHashChanged',
  [KnowledgeAuditErrorCode.FileMissing]: 'knowledgeAuditErrorFileMissing',
  [KnowledgeAuditErrorCode.UnresolvedConflict]: 'knowledgeAuditErrorUnresolvedConflict',
  [KnowledgeAuditErrorCode.NotReadyForUpload]: 'knowledgeAuditErrorNotReady',
  [KnowledgeAuditErrorCode.TianwenNotConfigured]: 'knowledgeAuditErrorTianwenNotConfigured',
  [KnowledgeAuditErrorCode.TianwenUploadFailed]: 'knowledgeAuditErrorTianwenUploadFailed',
  [KnowledgeAuditErrorCode.ParseFailed]: 'knowledgeAuditStatusFailed',
  [KnowledgeAuditErrorCode.UnsupportedFormat]: 'knowledgeAuditErrorUnsupportedFormat',
  [KnowledgeAuditErrorCode.LocalAdmissionFailed]: 'knowledgeAuditAddToLocalFailed',
};

const busyStatuses = new Set<string>([
  KnowledgeAuditStatus.Pending,
  KnowledgeAuditStatus.Hashing,
  KnowledgeAuditStatus.Parsing,
  KnowledgeAuditStatus.Extracting,
  KnowledgeAuditStatus.Extracted,
  KnowledgeAuditStatus.Comparing,
]);

/** action 保留兼容性；具体保留/排除语义由主进程按 choice 原子处理。 */
const CONFLICT_CHOICE_ACTIONS: Record<KnowledgeConflictKeepChoice, KnowledgeAuditResolveRequest['action']> = {
  [KnowledgeConflictKeepChoice.A]: KnowledgeDecisionAction.SupersedesOld,
  [KnowledgeConflictKeepChoice.B]: KnowledgeDecisionAction.SupersedesOld,
  [KnowledgeConflictKeepChoice.Both]: KnowledgeDecisionAction.KeepBoth,
  [KnowledgeConflictKeepChoice.None]: KnowledgeDecisionAction.Excluded,
};

interface KnowledgeAuditPanelProps {
  /** 保留旧 prop 以兼容调用方；冲突与异常始终覆盖全部批次。 */
  currentBatchId?: string;
  /** 本地入库完成后刷新父组件；保留旧 prop 名称以兼容已有调用方。 */
  onUploaded: () => void;
  /** 调用方已有页面标题（如冲突检查页）时可隐藏面板标题，仅保留「检测中…」状态。 */
  showTitle?: boolean;
}

interface ConflictGroup {
  topic: string;
  members: KnowledgeRelationView[];
}

/** 冲突卡片只展示文档 A/B 与文件名，不推断入库或历史状态。 */
interface ConflictDocSideProps {
  label: string;
  fileName: string;
}

function ConflictDocSide({ label, fileName }: ConflictDocSideProps) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/5 px-2 py-1.5">
      <span className="shrink-0 rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-white">
        {label}
      </span>
      <span className="min-w-0 truncate text-xs font-medium text-foreground" title={fileName}>
        {fileName}
      </span>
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

export function KnowledgeAuditPanel({ onUploaded, showTitle = true }: KnowledgeAuditPanelProps) {
  const audit = window.electron?.knowledgeAudit;
  const [jobs, setJobs] = useState<KnowledgeAuditJobDetail[]>([]);
  // 「设置 → 知识库」的自动冲突检查开关。关闭时主进程跳过整条解析/提取流水线，
  // 这里也不再渲染「分析中 · 提取事实」进度卡（异常与冲突卡片仍需保留）。
  const [autoConflictCheck, setAutoConflictCheck] = useState<boolean | undefined>(undefined);
  const [mutating, setMutating] = useState(false);
  // Ref guards cover rapid clicks before React commits disabled buttons, including other cards.
  const mutationRef = useRef(false);
  const mutationVersionRef = useRef(0);
  const mutationVersion = mutationVersionRef.current;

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

  useEffect(() => {
    if (!audit) return;
    return audit.onChanged(() => { void refresh(); });
  }, [audit, refresh]);

  // 开关可能在其他设置页被改动：挂载时读一次，窗口重新获得焦点时再读一次。
  useEffect(() => {
    let alive = true;
    const readSwitch = (): void => {
      void (async () => {
        try {
          const config = await window.electron?.tianwen?.getConfig() as Partial<TianwenConfig> | null | undefined;
          if (alive) setAutoConflictCheck(config?.autoConflictCheck);
        } catch {
          // 读取失败保持上一次已知值，不因一次 IPC 失败误判开关状态。
        }
      })();
    };
    readSwitch();
    window.addEventListener('focus', readSwitch);
    return () => {
      alive = false;
      window.removeEventListener('focus', readSwitch);
    };
  }, []);

  const relations = useMemo(() => {
    const map = new Map<string, KnowledgeRelationView>();
    for (const job of jobs) {
      for (const relation of job.relations) map.set(relation.relationId, relation);
    }
    return Array.from(map.values());
  }, [jobs]);

  const unresolvedRelations = useMemo(
    () => relations.filter((relation) => (
      (!relation.resolved || !relation.keepChoice)
      && isBlockingRelation(relation.relationType, relation.confidence)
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

  const busyJobs = useMemo(
    () => jobs.filter((job) => busyStatuses.has(job.status)),
    [jobs],
  );
  const hasBusy = busyJobs.length > 0;
  // 两段式进度：提取事实按「已提取文档数」推进（0~50%），仲裁按「已完成文档数」
  // 推进（50~100%）。全部完成后 hasBusy 变 false，进度条自然消失。
  const progress = useMemo(() => resolveKnowledgeAuditProgress(jobs), [jobs]);
  const isConflictBusy = (relation: KnowledgeRelationView) => jobs.some((job) => (
    (job.jobId === relation.jobId || job.jobId === relation.rightJobId)
    && busyStatuses.has(job.status)
  ));
  const exceptionalJobs = jobs.filter((job) => isKnowledgeAuditInboxJob(job) && (
    job.status === KnowledgeAuditStatus.Failed || job.errorCode || job.detectionTruncated
  ));

  if (!audit || (!hasBusy && conflictGroups.length === 0 && exceptionalJobs.length === 0)) return null;

  const showToast = (message: string) => {
    window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
  };

  const handleConflictChoice = async (relation: KnowledgeRelationView, choice: KnowledgeConflictKeepChoice) => {
    if (mutationRef.current || mutationVersion !== mutationVersionRef.current || isConflictBusy(relation)) return;
    mutationRef.current = true;
    setMutating(true);
    try {
      const result = await audit.resolve({
        relationId: relation.relationId,
        choice,
        action: CONFLICT_CHOICE_ACTIONS[choice],
      });
      if (!result.success) {
        showToast(t('knowledgeAuditRequestFailed'));
        return;
      }
      // Invalidate callbacks from the old cards: exclusion can remove adjacent relations too.
      mutationVersionRef.current += 1;
      await refresh();
      onUploaded();
    } catch (error) {
      console.error('[KnowledgeAudit] failed to resolve conflict:', error);
      showToast(t('knowledgeAuditRequestFailed'));
    } finally {
      mutationRef.current = false;
      setMutating(false);
    }
  };

  const handleRetry = async (jobId: string) => {
    if (!audit.retry || mutationRef.current || mutationVersion !== mutationVersionRef.current) return;
    mutationRef.current = true;
    setMutating(true);
    try {
      const result = await audit.retry(jobId);
      if (!result.success) {
        showToast(t('knowledgeAuditRequestFailed'));
        return;
      }
      mutationVersionRef.current += 1;
      await refresh();
      onUploaded();
    } catch (error) {
      console.error('[KnowledgeAudit] failed to retry audit:', error);
      showToast(t('knowledgeAuditRequestFailed'));
    } finally {
      mutationRef.current = false;
      setMutating(false);
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    if (!audit.deleteJob || mutationRef.current || mutationVersion !== mutationVersionRef.current) return;
    mutationRef.current = true;
    setMutating(true);
    try {
      const result = await audit.deleteJob(jobId);
      if (!result.success) {
        showToast(t('knowledgeAuditHistoryDeleteFailed'));
        return;
      }
      mutationVersionRef.current += 1;
      await refresh();
    } catch (error) {
      console.error('[KnowledgeAudit] failed to remove audit:', error);
      showToast(t('knowledgeAuditHistoryDeleteFailed'));
    } finally {
      mutationRef.current = false;
      setMutating(false);
    }
  };

  return (
    <div className="mb-3 rounded-xl border border-border bg-surface-raised p-3">
      {showTitle && (
        <h3 className="mb-2 text-xs font-medium text-foreground">
          {t('knowledgeAuditPanelTitle')}
        </h3>
      )}

      {/* 分析中：参考文档归类的进度卡（转圈 + 阶段 + 进度条）。进度拆成两段：
          提取事实（按已提取文档数）与仲裁（按已完成文档数）。自动冲突检查关闭时
          主进程不做解析/提取，进度卡无意义，故不渲染。 */}
      {autoConflictCheck !== false && hasBusy && progress && (
        <div
          role="status"
          aria-live="polite"
          className="mb-2 rounded-lg border border-border bg-surface px-3 py-2"
        >
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
            <ArrowPathIcon
              className="h-3.5 w-3.5 shrink-0 self-center text-primary motion-safe:animate-spin"
              aria-hidden="true"
            />
            <span className="font-medium text-foreground">{t('knowledgeAuditAnalyzing')}</span>
            <span className="text-secondary">{t(progress.phase)}</span>
            {busyJobs.length > 1 && (
              <span className="text-secondary">
                · {t('knowledgeAuditAnalyzingCount').replace('{count}', String(busyJobs.length))}
              </span>
            )}
          </div>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
            aria-label={t(progress.phase)}
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-raised"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-500"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
        </div>
      )}

      {conflictGroups.length > 0 && (
        <div className="mb-2 space-y-2">
          {conflictGroups.length >= 2 && (
            <div className="text-xs font-medium text-primary">
              {t('knowledgeAuditConflictGroupSummary').replace('{count}', String(conflictGroups.length))}
            </div>
          )}
          {conflictGroups.map((group) => (
            <div key={group.topic} className="rounded-lg border border-primary/25 bg-primary/5 p-2.5">
              {group.members.length > 1 && (
                <div className="mb-2 text-[10px] text-secondary">
                  {t('knowledgeAuditConflictGroupMemberCount').replace('{count}', String(group.members.length))}
                </div>
              )}
              {group.members.map((relation) => (
                <div key={relation.relationId} className="mb-3 last:mb-0">
                  <div className="grid grid-cols-2 gap-2">
                    <ConflictDocSide label={t('knowledgeAuditDocA')} fileName={relation.leftFileName} />
                    <ConflictDocSide label={t('knowledgeAuditDocB')} fileName={relation.rightFileName} />
                  </div>
                  <div className="mt-1.5 rounded-lg border border-primary/20 bg-surface px-3 py-2">
                    <div className="mb-1.5 text-xs font-medium text-secondary">
                      {t('knowledgeAuditConflictDetails')}
                    </div>
                    {relation.relationType === KnowledgeRelationType.Duplicate ? (
                      <p className="text-xs leading-5 text-foreground">
                        {t('knowledgeAuditDuplicateDetail')}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        <ConflictFactSide label={t('knowledgeAuditDocA')} evidence={relation.leftEvidence} />
                        <ConflictFactSide label={t('knowledgeAuditDocB')} evidence={relation.rightEvidence} />
                      </div>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={mutating || isConflictBusy(relation)}
                      onClick={() => void handleConflictChoice(relation, KnowledgeConflictKeepChoice.A)}
                      className="rounded-md bg-primary px-2 py-0.5 text-xs text-white transition-colors hover:bg-primary-hover disabled:opacity-60"
                      title={t('knowledgeAuditKeepDocATooltip')}
                    >
                      {t('knowledgeAuditKeepDocA')}
                    </button>
                    <button
                      type="button"
                      disabled={mutating || isConflictBusy(relation)}
                      onClick={() => void handleConflictChoice(relation, KnowledgeConflictKeepChoice.B)}
                      className="rounded-md bg-primary px-2 py-0.5 text-xs text-white transition-colors hover:bg-primary-hover disabled:opacity-60"
                      title={t('knowledgeAuditKeepDocBTooltip')}
                    >
                      {t('knowledgeAuditKeepDocB')}
                    </button>
                    <button
                      type="button"
                      disabled={mutating || isConflictBusy(relation)}
                      onClick={() => void handleConflictChoice(relation, KnowledgeConflictKeepChoice.Both)}
                      className="rounded-md border border-primary/40 bg-white px-2 py-0.5 text-xs text-primary transition-colors hover:bg-primary/10 disabled:opacity-60 dark:bg-transparent"
                      title={t('knowledgeAuditKeepAllTooltip')}
                    >
                      {t('knowledgeAuditKeepAllDocs')}
                    </button>
                    <button
                      type="button"
                      disabled={mutating || isConflictBusy(relation)}
                      onClick={() => void handleConflictChoice(relation, KnowledgeConflictKeepChoice.None)}
                      className="rounded-md border border-border px-2 py-0.5 text-xs text-secondary transition-colors hover:bg-surface hover:text-foreground disabled:opacity-60"
                      title={t('knowledgeAuditKeepNoneTooltip')}
                    >
                      {t('knowledgeAuditKeepNeitherDoc')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {/* 仅异常诊断，不恢复普通文件清单或手动入库入口。截断检测始终需重新检查。 */}
      {exceptionalJobs.map((job) => (
        <div key={job.jobId} className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-border px-2 py-1.5 text-xs">
          <span className="min-w-0 flex-1 truncate text-foreground" title={job.fileName}>{job.fileName}</span>
          {job.detectionTruncated && (
            <span className="text-amber-700 dark:text-amber-300" title={t('knowledgeAuditTruncatedTooltip')}>
              {t('knowledgeAuditTruncated')}
            </span>
          )}
          {(job.errorCode || job.status === KnowledgeAuditStatus.Failed) && (
            <span className="text-amber-700 dark:text-amber-300" title={job.errorMessage}>
              {t(ERROR_MESSAGE_KEYS[job.errorCode ?? ''] ?? 'knowledgeAuditStatusFailed')}
            </span>
          )}
          <button
            type="button"
            disabled={mutating || busyStatuses.has(job.status)}
            onClick={() => void handleRetry(job.jobId)}
            className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-secondary hover:bg-surface disabled:opacity-60"
          >
            {t(job.detectionTruncated ? 'knowledgeAuditRecheck' : 'retry')}
          </button>
          <button
            type="button"
            disabled={mutating}
            onClick={() => void handleDeleteJob(job.jobId)}
            title={t('knowledgeAuditDeleteJobLocalTooltip')}
            className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-secondary hover:bg-surface disabled:opacity-60"
          >
            {t('knowledgeAuditRemovePending')}
          </button>
        </div>
      ))}
    </div>
  );
}
