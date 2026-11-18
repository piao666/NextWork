import { useVirtualizer } from '@tanstack/react-virtual';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';

import { CoworkSelectedTextSource } from '../../../../shared/cowork/selectedText';
import {
  type ArtifactSelectedTextContext,
  useArtifactSelectedTextAction,
} from '../artifactSelectedText';

const t = (key: string) => i18nService.t(key);

/**
 * 行数超过它就启用行虚拟化。2026-11-18 生产事故（会话 5c460627）暴露的同一类
 * 问题：11 万行正文逐行 map 出 22 万个 span，创建 + 首次 layout 会把渲染主线程
 * 占住数秒，和 markdown 全量 parse 是同一个病。低于阈值的文件走原样渲染，
 * 不值得为几十行挂虚拟化。
 */
const VIRTUALIZE_LINE_THRESHOLD = 2000;
const ESTIMATED_LINE_HEIGHT = 21;
const VIRTUAL_OVERSCAN = 30;
/**
 * CSV 表格视图的行上限。表格是真实 <tr>/<td> 节点，没法像逐行视图那样虚拟化
 * （表头 sticky + 列宽依赖全表测量），因此只渲染前 N 行并提示；逐行视图仍可
 * 看全量（虚拟化）。同一份 11 万行 CSV 在表格视图下会创建 11 万个 <tr>，
 * 与 markdown 全量 parse 同等级的主线程事故。
 */
const TABLE_VIEW_ROW_LIMIT = 2000;

function useIsDark() {
  const [isDark, setIsDark] = useState(() =>
    document.documentElement.classList.contains('dark')
  );
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'));
    });
    observer.observe(document.documentElement, { attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return isDark;
}

function detectCsv(content: string, fileName?: string): boolean {
  if (fileName?.endsWith('.csv')) return true;
  const lines = content.split('\n').slice(0, 5);
  if (lines.length < 2) return false;
  const commaCount = lines[0].split(',').length;
  return commaCount >= 2 && lines.slice(1).every(l => l.split(',').length === commaCount || l.trim() === '');
}

function parseCsv(content: string): string[][] {
  return content.split('\n')
    .filter(line => line.trim() !== '')
    .map(line => line.split(',').map(cell => cell.trim()));
}

interface TextRendererProps {
  artifact: Artifact;
  selectedTextContext?: ArtifactSelectedTextContext;
}

/**
 * 大文件逐行视图：只渲染视口内的行（含 overscan），行号前缀保持原样。
 * 可选中文本（useArtifactSelectedTextAction 的容器在当前组件上），
 * 虚拟化只影响 DOM 数量，不影响选择。
 */
const VirtualizedLines: React.FC<{
  lines: string[];
  lineNumWidth: number;
  scrollParentRef: React.RefObject<HTMLDivElement | null>;
  textClassName: string;
}> = ({ lines, lineNumWidth, scrollParentRef, textClassName }) => {
  const rowVirtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => ESTIMATED_LINE_HEIGHT,
    overscan: VIRTUAL_OVERSCAN,
  });

  return (
    <pre className={textClassName}>
      <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
        {rowVirtualizer.getVirtualItems().map(virtualRow => (
          <span
            key={virtualRow.index}
            className="flex absolute left-0 top-0 w-full"
            style={{ transform: `translateY(${virtualRow.start}px)`, height: virtualRow.size }}
          >
            <span
              className="select-none text-muted/50 pr-4 text-right inline-block shrink-0"
              style={{ minWidth: `${lineNumWidth + 1}ch` }}
            >
              {virtualRow.index + 1}
            </span>
            <span className="flex-1 whitespace-pre-wrap break-words">{lines[virtualRow.index]}</span>
          </span>
        ))}
      </div>
    </pre>
  );
};

const TextRenderer: React.FC<TextRendererProps> = ({ artifact, selectedTextContext }) => {
  const isDark = useIsDark();
  const [showTable, setShowTable] = useState(false);
  const { actionButton, containerRef, handleMouseUp } = useArtifactSelectedTextAction({
    artifact,
    sourceType: CoworkSelectedTextSource.ArtifactText,
    selectedTextContext: showTable ? undefined : selectedTextContext,
  });

  const isCsv = useMemo(
    () => detectCsv(artifact.content, artifact.fileName),
    [artifact.content, artifact.fileName]
  );

  const csvData = useMemo(
    () => (isCsv && showTable) ? parseCsv(artifact.content) : null,
    [isCsv, showTable, artifact.content]
  );

  // 切分结果缓存住：以前每次 re-render（切会话、主题切换、选中文本……）都要
  // 把整个文本重切一遍，大文件上是纯浪费的主线程时间。
  const lines = useMemo(
    () => (artifact.content ? artifact.content.split('\n') : []),
    [artifact.content]
  );

  if (!artifact.content) {
    return (
      <div className="flex items-center justify-center h-full text-muted text-sm">
        No content
      </div>
    );
  }

  const lineNumWidth = String(lines.length).length;
  const shouldVirtualize = !showTable && lines.length > VIRTUALIZE_LINE_THRESHOLD;
  const textClassName = `text-code font-mono p-4 m-0 whitespace-pre-wrap break-words min-h-full ${
    isDark ? 'bg-[#282c34] text-[#abb2bf]' : 'bg-surface-raised text-[#383a42]'
  }`;
  // 行虚拟化需要滚动容器句柄；把 useArtifactSelectedTextAction 的 ref 转发到
  // 本地 ref，虚拟化组件只读本地 ref，选中逻辑仍拿到同一节点。
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const setContainerRef = (node: HTMLDivElement | null) => {
    scrollRef.current = node;
    (containerRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
  };

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {isCsv && (
        <div className="flex items-center gap-2 px-4 py-1.5 border-b border-border shrink-0">
          <button
            onClick={() => setShowTable(!showTable)}
            className={`px-2 py-0.5 text-xs rounded transition-colors ${
              showTable
                ? 'bg-primary/10 text-primary'
                : 'text-secondary hover:text-foreground hover:bg-surface'
            }`}
          >
            {showTable ? t('artifactTextView') : t('artifactTableView')}
          </button>
        </div>
      )}

      <div
        ref={setContainerRef}
        onMouseUp={handleMouseUp}
        className="relative flex-1 overflow-auto"
      >
        {actionButton}
        {showTable && csvData ? (
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr>
                {csvData[0]?.map((cell, i) => (
                  <th
                    key={i}
                    className={`px-3 py-1.5 text-left font-medium border-b border-border sticky top-0 ${
                      isDark ? 'bg-[#282c34] text-[#abb2bf]' : 'bg-surface-raised text-[#383a42]'
                    }`}
                  >
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {csvData.slice(1, TABLE_VIEW_ROW_LIMIT + 1).map((row, ri) => (
                <tr key={ri} className={ri % 2 === 0 ? '' : (isDark ? 'bg-white/[0.02]' : 'bg-black/[0.02]')}>
                  {row.map((cell, ci) => (
                    <td key={ci} className="px-3 py-1 border-b border-border/50 whitespace-nowrap">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
              {csvData.length - 1 > TABLE_VIEW_ROW_LIMIT && (
                <tr>
                  <td
                    colSpan={csvData[0]?.length ?? 1}
                    className="px-3 py-2 text-center text-muted"
                  >
                    {t('artifactCsvTableTruncated').replace('{shown}', String(TABLE_VIEW_ROW_LIMIT)).replace('{total}', String(csvData.length - 1))}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        ) : shouldVirtualize ? (
          <VirtualizedLines
            lines={lines}
            lineNumWidth={lineNumWidth}
            scrollParentRef={scrollRef}
            textClassName={textClassName}
          />
        ) : (
          <pre className={textClassName}>
            {lines.map((line, i) => (
              <span key={i} className="flex">
                <span className="select-none text-muted/50 pr-4 text-right inline-block" style={{ minWidth: `${lineNumWidth + 1}ch` }}>
                  {i + 1}
                </span>
                <span className="flex-1">{line}{'\n'}</span>
              </span>
            ))}
          </pre>
        )}
      </div>
    </div>
  );
};

export default TextRenderer;
