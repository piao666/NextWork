import {
  BugAntIcon,
  ClipboardDocumentIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { copyTextToClipboardDetailed } from '../../services/clipboard';
import { i18nService } from '../../services/i18n';
import {
  clearPreviewDiagnostics,
  formatPreviewDiagReport,
  readPreviewDiagEvents,
  readPreviewDiagSnapshot,
  subscribePreviewDiagnostics,
  type PreviewDiagEvent,
  type PreviewDiagLevel,
} from './previewDiagnostics';
import { usePreviewDiagnostics } from './PreviewDiagnosticsProvider';

const LEVEL_TEXT_CLASS: Record<PreviewDiagLevel, string> = {
  info: 'text-secondary',
  warn: 'text-amber-500',
  error: 'text-red-500',
};

const CopyIcon: React.FC<{ state: 'idle' | 'done' | 'failed' }> = ({ state }) => {
  if (state === 'done') {
    return (
      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth="1.8" stroke="currentColor" className="h-4 w-4">
        <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" />
      </svg>
    );
  }
  return <ClipboardDocumentIcon className="h-4 w-4" />;
};

const EventRow: React.FC<{ event: PreviewDiagEvent }> = ({ event }) => (
  <div className="flex gap-2 border-b border-border/60 px-3 py-1.5 text-[11px] leading-4 last:border-b-0">
    <span className="w-14 shrink-0 tabular-nums text-tertiary">+{event.offsetMs}ms</span>
    <span className={`w-10 shrink-0 font-medium uppercase ${LEVEL_TEXT_CLASS[event.level]}`}>
      {event.level}
    </span>
    <span className="w-40 shrink-0 break-all font-mono text-foreground">{event.stage}</span>
    <span className="min-w-0 flex-1 break-all font-mono text-secondary">
      {event.detail ? JSON.stringify(event.detail) : ''}
    </span>
  </div>
);

interface PreviewDiagnosticsPanelProps {
  onClose: () => void;
}

/**
 * 预览诊断面板：把预览链路的现场摊开给用户看，并提供一键复制。
 *
 * 采集的内容分两层 —— 本模块的时间线（每一环的实际值）与面板自己采的环境信息
 * （版本、平台、UA…）。
 *
 * 复制不可用时的退路是**必须**有的：这东西要在客户机器上跑，一旦「点了没反应」，
 * 我们连日志都拿不到。所以报告全文始终平铺在面板底部，点一下即全选，
 * 复制按钮失败时也会把失败原因写出来。
 */
const PreviewDiagnosticsPanel: React.FC<PreviewDiagnosticsPanelProps> = ({ onClose }) => {
  const { key } = usePreviewDiagnostics();
  const [events, setEvents] = useState<PreviewDiagEvent[]>(() => readPreviewDiagEvents(key));
  const [appVersion, setAppVersion] = useState('');
  const [report, setReport] = useState('');
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle');
  const [copyDetail, setCopyDetail] = useState('');
  const reportRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setEvents(readPreviewDiagEvents(key));
    return subscribePreviewDiagnostics(() => setEvents(readPreviewDiagEvents(key)));
  }, [key]);

  // 版本号在后台取，绝不挡在复制前面：任何一次前置 await 挂起，
  // 在客户机器上都会表现成「复制按钮点了没反应」。
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve()
      .then(() => window.electron?.appInfo?.getVersion?.())
      .then(version => {
        if (!cancelled && version) setAppVersion(version);
      })
      .catch(() => {
        // 拿不到版本号也要让用户能把链路时间线发出来。
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setReport(formatPreviewDiagReport({
      snapshot: readPreviewDiagSnapshot(key),
      environment: {
        capturedAt: new Date().toISOString(),
        appVersion,
        platform: navigator.platform ?? '',
        language: navigator.language,
        screenSize: `${window.screen.width}x${window.screen.height}`,
        userAgent: navigator.userAgent,
      },
    }));
  }, [key, events, appVersion]);

  useEffect(() => {
    if (copyState === 'idle') return undefined;
    const timer = setTimeout(() => setCopyState('idle'), 2400);
    return () => clearTimeout(timer);
  }, [copyState]);

  const handleCopy = useCallback(async () => {
    try {
      const outcome = await copyTextToClipboardDetailed(report);
      setCopyState(outcome.ok ? 'done' : 'failed');
      setCopyDetail(outcome.detail);
    } catch (error) {
      setCopyState('failed');
      setCopyDetail(error instanceof Error ? error.message : String(error));
    }
  }, [report]);

  const handleSelectAll = useCallback(() => {
    const node = reportRef.current;
    if (!node) return;
    node.focus();
    node.select();
  }, []);

  const handleClear = useCallback(() => {
    clearPreviewDiagnostics(key);
    setEvents([]);
  }, [key]);

  return (
    <div
      className="absolute inset-0 z-30 flex justify-end bg-black/25"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="flex h-full w-[min(560px,100%)] flex-col border-l border-border bg-background shadow-2xl"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
          <BugAntIcon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {i18nService.t('libraryPreviewDebugTitle')}
          </span>
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded px-2 text-xs text-secondary transition-colors hover:bg-surface hover:text-foreground"
          >
            <TrashIcon className="h-3.5 w-3.5" />
            {i18nService.t('libraryPreviewDebugClear')}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className={`inline-flex h-7 shrink-0 items-center gap-1 rounded px-2 text-xs transition-colors ${
              copyState === 'failed'
                ? 'bg-red-500/10 text-red-500'
                : 'bg-primary text-white hover:opacity-90'
            }`}
          >
            <CopyIcon state={copyState} />
            {copyState === 'done'
              ? i18nService.t('libraryPreviewDebugCopied')
              : copyState === 'failed'
                ? i18nService.t('libraryPreviewDebugCopyFailed')
                : i18nService.t('libraryPreviewDebugCopy')}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={i18nService.t('libraryPreviewDebugClose')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-secondary transition-colors hover:bg-surface hover:text-foreground"
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>

        <p className="shrink-0 border-b border-border bg-surface px-3 py-2 text-xs leading-5 text-secondary">
          {copyState === 'failed'
            ? `${i18nService.t('diagCopyFailedHint')}${copyDetail ? ` (${copyDetail})` : ''}`
            : i18nService.t('libraryPreviewDebugHint')}
        </p>

        <div className="min-h-0 flex-1 overflow-auto">
          {events.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-secondary">
              {i18nService.t('libraryPreviewDebugEmpty')}
            </div>
          ) : (
            events.map((event, index) => (
              <EventRow key={`${event.offsetMs}-${event.stage}-${index}`} event={event} />
            ))
          )}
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
            className="h-40 w-full resize-none border-0 bg-background px-3 py-2 font-mono text-[10px] leading-4 text-secondary outline-none"
          />
        </div>
      </div>
    </div>
  );
};

export default PreviewDiagnosticsPanel;