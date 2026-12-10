import { AXIS_TICK_TEXT_RE, parseDisplayNumber } from './widgetBarScaleFix';

/** Signed single-series bars use a shared zero, not a shared bottom edge.
 * Only repair explicit vertical charts with unambiguous category labels, no
 * transforms, stacking, right axis or mixed marks. Never infer data from pixels.
 */
export const SignedBarIssueKind = {
  AxisUncheckable: 'signed-bar-axis-uncheckable',
  CategoryMismatch: 'signed-bar-category-mismatch',
  ZeroMismatch: 'signed-bar-zero-mismatch',
  LabelDetached: 'signed-bar-label-detached',
} as const;

export type SignedBarLayoutIssue = {
  kind: typeof SignedBarIssueKind[keyof typeof SignedBarIssueKind];
  description: string;
  severe: boolean;
};

const TOLERANCE = 2;
const ZERO_MARKER = 'data-signed-bar-zero';
const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;
const num = (tag: string, name: string): number => Number.parseFloat(attr(tag, name) ?? '');
const coord = (value: number): string => String(Number(value.toFixed(6)));
const setAttr = (tag: string, name: string, value: string): string => {
  const re = new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i');
  return re.test(tag) ? tag.replace(re, (_match, before: string, after: string) => before + value + after)
    : tag.replace(/\s*\/?>$/, end => ` ${name}="${value}"${end}`);
};
const normalizeValue = (raw: string): string => raw.replace(/−/g, '-').replace(/^\+/, '').trim();

type Text = { source: string; tag: string; content: string; x: number; y: number };
type Bar = { tag: string; category: string; raw: string; value: number; x: number; y: number; w: number; h: number };
type Tick = { text: Text; value: number; y: number };
type Chart = {
  bars: Bar[];
  categories: Text[];
  labels: Text[];
  ticks: Tick[];
  left: number;
  right: number;
  top: number;
  bottom: number;
};
type Scale = { lo: number; hi: number; yOf: (value: number) => number };

const readChart = (svg: string): Chart | null => {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  if (attr(root, 'data-chart') !== 'bar') return null;
  if (/<(?:g|rect|svg)\b[^>]*\stransform\s*=/i.test(svg)
    || /data-axis\s*=\s*"right"|<(?:circle|path|polyline)\b[^>]*\sdata-y\s*=/i.test(svg)) return null;
  const plot = (attr(root, 'data-plot') ?? '').trim().split(/[\s,]+/).map(Number);
  if (plot.length !== 4 || !plot.every(Number.isFinite)) return null;
  const [left, top, right, bottom] = plot;
  if (right <= left || bottom <= top) return null;
  const bars: Bar[] = [];
  const series = new Set<string>();
  for (const match of svg.matchAll(/<rect\b[^>]*>/gi)) {
    const tag = match[0];
    const category = attr(tag, 'data-x');
    if (category == null) continue;
    const raw = attr(tag, 'data-y');
    const value = raw == null ? null : parseDisplayNumber(raw);
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(name => num(tag, name));
    if (raw == null || value == null || ![x, y, w, h].every(Number.isFinite) || w <= 0 || h < 0) return null;
    bars.push({ tag, category, raw, value, x, y, w, h });
    series.add(attr(tag, 'data-series') ?? '');
  }
  if (bars.length < 2 || !bars.some(bar => bar.value < 0) || series.size !== 1
    || new Set(bars.map(bar => bar.category)).size !== bars.length) return null;
  const texts: Text[] = [];
  for (const match of svg.matchAll(/(<text\b[^>]*>)([^<]*)<\/text>/gi)) {
    const tag = match[1];
    if (attr(tag, 'transform') != null) continue;
    const x = num(tag, 'x');
    const y = num(tag, 'y');
    if (Number.isFinite(x) && Number.isFinite(y)) texts.push({ source: match[0], tag, content: match[2].trim(), x, y });
  }
  const categories: Text[] = [];
  for (const bar of bars) {
    const matches = texts.filter(text => text.content === bar.category && text.y > bottom
      && text.x > left && text.x < right);
    if (matches.length !== 1) return null; // Includes horizontal charts and ambiguous numeric category labels.
    categories.push(matches[0]);
  }
  const sorted = [...categories].sort((a, b) => a.x - b.x);
  if (sorted.some((text, i) => i > 0 && text.x - sorted[i - 1].x < 20)) return null;
  // Numeric value labels are distinct from axes and category labels, even for numeric categories.
  const labels = texts.filter(text => !categories.includes(text) && text.x >= left && text.x <= right
    && text.y >= top - 20 && text.y < Math.min(...categories.map(category => category.y))
    && bars.some(bar => normalizeValue(text.content) === normalizeValue(bar.raw)));
  const gridYs = [...svg.matchAll(/<line\b[^>]*>/gi)].map(match => match[0])
    .filter(tag => attr(tag, ZERO_MARKER) == null && Math.abs(num(tag, 'y1') - num(tag, 'y2')) < 0.1
      && num(tag, 'x1') <= left + TOLERANCE && num(tag, 'x2') >= right - TOLERANCE)
    .map(tag => num(tag, 'y1'));
  const columns = new Map<number, Tick[]>();
  for (const text of texts) {
    if (text.x >= left || !AXIS_TICK_TEXT_RE.test(text.content)) continue;
    const gridY = gridYs.find(y => Math.abs(y - text.y) <= 8);
    const central = /(?:dominant-baseline|alignment-baseline)[=:]\s*"?\s*(?:central|middle)/i.test(text.tag);
    const y = gridY ?? text.y - (central ? 0 : 4.2);
    if (y < top - TOLERANCE || y > bottom + TOLERANCE) continue;
    const column = columns.get(text.x) ?? [];
    column.push({ text, y, value: parseDisplayNumber(text.content)! });
    columns.set(text.x, column);
  }
  const ticks = [...columns.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  ticks.sort((a, b) => a.y - b.y);
  return { bars, categories, labels, ticks, left, right, top, bottom };
};

const readScale = ({ ticks }: Chart): Scale | null => {
  if (ticks.length < 3) return null;
  const first = ticks[0];
  const last = ticks[ticks.length - 1];
  const slope = (last.y - first.y) / (last.value - first.value);
  if (!Number.isFinite(slope) || slope >= 0) return null;
  const yOf = (value: number) => first.y + (value - first.value) * slope;
  if (ticks.some(tick => Math.abs(yOf(tick.value) - tick.y) > TOLERANCE)) return null;
  return { lo: last.value, hi: first.value, yOf };
};

const matchLabels = (chart: Chart): Map<Bar, Text> => {
  const available = new Set(chart.labels);
  const matched = new Map<Bar, Text>();
  chart.bars.forEach((bar, index) => {
    const candidates = [...available].filter(text => normalizeValue(text.content) === normalizeValue(bar.raw));
    candidates.sort((a, b) => Math.abs(a.x - chart.categories[index].x) - Math.abs(b.x - chart.categories[index].x));
    if (candidates[0]) {
      matched.set(bar, candidates[0]);
      available.delete(candidates[0]);
    }
  });
  return matched;
};

export const findSignedBarLayoutIssues = (svg: string): SignedBarLayoutIssue[] => {
  const chart = readChart(svg);
  if (!chart) return [];
  const issues: SignedBarLayoutIssue[] = [];
  const add = (kind: SignedBarLayoutIssue['kind'], description: string) => issues.push({ kind, description, severe: true });
  const scale = readScale(chart);
  if (!scale) add(SignedBarIssueKind.AxisUncheckable, '正负柱状图的刻度无法核对：至少提供三个带符号、线性等比例的刻度，范围覆盖所有数值和 0；不能把无法校验当作正确。');
  const labels = matchLabels(chart);
  chart.bars.forEach((bar, index) => {
    if (Math.abs(bar.x + bar.w / 2 - chart.categories[index].x) > TOLERANCE) {
      add(SignedBarIssueKind.CategoryMismatch, `柱「${bar.category}」未对齐同名横轴类别，按 data-x 匹配类别中心，不能按 SVG 元素顺序错放。`);
    }
    const base = bar.value < 0 ? bar.y : bar.y + bar.h;
    if (scale && (scale.lo > 0 || scale.hi < 0 || Math.abs(base - scale.yOf(0)) > TOLERANCE)) {
      add(SignedBarIssueKind.ZeroMismatch, `柱「${bar.category}」没有从零线起画；正值向上、负值向下，0 值高度必须为 0。`);
    }
    const label = labels.get(bar);
    const endpoint = bar.value < 0 ? bar.y + bar.h : bar.y;
    if (!label || Math.abs(label.x - (bar.x + bar.w / 2)) > 8 || Math.abs(label.y - endpoint) > 24) {
      add(SignedBarIssueKind.LabelDetached, `柱「${bar.category}」的数值标签「${bar.raw}」缺失或错位；放在该柱端点附近并水平居中，0 也须保留标签。`);
    }
  });
  return issues;
};

const rebuildScale = (chart: Chart): Scale | null => {
  const { ticks, bars } = chart;
  if (ticks.length < 3) return null;
  const n = ticks.length - 1;
  const top = ticks[0].y;
  const bottom = ticks[n].y;
  const gap = (bottom - top) / n;
  if (gap <= 0 || ticks.some((tick, i) => Math.abs(tick.y - top - i * gap) > TOLERANCE)) return null;
  const min = Math.min(0, ...bars.map(bar => bar.value));
  const max = Math.max(0, ...bars.map(bar => bar.value));
  const unit = 10 ** Math.floor(Math.log10((max - min) / n));
  for (const multiplier of [1, 2, 2.5, 5, 10, 20, 25, 50]) {
    const step = unit * multiplier;
    const below = Math.ceil(-min / step - 1e-9);
    const above = Math.ceil(max / step - 1e-9);
    if (below + above > n) continue;
    const lo = -below * step;
    const hi = lo + n * step;
    return { lo, hi, yOf: value => bottom - (value - lo) / (hi - lo) * (bottom - top) };
  }
  return null;
};

const repairSvg = (svg: string): { code: string; fixed: number } => {
  const unchanged = { code: svg, fixed: 0 };
  const chart = readChart(svg);
  if (!chart) return unchanged;
  let scale = readScale(chart);
  if (!scale || chart.bars.some(bar => bar.value < scale!.lo || bar.value > scale!.hi) || scale.lo > 0 || scale.hi < 0) {
    scale = rebuildScale(chart);
  }
  if (!scale) return unchanged;
  const zero = scale.yOf(0);
  const labels = matchLabels(chart);
  let code = svg;
  let fixed = 0;
  const replace = (from: string, to: string) => {
    if (from !== to) { code = code.replace(from, () => to); fixed += 1; }
  };
  const additions: string[] = [];
  const valueLabels: string[] = [];
  const usePlus = chart.ticks.some(tick => tick.text.content.startsWith('+'));
  const percent = chart.ticks.every(tick => tick.text.content.endsWith('%'));
  chart.ticks.forEach(tick => {
    const value = scale!.hi - (scale!.hi - scale!.lo) * (tick.y - chart.ticks[0].y) / (chart.ticks[chart.ticks.length - 1].y - chart.ticks[0].y);
    const content = `${usePlus && value > 0 ? '+' : ''}${coord(value)}${percent ? '%' : ''}`;
    replace(tick.text.source, tick.text.tag + content + '</text>');
  });
  const centers = chart.categories.map(text => text.x).sort((a, b) => a - b);
  chart.bars.forEach((bar, index) => {
    const center = chart.categories[index].x;
    const neighbors = centers.filter(x => x !== center).map(x => Math.abs(x - center));
    const width = Math.min(bar.w, Math.min(...neighbors) * 0.75, 2 * (center - chart.left), 2 * (chart.right - center));
    const end = scale!.yOf(bar.value);
    let tag = bar.tag;
    for (const [name, value] of Object.entries({ x: center - width / 2, y: Math.min(zero, end), width, height: Math.abs(end - zero) })) {
      tag = setAttr(tag, name, coord(value));
    }
    replace(bar.tag, tag);
    const old = labels.get(bar);
    // At the lower axis edge put a negative label just inside its bar, away from category text.
    const labelY = bar.value < 0 && end + 18 < chart.categories[index].y - 14 ? end + 18 : end - 8;
    let labelTag = old?.tag ?? '<text font-size="12" fill="var(--viz-text-secondary)">';
    labelTag = setAttr(setAttr(setAttr(labelTag, 'x', coord(center)), 'y', coord(labelY)), 'text-anchor', 'middle');
    // Inline style overrides inherited/class anchor settings without discarding color or font styling.
    const style = (attr(labelTag, 'style') ?? '').replace(/(?:^|;)\s*text-anchor\s*:[^;]*/gi, '');
    labelTag = setAttr(labelTag, 'style', `${style};text-anchor:middle`);
    const label = `${labelTag}${old?.content ?? bar.raw.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`;
    valueLabels.push(label);
    if (old) replace(old.source, label);
    else { additions.push(label); fixed += 1; }
  });
  const zeroTag = `<line ${ZERO_MARKER}="true" x1="${coord(chart.left)}" y1="${coord(zero)}" x2="${coord(chart.right)}" y2="${coord(zero)}" stroke="var(--viz-text-secondary)" stroke-width="1"/>`;
  const existing = new RegExp(`<line\\b[^>]*\\s${ZERO_MARKER}="true"[^>]*>`, 'i').exec(code)?.[0];
  if (existing) replace(existing, zeroTag);
  else {
    const bars = [...code.matchAll(/<rect\b[^>]*\sdata-x="[^"]*"[^>]*\/?>/gi)];
    const lastBar = bars[bars.length - 1];
    if (lastBar?.index != null) {
      const end = lastBar.index + lastBar[0].length;
      code = `${code.slice(0, end)}\n${zeroTag}${code.slice(end)}`;
      fixed += 1;
    }
  }
  // SVG paints in document order. In-bar negative labels must follow the bars.
  for (const label of valueLabels) {
    const index = code.indexOf(label);
    const lastBar = [...code.matchAll(/<rect\b[^>]*\sdata-x="[^"]*"[^>]*>/gi)].pop();
    if (index >= 0 && lastBar?.index != null && index < lastBar.index) {
      code = code.replace(label, '');
      additions.push(label);
      fixed += 1;
    }
  }
  if (additions.length) code = code.replace(/<\/svg>/i, `${additions.join('\n')}\n</svg>`);
  return { code, fixed };
};

export const fixWidgetSignedBarLayout = (widgetCode: string): { code: string; fixed: number } => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, svg => {
    const result = repairSvg(svg);
    fixed += result.fixed;
    return result.code;
  });
  return { code, fixed };
};
