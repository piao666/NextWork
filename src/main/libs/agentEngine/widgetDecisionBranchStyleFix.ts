import {
  buildInheritedMarkerLookup,
  closestOnShapeBoundary,
  MARKER_END_ATTR_RE,
  parseShapes,
  parseTextElements,
  readOwnMarker,
  type Shape,
  stripDefinitions,
  tracePathPoints,
} from './canvasGeometryValidator';

type Point = [number, number];
type Bbox = { x: number; y: number; w: number; h: number };
type Diamond = Extract<Shape, { kind: 'polygon' }>;

type Connector = {
  offset: number;
  end: number;
  whole: string;
  tag: string;
  attrs: string;
  selfClose: string;
  points: Point[];
};

type Replacement = {
  start: number;
  end: number;
  value: string;
};

export type DecisionBranchStyleFixResult = {
  code: string;
  fixedEdges: number;
  fixedLabels: number;
};

const ABNORMAL_COLOR = 'var(--viz-danger)';
const ABNORMAL_DASH = '4 3';
const DECISION_ATTACH_PAD_PX = 4;
const LABEL_MAX_DISTANCE_PX = 36;
const LABEL_DISTANCE_TIE_PX = 2;

const readNumber = (attrs: string, name: string): number | null => {
  const match = new RegExp(`\\b${name}\\s*=\\s*["'](-?\\d*\\.?\\d+(?:e-?\\d+)?)["']`, 'i').exec(attrs);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
};

const readAttribute = (attrs: string, name: string): string | null =>
  new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i').exec(attrs)?.[2] ?? null;

const parsePointList = (raw: string): Point[] => {
  const numbers = (raw.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) ?? []).map(Number.parseFloat);
  const points: Point[] = [];
  for (let index = 0; index + 1 < numbers.length; index += 2) {
    if (Number.isFinite(numbers[index]) && Number.isFinite(numbers[index + 1])) {
      points.push([numbers[index], numbers[index + 1]]);
    }
  }
  return points;
};

const definitionRanges = (svg: string): Array<[number, number]> => {
  const ranges: Array<[number, number]> = [];
  const re = /<defs\b[\s\S]*?<\/defs>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg))) ranges.push([match.index, match.index + match[0].length]);
  return ranges;
};

const parseArrowConnectors = (svg: string): Connector[] => {
  const ranges = definitionRanges(svg);
  const inheritedMarker = buildInheritedMarkerLookup(svg, MARKER_END_ATTR_RE);
  const connectors: Connector[] = [];
  const re = /<(line|path|polyline)\b([^>]*?)(\/?)>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg))) {
    const offset = match.index;
    if (ranges.some(([from, to]) => offset >= from && offset < to)) continue;
    const attrs = match[2] ?? '';
    const hasArrow = readOwnMarker(attrs, MARKER_END_ATTR_RE) ?? inheritedMarker(offset);
    if (!hasArrow) continue;
    const tag = match[1].toLowerCase();
    let points: Point[] | null = null;
    if (tag === 'line') {
      const x1 = readNumber(attrs, 'x1');
      const y1 = readNumber(attrs, 'y1');
      const x2 = readNumber(attrs, 'x2');
      const y2 = readNumber(attrs, 'y2');
      if (x1 != null && y1 != null && x2 != null && y2 != null) points = [[x1, y1], [x2, y2]];
    } else if (tag === 'path') {
      const d = readAttribute(attrs, 'd');
      if (d && !/[Zz]/.test(d)) points = tracePathPoints(d);
    } else {
      const raw = readAttribute(attrs, 'points');
      if (raw) points = parsePointList(raw);
    }
    if (!points || points.length < 2) continue;
    connectors.push({
      offset,
      end: offset + match[0].length,
      whole: match[0],
      tag: match[1],
      attrs,
      selfClose: match[3] ?? '',
      points,
    });
  }
  return connectors;
};

const isDiamond = (points: Point[]): boolean => {
  if (points.length !== 4) return false;
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const expected: Point[] = [[centerX, minY], [maxX, centerY], [centerX, maxY], [minX, centerY]];
  return expected.every(([expectedX, expectedY]) => points.some(([x, y]) =>
    Math.abs(x - expectedX) <= 2 && Math.abs(y - expectedY) <= 2));
};

const pointInPolygon = ([x, y]: Point, points: Point[]): boolean => {
  let inside = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const [currentX, currentY] = points[index];
    const [previousX, previousY] = points[previous];
    if ((currentY > y) !== (previousY > y)
      && x < ((previousX - currentX) * (y - currentY)) / (previousY - currentY) + currentX) {
      inside = !inside;
    }
  }
  return inside;
};

const touchesDiamond = (point: Point, diamond: Diamond): boolean => {
  if (pointInPolygon(point, diamond.points)) return true;
  const boundary = closestOnShapeBoundary(point[0], point[1], diamond);
  return Math.hypot(boundary[0] - point[0], boundary[1] - point[1]) <= DECISION_ATTACH_PAD_PX;
};

const closestOnSegment = (point: Point, start: Point, end: Point): Point => {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  const ratio = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
    ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSquared));
  return [start[0] + ratio * dx, start[1] + ratio * dy];
};

const distanceToSegment = (point: Point, start: Point, end: Point): number => {
  const closest = closestOnSegment(point, start, end);
  return Math.hypot(point[0] - closest[0], point[1] - closest[1]);
};

const pointInBox = ([x, y]: Point, box: Bbox): boolean =>
  x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;

const orientation = (a: Point, b: Point, c: Point): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

const pointOnSegment = (point: Point, start: Point, end: Point): boolean =>
  Math.abs(orientation(start, end, point)) < 1e-9
  && point[0] >= Math.min(start[0], end[0]) && point[0] <= Math.max(start[0], end[0])
  && point[1] >= Math.min(start[1], end[1]) && point[1] <= Math.max(start[1], end[1]);

const segmentsIntersect = (a: Point, b: Point, c: Point, d: Point): boolean => {
  const first = orientation(a, b, c);
  const second = orientation(a, b, d);
  const third = orientation(c, d, a);
  const fourth = orientation(c, d, b);
  if ((first > 0 && second < 0 || first < 0 && second > 0)
    && (third > 0 && fourth < 0 || third < 0 && fourth > 0)) return true;
  return pointOnSegment(c, a, b) || pointOnSegment(d, a, b)
    || pointOnSegment(a, c, d) || pointOnSegment(b, c, d);
};

const segmentIntersectsBox = (start: Point, end: Point, box: Bbox): boolean => {
  if (pointInBox(start, box) || pointInBox(end, box)) return true;
  const topLeft: Point = [box.x, box.y];
  const topRight: Point = [box.x + box.w, box.y];
  const bottomRight: Point = [box.x + box.w, box.y + box.h];
  const bottomLeft: Point = [box.x, box.y + box.h];
  return segmentsIntersect(start, end, topLeft, topRight)
    || segmentsIntersect(start, end, topRight, bottomRight)
    || segmentsIntersect(start, end, bottomRight, bottomLeft)
    || segmentsIntersect(start, end, bottomLeft, topLeft);
};

const distanceFromBoxToPolyline = (box: Bbox, points: Point[]): number => {
  const corners: Point[] = [
    [box.x, box.y],
    [box.x + box.w, box.y],
    [box.x + box.w, box.y + box.h],
    [box.x, box.y + box.h],
  ];
  let nearest = Number.POSITIVE_INFINITY;
  for (let index = 0; index + 1 < points.length; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    if (segmentIntersectsBox(start, end, box)) return 0;
    for (const corner of corners) nearest = Math.min(nearest, distanceToSegment(corner, start, end));
    for (const point of [start, end]) {
      const dx = Math.max(box.x - point[0], 0, point[0] - (box.x + box.w));
      const dy = Math.max(box.y - point[1], 0, point[1] - (box.y + box.h));
      nearest = Math.min(nearest, Math.hypot(dx, dy));
    }
  }
  return nearest;
};

const removeAttribute = (attrs: string, property: string): string =>
  attrs.replace(new RegExp(`\\s+${property}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'gi'), '');

const setInlineStyles = (attrs: string, styles: Record<string, string>): string => {
  const properties = new Set(Object.keys(styles).map(property => property.toLowerCase()));
  let next = attrs;
  for (const property of properties) next = removeAttribute(next, property);
  const styleRe = /\s+style\s*=\s*(["'])(.*?)\1/i;
  const styleMatch = styleRe.exec(next);
  const declarations = (styleMatch?.[2] ?? '')
    .split(';')
    .map(declaration => declaration.trim())
    .filter(Boolean)
    .filter(declaration => {
      const property = /^([^:]+):/.exec(declaration)?.[1].trim().toLowerCase();
      return property == null || !properties.has(property);
    });
  for (const [property, value] of Object.entries(styles)) declarations.push(`${property}: ${value}`);
  const styleAttribute = ` style="${declarations.join('; ')}"`;
  return styleMatch ? next.replace(styleRe, styleAttribute) : `${next}${styleAttribute}`;
};

const styleConnector = (connector: Connector): string => {
  const attrs = setInlineStyles(connector.attrs, {
    stroke: ABNORMAL_COLOR,
    'stroke-dasharray': ABNORMAL_DASH,
    'vector-effect': 'non-scaling-stroke',
  });
  return `<${connector.tag}${attrs}${connector.selfClose}>`;
};

const styleLabel = (attrs: string, content: string): string =>
  `<text${setInlineStyles(attrs, { fill: ABNORMAL_COLOR })}>${content}</text>`;

const applyReplacements = (source: string, replacements: Replacement[]): string =>
  [...replacements]
    .sort((left, right) => right.start - left.start)
    .reduce((result, replacement) =>
      `${result.slice(0, replacement.start)}${replacement.value}${result.slice(replacement.end)}`, source);

const fixSvg = (svg: string): DecisionBranchStyleFixResult => {
  if (/<svg\b[^>]*\bdata-chart\s*=/i.test(svg) || /\bdata-x\s*=/.test(svg)) {
    return { code: svg, fixedEdges: 0, fixedLabels: 0 };
  }
  const body = stripDefinitions(svg);
  if (/<(?:g|rect|line|path|polyline|polygon|circle|text)\b[^>]*\btransform\s*=/i.test(body)) {
    return { code: svg, fixedEdges: 0, fixedLabels: 0 };
  }

  const diamonds = parseShapes(body)
    .filter((shape): shape is Diamond => shape.kind === 'polygon' && isDiamond(shape.points));
  const connectors = parseArrowConnectors(svg);
  const outgoing = connectors.filter(connector => diamonds.some(diamond =>
    touchesDiamond(connector.points[0], diamond)
      && !touchesDiamond(connector.points[connector.points.length - 1], diamond)));
  const parsedLabels = new Map(parseTextElements(svg)
    .filter(text => text.content.trim() === '否')
    .map(text => [text.offset, text]));
  const edgeOffsets = new Set<number>();
  const replacements: Replacement[] = [];
  let fixedLabels = 0;

  const textRe = /<text\b([^>]*)>([^<]*)<\/text>/gi;
  let textMatch: RegExpExecArray | null;
  while ((textMatch = textRe.exec(svg))) {
    const content = textMatch[2] ?? '';
    if (content.trim() !== '否') continue;
    const styled = styleLabel(textMatch[1] ?? '', content);
    if (styled !== textMatch[0]) {
      replacements.push({ start: textMatch.index, end: textMatch.index + textMatch[0].length, value: styled });
      fixedLabels += 1;
    }

    const parsed = parsedLabels.get(textMatch.index);
    if (!parsed || diamonds.some(diamond => pointInPolygon([
      parsed.bbox.x + parsed.bbox.w / 2,
      parsed.bbox.y + parsed.bbox.h / 2,
    ], diamond.points))) continue;
    const ranked = outgoing
      .map(connector => ({ connector, distance: distanceFromBoxToPolyline(parsed.bbox, connector.points) }))
      .sort((left, right) => left.distance - right.distance);
    const nearest = ranked[0];
    if (!nearest || nearest.distance > LABEL_MAX_DISTANCE_PX) continue;
    const second = ranked[1];
    if (second && second.distance - nearest.distance <= LABEL_DISTANCE_TIE_PX) continue;
    edgeOffsets.add(nearest.connector.offset);
  }

  let fixedEdges = 0;
  for (const connector of outgoing) {
    if (!edgeOffsets.has(connector.offset)) continue;
    const styled = styleConnector(connector);
    if (styled === connector.whole) continue;
    replacements.push({ start: connector.offset, end: connector.end, value: styled });
    fixedEdges += 1;
  }

  return { code: applyReplacements(svg, replacements), fixedEdges, fixedLabels };
};

/**
 * 把所有精确标签「否」统一设为异常红色，并在能够唯一定位判定出边时把对应箭头线改成红色虚线。
 * 数据图、含 transform 的 SVG，以及无法唯一归属的连线保持不动。
 */
export const fixWidgetDecisionBranchStyles = (widgetCode: string): DecisionBranchStyleFixResult => {
  let fixedEdges = 0;
  let fixedLabels = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixSvg(svg);
    fixedEdges += result.fixedEdges;
    fixedLabels += result.fixedLabels;
    return result.code;
  });
  return { code, fixedEdges, fixedLabels };
};
