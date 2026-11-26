import { parsePathVertices } from './widgetLineStraighten';

/**
 * 数据图兜底校验：数据点 / 折线顶点 / 柱跑出画布，以及数据元素漏写 data-x / data-y（2026-11-26 新增）。
 *
 * 现场（诊断包 b765184e「连续 8 天评分 6.0…6.7」，cv_988d190e）：出图模型刻度只画到 6.5
 * （0.1 一档、5 个区间），第 7、8 天按「往上再推一档」写成 cy=0 / cy=-40，折线冲出绘图区顶
 * （data-plot 上沿 y=40）和 viewBox 顶，卡片里末端被裁掉。同时 `<circle>` 全都没写 data-x /
 * data-y —— 比例尺校验（widgetAxisScale 的 data-outside-plot）、单轴折线程序校正
 * （fixWidgetLineAxisScale）、点标签补齐都只认带 data-x 的元素，全部跳过，日志
 * `line axis fixed 0 … geometry issues=0 severe=0`，错图原样交付。
 *
 * 这里不依赖 data-x：
 *   1. `data-mark-outside-plot`：数据点 / 数据折线顶点 / 数据柱跑出绘图区（竖向按 data-plot ∪ 网格线，
 *      横向按 viewBox，见 boundsOf）。数据折线 = 不带箭头、至少 2 个顶点落在 `<circle>` 圆心上（±1px）的
 *      polyline / path；数据点 = 这些圆 + 带 data-x 的圆；数据柱 = 带 data-x 的 rect。
 *      比例尺校验已报 data-outside-plot 的图由调用方去重。
 *   2. `data-annotation-missing`：根上写了 `data-chart="bar|line"`，却没有任何元素同时写了
 *      data-x 与 data-y（宿主悬浮、比例尺校验 / 校正全部失效）。
 *
 * 判据收窄：只查根 `data-chart` 是 bar / line、或带 data-x 元素的图；分组 / 元素带
 * translate / scale / matrix（坐标不在根坐标系）的整图跳过。
 */

export type DataMarkBoundsIssue = {
  kind: 'data-mark-outside-plot' | 'data-annotation-missing';
  description: string;
  severe: boolean;
};

type Pt = { x: number; y: number };
type Box = { x0: number; y0: number; x1: number; y1: number; source: 'data-plot' | 'viewBox' };

/** 越界容差（px），与 widgetAxisScale 的 OUTSIDE_PLOT_TOLERANCE_PX 同口径。 */
const OUTSIDE_TOLERANCE_PX = 4;
/** 数据点与折线顶点重合的容差（px）。 */
const VERTEX_MATCH_PX = 1;
const MAX_LISTED = 3;
const DATA_CHART_KINDS = new Set(['bar', 'line']);

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const numAttr = (tag: string, name: string): number | null => {
  const raw = attr(tag, name);
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const round = (value: number): number => Math.round(value * 10) / 10;
const fmt = (p: Pt): string => `(${round(p.x)},${round(p.y)})`;

const stripDefinitions = (svg: string): string =>
  svg.replace(/<defs\b[\s\S]*?<\/defs>/gi, '').replace(/<marker\b[\s\S]*?<\/marker>/gi, '');

const rootTagOf = (svg: string): string => /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';

const chartKindOf = (svg: string): string | null => attr(rootTagOf(svg), 'data-chart')?.trim().toLowerCase() ?? null;

const hasDash = (tag: string): boolean => {
  const raw = /stroke-dasharray\s*[=:]\s*"?([^";]+)/i.exec(tag)?.[1];
  return raw != null && raw.trim() !== '' && !/^\s*none\s*$/i.test(raw);
};

/** 横跨绘图区（≥ 六成宽）的水平线 y：网格线 / x 轴。 */
const gridLineYs = (body: string, x0: number, x1: number): number[] => {
  const ys: number[] = [];
  for (const match of body.matchAll(/<line\b[^>]*>/gi)) {
    const tag = match[0];
    const lx1 = numAttr(tag, 'x1');
    const lx2 = numAttr(tag, 'x2');
    const ly1 = numAttr(tag, 'y1');
    const ly2 = numAttr(tag, 'y2');
    if (lx1 == null || lx2 == null || ly1 == null || ly2 == null || Math.abs(ly1 - ly2) > 0.5) continue;
    if (Math.abs(lx2 - lx1) >= (x1 - x0) * 0.6) ys.push(ly1);
  }
  return ys;
};

/**
 * 数据标记允许落的范围：
 *   - 竖向：根上写了 data-plot 时取它与网格线所在范围的并集（data-plot 写得比网格窄时不误报），
 *     否则取 viewBox；
 *   - 横向：取 viewBox（横向只有出了画布才会被裁），没有 viewBox 时取 data-plot。
 * 两者都没有返回 null。
 */
const boundsOf = (body: string): Box | null => {
  const root = rootTagOf(body);
  const p = (attr(root, 'data-plot') ?? '').trim().split(/[\s,]+/).map(Number);
  const plot = p.length === 4 && p.every(Number.isFinite) && p[2] > p[0] && p[3] > p[1]
    ? { x0: p[0], y0: p[1], x1: p[2], y1: p[3] } : null;
  const v = (attr(root, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const view = v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0
    ? { x0: v[0], y0: v[1], x1: v[0] + v[2], y1: v[1] + v[3] } : null;
  if (plot) {
    const grid = gridLineYs(body, plot.x0, plot.x1);
    return {
      x0: view?.x0 ?? plot.x0,
      x1: view?.x1 ?? plot.x1,
      y0: Math.min(plot.y0, ...grid),
      y1: Math.max(plot.y1, ...grid),
      source: 'data-plot',
    };
  }
  return view ? { ...view, source: 'viewBox' } : null;
};

const lineVertices = (name: string, tag: string): Pt[] | null => {
  if (name === 'path') {
    const parsed = parsePathVertices(attr(tag, 'd') ?? '');
    // 闭合 path 是形状（圆角柱、面积图底），不是数据折线。
    return parsed && !parsed.closed ? parsed.vertices : null;
  }
  const nums = (attr(tag, 'points') ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (nums.length < 4 || !nums.every(Number.isFinite)) return null;
  const out: Pt[] = [];
  for (let k = 0; k + 1 < nums.length; k += 2) out.push({ x: nums[k], y: nums[k + 1] });
  return out;
};

const hasDataAnnotation = (body: string): boolean =>
  [...body.matchAll(/<[a-z]+\b[^>]*>/gi)].some(match => attr(match[0], 'data-x') != null && attr(match[0], 'data-y') != null);

/** 数据标记：数据折线顶点、数据点圆心、数据柱的四角。 */
const collectDataMarks = (body: string): Pt[] => {
  const circles: Array<Pt & { annotated: boolean }> = [];
  for (const match of body.matchAll(/<circle\b[^>]*>/gi)) {
    const tag = match[0];
    if (hasDash(tag)) continue; // 环形图圆弧段
    const cx = numAttr(tag, 'cx');
    const cy = numAttr(tag, 'cy');
    if (cx == null || cy == null) continue;
    circles.push({ x: cx, y: cy, annotated: attr(tag, 'data-x') != null });
  }
  const marks: Pt[] = circles.filter(c => c.annotated).map(({ x, y }) => ({ x, y }));
  const onLine = new Set<number>();
  for (const match of body.matchAll(/<(polyline|path)\b[^>]*>/gi)) {
    const tag = match[0];
    if (/marker-(?:start|end|mid)\s*[=:]\s*"?\s*url/i.test(tag)) continue;
    const vertices = lineVertices(match[1].toLowerCase(), tag);
    if (!vertices || vertices.length < 2) continue;
    const hits = circles
      .map((c, index) => ({ c, index }))
      .filter(({ c }) => vertices.some(v => Math.abs(v.x - c.x) <= VERTEX_MATCH_PX && Math.abs(v.y - c.y) <= VERTEX_MATCH_PX));
    if (hits.length < 2) continue;
    marks.push(...vertices);
    for (const { index } of hits) onLine.add(index);
  }
  for (const index of onLine) {
    if (!circles[index].annotated) marks.push({ x: circles[index].x, y: circles[index].y });
  }
  for (const match of body.matchAll(/<rect\b[^>]*>/gi)) {
    const tag = match[0];
    if (attr(tag, 'data-x') == null) continue;
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    const w = numAttr(tag, 'width');
    const h = numAttr(tag, 'height');
    if (x == null || y == null || w == null || h == null) continue;
    marks.push({ x, y }, { x: x + w, y: y + h });
  }
  return marks;
};

const findOutside = (body: string, bounds: Box): DataMarkBoundsIssue | null => {
  const t = OUTSIDE_TOLERANCE_PX;
  const seen = new Set<string>();
  const outside = collectDataMarks(body)
    .filter(p => p.x < bounds.x0 - t || p.x > bounds.x1 + t || p.y < bounds.y0 - t || p.y > bounds.y1 + t)
    .filter((p) => {
      const key = `${round(p.x)},${round(p.y)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  if (outside.length === 0) return null;
  const listed = outside.slice(0, MAX_LISTED).map(fmt).join('、');
  const more = outside.length > MAX_LISTED ? ` 等 ${outside.length} 处` : '';
  const area = bounds.source === 'data-plot'
    ? `绘图区（上沿 y=${bounds.y0}、下沿 y=${bounds.y1}）或画布（x ${bounds.x0}–${bounds.x1}）`
    : `画布 viewBox（x ${bounds.x0}–${bounds.x1}，y ${bounds.y0}–${bounds.y1}）`;
  return {
    kind: 'data-mark-outside-plot',
    severe: true,
    description: `数据点 / 折线顶点 ${listed}${more} 跑出${area}，卡片里会被裁掉。`
      + 'y 轴刻度上限不够时重选整齐步长与档数（让最大值落在顶部刻度以内），网格线、刻度文字与所有点按新比例尺整体重算；'
      + 'x 方向各类目等距排开、最后一个类目也在绘图区内，不要把超出的点硬压到边上。',
  };
};

/** 数据图越界 / 漏标注校验；不是柱状 / 折线数据图返回空数组。 */
export const findDataMarkBoundsIssues = (rawSvg: string): DataMarkBoundsIssue[] => {
  const body = stripDefinitions(rawSvg);
  const kind = chartKindOf(body);
  const annotated = hasDataAnnotation(body);
  if (kind != null ? !DATA_CHART_KINDS.has(kind) : !annotated) return [];
  if (/<(?:g|rect|circle|polyline|path)\b[^>]*\stransform\s*=\s*"[^"]*(?:translate|scale|matrix)/i.test(body)) return [];
  const issues: DataMarkBoundsIssue[] = [];
  const bounds = boundsOf(body);
  const outside = bounds ? findOutside(body, bounds) : null;
  if (outside) issues.push(outside);
  if (kind != null && !annotated) {
    issues.push({
      kind: 'data-annotation-missing',
      severe: true,
      description: `根上标了 data-chart="${kind}"，但数据点 / 柱都没写 data-x / data-y。`
        + '每个折线点 `<circle>`、每根柱 `<rect>` 都要写 data-x（类目）与 data-y（带单位的显示值），'
        + '双轴图挂右轴的再写 data-axis="right"；否则悬浮提示与坐标轴校正都会失效。',
    });
  }
  return issues;
};
