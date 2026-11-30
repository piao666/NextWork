/**
 * 出图后程序把折线图的数据线改成「逐点直线连接」（2026-11-25 新增）。
 *
 * 现场（诊断包 b145af0f「用折线图展示 1-12 月转化率」）：主模型在说明书里自行加了
 * 「用平滑折线连接各数据点」，出图模型画成三次贝塞尔：
 *   `M78,254 C… 180,211 C… 282,153 C… 384,139 C… 486,110 C… 588,67 C… 617,45`
 * 12 个数据点只有 1/3/5/7/9/12 月在线上，偶数月的点散在曲线两侧，11 月的段终点 x=588
 * 与圆点 cx=581 也对不上 —— 用户看到「要折线图给了曲线图、点没连上」。同一轮更早的两版
 * 干脆只画了圆点、没有数据线。几何校验的 tracePathPoints 遇到 C/Q 直接放弃，这些全部放行。
 *
 * 数据点 `<circle data-x data-y>` 是悬浮交互与比例尺校验共同认的「真值」，所以这里以圆心
 * 为准重写数据线：
 *   - 起止点与某个系列首末点重合（±ENDPOINT_TOL_PX，正反向都认）的 path / polyline 视为该
 *     系列的数据线：含曲线命令、或顶点不是逐个落在数据点上 → 改写成 `M p0 L p1 …`；
 *   - 同系列下方的浅色面积（闭合 path，横向跨度与数据线一致）含曲线时一并改成直线围合；
 *   - 单系列 `data-chart="line"` 有 ≥2 个点却没有任何数据线 → 在首个数据点之前补一条。
 * 说明书明确要「平滑 / 曲线」（allowSmooth）且曲线确实经过每个数据点时保留曲线；没经过
 * 每个点的曲线照样改直 —— 点线对不上比「不够平滑」严重得多。
 *
 * 判据收窄，任何一条不满足就原样返回：根 data-chart 是 line / bar（柱线组合图的折线系列）
 * 或没写；没有 translate / scale / matrix 变换（坐标不在根坐标系）；同一系列各点 x 互不相同。
 * 补线只对单系列 `data-chart="line"` 做（多系列无法可靠判断该用什么颜色）。
 */
export type LineStraightenResult = {
  code: string;
  /** 改写 / 补上的数据线（含面积）条数。 */
  fixed: number;
};

/** 数据线首末端点与数据点重合的容差（px）。 */
const ENDPOINT_TOL_PX = 4;
/** 顶点算作「落在数据点上」的容差（px）。 */
const VERTEX_TOL_PX = 1.5;
const DEFAULT_COLOR = 'var(--accent-fill)';

type Pt = { x: number; y: number };
type DataPoint = Pt & { index: number; series: string; tag: string };
type Shape = {
  kind: 'path' | 'polyline';
  tag: string;
  index: number;
  vertices: Pt[];
  closed: boolean;
  hasCurve: boolean;
};

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const numAttr = (tag: string, name: string): number | null => {
  const raw = attr(tag, name);
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const round = (value: number): number => Math.round(value * 100) / 100;
const near = (a: Pt, b: Pt, tol: number): boolean => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
const fmt = (p: Pt): string => `${round(p.x)},${round(p.y)}`;

const PARAMS: Record<string, number> = { m: 2, l: 2, t: 2, h: 1, v: 1, c: 6, s: 4, q: 4, a: 7, z: 0 };

/** 解析 path d 的各段终点（绝对坐标）。认不出的写法返回 null。 */
export const parsePathVertices = (d: string): { vertices: Pt[]; closed: boolean; hasCurve: boolean } | null => {
  const tokens = [...d.matchAll(/([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g)];
  const vertices: Pt[] = [];
  let closed = false;
  let hasCurve = false;
  let cmd = '';
  let cur: Pt = { x: 0, y: 0 };
  let start: Pt = { x: 0, y: 0 };
  let i = 0;
  while (i < tokens.length) {
    if (tokens[i][1]) {
      cmd = tokens[i][1];
      i += 1;
      if (cmd.toLowerCase() === 'z') {
        closed = true;
        cur = start;
        continue;
      }
    } else if (!cmd) {
      return null;
    }
    const lower = cmd.toLowerCase();
    const count = PARAMS[lower];
    const nums: number[] = [];
    for (let k = 0; k < count; k += 1) {
      const token = tokens[i + k];
      if (!token || token[1]) return null;
      nums.push(Number.parseFloat(token[2]));
    }
    i += count;
    const rel = cmd !== cmd.toUpperCase();
    let next: Pt;
    if (lower === 'h') next = { x: rel ? cur.x + nums[0] : nums[0], y: cur.y };
    else if (lower === 'v') next = { x: cur.x, y: rel ? cur.y + nums[0] : nums[0] };
    else {
      const ex = nums[count - 2];
      const ey = nums[count - 1];
      next = rel ? { x: cur.x + ex, y: cur.y + ey } : { x: ex, y: ey };
    }
    if ('cstqa'.includes(lower)) hasCurve = true;
    if (lower === 'm') {
      start = next;
      // M 之后的隐式坐标按 L 处理。
      cmd = rel ? 'l' : 'L';
    }
    vertices.push(next);
    cur = next;
  }
  return vertices.length > 0 ? { vertices, closed, hasCurve } : null;
};

const parsePolylinePoints = (raw: string): Pt[] | null => {
  const nums = raw.trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (nums.length < 4 || nums.length % 2 !== 0 || !nums.every(Number.isFinite)) return null;
  const points: Pt[] = [];
  for (let k = 0; k < nums.length; k += 2) points.push({ x: nums[k], y: nums[k + 1] });
  return points;
};

/** defs / marker 等不参与绘制坐标的区间。 */
const excludedRanges = (svg: string): Array<[number, number]> =>
  [...svg.matchAll(/<(defs|marker|clipPath|mask|pattern)\b[\s\S]*?<\/\1>/gi)]
    .map(match => [match.index ?? 0, (match.index ?? 0) + match[0].length] as [number, number]);

const inRanges = (index: number, ranges: Array<[number, number]>): boolean =>
  ranges.some(([from, to]) => index >= from && index < to);

const parseShapes = (svg: string, ranges: Array<[number, number]>): Shape[] => {
  const shapes: Shape[] = [];
  for (const match of svg.matchAll(/<(path|polyline)\b[^>]*>/gi)) {
    const index = match.index ?? 0;
    const tag = match[0];
    if (inRanges(index, ranges)) continue;
    if (/marker-(?:start|end|mid)/i.test(tag)) continue; // 带箭头的是连线，不是数据线
    if (match[1].toLowerCase() === 'polyline') {
      const vertices = parsePolylinePoints(attr(tag, 'points') ?? '');
      if (vertices) shapes.push({ kind: 'polyline', tag, index, vertices, closed: false, hasCurve: false });
      continue;
    }
    const parsed = parsePathVertices(attr(tag, 'd') ?? '');
    if (parsed) shapes.push({ kind: 'path', tag, index, ...parsed });
  }
  return shapes;
};

const parseDataPoints = (svg: string, ranges: Array<[number, number]>): DataPoint[] => {
  const points: DataPoint[] = [];
  for (const match of svg.matchAll(/<circle\b[^>]*>/gi)) {
    const tag = match[0];
    const index = match.index ?? 0;
    if (inRanges(index, ranges) || attr(tag, 'data-x') == null) continue;
    if (/stroke-dasharray/i.test(tag)) continue; // 环形图段
    const cx = numAttr(tag, 'cx');
    const cy = numAttr(tag, 'cy');
    if (cx == null || cy == null) continue;
    points.push({ x: cx, y: cy, index, series: attr(tag, 'data-series') ?? '', tag });
  }
  return points;
};

const throughAll = (vertices: Pt[], points: Pt[]): boolean =>
  points.every(point => vertices.some(vertex => near(vertex, point, VERTEX_TOL_PX)));

const lineD = (points: Pt[]): string => `M${points.map(fmt).join(' L')}`;

/** 圆点颜色：自身 fill，没写时取包着它的最近一个 <g> 的 fill。 */
const circleColor = (svg: string, point: DataPoint): string | null =>
  ownFill(point.tag) ?? enclosingGroupFill(svg, point.index);

const enclosingGroupFill = (svg: string, index: number): string | null => {
  const before = svg.slice(0, index);
  const stack: string[] = [];
  for (const match of before.matchAll(/<g\b[^>]*>|<\/g>/gi)) {
    if (match[0].startsWith('</')) stack.pop();
    else stack.push(match[0]);
  }
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const fill = ownFill(stack[i]);
    if (fill) return fill;
  }
  return null;
};

const ownFill = (tag: string): string | null => {
  const fromStyle = /(?:^|[;\s])fill\s*:\s*([^;"]+)/i.exec(attr(tag, 'style') ?? '')?.[1]?.trim();
  const value = fromStyle ?? attr(tag, 'fill');
  return value && value !== 'none' ? value : null;
};

const setAttr = (tag: string, name: string, value: string): string =>
  tag.replace(new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i'), `$1${value}$2`);

const fixSvg = (svg: string, allowSmooth: boolean): { svg: string; fixed: number } => {
  const unchanged = { svg, fixed: 0 };
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const chart = (attr(root, 'data-chart') ?? '').toLowerCase();
  if (chart && chart !== 'line' && chart !== 'bar') return unchanged;
  if (/<(?:g|circle|path|polyline)\b[^>]*\stransform\s*=\s*"[^"]*(?:translate|scale|matrix)/i.test(svg)) return unchanged;

  const ranges = excludedRanges(svg);
  const points = parseDataPoints(svg, ranges);
  if (points.length < 2) return unchanged;
  const shapes = parseShapes(svg, ranges);

  const bySeries = new Map<string, DataPoint[]>();
  for (const point of points) bySeries.set(point.series, [...(bySeries.get(point.series) ?? []), point]);

  /** 原 tag → 新 tag；插入：在原文 index 处插入的内容。 */
  const replacements = new Map<number, { from: string; to: string }>();
  const inserts: Array<{ index: number; text: string }> = [];
  const used = new Set<number>();

  for (const seriesPoints of bySeries.values()) {
    if (seriesPoints.length < 2) continue;
    const sorted = [...seriesPoints].sort((a, b) => a.x - b.x);
    if (sorted.some((point, i) => i > 0 && point.x - sorted[i - 1].x < VERTEX_TOL_PX)) continue;
    const first = sorted[0];
    const last = sorted[sorted.length - 1];

    const line = shapes.find(shape => !used.has(shape.index) && !shape.closed && shape.vertices.length >= 2 && (() => {
      const a = shape.vertices[0];
      const b = shape.vertices[shape.vertices.length - 1];
      return (near(a, first, ENDPOINT_TOL_PX) && near(b, last, ENDPOINT_TOL_PX))
        || (near(a, last, ENDPOINT_TOL_PX) && near(b, first, ENDPOINT_TOL_PX));
    })());

    if (line) {
      used.add(line.index);
      const passes = throughAll(line.vertices, sorted);
      const alreadyStraight = !line.hasCurve && passes && line.vertices.length === sorted.length;
      const keepSmooth = allowSmooth && line.hasCurve && passes;
      if (!alreadyStraight && !keepSmooth) {
        const to = line.kind === 'polyline'
          ? setAttr(line.tag, 'points', sorted.map(fmt).join(' '))
          : setAttr(line.tag, 'd', lineD(sorted));
        replacements.set(line.index, { from: line.tag, to });
      }
    } else {
      // 没有首尾对得上的数据线：已有别的线经过其中两个以上的点（画法特殊）就不动。
      const touched = shapes.some(shape => sorted.filter(point =>
        shape.vertices.some(vertex => near(vertex, point, VERTEX_TOL_PX))).length >= 2);
      const segments = [...svg.matchAll(/<line\b[^>]*>/gi)].some((match) => {
        const p1 = { x: numAttr(match[0], 'x1') ?? NaN, y: numAttr(match[0], 'y1') ?? NaN };
        const p2 = { x: numAttr(match[0], 'x2') ?? NaN, y: numAttr(match[0], 'y2') ?? NaN };
        return sorted.some(a => near(a, p1, VERTEX_TOL_PX)) && sorted.some(b => near(b, p2, VERTEX_TOL_PX));
      });
      if (!touched && !segments && chart === 'line' && bySeries.size === 1) {
        const color = circleColor(svg, first) ?? DEFAULT_COLOR;
        // 插在第一个与数据点同圆心的 <circle> 之前（模型常先画可见圆点、再叠 data-x 热区圆），
        // 让线压在点下面。
        const before = Math.min(
          ...seriesPoints.map(point => point.index),
          ...[...svg.matchAll(/<circle\b[^>]*>/gi)]
            .filter(match => !inRanges(match.index ?? 0, ranges) && sorted.some(point =>
              near(point, { x: numAttr(match[0], 'cx') ?? NaN, y: numAttr(match[0], 'cy') ?? NaN }, VERTEX_TOL_PX)))
            .map(match => match.index ?? 0),
        );
        inserts.push({
          index: before,
          text: `<path d="${lineD(sorted)}" fill="none" stroke="${color}" stroke-width="1.5" `
            + 'stroke-linejoin="round" stroke-linecap="round" data-nw-line=""/>',
        });
      }
    }

    // 折线下方的浅色面积：闭合、横向跨度与数据线一致、含曲线 → 按直线围合重写。
    for (const area of shapes) {
      if (used.has(area.index) || !area.closed || !area.hasCurve) continue;
      const xs = area.vertices.map(v => v.x);
      if (Math.abs(Math.min(...xs) - first.x) > ENDPOINT_TOL_PX || Math.abs(Math.max(...xs) - last.x) > ENDPOINT_TOL_PX) continue;
      if (allowSmooth && throughAll(area.vertices, sorted)) continue;
      const baseY = Math.max(...area.vertices.map(v => v.y));
      if (baseY < Math.max(...sorted.map(p => p.y)) - VERTEX_TOL_PX) continue;
      used.add(area.index);
      const d = `${lineD(sorted)} L${fmt({ x: last.x, y: baseY })} L${fmt({ x: first.x, y: baseY })} Z`;
      replacements.set(area.index, { from: area.tag, to: setAttr(area.tag, 'd', d) });
    }
  }

  const fixed = replacements.size + inserts.length;
  if (fixed === 0) return unchanged;
  const edits = [
    ...[...replacements.entries()].map(([index, r]) => ({ index, remove: r.from.length, text: r.to })),
    ...inserts.map(insert => ({ index: insert.index, remove: 0, text: insert.text })),
  ].sort((a, b) => b.index - a.index);
  let out = svg;
  for (const edit of edits) out = out.slice(0, edit.index) + edit.text + out.slice(edit.index + edit.remove);
  return { svg: out, fixed };
};

/**
 * @param allowSmooth 说明书明确要求平滑 / 曲线时传 true：经过每个数据点的曲线保留。
 */
export const straightenWidgetDataLines = (widgetCode: string, allowSmooth = false): LineStraightenResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixSvg(svg, allowSmooth);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};

/** 说明书是否明确要求平滑曲线。 */
export const briefRequestsSmoothLine = (brief: string): boolean => /平滑|曲线|smooth|spline/i.test(brief);
