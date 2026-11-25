import { parseDisplayNumber } from './widgetBarScaleFix';

/**
 * 出图后程序校正双轴图（柱线组合）的两侧刻度与数据位置（2026-11-25）。
 *
 * 现场三张「1-4月客单价与订单量双轴图」（客单价柱挂右轴、订单量折线挂左轴），模型每次都把
 * 两轴画成不同档数：
 *   - 第一张：网格 5 条（4 区间），右轴 90…70 写满，左轴只写 160/140/120/100（3 区间）、底线空着，
 *     折线按「100–160 占满绘图区」算点位，「120万单」对到左轴约 107；
 *   - cv_3644：网格 6 条，右轴 90…70 只占上面 5 条，左轴 160…100 写了 7 档、最后一档落到 x 轴
 *     标签下面，四根柱全按另一套比例尺画；
 *   - cv_2e92：网格 7 条，左轴写满，右轴 90…70 只占上面 5 条，柱一直画到底线，柱顶都高约 2 元。
 * widgetAxisScale 能查出来，但出图模型关思考修一次改不对（severe 5→6、10→8）。
 * 两轴比例尺是纯算术，和柱高校正（widgetBarScaleFix）一样由程序直接改：
 *
 *   1. 网格线（横跨绘图区的水平线）位置不动，它们就是两轴共同的档位：n+1 条、等距；
 *   2. 每一侧：已有刻度若落在网格线上且是等差数列，**沿用并补齐**到全部网格线
 *      （90/85/80/75/70 → 补 65/60）；补齐后装不下该侧数据，或刻度不成等差，
 *      按档数取整齐步长（1 / 2 / 2.5 / 5 × 10ⁿ）重写；不在网格线上的多余刻度文字删掉；
 *   3. 每个系列按**自己所属一侧**的刻度重算：柱 `y` / `height`、点 `cy`，串起这些点的折线顶点、
 *      柱顶 / 点旁的数值标签（文字与 data-y 完全相同的那个）跟着平移。
 *
 * 判据收得很窄，任何一条不满足就原样返回：
 *   - 有元素标了 `data-axis="right"`（不是双轴图交给 widgetBarScaleFix / 校验）；
 *   - 分组 / 数据元素没有 translate / scale / matrix；
 *   - 至少 3 条等距网格线，数据柱底边都在最底那条线上；
 *   - 两侧各至少有一列纯数字刻度文字（不凭空造坐标轴）。
 */

export type DualAxisFixResult = {
  code: string;
  /** 被改动的刻度标签、柱、数据点个数（跟随平移的标签、折线顶点不计）。 */
  fixed: number;
};

type Side = 'left' | 'right';
type Edit = { start: number; end: number; text: string };
type El = { tag: string; start: number; end: number };
type TextEl = El & { x: number; y: number; anchorY: number; content: string };
type DataEl = El & {
  kind: 'bar' | 'point';
  side: Side;
  series: string;
  raw: string;
  value: number;
  /** 柱：x / 宽 / 顶；点：cx / cy。 */
  x: number;
  w: number;
  y: number;
};

const GRID_TOLERANCE_PX = 1.5;
/** 刻度文字锚点（字形中心）与网格线的最大偏差。 */
const TICK_ON_GRID_PX = 5;
/** 数值标签与所属数据元素的最大距离。 */
const LABEL_MAX_DISTANCE_PX = 40;
const MIN_GRID_LINES = 3;
const DEFAULT_FONT_SIZE = 12;
const DEFAULT_BASELINE_SHIFT_EM = 0.35;
const TICK_TEXT_RE = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const numAttr = (tag: string, name: string): number | null => {
  const raw = attr(tag, name);
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const styleValue = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*([^;]+)`, 'i').exec(attr(tag, 'style') ?? '')?.[1]?.trim() ?? null;

const formatCoord = (value: number): string => String(Math.round(value * 10) / 10);

const setNumAttr = (tag: string, name: string, value: number): string =>
  tag.replace(new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i'), `$1${formatCoord(value)}$2`);

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** 整齐步长：≥ raw 的最小 {1, 2, 2.5, 5} × 10ⁿ。 */
const niceStepAtLeast = (raw: number): number => {
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  for (const factor of [1, 2, 2.5, 5, 10]) {
    if (factor * magnitude >= raw * (1 - 1e-9)) return factor * magnitude;
  }
  return 10 * magnitude;
};

const nextNiceStep = (step: number): number => niceStepAtLeast(step * 1.0001);

const formatTickValue = (value: number, percent: boolean): string =>
  `${Number.parseFloat(value.toFixed(6))}${percent ? '%' : ''}`;

/** 默认基线的文字，字形中心比 y 高约 0.35em；central / middle 就是 y。 */
const textAnchorY = (tag: string, y: number): number => {
  const baseline = attr(tag, 'dominant-baseline') ?? styleValue(tag, 'dominant-baseline') ?? '';
  if (/central|middle/i.test(baseline)) return y;
  const fontSize = Number.parseFloat(attr(tag, 'font-size') ?? styleValue(tag, 'font-size') ?? '') || DEFAULT_FONT_SIZE;
  return y - fontSize * DEFAULT_BASELINE_SHIFT_EM;
};

const parseTexts = (svg: string): TextEl[] => {
  const texts: TextEl[] = [];
  for (const match of svg.matchAll(/(<text\b[^>]*>)([\s\S]*?)<\/text>/gi)) {
    const tag = match[1];
    if (attr(tag, 'transform') != null) continue;
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    if (x == null || y == null) continue;
    const start = match.index ?? 0;
    texts.push({
      tag,
      start,
      end: start + match[0].length,
      x,
      y,
      anchorY: textAnchorY(tag, y),
      content: match[2].replace(/<[^>]*>/g, '').trim(),
    });
  }
  return texts;
};

const parseDataElements = (svg: string): DataEl[] | null => {
  const elements: DataEl[] = [];
  for (const match of svg.matchAll(/<(rect|circle)\b[^>]*>/gi)) {
    const tag = match[0];
    const raw = attr(tag, 'data-y');
    if (attr(tag, 'data-x') == null || raw == null) continue;
    if (/stroke-dasharray/i.test(tag)) continue;
    if (attr(tag, 'transform') != null) return null;
    const value = parseDisplayNumber(raw);
    if (value == null) return null;
    const start = match.index ?? 0;
    const side: Side = attr(tag, 'data-axis')?.toLowerCase() === 'right' ? 'right' : 'left';
    const base = { tag, start, end: start + tag.length, side, raw: raw.trim(), value, series: attr(tag, 'data-series') ?? '' };
    if (match[1].toLowerCase() === 'rect') {
      const x = numAttr(tag, 'x');
      const y = numAttr(tag, 'y');
      const w = numAttr(tag, 'width');
      const h = numAttr(tag, 'height');
      if (x == null || y == null || w == null || h == null) return null;
      elements.push({ ...base, kind: 'bar', x, w, y });
    } else {
      const cx = numAttr(tag, 'cx');
      const cy = numAttr(tag, 'cy');
      if (cx == null || cy == null) return null;
      elements.push({ ...base, kind: 'point', x: cx, w: 0, y: cy });
    }
  }
  // 同一系列只要有一个元素标了右轴，整个系列都算右轴。
  const rightSeries = new Set(elements.filter(e => e.side === 'right' && e.series).map(e => e.series));
  return elements.map(e => (e.series && rightSeries.has(e.series) ? { ...e, side: 'right' as const } : e));
};

/** 横跨绘图区的水平线（网格线 / x 轴），按 y 去重排序（从上到下）。 */
const findGridYs = (svg: string, plotLeft: number, plotRight: number): number[] => {
  const ys: number[] = [];
  const span = plotRight - plotLeft;
  for (const match of svg.matchAll(/<line\b[^>]*>/gi)) {
    const tag = match[0];
    const x1 = numAttr(tag, 'x1');
    const x2 = numAttr(tag, 'x2');
    const y1 = numAttr(tag, 'y1');
    const y2 = numAttr(tag, 'y2');
    if (x1 == null || x2 == null || y1 == null || y2 == null || Math.abs(y1 - y2) > 0.5) continue;
    const left = Math.min(x1, x2);
    const right = Math.max(x1, x2);
    if (right - left < span * 0.6 || left > plotLeft + span * 0.2 || right < plotRight - span * 0.2) continue;
    if (!ys.some(y => Math.abs(y - y1) <= GRID_TOLERANCE_PX)) ys.push(y1);
  }
  return ys.sort((a, b) => a - b);
};

const plotBounds = (svg: string, elements: DataEl[]): { left: number; right: number } => {
  const rootTag = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const plot = (attr(rootTag, 'data-plot') ?? '').trim().split(/[\s,]+/).map(Number);
  if (plot.length === 4 && plot.every(Number.isFinite) && plot[2] > plot[0]) return { left: plot[0], right: plot[2] };
  return { left: Math.min(...elements.map(e => e.x)), right: Math.max(...elements.map(e => e.x + e.w)) };
};

type AxisColumn = {
  /** 该列全部纯数字文字（含不在网格线上的）。 */
  texts: TextEl[];
  /** 网格线序号（0 = 最底一条）→ 落在该线上的刻度文字。 */
  onGrid: Map<number, TextEl>;
};

/** 该侧刻度列：绘图区外侧同一 x 的纯数字文字，取落在网格线上最多的一列。 */
const findAxisColumn = (
  texts: TextEl[],
  side: Side,
  plotLeft: number,
  plotRight: number,
  gridFromBottom: number[],
): AxisColumn | null => {
  const columns = new Map<number, TextEl[]>();
  for (const text of texts) {
    if (!TICK_TEXT_RE.test(text.content)) continue;
    if (side === 'left' ? text.x >= plotLeft : text.x <= plotRight) continue;
    const key = Math.round(text.x);
    columns.set(key, [...(columns.get(key) ?? []), text]);
  }
  let best: AxisColumn | null = null;
  for (const column of columns.values()) {
    const onGrid = new Map<number, TextEl>();
    for (const text of column) {
      const index = gridFromBottom.findIndex(y => Math.abs(y - text.anchorY) <= TICK_ON_GRID_PX);
      if (index >= 0 && !onGrid.has(index)) onGrid.set(index, text);
    }
    if (onGrid.size === 0) continue;
    if (!best || onGrid.size > best.onGrid.size) best = { texts: column, onGrid };
  }
  return best;
};

type Scale = { lo: number; step: number };

/** 已有刻度是等差数列（按网格序号）且补齐后装得下数据：沿用；否则返回 null。 */
const extendExisting = (column: AxisColumn, n: number, min: number, max: number, hasBars: boolean): Scale | null => {
  const entries = [...column.onGrid.entries()].map(([i, text]) => ({ i, v: Number.parseFloat(text.content.replace(/[,%]/g, '')) }));
  if (entries.length < 2) return null;
  entries.sort((a, b) => a.i - b.i);
  const step = (entries[1].v - entries[0].v) / (entries[1].i - entries[0].i);
  if (!(step > 0)) return null;
  const lo = entries[0].v - entries[0].i * step;
  const eps = step * 1e-6;
  if (entries.some(e => Math.abs(lo + e.i * step - e.v) > eps)) return null;
  if (min < lo - eps || max > lo + n * step + eps) return null;
  // 柱的起点必须低于最小柱值，否则最小那根柱高为 0。
  if (hasBars && lo >= min - eps) return null;
  return { lo, step };
};

/** 按档数取整齐步长重建：起点取步长整数倍，装下 [min, max]。 */
const rebuildScale = (n: number, min: number, max: number, hasBars: boolean): Scale => {
  const floorTo = (value: number, step: number) => Math.floor(value / step + 1e-9) * step;
  // 柱从 0 起最直观：数据最小值不到最大值一半时直接从 0 起。
  if (hasBars && min >= 0 && min < max * 0.5) {
    return { lo: 0, step: niceStepAtLeast(max / n) };
  }
  // 柱不从 0 起时，起点再往下留出数据跨度的一半，最小那根柱也有看得见的高度。
  const floor = hasBars ? min - Math.max((max - min) * 0.5, Math.abs(max) * 0.02) : min;
  let step = niceStepAtLeast(Math.max(max - floor, Math.abs(max) * 0.1, 1e-9) / n);
  for (let guard = 0; guard < 20; guard += 1) {
    const lo = floorTo(floor, step);
    if (lo + n * step >= max - step * 1e-6) return { lo, step };
    step = nextNiceStep(step);
  }
  return { lo: floorTo(floor, step), step };
};

/** 折线顶点：polyline points / 只含绝对 M、L 的 path d。 */
const rewriteLineVertices = (tag: string, moves: Array<{ x: number; fromY: number; toY: number }>): string | null => {
  const isPolyline = /^<polyline\b/i.test(tag);
  const name = isPolyline ? 'points' : 'd';
  const raw = attr(tag, name);
  if (!raw) return null;
  if (!isPolyline && !/^[\sML\d.,\-]+$/.test(raw)) return null;
  let changed = false;
  const next = raw.replace(/(-?\d*\.?\d+)([\s,]+)(-?\d*\.?\d+)/g, (whole, xs: string, sep: string, ys: string) => {
    const x = Number(xs);
    const y = Number(ys);
    const move = moves.find(m => Math.abs(m.x - x) < 1 && Math.abs(m.fromY - y) < 1);
    if (!move) return whole;
    changed = true;
    return `${xs}${sep}${formatCoord(move.toY)}`;
  });
  return changed ? tag.replace(new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i'), `$1${next}$2`) : null;
};

const fixDualAxisSvg = (svg: string): { svg: string; fixed: number } => {
  const unchanged = { svg, fixed: 0 };
  if (!/\sdata-axis\s*=\s*"right"/i.test(svg)) return unchanged;
  if (/<(?:g|rect|circle|polyline|path|line)\b[^>]*\stransform\s*=\s*"[^"]*(?:translate|scale|matrix)/i.test(svg)) return unchanged;
  const elements = parseDataElements(svg);
  if (!elements || elements.length === 0) return unchanged;
  if (!elements.some(e => e.side === 'right') || !elements.some(e => e.side === 'left')) return unchanged;

  const { left, right } = plotBounds(svg, elements);
  const gridTopDown = findGridYs(svg, left, right);
  if (gridTopDown.length < MIN_GRID_LINES) return unchanged;
  const gaps = gridTopDown.slice(1).map((y, i) => y - gridTopDown[i]);
  const gap = median(gaps);
  if (!(gap > 0) || gaps.some(g => Math.abs(g - gap) > GRID_TOLERANCE_PX)) return unchanged;
  const baseline = gridTopDown[gridTopDown.length - 1];
  const top = gridTopDown[0];
  const gridFromBottom = [...gridTopDown].reverse();
  const n = gridTopDown.length - 1;
  const bars = elements.filter(e => e.kind === 'bar');
  if (bars.some(bar => Math.abs(bar.y + numAttr(bar.tag, 'height')! - baseline) > GRID_TOLERANCE_PX)) return unchanged;

  const texts = parseTexts(svg);
  const edits: Edit[] = [];
  let fixed = 0;
  const moved = new Map<DataEl, number>();

  for (const side of ['left', 'right'] as const) {
    const own = elements.filter(e => e.side === side);
    const column = findAxisColumn(texts, side, left, right, gridFromBottom);
    if (!column) return unchanged;
    const values = own.map(e => e.value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const hasBars = own.some(e => e.kind === 'bar');
    const scale = extendExisting(column, n, min, max, hasBars) ?? rebuildScale(n, min, max, hasBars);
    const percent = column.texts.some(text => text.content.endsWith('%'));

    // 刻度：网格线上的改字，空着的照模板补（从上到下，与常见写法顺序一致），不在网格线上的删掉。
    const [templateIndex, template] = [...column.onGrid.entries()][0];
    const offset = template.y - gridFromBottom[templateIndex];
    const inserts: string[] = [];
    for (let i = n; i >= 0; i -= 1) {
      const label = formatTickValue(scale.lo + i * scale.step, percent);
      const existing = column.onGrid.get(i);
      if (existing) {
        if (existing.content !== label) {
          const element = svg.slice(existing.start, existing.end);
          edits.push({ start: existing.start, end: existing.end, text: element.replace(/>([^<]*)<\/text>$/i, `>${label}</text>`) });
          fixed += 1;
        }
        continue;
      }
      inserts.push(`${setNumAttr(template.tag, 'y', gridFromBottom[i] + offset)}${label}</text>`);
      fixed += 1;
    }
    const onGridTexts = new Set(column.onGrid.values());
    for (const text of column.texts) {
      if (onGridTexts.has(text)) continue;
      edits.push({ start: text.start, end: text.end, text: '' });
      fixed += 1;
    }
    if (inserts.length > 0) {
      const anchor = Math.max(...[...onGridTexts].map(text => text.end));
      edits.push({ start: anchor, end: anchor, text: inserts.map(insert => `\n${insert}`).join('') });
    }

    const yOf = (value: number) => baseline - ((value - scale.lo) / (n * scale.step)) * (baseline - top);
    for (const element of own) {
      const newY = yOf(element.value);
      if (Math.abs(newY - element.y) < 0.5) continue;
      moved.set(element, newY);
      const tag = element.kind === 'bar'
        ? setNumAttr(setNumAttr(element.tag, 'y', newY), 'height', baseline - newY)
        : setNumAttr(element.tag, 'cy', newY);
      edits.push({ start: element.start, end: element.end, text: tag });
      fixed += 1;
    }
  }
  if (fixed === 0) return unchanged;

  // 数值标签：文字与 data-y 完全相同、离元素旧位置最近的那个，跟着平移。
  const tickTexts = new Set(edits.map(edit => edit.start));
  for (const [element, newY] of moved) {
    const anchorX = element.kind === 'bar' ? element.x + element.w / 2 : element.x;
    const label = texts
      .filter(text => !tickTexts.has(text.start) && text.content === element.raw)
      .map(text => ({ text, distance: Math.hypot(text.x - anchorX, text.anchorY - element.y) }))
      .filter(entry => entry.distance <= LABEL_MAX_DISTANCE_PX + element.w / 2)
      .sort((a, b) => a.distance - b.distance)[0]?.text;
    if (!label) continue;
    edits.push({ start: label.start, end: label.start + label.tag.length, text: setNumAttr(label.tag, 'y', label.y + newY - element.y) });
  }

  // 折线顶点：落在被挪动的点上的顶点跟着挪。
  const moves = [...moved.entries()]
    .filter(([element]) => element.kind === 'point')
    .map(([element, toY]) => ({ x: element.x, fromY: element.y, toY }));
  if (moves.length > 0) {
    for (const match of svg.matchAll(/<(?:polyline|path)\b[^>]*>/gi)) {
      if (/\bdata-(?:x|y)\s*=/.test(match[0])) continue;
      const next = rewriteLineVertices(match[0], moves);
      const start = match.index ?? 0;
      if (next) edits.push({ start, end: start + match[0].length, text: next });
    }
  }

  // 从后往前应用；同一位置的插入排在替换之后。
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = svg;
  let lastStart = Infinity;
  for (const edit of edits) {
    if (edit.end > lastStart) continue; // 与已应用的改动重叠：跳过（保守）
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    lastStart = edit.start;
  }
  return { svg: out, fixed };
};

/** 校正 widget 代码里所有双轴图的刻度与数据位置。不是双轴图或已经正确时原样返回。 */
export const fixWidgetDualAxisScale = (widgetCode: string): DualAxisFixResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixDualAxisSvg(svg);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
