import {
  findContainerRects,
  parseShapes,
  parseTextElements,
  stripDefinitions,
  tracePathPoints,
} from './canvasGeometryValidator';

/**
 * 出图后程序把「压在文字上的那一段连线」挖掉（2026-11-27 会话「采购申请审批泳道图」）。
 *
 * 现场：一条回退线竖直穿过左侧泳道名「申请人」「部门主管」，分支标签「＞5000」正好写在
 * 竖线上，字被线划掉。几何校验原先把泳道背景框当成这些文字的「宿主框」，压线检查整段跳过，
 * 没有触发修复（见 validateSvgGeometry 的 isNodeLabel）。
 *
 * 做法：不挪文字、不改连线坐标（挪动会牵连端点吸附、连通性、分支标签归属等一串校验），
 * 只在 SVG 里加一个 `<mask>`：整画布白底、每个被线穿过的文字 bbox（外扩几像素）挖成黑块，
 * 再给穿过文字的连线元素挂上 `mask="url(#…)"`。线在文字处断开，背景照常透出来，
 * 浅色 / 深色主题都不受影响。几何校验认得这个 mask（线的 holes 盖住文字就不算压线）。
 *
 * 范围（刻意取窄）：
 *   - 数据图（根上 data-chart 或数据点带 data-x）整张跳过：坐标轴 / 网格线贴字是正常排版；
 *   - 有 transform 的图整张跳过（坐标不在根坐标系里）；
 *   - 节点框 / 菱形里的文字不处理（线穿节点框另有 connector-through-node 校验）；
 *   - 只认真正穿过文字（无容差）的线段，贴近但没穿过的不动；
 *   - 自己已经带 mask 的元素不动。
 * 可重复执行：先清掉上一次加的 mask 再重算（修复版、改图底稿里都可能带着旧的）。
 */
export type LabelLineGapResult = {
  code: string;
  /** 挂上 mask 的连线元素个数。 */
  fixed: number;
};

type Box = { x: number; y: number; w: number; h: number };
type Point = [number, number];

export const LABEL_LINE_GAP_MASK_PREFIX = 'nw-label-gap';
/** 挖空区比文字 bbox 左右各宽、上下各高多少（px）：线头不贴着字。 */
const HOLE_PAD_X_PX = 4;
const HOLE_PAD_Y_PX = 2;
/** 判「穿过」时把文字 bbox 内缩 1px：下划线这类贴着字底的线不算。 */
const CROSS_INSET_PX = 1;
/** 宽度占画布这个比例以上的矩形不算节点框（泳道背景挤出节点时可能不被认成容器）。 */
const WIDE_BACKGROUND_RATIO = 0.5;

/**
 * 宽字符：中日韩 + 全角符号（「＞」「（」等在 U+FF00–U+FFEF，按 1 个字号宽）。
 * 比几何校验的估宽略宽：挖空区宁大勿小，留半个字露在线下就白挖了。
 */
const WIDE_CHAR_RE = new RegExp('[\\u2e80-\\ufeff\\uff00-\\uffef]');
const estimateWidth = (text: string, fontSize: number): number =>
  [...text].reduce((sum, char) => sum + (WIDE_CHAR_RE.test(char) ? fontSize : fontSize * 0.6), 0);

const round = (value: number): number => Math.round(value * 10) / 10;

const num = (attrs: string, name: string): number | null => {
  const match = new RegExp(`\\b${name}="(-?[\\d.]+)"`).exec(attrs);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
};

const pointInBox = (px: number, py: number, box: Box): boolean =>
  px >= box.x && px <= box.x + box.w && py >= box.y && py <= box.y + box.h;

/** 线段与矩形是否相交（Liang–Barsky）。 */
const segmentCrossesBox = ([ax, ay]: Point, [bx, by]: Point, box: Box): boolean => {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const clips: Array<[number, number]> = [
    [-dx, ax - box.x], [dx, box.x + box.w - ax], [-dy, ay - box.y], [dy, box.y + box.h - ay],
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

/** defs / marker / mask 等定义块的区间：里面的形状不是连线。 */
const definitionRanges = (svg: string): Array<[number, number]> => {
  const ranges: Array<[number, number]> = [];
  for (const match of svg.matchAll(/<(defs|marker|mask|clipPath|pattern|symbol)\b[\s\S]*?<\/\1>/gi)) {
    ranges.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
  }
  return ranges;
};

/** 连线元素的线段；闭合 path（形状）、曲线返回空。多段 path（`M… L… M… L…`）逐段拆开。 */
const segmentsOf = (tag: string, attrs: string): Array<[Point, Point]> => {
  let polylines: Point[][] = [];
  if (tag === 'line') {
    const x1 = num(attrs, 'x1');
    const y1 = num(attrs, 'y1');
    const x2 = num(attrs, 'x2');
    const y2 = num(attrs, 'y2');
    if (x1 != null && y1 != null && x2 != null && y2 != null) polylines = [[[x1, y1], [x2, y2]]];
  } else if (tag === 'path') {
    const d = /\bd="([^"]*)"/.exec(attrs)?.[1];
    if (!d || /[Zz]/.test(d)) return [];
    const parts = /m/.test(d) ? [d] : d.split(/(?=M)/).filter(part => part.trim());
    polylines = parts.map(tracePathPoints).filter((points): points is Point[] => points != null);
  } else {
    const raw = /\bpoints="([^"]*)"/.exec(attrs)?.[1] ?? '';
    const numbers = (raw.match(/-?\d*\.?\d+/g) ?? []).map(Number.parseFloat);
    const points: Point[] = [];
    for (let i = 0; i + 1 < numbers.length; i += 2) points.push([numbers[i], numbers[i + 1]]);
    polylines = [points];
  }
  return polylines.flatMap(points => points.slice(1).map((point, i): [Point, Point] => [points[i], point]));
};

const stripPreviousGap = (svg: string): string => svg
  .replace(/<defs data-nw-label-gap="">[\s\S]*?<\/defs>/g, '')
  .replace(new RegExp(`\\s+mask="url\\(#${LABEL_LINE_GAP_MASK_PREFIX}-\\d+\\)"`, 'g'), '');

const ELEMENT_RE = /<(line|path|polyline)\b([^>]*?)(\/?)>/gi;

const gapSvg = (rawSvg: string, maskId: string): { svg: string; fixed: number } => {
  const svg = stripPreviousGap(rawSvg);
  const changed = svg !== rawSvg;
  const unchanged = { svg, fixed: 0 };
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  if (!root || /\bdata-chart\s*=/i.test(root) || /\bdata-x\s*=/.test(svg)) return unchanged;
  const body = stripDefinitions(svg);
  if (/<(?:g|rect|line|path|polyline|polygon|circle|text)\b[^>]*\btransform\s*=/i.test(body)) return unchanged;

  const viewBox = /viewBox\s*=\s*"\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/i.exec(root);
  const canvas: Box = viewBox
    ? { x: Number(viewBox[1]), y: Number(viewBox[2]), w: Number(viewBox[3]), h: Number(viewBox[4]) }
    : { x: -5000, y: -5000, w: 20000, h: 20000 };

  // 节点框：不是容器（泳道背景、层带）、也不是铺满半张画布的背景的矩形，以及菱形 / 多边形 / 圆。
  const shapes = parseShapes(body);
  const rects = shapes.flatMap(shape => (shape.kind === 'rect' ? [shape] : []));
  const containers = findContainerRects(rects);
  const hosts: Box[] = shapes.flatMap((shape): Box[] => {
    if (shape.kind === 'rect') {
      if (containers.has(shape) || (viewBox && shape.w >= canvas.w * WIDE_BACKGROUND_RATIO)) return [];
      return [shape];
    }
    if (shape.kind === 'circle') return [{ x: shape.cx - shape.r, y: shape.cy - shape.r, w: shape.r * 2, h: shape.r * 2 }];
    const xs = shape.points.map(([px]) => px);
    const ys = shape.points.map(([, py]) => py);
    return [{ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }];
  });

  const labels = parseTextElements(body)
    .filter(text => !hosts.some(host => pointInBox(text.bbox.x + text.bbox.w / 2, text.bbox.y + text.bbox.h / 2, host)))
    .map((text) => {
      // 竖排（旋转 ±90°）文字校验器已按竖排算好 bbox，照用；横排按宽字符口径重估宽度。
      if (text.bbox.h > text.bbox.w) return text.bbox;
      const w = Math.max(estimateWidth(text.content, text.fontSize), text.bbox.w);
      const x = text.anchor === 'middle' ? text.x - w / 2 : text.anchor === 'end' ? text.x - w : text.x;
      return { x, y: text.bbox.y, w, h: text.bbox.h };
    });
  if (labels.length === 0) return unchanged;

  const defs = definitionRanges(svg);
  const holes = new Set<number>();
  const masked = new Set<number>();
  for (const match of svg.matchAll(ELEMENT_RE)) {
    const offset = match.index ?? 0;
    if (defs.some(([from, to]) => offset >= from && offset < to)) continue;
    const attrs = match[2] ?? '';
    if (/\bmask\s*[=:]/i.test(attrs)) continue;
    const segments = segmentsOf(match[1].toLowerCase(), attrs);
    let crosses = false;
    labels.forEach((box, index) => {
      const inner = {
        x: box.x + CROSS_INSET_PX, y: box.y + CROSS_INSET_PX,
        w: box.w - CROSS_INSET_PX * 2, h: box.h - CROSS_INSET_PX * 2,
      };
      if (inner.w <= 0 || inner.h <= 0) return;
      if (segments.some(([a, b]) => segmentCrossesBox(a, b, inner))) {
        holes.add(index);
        crosses = true;
      }
    });
    if (crosses) masked.add(offset);
  }
  if (masked.size === 0) return changed ? unchanged : { svg: rawSvg, fixed: 0 };

  const holeRects = [...holes].map((index) => {
    const box = labels[index];
    return `<rect x="${round(box.x - HOLE_PAD_X_PX)}" y="${round(box.y - HOLE_PAD_Y_PX)}" `
      + `width="${round(box.w + HOLE_PAD_X_PX * 2)}" height="${round(box.h + HOLE_PAD_Y_PX * 2)}" fill="black"/>`;
  }).join('');
  // userSpaceOnUse 必须写：默认按元素 bbox 算遮罩区，竖线 / 横线的 bbox 一边是 0，整条线会消失。
  const mask = `<defs data-nw-label-gap=""><mask id="${maskId}" maskUnits="userSpaceOnUse" `
    + `x="${canvas.x}" y="${canvas.y}" width="${canvas.w}" height="${canvas.h}">`
    + `<rect x="${canvas.x}" y="${canvas.y}" width="${canvas.w}" height="${canvas.h}" fill="white"/>${holeRects}</mask></defs>`;

  const withMask = svg.replace(ELEMENT_RE, (whole, tag: string, attrs: string, selfClose: string, offset: number) => (
    masked.has(offset) ? `<${tag}${attrs} mask="url(#${maskId})"${selfClose}>` : whole
  ));
  const out = withMask.replace(/<svg\b[^>]*>/i, opening => `${opening}${mask}`);
  return { svg: out, fixed: masked.size };
};

/** 给 widget 代码里每张 `<svg>` 的「线穿过文字」处挖空。没有可处理的地方时原样返回。 */
export const gapWidgetLabelLines = (widgetCode: string): LabelLineGapResult => {
  let fixed = 0;
  let index = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = gapSvg(svg, `${LABEL_LINE_GAP_MASK_PREFIX}-${index}`);
    index += 1;
    fixed += result.fixed;
    return result.svg;
  });
  return { code, fixed };
};
