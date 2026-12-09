/**
 * 出图后程序校正柱状图柱高与 y 轴刻度的比例尺（2026-11-24）。
 *
 * 现场（测试包，「产品 2024 四季度营收」，viewBox 680×380，基线 y=320）有两处算术错误叠加：
 *   - 刻度标签不线性：五档在 y=40/110/180/250/320 等距（每档 70px），标签却写成
 *     3.5 / 2.8 / 2.1 / 1.4 / 0——上面四档步长 0.7，最底一档突然跳 1.4；
 *   - 柱高按另一套比例尺算：四根柱「柱高 ÷ 数值」全是 57.14 = 200 / 3.5（模型按 200px
 *     绘图区算了柱高，又把画布拉高到 280px 绘图区，柱高没重算）。
 * 柱与柱之间比例正确、柱顶标签也贴着柱顶，几何校验发现不了，但 3.1 亿的柱顶对到刻度约 2.5。
 *
 * 坐标轴和柱高都是纯算术，不需要让模型重画：
 *   - 刻度标签线性 → 信任坐标轴，从刻度拟合「数值 → y」，重算偏离的柱；
 *   - 刻度位置等距、底档为 0 但标签不线性 → 坐标轴本身写错了：刻度位置（网格线）不动，
 *     按档数取整齐步长（1 / 2 / 2.5 / 5 × 10ⁿ）重写标签，再按新坐标轴重算全部柱。
 * 柱高按每根柱 `data-y` 里的数值重算 `y` / `height`，柱顶标签跟着平移。判据收得很窄，
 * 任何一条不满足就原样返回：
 *   - 只处理 `data-chart="bar"`、没有双轴（`data-axis="right"`）、柱和分组没有 transform 的图；
 *   - 所有数据柱底边对齐同一条基线（堆叠柱不满足，跳过）；
 *   - 同一列 x 上至少 3 个纯数字刻度，像素上等距，最底一档是 0 且落在柱基线上；
 *   - 信任坐标轴时：柱值落在刻度范围内（排除「轴是万、data-y 写亿」这类单位不一致），
 *     偏差要么是全体同一倍数，要么多数柱正确、个别柱错；
 *   - 重写坐标轴时：各柱「柱高 ÷ 数值」一致（柱之间自洽，只是比例尺错）。
 */

import { type AxisBarBox, isBarTopLabel, resolvePlot } from './widgetPlotBounds';

export type BarScaleFixResult = {
  code: string;
  /** 被改动的柱与刻度标签个数（柱顶标签跟随平移，不计）。 */
  fixed: number;
};

/** 柱底与基线、刻度拟合残差的容差（px）。 */
const ALIGN_TOLERANCE_PX = 1.5;
/** 刻度拟合出的 0 点与柱基线最多差多少（默认基线的刻度文字比 central 低约 0.35em）。 */
const ZERO_TOLERANCE_PX = 8;
/** 柱高偏差小于这个值不改（四舍五入误差）。 */
const HEIGHT_TOLERANCE_PX = 2;
const HEIGHT_TOLERANCE_RATIO = 0.02;
/** 「全体同一倍数」判定：各柱比值与中位数的相对差。 */
const UNIFORM_RATIO_TOLERANCE = 0.03;
/** 柱顶标签搜索窗口：柱顶上方多少 px 内的文字视为该柱的标签。 */
const LABEL_WINDOW_PX = 30;
const MIN_TICKS = 3;

type Rect = { tag: string; start: number; x: number; y: number; w: number; h: number; value: number };
type TextEl = {
  tag: string;
  /** 整个 `<text …>…</text>` 元素，重写刻度标签时整段替换。 */
  element: string;
  start: number;
  x: number;
  y: number;
  content: string;
  transformed: boolean;
};
type Tick = { v: number; y: number; text: TextEl };
type Edit = { from: string; to: string };

const attr = (tag: string, name: string): string | null => {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag);
  return match ? match[1] : null;
};

const numAttr = (tag: string, name: string): number | null => {
  const raw = attr(tag, name);
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const formatCoord = (value: number): string => String(Math.round(value * 10) / 10);

const setNumAttr = (tag: string, name: string, value: number): string =>
  tag.replace(new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i'), `$1${formatCoord(value)}$2`);

/** `data-y` 里的数值：「1.2亿」→ 1.2，「12,000 元」→ 12000。取第一个数字，不做单位换算。 */
export const parseDisplayNumber = (raw: string): number | null => {
  const match = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?/.exec(raw.replace(/−/g, '-'));
  if (!match) return null;
  const value = Number.parseFloat(match[0].replace(/,/g, ''));
  return Number.isFinite(value) ? value : null;
};

/** 刻度文字必须是纯数字（可带千分位 / 百分号），带单位的字不当刻度。 */
export const AXIS_TICK_TEXT_RE = /^[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;

const parseRects = (svg: string): Rect[] => {
  const rects: Rect[] = [];
  const re = /<rect\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg))) {
    const tag = match[0];
    if (attr(tag, 'data-x') == null) continue;
    const rawY = attr(tag, 'data-y');
    const value = rawY == null ? null : parseDisplayNumber(rawY);
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    const w = numAttr(tag, 'width');
    const h = numAttr(tag, 'height');
    if (value == null || x == null || y == null || w == null || h == null) return [];
    rects.push({ tag, start: match.index, x, y, w, h, value });
  }
  return rects;
};

const parseTexts = (svg: string): TextEl[] => {
  const texts: TextEl[] = [];
  const re = /(<text\b[^>]*>)([\s\S]*?)<\/text>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg))) {
    const tag = match[1];
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    if (x == null || y == null) continue;
    texts.push({
      tag,
      element: match[0],
      start: match.index,
      x,
      y,
      content: match[2].replace(/<[^>]*>/g, '').trim(),
      transformed: attr(tag, 'transform') != null,
    });
  }
  return texts;
};

/** 最小二乘拟合 y = a + b·v；残差超出容差（刻度不等距）返回 null。 */
const fitLinear = (points: Array<{ v: number; y: number }>): { a: number; b: number } | null => {
  const n = points.length;
  const mv = points.reduce((s, p) => s + p.v, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const p of points) {
    sxx += (p.v - mv) ** 2;
    sxy += (p.v - mv) * (p.y - my);
  }
  if (sxx === 0) return null;
  const b = sxy / sxx;
  const a = my - b * mv;
  if (points.some(p => Math.abs(a + b * p.v - p.y) > ALIGN_TOLERANCE_PX)) return null;
  return { a, b };
};

/** y 轴刻度：柱左侧、同一列 x（右对齐写法 x 相同）的纯数字文字，取成员最多的一列，按 y 从下到上排。 */
const findTicks = (texts: TextEl[], plotLeft: number, bars: readonly AxisBarBox[]): Tick[] | null => {
  const columns = new Map<number, Tick[]>();
  for (const text of texts) {
    if (text.transformed || text.x >= plotLeft) continue;
    if (!AXIS_TICK_TEXT_RE.test(text.content)) continue;
    // 柱顶数值标签可能恰好写在刻度列上，混进来会出现重复数值、量错刻度（见 widgetPlotBounds.isBarTopLabel）。
    if (isBarTopLabel(text, bars)) continue;
    const v = parseDisplayNumber(text.content)!;
    const key = Math.round(text.x);
    const column = columns.get(key) ?? [];
    column.push({ v, y: text.y, text });
    columns.set(key, column);
  }
  let best: Tick[] | null = null;
  for (const column of columns.values()) {
    if (column.length >= MIN_TICKS && (!best || column.length > best.length)) best = column;
  }
  return best ? [...best].sort((a, b) => b.y - a.y) : null;
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const isOff = (actual: number, expected: number): boolean =>
  Math.abs(actual - expected) > Math.max(HEIGHT_TOLERANCE_PX, expected * HEIGHT_TOLERANCE_RATIO);

/** 整齐步长：≥ raw 的最小 {1, 2, 2.5, 5} × 10ⁿ。 */
const niceStepAtLeast = (raw: number): number => {
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  for (const factor of [1, 2, 2.5, 5, 10]) {
    if (factor * magnitude >= raw * (1 - 1e-9)) return factor * magnitude;
  }
  return 10 * magnitude;
};

/** 刻度值文字：去掉浮点尾差，保留原来的百分号。 */
const formatTickValue = (value: number, percent: boolean): string =>
  `${Number.parseFloat(value.toFixed(6))}${percent ? '%' : ''}`;

const replaceTextContent = (element: string, content: string): string =>
  element.replace(/>([^<]*)<\/text>$/i, (whole, inner: string) => `>${inner.replace(inner.trim(), content)}</text>`);

/**
 * 刻度位置等距、底档 0 落在基线上，但标签数值不线性（现场 3.5 / 2.8 / 2.1 / 1.4 / 0）：
 * 刻度位置不动，按档数取能装下最大柱值的整齐步长重写标签。返回新的每单位像素数与标签改动。
 */
const rebuildAxis = (
  ticks: Tick[],
  baseline: number,
  valueMax: number,
): { pxPerUnit: number; edits: Edit[] } | null => {
  if (ticks[0].v !== 0 || Math.abs(ticks[0].y - baseline) > ZERO_TOLERANCE_PX) return null;
  const gaps = ticks.slice(1).map((tick, i) => ticks[i].y - tick.y);
  const gap = median(gaps);
  if (!(gap > 0) || gaps.some(g => Math.abs(g - gap) > ALIGN_TOLERANCE_PX)) return null;
  const steps = ticks.length - 1;
  const step = niceStepAtLeast(valueMax / steps);
  const percent = ticks.some(t => t.text.content.endsWith('%'));
  const edits = ticks.map((tick, i) => ({
    from: tick.text.element,
    to: replaceTextContent(tick.text.element, formatTickValue(step * i, percent)),
  })).filter(edit => edit.from !== edit.to);
  // 刻度位置相对基线的实际像素（底档 0 写在基线上），每档 gap 对应一个 step。
  return { pxPerUnit: gap / step, edits };
};

const fixBarSvg = (svg: string): { svg: string; fixed: number } => {
  const unchanged = { svg, fixed: 0 };
  const rootTag = /^<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  if ((attr(rootTag, 'data-chart') ?? '').toLowerCase() !== 'bar') return unchanged;
  if (/\sdata-axis\s*=\s*"right"/i.test(svg)) return unchanged;
  // 分组 / 柱带 transform 时坐标不在根坐标系里，按字面值改会改错。
  if (/<(?:g|rect)\b[^>]*\stransform\s*=/i.test(svg)) return unchanged;

  const rects = parseRects(svg);
  if (rects.length === 0) return unchanged;
  const baseline = median(rects.map(r => r.y + r.h));
  if (rects.some(r => Math.abs(r.y + r.h - baseline) > ALIGN_TOLERANCE_PX || r.value < 0)) return unchanged;

  const texts = parseTexts(svg);
  // 绘图区左边界：根上的 data-plot 优先，缺了从轴线推。不能取「最左那根柱」——首根柱排到 y 轴
  // 左边时（2026-12-02 诊断包 d922c759），x=52 的刻度列会被当成绘图区内文字丢掉，整张图跳过校正。
  const plotLeft = resolvePlot(svg)?.x0 ?? Math.min(...rects.map(r => r.x));
  const ticks = findTicks(texts, plotLeft, rects);
  if (!ticks) return unchanged;
  const valueMax = Math.max(...rects.map(r => r.value));
  if (!(valueMax > 0)) return unchanged;

  const ratiosOf = (pxPerUnit: number): number[] =>
    rects.filter(r => r.value > 0).map(r => r.h / (r.value * pxPerUnit));
  const isUniform = (ratios: number[]): boolean => {
    const mid = median(ratios);
    return ratios.every(r => Math.abs(r / mid - 1) <= UNIFORM_RATIO_TOLERANCE);
  };

  let pxPerUnit: number;
  let axisEdits: Edit[] = [];
  const fit = fitLinear(ticks);
  if (fit) {
    // 数值越大 y 越小（b < 0）；拟合出的 0 点要落在柱基线附近。
    if (fit.b >= 0 || Math.abs(fit.a - baseline) > ZERO_TOLERANCE_PX) return unchanged;
    pxPerUnit = -fit.b;
    const tickMax = Math.max(...ticks.map(t => t.v));
    // 柱值要和刻度同一量级：超出轴顶，或不到轴顶的 30%，多半是单位不一致，不动。
    if (valueMax > tickMax * 1.02 || valueMax < tickMax * 0.3) return unchanged;
  } else {
    // 坐标轴标签本身写错：只有各柱彼此自洽（同一比例尺）时才重写，否则判断不了哪边对。
    if (!isUniform(ratiosOf(1))) return unchanged;
    const rebuilt = rebuildAxis(ticks, baseline, valueMax);
    if (!rebuilt) return unchanged;
    pxPerUnit = rebuilt.pxPerUnit;
    axisEdits = rebuilt.edits;
  }

  const expected = rects.map(r => r.value * pxPerUnit);
  const offIndexes = rects.map((r, i) => (isOff(r.h, expected[i]) ? i : -1)).filter(i => i >= 0);
  if (offIndexes.length === 0 && axisEdits.length === 0) return unchanged;
  if (axisEdits.length === 0) {
    const ratios = ratiosOf(pxPerUnit);
    const mostlyRight = offIndexes.length * 2 < rects.length;
    if (ratios.length === 0 || (!isUniform(ratios) && !mostlyRight)) return unchanged;
  }

  // 柱改 y / height；柱顶标签按原坐标定位（柱顶上方窗口内、横向落在柱宽内、不是旋转文字）后平移。
  const edits = new Map<number, Edit>();
  for (const tick of ticks) {
    const edit = axisEdits.find(e => e.from === tick.text.element);
    if (edit) edits.set(tick.text.start, edit);
  }
  for (const index of offIndexes) {
    const rect = rects[index];
    const newH = expected[index];
    const newY = baseline - newH;
    const delta = newY - rect.y;
    let tag = setNumAttr(rect.tag, 'y', newY);
    tag = setNumAttr(tag, 'height', newH);
    edits.set(rect.start, { from: rect.tag, to: tag });
    for (const text of texts) {
      if (text.transformed || edits.has(text.start)) continue;
      if (text.x < rect.x || text.x > rect.x + rect.w) continue;
      if (text.y >= rect.y || text.y < rect.y - LABEL_WINDOW_PX) continue;
      edits.set(text.start, { from: text.tag, to: setNumAttr(text.tag, 'y', text.y + delta) });
    }
  }

  let out = '';
  let cursor = 0;
  for (const start of [...edits.keys()].sort((a, b) => a - b)) {
    const edit = edits.get(start)!;
    out += svg.slice(cursor, start) + edit.to;
    cursor = start + edit.from.length;
  }
  out += svg.slice(cursor);
  return { svg: out, fixed: offIndexes.length + axisEdits.length };
};

/** 校正 widget 代码里所有柱状图的柱高。不是柱状图或比例尺正确时原样返回。 */
export const fixWidgetBarScale = (widgetCode: string): BarScaleFixResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixBarSvg(svg);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
