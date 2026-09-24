import { BugAntIcon, ClipboardDocumentIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  LibraryCategory,
  LibraryCloudAvailabilityFilter,
  LibraryCloudKind,
  LibraryLimits,
} from '../../../shared/library/constants';
import type {
  LibraryCloudItem,
  LibraryCloudListOptions,
} from '../../../shared/library/types';
import { copyTextToClipboardDetailed } from '../../services/clipboard';
import { i18nService } from '../../services/i18n';
import { formatLibraryTime } from './libraryItemPresentation';

export interface LibraryDiagnosticsContext {
  source: string;
  category: string;
  keyword: string;
  favoritesOnly: boolean;
  cloudAvailability: string;
  favoriteOwnerScope: string;
  isAuthenticated: boolean;
  sitesHidden: boolean;
  viewMode: string;
}

type CollectState = 'running' | 'done';

interface CloudGatherResult {
  items: LibraryCloudItem[];
  /** 服务端自报的总数（不受分页影响） */
  serverCounts?: { sharedFile: number; deployedSite: number };
  serverStatusCounts?: { all: number; live: number; disabled: number };
  pages: number;
  hasMore: boolean;
  rawCount: number;
  droppedInvalid: number;
  droppedByFavorite: number;
  droppedByAvailability: number;
  error?: string;
}

/** 全量拉取的分页参数：一次问 100 条，最多翻 20 页（2000 条足够覆盖个人账号） */
const FULL_PAGE_SIZE = LibraryLimits.MaxPageSize;
const FULL_MAX_PAGES = 20;
const MAX_LISTED_ITEMS = 300;

const EMPTY_GATHER: CloudGatherResult = {
  items: [],
  pages: 0,
  hasMore: false,
  rawCount: 0,
  droppedInvalid: 0,
  droppedByFavorite: 0,
  droppedByAvailability: 0,
};

type ListCloudFn = typeof window.electron.library.listCloud;

/**
 * 按条件拉云端列表。
 * @param pageAll true 时翻页拉完（用来看「用户到底有多少条」），false 只取一页。
 */
async function gatherCloud(
  listCloud: ListCloudFn,
  options: LibraryCloudListOptions,
  pageAll: boolean,
): Promise<CloudGatherResult> {
  const collected: LibraryCloudItem[] = [];
  const result: CloudGatherResult = { ...EMPTY_GATHER };
  let cursor: string | undefined;
  let hasMore = false;

  do {
    const page = await listCloud({
      ...options,
      pageSize: pageAll ? FULL_PAGE_SIZE : LibraryLimits.DefaultPageSize,
      ...(cursor ? { cursor } : {}),
    });

    if (!page?.success) {
      result.error = page?.error || '云端列表请求失败';
      break;
    }

    collected.push(...page.data.list);
    if (page.data.counts) result.serverCounts = page.data.counts;
    if (page.data.sharedStatusCounts) result.serverStatusCounts = page.data.sharedStatusCounts;

    const diag = page.data.diagnostics;
    if (diag) {
      result.rawCount += diag.rawCount;
      result.droppedInvalid += diag.droppedInvalid;
      result.droppedByFavorite += diag.droppedByFavorite;
      result.droppedByAvailability += diag.droppedByAvailability;
    }

    hasMore = page.data.hasMore;
    cursor = page.data.nextCursor;
    result.pages += 1;
  } while (pageAll && hasMore && cursor && result.pages < FULL_MAX_PAGES);

  result.items = collected;
  result.hasMore = hasMore;
  return result;
}

/** 条目的状态/可用性描述：联合类型上字段各不相同，这里统一摊平成一串可读文本 */
function describeCloudItemStatus(item: LibraryCloudItem): string {
  const record = item as unknown as Record<string, unknown>;
  const parts: string[] = [String(item.itemKind)];
  for (const key of ['status', 'shareStatus', 'siteStatus', 'accessMode']) {
    if (typeof record[key] === 'string' && record[key]) parts.push(String(record[key]));
  }
  if (typeof record.effectiveAvailable === 'boolean') {
    parts.push(record.effectiveAvailable ? 'available' : 'unavailable');
  }
  if (typeof record.effectiveUnavailableReason === 'string' && record.effectiveUnavailableReason) {
    parts.push(`reason=${record.effectiveUnavailableReason}`);
  }
  return parts.join(' · ');
}

function describeCloudItemLine(item: LibraryCloudItem, index: number): string {
  return `${index + 1}. ${item.title} | ${describeCloudItemStatus(item)} | ${formatLibraryTime(item.sortTime)} | ${item.itemId}`;
}

/**
 * 按文件名对账：把用户手上的名单与云端现有清单比对，标出对不上的那些。
 * 匹配用双向包含而不是全等 —— 列表里的标题可能是「路径尾巴」或带后缀变体。
 */
function reconcileNames(
  names: string[],
  available: string[],
): { hit: string[]; missing: string[] } {
  const pool = available.map(name => name.trim().toLowerCase()).filter(Boolean);
  const hit: string[] = [];
  const missing: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const needle = name.toLowerCase();
    const matched = pool.some(entry => entry === needle || entry.includes(needle) || needle.includes(entry));
    (matched ? hit : missing).push(name);
  }
  return { hit, missing };
}

interface LibraryDiagnosticsPanelProps {
  context: LibraryDiagnosticsContext;
  onClose: () => void;
}

/**
 * 「我的文件」列表级诊断。
 *
 * 与单个文件的预览诊断不同，这里回答的是**清单完整性**问题：云端到底有多少条、
 * 界面展示了多少条、差额卡在哪一步。用户反馈过「昨天分享的文件今天在云端没了」，
 * 而服务端说没删 —— 只有把「服务端自报数 / 全量实拿数 / 当前展示数」三个数字
 * 并排摆出来，才能判断是接口少给、客户端丢了、还是筛选挡住了。
 *
 * 面板里还能粘贴一份文件名名单，直接对出「哪些不在当前云端列表里」。
 */
const LibraryDiagnosticsPanel: React.FC<LibraryDiagnosticsPanelProps> = ({ context, onClose }) => {
  const [state, setState] = useState<CollectState>('running');
  const [full, setFull] = useState<CloudGatherResult>(EMPTY_GATHER);
  const [current, setCurrent] = useState<CloudGatherResult>(EMPTY_GATHER);
  const [reconcileInput, setReconcileInput] = useState('');
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle');
  const [copyDetail, setCopyDetail] = useState('');
  const collectedRef = useRef(false);
  const reportRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (collectedRef.current) return;
    collectedRef.current = true;

    const run = async () => {
      try {
        const listCloud = window.electron?.library?.listCloud;
        if (!listCloud || !context.isAuthenticated) {
          setFull({
            ...EMPTY_GATHER,
            error: context.isAuthenticated ? '缺少 listCloud 通道' : '未登录：云端列表不可用',
          });
          return;
        }

        const scope = context.favoriteOwnerScope || 'client-default';

        // 全量：不带任何筛选，翻页拉完 —— 这是「用户实际拥有的云端记录」。
        const fullResult = await gatherCloud(listCloud, {
          kind: LibraryCloudKind.All,
          category: LibraryCategory.All,
          favoriteOwnerScope: scope,
        }, true);
        setFull(fullResult);

        // 当前条件：与界面同款参数 —— 这是「用户此刻看到的那一屏」。
        const currentResult = await gatherCloud(listCloud, {
          kind: context.sitesHidden ? LibraryCloudKind.SharedFile : LibraryCloudKind.All,
          category: context.category as LibraryCategory,
          keyword: context.keyword,
          favoritesOnly: context.favoritesOnly,
          favoriteOwnerScope: scope,
          availability: context.cloudAvailability as LibraryCloudAvailabilityFilter,
        }, false);
        setCurrent(currentResult);
      } catch (error) {
        // 采集本身抛错（IPC 异常、翻页中途被拒）必须落到面板上，
        // 否则界面会永远停在「正在采集」，用户以为是我们卡了。
        const message = error instanceof Error ? error.message : String(error);
        setFull(EMPTY_GATHER);
        setCurrent({ ...EMPTY_GATHER, error: `采集异常: ${message}` });
      } finally {
        setState('done');
      }
    };

    void run();
  }, [context]);

  const listedItems = useMemo(() => full.items.slice(0, MAX_LISTED_ITEMS), [full.items]);

  const reconcile = useMemo(() => {
    const names = reconcileInput.split('\n').map(line => line.trim()).filter(Boolean);
    if (names.length === 0) return null;
    return reconcileNames(names, full.items.map(item => item.title));
  }, [reconcileInput, full.items]);

  // 报告全文一直算好、一直平铺在面板底部：复制按钮一旦在客户机器上失效，
  // 这就是唯一能把现场带回来的路。
  const report = useMemo((): string => {
    const lines: string[] = [];
    lines.push('=== 我的文件诊断 ===');
    lines.push(`采集时间: ${new Date().toISOString()}`);
    lines.push(`环境: ${navigator.platform} / ${navigator.language}`);
    lines.push(`UA: ${navigator.userAgent}`);
    lines.push('');

    lines.push('--- 视图上下文 ---');
    for (const [key, value] of Object.entries(context)) lines.push(`${key}: ${String(value)}`);
    lines.push('');

    lines.push('--- 云端对账 ---');
    if (full.error) lines.push(`全量采集失败: ${full.error}`);
    lines.push(`服务端自报总数: sharedFile=${full.serverCounts?.sharedFile ?? '?'} deployedSite=${full.serverCounts?.deployedSite ?? '?'} sharedStatus.all=${full.serverStatusCounts?.all ?? '?'}`);
    lines.push(`全量实拿: ${full.items.length} 条（翻 ${full.pages} 页, hasMore=${full.hasMore}, 服务端返回原始 ${full.rawCount} 条）`);
    lines.push(`全量客户端丢弃: 字段无效 ${full.droppedInvalid} · 收藏筛选 ${full.droppedByFavorite} · 可用性筛选 ${full.droppedByAvailability}`);
    if (current.error) lines.push(`当前视图采集失败: ${current.error}`);
    lines.push(`当前条件实拿: ${current.items.length} 条（翻 ${current.pages} 页, hasMore=${current.hasMore}, 服务端返回原始 ${current.rawCount} 条）`);
    lines.push(`当前条件客户端丢弃: 字段无效 ${current.droppedInvalid} · 收藏筛选 ${current.droppedByFavorite} · 可用性筛选 ${current.droppedByAvailability}`);
    lines.push('');

    lines.push(`--- 云端全部条目（${listedItems.length}/${full.items.length}）---`);
    if (listedItems.length === 0) lines.push('(空)');
    else listedItems.forEach((item, index) => lines.push(describeCloudItemLine(item, index)));
    if (full.items.length > listedItems.length) {
      lines.push(`…(剩余 ${full.items.length - listedItems.length} 条未列出)`);
    }
    lines.push('');

    if (reconcile) {
      lines.push('--- 名单对账 ---');
      lines.push(`名单 ${reconcile.hit.length + reconcile.missing.length} 条 · 命中 ${reconcile.hit.length} · 缺失 ${reconcile.missing.length}`);
      if (reconcile.missing.length > 0) {
        lines.push('缺失:');
        reconcile.missing.forEach(name => lines.push(`  - ${name}`));
      }
    }

    return lines.join('\n');
  }, [context, full, current, listedItems, reconcile]);

  const handleCopy = useCallback(async () => {
    try {
      const outcome = await copyTextToClipboardDetailed(report);
      setCopyState(outcome.ok ? 'done' : 'failed');
      setCopyDetail(outcome.detail);
    } catch (error) {
      setCopyState('failed');
      setCopyDetail(error instanceof Error ? error.message : String(error));
    }
    setTimeout(() => setCopyState('idle'), 2400);
  }, [report]);

  const handleSelectAll = useCallback(() => {
    const node = reportRef.current;
    if (!node) return;
    node.focus();
    node.select();
  }, []);

  const summary = useMemo(() => [
    { label: '服务端自报', value: full.serverCounts
      ? String((full.serverCounts.sharedFile ?? 0) + (full.serverCounts.deployedSite ?? 0))
      : '?' },
    { label: '全量实拿', value: String(full.items.length) },
    { label: '当前展示', value: String(current.items.length) },
    { label: '客户端丢弃', value: String(full.droppedInvalid + full.droppedByFavorite + full.droppedByAvailability) },
  ], [full, current]);

  return (
    <div
      className="absolute inset-0 z-40 flex justify-end bg-black/25"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="flex h-full w-[min(620px,100%)] flex-col border-l border-border bg-background shadow-2xl"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
          <BugAntIcon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {i18nService.t('libraryDiagTitle')}
          </span>
          <button
            type="button"
            onClick={handleCopy}
            className={`inline-flex h-7 shrink-0 items-center gap-1 rounded px-2 text-xs transition-colors ${
              copyState === 'failed' ? 'bg-red-500/10 text-red-500' : 'bg-primary text-white hover:opacity-90'
            }`}
          >
            <ClipboardDocumentIcon className="h-4 w-4" />
            {copyState === 'done'
              ? i18nService.t('libraryDiagCopied')
              : copyState === 'failed'
                ? i18nService.t('diagCopyFailedShort')
                : i18nService.t('libraryDiagCopy')}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={i18nService.t('close')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-secondary transition-colors hover:bg-surface hover:text-foreground"
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>

        <p className="shrink-0 border-b border-border bg-surface px-3 py-2 text-xs leading-5 text-secondary">
          {copyState === 'failed'
            ? `${i18nService.t('diagCopyFailedHint')}${copyDetail ? ` (${copyDetail})` : ''}`
            : state === 'running'
              ? i18nService.t('libraryDiagRunning')
              : i18nService.t('libraryDiagHint')}
        </p>

        <div className="min-h-0 flex-1 overflow-auto">
          <div className="grid grid-cols-4 gap-2 border-b border-border px-3 py-2">
            {summary.map(entry => (
              <div key={entry.label} className="rounded-lg bg-surface px-2 py-1.5">
                <div className="text-[11px] text-tertiary">{entry.label}</div>
                <div className="text-base font-medium tabular-nums text-foreground">{entry.value}</div>
              </div>
            ))}
          </div>

          <div className="border-b border-border px-3 py-2 text-[11px] leading-5 text-secondary">
            <div>服务端自报: sharedFile={full.serverCounts?.sharedFile ?? '?'} · deployedSite={full.serverCounts?.deployedSite ?? '?'} · status.all={full.serverStatusCounts?.all ?? '?'}</div>
            <div>全量翻页: {full.pages} 页 · hasMore={String(full.hasMore)} · 服务端原始 {full.rawCount} 条</div>
            <div>全量丢弃: 字段无效 {full.droppedInvalid} · 收藏 {full.droppedByFavorite} · 可用性 {full.droppedByAvailability}</div>
            <div>当前条件: {current.pages} 页 · hasMore={String(current.hasMore)} · 原始 {current.rawCount} 条 · 丢弃 {current.droppedInvalid + current.droppedByFavorite + current.droppedByAvailability}</div>
            {(full.error || current.error) && (
              <div className="text-red-500">错误: {full.error || current.error}</div>
            )}
          </div>

          <div className="px-3 py-2">
            <div className="mb-1 text-xs font-medium text-foreground">
              云端全部条目（{listedItems.length}/{full.items.length}）
            </div>
            {listedItems.length === 0 ? (
              <div className="py-2 text-[11px] text-tertiary">
                {state === 'running' ? i18nService.t('libraryDiagRunning') : '(空)'}
              </div>
            ) : (
              <div className="space-y-1">
                {listedItems.map((item, index) => (
                  <div key={`${item.itemKind}-${item.itemId}`} className="rounded border border-border/60 px-2 py-1 text-[11px] leading-4">
                    <div className="break-all text-foreground">{index + 1}. {item.title}</div>
                    <div className="break-all text-tertiary">{describeCloudItemStatus(item)} · {formatLibraryTime(item.sortTime)} · {item.itemId}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border-t border-border px-3 py-2">
            <div className="mb-1 text-xs font-medium text-foreground">
              {i18nService.t('libraryDiagReconcileLabel')}
            </div>
            <textarea
              value={reconcileInput}
              onChange={event => setReconcileInput(event.target.value)}
              placeholder={i18nService.t('libraryDiagReconcilePlaceholder')}
              rows={4}
              className="w-full resize-y rounded-lg border border-border bg-surface px-2 py-1.5 text-[11px] leading-4 text-foreground outline-none placeholder:text-tertiary focus:ring-2 focus:ring-primary/30"
            />
            {reconcile && (
              <div className="mt-2 text-[11px] leading-4">
                <div className="text-secondary">
                  名单 {reconcile.hit.length + reconcile.missing.length} 条 · 命中 {reconcile.hit.length} · 缺失 {reconcile.missing.length}
                </div>
                {reconcile.missing.length > 0 && (
                  <div className="mt-1 text-red-500">
                    不在当前云端列表: {reconcile.missing.join('、')}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="shrink-0 border-t border-border bg-surface">
          <div className="flex items-center gap-2 px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[11px] text-secondary">
              {i18nService.t('diagReportFullLabel')}
            </span>
            <button
              type="button"
              onClick={handleSelectAll}
              className="inline-flex h-6 shrink-0 items-center rounded border border-border px-2 text-[11px] text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
            >
              {i18nService.t('diagSelectAll')}
            </button>
          </div>
          <textarea
            ref={reportRef}
            readOnly
            value={report}
            onFocus={handleSelectAll}
            spellCheck={false}
            className="h-32 w-full resize-none border-0 bg-background px-3 py-2 font-mono text-[10px] leading-4 text-secondary outline-none"
          />
        </div>
      </div>
    </div>
  );
};

export default LibraryDiagnosticsPanel;