/**
 * Cell formatting for the shared xlsx snapshot.
 *
 * SheetJS 0.18.5 (the npm build we ship) only copies a cell's *fill* onto
 * `cell.s` and drops the cellXfs index itself, so font name / size / bold /
 * italic / underline / strike / color, alignment and borders never reach the
 * shared page. This module reads the `s` attribute of every `<c>` straight
 * from the worksheet XML and turns the referenced cellXfs record — resolved by
 * the same XlsxStyles the in-app editor uses — into inline CSS.
 */
import type { NormalizedStyle, XlsxStyles } from '../../../services/office/sheet/xlsxStyles';

/** Font size, in px, the snapshot grid uses for the workbook's default font. */
export const SHEET_SNAPSHOT_BASE_FONT_PX = 13;

const DEFAULT_FONT_SIZE_PT = 11;

// Office fonts the share page's viewer may not have installed (macOS, Linux,
// phones), followed by the platform faces that look the same.
const FONT_FALLBACKS: Record<string, string[]> = {
  '宋体': ['SimSun', 'Songti SC', 'STSong', 'serif'],
  simsun: ['SimSun', 'Songti SC', 'STSong', 'serif'],
  '新宋体': ['NSimSun', 'SimSun', 'Songti SC', 'serif'],
  nsimsun: ['NSimSun', 'SimSun', 'Songti SC', 'serif'],
  '黑体': ['SimHei', 'Heiti SC', 'STHeiti', 'sans-serif'],
  simhei: ['SimHei', 'Heiti SC', 'STHeiti', 'sans-serif'],
  '微软雅黑': ['Microsoft YaHei', 'PingFang SC', 'sans-serif'],
  'microsoft yahei': ['Microsoft YaHei', 'PingFang SC', 'sans-serif'],
  '楷体': ['KaiTi', 'STKaiti', 'Kaiti SC', 'serif'],
  kaiti: ['KaiTi', 'STKaiti', 'Kaiti SC', 'serif'],
  '仿宋': ['FangSong', 'STFangsong', 'serif'],
  fangsong: ['FangSong', 'STFangsong', 'serif'],
  '等线': ['DengXian', 'PingFang SC', 'sans-serif'],
  dengxian: ['DengXian', 'PingFang SC', 'sans-serif'],
};

const BORDER_CSS: Record<string, string> = {
  thin: '1px solid',
  hair: '1px solid',
  dotted: '1px dotted',
  dashed: '1px dashed',
  dashDot: '1px dashed',
  dashDotDot: '1px dashed',
  slantDashDot: '2px dashed',
  medium: '2px solid',
  mediumDashed: '2px dashed',
  mediumDashDot: '2px dashed',
  mediumDashDotDot: '2px dashed',
  thick: '3px solid',
  double: '3px double',
};

const TEXT_ALIGN: Record<string, string> = {
  left: 'left',
  center: 'center',
  right: 'right',
  justify: 'justify',
  distributed: 'justify',
};

const VERTICAL_ALIGN: Record<string, string> = { top: 'top', center: 'middle', bottom: 'bottom' };

const HEX_COLOR_RE = /^#[\da-f]{6}$/i;

function columnIndexFromLetters(letters: string): number {
  let index = 0;
  for (const char of letters.toUpperCase()) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

function columnLetters(index: number): string {
  let letters = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

function attribute(attributes: string, name: string): string | undefined {
  return attributes.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`))?.[1];
}

/**
 * `A1`-style address -> cellXfs index for every `<c>` carrying an `s`
 * attribute. Cells without `r` take the next column / row, as Excel does.
 */
export function sheetCellStyleIndexes(sheetXml: string): Map<string, number> {
  const indexes = new Map<string, number>();
  const sheetData = sheetXml.match(/<(?:[\w.-]+:)?sheetData\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?sheetData\s*>/);
  if (!sheetData) return indexes;
  let row = 0;
  let column = -1;
  for (const match of sheetData[1].matchAll(/<(?:[\w.-]+:)?(row|c)\b([^>]*?)\/?>/g)) {
    const [, tag, attributes] = match;
    const reference = attribute(attributes, 'r');
    if (tag === 'row') {
      const rowNumber = Number(reference);
      row = Number.isInteger(rowNumber) && rowNumber > 0 ? rowNumber : row + 1;
      column = -1;
      continue;
    }
    const address = reference?.match(/^\$?([A-Za-z]{1,3})\$?(\d+)$/);
    if (address) {
      column = columnIndexFromLetters(address[1]);
      row = Number(address[2]);
    } else {
      column += 1;
    }
    const styleIndex = Number(attribute(attributes, 's'));
    if (row > 0 && Number.isInteger(styleIndex) && styleIndex > 0) {
      indexes.set(`${columnLetters(column)}${row}`, styleIndex);
    }
  }
  return indexes;
}

function cleanFontName(name: string | undefined): string | undefined {
  // Keep it a plain family name: no quotes, separators or markup can escape
  // the `'…'` it is wrapped in.
  const cleaned = name?.replace(/[\u0000-\u001f"'`\\;:{}<>()[\]]/g, '').trim();
  return cleaned || undefined;
}

/** CSS `font-family` value for an Excel font name, with platform look-alikes. */
export function sheetFontFamilyCss(name: string | undefined): string | undefined {
  const family = cleanFontName(name);
  if (!family) return undefined;
  const fallbacks = FONT_FALLBACKS[family.toLowerCase()] ?? FONT_FALLBACKS[family] ?? ['sans-serif'];
  const names = [family, ...fallbacks.filter(item => item.toLowerCase() !== family.toLowerCase())];
  return names.map(item => (/^(?:serif|sans-serif|monospace)$/.test(item) ? item : `'${item}'`)).join(',');
}

function borderCss(side: { style: string; color?: string } | undefined): string | undefined {
  if (!side) return undefined;
  const line = BORDER_CSS[side.style];
  if (!line) return undefined;
  const color = side.color && HEX_COLOR_RE.test(side.color) ? side.color : '#000000';
  return `${line} ${color}`;
}

/**
 * Inline CSS for one normalized cell style. Font properties that match the
 * workbook's default font are left out: the grid already draws those.
 */
export function cellStyleCss(style: NormalizedStyle, base: NormalizedStyle['font']): string {
  const parts: string[] = [];
  const { font } = style;

  if (font.name && cleanFontName(font.name) !== cleanFontName(base.name)) {
    const family = sheetFontFamilyCss(font.name);
    if (family) parts.push(`font-family:${family}`);
  }
  const baseSize = base.size ?? DEFAULT_FONT_SIZE_PT;
  if (font.size && font.size !== baseSize) {
    const px = Math.round((SHEET_SNAPSHOT_BASE_FONT_PX * font.size / baseSize) * 10) / 10;
    parts.push(`font-size:${px}px`);
  }
  // Always explicit, so neither bold nor normal is decided by page CSS.
  parts.push(`font-weight:${font.bold ? 'bold' : 'normal'}`);
  if (font.italic) parts.push('font-style:italic');
  const decorations = [font.underline ? 'underline' : '', font.strike ? 'line-through' : ''].filter(Boolean);
  if (decorations.length) {
    parts.push(`text-decoration:${decorations.join(' ')}${font.underline === 'double' ? ' double' : ''}`);
  }
  if (font.color && HEX_COLOR_RE.test(font.color) && font.color !== base.color) {
    parts.push(`color:${font.color}`);
  }
  if (style.fill && HEX_COLOR_RE.test(style.fill)) parts.push(`background-color:${style.fill}`);

  const horizontal = style.alignment.horizontal && TEXT_ALIGN[style.alignment.horizontal];
  if (horizontal) parts.push(`text-align:${horizontal}`);
  const vertical = style.alignment.vertical && VERTICAL_ALIGN[style.alignment.vertical];
  if (vertical) parts.push(`vertical-align:${vertical}`);

  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const css = borderCss(style.border[side]);
    if (css) parts.push(`border-${side}:${css}`);
  }

  // `font-weight:normal` alone means the cell is plain; nothing to emit.
  if (parts.length === 1 && parts[0] === 'font-weight:normal') return '';
  return parts.join(';');
}

export interface SheetCellCss {
  /** Address (`A1`) -> inline CSS, only for cells whose style shows. */
  cells: Map<string, string>;
}

/**
 * Resolves cellXfs indexes to inline CSS, caching per index: a sheet usually
 * has thousands of cells but only a handful of distinct formats.
 */
export function createSheetCellCssResolver(styles: XlsxStyles): {
  baseFontFamily: string | undefined;
  sheetCss: (sheetXml: string) => SheetCellCss;
} {
  const base = styles.normalized(0).font;
  const cache = new Map<number, string>();
  const cssFor = (xfIndex: number): string => {
    let css = cache.get(xfIndex);
    if (css === undefined) {
      css = xfIndex < styles.xfCount ? cellStyleCss(styles.normalized(xfIndex), base) : '';
      cache.set(xfIndex, css);
    }
    return css;
  };
  return {
    baseFontFamily: sheetFontFamilyCss(base.name),
    sheetCss(sheetXml) {
      const cells = new Map<string, string>();
      for (const [address, xfIndex] of sheetCellStyleIndexes(sheetXml)) {
        const css = cssFor(xfIndex);
        if (css) cells.set(address, css);
      }
      return { cells };
    },
  };
}
