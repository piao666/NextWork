/**
 * 资料库「知识库」tab — 天问知识库浏览（能力四）。
 *
 * 复刻天问 Web 端知识库详情页的四个视图：
 * - 文档：卡片网格 + 筛选（关键词/文件类型/解析状态）+ 分页加载
 * - 文档详情抽屉：文件名称 + 摘要 + 切片（分段）列表
 * - Wiki：结构化索引目录 + 页面 Markdown 渲染 + 搜索
 * - 知识图谱：SVG 力导向图（overview / ego 两种模式）
 *
 * 数据全部通过 window.electron.tianwen.* IPC 走主进程 HTTP（X-API-Key），
 * 不触碰 OpenClaw 网关。
 */

import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowUturnLeftIcon,
  Bars3Icon,
  BookOpenIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  DocumentTextIcon,
  FolderIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  ShareIcon,
  Squares2X2Icon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { KnowledgeAuditSourceType } from '../../../../shared/knowledgeAudit/constants';
import {
  getProductKnowledgeBaseDisplayName,
  type TianwenKbChunk,
  type TianwenKbDetail,
  type TianwenKbDocument,
  type TianwenWikiGraphData,
  type TianwenWikiLogEntry,
  type TianwenWikiPage,
} from '../../../../shared/tianwen/constants';
import { i18nService } from '../../../services/i18n';
import MarkdownContent from '../../MarkdownContent';
import LibraryLocalKnowledgeView from '../localKnowledge/LibraryLocalKnowledgeView';
import { KnowledgeAuditPanel } from './KnowledgeAuditPanel';
import { knowledgeAuditSubmitMessage } from './knowledgeAuditSubmitMessage';
import { useTianwenAutoConflictCheck } from './useTianwenAutoConflictCheck';

// ---------------------------------------------------------------------------
// 常量与小工具
// ---------------------------------------------------------------------------

const PAGE_SIZE = 35;
const CHUNK_PAGE_SIZE = 25;

const MANAGE_TITLE_TEXT = 'text-sm font-semibold';
const MANAGE_HINT_TEXT = 'text-xs text-secondary';

const FILE_TYPE_OPTIONS = [
  '', 'md', 'pdf', 'docx', 'doc', 'pptx', 'ppt', 'txt', 'xlsx', 'csv', 'html', 'url',
] as const;

const GRAPH_NODE_COLORS: Record<string, string> = {
  summary: '#0052d9',
  entity: '#2ba471',
  concept: '#e37318',
  synthesis: '#0594fa',
  comparison: '#d54941',
};

const t = (key: string): string => i18nService.t(key);

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatDate(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/**
 * 解码天问切片内容中的 HTML 实体（&gt; &lt; &amp; &quot; &#39; &#34; &nbsp; 及任意数字实体）。
 * 天问解析管道在部分文件类型上会做 HTML 转义，前端展示前需要还原。
 */
function decodeHtmlEntities(input?: string): string {
  if (!input || !input.includes('&')) return input || '';
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    // 十六进制（&#x22;）与十进制（&#34;）数字实体通用解码
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCharCode(Number(dec)))
    .replace(/&amp;/g, '&');
}

/** 文档卡片上的类型徽标文案（md → MD，url → URL，manual → 手动）。 */
function docTypeBadge(doc: TianwenKbDocument): string {
  if (doc.type === 'url') return 'URL';
  if (doc.type === 'manual') return t('tianwenKbTypeManual');
  const ft = (doc.file_type || '').toUpperCase();
  return ft || 'FILE';
}

/** 详情抽屉标题：file 类型去扩展名（对齐天问 getDisplayTitle）。 */
function drawerTitle(doc: TianwenKbDocument): string {
  const title = doc.title || doc.file_name || doc.id;
  if ((doc.type || 'file') === 'file') {
    const dot = title.lastIndexOf('.');
    return dot > 0 ? title.slice(0, dot) : title;
  }
  return title;
}

/** 详情抽屉类型徽标（对齐天问 getTypeLabel）：file → 大写扩展名，url → URL，manual → 手动。 */
function drawerTypeBadge(doc: TianwenKbDocument): string {
  return docTypeBadge(doc);
}

/** 详情抽屉类型徽标配色（对齐天问 getTypeTheme：url=primary / manual=success / file=灰）。 */
function drawerTypeBadgeClass(doc: TianwenKbDocument): string {
  if (doc.type === 'url') return 'border-primary/40 bg-primary/5 text-primary';
  if (doc.type === 'manual') return 'border-emerald-500/40 bg-emerald-500/5 text-emerald-600 dark:text-emerald-400';
  return 'border-border bg-surface text-secondary';
}

/** 内容区 label（对齐天问 getContentLabel）：url=网页内容 / manual=文档内容 / file=文件内容。 */
function contentLabel(doc: TianwenKbDocument): string {
  if (doc.type === 'url') return t('tianwenKbContentWeb');
  if (doc.type === 'manual') return t('tianwenKbContentDoc');
  return t('tianwenKbContent');
}

/** 时间行 label（对齐天问 getTimeLabel）：url=导入时间 / manual=创建时间 / file=上传时间。 */
function timeLabel(doc: TianwenKbDocument): string {
  if (doc.type === 'url') return t('tianwenKbTimeImport');
  if (doc.type === 'manual') return t('tianwenKbTimeCreate');
  return t('tianwenKbTimeUpload');
}

/**
 * 「全文」视图内容：切片按原文位置排序后以空行拼接（对齐天问 mergeChunks 的
 * 展示效果；切片间无 overlap 场景下与天问逐段双换行拼接一致）。
 */
function mergeChunksForDisplay(chunks: TianwenKbChunk[]): string {
  const sorted = [...chunks].sort((a, b) => {
    const sa = a.start_at ?? a.chunk_index ?? 0;
    const sb = b.start_at ?? b.chunk_index ?? 0;
    return sa - sb;
  });
  return sorted.map(chunk => chunk.content || '').filter(Boolean).join('\n\n');
}

/** 文件大小可读格式（5.8 KB / 1.2 MB）。 */
function formatFileSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** 来源渠道 → 天问列表「来源」列文案（web=上传 / url=网页 / api / manual）。 */
function channelLabel(doc: TianwenKbDocument): string {
  switch ((doc.channel || doc.type || '').toLowerCase()) {
    case 'web': return t('tianwenKbSourceUpload');
    case 'url': return t('tianwenKbSourceWeb');
    case 'api': return t('tianwenKbSourceApi');
    case 'manual': return t('tianwenKbSourceManual');
    default: return doc.channel || '—';
  }
}

/** 解析状态徽标配色。 */
function parseStatusClass(status?: string): string {  switch (status) {
    case 'completed':
      return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400';
    case 'processing':
    case 'pending':
      return 'bg-amber-500/10 text-amber-600 dark:text-amber-400';
    case 'failed':
      return 'bg-red-500/10 text-red-600 dark:text-red-400';
    default:
      return 'bg-surface-raised text-secondary';
  }
}

function parseStatusLabel(status?: string): string {
  switch (status) {
    case 'completed':
      return t('tianwenKbStatusCompleted');
    case 'processing':
      return t('tianwenKbStatusProcessing');
    case 'pending':
      return t('tianwenKbStatusPending');
    case 'failed':
      return t('tianwenKbStatusFailed');
    default:
      return status || '';
  }
}

// ---------------------------------------------------------------------------
// 主组件
// ---------------------------------------------------------------------------

type KnowledgeSubTab = 'documents' | 'wiki' | 'graph';

const LibraryKnowledgeView: React.FC = () => {
  const [bindReady, setBindReady] = useState<boolean | null>(null);
  const [kbId, setKbId] = useState('');
  const [kbName, setKbName] = useState('');
  const [kbDetail, setKbDetail] = useState<TianwenKbDetail | null>(null);
  const [subTab, setSubTab] = useState<KnowledgeSubTab>('documents');
  // 打开中的文档详情抽屉（提升到顶层：Wiki「来源文档」可跨 tab 打开文档）
  const [activeDoc, setActiveDoc] = useState<TianwenKbDocument | null>(null);

  const tw = window.electron?.tianwen;
  // 本地知识库可用时，「文档」里本地文档和天问文档合成一份列表（LibraryLocalKnowledgeView 嵌入模式）
  const localKbAvailable = !!window.electron?.docClassify;

  // 初始化：读绑定状态 + 配置 + KB 列表
  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const loadKnowledgeBase = async () => {
      try {
        const [status, config] = await Promise.all([
          tw?.getBindStatus?.(),
          tw?.getConfig?.(),
        ]);
        if (cancelled) return;
        const ready = !!status?.configured;
        setBindReady(ready);
        if (!ready) {
          retryTimer = setTimeout(loadKnowledgeBase, 2000);
          return;
        }
        const preferredKbId: string = config?.kbId || '';
        let nextKbId = preferredKbId;
        let nextKbName = '';
        try {
          const kbs = await tw?.listKnowledgeBases?.();
          if (!cancelled && Array.isArray(kbs) && kbs.length > 0) {
            const matched = kbs.find(kb => kb.id === preferredKbId);
            nextKbId = matched?.id || kbs[0].id;
            nextKbName = getProductKnowledgeBaseDisplayName(matched?.name || kbs[0].name || '');
          }
        } catch {
          // KB 列表拉取失败时仍可用 config.kbId
        }
        if (cancelled) return;
        setKbId(nextKbId);
        setKbName(nextKbName);
      } catch {
        if (!cancelled) {
          setBindReady(false);
          retryTimer = setTimeout(loadKnowledgeBase, 2000);
        }
      }
    };
    void loadKnowledgeBase();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [tw]);

  // KB 详情（判断 wiki_enabled）
  useEffect(() => {
    if (!bindReady || !kbId) return;
    let cancelled = false;
    (async () => {
      try {
        const detail = await tw?.getKbDetail?.(kbId);
        if (!cancelled) {
          setKbDetail(detail ?? null);
          if (detail?.name) setKbName(getProductKnowledgeBaseDisplayName(detail.name));
        }
      } catch {
        if (!cancelled) setKbDetail(null);
      }
    })();
    return () => { cancelled = true; };
  }, [bindReady, kbId, tw]);

  const wikiEnabled = kbDetail?.indexing_strategy?.wiki_enabled === true;

  // —— 未绑定 / 未就绪空态 ——
  if (bindReady === null) {
    return (
      <div className="mx-auto w-full max-w-[1120px] px-4 py-16 text-center sm:px-8">
        <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
        <p className={`mt-4 ${MANAGE_HINT_TEXT}`}>{t('tianwenKbLoading')}</p>
      </div>
    );
  }

  if (!bindReady) {
    return (
      <div className="mx-auto w-full max-w-[1120px] px-4 py-6 sm:px-8">
        <div className="mt-12 rounded-2xl border border-dashed border-border py-16 text-center">
          <BookOpenIcon className="mx-auto h-10 w-10 text-secondary/50" aria-hidden="true" />
          <h2 className={`mt-4 ${MANAGE_TITLE_TEXT} text-foreground`}>{t('tianwenKbNotBoundTitle')}</h2>
          <p className={`mt-1 ${MANAGE_HINT_TEXT}`}>{t('tianwenKbNotBoundDescription')}</p>
        </div>
      </div>
    );
  }

  if (!kbId) {
    return (
      <div className="mx-auto w-full max-w-[1120px] px-4 py-6 sm:px-8">
        <div className="mt-12 rounded-2xl border border-dashed border-border py-16 text-center">
          <h2 className={`mt-4 ${MANAGE_TITLE_TEXT} text-foreground`}>{t('tianwenKbEmptyTitle')}</h2>
          <p className={`mt-1 ${MANAGE_HINT_TEXT}`}>{t('tianwenKbEmptyDescription')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-[1280px] flex-col px-4 py-3 sm:px-6">
      {/* 子 header：KB 名称 + 子 tab */}
      <div className="flex shrink-0 items-center gap-3 border-b border-border pb-2">
        <h2 className={`${MANAGE_TITLE_TEXT} shrink-0 text-foreground`}>
          {kbName || t('tianwenKbDefaultName')}
        </h2>
        <div role="tablist" aria-label={t('tianwenKbTitle')} className="flex items-center gap-1">
          <KnowledgeSubTabButton
            active={subTab === 'documents'}
            onClick={() => setSubTab('documents')}
            icon={<DocumentTextIcon className="h-4 w-4" aria-hidden="true" />}
            label={t('tianwenKbTabDocuments')}
          />
          {wikiEnabled && (
            <KnowledgeSubTabButton
              active={subTab === 'wiki'}
              onClick={() => setSubTab('wiki')}
              icon={<BookOpenIcon className="h-4 w-4" aria-hidden="true" />}
              label="Wiki"
            />
          )}
          {wikiEnabled && (
            <KnowledgeSubTabButton
              active={subTab === 'graph'}
              onClick={() => setSubTab('graph')}
              icon={<ShareIcon className="h-4 w-4" aria-hidden="true" />}
              label={t('tianwenKbTabGraph')}
            />
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {subTab === 'documents' && localKbAvailable && (
          <>
            <LibraryLocalKnowledgeView knowledgeBaseId={kbId} onOpenCloudDoc={setActiveDoc} />
            {activeDoc && <DocDetailDrawer doc={activeDoc} onClose={() => setActiveDoc(null)} />}
          </>
        )}
        {subTab === 'documents' && !localKbAvailable && (
          <DocumentsPanel
            kbId={kbId}
            activeDoc={activeDoc}
            onOpenDoc={setActiveDoc}
            onCloseDoc={() => setActiveDoc(null)}
          />
        )}
        {subTab === 'wiki' && wikiEnabled && (
          <WikiPanel
            kbId={kbId}
            onOpenSourceDoc={(docId, title) => {
              setSubTab('documents');
              setActiveDoc({ id: docId, title } as TianwenKbDocument);
            }}
          />
        )}
        {subTab === 'graph' && wikiEnabled && (
          <GraphPanel kbId={kbId} />
        )}
      </div>
    </div>
  );
};

const KnowledgeSubTabButton: React.FC<{
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}> = ({ active, onClick, icon, label }) => (
  <button
    type="button"
    role="tab"
    aria-selected={active}
    onClick={onClick}
    className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
      active ? 'bg-surface-raised text-foreground' : 'text-secondary hover:text-foreground'
    }`}
  >
    {icon}
    {label}
  </button>
);

// ---------------------------------------------------------------------------
// 文档列表面板
// ---------------------------------------------------------------------------

const DocumentsPanel: React.FC<{
  kbId: string;
  activeDoc: TianwenKbDocument | null;
  onOpenDoc: (doc: TianwenKbDocument) => void;
  onCloseDoc: () => void;
}> = ({ kbId, activeDoc, onOpenDoc, onCloseDoc }) => {
  const [docs, setDocs] = useState<TianwenKbDocument[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [fileType, setFileType] = useState('');
  const [viewMode, setViewMode] = useState<'card' | 'list'>('card');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  // 新增文档（上传文件/文件夹，对齐天问 upload 菜单）
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  // 入云前本地审计：当前批次（开发方案 §16.3）
  const [auditBatchId, setAuditBatchId] = useState<string | undefined>(undefined);
  // 「自动冲突检查」关闭时文档直接入库：提交提示不再描述检测流程。
  const autoConflictCheck = useTianwenAutoConflictCheck();

  const tw = window.electron?.tianwen;
  const ka = window.electron?.knowledgeAudit;
  const hasMore = docs.length < total;

  // 关键词 debounce
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(keywordInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [keywordInput]);

  const fetchPage = useCallback(async (targetPage: number, append: boolean) => {
    if (!kbId) return;
    if (append) setLoadingMore(true); else setLoading(true);
    setError('');
    try {
      const resp = await tw?.listKbDocuments?.({
        knowledgeBaseId: kbId,
        page: targetPage,
        pageSize: PAGE_SIZE,
        keyword: keyword || undefined,
        fileType: fileType || undefined,
      });
      if (!resp?.success) {
        setError(resp?.message || t('tianwenKbLoadFailed'));
        return;
      }
      const list = resp.data ?? [];
      setTotal(resp.total ?? 0);
      setPage(targetPage);
      setDocs(prev => (append ? [...prev, ...list] : list));
    } catch (e: any) {
      setError(e?.message || t('tianwenKbLoadFailed'));
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [kbId, keyword, fileType, tw]);

  // 筛选变化 → 重置到第一页
  useEffect(() => {
    void fetchPage(1, false);
  }, [fetchPage]);

  const showUploadToast = (message: string) => {
    window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
  };

  // 入云前本地审计：提交批次后展示检测进度/冲突组，用户选择后才上传（开发方案 §16.3）
  const handleUpload = useCallback(async (filePaths: string[]) => {
    setUploadMenuOpen(false);
    if (!filePaths.length) {
      showUploadToast(t('tianwenKbUploadNone'));
      return;
    }
    setUploading(true);
    try {
      const result = await ka?.submitBatch?.({ filePaths, sourceType: KnowledgeAuditSourceType.Manual });
      if (result?.batchId) setAuditBatchId(result.batchId);
      const message = knowledgeAuditSubmitMessage(result, t, 'knowledgeAuditSubmitted', autoConflictCheck) ?? t('knowledgeAuditSubmitFailed');
      if (message) showUploadToast(message);
    } catch {
      showUploadToast(t('knowledgeAuditSubmitFailed'));
    } finally {
      setUploading(false);
    }
  }, [autoConflictCheck, ka]);

  const handlePickFiles = async () => {
    const files = await tw?.selectKbUploadFiles?.();
    void handleUpload(Array.isArray(files) ? files : []);
  };

  const handlePickFolder = async () => {
    const files = await tw?.selectKbUploadFolder?.();
    void handleUpload(Array.isArray(files) ? files : []);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 工具栏（对齐天问：搜索 + 类型 + 视图切换） */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 py-2">
        <div className="relative min-w-[180px] max-w-64 flex-1">
          <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-secondary" aria-hidden="true" />
          <input
            type="text"
            value={keywordInput}
            onChange={e => setKeywordInput(e.target.value)}
            placeholder={t('tianwenKbSearchPlaceholder')}
            className="h-8 w-full rounded-lg border border-border bg-surface pl-8 pr-3 text-xs text-foreground placeholder:text-secondary focus:border-primary focus:outline-none"
          />
        </div>
        <select
          value={fileType}
          onChange={e => setFileType(e.target.value)}
          className="h-8 rounded-lg border border-border bg-surface px-2 text-xs text-foreground focus:outline-none"
          aria-label={t('tianwenKbFileTypeFilter')}
        >
          <option value="">{t('tianwenKbFileTypeAll')}</option>
          {FILE_TYPE_OPTIONS.filter(option => option !== '').map(option => (
            <option key={option} value={option}>{option.toUpperCase()}</option>
          ))}
        </select>
        {/* 视图切换：卡片 / 列表 */}
        <span className="inline-flex h-8 items-center rounded-lg border border-border bg-surface p-0.5">
          <button
            type="button"
            onClick={() => setViewMode('card')}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
              viewMode === 'card' ? 'bg-surface-raised text-foreground' : 'text-secondary hover:text-foreground'
            }`}
            aria-label={t('tianwenKbViewCard')}
            title={t('tianwenKbViewCard')}
          >
            <Squares2X2Icon className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
              viewMode === 'list' ? 'bg-surface-raised text-foreground' : 'text-secondary hover:text-foreground'
            }`}
            aria-label={t('tianwenKbViewList')}
            title={t('tianwenKbViewList')}
          >
            <Bars3Icon className="h-4 w-4" aria-hidden="true" />
          </button>
        </span>
        <span className={`shrink-0 ${MANAGE_HINT_TEXT}`}>
          {t('tianwenKbDocCount').replace('{count}', String(total))}
        </span>
        {/* 新增文档：上传文件 / 文件夹（对齐天问 upload 菜单） */}
        <div className="relative ml-auto">
          <button
            type="button"
            onClick={() => setUploadMenuOpen(v => !v)}
            disabled={uploading}
            className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs text-white transition-colors hover:bg-primary-hover disabled:opacity-60"
          >
            <PlusIcon className="h-4 w-4" aria-hidden="true" />
            {uploading
              ? t('knowledgeAuditSubmitting')
              : t('tianwenKbAddDocument')}
          </button>
          {uploadMenuOpen && (
            <>
              <button
                type="button"
                aria-label={t('close')}
                className="fixed inset-0 z-40 cursor-default"
                onClick={() => setUploadMenuOpen(false)}
              />
              <div className="absolute right-0 top-9 z-50 w-36 overflow-hidden rounded-lg border border-border bg-surface py-1 shadow-lg">
                <button
                  type="button"
                  onClick={() => void handlePickFiles()}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-foreground hover:bg-surface-raised"
                >
                  <DocumentTextIcon className="h-4 w-4 text-secondary" aria-hidden="true" />
                  {t('tianwenKbUploadFiles')}
                </button>
                <button
                  type="button"
                  onClick={() => void handlePickFolder()}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-foreground hover:bg-surface-raised"
                >
                  <FolderIcon className="h-4 w-4 text-secondary" aria-hidden="true" />
                  {t('tianwenKbUploadFolder')}
                </button>
              </div>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={() => void fetchPage(1, false)}
          className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-secondary hover:bg-surface-raised hover:text-foreground"
          aria-label={t('refresh')}
        >
          <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>

      {error && (
        <div className="mb-2 flex items-center justify-between rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          <span>{error}</span>
          <button type="button" onClick={() => void fetchPage(1, false)} className="font-medium hover:underline">
            {t('retry')}
          </button>
        </div>
      )}

      {/* 入云前本地审计区：全批次展示 + 冲突确认 + 待上传（开发方案 §17.1） */}
      <KnowledgeAuditPanel
        currentBatchId={auditBatchId}
        onUploaded={() => void fetchPage(1, false)}
      />

      {/* 文档内容区：卡片网格 / 列表表格 */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {loading ? (
          viewMode === 'card' ? (
            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 8 }, (_, index) => (
                <div key={index} className="h-32 animate-pulse rounded-xl border border-border bg-surface" />
              ))}
            </div>
          ) : (
            <div className="mt-6 space-y-2">
              {Array.from({ length: 6 }, (_, index) => (
                <div key={index} className="h-12 animate-pulse rounded-xl border border-border bg-surface" />
              ))}
            </div>
          )
        ) : docs.length === 0 ? (
          <div className="mt-12 rounded-2xl border border-dashed border-border py-16 text-center">
            <DocumentTextIcon className="mx-auto h-10 w-10 text-secondary/50" aria-hidden="true" />
            <h2 className={`mt-4 ${MANAGE_TITLE_TEXT} text-foreground`}>{t('tianwenKbDocsEmptyTitle')}</h2>
            <p className={`mt-1 ${MANAGE_HINT_TEXT}`}>{t('tianwenKbDocsEmptyDescription')}</p>
          </div>
        ) : viewMode === 'card' ? (
          <>
            <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {docs.map(doc => (
                <DocCard key={doc.id} doc={doc} onClick={() => onOpenDoc(doc)} />
              ))}
            </div>
            {hasMore && (
              <div className="mt-4 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void fetchPage(page + 1, true)}
                  className="rounded-lg border border-border px-4 py-1.5 text-xs text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-50"
                >
                  {loadingMore ? t('tianwenKbLoadingMore') : t('tianwenKbLoadMore')}
                </button>
              </div>
            )}
          </>
        ) : (
          /* 列表视图（天问表格列：文件名 / 标签 / 来源 / 大小 / 状态 / 更新时间） */
          <div className="overflow-x-auto pt-1">
            <table className="w-full min-w-[720px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wide text-secondary/80">
                  <th className="px-3 py-2 font-semibold">{t('tianwenKbColName')}</th>
                  <th className="px-3 py-2 font-semibold">{t('tianwenKbColSource')}</th>
                  <th className="px-3 py-2 font-semibold">{t('tianwenKbColSize')}</th>
                  <th className="px-3 py-2 font-semibold">{t('tianwenKbColStatus')}</th>
                  <th className="px-3 py-2 font-semibold">{t('tianwenKbColUpdated')}</th>
                </tr>
              </thead>
              <tbody>
                {docs.map(doc => (
                  <tr
                    key={doc.id}
                    onClick={() => onOpenDoc(doc)}
                    className="cursor-pointer border-b border-border/60 transition-colors last:border-0 hover:bg-surface-raised"
                  >
                    <td className="max-w-[320px] px-3 py-2.5">
                      <div className="flex items-start gap-2">
                        <DocumentTextIcon className="mt-0.5 h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-foreground">{doc.title || doc.file_name}</p>
                          {doc.description && (
                            <p className="mt-0.5 line-clamp-1 text-[11px] text-secondary">{doc.description}</p>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-secondary">{channelLabel(doc)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-secondary">
                      {typeof doc.file_size === 'number' ? formatFileSize(doc.file_size) : '—'}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`rounded px-1.5 py-0.5 text-[10px] ${parseStatusClass(doc.parse_status)}`}>
                        {parseStatusLabel(doc.parse_status)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-secondary">
                      {formatDateTimeFull(doc.updated_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {hasMore && (
              <div className="mt-4 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void fetchPage(page + 1, true)}
                  className="rounded-lg border border-border px-4 py-1.5 text-xs text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-50"
                >
                  {loadingMore ? t('tianwenKbLoadingMore') : t('tianwenKbLoadMore')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 文档详情抽屉 */}
      {activeDoc && (
        <DocDetailDrawer doc={activeDoc} onClose={onCloseDoc} />
      )}
    </div>
  );
};

const DocCard: React.FC<{ doc: TianwenKbDocument; onClick: () => void }> = ({ doc, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex h-32 flex-col rounded-xl border border-border bg-surface p-3 text-left transition-colors hover:border-primary/40 hover:bg-surface-raised"
  >
    <div className="flex items-start justify-between gap-2">
      <span className="rounded bg-surface-raised px-1.5 py-0.5 text-[10px] font-semibold text-secondary">
        {docTypeBadge(doc)}
      </span>
      <span className={`rounded px-1.5 py-0.5 text-[10px] ${parseStatusClass(doc.parse_status)}`}>
        {parseStatusLabel(doc.parse_status)}
      </span>
    </div>
    <h3 className="mt-1.5 line-clamp-2 text-xs font-semibold leading-5 text-foreground">
      {doc.title || doc.file_name || doc.id}
    </h3>
    <p className="mt-1 line-clamp-2 flex-1 text-[11px] leading-4 text-secondary">
      {doc.description || ''}
    </p>
    <div className="mt-1 flex items-center justify-between text-[10px] text-secondary/70">
      <span>{formatDate(doc.updated_at || doc.created_at)}</span>
      <span>{formatBytes(doc.file_size)}</span>
    </div>
  </button>
);

// ---------------------------------------------------------------------------
// 文档详情抽屉（切片查看）
// ---------------------------------------------------------------------------

const DocDetailDrawer: React.FC<{ doc: TianwenKbDocument; onClose: () => void }> = ({ doc, onClose }) => {
  const [detail, setDetail] = useState<TianwenKbDocument | null>(null);
  const [chunks, setChunks] = useState<TianwenKbChunk[]>([]);
  const [chunkTotal, setChunkTotal] = useState(0);
  const [chunkPage, setChunkPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadTip, setDownloadTip] = useState('');
  // 内容视图切换：preview = 渲染后的文档原文（复刻天问"预览"），merged = 切片合并全文，
  // chunks = 切片列表（对齐天问三视图：预览 / 全文 / 分段）
  const [viewMode, setViewMode] = useState<'chunks' | 'merged' | 'preview'>('preview');
  const [previewText, setPreviewText] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewFallbackPath, setPreviewFallbackPath] = useState('');
  // 摘要折叠（对齐天问 summary_collapsed：超过约 4.5em 高度时显示展开按钮）
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [summaryOverflow, setSummaryOverflow] = useState(false);
  const summaryRef = React.useRef<HTMLDivElement | null>(null);
  const listRef = React.useRef<HTMLDivElement | null>(null);

  const tw = window.electron?.tianwen;

  // 「全文」视图内容：已加载切片合并渲染（切片继续分页加载，全文随加载增长）
  const mergedContent = useMemo(() => mergeChunksForDisplay(chunks), [chunks]);

  // 摘要溢出检测（对齐天问 checkSummaryOverflow）
  useEffect(() => {
    const el = summaryRef.current;
    if (!el) {
      setSummaryOverflow(false);
      return;
    }
    setSummaryOverflow(el.scrollHeight > el.clientHeight + 1);
  }, [detail?.description, loading]);

  // 预览文本（仅文本类文件；切换到 preview 且尚未加载时触发）
  useEffect(() => {
    if (viewMode !== 'preview' || previewText || previewError) return;
    let cancelled = false;
    setPreviewLoading(true);
    (async () => {
      try {
        const result = await tw?.previewKbDocument?.(doc.id);
        if (cancelled) return;
        if (result?.success && typeof result.text === 'string') {
          setPreviewText(result.text);
        } else if (result?.success && result.filePath) {
          // 非文本文件（pdf/docx…）：提示用下载打开
          setPreviewFallbackPath(result.filePath);
        } else {
          setPreviewError(result?.message || t('tianwenKbPreviewFailed'));
        }
      } catch (e: any) {
        if (!cancelled) setPreviewError(e?.message || t('tianwenKbPreviewFailed'));
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [viewMode, previewText, previewError, doc.id, tw]);

  // 详情 + 第一页切片
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const [docDetail, chunkResp] = await Promise.all([
          tw?.getKbDocument?.(doc.id),
          tw?.listKbDocumentChunks?.(doc.id, 1, CHUNK_PAGE_SIZE),
        ]);
        if (cancelled) return;
        setDetail(docDetail ?? doc);
        setChunks(chunkResp?.data ?? []);
        setChunkTotal(chunkResp?.total ?? 0);
        setChunkPage(1);
        // 对齐天问：file 类型默认「预览」，URL / 手动创建默认「全文」
        setViewMode((docDetail ?? doc)?.type === 'file' ? 'preview' : 'merged');
        setSummaryExpanded(false);
      } catch {
        if (!cancelled) setDetail(doc);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [doc, tw]);

  const loadMoreChunks = useCallback(async () => {
    if (loadingMore || chunks.length >= chunkTotal) return;
    setLoadingMore(true);
    try {
      const resp = await tw?.listKbDocumentChunks?.(doc.id, chunkPage + 1, CHUNK_PAGE_SIZE);
      const list = resp?.data ?? [];
      setChunks(prev => [...prev, ...list]);
      setChunkTotal(resp?.total ?? chunkTotal);
      setChunkPage(chunkPage + 1);
    } catch {
      // 静默失败：下一页可重试
    } finally {
      setLoadingMore(false);
    }
  }, [chunkPage, chunkTotal, chunks.length, doc.id, loadingMore, tw]);

  const handleDownload = useCallback(async () => {
    if (downloading) return;
    setDownloading(true);
    setDownloadTip('');
    try {
      const fileName = detail?.file_name || `${detail?.title || doc.id}`;
      const result = await tw?.downloadKbDocument?.(doc.id, fileName);
      if (result?.success && result.filePath) {
        setDownloadTip(t('tianwenKbDownloadedTo').replace('{path}', result.filePath));
      } else {
        setDownloadTip(result?.message || t('tianwenKbDownloadFailed'));
      }
    } catch (e: any) {
      setDownloadTip(e?.message || t('tianwenKbDownloadFailed'));
    } finally {
      setDownloading(false);
    }
  }, [detail, doc.id, downloading, tw]);

  const displayName = detail?.title || detail?.file_name || doc.title || doc.id;
  const isUrl = detail?.type === 'url';

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
      {/* 遮罩 */}
      <button
        type="button"
        aria-label={t('close')}
        onClick={onClose}
        className="absolute inset-0 bg-black/30"
      />
      {/* 抽屉主体 */}
      <div className="relative flex h-full w-full max-w-xl flex-col border-l border-border bg-background shadow-2xl">
        {/* 头部（对齐天问：标题去扩展名 + 类型 tag） */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-[15px] font-medium text-foreground">{drawerTitle(detail ?? doc)}</h2>
            {(detail ?? doc).type && (
              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${drawerTypeBadgeClass(detail ?? doc)}`}>
                {drawerTypeBadge(detail ?? doc)}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-secondary hover:bg-surface-raised hover:text-foreground"
            aria-label={t('close')}
          >
            <XMarkIcon className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {loading ? (
            <div className="space-y-3">
              <div className="h-10 animate-pulse rounded-lg bg-surface" />
              <div className="h-20 animate-pulse rounded-lg bg-surface" />
              <div className="h-40 animate-pulse rounded-lg bg-surface" />
            </div>
          ) : (
            <>
              {/* 文件名 + 下载（对齐天问 doc_box：label「文件名」+ 灰底行 + 下载图标） */}
              {!isUrl && (
                <div className="mb-4">
                  <span className="mb-2 block text-sm font-semibold text-foreground">{t('tianwenKbFileName')}</span>
                  <div className="flex items-center gap-3 rounded bg-surface px-2.5 py-1.5">
                    <span className="min-w-0 flex-1 break-all text-[13px] text-foreground">
                      {detail?.file_name || displayName}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleDownload()}
                      disabled={downloading}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-primary hover:bg-surface-raised disabled:opacity-50"
                      aria-label={t('tianwenKbDownload')}
                    >
                      <ArrowDownTrayIcon className={`h-4 w-4 ${downloading ? 'animate-bounce' : ''}`} aria-hidden="true" />
                    </button>
                  </div>
                  {downloadTip && (
                    <p className="mt-2 break-all rounded-md bg-surface px-2 py-1 text-[11px] text-secondary">
                      {downloadTip}
                    </p>
                  )}
                </div>
              )}
              {isUrl && detail?.channel && (
                <div className="mb-4">
                  <span className="mb-2 block text-sm font-semibold text-foreground">{t('tianwenKbUrlSource')}</span>
                  <a
                    href={detail.channel}
                    target="_blank"
                    rel="noreferrer"
                    className="block truncate rounded bg-surface px-2.5 py-2 text-[13px] text-primary hover:underline"
                  >
                    {detail.channel}
                  </a>
                </div>
              )}

              {/* 摘要（对齐天问 summary_box：灰底折叠区，超高时渐变遮罩 + chevron 展开） */}
              <div className="mb-6">
                <span className="mb-2 block text-sm font-semibold text-foreground">{t('tianwenKbSummary')}</span>
                {detail?.description ? (
                  <div
                    className={`relative rounded bg-surface ${summaryOverflow || summaryExpanded ? 'cursor-pointer' : ''}`}
                    onClick={() => {
                      if (summaryOverflow || summaryExpanded) setSummaryExpanded(v => !v);
                    }}
                  >
                    <div
                      ref={summaryRef}
                      className={`whitespace-pre-wrap p-3 text-[13px] leading-[1.5] text-foreground ${
                        summaryExpanded ? '' : 'max-h-[4.5em] overflow-hidden'
                      }`}
                    >
                      {detail.description}
                    </div>
                    {(summaryOverflow && !summaryExpanded) || summaryExpanded ? (
                      <div className={`flex justify-center pb-1 ${summaryExpanded ? '' : 'pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-gradient-to-t from-surface via-surface/80 to-transparent'}`}>
                        {summaryExpanded
                          ? <ChevronUpIcon className="h-3.5 w-3.5 text-secondary" aria-hidden="true" />
                          : <ChevronDownIcon className="h-3.5 w-3.5 text-secondary" aria-hidden="true" />}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="rounded bg-surface p-3 text-[13px] text-secondary">
                    {t('tianwenKbSummaryEmpty')}
                  </p>
                )}
                {detail?.parse_status === 'failed' && detail?.error_message && (
                  <p className="mt-2 rounded-md bg-red-500/10 px-2 py-1 text-[11px] text-red-600 dark:text-red-400">
                    {detail.error_message}
                  </p>
                )}
              </div>

              {/* 文件内容（对齐天问 content_header：label + 共 N 个分段徽标 / 时间行 + 视图按钮组） */}
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground">{contentLabel(detail ?? doc)}</h3>
                  {chunkTotal > 0 && (
                    <span className="rounded bg-surface px-2 py-0.5 text-xs text-secondary">
                      {t('tianwenKbChunkCount').replace('{count}', String(chunkTotal))}
                    </span>
                  )}
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="text-xs text-secondary">
                      {timeLabel(detail ?? doc)}：{formatDateTimeFull((detail ?? doc).created_at)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {(detail ?? doc).type === 'file' ? (
                      <button
                        type="button"
                        onClick={() => setViewMode('preview')}
                        className={`h-7 min-w-[60px] rounded-lg px-2 text-xs transition-colors ${
                          viewMode === 'preview'
                            ? 'bg-primary text-white'
                            : 'border border-border text-secondary hover:bg-surface-raised hover:text-foreground'
                        }`}
                      >
                        {t('tianwenKbPreview')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setViewMode('merged')}
                        className={`h-7 min-w-[60px] rounded-lg px-2 text-xs transition-colors ${
                          viewMode === 'merged'
                            ? 'bg-primary text-white'
                            : 'border border-border text-secondary hover:bg-surface-raised hover:text-foreground'
                        }`}
                      >
                        {t('tianwenKbViewMerged')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setViewMode('chunks')}
                      className={`h-7 min-w-[60px] rounded-lg px-2 text-xs transition-colors ${
                        viewMode === 'chunks'
                          ? 'bg-primary text-white'
                          : 'border border-border text-secondary hover:bg-surface-raised hover:text-foreground'
                      }`}
                    >
                      {t('tianwenKbViewChunks')}
                    </button>
                  </div>
                </div>

                {viewMode === 'preview' ? (
                  /* 预览：渲染后的文档原文 */
                  <div className="mt-2 rounded-xl border border-border bg-surface px-4 py-3">
                    {previewLoading ? (
                      <div className="space-y-3 py-2">
                        <div className="h-6 w-1/3 animate-pulse rounded bg-surface-raised" />
                        <div className="h-4 w-full animate-pulse rounded bg-surface-raised" />
                        <div className="h-4 w-5/6 animate-pulse rounded bg-surface-raised" />
                        <div className="h-4 w-4/6 animate-pulse rounded bg-surface-raised" />
                      </div>
                    ) : previewError ? (
                      <p className="py-6 text-center text-xs text-red-500">{previewError}</p>
                    ) : previewFallbackPath ? (
                      <p className={`py-6 text-center ${MANAGE_HINT_TEXT}`}>
                        {t('tianwenKbPreviewBinary')}
                        <button
                          type="button"
                          onClick={() => void handleDownload()}
                          className="ml-1 text-primary hover:underline"
                        >
                          {t('tianwenKbDownload')}
                        </button>
                      </p>
                    ) : (
                      <MarkdownContent content={decodeHtmlEntities(previewText)} spacing="normal" />
                    )}
                  </div>
                ) : viewMode === 'merged' ? (
                  /* 全文：切片合并渲染（对齐天问 merged 视图） */
                  <div className="mt-3">
                    {!mergedContent ? (
                      <p className={`rounded-lg border border-dashed border-border py-8 text-center ${MANAGE_HINT_TEXT}`}>
                        {t('tianwenKbChunksEmpty')}
                      </p>
                    ) : (
                      <div className="min-w-0 text-[13px]">
                        <MarkdownContent content={decodeHtmlEntities(mergedContent)} spacing="normal" />
                      </div>
                    )}
                    {chunks.length < chunkTotal && (
                      <div className="mt-3 text-center">
                        <button
                          type="button"
                          disabled={loadingMore}
                          onClick={() => void loadMoreChunks()}
                          className="rounded-lg border border-border px-4 py-1.5 text-xs text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-50"
                        >
                          {loadingMore ? t('tianwenKbLoadingMore') : t('tianwenKbLoadMore')}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  /* 分段（切片）列表（对齐天问 chunk-item：even/odd 交替底色 + hover 品牌边框） */
                  <>
                    <div className="mt-3 space-y-3">
                      {chunks.length === 0 ? (
                        <p className={`rounded-lg border border-dashed border-border py-8 text-center ${MANAGE_HINT_TEXT}`}>
                          {t('tianwenKbChunksEmpty')}
                        </p>
                      ) : (
                        chunks.map((chunk, index) => (
                          <div
                            key={chunk.id || index}
                            className={`rounded-md p-3 transition-all ${
                              index % 2 !== 0 ? 'bg-primary/5' : 'bg-surface'
                            } hover:border-primary border border-transparent hover:shadow-sm`}
                          >
                            {/* 天问 chunk-header：左侧「分段 N」+ 右侧字符数/tokens meta */}
                            <div className="mb-2 flex items-center justify-between gap-2 border-b border-border pb-1.5">
                              <span className="shrink-0 text-xs font-semibold tracking-wide text-secondary">
                                {t('tianwenKbSegmentLabel')} {index + 1}
                              </span>
                              <span className={`shrink-0 text-[11px] ${MANAGE_HINT_TEXT}`}>
                                {[
                                  typeof chunk.metadata?.char_count === 'number'
                                    ? t('tianwenKbChunkChars').replace('{count}', String(chunk.metadata.char_count))
                                    : '',
                                  typeof chunk.metadata?.token_count === 'number'
                                    ? `${chunk.metadata.token_count} tokens`
                                    : '',
                                ].filter(Boolean).join(' · ')}
                              </span>
                            </div>
                            {/* 天问 chunk 内容走 markdown 渲染（代码高亮/表格/公式），非原始文本 */}
                            <div className="mt-1.5 min-w-0 text-[13px]">
                              <MarkdownContent
                                content={decodeHtmlEntities(chunk.content)}
                                spacing="compact"
                              />
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                    {chunks.length < chunkTotal && (
                      <div className="mt-3 text-center">
                        <button
                          type="button"
                          disabled={loadingMore}
                          onClick={() => void loadMoreChunks()}
                          className="rounded-lg border border-border px-4 py-1.5 text-xs text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-50"
                        >
                          {loadingMore ? t('tianwenKbLoadingMore') : t('tianwenKbLoadMore')}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

// ---------------------------------------------------------------------------
// Wiki 面板（复刻天问 WikiBrowser：左侧「索引/日志」导航 + 类型 tab + 页面卡片
// 列表；右侧页面阅读器 / 索引目录 / 日志事件流）
// ---------------------------------------------------------------------------

const WIKI_TYPE_ORDER = ['summary', 'entity', 'concept', 'synthesis', 'comparison'];
const WIKI_SIDEBAR_PAGE_SIZE = 50;

/** 天问 page_type → 标签配色（对齐 TDesign light-outline：primary/success/warning/danger）。 */
function wikiTypeThemeClass(pageType?: string): string {
  switch (pageType) {
    case 'summary':
    case 'synthesis':
      return 'border-primary/40 bg-primary/5 text-primary';
    case 'entity':
      return 'border-emerald-500/40 bg-emerald-500/5 text-emerald-600 dark:text-emerald-400';
    case 'concept':
      return 'border-amber-500/40 bg-amber-500/5 text-amber-600 dark:text-amber-400';
    case 'comparison':
      return 'border-red-500/40 bg-red-500/5 text-red-600 dark:text-red-400';
    default:
      return 'border-border bg-surface-raised text-secondary';
  }
}

/** 完整时间格式（天问卡片样式：2026/10/19 16:52:48）。 */
function formatDateTimeFull(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 将天问 wiki 链接 [[slug|display]] / [[slug]] 转成 markdown 链接。
 * href 用自定义协议 tianwen-wiki://slug，由阅读器容器 onClickCapture 拦截导航，
 * 避免被当作外链用系统浏览器打开。
 */
function preprocessWikiLinks(markdown: string): string {
  if (!markdown.includes('[[')) return markdown;
  return markdown
    .replace(
      /\[\[([^\]|]+)\|([^\]]+)\]\]/g,
      (_m, slug: string, display: string) => `[${display.trim()}](tianwen-wiki://${encodeURIComponent(slug.trim())})`,
    )
    .replace(
      /\[\[([^\]]+)\]\]/g,
      (_m, slug: string) => `[${slug.trim()}](tianwen-wiki://${encodeURIComponent(slug.trim())})`,
    );
}

/** 从层级 slug 提取可读名（取最后一段）。 */
function slugShortName(slug: string): string {
  const parts = slug.split('/').filter(Boolean);
  return parts[parts.length - 1] || slug;
}

interface WikiBucket {
  items: TianwenWikiPage[];
  nextPage: number;
  total: number;
  loading: boolean;
  initialized: boolean;
}

interface WikiTab {
  type: string;
  total: number;
}

interface WikiSourceRef {
  id: string;
  title: string;
}

/** 解析天问 source_refs（"{docId}|{title}" 格式，兼容无竖线的旧数据）。 */
function parseSourceRefs(refs?: string[]): WikiSourceRef[] {
  return (refs ?? []).map(ref => {
    const pipeIdx = ref.indexOf('|');
    if (pipeIdx > 0) {
      return { id: ref.substring(0, pipeIdx), title: ref.substring(pipeIdx + 1) };
    }
    return { id: ref, title: ref.length > 20 ? `${ref.substring(0, 8)}...` : ref };
  });
}

const WikiPanel: React.FC<{
  kbId: string;
  onOpenSourceDoc: (docId: string, title: string) => void;
}> = ({ kbId, onOpenSourceDoc }) => {
  // —— 左侧导航 / 列表 ——
  const [tabs, setTabs] = useState<WikiTab[]>([]);
  const [activeTab, setActiveTab] = useState('');
  const [buckets, setBuckets] = useState<Record<string, WikiBucket>>({});
  const [listLoading, setListLoading] = useState(true);
  const [searchInput, setSearchInput] = useState('');
  const [searchResults, setSearchResults] = useState<TianwenWikiPage[] | null>(null);
  const [error, setError] = useState('');

  // —— 右侧阅读器 ——
  const [navView, setNavView] = useState<'page' | 'index' | 'log'>('page');
  const [returnToIndex, setReturnToIndex] = useState(false);
  const [activeSlug, setActiveSlug] = useState('');
  const [page, setPage] = useState<TianwenWikiPage | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [introMarkdown, setIntroMarkdown] = useState('');
  const [indexMarkdown, setIndexMarkdown] = useState('');
  const [indexLoading, setIndexLoading] = useState(false);
  const [logEntries, setLogEntries] = useState<TianwenWikiLogEntry[]>([]);
  const [logCursor, setLogCursor] = useState('');
  const [logDone, setLogDone] = useState(true);
  const [logLoading, setLogLoading] = useState(false);
  const [logInitialized, setLogInitialized] = useState(false);

  const tw = window.electron?.tianwen;
  const bucketsRef = useRef(buckets);
  bucketsRef.current = buckets;

  const pageTypeLabel = useCallback((pageType?: string): string => {
    switch (pageType) {
      case 'summary': return t('tianwenKbWikiTypeSummary');
      case 'entity': return t('tianwenKbWikiTypeEntity');
      case 'concept': return t('tianwenKbWikiTypeConcept');
      case 'synthesis': return t('tianwenKbWikiTypeSynthesis');
      case 'comparison': return t('tianwenKbWikiTypeComparison');
      default: return pageType || '';
    }
  }, []);

  // 按类型分页拉取左侧列表（天问 loadPagesForType 同款逻辑）
  const loadBucket = useCallback(async (type: string, opts: { reset?: boolean } = {}) => {
    const current = bucketsRef.current[type];
    if (!opts.reset) {
      if (!current || current.loading) return;
      if (current.initialized && current.items.length >= current.total) return;
    }
    const targetPage = opts.reset ? 1 : current?.nextPage || 1;
    setBuckets(prev => ({
      ...prev,
      [type]: { ...(prev[type] ?? { items: [], nextPage: 1, total: 0, initialized: false }), loading: true },
    }));
    try {
      const resp = await tw?.listKbWikiPages?.({
        knowledgeBaseId: kbId,
        pageType: type,
        page: targetPage,
        pageSize: WIKI_SIDEBAR_PAGE_SIZE,
      });
      const pages: TianwenWikiPage[] = resp?.pages ?? [];
      const total: number = resp?.total ?? 0;
      setBuckets(prev => {
        const base: WikiBucket = opts.reset
          ? { items: [], nextPage: 1, total: 0, loading: false, initialized: false }
          : { ...(prev[type] ?? { items: [], nextPage: 1, total: 0, loading: false, initialized: false }) };
        const seen = new Set(base.items.map(item => item.slug));
        const merged = [...base.items, ...pages.filter(p => !seen.has(p.slug))];
        return {
          ...prev,
          [type]: { items: merged, nextPage: targetPage + 1, total, loading: false, initialized: true },
        };
      });
    } catch {
      setBuckets(prev => ({
        ...prev,
        [type]: { ...(prev[type] ?? { items: [], nextPage: 1, total: 0, initialized: false }), loading: false, initialized: true },
      }));
    }
  }, [kbId, tw]);

  // 初始化：stats 拿 tab 集合 + 廉价探测 intro（天问 __intro_only__ 探测同款）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setListLoading(true);
      setError('');
      try {
        const stats = await tw?.getKbWikiStats?.(kbId);
        if (cancelled) return;
        const byType = (stats?.pages_by_type ?? {}) as Record<string, number>;
        const known = WIKI_TYPE_ORDER
          .filter(type => (byType[type] ?? 0) > 0)
          .map(type => ({ type, total: Number(byType[type]) }));
        const unknown = Object.entries(byType)
          .filter(([type, total]) => !WIKI_TYPE_ORDER.includes(type) && Number(total) > 0)
          .map(([type, total]) => ({ type, total: Number(total) }));
        const nextTabs = [...known, ...unknown];
        setTabs(nextTabs);
        if (nextTabs.length > 0) {
          setActiveTab(nextTabs[0].type);
          void loadBucket(nextTabs[0].type, { reset: true });
        }
        const index = await tw?.getKbWikiIndex?.(kbId, { types: ['__intro_only__'], limit: 1 });
        if (!cancelled) {
          // 剥离旧版遗留目录：intro 中 \n## 之后的部分与实时目录重复（天问 stripLegacyIndexDirectory）
          const intro = index?.intro ?? '';
          const legacyIdx = intro.indexOf('\n## ');
          setIntroMarkdown((legacyIdx >= 0 ? intro.slice(0, legacyIdx) : intro).trim());
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message || t('tianwenKbLoadFailed'));
      } finally {
        if (!cancelled) setListLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [kbId, loadBucket, tw]);

  // tab 切换
  const handleSelectTab = (type: string) => {
    if (type === activeTab) return;
    setActiveTab(type);
    const bucket = bucketsRef.current[type];
    if (!bucket || !bucket.initialized) void loadBucket(type, { reset: true });
  };

  // 左列表滚动到底自动加载下一页
  const handleListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (searchResults) return;
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight > 120) return;
    if (activeTab) void loadBucket(activeTab);
  };

  // 搜索 debounce
  useEffect(() => {
    if (!searchInput.trim()) {
      setSearchResults(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const results = await tw?.searchKbWiki?.(kbId, searchInput.trim());
        setSearchResults(Array.isArray(results) ? results : []);
      } catch {
        setSearchResults([]);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [kbId, searchInput, tw]);

  // 页面详情加载（activeSlug 变化触发）
  useEffect(() => {
    if (!activeSlug || navView !== 'page') return;
    let cancelled = false;
    setPageLoading(true);
    setPage(null);
    (async () => {
      try {
        const wikiPage = await tw?.getKbWikiPage?.(kbId, activeSlug);
        if (!cancelled) setPage(wikiPage ?? null);
      } catch {
        if (!cancelled) setPage(null);
      } finally {
        if (!cancelled) setPageLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [activeSlug, kbId, navView, tw]);

  const selectPage = (slug: string) => {
    setNavView('page');
    setReturnToIndex(false);
    setActiveSlug(slug);
  };

  const navigateToSlug = useCallback((slug: string) => {
    setNavView('page');
    setReturnToIndex(false);
    setActiveSlug(slug);
  }, []);

  // 索引视图：intro + 各类型全量目录拼接为 markdown（天问逐段滚动追加是为
  // 4 万页 KB 设计的；个人 KB 规模小，一次拼齐体验一致且更简单）
  const openIndexView = useCallback(async () => {
    setNavView('index');
    if (indexMarkdown || indexLoading) return;
    setIndexLoading(true);
    try {
      const types = (tabs.length > 0 ? tabs : []).map(tab => tab.type);
      let markdown = introMarkdown ? `${introMarkdown}\n` : '';
      if (types.length > 0) {
        const responses = await Promise.all(
          types.map(type => tw?.getKbWikiIndex?.(kbId, { types: [type], limit: 200 })),
        );
        responses.forEach((resp, idx) => {
          const group = resp?.groups?.[0];
          const items: { slug: string; title?: string; summary?: string }[] = group?.items ?? [];
          if (items.length === 0) return;
          const label = pageTypeLabel(types[idx]);
          const total = group?.total ?? tabs[idx].total;
          markdown += `\n## ${label} (${total})\n\n`;
          items.forEach(entry => {
            const display = entry.title || entry.slug;
            markdown += entry.summary
              ? `[[${entry.slug}|${display}]] — ${entry.summary}\n`
              : `[[${entry.slug}|${display}]]\n`;
          });
        });
      }
      setIndexMarkdown(markdown);
    } catch {
      setIndexMarkdown(introMarkdown);
    } finally {
      setIndexLoading(false);
    }
  }, [indexLoading, indexMarkdown, introMarkdown, kbId, pageTypeLabel, tabs, tw]);

  // 日志视图
  const loadLog = useCallback(async (reset: boolean) => {
    if (logLoading) return;
    if (!reset && logDone) return;
    setLogLoading(true);
    try {
      const resp = await tw?.getKbWikiLog?.({
        knowledgeBaseId: kbId,
        cursor: reset ? undefined : logCursor || undefined,
        limit: 50,
      });
      const entries: TianwenWikiLogEntry[] = resp?.entries ?? [];
      setLogEntries(prev => (reset ? entries : [...prev, ...entries]));
      setLogCursor(resp?.next_cursor ?? '');
      setLogDone(!resp?.next_cursor);
      setLogInitialized(true);
    } catch {
      setLogDone(true);
    } finally {
      setLogLoading(false);
    }
  }, [kbId, logCursor, logDone, logLoading, tw]);

  const openLogView = () => {
    setNavView('log');
    setReturnToIndex(false);
    if (!logInitialized) void loadLog(true);
  };

  // wiki 正文点击拦截：[[slug]] 链接 → 站内导航
  const handleContentClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (href.startsWith('tianwen-wiki://')) {
      e.preventDefault();
      e.stopPropagation();
      const slug = decodeURIComponent(href.slice('tianwen-wiki://'.length));
      navigateToSlug(slug);
    }
  };

  // slug → 可读名（优先用已加载页面的 title）
  const slugDisplayName = useCallback((slug: string): string => {
    const known = Object.values(bucketsRef.current)
      .flatMap(bucket => bucket.items)
      .find(item => item.slug === slug);
    if (known?.title) return known.title;
    return slugShortName(slug);
  }, []);

  const activeBucket = buckets[activeTab];
  const parsedSourceRefs = parseSourceRefs(page?.source_refs);

  return (
    <div className="flex h-full min-h-0 pt-2">
      {/* 左侧 sidebar：搜索 + 索引/日志导航 + 类型 tab + 页面卡片列表 */}
      <aside className="flex w-[300px] shrink-0 flex-col border-r border-border pr-3">
        <div className="shrink-0 pb-2">
          <div className="relative">
            <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-secondary" aria-hidden="true" />
            <input
              type="text"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              placeholder={t('tianwenKbWikiSearchPlaceholder')}
              className="h-8 w-full rounded-lg border border-border bg-surface pl-8 pr-3 text-xs text-foreground placeholder:text-secondary focus:border-primary focus:outline-none"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto" onScroll={handleListScroll}>
          {error && <p className="px-2 py-2 text-xs text-red-500">{error}</p>}

          {searchResults !== null ? (
            /* 搜索模式：结果平铺，清空搜索回到分组视图 */
            searchResults.length === 0 ? (
              <p className={`px-2 py-4 ${MANAGE_HINT_TEXT}`}>{t('tianwenKbWikiSearchEmpty')}</p>
            ) : (
              searchResults.map(result => (
                <WikiPageCard
                  key={result.slug}
                  page={result}
                  active={result.slug === activeSlug}
                  onClick={() => { selectPage(result.slug); setSearchResults(null); setSearchInput(''); }}
                />
              ))
            )
          ) : (
            <>
              {/* 索引 / 日志固定导航 */}
              <WikiNavButton
                icon={<BookOpenIcon className="h-4 w-4" aria-hidden="true" />}
                label={t('tianwenKbWikiIndexTitle')}
                active={navView === 'index'}
                onClick={() => void openIndexView()}
              />
              <WikiNavButton
                icon={<ClockIcon className="h-4 w-4" aria-hidden="true" />}
                label={t('tianwenKbWikiLogTitle')}
                active={navView === 'log'}
                onClick={openLogView}
              />
              <div className="my-2 border-t border-border" />

              {/* 类型 tab 栏（仅非空类型） */}
              {tabs.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pb-2">
                  {tabs.map(tab => (
                    <button
                      key={tab.type}
                      type="button"
                      onClick={() => handleSelectTab(tab.type)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        activeTab === tab.type
                          ? 'bg-primary/10 text-primary'
                          : 'text-secondary hover:bg-surface-raised hover:text-foreground'
                      }`}
                    >
                      {pageTypeLabel(tab.type)}
                      <span className="ml-1">{tab.total}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* 当前 tab 的页面卡片列表 */}
              {(activeBucket?.items ?? []).map(item => (
                <WikiPageCard
                  key={item.slug}
                  page={item}
                  active={item.slug === activeSlug && navView === 'page'}
                  onClick={() => selectPage(item.slug)}
                />
              ))}
              {activeBucket?.loading && (
                <div className="flex justify-center py-3">
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
                </div>
              )}
              {!listLoading && tabs.length === 0 && !error && (
                <p className={`px-2 py-6 text-center ${MANAGE_HINT_TEXT}`}>{t('tianwenKbWikiEmpty')}</p>
              )}
              {listLoading && tabs.length === 0 && (
                <div className="flex justify-center py-6">
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
                </div>
              )}
            </>
          )}
        </div>
      </aside>

      {/* 右侧阅读器 */}
      <div className="min-w-0 flex-1 overflow-y-auto pl-5">
        <div className="max-w-[860px] pb-8">
          {navView === 'index' ? (
            /* —— 索引视图：分类目录 —— */
            <>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-foreground">{t('tianwenKbWikiIndexTitle')}</h2>
                <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-secondary">
                  {t('tianwenKbWikiIndexTag')}
                </span>
              </div>
              {indexLoading && !indexMarkdown ? (
                <p className={`py-10 text-center ${MANAGE_HINT_TEXT}`}>{t('tianwenKbLoading')}</p>
              ) : indexMarkdown ? (
                <div className="mt-3" onClickCapture={handleContentClick}>
                  <MarkdownContent content={preprocessWikiLinks(indexMarkdown)} spacing="normal" />
                </div>
              ) : (
                <p className={`py-10 text-center ${MANAGE_HINT_TEXT}`}>{t('tianwenKbWikiEmpty')}</p>
              )}
            </>
          ) : navView === 'log' ? (
            /* —— 日志视图：事件流 —— */
            <>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-foreground">{t('tianwenKbWikiLogTitle')}</h2>
                <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-secondary">
                  {t('tianwenKbWikiLogTag')}
                </span>
              </div>
              <div className="mt-3 space-y-2">
                {logInitialized && logEntries.length === 0 && (
                  <p className={`py-8 text-center ${MANAGE_HINT_TEXT}`}>{t('tianwenKbWikiLogEmpty')}</p>
                )}
                {logEntries.map((entry, index) => (
                  <div key={entry.id ?? index} className="rounded-xl border border-border bg-surface px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          entry.action === 'retract'
                            ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                            : 'bg-primary/10 text-primary'
                        }`}
                      >
                        {entry.action || 'publish'}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                        {entry.doc_title || entry.knowledge_id || '—'}
                      </span>
                      <span className="shrink-0 text-[11px] text-secondary/70">
                        {formatDateTimeFull(entry.created_at)}
                      </span>
                    </div>
                    {entry.summary && (
                      <p className="mt-1 line-clamp-2 text-xs leading-5 text-secondary">{entry.summary}</p>
                    )}
                    {(entry.pages_affected?.length ?? 0) > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {entry.pages_affected!.map((ref, refIdx) => (
                          <button
                            key={`${entry.id ?? index}:${ref.slug}:${refIdx}`}
                            type="button"
                            onClick={() => navigateToSlug(ref.slug)}
                            title={ref.slug}
                            className="text-xs text-primary hover:underline"
                          >
                            {ref.title || slugShortName(ref.slug)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                {!logDone && (
                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      disabled={logLoading}
                      onClick={() => void loadLog(false)}
                      className="rounded-lg border border-border px-4 py-1.5 text-xs text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-50"
                    >
                      {logLoading ? t('tianwenKbLoading') : t('tianwenKbLoadMore')}
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : activeSlug ? (
            /* —— 页面阅读视图 —— */
            <>
              {returnToIndex && (
                <button
                  type="button"
                  onClick={() => void openIndexView()}
                  className="mb-2 inline-flex items-center gap-1 text-xs text-secondary hover:text-primary"
                >
                  <ArrowUturnLeftIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('tianwenKbWikiIndexTitle')}
                </button>
              )}
              {pageLoading ? (
                <div className="space-y-3 pt-1">
                  <div className="h-8 w-1/3 animate-pulse rounded bg-surface-raised" />
                  <div className="h-4 w-full animate-pulse rounded bg-surface-raised" />
                  <div className="h-4 w-5/6 animate-pulse rounded bg-surface-raised" />
                  <div className="h-4 w-4/6 animate-pulse rounded bg-surface-raised" />
                </div>
              ) : page ? (
                <>
                  <h2 className="text-xl font-semibold leading-snug text-foreground">{page.title}</h2>
                  {(page.aliases?.length ?? 0) > 0 && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-secondary">{t('tianwenKbWikiAliases')}:</span>
                      {page.aliases!.map(alias => (
                        <span key={alias} className="rounded bg-surface-raised px-1.5 py-0.5 text-[11px] text-secondary">
                          {alias}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {page.page_type && (
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${wikiTypeThemeClass(page.page_type)}`}>
                        {pageTypeLabel(page.page_type)}
                      </span>
                    )}
                    {typeof page.version === 'number' && (
                      <span className="text-xs text-secondary">v{page.version}</span>
                    )}
                    <span className="text-xs text-secondary">{formatDateTimeFull(page.updated_at)}</span>
                  </div>
                  {(page.in_links?.length ?? 0) > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-secondary">{t('tianwenKbWikiLinkedFrom')}</span>
                      {page.in_links!.map(link => (
                        <button
                          key={link}
                          type="button"
                          onClick={() => navigateToSlug(link)}
                          className="rounded-md bg-surface-raised px-1.5 py-0.5 text-[11px] text-primary hover:underline"
                        >
                          {slugDisplayName(link)}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="mt-4" onClickCapture={handleContentClick}>
                    <MarkdownContent
                      content={preprocessWikiLinks(decodeHtmlEntities(page.content || page.summary || ''))}
                      spacing="normal"
                    />
                  </div>
                  {parsedSourceRefs.length > 0 && (
                    <div className="mt-6 border-t border-border pt-3">
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-secondary/70">
                        {t('tianwenKbWikiSources')}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-2">
                        {parsedSourceRefs.map(ref => (
                          <button
                            key={ref.id}
                            type="button"
                            onClick={() => onOpenSourceDoc(ref.id, ref.title)}
                            className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-secondary transition-colors hover:border-primary/40 hover:text-primary"
                          >
                            <DocumentTextIcon className="h-3.5 w-3.5" aria-hidden="true" />
                            {ref.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <p className={`py-12 text-center ${MANAGE_HINT_TEXT}`}>{t('tianwenKbWikiPageNotFound')}</p>
              )}
            </>
          ) : (
            <div className="py-16 text-center">
              <BookOpenIcon className="mx-auto h-10 w-10 text-secondary/40" aria-hidden="true" />
              <p className={`mt-3 ${MANAGE_HINT_TEXT}`}>{t('tianwenKbWikiSelectPage')}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/** 左侧「索引 / 日志」导航项。 */
const WikiNavButton: React.FC<{
  icon: React.ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
}> = ({ icon, label, active, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`mb-0.5 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
      active ? 'bg-primary/10 font-medium text-primary' : 'text-foreground/80 hover:bg-surface-raised hover:text-foreground'
    }`}
  >
    {icon}
    <span className="truncate">{label}</span>
  </button>
);

/** 左侧页面卡片（标题 + 摘要 2 行 + 时间，天问 wiki-page-item 样式）。 */
const WikiPageCard: React.FC<{ page: TianwenWikiPage; active: boolean; onClick: () => void }> = ({
  page,
  active,
  onClick,
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`block w-full rounded-lg px-2.5 py-2.5 text-left transition-colors ${
      active ? 'bg-primary/5' : 'hover:bg-surface-raised'
    }`}
  >
    <p className={`truncate text-[13px] font-medium ${active ? 'text-primary' : 'text-foreground'}`}>
      {page.title || page.slug}
    </p>
    {page.summary && (
      <p className="mt-0.5 line-clamp-2 text-xs leading-[18px] text-secondary">{page.summary}</p>
    )}
    <p className="mt-1 text-[11px] text-secondary/70">{formatDateTimeFull(page.updated_at)}</p>
  </button>
);

// ---------------------------------------------------------------------------
// 知识图谱面板（SVG 力导向图）
// ---------------------------------------------------------------------------

interface GraphNodePos {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const GraphPanel: React.FC<{ kbId: string }> = ({ kbId }) => {
  const [graph, setGraph] = useState<TianwenWikiGraphData | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<'overview' | 'ego'>('overview');
  const [center, setCenter] = useState('');
  const [hoverSlug, setHoverSlug] = useState('');
  const [error, setError] = useState('');

  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const positionsRef = useRef<Map<string, GraphNodePos>>(new Map());
  const frameRef = useRef(0);
  const [tick, setTick] = useState(0);

  const tw = window.electron?.tianwen;

  const fetchGraph = useCallback(async (nextMode: 'overview' | 'ego', nextCenter: string) => {
    setLoading(true);
    setError('');
    try {
      const data = await tw?.getKbWikiGraph?.({
        knowledgeBaseId: kbId,
        mode: nextMode,
        center: nextCenter || undefined,
        depth: nextMode === 'ego' ? 2 : undefined,
        limit: 500,
      });
      setGraph((data as TianwenWikiGraphData) ?? { nodes: [], edges: [] });
    } catch (e: any) {
      setError(e?.message || t('tianwenKbLoadFailed'));
      setGraph({ nodes: [], edges: [] });
    } finally {
      setLoading(false);
    }
  }, [kbId, tw]);

  useEffect(() => {
    void fetchGraph(mode, center);
  }, [fetchGraph, mode, center]);

  const nodes = useMemo(() => graph?.nodes ?? [], [graph]);
  const edges = useMemo(() => {
    const slugSet = new Set(nodes.map(node => node.slug));
    return (graph?.edges ?? []).filter(
      edge => slugSet.has(edge.source) && slugSet.has(edge.target),
    );
  }, [graph, nodes]);

  // 力导向模拟
  useEffect(() => {
    const width = 900;
    const height = 560;
    const positions = positionsRef.current;
    // 初始化新节点（保留旧位置以支持 ego 切换不跳变）
    const known = new Set<string>();
    nodes.forEach((node, index) => {
      known.add(node.slug);
      if (!positions.has(node.slug)) {
        const angle = (index / Math.max(nodes.length, 1)) * Math.PI * 2;
        const radius = 150 + (index % 5) * 40;
        positions.set(node.slug, {
          x: width / 2 + Math.cos(angle) * radius,
          y: height / 2 + Math.sin(angle) * radius,
          vx: 0,
          vy: 0,
        });
      }
    });
    // 清掉已不存在的节点
    for (const key of positions.keys()) {
      if (!known.has(key)) positions.delete(key);
    }

    const adjacency = new Map<string, string[]>();
    edges.forEach(edge => {
      if (!adjacency.has(edge.source)) adjacency.set(edge.source, []);
      if (!adjacency.has(edge.target)) adjacency.set(edge.target, []);
      adjacency.get(edge.source)!.push(edge.target);
      adjacency.get(edge.target)!.push(edge.source);
    });

    const slugList = nodes.map(node => node.slug);
    let iterations = 0;
    const MAX_ITERATIONS = 300;

    const step = () => {
      if (iterations >= MAX_ITERATIONS) return;
      iterations += 1;

      // 节点间斥力
      for (let i = 0; i < slugList.length; i += 1) {
        for (let j = i + 1; j < slugList.length; j += 1) {
          const a = positions.get(slugList[i])!;
          const b = positions.get(slugList[j])!;
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          let distSq = dx * dx + dy * dy;
          if (distSq < 1) {
            dx = (Math.random() - 0.5) * 2;
            dy = (Math.random() - 0.5) * 2;
            distSq = 4;
          }
          const force = 2600 / distSq;
          const dist = Math.sqrt(distSq);
          a.vx += (dx / dist) * force;
          a.vy += (dy / dist) * force;
          b.vx -= (dx / dist) * force;
          b.vy -= (dy / dist) * force;
        }
      }
      // 边引力（弹簧）
      edges.forEach(edge => {
        const a = positions.get(edge.source)!;
        const b = positions.get(edge.target)!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
        const force = (dist - 120) * 0.015;
        a.vx += (dx / dist) * force;
        a.vy += (dy / dist) * force;
        b.vx -= (dx / dist) * force;
        b.vy -= (dy / dist) * force;
      });
      // 中心引力 + 阻尼 + 位移
      slugList.forEach(slug => {
        const pos = positions.get(slug)!;
        pos.vx += (width / 2 - pos.x) * 0.003;
        pos.vy += (height / 2 - pos.y) * 0.003;
        pos.vx *= 0.82;
        pos.vy *= 0.82;
        pos.x += Math.max(-12, Math.min(12, pos.vx));
        pos.y += Math.max(-12, Math.min(12, pos.vy));
      });

      frameRef.current = requestAnimationFrame(step);
      if (iterations % 3 === 0) setTick(value => value + 1);
    };

    cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frameRef.current);
  }, [nodes, edges]);

  useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  const hoveredNode = hoverSlug ? nodes.find(node => node.slug === hoverSlug) : undefined;
  const neighborSet = useMemo(() => {
    if (!hoverSlug) return null;
    const set = new Set<string>([hoverSlug]);
    edges.forEach(edge => {
      if (edge.source === hoverSlug) set.add(edge.target);
      if (edge.target === hoverSlug) set.add(edge.source);
    });
    return set;
  }, [edges, hoverSlug]);

  const positions = positionsRef.current;
  void tick; // 触发重渲染（力模拟中途刷新）

  return (
    <div className="flex h-full min-h-0 flex-col pt-2">
      {/* 工具栏 */}
      <div className="flex shrink-0 items-center gap-2 pb-2">
        {mode === 'ego' && (
          <button
            type="button"
            onClick={() => { setMode('overview'); setCenter(''); }}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2 text-xs text-secondary hover:bg-surface-raised hover:text-foreground"
          >
            <ArrowUturnLeftIcon className="h-3.5 w-3.5" aria-hidden="true" />
            {t('tianwenKbGraphOverview')}
          </button>
        )}
        <span className={MANAGE_HINT_TEXT}>
          {t('tianwenKbGraphNodeCount').replace('{count}', String(nodes.length))}
        </span>
        {graph?.meta?.truncated && (
          <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
            {t('tianwenKbGraphTruncated')}
          </span>
        )}
        <div className="ml-auto flex items-center gap-3 text-[10px] text-secondary">
          {Object.entries(GRAPH_NODE_COLORS).map(([type, color]) => (
            <span key={type} className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
              {t(`tianwenKbWikiType${type.charAt(0).toUpperCase()}${type.slice(1)}`)}
            </span>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void fetchGraph(mode, center)}
          className="inline-flex h-7 items-center rounded-lg px-2 text-secondary hover:bg-surface-raised hover:text-foreground"
          aria-label={t('refresh')}
        >
          <ArrowPathIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {error && (
        <div className="mb-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          {error}
        </div>
      )}

      {/* 图布 */}
      <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-surface">
        {loading ? (
          <div className="flex h-full items-center justify-center">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
          </div>
        ) : nodes.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <p className={MANAGE_HINT_TEXT}>{t('tianwenKbGraphEmpty')}</p>
          </div>
        ) : (
          <svg
            ref={svgRef}
            viewBox="0 0 900 560"
            className="h-full w-full"
            onMouseLeave={() => setHoverSlug('')}
          >
            {/* 边 */}
            {edges.map((edge, index) => {
              const a = positions.get(edge.source);
              const b = positions.get(edge.target);
              if (!a || !b) return null;
              const highlighted = hoverSlug
                ? edge.source === hoverSlug || edge.target === hoverSlug
                : false;
              return (
                <line
                  key={`${edge.source}-${edge.target}-${index}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={highlighted ? 'var(--color-primary, #0052d9)' : 'currentColor'}
                  strokeOpacity={highlighted ? 0.6 : 0.12}
                  strokeWidth={highlighted ? 1.5 : 1}
                  className="text-secondary"
                />
              );
            })}
            {/* 节点 */}
            {nodes.map(node => {
              const pos = positions.get(node.slug);
              if (!pos) return null;
              const color = GRAPH_NODE_COLORS[node.page_type || ''] || '#8f8f8f';
              const dimmed = neighborSet ? !neighborSet.has(node.slug) : false;
              const radius = 5 + Math.min(node.link_count ?? 0, 20) * 0.4;
              return (
                <g
                  key={node.slug}
                  transform={`translate(${pos.x},${pos.y})`}
                  opacity={dimmed ? 0.25 : 1}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoverSlug(node.slug)}
                  onClick={() => { setMode('ego'); setCenter(node.slug); }}
                >
                  <circle r={radius + 4} fill={color} fillOpacity={0.15} />
                  <circle r={radius} fill={color} />
                  <text
                    y={radius + 12}
                    textAnchor="middle"
                    fontSize={9}
                    className="fill-current text-foreground"
                    style={{ pointerEvents: 'none' }}
                  >
                    {node.title.length > 14 ? `${node.title.slice(0, 14)}…` : node.title}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <p className={`shrink-0 pt-1 text-center ${MANAGE_HINT_TEXT}`}>
        {hoveredNode
          ? t('tianwenKbGraphHintNode').replace('{title}', hoveredNode.title)
          : t('tianwenKbGraphHint')}
      </p>
    </div>
  );
};

export default LibraryKnowledgeView;
