import { useVirtualizer } from '@tanstack/react-virtual';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

import { OFFICE_DOC_AUTO_RENDER_MAX_BYTES } from '../../documentFileContent';
import {
  type OfficePreviewZoomControlsConfig,
  useRegisterOfficePreviewZoomControls,
} from '../common/OfficePreviewActionsContext';
import { useOfficePreviewZoom } from '../common/OfficeZoomControls';
import { getExtension } from './excelPreprocess';
import { createSheetFormulaPreview } from './sheetFormulaPreview';
import {
  type CellData,
  clampColumnWidth,
  columnName,
  estimateTextWidth,
  finalizeSheet,
  getColumnWidths,
  materializeRow,
  MAX_COL_WIDTH,
  MIN_COL_WIDTH,
  type SheetData,
} from './sheetPreviewModel';
import { runChunked } from './sheetPreviewParse';
import { parseSheetPreviewInWorker } from './sheetPreviewWorkerClient';

const t = (key: string) => i18nService.t(key);

interface SheetFallbackRendererProps {
  data: ArrayBuffer;
  fileName: string;
  error?: string | null;
}

const ROW_HEIGHT = 28;
const COL_HEADER_HEIGHT = 28;
const ROW_HEADER_WIDTH = 46;
// AUTO_FIT_HEADER_CHAR_WIDTH 随全表 autoFit 一并移除（2026-11-24）。
const CELL_HORIZONTAL_PADDING = 8;
const CELL_VERTICAL_PADDING = 4;
const CELL_LINE_HEIGHT = 18;

export const SheetFallbackRenderer: React.FC<SheetFallbackRendererProps> = ({ data, fileName }) => {
  const [sheets, setSheets] = useState<SheetData[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const parentRef = useRef<HTMLDivElement>(null);
  const { zoomFactor, zoomIn, zoomOut, resetZoom, handleWheelZoom } = useOfficePreviewZoom();
  const zoomControls = useMemo<OfficePreviewZoomControlsConfig | null>(() => {
    if (sheets.length === 0) return null;
    return {
      zoomFactor,
      onZoomOut: zoomOut,
      onZoomIn: zoomIn,
      onResetZoom: resetZoom,
    };
  }, [resetZoom, sheets.length, zoomFactor, zoomIn, zoomOut]);

  useRegisterOfficePreviewZoomControls(zoomControls);

  const handleColumnResize = useCallback((columnIndex: number, width: number) => {
    setSheets(prevSheets => prevSheets.map((sheet, sheetIndex) => {
      if (sheetIndex !== activeSheet) return sheet;
      const colWidths = sheet.colWidths.map((currentWidth, index) => (
        index === columnIndex ? clampColumnWidth(width) : currentWidth
      ));
      return { ...sheet, colWidths };
    }));
  }, [activeSheet]);

  useEffect(() => {
    let cancelled = false;

    const parse = async () => {
      setError(null);
      setSheets([]);
      const parseT0 = performance.now();
      try {
        // 2026-11-27 冻结点实测（第二轮）：>8MB 工作簿的 XLSX.read + 公式缓存
        // 扫描是同步段，物化分块后仍余 9.1s 连续冻结。大文件整条解析链进
        // Worker（sheetPreview.worker），主线程只收成品；Worker 失败回落
        // 主线程分块路径（口径由 sheetPreviewModel 共享）。
        if (data.byteLength > OFFICE_DOC_AUTO_RENDER_MAX_BYTES) {
          try {
            const sheets = await parseSheetPreviewInWorker(data, fileName, t('artifactSpreadsheetFormulaPending'), () => cancelled);
            if (cancelled) return;
            const workerDone = performance.now();
            console.error(`[SheetDiag] parse done (worker) sheets=${sheets.length} totalRows=${sheets.reduce((n, sh) => n + sh.rows.length, 0)} workerMs=${Math.round(workerDone - parseT0)}`);
            setSheets(sheets);
            setActiveSheet(0);
            requestAnimationFrame(() => {
              console.error(`[SheetDiag] first frame after worker commit frameMs=${Math.round(performance.now() - workerDone)}`);
            });
            return;
          } catch (workerError) {
            if (cancelled) return;
            console.error('[SheetDiag] preview worker failed, falling back to chunked main-thread parse:', workerError);
          }
        }
        const XLSX = await import('xlsx');
        const ext = getExtension(fileName);
        const workbook = ext === '.csv' || ext === '.tsv'
          ? XLSX.read(new TextDecoder('utf-8').decode(new Uint8Array(data)), {
              type: 'string',
              FS: ext === '.tsv' ? '\t' : undefined,
            })
          : XLSX.read(new Uint8Array(data), {
              type: 'array',
              cellStyles: true,
              cellFormula: true,
              cellNF: true,
              sheetStubs: true,
            });
        // 公式预览：优先用 XLSX 缓存值；无缓存时按受限求值器算（旧链 sheet/ 的能力，
        // 2026-11-26 合并时回补，新链自创建起就没移植过这里）。
        const getCellDisplay = await createSheetFormulaPreview(workbook, data, XLSX);
        if (cancelled) return;

        // 物化按行分块（runChunked，24ms 预算/块），块间让出主线程。
        const parsed: SheetData[] = [];
        for (const name of workbook.SheetNames) {
          const sheet = workbook.Sheets[name];
          const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
          const colCount = range.e.c - range.s.c + 1;
          const ctx = {
            name,
            sheet: sheet as Record<string, unknown>,
            range,
            colWidths: getColumnWidths(sheet as Record<string, unknown>, range, colCount),
            utils: XLSX.utils,
            getCellDisplay,
            pendingLabel: t('artifactSpreadsheetFormulaPending'),
          };
          const rows: CellData[][] = [];
          let hasPendingFormulas = false;
          const rowIndexes = Array.from({ length: range.e.r - range.s.r + 1 }, (_, i) => range.s.r + i);
          const materialized = await runChunked(rowIndexes, r => {
            const { row, pending } = materializeRow(ctx, r);
            if (pending) hasPendingFormulas = true;
            rows.push(row);
          }, { shouldAbort: () => cancelled });
          if (!materialized || cancelled) return;
          parsed.push(finalizeSheet(ctx, rows, hasPendingFormulas));
        }

        console.error(`[SheetDiag] parse done sheets=${parsed.length} totalRows=${parsed.reduce((n, sh) => n + sh.rows.length, 0)} widths=[${parsed[0]?.colWidths.join(',')}] elapsedMs=${Math.round(performance.now() - parseT0)}`);
        if (!cancelled) {
          setSheets(parsed);
          setActiveSheet(0);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    };

    parse();
    return () => { cancelled = true; };
  }, [data, fileName]);

  const activeSheetData = sheets[activeSheet] || sheets[0] || null;
  // 2026-11-24：切 tab「点了没反应」修因——这两个 useMemo 原来对整个 sheet
  // 全量计算（4,801 行 × 10 列的字符串宽度/换行估算，同步 ~160ms，直接卡在
  // click handler 里）。改为：
  //   - 列宽：全表扫描删掉，autoFit 只对视口可见行做（虚拟项渲染时传入）；
  //     表头宽度仍算（列数级，开销可忽略）。
  //   - 行高：改成稀疏按需——getRowHeight(index) 只在 VirtualRows 渲染虚拟
  //     行时被调用（视口 + overscan ≈ 几十行），全表默认行高兜底。
  // 解析期已做采样自适应（见 parse 里的 autoFitColumnsSampled），这里直接用。
  const autoFitColWidths = activeSheetData?.colWidths ?? [];
  const defaultRowHeightBeforeLayout = scaleSheetSize(ROW_HEIGHT, zoomFactor);
  const visibleRowHeightsRef = useRef<Map<number, number>>(new Map());
  useEffect(() => { visibleRowHeightsRef.current.clear(); }, [activeSheet, zoomFactor]);
  const getRowHeight = useCallback((rowIndex: number): number => {
    const cached = visibleRowHeightsRef.current.get(rowIndex);
    if (cached !== undefined) return cached;
    if (!activeSheetData) return defaultRowHeightBeforeLayout;
    const height = getWrappedRowHeight(activeSheetData.rows[rowIndex], activeSheetData.colWidths, zoomFactor, defaultRowHeightBeforeLayout);
    visibleRowHeightsRef.current.set(rowIndex, height);
    return height;
  }, [activeSheetData, zoomFactor, defaultRowHeightBeforeLayout]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-sm text-red-500">
        {t('artifactDocumentError')}: {error}
      </div>
    );
  }

  if (sheets.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted">
        {t('artifactDocumentLoading')}
      </div>
    );
  }

  const currentSheet = activeSheetData || sheets[0];
  // 渲染期埋点：每次渲染打出当前 active（点击后这行的 active 应立即变化）。
  console.error(`[SheetDiag] render active=${activeSheet} sheet=${currentSheet.name} rows=${currentSheet.rows.length} colWidths[6]=${currentSheet.colWidths[6]}`);
  const defaultRowHeight = scaleSheetSize(ROW_HEIGHT, zoomFactor);
  const colHeaderHeight = scaleSheetSize(COL_HEADER_HEIGHT, zoomFactor);
  const rowHeaderWidth = scaleSheetSize(ROW_HEADER_WIDTH, zoomFactor);
  const totalWidth = rowHeaderWidth + currentSheet.colWidths.reduce((sum, width) => sum + width * zoomFactor, 0);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-white text-[#383a42]">
      <div className="flex shrink-0 items-center gap-2 border-b border-[#e0e0e0] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {sheets.map((sheet, i) => (
            <button
              key={sheet.name}
              onClick={() => {
                // 2026-11-24 调试埋点（SheetDiag）：切 tab 无反应的最终定位。
                // console.error 才会转发进主日志。
                console.error(`[SheetDiag] click tab=${i} activeBefore=${activeSheet}`);
                const t0 = performance.now();
                setActiveSheet(i);
                requestAnimationFrame(() => {
                  console.error(`[SheetDiag] raf after click tab=${i} elapsedMs=${Math.round(performance.now() - t0)} (出现=主线程活着)`);
                });
              }}
              className={`whitespace-nowrap rounded px-2 py-0.5 text-xs transition-colors ${
                i === activeSheet ? 'bg-[#217346]/10 font-medium text-[#217346]' : 'text-[#666] hover:bg-[#f0f2f5] hover:text-[#383a42]'
              }`}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      </div>

      {currentSheet.hasPendingFormulas && (
        <div role="status" className="shrink-0 border-b border-[#e0e0e0] bg-[#f3f4f6] px-3 py-2 text-xs text-[#666]">
          {t('artifactSpreadsheetFormulaNotice')}
        </div>
      )}

      <div ref={parentRef} className="flex-1 overflow-auto" onWheel={handleWheelZoom}>
        <div style={{ width: totalWidth, minWidth: '100%' }}>
          <ColumnHeaders
            colWidths={currentSheet.colWidths}
            colHeaderHeight={colHeaderHeight}
            rowHeaderWidth={rowHeaderWidth}
            zoomFactor={zoomFactor}
            onColumnResize={handleColumnResize}
            onColumnAutoFit={handleColumnResize}
            autoFitColWidths={autoFitColWidths}
          />
          <VirtualRows
            rows={currentSheet.rows}
            parentRef={parentRef}
            colWidths={currentSheet.colWidths}
            getRowHeight={getRowHeight}
            defaultRowHeight={defaultRowHeight}
            identity={currentSheet.name}
            rowHeaderWidth={rowHeaderWidth}
            zoomFactor={zoomFactor}
          />
        </div>
      </div>

      <div className="shrink-0 border-t border-[#e0e0e0] px-3 py-1 text-xs text-[#777]">
        {currentSheet.rows.length.toLocaleString()} {t('artifactRowCount')}
      </div>
    </div>
  );
};

function ColumnHeaders({
  colWidths,
  colHeaderHeight,
  rowHeaderWidth,
  zoomFactor,
  onColumnResize,
  onColumnAutoFit,
  autoFitColWidths,
}: {
  colWidths: number[];
  colHeaderHeight: number;
  rowHeaderWidth: number;
  zoomFactor: number;
  onColumnResize: (columnIndex: number, width: number) => void;
  onColumnAutoFit: (columnIndex: number, width: number) => void;
  autoFitColWidths: number[];
}) {
  return (
    <div className="sticky top-0 z-10 flex border-b border-[#d8d8d8] bg-[#f3f4f6]" style={{ height: colHeaderHeight }}>
      <div className="shrink-0 border-r border-[#d8d8d8]" style={{ width: rowHeaderWidth }} />
      {colWidths.map((colWidth, i) => (
        <div
          key={i}
          className="relative flex shrink-0 items-center justify-center border-r border-[#d8d8d8] text-[11px] font-medium text-[#666]"
          style={{ width: colWidth * zoomFactor, fontSize: 11 * zoomFactor, lineHeight: `${colHeaderHeight}px` }}
        >
          {columnName(i)}
          <div
            role="separator"
            aria-label={`${t('artifactResizeColumn')} ${columnName(i)}`}
            aria-orientation="vertical"
            aria-valuemin={MIN_COL_WIDTH}
            aria-valuemax={MAX_COL_WIDTH}
            aria-valuenow={Math.round(colWidth)}
            tabIndex={0}
            title={t('artifactResizeColumn')}
            className="absolute right-[-4px] top-0 z-10 h-full w-2 cursor-col-resize touch-none select-none hover:bg-[#217346]/20 focus:bg-[#217346]/25 focus:outline-none"
            onPointerDown={event => startColumnResize(event, i, colWidth, zoomFactor, onColumnResize)}
            onDoubleClick={event => {
              event.preventDefault();
              event.stopPropagation();
              onColumnAutoFit(i, autoFitColWidths[i] ?? colWidth);
            }}
            onKeyDown={event => handleColumnResizeKeyDown(event, i, colWidth, onColumnResize)}
          />
        </div>
      ))}
    </div>
  );
}

const VirtualRows: React.FC<{
  rows: CellData[][];
  parentRef: React.RefObject<HTMLDivElement | null>;
  colWidths: number[];
  /** 稀疏行高：仅对已渲染过的可见行有值（2026-11-24 按需计算）。 */
  getRowHeight: (index: number) => number;
  defaultRowHeight: number;
  rowHeaderWidth: number;
  zoomFactor: number;
  /**
   * 数据集标识（sheet 名），掺进行 key（2026-11-24）：切 tab 时行号 key
   * 完全相同（0,1,2…），React 原地复用 DOM 不更新内容——用户视角「点击
   * 没反应」。掺入 identity 后切 sheet 全部行强制重建，内容才会换。
   */
  identity: string;
}> = ({ rows, parentRef, colWidths, getRowHeight, defaultRowHeight, rowHeaderWidth, zoomFactor, identity }) => {
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    // ⚠️ estimateSize 绝不能做逐行真实计算：virtual-core 重建 measurements
    // 时对每个未缓存 index 都调它（for 0..count 全量循环）——挂真实行高
    // 等于每次切 tab 全表重算（2026-11-24 二次踩坑：159ms click violation
    // 第一版修法就是这个错误形态）。固定返回默认行高（O(1)）；真实行高
    // 只在下方虚拟项渲染时按需计算并写回缓存。
    estimateSize: () => defaultRowHeight,
    overscan: 20,
    // ⚠️ getItemKey 必须掺入数据集标识（2026-11-24 三次踩坑定位）：virtual-core
    // 的 measurements/itemSizeCache 按 getItemKey 缓存，默认 key=index —— 切
    // tab 后行数相同、key 相同，虚拟器直接命中旧缓存，getVirtualItems() 返回
    // 的是旧 sheet 的测量结果，React 层怎么改 key 都救不回来（现象：状态切了、
    // 组件重渲了，界面纹丝不动）。掺 identity 后切 sheet 强制全量重建。
    getItemKey: index => `${identity}-${index}`,
  });

  useEffect(() => {
    rowVirtualizer.measure();
  }, [defaultRowHeight, rowVirtualizer]);

  return (
    <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
      {rowVirtualizer.getVirtualItems().map(virtualRow => {
        const row = rows[virtualRow.index];
        const rowHeight = getRowHeight(virtualRow.index);
        return (
          <div
            key={`${identity}-${virtualRow.index}`}
            className="absolute left-0 top-0 flex border-b border-[#e0e0e0]/70 text-xs"
            style={{
              transform: `translateY(${virtualRow.start}px)`,
              height: rowHeight,
              fontSize: 12 * zoomFactor,
            }}
          >
            <div
              className="sticky left-0 z-[1] flex shrink-0 items-center justify-center border-r border-[#d8d8d8] bg-[#f7f7f7] text-[11px] text-[#777]"
              style={{ width: rowHeaderWidth, fontSize: 11 * zoomFactor, lineHeight: `${rowHeight}px` }}
            >
              {virtualRow.index + 1}
            </div>
            {row.map((cell, ci) => {
              if (cell.hidden) return null;
              const colSpan = cell.colSpan || 1;
              const rowSpan = cell.rowSpan || 1;
              return (
                <div
                  key={ci}
                  className="flex shrink-0 items-start overflow-hidden whitespace-normal break-words border-r border-[#e0e0e0]/50 px-2 py-1"
                  style={{
                    width: getSpanWidth(colWidths, ci, colSpan, zoomFactor),
                    height: getSpanHeightByGetter(getRowHeight, virtualRow.index, rowSpan, defaultRowHeight),
                    lineHeight: `${scaleSheetSize(CELL_LINE_HEIGHT, zoomFactor)}px`,
                    paddingLeft: CELL_HORIZONTAL_PADDING * zoomFactor,
                    paddingRight: CELL_HORIZONTAL_PADDING * zoomFactor,
                    paddingTop: CELL_VERTICAL_PADDING * zoomFactor,
                    paddingBottom: CELL_VERTICAL_PADDING * zoomFactor,
                    overflowWrap: 'anywhere',
                    wordBreak: 'break-word',
                    backgroundColor: cell.bgColor || undefined,
                    color: cell.fontColor || (cell.bgColor ? contrastingTextColor(cell.bgColor) : undefined),
                    fontWeight: cell.bold ? 700 : undefined,
                  }}
                  title={cell.formula ? `${cell.v}\n${cell.formula}` : cell.v}
                >
                  {cell.v}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};

function startColumnResize(
  event: React.PointerEvent<HTMLDivElement>,
  columnIndex: number,
  startWidth: number,
  zoomFactor: number,
  onColumnResize: (columnIndex: number, width: number) => void,
) {
  event.preventDefault();
  event.stopPropagation();

  const startX = event.clientX;
  const ownerDocument = event.currentTarget.ownerDocument;
  const previousCursor = ownerDocument.body.style.cursor;
  const previousUserSelect = ownerDocument.body.style.userSelect;
  ownerDocument.body.style.cursor = 'col-resize';
  ownerDocument.body.style.userSelect = 'none';

  const handlePointerMove = (moveEvent: PointerEvent) => {
    onColumnResize(columnIndex, startWidth + (moveEvent.clientX - startX) / zoomFactor);
  };

  const stopResize = () => {
    ownerDocument.removeEventListener('pointermove', handlePointerMove);
    ownerDocument.removeEventListener('pointerup', stopResize);
    ownerDocument.removeEventListener('pointercancel', stopResize);
    ownerDocument.body.style.cursor = previousCursor;
    ownerDocument.body.style.userSelect = previousUserSelect;
  };

  ownerDocument.addEventListener('pointermove', handlePointerMove);
  ownerDocument.addEventListener('pointerup', stopResize);
  ownerDocument.addEventListener('pointercancel', stopResize);
}

function handleColumnResizeKeyDown(
  event: React.KeyboardEvent<HTMLDivElement>,
  columnIndex: number,
  currentWidth: number,
  onColumnResize: (columnIndex: number, width: number) => void,
) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const direction = event.key === 'ArrowRight' ? 1 : -1;
  const step = event.shiftKey ? 20 : 8;
  onColumnResize(columnIndex, currentWidth + direction * step);
}

/** 单行高度（2026-11-24 按需计算版）：只对正在渲染的可见行调用。 */
function getWrappedRowHeight(row: CellData[] | undefined, colWidths: number[], zoomFactor: number, defaultRowHeight: number): number {
  if (!row) return defaultRowHeight;
  const lineHeight = scaleSheetSize(CELL_LINE_HEIGHT, zoomFactor);
  const verticalPadding = Math.round(CELL_VERTICAL_PADDING * 2 * zoomFactor);

  const maxLineCount = row.reduce((lineCount, cell, columnIndex) => {
    if (!cell || cell.hidden || !cell.v) return lineCount;
    const colSpan = cell.colSpan || 1;
    const availableWidth = Math.max(
      1,
      getSpanWidth(colWidths, columnIndex, colSpan, 1) - CELL_HORIZONTAL_PADDING * 2,
    );
    return Math.max(lineCount, estimateWrappedLineCount(cell.v, availableWidth));
  }, 1);

  return Math.max(defaultRowHeight, verticalPadding + lineHeight * maxLineCount);
}

function estimateWrappedLineCount(text: string, availableWidth: number): number {
  return text.split(/\r\n|\r|\n/u).reduce((lineCount, line) => {
    if (line.length === 0) return lineCount + 1;
    return lineCount + Math.max(1, Math.ceil(estimateTextWidth(line) / availableWidth));
  }, 0);
}

function getSpanWidth(colWidths: number[], startColumn: number, colSpan: number, zoomFactor: number): number {
  return colWidths.slice(startColumn, startColumn + colSpan).reduce((sum, width) => sum + width * zoomFactor, 0);
}

function getSpanHeightByGetter(getRowHeight: (index: number) => number, startRow: number, rowSpan: number, defaultRowHeight: number): number {
  let sum = 0;
  for (let i = 0; i < rowSpan; i++) {
    const height = getRowHeight(startRow + i);
    sum += Number.isFinite(height) ? height : defaultRowHeight;
  }
  return sum;
}

function scaleSheetSize(value: number, zoomFactor: number): number {
  return Math.max(1, Math.round(value * zoomFactor));
}

function contrastingTextColor(bgHex: string): string {
  const hex = bgHex.replace('#', '').slice(-6);
  const r = parseInt(hex.substring(0, 2), 16);
  const g = parseInt(hex.substring(2, 4), 16);
  const b = parseInt(hex.substring(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.5 ? '#383a42' : '#ffffff';
}

