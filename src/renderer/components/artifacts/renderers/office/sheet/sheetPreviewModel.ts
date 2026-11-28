// Sheet 只读预览的数据模型与物化纯函数（2026-11-27）。
// 主线程（SheetFallbackRenderer）与解析 Worker（sheetPreview.worker）共用，
// 保证两条路径的列宽/合并/样式口径完全一致。不 import xlsx 运行时——
// utils 由调用方注入（主线程传真 XLSX，Worker 传自己的副本）。

export interface CellData {
  v: string;
  formula?: string;
  pending?: boolean;
  bgColor?: string;
  fontColor?: string;
  bold?: boolean;
  colSpan?: number;
  rowSpan?: number;
  hidden?: boolean;
}

export interface MergeRange {
  sr: number;
  sc: number;
  er: number;
  ec: number;
}

export interface SheetData {
  name: string;
  rows: CellData[][];
  colWidths: number[];
  hasPendingFormulas: boolean;
}

/** 物化所需的 XLSX utils 子集（结构化类型，Worker 无需真模块类型）。 */
export interface PreviewXlsxUtils {
  decode_range: (ref: string) => { s: { r: number; c: number }; e: { r: number; c: number } };
  encode_cell: (cell: { r: number; c: number }) => string;
}

export interface CellDisplay {
  text: string;
  formula?: string;
  pending: boolean;
}

export const MIN_COL_WIDTH = 48;
export const MAX_COL_WIDTH = 2400;
export const AUTO_FIT_PADDING = 24;
/** 列宽采样行数：每 sheet 只看开头这些行。 */
export const SAMPLE_ROWS_FOR_WIDTH = 200;

interface XlsxColumnInfo {
  wpx?: number;
  wch?: number;
  width?: number;
}

export function clampColumnWidth(width: number): number {
  return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(width)));
}

export function columnName(index: number): string {
  let name = '';
  let n = index + 1;
  while (n > 0) {
    const mod = (n - 1) % 26;
    name = String.fromCharCode(65 + mod) + name;
    n = Math.floor((n - mod) / 26);
  }
  return name;
}

export function estimateTextWidth(text: string, fallbackCharWidth = 7): number {
  let width = 0;
  for (const char of text) {
    width += getEstimatedCharacterWidth(char, fallbackCharWidth);
  }
  return width;
}

function getEstimatedCharacterWidth(char: string, fallbackCharWidth: number): number {
  if (/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u.test(char)) return 13;
  if (/[\uff00-\uffef]/u.test(char)) return 12;
  if (/\s/u.test(char)) return 4;
  if (/[A-Z0-9]/u.test(char)) return 8;
  if (/[ilI.,;:|]/u.test(char)) return 4;
  return fallbackCharWidth;
}

function getDefaultColumnWidth(colCount: number): number {
  return Math.max(90, Math.min(180, Math.floor(900 / Math.max(colCount, 1))));
}

function getColumnWidth(column: XlsxColumnInfo, defaultWidth: number): number {
  if (typeof column.wpx === 'number' && Number.isFinite(column.wpx)) {
    return clampColumnWidth(column.wpx);
  }
  const characterWidth = typeof column.wch === 'number' && Number.isFinite(column.wch)
    ? column.wch
    : column.width;
  if (typeof characterWidth === 'number' && Number.isFinite(characterWidth)) {
    return clampColumnWidth(Math.round(characterWidth * 7 + 12));
  }
  return defaultWidth;
}

export function getColumnWidths(sheet: Record<string, unknown>, range: { s: { c: number } }, colCount: number): number[] {
  const defaultWidth = getDefaultColumnWidth(colCount);
  const columns = Array.isArray(sheet['!cols']) ? sheet['!cols'] as Array<XlsxColumnInfo | undefined> : [];
  return Array.from({ length: colCount }, (_, index) => {
    const column = columns[range.s.c + index];
    return column ? getColumnWidth(column, defaultWidth) : defaultWidth;
  });
}

/** 采样版列宽自适应：只扫前 N 行，max(当前列宽, 采样内容宽 + padding)。 */
export function autoFitColumnsSampled(rows: CellData[][], currentWidths: number[]): number[] {
  const sample = rows.slice(0, SAMPLE_ROWS_FOR_WIDTH);
  return currentWidths.map((currentWidth, columnIndex) => {
    const headerWidth = estimateTextWidth(columnName(columnIndex));
    const contentWidth = sample.reduce((maxWidth, row) => {
      const cell = row[columnIndex];
      if (!cell || cell.hidden) return maxWidth;
      return Math.max(maxWidth, estimateTextWidth(cell.v));
    }, headerWidth);
    return clampColumnWidth(Math.max(currentWidth, contentWidth + AUTO_FIT_PADDING));
  });
}

export function applyMerges(rows: CellData[][], merges: MergeRange[]) {
  for (const m of merges) {
    if (rows[m.sr]?.[m.sc]) {
      rows[m.sr][m.sc].colSpan = m.ec - m.sc + 1;
      rows[m.sr][m.sc].rowSpan = m.er - m.sr + 1;
    }
    for (let r = m.sr; r <= m.er; r++) {
      for (let c = m.sc; c <= m.ec; c++) {
        if (r === m.sr && c === m.sc) continue;
        if (rows[r]?.[c]) rows[r][c].hidden = true;
      }
    }
  }
}

/** 单个 sheet 的物化上下文（range/列宽/显示函数由调用方备好）。 */
export interface SheetMaterializeContext {
  name: string;
  sheet: Record<string, unknown>;
  range: { s: { r: number; c: number }; e: { r: number; c: number } };
  colWidths: number[];
  utils: PreviewXlsxUtils;
  getCellDisplay: (sheet: string, address: string) => CellDisplay;
  pendingLabel: string;
}

/** 物化一行（同步）。样式/公式/pending 口径与原主线程实现一致。 */
export function materializeRow(ctx: SheetMaterializeContext, r: number): { row: CellData[]; pending: boolean } {
  const row: CellData[] = [];
  let pending = false;
  for (let c = ctx.range.s.c; c <= ctx.range.e.c; c++) {
    const addr = ctx.utils.encode_cell({ r, c });
    const cell = ctx.sheet[addr] as { s?: { fgColor?: { rgb?: string }; color?: { rgb?: string }; bold?: boolean } } | undefined;
    const display = ctx.getCellDisplay(ctx.name, addr);
    if (display.pending) pending = true;
    const cellData: CellData = {
      v: display.pending ? ctx.pendingLabel : display.text,
      formula: display.formula,
      pending: display.pending,
    };
    const style = cell?.s;
    if (style) {
      if (style.fgColor?.rgb) cellData.bgColor = `#${style.fgColor.rgb}`;
      if (style.color?.rgb) cellData.fontColor = `#${style.color.rgb}`;
      if (style.bold) cellData.bold = true;
    }
    row.push(cellData);
  }
  return { row, pending };
}

/** 物化收尾：采样列宽 + 合并单元格。 */
export function finalizeSheet(ctx: SheetMaterializeContext, rows: CellData[][], hasPendingFormulas: boolean): SheetData {
  const sampledColWidths = rows.length > 0 ? autoFitColumnsSampled(rows, ctx.colWidths) : ctx.colWidths;
  const rawMerges = (ctx.sheet['!merges'] || []) as Array<{ s: { r: number; c: number }; e: { r: number; c: number } }>;
  const merges: MergeRange[] = rawMerges.map(m => ({
    sr: m.s.r - ctx.range.s.r,
    sc: m.s.c - ctx.range.s.c,
    er: m.e.r - ctx.range.s.r,
    ec: m.e.c - ctx.range.s.c,
  }));
  applyMerges(rows, merges);
  return { name: ctx.name, rows, colWidths: sampledColWidths, hasPendingFormulas };
}
