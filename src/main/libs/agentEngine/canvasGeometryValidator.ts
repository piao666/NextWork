import { CanvasDataLabelGeometry, CanvasLabelGeometry } from '../../../shared/canvas/constants';
import { readCanvasDocumentHtmlFromDisk } from '../canvasDocumentFetcher';

/**
 * Canvas Widget 几何校验（2026-11-16 新增）。
 *
 * 背景：提示词里「标签不压线」是形容词式规则，模型心算坐标必然有随机性 ——
 * 2026-11-16 实测两张状态机，「支付」标签压在连线中点、「超时」标签贴着横线、
 * 「超时未支付」标签贴着节点框边。这是第八次同类教训：坐标计算靠提示词约束
 * 上限约 70%，剩下的漏必须代码兜底。
 *
 * 挂载点：openclawRuntimeAdapter 的 handleChatFinal —— 本轮有 show_widget
 * 调用时，读 canvas 文档 HTML，提取 SVG 做几何校验；发现重叠则走
 * maybeAutoRetryTurn 重驱（与裸 SVG 检测同一条链路），重发时把结构化错误
 * （哪个标签、和哪条线/框、差多少像素）带给模型，模型修正一次就过。
 *
 * 校验范围（刻意取窄，只查实测踩过坑的形态）：
 *   1. 文字 bbox 与线段相交（标签压线）
 *   2. 文字 bbox 与节点框相交（标签贴框/文字溢出框）
 *   3. 文字 bbox 超出 viewBox（越界）
 *   4. 带 marker-end 的连线终点没落在任何节点边上（箭头悬空 / 扎进框里，2026-11-20）
 *   5. 文字与文字互相重叠（2026-11-23 柱线组合图「78元」「1.8万单」叠字）
 *   6. 数据折线穿过文字（2026-11-23 同一现场；只认串起 data-x 数据点的折线）
 *
 * 不查：颜色、token、语义 —— 那些提示词已覆盖且不影响可读性。
 */

interface SvgTextElement {
  content: string;
  x: number;
  y: number;
  fontSize: number;
  anchor: 'start' | 'middle' | 'end';
  /** 估算 bbox：x, y, width, height（y 是基线，bbox 上移 fontSize*0.8）。 */
  bbox: { x: number; y: number; w: number; h: number };
}

interface SvgRectElement {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SvgLineElement {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /**
   * 是否带箭头（自身或外层 `<g>` 上的 marker-end / marker-start，`none` 不算）。
   * 2026-11-17（会话 b7027e6e）：只有带箭头的线才是流程图「连线」，标签压线检查
   * 只对它做；坐标轴 / 网格线 / 图例色块都不带箭头，贴着它们写字是数据图正常排版。
   */
  hasArrow: boolean;
}

export interface CanvasGeometryIssue {
  kind:
    | 'text-line-overlap'
    | 'text-rect-overlap'
    | 'text-outside-viewbox'
    | 'text-tight-gap'
    | 'text-text-overlap'
    | 'data-line-through-text'
    | 'connector-endpoint-off-node'
    | 'connector-through-node'
    | 'node-overlap'
    | 'node-outside-container';
  description: string;
  /**
   * 严重问题：用户一眼能看出来的错（字出画布、字压进节点框、线穿过字）。
   * 不严重的是「离得太近」类（标签距线 < 12px、窄间隙、端点差几像素）——
   * 出图委派模式下只有严重问题才触发几何重驱，见 openclawRuntimeAdapter。
   */
  severe: boolean;
}

export interface CanvasGeometryReport {
  documentPath: string;
  issues: CanvasGeometryIssue[];
}

const SVG_TEXT_RE = /<text\b([^>]*)>([^<]*)<\/text>/gi;
const SVG_RECT_RE = /<rect\b([^>]*)\/?>/gi;
const SVG_LINE_RE = /<line\b([^>]*)\/?>/gi;
const SVG_PATH_LINE_RE = /<path\b([^>]*\bd="([^"]*)"[^>]*)\/?>/gi;
const VIEWBOX_RE = /viewBox="0 0 ([\d.]+) ([\d.]+)"/i;

const num = (attrs: string, name: string): number | null => {
  const match = new RegExp(`\\b${name}="(-?[\\d.]+)"`).exec(attrs);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
};

/** 数值同源见 shared/canvas/constants 的 CanvasLabelGeometry（提示词也引用它）。 */
const LABEL_OFFSET_FROM_VERTICAL_LINE_PX = CanvasLabelGeometry.VerticalLineLabelOffsetPx;
const LABEL_OFFSET_FROM_HORIZONTAL_LINE_PX = CanvasLabelGeometry.HorizontalLineLabelOffsetPx;

/** 属性优先，其次 `style="font-size:12px"`（模型两种写法都常见）。 */
const readFontSize = (attrs: string): number | null => {
  const fromAttr = num(attrs, 'font-size');
  if (fromAttr != null) return fromAttr;
  const styleMatch = /font-size\s*:\s*([\d.]+)px/i.exec(attrs);
  if (!styleMatch) return null;
  const value = Number.parseFloat(styleMatch[1]);
  return Number.isFinite(value) ? value : null;
};

const hasCentralBaseline = (attrs: string): boolean =>
  /dominant-baseline\s*[=:]\s*"?(?:central|middle)/i.test(attrs);

/** 中文/全角按字号 × 1，英文数字按字号 × 0.6（与常驻规范同一算法）。 */
const estimateTextWidth = (text: string, fontSize: number): number => {
  let width = 0;
  for (const char of text) {
    width += /[\u2e80-\ufeff]/.test(char) ? fontSize : fontSize * 0.6;
  }
  return width;
};

const parseTextElements = (svg: string): SvgTextElement[] => {
  const texts: SvgTextElement[] = [];
  let match: RegExpExecArray | null;
  SVG_TEXT_RE.lastIndex = 0;
  while ((match = SVG_TEXT_RE.exec(svg))) {
    const attrs = match[1] ?? '';
    const content = (match[2] ?? '').trim();
    if (!content) continue;
    const x = num(attrs, 'x');
    const y = num(attrs, 'y');
    if (x == null || y == null) continue;
    const fontSize = readFontSize(attrs) ?? 13;
    const anchorMatch = /text-anchor\s*[=:]\s*"?(start|middle|end)/.exec(attrs);
    const anchor = (anchorMatch?.[1] ?? 'start') as SvgTextElement['anchor'];
    const width = estimateTextWidth(content, fontSize);
    const bboxH = fontSize * 1.1;
    const transform = /\btransform\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]?.trim();
    if (transform) {
      // 2026-11-22 测试包现场（会话 8e32bbf7）：折线图 y 轴标题「订单量（单）」写成
      // rotate(-90 20 254)，原先按横排算 bbox（x=-11）判「超出画布」，趋势图因此被
      // 几何重驱白画一遍。绕自身锚点转 ±90° 的居中文字按竖排 bbox 算；其他 transform
      // 坐标不在根坐标系里，按字面值比只会误报 —— 跳过这段文字。
      const rotate = /^rotate\(\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+(-?[\d.]+)\s*\)$/i.exec(transform);
      const angle = rotate ? Math.abs(Number.parseFloat(rotate[1])) % 360 : NaN;
      const isVerticalCentered = rotate != null && anchor === 'middle'
        && (angle === 90 || angle === 270)
        && Number.parseFloat(rotate[2]) === x && Number.parseFloat(rotate[3]) === y;
      if (!isVerticalCentered) continue;
      texts.push({
        content,
        x,
        y,
        fontSize,
        anchor,
        bbox: { x: x - bboxH / 2, y: y - width / 2, w: bboxH, h: width },
      });
      continue;
    }
    const bboxX = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
    // central 基线时 y 是文字竖向中心；默认基线时 y 是基线（字身大部分在上方）。
    const bboxY = hasCentralBaseline(attrs) ? y - bboxH / 2 : y - fontSize * 0.8;
    texts.push({
      content,
      x,
      y,
      fontSize,
      anchor,
      bbox: { x: bboxX, y: bboxY, w: width, h: bboxH },
    });
  }
  return texts;
};

const parseRectElements = (svg: string): SvgRectElement[] => {
  const rects: SvgRectElement[] = [];
  let match: RegExpExecArray | null;
  SVG_RECT_RE.lastIndex = 0;
  while ((match = SVG_RECT_RE.exec(svg))) {
    const attrs = match[1] ?? '';
    const x = num(attrs, 'x');
    const y = num(attrs, 'y');
    const w = num(attrs, 'width');
    const h = num(attrs, 'height');
    if (x == null || y == null || w == null || h == null) continue;
    if (w <= 0 || h <= 0) continue;
    rects.push({ x, y, w, h });
  }
  return rects;
};

const MARKER_ATTR_RE = /\bmarker-(?:end|start)\s*[=:]\s*"?\s*([^";\s]+)/i;
/** 只认终点箭头：端点贴边检查查的是箭头尖所在的那一端。 */
export const MARKER_END_ATTR_RE = /\bmarker-end\s*[=:]\s*"?\s*([^";\s]+)/i;
const G_TAG_RE = /<g\b([^>]*)>|<\/g>/gi;

/** 元素自身的箭头声明：`url(#…)` → true，`none` → false，没写 → null（继承外层 `<g>`）。 */
export const readOwnMarker = (attrs: string, markerRe: RegExp = MARKER_ATTR_RE): boolean | null => {
  const match = markerRe.exec(attrs);
  if (!match) return null;
  return match[1].toLowerCase() !== 'none';
};

/**
 * 某个偏移处是否处在带箭头的 `<g>` 里（就近的 `<g>` 声明优先，`none` 可覆盖外层）。
 * 正则级的栈扫描：模型产出的 SVG 嵌套很浅，够用；不做完整 XML 解析。
 */
export const buildInheritedMarkerLookup = (
  svg: string,
  markerRe: RegExp = MARKER_ATTR_RE,
): ((offset: number) => boolean) => {
  const events: Array<{ offset: number; open: boolean; marker: boolean | null }> = [];
  G_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = G_TAG_RE.exec(svg))) {
    const isClose = match[0].startsWith('</');
    const selfClosing = !isClose && /\/\s*>$/.test(match[0]);
    if (selfClosing) continue;
    events.push({
      offset: match.index,
      open: !isClose,
      marker: isClose ? null : readOwnMarker(match[1] ?? '', markerRe),
    });
  }
  return (offset: number) => {
    const stack: Array<boolean | null> = [];
    for (const event of events) {
      if (event.offset >= offset) break;
      if (event.open) stack.push(event.marker);
      else stack.pop();
    }
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i] !== null) return stack[i] === true;
    }
    return false;
  };
};

const parseLineElements = (svg: string): SvgLineElement[] => {
  const lines: SvgLineElement[] = [];
  const inheritsArrow = buildInheritedMarkerLookup(svg);
  const resolveArrow = (attrs: string, offset: number): boolean => {
    const own = readOwnMarker(attrs);
    return own ?? inheritsArrow(offset);
  };
  let match: RegExpExecArray | null;
  SVG_LINE_RE.lastIndex = 0;
  while ((match = SVG_LINE_RE.exec(svg))) {
    const attrs = match[1] ?? '';
    const x1 = num(attrs, 'x1');
    const y1 = num(attrs, 'y1');
    const x2 = num(attrs, 'x2');
    const y2 = num(attrs, 'y2');
    if (x1 == null || y1 == null || x2 == null || y2 == null) continue;
    if (x1 === x2 && y1 === y2) continue;
    lines.push({ x1, y1, x2, y2, hasArrow: resolveArrow(attrs, match.index) });
  }
  // path 里的 M x,y L x,y / H / V 直线段也算线（模型常用 path 画连线）。
  // 命令字母（L/H/V）夹在坐标之间，正则要把它们吃掉再取末两个数字为终点。
  SVG_PATH_LINE_RE.lastIndex = 0;
  while ((match = SVG_PATH_LINE_RE.exec(svg))) {
    const d = match[2] ?? '';
    const coords = /M\s*(-?[\d.]+)[,\s]+(-?[\d.]+)([\s,]*[LHVlhv][\s,]*-?[\d.]+[\s,]+-?[\d.]+)+/.exec(d);
    if (!coords) continue;
    const startX = Number.parseFloat(coords[1]);
    const startY = Number.parseFloat(coords[2]);
    // 从整段 d 里抓最后两个数字作为终点（H/V 单坐标命令后仍以数字结尾）。
    const numbers = d.match(/-?[\d.]+/g);
    if (!numbers || numbers.length < 4) continue;
    const endX = Number.parseFloat(numbers[numbers.length - 2]);
    const endY = Number.parseFloat(numbers[numbers.length - 1]);
    if (!Number.isFinite(startX) || !Number.isFinite(startY)
      || !Number.isFinite(endX) || !Number.isFinite(endY)) continue;
    if (startX === endX && startY === endY) continue;
    lines.push({
      x1: startX,
      y1: startY,
      x2: endX,
      y2: endY,
      hasArrow: resolveArrow(match[1] ?? '', match.index),
    });
  }
  return lines;
};

/**
 * 连线终点贴边检查（2026-11-20）。
 *
 * 背景：提示词只要求「端点抄节点边中点」，没有代码兜底。实测 11-20 电商架构图三根
 * 层间箭头终点 y=178 / 330 / 482，而下一层容器顶边是 182 / 334 / 486 —— 每根都悬空
 * 4px，肉眼看就是「线断了」。
 *
 * 判据（刻意取窄，只抓「差一点没接上 / 扎进框里」）：
 *   - 只查带 `marker-end` 的线（自身或继承外层 `<g>`），箭头尖在终点；
 *   - 终点落在任一形状（rect / polygon / circle）边界 ±ENDPOINT_ON_EDGE_TOLERANCE_PX
 *     内即通过 —— 外层容器也算，层间箭头指向层容器是合法写法；
 *   - 否则若终点离某个形状边界 ≤ ENDPOINT_NEAR_MISS_PX，判为「差一点没接上」报错；
 *   - 离所有形状都很远（坐标轴箭头、指向空白的示意箭头）不报，避免数据图误报。
 * 曲线 path（C/Q/A 等）终点不好算，跳过；`<defs>` / `<marker>` 里的形状不算节点。
 *
 * 阈值取 16（2026-11-20 用本机 239 份历史 widget 回放定的）：命中的 38 份里，3–14px
 * 几乎全是真缺口（主力是模型「给箭头留位置」把终点少写 3–8px，refX 又把箭头尖放在
 * 终点，于是肉眼可见断开）；18–22px 开始混入泳道背景框这类不相干形状，判不准，放过。
 */
export const ENDPOINT_ON_EDGE_TOLERANCE_PX = 2;
export const ENDPOINT_NEAR_MISS_PX = 16;

interface ArrowEndpoint {
  /** 终点前一个点（用于描述）。 */
  fromX: number;
  fromY: number;
  x: number;
  y: number;
}

export type Shape =
  | { kind: 'rect'; x: number; y: number; w: number; h: number }
  | { kind: 'polygon'; points: Array<[number, number]> }
  | { kind: 'circle'; cx: number; cy: number; r: number };

export const stripDefinitions = (svg: string): string =>
  svg.replace(/<defs\b[\s\S]*?<\/defs>/gi, '').replace(/<marker\b[\s\S]*?<\/marker>/gi, '');

/** 只支持 M/L/H/V/Z（大小写）；遇到曲线 / 圆弧返回 null，交给提示词约束。 */
export const tracePathPoints = (d: string): Array<[number, number]> | null => {
  const tokens = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g);
  if (!tokens) return null;
  const points: Array<[number, number]> = [];
  let command = '';
  let x = 0;
  let y = 0;
  let index = 0;
  const next = (): number | null => {
    const token = tokens[index];
    if (token == null || /[A-Za-z]/.test(token)) return null;
    index += 1;
    const value = Number.parseFloat(token);
    return Number.isFinite(value) ? value : null;
  };
  while (index < tokens.length) {
    const token = tokens[index];
    if (/[A-Za-z]/.test(token)) {
      if (!/[MLHVZmlhvz]/.test(token)) return null;
      command = token;
      index += 1;
      if (command === 'Z' || command === 'z') {
        if (points.length > 0) points.push([...points[0]]);
        continue;
      }
    }
    const relative = command === command.toLowerCase();
    switch (command.toUpperCase()) {
      case 'M':
      case 'L': {
        const nx = next();
        const ny = next();
        if (nx == null || ny == null) return null;
        x = relative && points.length > 0 ? x + nx : nx;
        y = relative && points.length > 0 ? y + ny : ny;
        points.push([x, y]);
        // M 之后的隐式坐标对按 L 处理。
        if (command === 'M') command = 'L';
        if (command === 'm') command = 'l';
        break;
      }
      case 'H': {
        const nx = next();
        if (nx == null) return null;
        x = relative ? x + nx : nx;
        points.push([x, y]);
        break;
      }
      case 'V': {
        const ny = next();
        if (ny == null) return null;
        y = relative ? y + ny : ny;
        points.push([x, y]);
        break;
      }
      default:
        return null;
    }
  }
  return points.length >= 2 ? points : null;
};

const parsePointList = (raw: string): Array<[number, number]> => {
  const numbers = (raw.match(/-?\d*\.?\d+/g) ?? []).map(Number.parseFloat);
  const points: Array<[number, number]> = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    if (Number.isFinite(numbers[i]) && Number.isFinite(numbers[i + 1])) {
      points.push([numbers[i], numbers[i + 1]]);
    }
  }
  return points;
};

const toEndpoint = (points: Array<[number, number]>): ArrowEndpoint | null => {
  if (points.length < 2) return null;
  const [x, y] = points[points.length - 1];
  const [fromX, fromY] = points[points.length - 2];
  if (fromX === x && fromY === y) return null;
  return { fromX, fromY, x, y };
};

/** 所有带箭头连线（自身或继承 marker-end）的折点序列；曲线 path 跳过。 */
const parseArrowConnectors = (svg: string): Array<Array<[number, number]>> => {
  const inheritsEndArrow = buildInheritedMarkerLookup(svg, MARKER_END_ATTR_RE);
  const hasEndArrow = (attrs: string, offset: number): boolean =>
    readOwnMarker(attrs, MARKER_END_ATTR_RE) ?? inheritsEndArrow(offset);
  const connectors: Array<Array<[number, number]>> = [];
  const elementRe = /<(line|path|polyline)\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = elementRe.exec(svg))) {
    const tag = match[1].toLowerCase();
    const attrs = match[2] ?? '';
    if (!hasEndArrow(attrs, match.index)) continue;
    let points: Array<[number, number]> | null = null;
    if (tag === 'line') {
      const x1 = num(attrs, 'x1');
      const y1 = num(attrs, 'y1');
      const x2 = num(attrs, 'x2');
      const y2 = num(attrs, 'y2');
      if (x1 != null && y1 != null && x2 != null && y2 != null) points = [[x1, y1], [x2, y2]];
    } else if (tag === 'path') {
      const d = /\bd="([^"]*)"/.exec(attrs)?.[1];
      if (d) points = tracePathPoints(d);
    } else {
      const raw = /\bpoints="([^"]*)"/.exec(attrs)?.[1];
      if (raw) points = parsePointList(raw);
    }
    if (points && points.length >= 2) connectors.push(points);
  }
  return connectors;
};

const parseArrowEndpoints = (svg: string): ArrowEndpoint[] => parseArrowConnectors(svg)
  .map(toEndpoint)
  .filter((endpoint): endpoint is ArrowEndpoint => endpoint != null);

export const parseShapes = (svg: string): Shape[] => {
  const shapes: Shape[] = parseRectElements(svg).map(rect => ({ kind: 'rect' as const, ...rect }));
  let match: RegExpExecArray | null;
  const polygonRe = /<polygon\b([^>]*)\/?>/gi;
  while ((match = polygonRe.exec(svg))) {
    const raw = /\bpoints="([^"]*)"/.exec(match[1] ?? '')?.[1];
    const points = raw ? parsePointList(raw) : [];
    if (points.length >= 3) shapes.push({ kind: 'polygon', points });
  }
  const circleRe = /<circle\b([^>]*)\/?>/gi;
  while ((match = circleRe.exec(svg))) {
    const attrs = match[1] ?? '';
    const cx = num(attrs, 'cx');
    const cy = num(attrs, 'cy');
    const r = num(attrs, 'r');
    if (cx != null && cy != null && r != null && r > 0) shapes.push({ kind: 'circle', cx, cy, r });
  }
  return shapes;
};

/** 点到线段的最近点。 */
const closestOnSegment = (
  px: number, py: number, ax: number, ay: number, bx: number, by: number,
): [number, number] => {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return [ax + t * dx, ay + t * dy];
};

/** 点到形状**边界**的最近点（不论点在形状内外）。 */
export const closestOnShapeBoundary = (px: number, py: number, shape: Shape): [number, number] => {
  if (shape.kind === 'circle') {
    const dx = px - shape.cx;
    const dy = py - shape.cy;
    const length = Math.hypot(dx, dy);
    if (length === 0) return [shape.cx, shape.cy - shape.r];
    return [shape.cx + (dx / length) * shape.r, shape.cy + (dy / length) * shape.r];
  }
  const points: Array<[number, number]> = shape.kind === 'rect'
    ? [[shape.x, shape.y], [shape.x + shape.w, shape.y], [shape.x + shape.w, shape.y + shape.h], [shape.x, shape.y + shape.h]]
    : shape.points;
  let best: [number, number] = points[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    const candidate = closestOnSegment(px, py, ax, ay, bx, by);
    const distance = Math.hypot(candidate[0] - px, candidate[1] - py);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
};

const describeShape = (shape: Shape): string => {
  if (shape.kind === 'rect') return `矩形 (x=${shape.x} y=${shape.y} w=${shape.w} h=${shape.h})`;
  if (shape.kind === 'circle') return `圆 (cx=${shape.cx} cy=${shape.cy} r=${shape.r})`;
  return `多边形 (${shape.points.map(([x, y]) => `${x},${y}`).join(' ')})`;
};

const formatCoord = (value: number): string => String(Math.round(value * 10) / 10);

const findConnectorEndpointIssues = (svg: string): CanvasGeometryIssue[] => {
  const body = stripDefinitions(svg);
  // 带 transform 的形状 / 连线坐标不在根坐标系里，按字面值比会误报 —— 整图跳过。
  // （旋转文字如 y 轴单位只作用于 <text>，不影响本检查。）
  if (/<(?:g|rect|line|path|polyline|polygon|circle)\b[^>]*\btransform\s*=/i.test(body)) return [];
  const shapes = parseShapes(body);
  if (shapes.length === 0) return [];
  const issues: CanvasGeometryIssue[] = [];
  for (const endpoint of parseArrowEndpoints(body)) {
    let nearest: { shape: Shape; point: [number, number]; distance: number } | null = null;
    for (const shape of shapes) {
      const point = closestOnShapeBoundary(endpoint.x, endpoint.y, shape);
      const distance = Math.hypot(point[0] - endpoint.x, point[1] - endpoint.y);
      if (!nearest || distance < nearest.distance) nearest = { shape, point, distance };
    }
    if (!nearest || nearest.distance <= ENDPOINT_ON_EDGE_TOLERANCE_PX) continue;
    if (nearest.distance > ENDPOINT_NEAR_MISS_PX) continue;
    issues.push({
      kind: 'connector-endpoint-off-node',
      severe: false,
      description: `带箭头连线 (${formatCoord(endpoint.fromX)},${formatCoord(endpoint.fromY)})→(${formatCoord(endpoint.x)},${formatCoord(endpoint.y)}) 的终点没落在节点边上：距${describeShape(nearest.shape)}的边 ${nearest.distance.toFixed(0)}px，箭头会悬空或扎进框里。终点请改为 (${formatCoord(nearest.point[0])},${formatCoord(nearest.point[1])})（该形状边上离原终点最近的点），最后一段保持水平或竖直。`,
    });
  }
  return issues;
};

type LayoutBox = { x: number; y: number; w: number; h: number; rounded: boolean };

/** 节点框最小尺寸：小于它的是图例色块、徽标、箭头头部等，不当节点。 */
const LAYOUT_NODE_MIN_W = 40;
const LAYOUT_NODE_MIN_H = 24;
/** 连线穿节点：节点框四边各内缩这么多再判，贴边擦过不算穿。 */
const THROUGH_NODE_INSET_PX = 4;
/** 连线首尾落在节点框外扩这么多以内，视为「这条线连的就是它」。 */
const CONNECTED_NODE_PAD_PX = 3;
/** 两个节点重叠面积超过较小者的这个比例才报（排除描边级别的贴边）。 */
const NODE_OVERLAP_RATIO = 0.1;
/** 节点与容器相交面积超过节点面积的这个比例，才认为它属于这个容器。 */
const NODE_IN_CONTAINER_RATIO = 0.3;

const boxInter = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

const boxContainsLoose = (outer: LayoutBox, inner: LayoutBox): boolean => inner.x >= outer.x - 1 && inner.y >= outer.y - 1
  && inner.x + inner.w <= outer.x + outer.w + 1 && inner.y + inner.h <= outer.y + outer.h + 1;

const pointInBox = (px: number, py: number, box: { x: number; y: number; w: number; h: number }, pad = 0): boolean =>
  px >= box.x - pad && px <= box.x + box.w + pad && py >= box.y - pad && py <= box.y + box.h + pad;

const describeBox = (box: LayoutBox): string => `节点框 (x=${box.x} y=${box.y} w=${box.w} h=${box.h})`;

/** 与 num 相同，但属性名前不能是 `-`：`width` 不会误读 `stroke-width`。 */
const layoutNum = (attrs: string, name: string): number | null => {
  const match = new RegExp(`(?:^|[^\\w-])${name}="(-?[\\d.]+)"`).exec(attrs);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
};

/**
 * 结构图布局检查（2026-11-23）：连线穿过无关节点、节点互相重叠、节点越出所属容器。
 *
 * 现场：用户反馈的 11 张架构 / 流程图里多数是「线从卡片中间穿过去」「卡片叠在一起」
 * 「卡片挤出外框」，原有检查只看文字，全部漏报（severe 修完 2->2 也因此修不动）。
 *
 * 判据只认结构图里的「节点」，避免误报表格、看板、数据图：
 *  - 至少 2 条带箭头连线才算结构图；
 *  - 节点 = 圆角矩形（rx ≥ 4）或多边形外接框，≥ 40×24，框内有文字，不是容器，
 *    不是表格行（同 x 同宽、上下紧贴），不是透明点击热区（fill/stroke 都是 none）；
 *  - 坐标完全相同的重复框只算一个（模型常叠一个透明框做热区）。
 * 历史 93 张结构图实测命中 17 张，抽样核对均为真问题。
 */
const findLayoutIssues = (svg: string): CanvasGeometryIssue[] => {
  const body = stripDefinitions(svg);
  if (/<(?:g|rect|line|path|polyline|polygon|circle)\b[^>]*\btransform\s*=/i.test(body)) return [];
  const connectors = parseArrowConnectors(body);
  if (connectors.length < 2) return [];

  const anchors: Array<[number, number]> = [];
  for (const match of body.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/gi)) {
    const x = layoutNum(match[1] ?? '', 'x');
    const y = layoutNum(match[1] ?? '', 'y');
    if (x != null && y != null && (match[2] ?? '').trim()) anchors.push([x, y]);
  }

  const boxes: LayoutBox[] = [];
  const seen = new Set<string>();
  const addBox = (box: LayoutBox) => {
    const key = `${box.x},${box.y},${box.w},${box.h}`;
    if (seen.has(key)) return;
    seen.add(key);
    boxes.push(box);
  };
  for (const match of body.matchAll(/<rect\b([^>]*)\/?>/gi)) {
    const attrs = match[1] ?? '';
    const x = layoutNum(attrs, 'x');
    const y = layoutNum(attrs, 'y');
    const w = layoutNum(attrs, 'width');
    const h = layoutNum(attrs, 'height');
    if (x == null || y == null || w == null || h == null || w <= 0 || h <= 0) continue;
    const invisible = /\bfill\s*=\s*"none"/i.test(attrs) && /\bstroke\s*=\s*"none"/i.test(attrs);
    if (invisible) continue;
    const rx = layoutNum(attrs, 'rx') ?? layoutNum(attrs, 'ry') ?? 0;
    addBox({ x, y, w, h, rounded: rx >= 4 });
  }
  for (const shape of parseShapes(body)) {
    if (shape.kind !== 'polygon') continue;
    const xs = shape.points.map(([px]) => px);
    const ys = shape.points.map(([, py]) => py);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    if (box.w >= LAYOUT_NODE_MIN_W && box.h >= LAYOUT_NODE_MIN_H) addBox({ ...box, rounded: true });
  }

  const containers = boxes.filter(outer => boxes.some(inner => inner !== outer
    && inner.w * inner.h < outer.w * outer.h * 0.9 && boxContainsLoose(outer, inner)));
  const isTableRow = (box: LayoutBox) => boxes.some(other => other !== box
    && Math.abs(other.w - box.w) < 1 && Math.abs(other.x - box.x) < 1
    && (Math.abs(other.y - (box.y + box.h)) <= 2 || Math.abs(box.y - (other.y + other.h)) <= 2));
  const nodes = boxes.filter(box => box.rounded && !containers.includes(box)
    && box.w >= LAYOUT_NODE_MIN_W && box.h >= LAYOUT_NODE_MIN_H && !isTableRow(box)
    && anchors.some(([ax, ay]) => pointInBox(ax, ay, box)));
  if (nodes.length < 3) return [];

  const issues: CanvasGeometryIssue[] = [];

  // 1. 连线穿过无关节点
  for (const points of connectors) {
    const [sx, sy] = points[0];
    const [ex, ey] = points[points.length - 1];
    for (const node of nodes) {
      if (pointInBox(sx, sy, node, CONNECTED_NODE_PAD_PX) || pointInBox(ex, ey, node, CONNECTED_NODE_PAD_PX)) continue;
      const inner = {
        x: node.x + THROUGH_NODE_INSET_PX,
        y: node.y + THROUGH_NODE_INSET_PX,
        w: node.w - THROUGH_NODE_INSET_PX * 2,
        h: node.h - THROUGH_NODE_INSET_PX * 2,
      };
      let hit = false;
      for (let i = 0; i + 1 < points.length && !hit; i += 1) {
        const [ax, ay] = points[i];
        const [bx, by] = points[i + 1];
        if (ax === bx) {
          hit = ax > inner.x && ax < inner.x + inner.w
            && Math.max(Math.min(ay, by), inner.y) < Math.min(Math.max(ay, by), inner.y + inner.h);
        } else if (ay === by) {
          hit = ay > inner.y && ay < inner.y + inner.h
            && Math.max(Math.min(ax, bx), inner.x) < Math.min(Math.max(ax, bx), inner.x + inner.w);
        } else {
          for (let t = 0.05; t < 0.96 && !hit; t += 0.05) {
            hit = pointInBox(ax + (bx - ax) * t, ay + (by - ay) * t, inner);
          }
        }
      }
      if (!hit) continue;
      const route = points.map(([px, py]) => `(${formatCoord(px)},${formatCoord(py)})`).join('→');
      issues.push({
        kind: 'connector-through-node',
        severe: true,
        description: `带箭头连线 ${route} 从${describeBox(node)}中间穿过，看起来像连到了它。请改走节点之间的空白通道（用水平/竖直折线绕开，拐点离节点框 ≥ 16px），或者调整节点位置让这条线不经过它。`,
      });
    }
  }

  // 2. 节点互相重叠
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i];
      const b = nodes[j];
      const area = boxInter(a, b);
      if (area <= NODE_OVERLAP_RATIO * Math.min(a.w * a.h, b.w * b.h)) continue;
      issues.push({
        kind: 'node-overlap',
        severe: true,
        description: `${describeBox(a)}与${describeBox(b)}互相重叠。请重新排布：同一行/列的节点间距 ≥ 24px，必要时加大画布或换行。`,
      });
    }
  }

  // 3. 节点越出所属容器
  for (const node of nodes) {
    for (const container of containers) {
      if (boxContainsLoose(container, node)) continue;
      if (boxInter(node, container) <= NODE_IN_CONTAINER_RATIO * node.w * node.h) continue;
      const needRight = Math.max(container.x + container.w, node.x + node.w + 16);
      const needBottom = Math.max(container.y + container.h, node.y + node.h + 16);
      const needX = Math.min(container.x, node.x - 16);
      const needY = Math.min(container.y, node.y - 16);
      issues.push({
        kind: 'node-outside-container',
        severe: true,
        description: `${describeBox(node)}有一部分伸出了它所在的容器框 (x=${container.x} y=${container.y} w=${container.w} h=${container.h})。请把节点移回容器内（四周留 ≥ 16px），或把容器扩大到 x=${needX} y=${needY} w=${needRight - needX} h=${needBottom - needY}。`,
      });
      break;
    }
  }
  return issues;
};

const rectsIntersect = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** `outer` 完整包住 `inner`（允许贴边）。 */
const rectContains = (
  outer: { x: number; y: number; w: number; h: number },
  inner: { x: number; y: number; w: number; h: number },
): boolean => inner.x >= outer.x && inner.y >= outer.y
  && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

/**
 * 容器框：完整包住至少一个**比它小**的矩形的框（层带、分区容器、泳道背景）。
 *
 * 2026-11-22 测试包现场（电商架构图 20 个 issue，几何重驱把 3 张图全部重画）：层名
 * 「用户请求」「路由分发」这类标签落在层带边缘 / 两条层带之间的缝里，与 x=20 w=640
 * 的大层带相交，被判「与矩形相交但不是框内标签」。容器本来就是装东西的，文字压在
 * 它的底色上是正常排版；真正要查的是文字压**节点框**。
 *
 * 判据取「包住别的矩形」而不是「面积大」：大节点框（一张宽卡片）里没有子矩形，仍然
 * 要查文字有没有压上去。
 */
const findContainerRects = <T extends { x: number; y: number; w: number; h: number }>(rects: T[]): Set<T> => {
  const containers = new Set<T>();
  for (const outer of rects) {
    if (rects.some(inner => inner !== outer
      && inner.w * inner.h < outer.w * outer.h
      && rectContains(outer, inner))) {
      containers.add(outer);
    }
  }
  return containers;
};

/**
 * 线段膨胀成矩形后与 bbox 求交。
 * 容差 12px（2026-11-16 15:33 实测修正）：4px 只能抓「几何相交」，抓不住「视觉贴线」
 * —— 现场标签距线 8px（x 方向 gap），几何分离但用户看到的就是压线。规范要求 ≥6px，
 * 校验取 12px 视觉安全距离（比规范宽一倍，紧凑但可读的布局仍能通过）。
 */
const LINE_OVERLAP_TOLERANCE_PX = CanvasLabelGeometry.LineClearancePx;
const lineIntersectsBbox = (
  line: SvgLineElement,
  bbox: { x: number; y: number; w: number; h: number },
): boolean => {
  const minX = Math.min(line.x1, line.x2) - LINE_OVERLAP_TOLERANCE_PX;
  const maxX = Math.max(line.x1, line.x2) + LINE_OVERLAP_TOLERANCE_PX;
  const minY = Math.min(line.y1, line.y2) - LINE_OVERLAP_TOLERANCE_PX;
  const maxY = Math.max(line.y1, line.y2) + LINE_OVERLAP_TOLERANCE_PX;
  return rectsIntersect(bbox, { x: minX, y: minY, w: maxX - minX, h: maxY - minY });
};

/** 线段真的穿过文字（不加间距容差）——字被划掉、读不清，属于严重问题。 */
const lineCrossesBbox = (
  line: SvgLineElement,
  bbox: { x: number; y: number; w: number; h: number },
): boolean => rectsIntersect(bbox, {
  x: Math.min(line.x1, line.x2),
  y: Math.min(line.y1, line.y2),
  w: Math.max(Math.abs(line.x2 - line.x1), 0.01),
  h: Math.max(Math.abs(line.y2 - line.y1), 0.01),
});

/**
 * 2026-11-17（会话 4a1be10b 折线图现场）：y 轴刻度标签贴轴线是数据图的**正常形态**
 *（ECharts/Excel 同款），但校验器把轴线当普通线段查，12px 容差把「刻度标签贴轴」
 * 全部打成压线 —— 模型改 3 次都没过（issues 3→23 暴涨），最后 as-is 收场。
 *
 * 判据（收窄，只豁免真正的刻度标签）：
 *   - 文字是**轴线刻度**：竖直轴（x1===x2）左侧的短文本（数字/单位，宽 ≤60px），
 *     且文字 y 落在轴的 y 范围内；
 *   - 或水平轴（y1===y2）下方的短文本，且文字 x 落在轴的 x 范围内。
 * 流程图的分支标签（「通过」「拒绝」）不满足「短数字文本 + 贴轴」形态，不会被豁免。
 */
const isAxisTickLabel = (
  text: { content: string; bbox: { x: number; y: number; w: number; h: number } },
  lines: SvgLineElement[],
): boolean => {
  const content = text.content.trim();
  if (!content || content.length > 8) return false;
  // 刻度值是数字（可含千分位/百分号/时间单位字），不是流程图的分支语义词。
  if (!/^[0-9.,%万亿kKmM元单位:：月日年周时点分秒\s]+$/.test(content)) return false;
  for (const line of lines) {
    // 竖直轴：文字在轴附近（左贴或轻微跨轴都算 —— anchor 写错导致文字跨轴是
    // 数据图常见形态，视觉上刻度贴轴可读性没问题），y 在轴范围附近
    //（首末刻度会略超出轴端点，容差 16px）。
    if (line.x1 === line.x2) {
      const axisX = line.x1;
      if (text.bbox.x >= axisX - 60 && text.bbox.x <= axisX + 4
        && text.bbox.y >= Math.min(line.y1, line.y2) - 16
        && text.bbox.y + text.bbox.h <= Math.max(line.y1, line.y2) + 16) {
        return true;
      }
    }
    // 水平轴：文字在轴下方、x 在轴范围附近（首末刻度容差 16px）。
    if (line.y1 === line.y2) {
      const axisBottom = line.y1;
      if (text.bbox.y >= axisBottom - 2
        && text.bbox.x >= Math.min(line.x1, line.x2) - 16
        && text.bbox.x + text.bbox.w <= Math.max(line.x1, line.x2) + 16) {
        return true;
      }
    }
  }
  return false;
};

/**
 * 给模型的**具体**新坐标（2026-11-16）：只说「按公式重算」时模型会照旧写回原值
 *（现场 4 次重画里 3 次坐标没变）；直接给数字，改一次就过。斜线不给公式，只提示换侧。
 */
const suggestLabelPlacement = (line: SvgLineElement): string => {
  const midX = Math.round((line.x1 + line.x2) / 2);
  const midY = Math.round((line.y1 + line.y2) / 2);
  if (line.x1 === line.x2) {
    return `竖线标签请改为 x=${line.x1 + LABEL_OFFSET_FROM_VERTICAL_LINE_PX} y=${midY}、text-anchor="start"、dominant-baseline="central"（x = 线x + ${LABEL_OFFSET_FROM_VERTICAL_LINE_PX}）。`;
  }
  if (line.y1 === line.y2) {
    return `横线标签请改为 x=${midX} y=${line.y1 - LABEL_OFFSET_FROM_HORIZONTAL_LINE_PX}、text-anchor="middle"、dominant-baseline="central"（y = 线y − ${LABEL_OFFSET_FROM_HORIZONTAL_LINE_PX}）。`;
  }
  return `请把标签移到线外侧，与线保持 ≥${LINE_OVERLAP_TOLERANCE_PX}px。`;
};

/**
 * 从 HTML 里提取图表的 <svg>…</svg> 块。
 * 2026-11-16 15:45 实测修正：文档 HTML 里第一个 <svg 是引擎注入脚本里的**字符串
 * 模板**（`width="'+width+'"`，161 字符），不是图表 —— 直接 indexOf 会抓错。
 * 判据改为：找带 viewBox 且不含 JS 拼接痕迹（'+）的 svg 块。
 */
export const extractSvg = (html: string): string | null => {
  let searchFrom = 0;
  for (;;) {
    const start = html.indexOf('<svg', searchFrom);
    if (start < 0) return null;
    const end = html.indexOf('</svg>', start);
    if (end < 0) return null;
    const block = html.slice(start, end + 6);
    if (VIEWBOX_RE.test(block) && !block.includes("'+")) {
      return block;
    }
    searchFrom = end + 6;
  }
};

/**
 * 校验一份 SVG 的几何（导出给测试直接用）。
 * 返回 issues 数组；空数组 = 通过。
 */
type Bbox = { x: number; y: number; w: number; h: number };

/**
 * 文字与文字互相重叠（2026-11-23 柱线组合图现场）。
 *
 * 4 月柱顶「78元」和折线点旁「1.8万单」挤在同一处，原有四项检查都只看文字和线 / 框，
 * 文字对文字是盲区，叠字图照样判通过。判据：两段文字估算 bbox 各内缩 1px 后仍相交
 *（内缩吃掉宽度估算误差，贴边不报）；同内容同位置的重复文字（描边衬底写法）不算。
 * 字压字一眼可见，按严重问题处理。
 */
const TEXT_OVERLAP_SHRINK_PX = 1;
const findTextTextOverlaps = (texts: SvgTextElement[]): CanvasGeometryIssue[] => {
  const issues: CanvasGeometryIssue[] = [];
  const shrink = (b: Bbox): Bbox => ({
    x: b.x + TEXT_OVERLAP_SHRINK_PX,
    y: b.y + TEXT_OVERLAP_SHRINK_PX,
    w: Math.max(b.w - 2 * TEXT_OVERLAP_SHRINK_PX, 0),
    h: Math.max(b.h - 2 * TEXT_OVERLAP_SHRINK_PX, 0),
  });
  for (let i = 0; i < texts.length; i += 1) {
    for (let j = i + 1; j < texts.length; j += 1) {
      const a = texts[i];
      const b = texts[j];
      if (a.content === b.content && a.x === b.x && a.y === b.y) continue;
      if (!rectsIntersect(shrink(a.bbox), shrink(b.bbox))) continue;
      // 修正坐标：把后写的那段（组合图里通常是后画的折线标签）整体上移到前一段上方。
      const shiftUp = Math.ceil(b.bbox.y + b.bbox.h - a.bbox.y + CanvasDataLabelGeometry.TextClearancePx);
      issues.push({
        kind: 'text-text-overlap',
        severe: true,
        description: `文字「${a.content}」(bbox x=${a.bbox.x.toFixed(0)} y=${a.bbox.y.toFixed(0)} w=${a.bbox.w.toFixed(0)}) 与文字「${b.content}」(bbox x=${b.bbox.x.toFixed(0)} y=${b.bbox.y.toFixed(0)} w=${b.bbox.w.toFixed(0)}) 互相重叠。可把「${b.content}」改到 y=${Math.round(b.y - shiftUp)}（上移 ${shiftUp}px），或按「组合图标签避让」规则：只给折线系列写常驻标签（按数据点标签公式），柱顶标签省掉（仅最大值 / 末根且距同列折线点 ≥28px 时可保留），柱值交给悬浮提示。`,
      });
    }
  }
  return issues;
};

/** 线段与矩形是否真正相交（Liang–Barsky 裁剪；斜线不能用外接框近似）。 */
const segmentIntersectsRect = (
  ax: number, ay: number, bx: number, by: number, rect: Bbox,
): boolean => {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const clips: Array<[number, number]> = [
    [-dx, ax - rect.x],
    [dx, rect.x + rect.w - ax],
    [-dy, ay - rect.y],
    [dy, rect.y + rect.h - ay],
  ];
  for (const [p, q] of clips) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
  }
  return t0 < t1;
};

/**
 * 数据点标签的建议坐标（公式见 shared/canvas/constants 的 CanvasDataLabelGeometry，
 * 常驻提示词与技能同源）。
 */
const suggestDataPointLabel = (
  points: Array<[number, number]>,
  index: number,
): string => {
  const [px, py] = points[index];
  const prev = points[index - 1];
  const next = points[index + 1];
  const g = CanvasDataLabelGeometry;
  const isPeak = (!prev || prev[1] >= py) && (!next || next[1] >= py);
  const isValley = prev != null && next != null && prev[1] < py && next[1] < py;
  if (isValley) return `x=${px} y=${py + g.BelowPx}、text-anchor="middle"（谷值点，标签写在点正下方）`;
  if (!next || isPeak) return `x=${px} y=${py - g.AbovePx}、text-anchor="middle"（峰值 / 末点，标签写在点正上方）`;
  // SVG y 向下：下一点 y 更小 = 线段向右上升，右上方被线占住，标签放左上。
  if (next[1] < py) return `x=${px - g.SideGapPx} y=${py - g.SideRisePx}、text-anchor="end"（右侧线段上升，标签放点左上方）`;
  return `x=${px + g.SideGapPx} y=${py - g.SideRisePx}、text-anchor="start"（右侧线段下降，标签放点右上方）`;
};

/**
 * 数据折线穿过文字（2026-11-23 同一现场：折线从「78元」字身上划过）。
 *
 * 11-17 起压线检查只查带箭头的连线，为的是放过坐标轴 / 网格线 / 图例线；数据折线也
 * 不带箭头，于是一起被放过了。这里不放开那条限制，只额外认「数据折线」：不带箭头、
 * 至少 2 个折点正好落在 `data-x` 数据点 `<circle>` 圆心上（±1px）的 path / polyline。
 * 坐标轴、网格线、图例短线都串不起数据点，不会进来。只报真正穿过字身（无容差）的情况。
 */
const findDataLineThroughText = (svg: string, texts: SvgTextElement[]): CanvasGeometryIssue[] => {
  const body = stripDefinitions(svg);
  const dataPoints: Array<[number, number]> = [];
  for (const match of body.matchAll(/<circle\b([^>]*)\/?>/gi)) {
    const attrs = match[1] ?? '';
    if (!/\bdata-x\s*=/.test(attrs)) continue;
    const cx = num(attrs, 'cx');
    const cy = num(attrs, 'cy');
    if (cx != null && cy != null) dataPoints.push([cx, cy]);
  }
  if (dataPoints.length < 2) return [];
  const isDataPoint = ([x, y]: [number, number]) =>
    dataPoints.some(([cx, cy]) => Math.abs(cx - x) <= 1 && Math.abs(cy - y) <= 1);

  const inheritsArrow = buildInheritedMarkerLookup(body);
  const issues: CanvasGeometryIssue[] = [];
  for (const match of body.matchAll(/<(path|polyline)\b([^>]*)\/?>/gi)) {
    const attrs = match[2] ?? '';
    if ((readOwnMarker(attrs) ?? inheritsArrow(match.index ?? 0))) continue;
    if (/\btransform\s*=/.test(attrs)) continue;
    let points: Array<[number, number]> | null = null;
    if (match[1].toLowerCase() === 'path') {
      const d = /\bd="([^"]*)"/.exec(attrs)?.[1];
      if (d) points = tracePathPoints(d);
    } else {
      const raw = /\bpoints="([^"]*)"/.exec(attrs)?.[1];
      if (raw) points = parsePointList(raw);
    }
    if (!points || points.filter(isDataPoint).length < 2) continue;
    for (const text of texts) {
      for (let k = 0; k + 1 < points.length; k += 1) {
        const [ax, ay] = points[k];
        const [bx, by] = points[k + 1];
        if (!segmentIntersectsRect(ax, ay, bx, by, text.bbox)) continue;
        // 最近的折点：是数据点就给它的标签公式坐标（多半是这段字本来就是它的标签）。
        const textCx = text.bbox.x + text.bbox.w / 2;
        const textCy = text.bbox.y + text.bbox.h / 2;
        let nearest = 0;
        points.forEach(([x, y], idx) => {
          const [nx, ny] = points![nearest];
          if (Math.hypot(x - textCx, y - textCy) < Math.hypot(nx - textCx, ny - textCy)) nearest = idx;
        });
        const hint = isDataPoint(points[nearest])
          ? `若它是数据点 (${points[nearest][0]},${points[nearest][1]}) 的标签，请改为 ${suggestDataPointLabel(points, nearest)}；若是柱顶标签，请省掉它（数值交给悬浮提示）或移到折线另一侧。`
          : '请把文字移到折线外侧。';
        issues.push({
          kind: 'data-line-through-text',
          severe: true,
          description: `数据折线线段 (${ax},${ay})→(${bx},${by}) 从文字「${text.content}」(bbox x=${text.bbox.x.toFixed(0)} y=${text.bbox.y.toFixed(0)} w=${text.bbox.w.toFixed(0)}) 上穿过。${hint}`,
        });
        break;
      }
    }
  }
  return issues;
};

const rectKey = (r: { x: number; y: number; w: number; h: number }): string => `${r.x},${r.y},${r.w},${r.h}`;

/** 数据柱：带 `data-x` 标注的 `<rect>`（见常驻提示词「悬浮交互标注」）。 */
const findDataBarKeys = (svg: string): Set<string> => {
  const keys = new Set<string>();
  for (const match of stripDefinitions(svg).matchAll(/<rect\b([^>]*)\/?>/gi)) {
    const attrs = match[1] ?? '';
    if (!/\bdata-x\s*=/.test(attrs)) continue;
    const x = num(attrs, 'x');
    const y = num(attrs, 'y');
    const w = num(attrs, 'width');
    const h = num(attrs, 'height');
    if (x != null && y != null && w != null && h != null) keys.add(rectKey({ x, y, w, h }));
  }
  return keys;
};

/**
 * 校验一份 SVG 的几何（导出给测试直接用）。
 * 返回 issues 数组；空数组 = 通过。
 */
export const validateSvgGeometry = (svg: string): CanvasGeometryIssue[] => {
  const issues: CanvasGeometryIssue[] = [];
  const viewBoxMatch = VIEWBOX_RE.exec(svg);
  const viewW = viewBoxMatch ? Number.parseFloat(viewBoxMatch[1]) : null;
  const viewH = viewBoxMatch ? Number.parseFloat(viewBoxMatch[2]) : null;

  const texts = parseTextElements(svg);
  const rects = parseRectElements(svg);
  const lines = parseLineElements(svg);
  // 标签压线只对「连线」查（2026-11-17 会话 b7027e6e）：数据图的坐标轴 / 网格线 /
  // 图例色块不带箭头，x 轴「Q1」贴轴、数值「610」挨网格线、「产品 A」挨图例线都是
  // 正常排版，原先一律判压线，季度营收看板一轮重画 8 次、模型最后把网格线删光。
  // 流程图连线都带 marker-end（常驻规范要求），压线检查不受影响。
  const connectorLines = lines.filter(line => line.hasArrow);
  const containerRects = findContainerRects(rects);
  const dataBarKeys = findDataBarKeys(svg);

  for (const text of texts) {
    // 节点框内的正常标签（文字中心在框内且框明显大于文字）：线连的就是这个框，
    // 框内文字与框边连线「相交」是几何必然、视觉正常 —— 线检测与窄间隙检测都跳过。
    // （2026-11-16 15:41 实测修正：容差提到 12px 后，规范流程图的框内文字被误判压线。）
    const textCx = text.bbox.x + text.bbox.w / 2;
    const textCy = text.bbox.y + text.bbox.h / 2;
    const isNodeLabel = rects.some(rect => (
      textCx >= rect.x && textCx <= rect.x + rect.w
      && textCy >= rect.y && textCy <= rect.y + rect.h
      && rect.w > text.bbox.w * 1.4 && rect.h > text.bbox.h * 1.4
    ));
    // 2026-11-17：轴线刻度标签贴轴是数据图正常形态（见 isAxisTickLabel 注释），
    // 线检测跳过 —— 否则折线图 y 轴刻度全部误报，模型改到预算烧光也过不了。
    const isTickLabel = isAxisTickLabel(text, lines);
    // 1. 文字与连线相交（框内标签、轴刻度标签跳过；只查带箭头的连线）
    if (!isNodeLabel && !isTickLabel) {
      for (const line of connectorLines) {
        if (lineIntersectsBbox(line, text.bbox)) {
          issues.push({
            kind: 'text-line-overlap',
            severe: lineCrossesBbox(line, text.bbox),
            description: `文字「${text.content}」(bbox x=${text.bbox.x.toFixed(0)} y=${text.bbox.y.toFixed(0)} w=${text.bbox.w.toFixed(0)}) 距线段 (${line.x1},${line.y1})→(${line.x2},${line.y2}) 不足 ${LINE_OVERLAP_TOLERANCE_PX}px。${suggestLabelPlacement(line)}`,
          });
        }
      }
    }
    // 2. 文字与节点框相交（框内文字除外；容器框不查，见 findContainerRects）
    //    数据柱（带 data-x 的 rect）不是节点框：组合图里折线点落在柱内是常态，
    //    压在柱上的字由文字互叠 / 数据折线穿字两项检查负责，不再按「压节点框」打回。
    for (const rect of rects) {
      if (containerRects.has(rect) || dataBarKeys.has(rectKey(rect))) continue;
      if (!rectsIntersect(text.bbox, rect)) continue;
      if (isNodeLabel) continue;
      issues.push({
        kind: 'text-rect-overlap',
        severe: true,
        description: `文字「${text.content}」(bbox x=${text.bbox.x.toFixed(0)} y=${text.bbox.y.toFixed(0)}) 与矩形 (x=${rect.x} y=${rect.y} w=${rect.w} h=${rect.h}) 相交但不是框内标签，请移开或收进框内`,
      });
    }
    // 3. 文字超出 viewBox
    if (viewW != null && viewH != null) {
      if (text.bbox.x < 0 || text.bbox.y < 0
        || text.bbox.x + text.bbox.w > viewW || text.bbox.y + text.bbox.h > viewH) {
        issues.push({
          kind: 'text-outside-viewbox',
          severe: true,
          description: `文字「${text.content}」(bbox x=${text.bbox.x.toFixed(0)} y=${text.bbox.y.toFixed(0)} w=${text.bbox.w.toFixed(0)}) 超出 viewBox (0 0 ${viewW} ${viewH})，请移回画布内或加宽画布`,
        });
      }
    }
    // 4. 文字挤在两个节点框之间的窄间隙（2026-11-16 15:33 实测新增）：
    //    现场标签落在框1（底 84）与框2（顶 100）之间 —— 间隙 16px，文字高 14.3px，
    //    几何上不与任何框相交，但视觉上与上下两个框贴死。判据：文字 bbox 落在
    //    垂直方向相邻两框的间隙里，且间隙高度 < 文字高 + 8px（视觉安全余量）。
    //    只查与文字水平范围重叠的框，避免误报不相干的远处框对；框内标签跳过。
    if (!isNodeLabel) {
      const overlappingXRects = rects.filter(rect => !containerRects.has(rect) && !dataBarKeys.has(rectKey(rect))
        && text.bbox.x < rect.x + rect.w && text.bbox.x + text.bbox.w > rect.x);
      const sortedByY = [...overlappingXRects].sort((a, b) => a.y - b.y);
      for (let i = 0; i < sortedByY.length - 1; i++) {
        const upper = sortedByY[i];
        const lower = sortedByY[i + 1];
        const gapTop = upper.y + upper.h;
        const gapBottom = lower.y;
        if (gapBottom <= gapTop) continue; // 框本身相交，交给检测 2
        const gapH = gapBottom - gapTop;
        // 文字 bbox 与间隙有重叠即可（不必完全在间隙内 —— 现场文字顶部比上框底边
        // 还高 4px，同时与上框相交；那种「既压框又挤间隙」的形态两条都该报）。
        const textOverlapsGap = text.bbox.y < gapBottom && text.bbox.y + text.bbox.h > gapTop;
        if (textOverlapsGap && gapH < text.bbox.h + 8) {
          issues.push({
            kind: 'text-tight-gap',
            severe: false,
            description: `文字「${text.content}」(高 ${text.bbox.h.toFixed(0)}px) 挤在两个节点框之间的窄间隙（间隙 ${gapH.toFixed(0)}px，框底 y=${gapTop} 与框顶 y=${gapBottom}），视觉上与上下框贴死；请把标签移到框外一侧，或拉大节点间距（≥60px）`,
          });
        }
      }
    }
  }
  issues.push(...findTextTextOverlaps(texts));
  issues.push(...findDataLineThroughText(svg, texts));
  issues.push(...findConnectorEndpointIssues(svg));
  issues.push(...findLayoutIssues(svg));
  return issues;
};

/**
 * 读盘 + 校验一份 canvas 文档（adapter 调用入口）。
 * 读不到文档（路径非法/文件缺失）返回 null —— 校验是尽力而为，不阻塞渲染。
 */
export const validateCanvasDocumentGeometry = async (
  stateDir: string,
  documentPath: string,
): Promise<CanvasGeometryReport | null> => {
  const html = await readCanvasDocumentHtmlFromDisk(stateDir, documentPath);
  if (!html) return null;
  const svg = extractSvg(html);
  if (!svg) return null;
  return { documentPath, issues: validateSvgGeometry(svg) };
};

/** 把 issues 拼成给模型的结构化反馈文本（重驱提示词用）。
 *  `cardLabel` 用于一轮多图时标明这是哪张卡片，让重驱只改问题图、不动其余图。
 */
export const formatGeometryIssuesForModel = (
  report: CanvasGeometryReport,
  cardLabel?: string,
): string => {
  if (report.issues.length === 0) return '';
  const lines = report.issues.slice(0, 8).map((issue, index) => `${index + 1}. ${issue.description}`);
  const prefix = cardLabel?.trim() ? `【${cardLabel.trim()}】` : '';
  return [
    `${prefix}上一轮生成的可视化卡片存在几何问题（重叠或箭头没接到节点上），必须修正后重新调用 show_widget：`,
    ...lines,
    report.issues.length > 8 ? `（共 ${report.issues.length} 处，仅列前 8 处）` : '',
    `修正方法：直接采用上面每条给出的新坐标；其余标签同样按「标签位置公式」（竖线标签 x = 线x + ${LABEL_OFFSET_FROM_VERTICAL_LINE_PX}、横线标签 y = 线y − ${LABEL_OFFSET_FROM_HORIZONTAL_LINE_PX}）核对，确保文字与任何线段保持 ≥${LINE_OVERLAP_TOLERANCE_PX}px、不与节点框相交；带箭头连线的终点必须正好等于目标节点的边中点坐标。`,
  ].filter(Boolean).join('\n');
};
