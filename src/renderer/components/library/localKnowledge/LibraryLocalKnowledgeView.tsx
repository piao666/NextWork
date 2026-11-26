/**
 * 资料库「本地知识库」tab — 文档自动分类。
 *
 * 文档先复制进本地知识库；第一次「一键整理」按内容生成两层目录（一级类目 → 事），
 * 之后加进来的新文档自动逐篇归到已有的事或新建，拿不准的进「待整理」。自动收录、自动归位固定开着，没有设置入口。
 * 数据和整理都在主进程（window.electron.docClassify.*），这里只负责显示和触发。
 *
 * Layout: toolbar → banners (model missing, job card, notices) → tree on the left, documents on the right.
 * Pure logic lives in localKbModel.ts; the pieces are LocalKbToolbar, LocalKbTree, LocalKbDocList,
 * LocalKbMoveDialog and LocalKbJobCard.
 *
 * With knowledgeBaseId the view is embedded in 「知识库 → 文档」 (the only place it is mounted now):
 * local documents and Tianwen documents share one list (KnowledgeDocTable, matching in knowledgeDocMerge.ts,
 * which rows show in knowledgeDocView.ts). The tree starts with 全部文档 / 已解析 / 未解析 and 冲突检查
 * (the pre-upload check, KnowledgeAuditPanel), then the folders with 「待整理」 last. Rows can be checked to
 * move several at once, and 未解析 has 「一键解析」.
 */

import {
  BookOpenIcon,
  CheckCircleIcon,
  DocumentIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  ShieldExclamationIcon,
  Squares2X2Icon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';

import {
  type DocClassifyResult,
  type LocalKbDocument,
  type LocalKbJob,
  LocalKbJobKind,
  LocalKbJobStatus,
  type LocalKbState,
} from '../../../../shared/docClassify/constants';
import {
  isKnowledgeAuditInboxJob,
  KNOWLEDGE_AUDIT_UPLOADABLE_EXTENSIONS,
  KnowledgeAuditErrorCode,
  KnowledgeAuditSourceType,
  KnowledgeStaleReuploadState,
} from '../../../../shared/knowledgeAudit/constants';
import type { TianwenKbDocument } from '../../../../shared/tianwen/constants';
import { MANAGEMENT_TITLE_TEXT } from '../../common/managementTypography';
import { KnowledgeAuditPanel } from '../knowledge/KnowledgeAuditPanel';
import { knowledgeAuditSubmitMessage } from '../knowledge/knowledgeAuditSubmitMessage';
import { useTianwenAutoConflictCheck } from '../knowledge/useTianwenAutoConflictCheck';
import LibraryShareConfirmDialog from '../LibraryShareConfirmDialog';
import {
  canDeepProcess,
  countAuditJobsToHandle,
  getAuditForLocalDocument,
  getFilterNodeKey,
  getRowName,
  KnowledgeDocFilter,
  type KnowledgeDocRow,
  matchKnowledgeDocs,
} from './knowledgeDocMerge';
import KnowledgeDocTable, {
  type KnowledgeDocActions,
  type KnowledgeDocSelection,
  KnowledgeDocViewMode,
} from './KnowledgeDocTable';
import {
  buildAllRows,
  buildKnowledgeDocView,
  countDocFilters,
  getKnowledgeDocViewKey,
  type KnowledgeDocView,
  KnowledgeDocViewKind,
} from './knowledgeDocView';
import LocalKbDocList, { type LocalKbRowActions } from './LocalKbDocList';
import LocalKbJobCard, { LocalKbNotice } from './LocalKbJobCard';
import {
  buildLocalKbModel,
  EMPTY_LOCAL_KB_STATE,
  formatDateRange,
  getDateRange,
  getDocLocation,
  getJobKey,
  getSelectionDocuments,
  getSelectionKey,
  isJobRunning,
  LOCAL_KB_ALL_SELECTION,
  LocalKbLocationKind,
  type LocalKbMoveRequest,
  LocalKbNodeKind,
  type LocalKbSelection,
  normalizeLocalKbState,
  resolveSelection,
  resolveSuggestionTarget,
  searchDocuments,
} from './localKbModel';
import LocalKbMoveDialog from './LocalKbMoveDialog';
import LocalKbOrganizeReview from './LocalKbOrganizeReview';
import LocalKbToolbar from './LocalKbToolbar';
import LocalKbTree, { type LocalKbTreeExtraNode } from './LocalKbTree';
import {
  BANNER_WARNING,
  BUTTON,
  callDocClassify,
  formatDuration,
  getCategoryLabel,
  getRevealLabel,
  HINT_TEXT,
  LocalKbLocationMode,
  NoticeTone,
  PRIMARY_BUTTON,
  t,
  tf,
} from './localKbUi';
import { planParseUploads } from './parseUploadPlan';
import { useKnowledgeCloud } from './useKnowledgeCloud';

const NOTICE_AUTO_HIDE_MS = 6000;

/** Finished runs the user closed, and runs seen running; kept across tab switches. */
const dismissedJobKeys = new Set<string>();
const observedRunningJobKeys = new Set<string>();

interface NoticeState {
  id: number;
  tone: NoticeTone;
  text: string;
}

const FILTER_BY_NODE_KEY = new Map<string, KnowledgeDocFilter>(
  Object.values(KnowledgeDocFilter).map((filter) => [getFilterNodeKey(filter), filter]),
);

const VIEW_FILTER: Partial<Record<KnowledgeDocViewKind, KnowledgeDocFilter>> = {
  [KnowledgeDocViewKind.All]: KnowledgeDocFilter.All,
  [KnowledgeDocViewKind.Parsed]: KnowledgeDocFilter.Parsed,
  [KnowledgeDocViewKind.Unparsed]: KnowledgeDocFilter.Unparsed,
  [KnowledgeDocViewKind.Conflicts]: KnowledgeDocFilter.Conflicts,
};

/** Which tree entry is highlighted for a view; nothing while searching. */
const getViewSelectionKey = (view: KnowledgeDocView): string => {
  const filter = VIEW_FILTER[view.kind];
  if (filter) return getFilterNodeKey(filter);
  switch (view.kind) {
    case KnowledgeDocViewKind.Category:
    case KnowledgeDocViewKind.Event:
      return view.id ? getSelectionKey({ kind: view.kind, id: view.id }) : '';
    case KnowledgeDocViewKind.Unsorted:
      return LocalKbNodeKind.Pending;
    default:
      return '';
  }
};

export interface LibraryLocalKnowledgeViewProps {
  /** Tianwen knowledge base to merge with; set when the view is embedded in 「知识库 → 文档」. */
  knowledgeBaseId?: string;
  /** Open a Tianwen document's detail drawer (owned by the 知识库 tab). */
  onOpenCloudDoc?: (doc: TianwenKbDocument) => void;
}

const LibraryLocalKnowledgeView: React.FC<LibraryLocalKnowledgeViewProps> = ({ knowledgeBaseId, onOpenCloudDoc }) => {
  const api = window.electron?.docClassify;
  const embedded = Boolean(knowledgeBaseId);
  const cloud = useKnowledgeCloud(knowledgeBaseId);
  // 「自动冲突检查」关闭时文档直接入库：提交提示不再描述检测流程。
  const autoConflictCheck = useTianwenAutoConflictCheck();
  /** Top entry in the 知识库 tab; null while a tree node is selected. */
  const [filter, setFilter] = useState<KnowledgeDocFilter | null>(KnowledgeDocFilter.All);
  const [viewMode, setViewMode] = useState<KnowledgeDocViewMode>(KnowledgeDocViewMode.List);
  const [auditBatchId, setAuditBatchId] = useState<string | undefined>(undefined);
  const [state, setState] = useState<LocalKbState>(EMPTY_LOCAL_KB_STATE);
  const [loaded, setLoaded] = useState(false);
  const [modelReady, setModelReady] = useState(true);
  const [selection, setSelection] = useState<LocalKbSelection>(LOCAL_KB_ALL_SELECTION);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [removingIds, setRemovingIds] = useState<string[] | null>(null);
  const [deletingParseRow, setDeletingParseRow] = useState<KnowledgeDocRow | null>(null);
  const [movingIds, setMovingIds] = useState<string[] | null>(null);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());
  const [confirmParseIds, setConfirmParseIds] = useState<string[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const noticeIdRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastJobRef = useRef<LocalKbJob | null>(null);
  const runningJobKeyRef = useRef<string | null>(null);
  const submittingRef = useRef(false);

  const model = useMemo(() => buildLocalKbModel(state), [state]);
  const modelRef = useRef(model);
  useEffect(() => {
    modelRef.current = model;
  }, [model]);

  /** 解析计划需要云端列表判孤儿绑定；用 ref 避免云端刷新导致 submitParse 身份变化。 */
  const cloudStateRef = useRef(cloud);
  useEffect(() => {
    cloudStateRef.current = cloud;
  }, [cloud]);

  const showNotice = useCallback((tone: NoticeTone, text: string) => {
    noticeIdRef.current += 1;
    setNotice({ id: noticeIdRef.current, tone, text });
  }, []);

  /** Show an error notice for a failed call; returns whether the call succeeded. */
  const report = useCallback((result: DocClassifyResult<unknown>): boolean => {
    if (!result.success) showNotice(NoticeTone.Error, tf('localKbActionFailed', { message: result.error || t('unknownError') }));
    return result.success;
  }, [showNotice]);

  const refreshState = useCallback(async () => {
    if (!api) return;
    const res = await callDocClassify(() => api.getState());
    if (res.success && res.data) setState(normalizeLocalKbState(res.data));
  }, [api]);

  // ------------------------------------------------------------ load and subscribe

  useEffect(() => {
    if (!api) return undefined;
    let alive = true;
    let pushed = false;
    void callDocClassify(() => api.getState()).then((res) => {
      if (!alive) return;
      if (res.success && res.data && !pushed) setState(normalizeLocalKbState(res.data));
      else if (!res.success) report(res);
      setLoaded(true);
    });
    let off: (() => void) | undefined;
    try {
      off = api.onChanged((next) => {
        pushed = true;
        if (next.job?.status === LocalKbJobStatus.Running) {
          const key = getJobKey(next.job);
          runningJobKeyRef.current = key;
          observedRunningJobKeys.add(key);
        }
        setState(normalizeLocalKbState(next));
        setLoaded(true);
      });
    } catch (error) {
      console.error('[LocalKb] failed to subscribe to changes:', error);
    }
    return () => {
      alive = false;
      off?.();
    };
  }, [api, report]);

  useEffect(() => {
    if (!api) return undefined;
    let alive = true;
    const refresh = (): void => {
      void callDocClassify(() => api.getModelConfigStatus()).then((res) => {
        if (alive && res.success && res.data) setModelReady(res.data.configured);
      });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      alive = false;
      window.removeEventListener('focus', refresh);
    };
  }, [api]);

  // ------------------------------------------------------------ job transitions

  useEffect(() => {
    const job = state.job;
    lastJobRef.current = job;
    if (!job) return;
    const key = getJobKey(job);
    if (job.status === LocalKbJobStatus.Running) {
      runningJobKeyRef.current = key;
      observedRunningJobKeys.add(key);
      return;
    }
    setCancelling(false);
    if (runningJobKeyRef.current !== key) return;
    runningJobKeyRef.current = null;
    const missing = job.missingSourceCount > 0 ? tf('localKbMissingSources', { count: job.missingSourceCount }) : '';
    if (job.status !== LocalKbJobStatus.Done || job.kind === LocalKbJobKind.Place) {
      if (missing) showNotice(NoticeTone.Error, missing);
      return;
    }
    const duration = job.finishedAt !== null && job.startedAt > 0 ? job.finishedAt - job.startedAt : 0;
    const summary = job.organizeSummary
      ? (job.organizeSummary.placed + job.organizeSummary.created > 0
        ? tf('localKbIncrementalDone', { ...job.organizeSummary })
        : t('localKbIncrementalNothing'))
      : tf('localKbOrganizeDone', {
        categories: model.counts.categories, events: model.counts.events, duration: formatDuration(duration),
      });
    showNotice(missing ? NoticeTone.Error : NoticeTone.Success, [summary, missing].filter(Boolean).join(' '));
  }, [model.counts.categories, model.counts.events, showNotice, state.job]);

  useEffect(() => {
    if (!notice || notice.tone === NoticeTone.Error) return undefined;
    const id = notice.id;
    const timer = window.setTimeout(() => {
      setNotice((current) => (current?.id === id ? null : current));
    }, NOTICE_AUTO_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // ------------------------------------------------------------ toolbar actions

  const busy = isJobRunning(state.job);
  const organized = state.organizedAt !== null;

  // Added files go through the conflict check first; the check adds the ones it lets in to the knowledge base.
  const handleAdd = useCallback(() => {
    const pickFiles = window.electron?.dialog?.selectFiles;
    const audit = window.electron?.knowledgeAudit;
    if (!pickFiles || !audit?.submitBatch) return;
    void (async () => {
      // 选择器只提供「可上传天问」的格式：否则用户选了 html 等天问不收的类型，
      // 会被上传门禁静默丢弃（见 KNOWLEDGE_AUDIT_UPLOADABLE_EXTENSIONS）。
      const picked = await pickFiles({
        title: t('localKbAddFiles'),
        filters: [{ name: t('localKbAddFiles'), extensions: [...KNOWLEDGE_AUDIT_UPLOADABLE_EXTENSIONS] }],
      });
      if (!picked?.success || picked.paths.length === 0) return;
      try {
        const result = await audit.submitBatch({ filePaths: picked.paths, sourceType: KnowledgeAuditSourceType.Manual });
        const message = knowledgeAuditSubmitMessage(result, t, 'localKbAddSubmitted', autoConflictCheck);
        if (message === null) {
          showNotice(NoticeTone.Error, t('localKbAddSubmitFailed'));
          return;
        }
        if (result.batchId) setAuditBatchId(result.batchId);
        if (message) showNotice(NoticeTone.Info, message);
      } catch (error) {
        console.error('[LocalKb] add submit failed:', error);
        showNotice(NoticeTone.Error, t('localKbAddSubmitFailed'));
      }
    })();
  }, [autoConflictCheck, showNotice]);

  const startOrganize = useCallback(() => {
    if (!api) return;
    setNotice(null);
    void callDocClassify(() => api.organize()).then(report);
  }, [api, report]);

  const startRebuild = useCallback(() => {
    if (!api) return;
    setConfirmRebuild(false);
    setNotice(null);
    void callDocClassify(() => api.organizeAll()).then(report);
  }, [api, report]);

  const undoOrganize = useCallback(() => {
    if (!api) return;
    void callDocClassify(() => api.undoOrganize()).then((result) => {
      if (report(result)) showNotice(NoticeTone.Success, t('localKbUndoOrganizeDone'));
    });
  }, [api, report, showNotice]);

  const retryPlace = useCallback(() => {
    if (!api) return;
    setNotice(null);
    void callDocClassify(() => api.placePending()).then(report);
  }, [api, report]);

  // ------------------------------------------------------------ job card actions

  const job = state.job;
  const jobKey = job ? getJobKey(job) : '';
  const showJobCard = job !== null && (
    job.status === LocalKbJobStatus.Running
    || (job.status === LocalKbJobStatus.Failed && !dismissedJobKeys.has(jobKey))
    || (job.status === LocalKbJobStatus.Cancelled && observedRunningJobKeys.has(jobKey) && !dismissedJobKeys.has(jobKey))
  );

  const handleCancelJob = useCallback(() => {
    if (!api) return;
    setCancelling(true);
    void callDocClassify(() => api.cancelJob()).then((res) => {
      if (!report(res)) setCancelling(false);
    });
  }, [api, report]);

  const dismissJob = useCallback(() => {
    if (jobKey) dismissedJobKeys.add(jobKey);
    rerender();
  }, [jobKey]);

  const retryJob = useCallback(() => {
    if (!job) return;
    dismissJob();
    if (job.kind === LocalKbJobKind.Place) retryPlace();
    else if (job.kind === LocalKbJobKind.Rebuild) setConfirmRebuild(true);
    else startOrganize();
  }, [dismissJob, job, retryPlace, startOrganize]);

  // ------------------------------------------------------------ tree

  const resolvedSelection = resolveSelection(model, selection);
  const searching = deferredQuery.trim().length > 0;
  const selectionKey = searching ? '' : getSelectionKey(resolvedSelection);

  const handleSelect = useCallback((next: LocalKbSelection) => {
    setSelection(next);
    setFilter(null);
    setQuery('');
  }, []);

  const handleSelectFilter = useCallback((key: string) => {
    const next = FILTER_BY_NODE_KEY.get(key);
    if (!next) return;
    setFilter(next);
    setQuery('');
  }, []);

  const handleToggle = useCallback((categoryId: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  }, []);

  const handleCollapseAll = useCallback((collapse: boolean) => {
    setCollapsed(collapse ? new Set(modelRef.current.tree.map((category) => category.id)) : new Set());
  }, []);

  const handleStartRename = useCallback((target: LocalKbSelection) => {
    if (isJobRunning(lastJobRef.current)) return;
    setEditingKey(getSelectionKey(target));
  }, []);

  const handleCancelRename = useCallback(() => setEditingKey(null), []);

  const handleCommitRename = useCallback((target: LocalKbSelection, rawName: string) => {
    setEditingKey(null);
    const name = rawName.trim();
    const id = target.id;
    if (!api || !id || !name) return;
    const current = modelRef.current;
    if (target.kind === LocalKbNodeKind.Category) {
      const category = current.categoryById.get(id);
      if (name === getCategoryLabel(id, category?.name ?? '')) return;
      setState((prev) => ({
        ...prev,
        categories: prev.categories.map((c) => (c.id === id ? { ...c, name } : c)),
      }));
      void callDocClassify(() => api.renameCategory(id, name)).then((res) => {
        if (!report(res)) void refreshState();
      });
    } else if (target.kind === LocalKbNodeKind.Event) {
      if (name === current.eventById.get(id)?.name) return;
      setState((prev) => ({
        ...prev,
        events: prev.events.map((e) => (e.id === id ? { ...e, name } : e)),
      }));
      void callDocClassify(() => api.renameEvent(id, name)).then((res) => {
        if (!report(res)) void refreshState();
      });
    }
  }, [api, refreshState, report]);

  // ------------------------------------------------------------ document actions

  const moveDocument = useCallback((docId: string, request: LocalKbMoveRequest) => {
    if (!api) return;
    void callDocClassify(() => api.moveDocument(docId, request.eventId, request.newEventName)).then(report);
  }, [api, report]);

  /**
   * Move several documents to one folder. A new folder is created by the first move; the rest go to
   * the folder of that name in the state the move returns.
   */
  const moveDocuments = useCallback(async (docIds: string[], request: LocalKbMoveRequest) => {
    if (!api || docIds.length === 0) return;
    const [first, ...rest] = docIds;
    if (!report(await callDocClassify(() => api.moveDocument(first, request.eventId, request.newEventName)))) return;
    let eventId = request.eventId;
    if (!eventId) {
      const res = await callDocClassify(() => api.getState());
      const name = request.newEventName?.trim() ?? '';
      eventId = res.success && res.data
        ? normalizeLocalKbState(res.data).events.find((event) => event.name.trim() === name)?.id ?? null
        : null;
      if (!eventId) {
        report({ success: false, error: t('unknownError') });
        return;
      }
    }
    for (const docId of rest) {
      const target = eventId;
      if (!report(await callDocClassify(() => api.moveDocument(docId, target)))) return;
    }
  }, [api, report]);

  // Parsing uploads the copy the conflict check let in. Documents that never went through the check
  // (in the knowledge base before it was wired in) are sent to it first, as before.
  const submitParse = useCallback((docs: LocalKbDocument[]) => {
    const audit = window.electron?.knowledgeAudit;
    if (docs.length === 0 || !audit?.list || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    void (async () => {
      try {
        const cloudState = cloudStateRef.current;
        // 云端列表加载无误才参与孤儿判定：没加载成功时的空集会把所有绑定误判成孤儿。
        const visibleCloudDocIds = cloudState.cloudLoaded && !cloudState.cloudError
          ? new Set(cloudState.cloudDocs.map((doc) => doc.id))
          : undefined;
        let jobs = await audit.list({});
        let plan = planParseUploads(docs, jobs, { visibleCloudDocIds });
        if (plan.orphans.length > 0) {
          // 幽灵绑定自愈：任务声称已上传、绑定的云文档却已不在云端列表（外部删除等）。
          // 条目显示未解析、但所有桶都不收 → 点解析静默无反应且无出口；这里清绑定
          // 让任务回可放行态，重新取任务再计划（按云端可见集合，409 复用会自动绑回仍存在的那份）。
          for (const tianwenDocumentId of new Set(plan.orphans.map((orphan) => orphan.tianwenDocumentId))) {
            await audit.resetCloudBinding({ tianwenDocumentId });
          }
          jobs = await audit.list({});
          plan = planParseUploads(docs, jobs, { visibleCloudDocIds });
        }
        const messages: string[] = [];
        let uploaded = 0;
        let failed = 0;
        // 已入库文档内容更新过时，旧任务的放行哈希不再匹配 → 上传被门禁拦下；
        // 这类失败自动改为重新送检（分支 A：未上传文档更新后重走冲突检测）。
        const docByJobId = new Map<string, LocalKbDocument>();
        for (const doc of docs) {
          const job = getAuditForLocalDocument(doc, jobs);
          if (job) docByJobId.set(job.jobId, doc);
        }
        const reauditPaths = new Set<string>();
        for (const [batchId, jobIds] of plan.uploads) {
          await audit.selectUploads({ batchId, selections: jobIds.map((jobId) => ({ jobId, selected: true })) });
          const result = await audit.uploadSelected({ batchId, fileIds: jobIds });
          for (const item of result.results) {
            if (item.ok) {
              uploaded += 1;
            } else if (item.errorCode === KnowledgeAuditErrorCode.HashChanged) {
              const doc = docByJobId.get(item.fileId);
              if (doc) reauditPaths.add(doc.filePath);
            } else {
              failed += 1;
            }
          }
        }
        if (uploaded > 0) messages.push(tf('knowledgeDocParseStarted', { count: uploaded }));
        if (failed > 0) messages.push(tf('knowledgeAuditUploadPartialFail', { count: failed }));
        // 不同步文档：覆盖重传（新的上去、云端旧版删除），入口与文案沿用「解析」。
        if (plan.reupload.length > 0) {
          const reuploadStale = window.electron?.knowledgeAudit?.reuploadStale;
          if (reuploadStale) {
            const response = await reuploadStale({ filePaths: plan.reupload.map((doc) => doc.filePath) });
            const reuploaded = response.results.filter((item) => item.ok).length;
            const needsReview = response.results.filter(
              (item) => item.state === KnowledgeStaleReuploadState.NeedsReview,
            ).length;
            const reuploadFailed = response.results.filter(
              (item) => item.state === KnowledgeStaleReuploadState.Failed,
            ).length;
            if (reuploaded > 0) messages.push(tf('knowledgeDocStaleReuploaded', { count: reuploaded }));
            if (needsReview > 0) messages.push(tf('knowledgeDocStaleNeedsReview', { count: needsReview }));
            if (reuploadFailed > 0) messages.push(tf('knowledgeDocStaleFailed', { count: reuploadFailed }));
          }
        }
        if (plan.toAudit.length > 0) {
          for (const doc of plan.toAudit) reauditPaths.add(doc.filePath);
        }
        if (reauditPaths.size > 0) {
          const result = await audit.submitBatch({
            filePaths: [...reauditPaths],
            sourceType: KnowledgeAuditSourceType.Manual,
            // 这里是"用户要求现在就重检"：既有从未检测过的文档，也有放行哈希不匹配
            // （源内容在检测后变过）的已入库文档。后者必须 force，否则会被更新分支
            // 静默消化、拿不到可放行的检测任务，上传会一直报哈希不匹配。
            force: true,
          });
          const message = knowledgeAuditSubmitMessage(result, t, 'knowledgeDocParseSubmittedMany');
          if (message !== null) {
            if (result.batchId) setAuditBatchId(result.batchId);
            if (message) messages.push(message);
          } else {
            failed += reauditPaths.size;
            messages.push(t('knowledgeDocParseSubmitFailed'));
          }
        }
        if (plan.waiting.length > 0) messages.push(tf('knowledgeDocParseWaiting', { count: plan.waiting.length }));
        setCheckedKeys(new Set());
        if (messages.length > 0) showNotice(failed > 0 ? NoticeTone.Error : NoticeTone.Info, messages.join(' '));
      } catch (error) {
        console.error('[LocalKb] parse submit failed:', error);
        showNotice(NoticeTone.Error, t('knowledgeDocParseSubmitFailed'));
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    })();
  }, [showNotice]);

  const rowActions = useMemo<LocalKbRowActions>(() => ({
    onOpen: (docId) => {
      if (api) void callDocClassify(() => api.openDocument(docId)).then(report);
    },
    onReveal: (docId) => {
      if (api) void callDocClassify(() => api.revealDocument(docId)).then(report);
    },
    onMove: (docId) => setMovingIds([docId]),
    onRemove: (docId) => setRemovingIds([docId]),
    onAccept: (docId) => {
      const current = modelRef.current;
      const request = resolveSuggestionTarget(current, current.docById.get(docId)?.suggestion ?? null);
      if (request) moveDocument(docId, request);
    },
  }), [api, moveDocument, report]);

  const docActions = useMemo<KnowledgeDocActions>(() => ({
    onOpenLocal: rowActions.onOpen,
    onReveal: rowActions.onReveal,
    onMove: rowActions.onMove,
    onRemove: rowActions.onRemove,
    onAccept: rowActions.onAccept,
    onDeepProcess: (docId) => {
      const doc = modelRef.current.docById.get(docId);
      if (doc) submitParse([doc]);
    },
    onOpenCloud: (doc) => onOpenCloudDoc?.(doc),
    // 删除解析：确认弹窗接管（见 confirmDeleteParse）。
    onDeleteParse: (row) => setDeletingParseRow(row),
  }), [onOpenCloudDoc, rowActions, submitParse]);

  // Removes the documents from the knowledge base only: the copies and their folder entries go, the
  // user's original files stay. The Tianwen copies are untouched here — deleting them is the
  // explicit「删除解析」flow.
  const confirmRemove = useCallback(async () => {
    const docIds = removingIds;
    setRemovingIds(null);
    if (!api || !docIds || docIds.length === 0) return;
    for (const docId of docIds) {
      if (!report(await callDocClassify(() => api.removeDocument(docId)))) return;
    }
    setCheckedKeys(new Set());
  }, [api, removingIds, report]);

  // 删除解析（已解析条目的自救口）：只删天问端文档与解析结果，本地记录与冲突检查记录保留。
  // 云端删除结果不做成败分支：删除成功、云端 404（早已删）或超时（清理可能已实际完成）
  // 都继续清本地绑定；云端那份若还在，列表刷新会按文件名重新配对回「已解析」，可重试。
  // 绑定重置只清云端三件套：任务回可放行态、事实行去掉上传标记，检测事实与冲突关系保留。
  const confirmDeleteParse = (): void => {
    const row = deletingParseRow;
    setDeletingParseRow(null);
    if (!row || !row.cloud) return;
    const cloudId = row.cloud.id;
    void (async () => {
      const tw = window.electron?.tianwen;
      const audit = window.electron?.knowledgeAudit;
      try {
        const result = tw ? await tw.deleteKbDocument(cloudId) : undefined;
        if (result && !result.success) {
          console.warn(
            '[KnowledgeDocs] Tianwen delete reported a failure; resetting the binding anyway:',
            result.message,
          );
        }
      } catch (error) {
        console.warn('[KnowledgeDocs] Tianwen delete threw; resetting the binding anyway:', error);
      }
      try {
        const reset = audit?.resetCloudBinding({ tianwenDocumentId: cloudId });
        if (reset) await reset;
      } catch (error) {
        // 极端边角：云端已删但绑定没清掉 —— 记录会停在「已解析」指向已删云文档；
        // 恢复出口 =「移除」或文件内容变更后走 Stale 自愈，这里只留痕不弹错。
        console.error('[KnowledgeDocs] failed to reset the cloud binding after deleting the parse:', error);
      }
      void cloud.refreshCloud();
    })();
  };

  // ------------------------------------------------------------ right pane (standalone tab)

  const view = useMemo(() => {
    if (embedded) return null;
    if (searching) {
      const q = deferredQuery.trim();
      return {
        title: tf('localKbSearchTitle', { query: q }),
        hint: '',
        emptyText: tf('localKbSearchEmpty', { query: q }),
        docs: searchDocuments(model.documents, q),
        mode: LocalKbLocationMode.Full,
      };
    }
    const docs = getSelectionDocuments(model, resolvedSelection);
    const id = resolvedSelection.id ?? '';
    switch (resolvedSelection.kind) {
      case LocalKbNodeKind.Category:
        return {
          title: getCategoryLabel(id, model.categoryById.get(id)?.name ?? ''),
          hint: '',
          emptyText: t('localKbListEmpty'),
          docs,
          mode: LocalKbLocationMode.EventOnly,
        };
      case LocalKbNodeKind.Event:
        return {
          title: model.eventById.get(id)?.name ?? '',
          hint: '',
          emptyText: t('localKbListEmpty'),
          docs,
          mode: LocalKbLocationMode.None,
        };
      case LocalKbNodeKind.Pending:
        return {
          title: t('localKbNodePending'),
          hint: docs.length > 0 ? t('localKbPendingHint') : '',
          emptyText: t('localKbPendingEmpty'),
          docs,
          mode: LocalKbLocationMode.Full,
        };
      case LocalKbNodeKind.New:
        return {
          title: t('localKbNodeNew'),
          hint: '',
          emptyText: t('localKbListEmpty'),
          docs,
          mode: LocalKbLocationMode.Full,
        };
      default:
        return {
          title: t('localKbNodeAll'),
          hint: '',
          emptyText: t('localKbListEmpty'),
          docs,
          mode: LocalKbLocationMode.Full,
        };
    }
  }, [deferredQuery, embedded, model, resolvedSelection, searching]);

  const dateRangeText = useMemo(() => formatDateRange(getDateRange(view?.docs ?? [])), [view]);

  // ------------------------------------------------------------ merged list (embedded in 知识库)

  const match = useMemo(
    () => matchKnowledgeDocs(state.documents, cloud.cloudDocs, cloud.auditJobs),
    [cloud.auditJobs, cloud.cloudDocs, state.documents],
  );
  const allRows = useMemo(() => (embedded ? buildAllRows(model, match) : []), [embedded, match, model]);
  const filterCounts = useMemo(() => countDocFilters(allRows), [allRows]);
  const auditToHandle = useMemo(() => countAuditJobsToHandle(cloud.auditJobs), [cloud.auditJobs]);
  const activeAuditJobs = cloud.auditJobs.filter(isKnowledgeAuditInboxJob).length;
  const unsortedCount = model.counts.pending + model.counts.newDocs;

  const docView = useMemo(() => buildKnowledgeDocView({
    model,
    match,
    allRows,
    filter,
    selection: resolvedSelection,
    query: deferredQuery,
  }), [allRows, deferredQuery, filter, match, model, resolvedSelection]);
  const docViewKey = getKnowledgeDocViewKey(docView, deferredQuery);

  // Checked rows belong to what the list shows; a new view starts with none checked.
  useEffect(() => {
    setCheckedKeys(new Set());
  }, [docViewKey]);

  const checkedRows = useMemo(
    () => docView.rows.filter((row) => row.local !== null && checkedKeys.has(row.key)),
    [checkedKeys, docView.rows],
  );
  const parsableRows = useMemo(() => docView.rows.filter(canDeepProcess), [docView.rows]);
  const checkedParsable = useMemo(() => checkedRows.filter(canDeepProcess), [checkedRows]);

  const docSelection = useMemo<KnowledgeDocSelection>(() => ({
    checkedKeys,
    onToggle: (key) => setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    }),
    onToggleAll: (keys, checked) => setCheckedKeys((prev) => {
      const next = new Set(prev);
      for (const key of keys) {
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    }),
  }), [checkedKeys]);

  const filterNodes = useMemo<LocalKbTreeExtraNode[]>(() => [
    {
      key: getFilterNodeKey(KnowledgeDocFilter.All),
      label: t('localKbNodeAll'),
      count: filterCounts.all,
      icon: Squares2X2Icon,
    },
    {
      key: getFilterNodeKey(KnowledgeDocFilter.Parsed),
      label: t('knowledgeDocFilterParsed'),
      count: filterCounts.parsed,
      icon: CheckCircleIcon,
    },
    {
      key: getFilterNodeKey(KnowledgeDocFilter.Unparsed),
      label: t('knowledgeDocFilterUnparsed'),
      count: filterCounts.unparsed,
      icon: DocumentIcon,
    },
    {
      key: getFilterNodeKey(KnowledgeDocFilter.Conflicts),
      label: t('knowledgeDocFilterConflicts'),
      count: auditToHandle,
      title: t('knowledgeDocConflictsTip'),
      icon: ShieldExclamationIcon,
      attention: true,
    },
  ], [auditToHandle, filterCounts]);

  const docViewTitle = ((): string => {
    switch (docView.kind) {
      case KnowledgeDocViewKind.Search:
        return tf('localKbSearchTitle', { query: deferredQuery.trim() });
      case KnowledgeDocViewKind.Parsed:
        return t('knowledgeDocFilterParsed');
      case KnowledgeDocViewKind.Unparsed:
        return t('knowledgeDocFilterUnparsed');
      case KnowledgeDocViewKind.Conflicts:
        return t('knowledgeDocFilterConflicts');
      case KnowledgeDocViewKind.Category:
        return getCategoryLabel(docView.id ?? '', model.categoryById.get(docView.id ?? '')?.name ?? '');
      case KnowledgeDocViewKind.Event:
        return model.eventById.get(docView.id ?? '')?.name ?? '';
      case KnowledgeDocViewKind.Unsorted:
        return t('localKbNodePending');
      default:
        return t('localKbNodeAll');
    }
  })();

  const docViewEmptyText = ((): string => {
    switch (docView.kind) {
      case KnowledgeDocViewKind.Search:
        return tf('localKbSearchEmpty', { query: deferredQuery.trim() });
      case KnowledgeDocViewKind.Parsed:
        return t('knowledgeDocParsedEmpty');
      case KnowledgeDocViewKind.Unparsed:
        return t('knowledgeDocUnparsedEmpty');
      default:
        return t('localKbListEmpty');
    }
  })();

  const docViewHint = docView.kind === KnowledgeDocViewKind.Unsorted && model.counts.pending > 0
    ? t('localKbPendingHint')
    : '';

  const locationMode = embedded ? docView.locationMode : view?.mode ?? LocalKbLocationMode.Full;
  const getLocation = useCallback((doc: LocalKbDocument): string => {
    if (locationMode === LocalKbLocationMode.None) return '';
    const location = getDocLocation(model, doc);
    switch (location.kind) {
      case LocalKbLocationKind.Placed:
        return locationMode === LocalKbLocationMode.EventOnly
          ? location.eventName
          : `${getCategoryLabel(location.categoryId ?? '', location.categoryName)} › ${location.eventName}`;
      case LocalKbLocationKind.Pending:
        return t('localKbNodePending');
      case LocalKbLocationKind.New:
        // In the 知识库 tab not-yet-placed documents sit in 「待整理」 too.
        return embedded ? t('localKbNodePending') : organized ? t('localKbNodeNew') : '';
      default:
        return t('localKbLocationNone');
    }
  }, [embedded, locationMode, model, organized]);

  const revealLabel = getRevealLabel();

  if (!api) return null;

  const movingDocs = (movingIds ?? [])
    .map((id) => model.docById.get(id))
    .filter((doc): doc is LocalKbDocument => doc !== undefined);
  // 单篇走文件名确认弹窗，多篇走数量确认弹窗（见下方 removingIds 的两个弹窗）。
  const removingDoc = removingIds?.length === 1 ? model.docById.get(removingIds[0]) : undefined;
  const hasDocs = model.counts.documents > 0 || (embedded && cloud.cloudDocs.length > 0);
  const inUnparsed = docView.kind === KnowledgeDocViewKind.Unparsed;

  const headerActions = (
    <>
      {checkedRows.length > 0 && (
        <>
          <span className={HINT_TEXT}>{tf('knowledgeDocSelectedCount', { count: checkedRows.length })}</span>
          <button
            type="button"
            onClick={() => setMovingIds(checkedRows.map((row) => row.local!.id))}
            disabled={busy}
            className={BUTTON}
          >
            {t('localKbMoveTo')}
          </button>
          <button
            type="button"
            onClick={() => setRemovingIds(checkedRows.map((row) => row.local!.id))}
            disabled={busy}
            className={BUTTON}
          >
            {t('localKbRemoveMany')}
          </button>
          <button type="button" onClick={() => setCheckedKeys(new Set())} className={BUTTON}>
            {t('knowledgeDocClearSelection')}
          </button>
        </>
      )}
      {(inUnparsed || checkedParsable.length > 0) && (
        <button
          type="button"
          onClick={() => {
            if (checkedRows.length > 0) submitParse(checkedParsable.map((row) => row.local!));
            else setConfirmParseIds(parsableRows.map((row) => row.local!.id));
          }}
          disabled={submitting || (checkedRows.length > 0 ? checkedParsable.length === 0 : parsableRows.length === 0)}
          title={t('knowledgeDocDeepProcessTip')}
          className={PRIMARY_BUTTON}
        >
          {checkedRows.length > 0
            ? tf('knowledgeDocParseSelected', { count: checkedParsable.length })
            : t('knowledgeDocParseAll')}
        </button>
      )}
    </>
  );

  const confirmParseDocs = (confirmParseIds ?? [])
    .map((id) => model.docById.get(id))
    .filter((doc): doc is LocalKbDocument => doc !== undefined);

  return (
    <div className={embedded
      ? 'flex h-full min-h-0 w-full flex-col pt-3'
      : 'mx-auto flex h-full min-h-0 w-full max-w-[1280px] flex-col px-4 pt-4 sm:px-6'}
    >
      <LocalKbToolbar
        busy={busy}
        modelReady={modelReady}
        documentCount={model.counts.documents}
        onAdd={handleAdd}
        onOrganize={startOrganize}
        onRebuild={organized ? () => setConfirmRebuild(true) : undefined}
      />

      <LocalKbOrganizeReview state={state} busy={busy} onUndo={undoOrganize} />

      {confirmRebuild && (
        <LibraryShareConfirmDialog
          title={t('localKbRebuild')}
          message={t('localKbRebuildConfirm')}
          confirmLabel={t('localKbRebuild')}
          destructive
          onCancel={() => setConfirmRebuild(false)}
          onConfirm={startRebuild}
        />
      )}

      {(!modelReady || showJobCard || notice || (embedded && cloud.cloudError)) && (
        <div className="mt-3 flex shrink-0 flex-col gap-2">
          {!modelReady && <div role="status" className={BANNER_WARNING}>{t('localKbModelMissing')}</div>}
          {embedded && cloud.cloudError && (
            <div role="status" className={BANNER_WARNING}>
              <span className="min-w-0 flex-1">{cloud.cloudError}</span>
              <button type="button" onClick={() => void cloud.refreshCloud()} className="shrink-0 font-medium hover:underline">
                {t('retry')}
              </button>
            </div>
          )}
          {showJobCard && job && (
            <LocalKbJobCard
              job={job}
              cancelling={cancelling}
              onCancel={handleCancelJob}
              onRetry={retryJob}
              onDismiss={dismissJob}
            />
          )}
          {notice && <LocalKbNotice tone={notice.tone} text={notice.text} onClose={() => setNotice(null)} />}
        </div>
      )}

      {!loaded || (embedded && !cloud.cloudLoaded && !hasDocs) ? (
        <div className="mt-4 space-y-2" aria-hidden="true">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="h-11 rounded-lg bg-surface-raised/40 motion-safe:animate-pulse" />
          ))}
        </div>
      ) : !hasDocs && !(embedded && activeAuditJobs > 0) ? (
        <div className="mt-6 rounded-2xl border border-dashed border-border px-6 py-16 text-center">
          <BookOpenIcon className="mx-auto h-10 w-10 text-muted" aria-hidden="true" />
          <h2 className={`${MANAGEMENT_TITLE_TEXT} mt-3 font-semibold text-foreground`}>{t('localKbEmptyTitle')}</h2>
          <p className={`mx-auto mt-1 max-w-md leading-5 ${HINT_TEXT}`}>{t('localKbEmpty')}</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button type="button" onClick={handleAdd} className={PRIMARY_BUTTON}>
              <PlusIcon className="h-4 w-4" aria-hidden="true" />
              {t('localKbAddFiles')}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex min-h-0 flex-1 gap-4">
          <aside className="flex w-[272px] shrink-0 flex-col border-r border-border pr-3 lg:w-[300px]">
            <div className="relative shrink-0 pb-2">
              <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-[18px] h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && query) {
                    event.preventDefault();
                    setQuery('');
                  }
                }}
                placeholder={t('localKbSearchPlaceholder')}
                aria-label={t('localKbSearchPlaceholder')}
                className="h-9 w-full rounded-xl border border-border bg-surface pl-9 pr-8 text-xs text-foreground outline-none placeholder:text-muted focus:ring-2 focus:ring-primary/30 [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label={t('localKbClearSearch')}
                  title={t('localKbClearSearch')}
                  className="absolute right-1.5 top-[18px] inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted hover:bg-surface-raised hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                >
                  <XMarkIcon className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
            <LocalKbTree
              tree={model.tree}
              totalCount={model.counts.documents}
              pendingCount={model.counts.pending}
              newCount={model.counts.newDocs}
              organized={organized}
              selectionKey={embedded ? getViewSelectionKey(docView) : selectionKey}
              collapsed={collapsed}
              editingKey={editingKey}
              busy={busy}
              onSelect={handleSelect}
              onToggle={handleToggle}
              onStartRename={handleStartRename}
              onCommitRename={handleCommitRename}
              onCancelRename={handleCancelRename}
              filterNodes={embedded ? filterNodes : undefined}
              onSelectFilter={embedded ? handleSelectFilter : undefined}
              unsortedCount={embedded ? unsortedCount : undefined}
              onCollapseAll={embedded ? handleCollapseAll : undefined}
            />
          </aside>
          {embedded && docView.kind === KnowledgeDocViewKind.Conflicts ? (
            <section aria-label={docViewTitle} className="flex min-h-0 min-w-0 flex-1 flex-col">
              <header className="shrink-0 border-b border-border px-2 pb-3">
                <h2 className={`${MANAGEMENT_TITLE_TEXT} h-8 truncate font-semibold leading-8 text-foreground`}>{docViewTitle}</h2>
                <p className={`mt-1 leading-5 ${HINT_TEXT}`}>{t('knowledgeDocConflictsHint')}</p>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto pb-6 pt-3">
                <KnowledgeAuditPanel currentBatchId={auditBatchId} onUploaded={() => void refreshState()} showTitle={false} />
                {activeAuditJobs === 0 && (
                  <p className={`py-12 text-center ${HINT_TEXT}`}>{t('knowledgeDocConflictsEmpty')}</p>
                )}
              </div>
            </section>
          ) : embedded ? (
            <KnowledgeDocTable
              title={docViewTitle}
              hint={docViewHint}
              emptyText={docViewEmptyText}
              rows={docView.rows}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              refreshing={cloud.cloudLoading}
              onRefresh={() => void cloud.refreshCloud()}
              getLocation={getLocation}
              busy={busy}
              revealLabel={revealLabel}
              actions={docActions}
              selection={docSelection}
              headerActions={headerActions}
            />
          ) : view && (
            <LocalKbDocList
              title={view.title}
              description=""
              countText={tf('localKbDocCountShort', { count: view.docs.length })}
              dateRangeText={dateRangeText}
              hint={view.hint}
              emptyText={view.emptyText}
              docs={view.docs}
              getLocation={getLocation}
              busy={busy}
              revealLabel={revealLabel}
              actions={rowActions}
            />
          )}
        </div>
      )}

      {movingDocs.length > 0 && (
        <LocalKbMoveDialog
          docs={movingDocs}
          model={model}
          onClose={() => setMovingIds(null)}
          onMove={(request) => {
            const ids = movingDocs.map((doc) => doc.id);
            setMovingIds(null);
            setCheckedKeys(new Set());
            if (ids.length === 1) moveDocument(ids[0], request);
            else void moveDocuments(ids, request);
          }}
        />
      )}

      {removingDoc && (
        <LibraryShareConfirmDialog
          title={t('localKbRemoveTitle')}
          message={tf('localKbRemoveConfirm', { name: removingDoc.name })}
          confirmLabel={t('localKbRemove')}
          destructive
          onCancel={() => setRemovingIds(null)}
          onConfirm={confirmRemove}
        />
      )}

      {removingIds && removingIds.length > 1 && (
        <LibraryShareConfirmDialog
          title={t('localKbRemoveTitle')}
          message={tf('localKbRemoveManyConfirm', { count: removingIds.length })}
          confirmLabel={t('localKbRemove')}
          destructive
          onCancel={() => setRemovingIds(null)}
          onConfirm={confirmRemove}
        />
      )}

      {deletingParseRow && (
        <LibraryShareConfirmDialog
          title={t('knowledgeDocDeleteParseTitle')}
          message={tf('knowledgeDocDeleteParseConfirm', { name: getRowName(deletingParseRow) })}
          confirmLabel={t('knowledgeDocDeleteParse')}
          destructive
          onCancel={() => setDeletingParseRow(null)}
          onConfirm={confirmDeleteParse}
        />
      )}

      {confirmParseDocs.length > 0 && (
        <LibraryShareConfirmDialog
          title={t('knowledgeDocParseAllTitle')}
          message={tf('knowledgeDocParseAllConfirm', { count: confirmParseDocs.length })}
          confirmLabel={t('knowledgeDocParseAll')}
          onCancel={() => setConfirmParseIds(null)}
          onConfirm={() => {
            setConfirmParseIds(null);
            submitParse(confirmParseDocs);
          }}
        />
      )}
    </div>
  );
};

export default LibraryLocalKnowledgeView;
