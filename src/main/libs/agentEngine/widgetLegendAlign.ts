/**
 * 数据图图例：文字与色块垂直居中对齐（2026-11-27「春节出行方式占比」环形图现场）。
 *
 * 现场：图例色块 `<rect y=Y height=12>`，文字按默认字母基线写 `y` 且没写 `dominant-baseline`，
 * 字的视觉中心比色块中心低半个字高，一排图例看上去色块浮在字上方。
 *
 * 做法：色块右侧同一行（与 widgetChartColorFix 认图例的口径一致）的纯文本 `<text>`，
 * 改成 `y = 色块中心`、`dominant-baseline="central"`。只改坐标与基线，不动文字内容。
 *
 * 范围：只处理数据图（根上 data-chart 或有 data-x 元素）；有 transform / dy 的文字不动；
 * 一张图里至少认出 2 组「色块 + 文字」才算图例。只认根坐标系（平移分组已由
 * widgetGroupTranslateFlatten 展开）。
 */

export type LegendAlignResult = {
  code: string;
  /** 被对齐的图例文字个数。 */
  fixed: number;
};

/** 色块最大边长（同 widgetChartColorFix）。 */
const SWATCH_MAX_PX = 16;
/** 折线图例短横线最大长度（同 widgetChartColorFix）。 */
const LEGEND_LINE_MAX_PX = 24;
/** 文字锚点离色块右沿最远多少（同 widgetChartColorFix）。 */
const TEXT_MAX_GAP_PX = 40;
/** 文字 y 与色块中心最多差多少仍算同一行（字母基线比视觉中心低约 0.35 字号）。 */
const TEXT_MAX_DY_PX = 12;
const MIN_LEGEND_ITEMS = 2;
const EPSILON = 0.5;

type Swatch = { right: number; cy: number };

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const styleProp = (tag: string, name: string): string | null => {
  const style = attr(tag, 'style') ?? '';
  return new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(style)?.[1]?.trim() ?? null;
};

const num = (tag: string, name: string): number | null => {
  const raw = attr(tag, name);
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const round = (value: number): number => Math.round(value * 100) / 100;

const isDataElement = (tag: string): boolean => /\sdata-(?:x|y|pct)\s*=/i.test(tag);

const swatchOf = (tag: string): Swatch | null => {
  if (isDataElement(tag) || /\stransform\s*=/i.test(tag)) return null;
  if (/^<rect\b/i.test(tag)) {
    const x = num(tag, 'x') ?? 0;
    const y = num(tag, 'y') ?? 0;
    const w = num(tag, 'width');
    const h = num(tag, 'height');
    if (w == null || h == null || w <= 0 || h <= 0 || w > SWATCH_MAX_PX || h > SWATCH_MAX_PX) return null;
    return { right: x + w, cy: y + h / 2 };
  }
  if (/^<circle\b/i.test(tag)) {
    const cx = num(tag, 'cx') ?? 0;
    const cy = num(tag, 'cy') ?? 0;
    const r = num(tag, 'r');
    if (r == null || r <= 0 || r * 2 > SWATCH_MAX_PX || /stroke-dasharray/i.test(tag)) return null;
    return { right: cx + r, cy };
  }
  const x1 = num(tag, 'x1');
  const y1 = num(tag, 'y1');
  const x2 = num(tag, 'x2');
  const y2 = num(tag, 'y2');
  if (x1 == null || y1 == null || x2 == null || y2 == null) return null;
  if (Math.abs(y1 - y2) > EPSILON || x1 === x2 || Math.abs(x2 - x1) > LEGEND_LINE_MAX_PX) return null;
  return { right: Math.max(x1, x2), cy: y1 };
};

type LegendText = { whole: string; open: string; x: number; y: number };

const textsOf = (svg: string): LegendText[] => {
  const texts: LegendText[] = [];
  for (const match of svg.matchAll(/(<text\b[^>]*>)([^<]*)<\/text>/gi)) {
    const open = match[1];
    if (!match[2].trim() || /\s(?:transform|dy)\s*=/i.test(open)) continue;
    const x = num(open, 'x');
    const y = num(open, 'y');
    if (x == null || y == null) continue;
    texts.push({ whole: match[0], open, x, y });
  }
  return texts;
};

const isCentralBaseline = (open: string): boolean =>
  /^(?:central|middle)$/i.test(styleProp(open, 'dominant-baseline') ?? attr(open, 'dominant-baseline') ?? '');

/** 改写开标签的 y 与 dominant-baseline（style 里写了基线的一并改）。 */
const alignOpenTag = (open: string, cy: number): string => {
  let next = open.replace(/(\sy\s*=\s*")[^"]*(")/i, `$1${round(cy)}$2`);
  next = next.replace(/(\sstyle\s*=\s*"[^"]*?)(dominant-baseline\s*:\s*)[^;"]+/i, '$1$2central');
  if (/\sdominant-baseline\s*=/i.test(next)) {
    return next.replace(/(\sdominant-baseline\s*=\s*")[^"]*(")/i, '$1central$2');
  }
  return styleProp(next, 'dominant-baseline') != null ? next : next.replace(/\s*>$/, ' dominant-baseline="central">');
};

const alignSvg = (svg: string): { svg: string; fixed: number } => {
  const dataChart = /<svg\b[^>]*\sdata-chart\s*=/i.test(svg) || /\sdata-x\s*=/i.test(svg);
  if (!dataChart) return { svg, fixed: 0 };
  const body = svg.replace(/<defs\b[\s\S]*?<\/defs>/gi, '');
  const swatches = [...body.matchAll(/<(?:rect|circle|line)\b[^>]*>/gi)]
    .map(match => swatchOf(match[0]))
    .filter((swatch): swatch is Swatch => swatch != null);
  const texts = textsOf(body);
  const pairs = new Map<LegendText, Swatch>();
  for (const swatch of swatches) {
    const label = texts
      .filter(text => text.x >= swatch.right && text.x - swatch.right <= TEXT_MAX_GAP_PX
        && Math.abs(text.y - swatch.cy) <= TEXT_MAX_DY_PX && !pairs.has(text))
      .sort((a, b) => (a.x - swatch.right) - (b.x - swatch.right))[0];
    if (label) pairs.set(label, swatch);
  }
  if (pairs.size < MIN_LEGEND_ITEMS) return { svg, fixed: 0 };
  let next = svg;
  let fixed = 0;
  for (const [text, swatch] of pairs) {
    if (isCentralBaseline(text.open) && Math.abs(text.y - swatch.cy) < EPSILON) continue;
    const aligned = text.whole.replace(text.open, alignOpenTag(text.open, swatch.cy));
    if (aligned === text.whole) continue;
    next = next.replace(text.whole, aligned);
    fixed += 1;
  }
  return { svg: next, fixed };
};

export const alignWidgetLegends = (widgetCode: string): LegendAlignResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = alignSvg(svg);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
