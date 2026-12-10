/**
 * 出图后程序收紧流程图两行之间的空白（2026-11-26）。
 *
 * 现场（会话「依次讲解登录 / 支付 / 退款」三张蛇形流程图）：三张图第二行中心 y 都是 276、
 * 换行竖线都在 170px 左右。「订单支付」第一行下方没有任何出口框，按公式 cy₂ = B + 92
 * 只需 60px，模型却照「两行约 420」的总高倒推，把第二行压到了 276 —— 换行箭头不管第二行
 * 挤不挤都很长。这类空白不需要再让模型重画：整张图里找一条「只有竖直箭头穿过」的空白横带，
 * 把它下方的全部元素整体上移，空白收到 ROW_GAP_TARGET_PX，viewBox 同步变矮。
 *
 * 刻意取窄，任何拿不准的情况原样返回：
 *  - 只处理带箭头连线的结构图；数据图（data-chart / data-x）、有 transform / tspan /
 *    ellipse / image / foreignObject / use 的图整张跳过；
 *  - 空白带内只允许出现**竖直**带箭头线段（整段贯穿空白带）和贴着这些线段的分支标签；
 *    有横线、斜线、无箭头的线、曲线、别的文字落在带里就不动；
 *  - 只收紧最大的一条空白带，且上下两侧各至少有 2 个节点；
 *  - 整体平移（下方元素坐标同减一个数），图内相对几何不变；穿过空白带的竖线只缩短，
 *    不会新增交叉或穿框；贴在竖线旁的标签上移一半，仍在线段中点附近。
 *
 * 竖向流程图（2026-12-08 用户要求，「公司组织架构图」集团 → … → 项目组）：节点从上到下一列排、
 * 相邻节点用竖直箭头连时，模型照通用「垂直间距 60」把每根箭头都画成 60px。这类图另走一条：
 * 竖直箭头段多于水平箭头段时，**每一条**只有竖直箭头穿过的空白带都收到
 * max(CanvasVerticalFlowGeometry.BareArrowLengthPx, 带里标签文字长度 + LabelClearancePx)。只缩短、
 * 不拉长；带里的标签移到收紧后的线段中点。上面的取窄条件同样适用。
 */

import { CanvasVerticalFlowGeometry } from '../../../shared/canvas/constants';
import {
  buildInheritedMarkerLookup,
  MARKER_END_ATTR_RE,
  readOwnMarker,
  stripDefinitions,
  tracePathPoints,
} from './canvasGeometryValidator';

type Point = [number, number];

export type FlowRowCompactResult = {
  code: string;
  /** 收紧的 SVG 张数（每张至多计 1；竖向流程图一张里可能同时收紧多条空白带）。 */
  fixed: number;
};

/** 收紧后两行之间留的空白：与「菱形下顶点 → 出口框顶边」的 56 同口径。 */
export const ROW_GAP_TARGET_PX = 56;
/** 少于这个数不动，避免为几像素改写整张图。 */
const MIN_SHIFT_PX = 12;
/** 竖向流程图逐段收紧时，单段少于这个数不动（只差几像素的段不必改写）。 */
const MIN_VERTICAL_FLOW_SHIFT_PX = 4;
/** 竖向流程图至少这么多个节点、这么多段竖直箭头才按竖向主链收紧。 */
const VERTICAL_FLOW_MIN_NODES = 3;
const VERTICAL_FLOW_MIN_ARROWS = 2;
/** 分支标签离竖线多远仍算「挂在这根线上」。 */
const ATTACHED_LABEL_MAX_DX_PX = 48;
/** 节点的尺寸范围（与几何校验对节点的认定同量级）；更大的矩形当背景容器。 */
const NODE_MIN_W = 40;
const NODE_MIN_H = 24;
const NODE_MAX_H = 140;
const EPS = 0.5;

type Span = { top: number; bottom: number; left: number; right: number };

const formatCoord = (value: number): string => String(Math.round(value * 10) / 10);

const readNum = (attrs: string, name: string): number | null => {
  const match = new RegExp(`(?:^|\\s)${name}="(-?[\\d.]+)"`).exec(attrs);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
};

const setNum = (attrs: string, name: string, value: number): string =>
  attrs.replace(new RegExp(`((?:^|\\s)${name}=")(-?[\\d.]+)(")`), `$1${formatCoord(value)}$3`);

const parsePoints = (raw: string): Point[] => {
  const numbers = (raw.match(/-?\d*\.?\d+/g) ?? []).map(Number.parseFloat);
  const points: Point[] = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) points.push([numbers[i], numbers[i + 1]]);
  return points;
};

const spanOf = (points: Point[]): Span => ({
  top: Math.min(...points.map(([, y]) => y)),
  bottom: Math.max(...points.map(([, y]) => y)),
  left: Math.min(...points.map(([x]) => x)),
  right: Math.max(...points.map(([x]) => x)),
});

const readFontSize = (attrs: string): number => {
  const fromAttr = readNum(attrs, 'font-size');
  if (fromAttr != null) return fromAttr;
  const style = /font-size\s*:\s*([\d.]+)px/i.exec(attrs);
  return style ? Number.parseFloat(style[1]) : 13;
};

const textWidth = (content: string, fontSize: number): number => {
  let width = 0;
  for (const char of content) width += /[\u2e80-\ufeff]/.test(char) ? fontSize : fontSize * 0.6;
  return width;
};

const rangesOf = (svg: string, re: RegExp): Array<[number, number]> => {
  const ranges: Array<[number, number]> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg))) ranges.push([match.index, match.index + match[0].length]);
  return ranges;
};

type TextItem = { span: Span; offset: number; width: number };
type VerticalSegment = { x: number; top: number; bottom: number };

type Layout = {
  /** 占据纵向空间的元素（不含竖直箭头线段与文字）。 */
  blocks: Span[];
  /** 背景容器：跨过空白带时一起变矮。 */
  containers: Span[];
  nodes: Span[];
  texts: TextItem[];
  verticals: VerticalSegment[];
  /** 带箭头连线里的水平段数（判断主链是不是竖向的）。 */
  horizontalArrows: number;
};

/** 解析一张 SVG；遇到处理不了的写法返回 null（整张不动）。 */
const readLayout = (svg: string, viewBoxW: number, viewBoxH: number): Layout | null => {
  const body = stripDefinitions(svg);
  if (/<(?:ellipse|image|foreignObject|use|tspan|textPath)\b/i.test(body)) return null;
  if (/<[a-z]+\b[^>]*\btransform\s*=/i.test(body)) return null;
  const skip = [...rangesOf(svg, /<defs\b[\s\S]*?<\/defs>/gi), ...rangesOf(svg, /<marker\b[\s\S]*?<\/marker>/gi)];
  const skipped = (offset: number) => skip.some(([from, to]) => offset >= from && offset < to);
  const inheritsArrow = buildInheritedMarkerLookup(svg, MARKER_END_ATTR_RE);

  const layout: Layout = { blocks: [], containers: [], nodes: [], texts: [], verticals: [], horizontalArrows: 0 };
  const addConnector = (points: Point[]) => {
    for (let i = 0; i + 1 < points.length; i += 1) {
      const [[ax, ay], [bx, by]] = [points[i], points[i + 1]];
      if (Math.abs(ax - bx) <= EPS && Math.abs(ay - by) > EPS) {
        layout.verticals.push({ x: ax, top: Math.min(ay, by), bottom: Math.max(ay, by) });
      } else {
        if (Math.abs(ay - by) <= EPS && Math.abs(ax - bx) > EPS) layout.horizontalArrows += 1;
        layout.blocks.push(spanOf([points[i], points[i + 1]]));
      }
    }
  };
  const addShape = (span: Span) => {
    const w = span.right - span.left;
    const h = span.bottom - span.top;
    if (w >= viewBoxW * 0.6 && h >= viewBoxH * 0.6) {
      layout.containers.push(span);
      return;
    }
    layout.blocks.push(span);
    if (w >= NODE_MIN_W && h >= NODE_MIN_H && h <= NODE_MAX_H) layout.nodes.push(span);
  };

  let ok = true;
  const elementRe = /<(rect|polygon|polyline|line|path|circle|text)\b([^>]*?)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = elementRe.exec(svg)) && ok) {
    if (skipped(match.index)) continue;
    const tag = match[1].toLowerCase();
    const attrs = match[2] ?? '';
    const hasArrow = readOwnMarker(attrs, MARKER_END_ATTR_RE) ?? inheritsArrow(match.index);
    if (tag === 'rect') {
      const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(name => readNum(attrs, name));
      if (w == null || h == null) { ok = false; break; }
      addShape({ left: x ?? 0, top: y ?? 0, right: (x ?? 0) + w, bottom: (y ?? 0) + h });
    } else if (tag === 'circle') {
      const [cx, cy, r] = ['cx', 'cy', 'r'].map(name => readNum(attrs, name));
      if (cx == null || cy == null || r == null) { ok = false; break; }
      addShape({ left: cx - r, right: cx + r, top: cy - r, bottom: cy + r });
    } else if (tag === 'line') {
      const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(name => readNum(attrs, name));
      if (x1 == null || y1 == null || x2 == null || y2 == null) { ok = false; break; }
      if (hasArrow) addConnector([[x1, y1], [x2, y2]]);
      else layout.blocks.push(spanOf([[x1, y1], [x2, y2]]));
    } else if (tag === 'polygon' || tag === 'polyline') {
      const points = parsePoints(/\bpoints="([^"]*)"/.exec(attrs)?.[1] ?? '');
      if (points.length < 2) { ok = false; break; }
      if (tag === 'polyline' && hasArrow) addConnector(points);
      else if (tag === 'polygon') addShape(spanOf(points));
      else layout.blocks.push(spanOf(points));
    } else if (tag === 'path') {
      const d = /\bd="([^"]*)"/.exec(attrs)?.[1];
      const points = d ? tracePathPoints(d) : null;
      // 曲线 / 圆弧挪不动，整张不动。
      if (!points) { ok = false; break; }
      const closed = /[Zz]/.test(d!);
      if (hasArrow && !closed) addConnector(points);
      else if (closed) addShape(spanOf(points));
      else layout.blocks.push(spanOf(points));
    } else {
      const x = readNum(attrs, 'x');
      const y = readNum(attrs, 'y');
      if (x == null || y == null) { ok = false; break; }
      const close = svg.indexOf('</text>', match.index);
      const content = close > 0 ? svg.slice(match.index + match[0].length, close).replace(/<[^>]*>/g, '').trim() : '';
      if (!content) continue;
      const fontSize = readFontSize(attrs);
      const width = textWidth(content, fontSize);
      const anchor = /text-anchor\s*[=:]\s*"?(middle|end)/.exec(attrs)?.[1];
      const left = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
      // 基线写法不确定（central / 默认），上下各留余量，宁可算大。
      layout.texts.push({
        offset: match.index,
        width,
        span: { left, right: left + width, top: y - fontSize, bottom: y + fontSize * 0.6 },
      });
    }
  }
  return ok ? layout : null;
};

/** 纵向空白带：[start, end] 内没有任何 block。 */
const findGaps = (blocks: Span[]): Array<{ start: number; end: number }> => {
  const sorted = [...blocks].sort((a, b) => a.top - b.top);
  const gaps: Array<{ start: number; end: number }> = [];
  let reach = Number.NEGATIVE_INFINITY;
  for (const block of sorted) {
    if (reach !== Number.NEGATIVE_INFINITY && block.top > reach + EPS) gaps.push({ start: reach, end: block.top });
    reach = Math.max(reach, block.bottom);
  }
  return gaps;
};

/** 一条要收紧的空白带：带底以下整体上移 shift；带里挂在竖线旁的标签移到收紧后的带中点。 */
type GapCut = { gapStart: number; gapEnd: number; shift: number; attachedTextOffsets: Set<number> };
type CompactPlan = { cuts: GapCut[] };

/**
 * 一条空白带能不能收紧：竖直箭头要么不碰它、要么从带顶贯穿到带底；带里的文字只能是贴着这些竖线的
 * 标签；背景容器要么整个包住它、要么不碰它。可以收紧时返回挂在竖线旁的标签，否则返回 null。
 */
const checkGap = (layout: Layout, gap: { start: number; end: number }): TextItem[] | null => {
  // 竖直箭头线段：要么不碰空白带，要么从带顶贯穿到带底（换行线）；停在带里的不动。
  const crossing: VerticalSegment[] = [];
  for (const segment of layout.verticals) {
    if (segment.bottom <= gap.start + EPS || segment.top >= gap.end - EPS) continue;
    if (segment.top > gap.start + EPS || segment.bottom < gap.end - EPS) return null;
    crossing.push(segment);
  }
  if (crossing.length === 0) return null;

  // 锚点落在带里的文字只能是贴着换行线的分支标签，跟着线段中点移动。锚点在带外的文字
  // （如第二行横线上方的「是」，字身探进带底几像素）按锚点归属跟着上 / 下两部分走。
  const attached: TextItem[] = [];
  for (const text of layout.texts) {
    const { span } = text;
    const anchorY = (span.top + span.bottom) / 2;
    if (anchorY <= gap.start + EPS || anchorY >= gap.end - EPS) continue;
    const near = crossing.some(segment => {
      const dx = Math.max(span.left - segment.x, segment.x - span.right, 0);
      return dx <= ATTACHED_LABEL_MAX_DX_PX;
    });
    if (!near) return null;
    attached.push(text);
  }
  // 背景容器必须整个包住空白带（跟着变矮），不能只伸进一半。
  for (const container of layout.containers) {
    const touches = container.bottom > gap.start + EPS && container.top < gap.end - EPS;
    if (touches && (container.top > gap.start + EPS || container.bottom < gap.end - EPS)) return null;
  }
  return attached;
};

/** 竖直箭头段多于水平箭头段，且节点、竖直箭头都够数：主链是竖向的。 */
const isVerticalFlow = (layout: Layout): boolean => layout.nodes.length >= VERTICAL_FLOW_MIN_NODES
  && layout.verticals.length >= VERTICAL_FLOW_MIN_ARROWS
  && layout.verticals.length > layout.horizontalArrows;

/** 竖向流程图：每一条只有竖直箭头穿过的空白带都收到「短箭头」长度（有标签时按标签长度加长）。 */
const planVerticalFlowCompaction = (layout: Layout): CompactPlan | null => {
  const cuts: GapCut[] = [];
  for (const gap of findGaps(layout.blocks)) {
    const attached = checkGap(layout, gap);
    if (!attached) continue;
    const labelLength = attached.reduce((longest, text) => Math.max(longest, text.width), 0);
    const target = labelLength > 0
      ? Math.max(CanvasVerticalFlowGeometry.BareArrowLengthPx, Math.ceil(labelLength + CanvasVerticalFlowGeometry.LabelClearancePx))
      : CanvasVerticalFlowGeometry.BareArrowLengthPx;
    const shift = Math.floor(gap.end - gap.start - target);
    if (shift < MIN_VERTICAL_FLOW_SHIFT_PX) continue;
    cuts.push({ gapStart: gap.start, gapEnd: gap.end, shift, attachedTextOffsets: new Set(attached.map(text => text.offset)) });
  }
  return cuts.length > 0 ? { cuts } : null;
};

/** 横排流程图两行之间：只收紧最大的那一条空白带，收到 ROW_GAP_TARGET_PX。 */
const planRowCompaction = (layout: Layout): CompactPlan | null => {
  if (layout.nodes.length < 4 || layout.verticals.length === 0) return null;
  const gap = findGaps(layout.blocks).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
  if (!gap) return null;
  const shift = Math.floor(gap.end - gap.start - ROW_GAP_TARGET_PX);
  if (shift < MIN_SHIFT_PX) return null;

  const above = layout.nodes.filter(node => node.bottom <= gap.start + EPS).length;
  const below = layout.nodes.filter(node => node.top >= gap.end - EPS).length;
  if (above < 2 || below < 2) return null;

  const attached = checkGap(layout, gap);
  if (!attached) return null;
  return { cuts: [{ gapStart: gap.start, gapEnd: gap.end, shift, attachedTextOffsets: new Set(attached.map(text => text.offset)) }] };
};

const planCompaction = (layout: Layout): CompactPlan | null => (
  isVerticalFlow(layout) ? planVerticalFlowCompaction(layout) : planRowCompaction(layout)
);

const toPathData = (points: Point[], closed: boolean): string => {
  const vertices = closed && points.length > 1
    && points[0][0] === points[points.length - 1][0] && points[0][1] === points[points.length - 1][1]
    ? points.slice(0, -1)
    : points;
  const path = vertices.map(([px, py], index) => `${index === 0 ? 'M' : 'L'}${formatCoord(px)},${formatCoord(py)}`).join(' ');
  return closed ? `${path} Z` : path;
};

const applyCompaction = (svg: string, plan: CompactPlan, viewBoxH: number, viewBoxW: number): string => {
  const { cuts } = plan;
  const totalShift = cuts.reduce((sum, cut) => sum + cut.shift, 0);
  const skip = [...rangesOf(svg, /<defs\b[\s\S]*?<\/defs>/gi), ...rangesOf(svg, /<marker\b[\s\S]*?<\/marker>/gi)];
  const skipped = (offset: number) => skip.some(([from, to]) => offset >= from && offset < to);
  // 原坐标 y 以上所有带的累计位移：y 在某条带底以下，就要减去这条带收掉的高度。
  const moveY = (y: number) => y - cuts.reduce((sum, cut) => (y >= cut.gapEnd - EPS ? sum + cut.shift : sum), 0);
  const movePoints = (points: Point[]): Point[] => points.map(([px, py]) => [px, moveY(py)] as Point);
  // 挂在竖线旁的标签：移到收紧后那条带的中点（原中点下移量 = 带上方累计位移 + 本带位移的一半）。
  const moveAttachedText = (offset: number, y: number): number | null => {
    const cut = cuts.find(candidate => candidate.attachedTextOffsets.has(offset));
    return cut ? moveY(y) - cut.shift / 2 : null;
  };

  const elementRe = /<(rect|polygon|polyline|line|path|circle|text)\b([^>]*?)(\/?)>/gi;
  let code = svg.replace(elementRe, (whole, tag: string, attrs: string, selfClose: string, offset: number) => {
    if (skipped(offset)) return whole;
    const kind = tag.toLowerCase();
    let next = attrs;
    if (kind === 'rect') {
      const y = readNum(attrs, 'y') ?? 0;
      const h = readNum(attrs, 'height') ?? 0;
      const w = readNum(attrs, 'width') ?? 0;
      const isContainer = w >= viewBoxW * 0.6 && h >= viewBoxH * 0.6;
      if (isContainer) {
        // 背景容器：顶边按位移规则走，底边跟着它包住的带一起收（planCompaction 已保证不会半包）。
        const top = moveY(y);
        const bottom = moveY(y + h);
        if (top !== y && readNum(attrs, 'y') != null) next = setNum(next, 'y', top);
        if (bottom - top !== h) next = setNum(next, 'height', bottom - top);
      } else if (readNum(attrs, 'y') != null && moveY(y) !== y) {
        next = setNum(attrs, 'y', moveY(y));
      }
    } else if (kind === 'circle') {
      const cy = readNum(attrs, 'cy');
      if (cy != null && moveY(cy) !== cy) next = setNum(attrs, 'cy', moveY(cy));
    } else if (kind === 'line') {
      for (const name of ['y1', 'y2']) {
        const value = readNum(next, name);
        if (value != null && moveY(value) !== value) next = setNum(next, name, moveY(value));
      }
    } else if (kind === 'polygon' || kind === 'polyline') {
      const raw = /\bpoints="([^"]*)"/.exec(attrs);
      if (raw) {
        const moved = movePoints(parsePoints(raw[1]));
        next = attrs.replace(raw[0], `points="${moved.map(([px, py]) => `${formatCoord(px)},${formatCoord(py)}`).join(' ')}"`);
      }
    } else if (kind === 'path') {
      const raw = /\bd="([^"]*)"/.exec(attrs);
      const points = raw ? tracePathPoints(raw[1]) : null;
      if (raw && points && points.some(([, py]) => moveY(py) !== py)) {
        next = attrs.replace(raw[0], `d="${toPathData(movePoints(points), /[Zz]/.test(raw[1]))}"`);
      }
    } else {
      const y = readNum(attrs, 'y');
      if (y == null) return whole;
      const attachedY = moveAttachedText(offset, y);
      if (attachedY != null) next = setNum(attrs, 'y', attachedY);
      else if (moveY(y) !== y) next = setNum(attrs, 'y', moveY(y));
    }
    return next === attrs ? whole : `<${tag}${next}${selfClose}>`;
  });
  // 根节点 viewBox（以及与它相等的数值 height）同步变矮。
  code = code.replace(/^<svg\b[^>]*>/i, (root) => {
    let next = root.replace(/viewBox="([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)"/i,
      (_m, x, y, w, h) => `viewBox="${x} ${y} ${w} ${formatCoord(Number.parseFloat(h) - totalShift)}"`);
    const height = readNum(root, 'height');
    if (height != null && Math.abs(height - viewBoxH) <= EPS) next = setNum(next, 'height', height - totalShift);
    return next;
  });
  return code;
};

const compactSvg = (svg: string): { code: string; fixed: number } => {
  const unchanged = { code: svg, fixed: 0 };
  const root = /^<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  if (/\bdata-chart\s*=/i.test(root) || /\bdata-x\s*=/.test(svg)) return unchanged;
  const viewBox = /viewBox="([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)"/i.exec(root);
  if (!viewBox || Number.parseFloat(viewBox[1]) !== 0 || Number.parseFloat(viewBox[2]) !== 0) return unchanged;
  const viewBoxW = Number.parseFloat(viewBox[3]);
  const viewBoxH = Number.parseFloat(viewBox[4]);
  const layout = readLayout(svg, viewBoxW, viewBoxH);
  if (!layout) return unchanged;
  const plan = planCompaction(layout);
  if (!plan) return unchanged;
  return { code: applyCompaction(svg, plan, viewBoxH, viewBoxW), fixed: 1 };
};

/**
 * 收紧 widget 代码里每张 `<svg>` 两行之间多余的空白。不是 SVG、或没有可收紧的空白时原样返回。
 */
export const compactWidgetFlowRows = (widgetCode: string): FlowRowCompactResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = compactSvg(svg);
    fixed += result.fixed;
    return result.code;
  });
  return { code, fixed };
};
