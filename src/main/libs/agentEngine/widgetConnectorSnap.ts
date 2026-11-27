/**
 * 出图后程序修正连线端点（2026-11-21）。
 *
 * 出图模型常把带箭头连线的端点写得离节点边差几到十几像素（给箭头「留位置」、或者
 * 坐标估错），肉眼看就是「线没连上」。这类误差不需要再让模型重画：找到离端点最近的
 * 节点边，把端点挪上去即可，几乎零耗时。
 *
 * 判据与几何校验（canvasGeometryValidator 的 connector-endpoint-off-node）同源：
 *  - 只处理带 marker-end 的连线（自身或继承外层 `<g>`）——它们才是「连线」，坐标轴、
 *    网格线不带箭头，不动；
 *  - 端点离某个形状边 ≤ ENDPOINT_NEAR_MISS_PX 才吸附，更远的视为有意指向空白，不动；
 *  - 已在边上（≤ ENDPOINT_ON_EDGE_TOLERANCE_PX）的不动；
 *  - 有 transform 的图整张跳过（坐标不在根坐标系里，按字面值改会改错）。
 *
 * 保持正交：最后一段是竖线时只改 y（吸到竖线穿过的那条上/下边），横线时只改 x；
 * 斜线才取边界上的最近点。起点按同样规则吸附（线从节点边上出发）。
 */

import {
  buildInheritedMarkerLookup,
  closestOnShapeBoundary,
  ENDPOINT_NEAR_MISS_PX,
  ENDPOINT_ON_EDGE_TOLERANCE_PX,
  MARKER_END_ATTR_RE,
  parseShapes,
  readOwnMarker,
  type Shape,
  stripDefinitions,
  tracePathPoints,
} from './canvasGeometryValidator';

type Point = [number, number];

export type ConnectorSnapResult = {
  code: string;
  /** 被挪动的端点个数（起点 + 终点分别计）。 */
  snapped: number;
};

const formatCoord = (value: number): string => String(Math.round(value * 10) / 10);

const readNum = (attrs: string, name: string): number | null => {
  const match = new RegExp(`\\b${name}="(-?[\\d.]+)"`).exec(attrs);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
};

const setNum = (attrs: string, name: string, value: number): string =>
  attrs.replace(new RegExp(`(\\b${name}=")(-?[\\d.]+)(")`), `$1${formatCoord(value)}$3`);

/** 竖线 x 与形状边界的交点 y 坐标。 */
const verticalCrossings = (x: number, shape: Shape): number[] => {
  if (shape.kind === 'rect') {
    return x >= shape.x && x <= shape.x + shape.w ? [shape.y, shape.y + shape.h] : [];
  }
  if (shape.kind === 'circle') {
    const dx = Math.abs(x - shape.cx);
    if (dx > shape.r) return [];
    const dy = Math.sqrt(shape.r * shape.r - dx * dx);
    return [shape.cy - dy, shape.cy + dy];
  }
  const ys: number[] = [];
  const { points } = shape;
  for (let i = 0; i < points.length; i += 1) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    if (ax === bx) continue;
    if (x < Math.min(ax, bx) || x > Math.max(ax, bx)) continue;
    ys.push(ay + ((x - ax) / (bx - ax)) * (by - ay));
  }
  return ys;
};

/** 横线 y 与形状边界的交点 x 坐标。 */
const horizontalCrossings = (y: number, shape: Shape): number[] => {
  if (shape.kind === 'rect') {
    return y >= shape.y && y <= shape.y + shape.h ? [shape.x, shape.x + shape.w] : [];
  }
  if (shape.kind === 'circle') {
    const dy = Math.abs(y - shape.cy);
    if (dy > shape.r) return [];
    const dx = Math.sqrt(shape.r * shape.r - dy * dy);
    return [shape.cx - dx, shape.cx + dx];
  }
  const xs: number[] = [];
  const { points } = shape;
  for (let i = 0; i < points.length; i += 1) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    if (ay === by) continue;
    if (y < Math.min(ay, by) || y > Math.max(ay, by)) continue;
    xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
  }
  return xs;
};

/**
 * 端点 `point` 沿相邻点 `neighbor` 方向的吸附目标；不需要或不该动时返回 null。
 */
const snapPoint = (point: Point, neighbor: Point, shapes: Shape[]): Point | null => {
  const [x, y] = point;
  let best: Point | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  const consider = (candidate: Point) => {
    const distance = Math.hypot(candidate[0] - x, candidate[1] - y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  };
  if (neighbor[0] === x) {
    for (const shape of shapes) for (const cy of verticalCrossings(x, shape)) consider([x, cy]);
  } else if (neighbor[1] === y) {
    for (const shape of shapes) for (const cx of horizontalCrossings(y, shape)) consider([cx, y]);
  } else {
    for (const shape of shapes) consider(closestOnShapeBoundary(x, y, shape));
  }
  if (!best) return null;
  if (bestDistance <= ENDPOINT_ON_EDGE_TOLERANCE_PX || bestDistance > ENDPOINT_NEAR_MISS_PX) return null;
  return best;
};

/** 吸附一条折线的首尾端点；没变化返回 null。 */
const snapPolyline = (points: Point[], shapes: Shape[]): { points: Point[]; moved: number } | null => {
  if (points.length < 2) return null;
  const next = points.map(([px, py]) => [px, py] as Point);
  let moved = 0;
  const last = next.length - 1;
  const end = snapPoint(next[last], next[last - 1], shapes);
  if (end) {
    next[last] = end;
    moved += 1;
  }
  const start = snapPoint(next[0], next[1], shapes);
  if (start) {
    next[0] = start;
    moved += 1;
  }
  return moved > 0 ? { points: next, moved } : null;
};

const toPathData = (points: Point[]): string =>
  points.map(([px, py], index) => `${index === 0 ? 'M' : 'L'}${formatCoord(px)} ${formatCoord(py)}`).join(' ');

const toPointList = (points: Point[]): string =>
  points.map(([px, py]) => `${formatCoord(px)},${formatCoord(py)}`).join(' ');

/** `<defs>…</defs>` 的区间：里面的 marker 形状不是连线，跳过。 */
const definitionRanges = (svg: string): Array<[number, number]> => {
  const ranges: Array<[number, number]> = [];
  const re = /<defs\b[\s\S]*?<\/defs>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg))) ranges.push([match.index, match.index + match[0].length]);
  return ranges;
};

const snapSvg = (svg: string): ConnectorSnapResult => {
  const body = stripDefinitions(svg);
  if (/<(?:g|rect|line|path|polyline|polygon|circle)\b[^>]*\btransform\s*=/i.test(body)) {
    return { code: svg, snapped: 0 };
  }
  const shapes = parseShapes(body);
  if (shapes.length === 0) return { code: svg, snapped: 0 };
  const defs = definitionRanges(svg);
  const inheritsEndArrow = buildInheritedMarkerLookup(svg, MARKER_END_ATTR_RE);
  let snapped = 0;
  const code = svg.replace(/<(line|path|polyline)\b([^>]*?)(\/?)>/gi, (whole, tag: string, attrs: string, selfClose: string, offset: number) => {
    if (defs.some(([from, to]) => offset >= from && offset < to)) return whole;
    const hasArrow = readOwnMarker(attrs, MARKER_END_ATTR_RE) ?? inheritsEndArrow(offset);
    if (!hasArrow) return whole;
    const kind = tag.toLowerCase();
    if (kind === 'line') {
      const x1 = readNum(attrs, 'x1');
      const y1 = readNum(attrs, 'y1');
      const x2 = readNum(attrs, 'x2');
      const y2 = readNum(attrs, 'y2');
      if (x1 == null || y1 == null || x2 == null || y2 == null) return whole;
      const result = snapPolyline([[x1, y1], [x2, y2]], shapes);
      if (!result) return whole;
      snapped += result.moved;
      const [[nx1, ny1], [nx2, ny2]] = result.points;
      let next = attrs;
      next = setNum(next, 'x1', nx1);
      next = setNum(next, 'y1', ny1);
      next = setNum(next, 'x2', nx2);
      next = setNum(next, 'y2', ny2);
      return `<${tag}${next}${selfClose}>`;
    }
    if (kind === 'path') {
      const dMatch = /\bd="([^"]*)"/.exec(attrs);
      // 闭合路径（Z）不是连线；曲线 tracePathPoints 返回 null，同样跳过。
      if (!dMatch || /[Zz]/.test(dMatch[1])) return whole;
      const points = tracePathPoints(dMatch[1]);
      if (!points) return whole;
      const result = snapPolyline(points, shapes);
      if (!result) return whole;
      snapped += result.moved;
      return `<${tag}${attrs.replace(dMatch[0], `d="${toPathData(result.points)}"`)}${selfClose}>`;
    }
    const pointsMatch = /\bpoints="([^"]*)"/.exec(attrs);
    if (!pointsMatch) return whole;
    const numbers = (pointsMatch[1].match(/-?\d*\.?\d+/g) ?? []).map(Number.parseFloat);
    const points: Point[] = [];
    for (let i = 0; i + 1 < numbers.length; i += 2) points.push([numbers[i], numbers[i + 1]]);
    const result = snapPolyline(points, shapes);
    if (!result) return whole;
    snapped += result.moved;
    return `<${tag}${attrs.replace(pointsMatch[0], `points="${toPointList(result.points)}"`)}${selfClose}>`;
  });
  return { code, snapped };
};

/**
 * 修正 widget 代码里所有 `<svg>` 的连线端点。不是 SVG、或没有可修正的端点时原样返回。
 */
export const snapWidgetConnectors = (widgetCode: string): ConnectorSnapResult => {
  let snapped = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = snapSvg(svg);
    snapped += result.snapped;
    return result.code;
  });
  return { code, snapped };
};
