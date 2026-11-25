import { parseDisplayNumber } from './widgetBarScaleFix';

/**
 * 数据点 / 柱顶与所属 y 轴刻度的比例尺校验（2026-11-25 新增）。
 *
 * 现场（「1-4月客单价与订单量双轴图」，柱 = 客单价挂右轴 70–90，折线 = 订单量挂左轴）：
 * 左轴写 160 / 140 / 120 / 100 四档（3 个区间），右轴 90…70 五档（4 个区间），网格线按右轴
 * 画了 5 条，左轴最底那条线没标；订单量折线却按「100–160 占满整个绘图区」算点位
 * （4.33 px/万单，而左轴刻度是 3.25 px/万单，正好差 4/3）。结果「120万单」的点横向对到
 * 左轴约 107，「150万单」对到约 147。柱高与右轴一致，原有几何校验只查叠字 / 压线，放行。
 *
 * 做法：按 `data-axis` 把带 `data-x` / `data-y` 的折线点 `<circle>` 与柱 `<rect>` 分到左 / 右轴，
 * 从该侧一列纯数字刻度拟合「数值 → y」，逐个核对点 y / 柱顶 y。偏了就报 severe 问题并给出
 * 应写的坐标，由出图后的 severe 修复（widgetRenderService.repairSevereGeometry）修一次。
 * 不程序直接挪点：折线 path 顶点、点旁标签都要跟着改，判据很难收窄。
 *
 * 判据收得很窄，任何一条不满足就跳过（宁可漏报，不要误报逼模型改对的图）：
 *   - 根 `data-chart` 是 bar / line（没写时有带 data-x 的 rect / circle 也算），不是饼图；
 *   - 分组没有 translate / scale / matrix（坐标不在根坐标系里，按字面值比会比错）；
 *   - 该侧同一列 x 至少 3 个纯数字刻度，拟合残差在容差内（刻度不等距不在这里管）；
 *   - 该系列的数值不远超所属轴刻度范围（超出一个刻度跨度以上）、且不全挤在轴底（排除「轴是万、data-y 写亿」
 *     这类单位不一致）；只略超出刻度范围的值不核对点位，改报一条 `data-out-of-axis-range`（轴没画够）；
 *   - 没写 data-axis 的元素若与另一侧刻度吻合，视为漏标轴，不报；
 *   - 堆叠柱（同一 data-x 的柱横向重叠）不查柱顶：上段柱顶是累计值，不是自身 data-y。
 */

export type AxisScaleIssue = {
  kind: 'data-point-off-axis' | 'data-out-of-axis-range';
  description: string;
  severe: boolean;
};

/** 刻度拟合残差容差（px）。 */
const FIT_TOLERANCE_PX = 2;
/** 点位偏差下限（px）：小于它视为四舍五入。 */
const OFF_MIN_PX = 6;
/** 点位偏差相对刻度像素跨度的比例下限。 */
const OFF_RATIO = 0.03;
/** 数值超出刻度范围多少（相对刻度跨度）就判为单位不一致、不查。 */
const RANGE_SLACK_RATIO = 0.05;
/** 系列最大值不到刻度跨度的这个比例，视为单位不一致（与 widgetBarScaleFix 同口径）。 */
const UNIT_MISMATCH_RATIO = 0.3;
const MIN_TICKS = 3;
const MAX_ISSUES = 6;
/** 默认基线的刻度文字，字形中心比 y 高约 0.35em。 */
const DEFAULT_BASELINE_SHIFT_EM = 0.35;
const DEFAULT_FONT_SIZE = 12;

type Side = 'left' | 'right';
type DataEl = {
  kind: 'point' | 'bar';
  label: string;
  series: string;
  raw: string;
  value: number;
  /** 点：cy；柱：柱顶 y。 */
  y: number;
  x0: number;
  x1: number;
  side: Side;
  /** 自身或同系列元素显式写了 data-axis。 */
  explicitAxis: boolean;
};
type TickText = { x: number; anchor: string; y: number; v: number };
type Fit = { a: number; b: number; lo: number; hi: number; ticks: TickText[] };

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

const round = (value: number): number => Math.round(value * 10) / 10;

const stripDefinitions = (svg: string): string =>
  svg.replace(/<defs\b[\s\S]*?<\/defs>/gi, '').replace(/<marker\b[\s\S]*?<\/marker>/gi, '');

const chartKind = (svg: string): string | null => {
  const rootTag = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  return attr(rootTag, 'data-chart')?.toLowerCase() ?? null;
};

/** 拟合用的刻度锚点 y：默认基线文字的字形中心在 y 上方约 0.35em，central / middle 就是 y。 */
const tickAnchorY = (tag: string, y: number): number => {
  const baseline = attr(tag, 'dominant-baseline') ?? styleValue(tag, 'dominant-baseline') ?? '';
  if (/central|middle/i.test(baseline)) return y;
  const fontSize = Number.parseFloat(attr(tag, 'font-size') ?? styleValue(tag, 'font-size') ?? '') || DEFAULT_FONT_SIZE;
  return y - fontSize * DEFAULT_BASELINE_SHIFT_EM;
};

const parseDataElements = (svg: string): DataEl[] => {
  const elements: DataEl[] = [];
  for (const match of svg.matchAll(/<(rect|circle)\b([^>]*)>/gi)) {
    const tag = match[2] ?? '';
    const label = attr(tag, 'data-x');
    const raw = attr(tag, 'data-y');
    if (label == null || raw == null) continue;
    if (/stroke-dasharray/i.test(tag)) continue; // 环形图段
    const value = parseDisplayNumber(raw);
    if (value == null) continue;
    const axis = attr(tag, 'data-axis')?.toLowerCase();
    const side: Side = axis === 'right' ? 'right' : 'left';
    const common = { label, series: attr(tag, 'data-series') ?? '', raw, value, side, explicitAxis: axis != null };
    if (match[1].toLowerCase() === 'circle') {
      const cx = numAttr(tag, 'cx');
      const cy = numAttr(tag, 'cy');
      if (cx == null || cy == null) continue;
      elements.push({ ...common, kind: 'point', y: cy, x0: cx, x1: cx });
    } else {
      const x = numAttr(tag, 'x');
      const y = numAttr(tag, 'y');
      const w = numAttr(tag, 'width');
      const h = numAttr(tag, 'height');
      if (x == null || y == null || w == null || h == null || value < 0) continue;
      elements.push({ ...common, kind: 'bar', y, x0: x, x1: x + w });
    }
  }
  // 同一系列只要有一个元素标了右轴，整个系列都算右轴（模型常只在部分元素上写全属性）。
  const rightSeries = new Set(elements.filter(e => e.side === 'right' && e.series).map(e => e.series));
  return elements.map(e => (e.series && rightSeries.has(e.series) ? { ...e, side: 'right' as const, explicitAxis: true } : e));
};

/** 堆叠柱：两根柱横向重叠一半以上。 */
const hasStackedBars = (bars: DataEl[]): boolean => bars.some((a, i) => bars.slice(i + 1).some((b) => {
  const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  return overlap > 0.5 * Math.min(a.x1 - a.x0, b.x1 - b.x0);
}));

const parseTickTexts = (svg: string): TickText[] => {
  const ticks: TickText[] = [];
  for (const match of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const tag = match[1] ?? '';
    if (attr(tag, 'transform') != null) continue;
    const content = (match[2] ?? '').replace(/<[^>]*>/g, '').trim();
    if (!TICK_TEXT_RE.test(content)) continue;
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    if (x == null || y == null) continue;
    ticks.push({
      x,
      anchor: (attr(tag, 'text-anchor') ?? styleValue(tag, 'text-anchor') ?? 'start').toLowerCase(),
      y: tickAnchorY(tag, y),
      v: Number.parseFloat(content.replace(/[,%]/g, '')),
    });
  }
  return ticks;
};

const fitLinear = (ticks: TickText[]): Fit | null => {
  const n = ticks.length;
  const mv = ticks.reduce((s, t) => s + t.v, 0) / n;
  const my = ticks.reduce((s, t) => s + t.y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const t of ticks) {
    sxx += (t.v - mv) ** 2;
    sxy += (t.v - mv) * (t.y - my);
  }
  if (sxx === 0) return null;
  const b = sxy / sxx;
  const a = my - b * mv;
  if (!(b < 0)) return null; // 数值越大 y 越小
  if (ticks.some(t => Math.abs(a + b * t.v - t.y) > FIT_TOLERANCE_PX)) return null;
  const values = ticks.map(t => t.v);
  return { a, b, lo: Math.min(...values), hi: Math.max(...values), ticks };
};

/** 该侧的 y 轴刻度：同一列（x + 对齐方式相同）的纯数字文字，取成员最多、并列时离绘图区最近的一列。 */
const findAxisFit = (ticks: TickText[], side: Side, plotLeft: number, plotRight: number): Fit | null => {
  const columns = new Map<string, TickText[]>();
  for (const tick of ticks) {
    if (side === 'left' ? tick.x >= plotLeft : tick.x <= plotRight) continue;
    const key = `${Math.round(tick.x)}|${tick.anchor}`;
    columns.set(key, [...(columns.get(key) ?? []), tick]);
  }
  const distance = (column: TickText[]) => Math.abs(column[0].x - (side === 'left' ? plotLeft : plotRight));
  const best = [...columns.values()]
    .filter(column => column.length >= MIN_TICKS && new Set(column.map(t => t.v)).size === column.length)
    .sort((a, b) => b.length - a.length || distance(a) - distance(b))[0];
  return best ? fitLinear(best) : null;
};

const plotBounds = (svg: string, elements: DataEl[]): { left: number; right: number } => {
  const rootTag = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const plot = (attr(rootTag, 'data-plot') ?? '').trim().split(/[\s,]+/).map(Number);
  if (plot.length === 4 && plot.every(Number.isFinite) && plot[2] > plot[0]) return { left: plot[0], right: plot[2] };
  return { left: Math.min(...elements.map(e => e.x0)), right: Math.max(...elements.map(e => e.x1)) };
};

const describeAxis = (side: Side, fit: Fit): string => {
  const sorted = [...fit.ticks].sort((p, q) => p.v - q.v);
  const ends = [sorted[0], sorted[sorted.length - 1]];
  return `${side === 'left' ? '左' : '右'}轴刻度（${ends.map(t => `${t.v}→y=${round(t.y)}`).join('，')}，每单位 ${round(-fit.b * 100) / 100}px）`;
};

const AXIS_GUIDE = '每个系列只按自己所属一侧的刻度算位置：y = 该轴 0 档 y − (数值 − 0 档值) × 每单位像素；'
  + '双轴图左右两轴档数必须相同、刻度与网格线一一对应，每条网格线两侧都写刻度。'
  + '折线点挪动后，折线 path 对应顶点与点旁数值标签同步平移。';

/** 校验数据点 / 柱顶是否落在所属 y 轴刻度对应的位置；不是柱状 / 折线图返回空数组。 */
export const findAxisScaleIssues = (rawSvg: string): AxisScaleIssue[] => {
  const svg = stripDefinitions(rawSvg);
  const kind = chartKind(svg);
  if (kind === 'pie') return [];
  if (/<g\b[^>]*\stransform\s*=\s*"[^"]*(?:translate|scale|matrix)/i.test(svg)) return [];
  const all = parseDataElements(svg);
  if (all.length === 0 || (kind != null && kind !== 'bar' && kind !== 'line')) return [];
  const stacked = hasStackedBars(all.filter(e => e.kind === 'bar'));
  const elements = stacked ? all.filter(e => e.kind === 'point') : all;
  if (elements.length === 0) return [];

  const { left, right } = plotBounds(svg, all);
  const ticks = parseTickTexts(svg);
  const fits: Record<Side, Fit | null> = {
    left: findAxisFit(ticks, 'left', left, right),
    right: findAxisFit(ticks, 'right', left, right),
  };
  const inRange = (fit: Fit, value: number): boolean => {
    const slack = (fit.hi - fit.lo) * RANGE_SLACK_RATIO;
    return value >= fit.lo - slack && value <= fit.hi + slack;
  };
  const matches = (fit: Fit | null, element: DataEl): boolean => {
    if (!fit || !inRange(fit, element.value)) return false;
    const tolerance = Math.max(OFF_MIN_PX, OFF_RATIO * -fit.b * (fit.hi - fit.lo));
    return Math.abs(element.y - (fit.a + fit.b * element.value)) <= tolerance;
  };
  const issues: AxisScaleIssue[] = [];
  for (const side of ['left', 'right'] as const) {
    const fit = fits[side];
    if (!fit) continue;
    const other = fits[side === 'left' ? 'right' : 'left'];
    const onSide = elements.filter(e => e.side === side);
    const seriesOf = (e: DataEl) => e.series || `__${e.kind}`;
    // 单位不一致（轴是万、data-y 写亿）按系列整体跳过：有值远超刻度范围（超出一个刻度跨度以上），
    // 或全部挤在轴底 30% 内。
    // 2026-11-25 诊断包 b145af0f（1-12 月转化率 3.1…4.7%）：y 轴只写到 4.5，12 月 4.7% 被压在
    // 约 4.55 处。原先「有值超出刻度范围」一律当单位不一致跳过，这张图整条放行。超出不到一个
    // 刻度跨度的是同一量级、轴没画够，报「数据超出坐标轴」，其余在范围内的点照常核对。
    const skipped = new Set<string>();
    const outOfRange: DataEl[] = [];
    const span = fit.hi - fit.lo;
    for (const key of new Set(onSide.map(seriesOf))) {
      const series = onSide.filter(e => seriesOf(e) === key);
      const values = series.map(e => e.value);
      const farOut = values.some(v => v > fit.hi + span || v < fit.lo - span);
      if (farOut || Math.max(...values) < fit.lo + UNIT_MISMATCH_RATIO * span) {
        skipped.add(key);
        continue;
      }
      outOfRange.push(...series.filter(e => !inRange(fit, e.value)));
    }
    if (outOfRange.length > 0 && !outOfRange.every(e => !e.explicitAxis && matches(other, e))) {
      const values = outOfRange.map(e => e.value);
      const shown = outOfRange.slice(0, 3).map(e => `「${e.label}」${e.raw}`).join('、');
      issues.push({
        kind: 'data-out-of-axis-range',
        severe: true,
        description: `${side === 'left' ? '左' : '右'}轴刻度只覆盖 ${fit.lo}–${fit.hi}，数据 ${shown}`
          + `${outOfRange.length > 3 ? ` 等 ${outOfRange.length} 个值` : ''}超出坐标轴范围（最大 ${Math.max(...values)}、最小 ${Math.min(...values)}），`
          + '点 / 柱只能被压在轴端，读数对不上。请按「y 轴刻度」规则重选整齐步长与档数，让刻度上限 ≥ 数据最大值'
          + '（下限 ≤ 最小值），网格线、刻度文字与所有点 / 柱按新比例尺整体重算。',
      });
    }
    for (const element of onSide) {
      if (skipped.has(seriesOf(element)) || outOfRange.includes(element) || matches(fit, element)) continue;
      // 没显式标轴（左轴是缺省）却与另一侧刻度吻合：多半是漏写 data-axis，图本身没画错。
      if (!element.explicitAxis && matches(other, element)) continue;
      const expected = fit.a + fit.b * element.value;
      const readout = round((element.y - fit.a) / fit.b);
      const what = element.kind === 'point' ? '折线点' : '柱';
      const where = element.kind === 'point' ? `cy=${round(element.y)}` : `柱顶 y=${round(element.y)}`;
      const fix = element.kind === 'point'
        ? `cy 应为 ${round(expected)}`
        : `柱顶 y 应为 ${round(expected)}（height 按基线相应重算）`;
      issues.push({
        kind: 'data-point-off-axis',
        severe: true,
        description: `${what}「${element.label}」${element.series ? `（${element.series}）` : ''} data-y="${element.raw}" 画在 ${where}，`
          + `按${describeAxis(side, fit)}横向对到的读数约 ${readout}，与数值 ${element.value} 不符：${fix}。`
          + (issues.length === 0 ? AXIS_GUIDE : ''),
      });
    }
  }
  return issues.slice(0, MAX_ISSUES);
};
