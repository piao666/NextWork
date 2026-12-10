import { dedupeBars } from './widgetBarDedupe';
import { AXIS_TICK_TEXT_RE, parseDisplayNumber } from './widgetBarScaleFix';
import { type AxisBarBox, isBarTopLabel, resolvePlot } from './widgetPlotBounds';
import { findSignedBarLayoutIssues, SignedBarIssueKind, type SignedBarLayoutIssue } from './widgetSignedBarLayout';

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
 *   - 该侧同一列 x 至少 3 个纯数字刻度，拟合残差在容差内（只错一个刻度 / 整列不等距见文末）；
 *   - 该系列的数值不远超所属轴刻度范围（超出一个刻度跨度以上）、且不全挤在轴底（排除「轴是万、data-y 写亿」
 *     这类单位不一致）；只略超出刻度范围的值不核对点位，改报一条 `data-out-of-axis-range`（轴没画够）；
 *   - 没写 data-axis 的元素若与另一侧刻度吻合，视为漏标轴，不报；
 *   - 堆叠柱（同一 data-x 的柱横向重叠）不查柱顶：上段柱顶是累计值，不是自身 data-y；
 *     同一根柱的重复绘制（强调色叠画，类目 / 数值 / 几何全同）先去重，不算堆叠（见 widgetBarDedupe）。
 *
 * 2026-11-26 诊断包 72900738（连续 8 天评分 6.0…6.7）：首版刻度 5.8–6.6、点按 5.9–6.7 算，
 * 报了「超出范围」+「点偏轴（cy 应为 …旧比例尺坐标）」。修复模型照抄旧坐标，第 8 天落到
 * cy=2.3（绘图区顶 40 之上），再补一个「6.8」刻度随手写在 y=24（按比例应在 y≈-35）。
 * 这一列刻度因此拟合不成直线，整侧跳过 → 0 issue → 修复版被当成「修好了」采用。现在：
 *   - 整列拟合不上时逐个去掉一个刻度重试：其余能成直线就用它核对点位，并报那个刻度写错位置；
 *     仍拟合不上、但刻度值等步长且自上而下递减 → 报「刻度不等距」；
 *   - 根上写了 `data-plot` 的，点 / 柱顶跑出绘图区（且超出刻度所在范围）报 `data-outside-plot`；
 *   - 某侧已报「超出范围」（要重选刻度）时，偏轴提示不再给旧比例尺下的坐标，免得两条指令打架；
 *   - 导出 `isAxisScaleCheckable`：修复版若连比例尺都核对不了，由调用方判修复失败。
 */

export type AxisScaleIssue = {
  kind: 'data-point-off-axis' | 'data-out-of-axis-range' | 'axis-tick-misplaced' | 'axis-ticks-uneven' | 'data-outside-plot' | SignedBarLayoutIssue['kind'];
  description: string;
  severe: boolean;
};

/** 本模块产出的全部问题类型（修复采用判据按「数据 / 坐标轴类问题」整体计数）。 */
export const AXIS_SCALE_ISSUE_KINDS: ReadonlySet<string> = new Set<AxisScaleIssue['kind']>([
  'data-point-off-axis', 'data-out-of-axis-range', 'axis-tick-misplaced', 'axis-ticks-uneven', 'data-outside-plot',
  ...Object.values(SignedBarIssueKind),
]);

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
/** 点 / 柱顶越过绘图区（及刻度所在范围）多少 px 才算跑出绘图区。 */
const OUTSIDE_PLOT_TOLERANCE_PX = 4;

type Side = 'left' | 'right';
type DataEl = {
  kind: 'point' | 'bar';
  label: string;
  series: string;
  raw: string;
  value: number;
  /** 点：cy；柱：矩形上沿 y，负值的数值端点为 y + h。 */
  y: number;
  x0: number;
  x1: number;
  /** 柱高（点为 0），仅用于识别重复绘制的柱。 */
  h: number;
  side: Side;
  /** 自身或同系列元素显式写了 data-axis。 */
  explicitAxis: boolean;
};
/** y：拟合锚点（字形中心）；rawY：文字的 y 属性；text：刻度原文。 */
type TickText = { x: number; anchor: string; y: number; rawY: number; v: number; text: string };
type Fit = { a: number; b: number; lo: number; hi: number; ticks: TickText[] };
type Misplaced = { tick: TickText; expectedY: number };
/** 一侧 y 轴：所选刻度列、拟合（可能去掉了一个写错位置的刻度）、刻度是否等步长却不等距。 */
type AxisFit = { column: TickText[]; fit: Fit | null; misplaced: Misplaced | null; uneven: boolean };
type Plot = { x0: number; y0: number; x1: number; y1: number };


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

const dataY = (element: DataEl): number => element.value < 0 ? element.y + element.h : element.y;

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
      elements.push({ ...common, kind: 'point', y: cy, x0: cx, x1: cx, h: 0 });
    } else {
      const x = numAttr(tag, 'x');
      const y = numAttr(tag, 'y');
      const w = numAttr(tag, 'width');
      const h = numAttr(tag, 'height');
      if (x == null || y == null || w == null || h == null || h < 0) continue;
      elements.push({ ...common, kind: 'bar', y, x0: x, x1: x + w, h });
    }
  }
  // 同一系列只要有一个元素标了右轴，整个系列都算右轴（模型常只在部分元素上写全属性）。
  const rightSeries = new Set(elements.filter(e => e.side === 'right' && e.series).map(e => e.series));
  return elements.map(e => (e.series && rightSeries.has(e.series) ? { ...e, side: 'right' as const, explicitAxis: true } : e));
};

/** 去掉重复绘制的柱（强调色叠画同一根柱），点原样保留。 */
const dedupeDataElements = (elements: DataEl[]): DataEl[] => {
  const bars = elements.filter(e => e.kind === 'bar');
  const { duplicates } = dedupeBars(bars.map(e => ({
    element: e, label: e.label, series: e.series, raw: e.raw, x: e.x0, y: e.y, w: e.x1 - e.x0, h: e.h,
  })));
  if (duplicates.length === 0) return elements;
  const dropped = new Set(duplicates.map(d => d.element));
  return elements.filter(e => !dropped.has(e));
};

/**
 * 堆叠柱：同一 data-x 的两根柱横向重叠一半以上。
 * 不同类目的柱重叠是分组柱排挤了（2026-11-27 诊断包 0ff7619e：组宽 92 > 组间距 82.86，
 * 「星期一 E」压住「星期二 A」），原先不看类目，整张图被当成堆叠柱、柱顶全部跳过不查。
 */
const hasStackedBars = (bars: DataEl[]): boolean => bars.some((a, i) => bars.slice(i + 1).some((b) => {
  if (a.label !== b.label) return false;
  const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  return overlap > 0.5 * Math.min(a.x1 - a.x0, b.x1 - b.x0);
}));

const parseTickTexts = (svg: string): TickText[] => {
  const ticks: TickText[] = [];
  for (const match of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const tag = match[1] ?? '';
    if (attr(tag, 'transform') != null) continue;
    const content = (match[2] ?? '').replace(/<[^>]*>/g, '').trim();
    if (!AXIS_TICK_TEXT_RE.test(content)) continue;
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    if (x == null || y == null) continue;
    ticks.push({
      x,
      anchor: (attr(tag, 'text-anchor') ?? styleValue(tag, 'text-anchor') ?? 'start').toLowerCase(),
      y: tickAnchorY(tag, y),
      rawY: y,
      v: parseDisplayNumber(content)!,
      text: content,
    });
  }
  return ticks;
};

/** 最小二乘 y = a + b·v，附各刻度残差；数值全相同返回 null。 */
const leastSquares = (ticks: TickText[]): { a: number; b: number; maxResidual: number } | null => {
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
  return { a, b, maxResidual: Math.max(...ticks.map(t => Math.abs(a + b * t.v - t.y))) };
};

const fitLinear = (ticks: TickText[]): Fit | null => {
  const line = leastSquares(ticks);
  if (!line || !(line.b < 0)) return null; // 数值越大 y 越小
  if (line.maxResidual > FIT_TOLERANCE_PX) return null;
  const values = ticks.map(t => t.v);
  return { a: line.a, b: line.b, lo: Math.min(...values), hi: Math.max(...values), ticks };
};

/**
 * 一列刻度的比例尺。整列成直线直接用；否则逐个去掉一个刻度重试（只允许错一个，其余仍 ≥ 3 档），
 * 取「被去掉的那个偏得最远」的拟合，偏差超过 OFF_MIN_PX 才算写错位置（小偏差视为排版误差、不报）。
 * 都拟合不上：刻度值等步长、数值越大越靠上、且最大残差明显（> OFF_MIN_PX，排除基线写法混用）→ 不等距。
 */
const fitColumn = (column: TickText[]): AxisFit => {
  const full = fitLinear(column);
  if (full) return { column, fit: full, misplaced: null, uneven: false };
  if (column.length > MIN_TICKS) {
    let best: { fit: Fit; tick: TickText; off: number; expectedY: number } | null = null;
    column.forEach((tick, index) => {
      const fit = fitLinear(column.filter((_, other) => other !== index));
      if (!fit) return;
      const expectedY = fit.a + fit.b * tick.v;
      const off = Math.abs(expectedY - tick.y);
      if (!best || off > best.off) best = { fit, tick, off, expectedY };
    });
    if (best) {
      const { fit, tick, off, expectedY } = best;
      return { column, fit, misplaced: off > OFF_MIN_PX ? { tick, expectedY } : null, uneven: false };
    }
  }
  const sorted = [...column].sort((p, q) => p.v - q.v);
  const steps = sorted.slice(1).map((t, i) => t.v - sorted[i].v);
  const evenSteps = steps.every(step => Math.abs(step - steps[0]) <= Math.abs(steps[0]) * 1e-3);
  const ascending = sorted.slice(1).every((t, i) => t.y < sorted[i].y);
  const line = leastSquares(column);
  const uneven = evenSteps && ascending && line != null && line.maxResidual > OFF_MIN_PX;
  return { column, fit: null, misplaced: null, uneven };
};

/** 该侧的 y 轴刻度：同一列（x + 对齐方式相同）的纯数字文字，取成员最多、并列时离绘图区最近的一列。 */
const findAxisFit = (
  ticks: TickText[],
  side: Side,
  plotLeft: number,
  plotRight: number,
  bars: readonly AxisBarBox[],
): AxisFit | null => {
  const columns = new Map<string, TickText[]>();
  for (const tick of ticks) {
    if (side === 'left' ? tick.x >= plotLeft : tick.x <= plotRight) continue;
    // 柱顶数值标签可能恰好写在刻度列上（2026-12-02 诊断包 d922c759：首根柱的「6」在 x=52），
    // 与真刻度同列同值会让整列被判成「不是刻度」丢掉。
    if (isBarTopLabel(tick, bars)) continue;
    const key = `${Math.round(tick.x)}|${tick.anchor}`;
    columns.set(key, [...(columns.get(key) ?? []), tick]);
  }
  const distance = (column: TickText[]) => Math.abs(column[0].x - (side === 'left' ? plotLeft : plotRight));
  const best = [...columns.values()]
    .filter(column => column.length >= MIN_TICKS && new Set(column.map(t => t.v)).size === column.length)
    .sort((a, b) => b.length - a.length || distance(a) - distance(b))[0];
  return best ? fitColumn(best) : null;
};

/** 根上的 `data-plot="x0 y0 x1 y1"`（绘图区左上、右下）；没写或写坏返回 null。 */
const parsePlot = (svg: string): Plot | null => {
  const rootTag = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const plot = (attr(rootTag, 'data-plot') ?? '').trim().split(/[\s,]+/).map(Number);
  if (plot.length !== 4 || !plot.every(Number.isFinite) || !(plot[2] > plot[0]) || !(plot[3] > plot[1])) return null;
  return { x0: plot[0], y0: plot[1], x1: plot[2], y1: plot[3] };
};

const describeAxis = (side: Side, fit: Fit): string => {
  const sorted = [...fit.ticks].sort((p, q) => p.v - q.v);
  const ends = [sorted[0], sorted[sorted.length - 1]];
  return `${side === 'left' ? '左' : '右'}轴刻度（${ends.map(t => `${t.v}→y=${round(t.y)}`).join('，')}，每单位 ${round(-fit.b * 100) / 100}px）`;
};

const AXIS_GUIDE = '每个系列只按自己所属一侧的刻度算位置：y = 该轴 0 档 y − (数值 − 0 档值) × 每单位像素；'
  + '双轴图左右两轴档数必须相同、刻度与网格线一一对应，每条网格线两侧都写刻度。'
  + '折线点挪动后，折线 path 对应顶点与点旁数值标签同步平移。';

type Analysis = {
  elements: DataEl[];
  /** 根上显式写的 `data-plot`（只用于「跑出绘图区」判定）。 */
  plot: Plot | null;
  axes: Record<Side, AxisFit | null>;
};

/**
 * 找刻度列用的左右边界：根上的 `data-plot` 优先，缺了从轴线 / 网格线推（见 widgetPlotBounds）。
 * 不能退回「数据元素的最左 / 最右 x」——2026-12-02 诊断包 d922c759 的首根柱排到了 y 轴左边
 * （x=38，轴在 60），刻度列 x=52 因此被判成「绘图区内的文字」整列丢弃，左轴拟合不出来，
 * 整张图的柱高错误被静默放过。确实认不出轴线时才退回元素范围（保持旧行为）。
 */
const resolvePlotBounds = (svg: string, elements: DataEl[]): { left: number; right: number } => {
  const derived = resolvePlot(svg);
  if (derived) return { left: derived.x0, right: derived.x1 };
  return { left: Math.min(...elements.map(e => e.x0)), right: Math.max(...elements.map(e => e.x1)) };
};

/** 公共前置：不是柱状 / 折线数据图、分组带变换、没有带 data-x / data-y 的元素都返回 null。 */
const analyze = (rawSvg: string): Analysis | null => {
  const svg = stripDefinitions(rawSvg);
  const kind = chartKind(svg);
  if (kind === 'pie') return null;
  if (/<g\b[^>]*\stransform\s*=\s*"[^"]*(?:translate|scale|matrix)/i.test(svg)) return null;
  const all = parseDataElements(svg);
  if (all.length === 0 || (kind != null && kind !== 'bar' && kind !== 'line')) return null;
  // 同一根柱重复绘制（强调色叠画）先去重，否则会被当成堆叠柱、整张图跳过（见 widgetBarDedupe）。
  const deduped = dedupeDataElements(all);
  const stacked = hasStackedBars(deduped.filter(e => e.kind === 'bar'));
  const elements = stacked ? deduped.filter(e => e.kind === 'point') : deduped;
  if (elements.length === 0) return null;
  const plot = parsePlot(svg);
  const { left, right } = resolvePlotBounds(svg, all);
  const ticks = parseTickTexts(svg);
  const barBoxes = all
    .filter(element => element.kind === 'bar')
    .map(element => ({ x: element.x0, y: element.y, w: element.x1 - element.x0, h: element.h }));
  return {
    elements,
    plot,
    axes: {
      left: findAxisFit(ticks, 'left', left, right, barBoxes),
      right: findAxisFit(ticks, 'right', left, right, barBoxes),
    },
  };
};

/**
 * 这张图的数据点位能不能按 y 轴刻度核对：是柱状 / 折线数据图，且至少一侧刻度拟合得出比例尺。
 * 修复采用判据用（2026-11-26 诊断包 72900738）：修复前有数据 / 坐标轴问题、修复后却核对不了，
 * 「0 个问题」不代表修好了。
 */
export const isAxisScaleCheckable = (rawSvg: string): boolean => {
  const analysis = analyze(rawSvg);
  return analysis != null && (analysis.axes.left?.fit != null || analysis.axes.right?.fit != null);
};

const sideName = (side: Side): string => (side === 'left' ? '左' : '右');

/**
 * 点 / 柱顶跑出 `data-plot` 绘图区（2026-11-26 诊断包 72900738：第 8 天 cy=2.3，绘图区顶 y=40）。
 * 上下界取绘图区与已拟合刻度所在范围的并集：data-plot 写得比刻度窄时不误报。
 */
const findOutsidePlot = (elements: DataEl[], plot: Plot | null, fits: Array<Fit | null>): AxisScaleIssue | null => {
  if (!plot) return null;
  const tickYs = fits.flatMap(fit => fit?.ticks.map(t => t.y) ?? []);
  const top = Math.min(plot.y0, ...tickYs) - OUTSIDE_PLOT_TOLERANCE_PX;
  const bottom = Math.max(plot.y1, ...tickYs) + OUTSIDE_PLOT_TOLERANCE_PX;
  const outside = elements.filter(e => dataY(e) < top || dataY(e) > bottom);
  if (outside.length === 0) return null;
  const shown = outside.slice(0, 3)
    .map(e => `${e.kind === 'point' ? '折线点' : '柱'}「${e.label}」data-y="${e.raw}" 画在 ${e.kind === 'point' ? 'cy' : '柱顶 y'}=${round(e.y)}`)
    .join('、');
  return {
    kind: 'data-outside-plot',
    severe: true,
    description: `${shown}${outside.length > 3 ? ` 等 ${outside.length} 处` : ''}，跑出绘图区（data-plot 上沿 y=${plot.y0}、下沿 y=${plot.y1}）。`
      + '所有点 / 柱必须落在绘图区内：刻度上限不够就重选整齐步长与档数，网格线、刻度文字与所有点 / 柱按新比例尺整体重算。',
  };
};

/** 刻度列本身的问题：某个刻度写错位置，或整列等步长却不等距。 */
const findTickIssue = (side: Side, axis: AxisFit, plot: Plot | null): AxisScaleIssue | null => {
  if (axis.misplaced) {
    const { tick, expectedY } = axis.misplaced;
    // 报文字 y 属性：锚点（字形中心）与 y 属性的差按原样带过去。
    const expectedRawY = round(expectedY + (tick.rawY - tick.y));
    const others = axis.column.filter(t => t !== tick).map(t => t.text).join(' / ');
    const beyondPlot = plot != null
      && (expectedY < plot.y0 - OUTSIDE_PLOT_TOLERANCE_PX || expectedY > plot.y1 + OUTSIDE_PLOT_TOLERANCE_PX);
    return {
      kind: 'axis-tick-misplaced',
      severe: true,
      description: `${sideName(side)}轴刻度「${tick.text}」写在 y=${round(tick.rawY)}，按同一列其余刻度（${others}）的间距应在 y≈${expectedRawY}，`
        + `${beyondPlot ? '已在绘图区之外——不能只补一个刻度，' : ''}刻度位置与数值不成比例，读数对不上。`
        + '请按「y 轴刻度」规则重选整齐步长与档数，刻度、网格线等距一一对应，所有点 / 柱按新比例尺整体重算。',
    };
  }
  if (axis.uneven) {
    const sorted = [...axis.column].sort((p, q) => q.v - p.v);
    return {
      kind: 'axis-ticks-uneven',
      severe: true,
      description: `${sideName(side)}轴刻度 ${sorted.map(t => `${t.text}→y=${round(t.rawY)}`).join('，')} 数值等步长、位置却不等距，`
        + '比例尺读不出数。请让各档刻度与网格线等距一一对应，所有点 / 柱按同一比例尺重算。',
    };
  }
  return null;
};

/** 校验数据点 / 柱顶是否落在所属 y 轴刻度对应的位置；不是柱状 / 折线图返回空数组。 */
export const findAxisScaleIssues = (rawSvg: string): AxisScaleIssue[] => {
  const analysis = analyze(rawSvg);
  if (!analysis) return findSignedBarLayoutIssues(rawSvg);
  const { elements, plot, axes } = analysis;
  const fits: Record<Side, Fit | null> = { left: axes.left?.fit ?? null, right: axes.right?.fit ?? null };
  const inRange = (fit: Fit, value: number): boolean => {
    const slack = (fit.hi - fit.lo) * RANGE_SLACK_RATIO;
    return value >= fit.lo - slack && value <= fit.hi + slack;
  };
  const matches = (fit: Fit | null, element: DataEl): boolean => {
    if (!fit || !inRange(fit, element.value)) return false;
    const tolerance = Math.max(OFF_MIN_PX, OFF_RATIO * -fit.b * (fit.hi - fit.lo));
    return Math.abs(dataY(element) - (fit.a + fit.b * element.value)) <= tolerance;
  };
  /** 整图级问题（刻度写错、超出范围、跑出绘图区）排在逐点问题前：反馈条数有上限。 */
  const headline: AxisScaleIssue[] = [];
  const pointIssues: AxisScaleIssue[] = [];
  for (const side of ['left', 'right'] as const) {
    const axis = axes[side];
    if (!axis) continue;
    const tickIssue = findTickIssue(side, axis, plot);
    if (tickIssue) headline.push(tickIssue);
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
      if (farOut || (!values.some(v => v < 0) && Math.max(...values) < fit.lo + UNIT_MISMATCH_RATIO * span)) {
        skipped.add(key);
        continue;
      }
      outOfRange.push(...series.filter(e => !inRange(fit, e.value)));
    }
    const rescale = outOfRange.length > 0 && !outOfRange.every(e => !e.explicitAxis && matches(other, e));
    if (rescale) {
      const values = outOfRange.map(e => e.value);
      const shown = outOfRange.slice(0, 3).map(e => `「${e.label}」${e.raw}`).join('、');
      headline.push({
        kind: 'data-out-of-axis-range',
        severe: true,
        description: `${sideName(side)}轴刻度只覆盖 ${fit.lo}–${fit.hi}，数据 ${shown}`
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
      const readout = round((dataY(element) - fit.a) / fit.b);
      const what = element.kind === 'point' ? '折线点' : '柱';
      const where = element.kind === 'point' ? `cy=${round(element.y)}` : `${element.value < 0 ? '柱底' : '柱顶'} y=${round(dataY(element))}`;
      // 这一侧要重选刻度：旧比例尺下的坐标会和「重选刻度」打架（2026-11-26 诊断包 72900738：
      // 修复模型照抄旧坐标、只补一个刻度，末点跑出绘图区），只说读数不符，不给坐标。
      const fix = rescale
        ? '重选刻度后按新比例尺重算，不要沿用当前刻度下的坐标'
        : element.kind === 'point'
          ? `cy 应为 ${round(expected)}`
          : `${element.value < 0 ? '柱底' : '柱顶'} y 应为 ${round(expected)}（height 按零基线相应重算）`;
      pointIssues.push({
        kind: 'data-point-off-axis',
        severe: true,
        description: `${what}「${element.label}」${element.series ? `（${element.series}）` : ''} data-y="${element.raw}" 画在 ${where}，`
          + `按${describeAxis(side, fit)}横向对到的读数约 ${readout}，与数值 ${element.value} 不符：${fix}。`
          + (pointIssues.length === 0 ? AXIS_GUIDE : ''),
      });
    }
  }
  const outside = findOutsidePlot(elements, plot, [fits.left, fits.right]);
  if (outside) headline.push(outside);
  return [...headline, ...findSignedBarLayoutIssues(rawSvg), ...pointIssues].slice(0, MAX_ISSUES);
};
