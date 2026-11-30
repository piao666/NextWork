import { CanvasDataLabelGeometry, CanvasLineLabelPolicy } from '../../../shared/canvas/constants';
import { parseDisplayNumber } from './widgetBarScaleFix';
import { matchDataPointLabels, pointToBoxDistance } from './widgetDataLabelMatch';
import { parsePathVertices } from './widgetLineStraighten';

/**
 * 出图后程序整理单折线图的数据点数值标签（2026-11-25 新增，同日扩为「重排」）。
 *
 * 现场 1（会话 906b8b47「连续 8 天评分 6.0…6.7」）：说明书写成「在最后一个数据点旁标注 6.7」，
 * 出图模型只给末点写了标签 → 程序补齐其余点的标签。
 *
 * 现场 2（会话 80531fab「1-12 月转化率」）：模型把 4/7/9/11 月这几个**局部低点**当成「右侧
 * 上升」写到左上方，与前一个点的右上标签叠字；修复版按叠字检查的「上移 23px」照做，4 个
 * 标签浮到相邻点旁边，用户看到「数据和点对不上」。12 个点也违反了「点数 > 10 只标关键点」。
 *
 * 所以这里不只补缺，而是按规范把标签整理一遍：
 *   - 标签按**内容**认（等于该点 data-y 或数值相同，见 widgetDataLabelMatch），挪远了也认得出；
 *   - 贴着自己的点（≤ MaxLabelGapPx）且不与其他文字 / 折线相交的标签原样保留；
 *   - 离了点、或与别的标签叠字 / 被折线穿过的，删掉后按公式（dataPointLabelPlacements，
 *     局部峰谷口径）重新放；所有候选位置都放不下时，原本贴着点的保留，离了点的删掉
 *     （数值仍可悬浮查看 —— 指错点的标签比没有标签更糟）；
 *   - 点数 > MaxLabeledPoints 时只保留最大值、最小值、末点的标签，其余删掉；
 *   - 点数 ≤ MaxLabeledPoints、相邻点间距够时补齐缺的标签。
 * 根上漏写 `data-chart` 但能认定是单折线（有数据线串起 data-x 点、没有数据柱）时，补
 * `data-chart="line"`，宿主悬浮交互与本整理才能生效。
 *
 * 判据收窄，任何一条不满足就原样返回：没有带 data-x 的 `<rect>`（柱线组合图另有避让规则）；
 * 只有一个系列；没有 translate / scale / matrix 分组。
 */
export type LineLabelFixResult = {
  code: string;
  /** 补上 / 重排 / 删掉的标签个数（含补 data-chart）。 */
  fixed: number;
};

const MIN_POINTS = 2;
const MAX_POINTS = CanvasLineLabelPolicy.MaxLabeledPoints;
/** 相邻点水平间距下限（px），小于它逐点写标签必然挤在一起。 */
const MIN_POINT_GAP_PX = 28;
const DEFAULT_FONT_SIZE = 12;
const LABEL_STYLE = 'font-family:var(--font-body);fill:var(--text)';

type Point = { x: number; y: number; raw: string; value: number | null };
type Box = { x: number; y: number; w: number; h: number };
type Anchor = 'start' | 'middle' | 'end';
type TextEl = {
  x: number;
  y: number;
  content: string;
  box: Box | null;
  fontSize: number;
  anchor: Anchor;
  bold: boolean;
  start: number;
  end: number;
};
type Placement = { x: number; y: number; anchor: Anchor };

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const numAttr = (tag: string, name: string): number | null => {
  const raw = attr(tag, name);
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const round = (value: number): number => Math.round(value * 100) / 100;

const escapeXml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const decodeXml = (value: string): string =>
  value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** 与几何校验同口径：中日韩字符按 1 个字号宽，其余 0.6。 */
const CJK_RE = new RegExp('[\\u2e80-\\ufeff]');
const textWidth = (text: string, fontSize: number): number =>
  [...text].reduce((sum, char) => sum + (CJK_RE.test(char) ? fontSize : fontSize * 0.6), 0);

const fontSizeOf = (tag: string, inherited: number | null): number => {
  const fromStyle = /font-size\s*:\s*([\d.]+)/i.exec(attr(tag, 'style') ?? '')?.[1];
  const value = Number.parseFloat(fromStyle ?? attr(tag, 'font-size') ?? '');
  if (Number.isFinite(value) && value > 0) return value;
  return inherited ?? DEFAULT_FONT_SIZE;
};

const boxOf = (x: number, y: number, content: string, fontSize: number, anchor: Anchor, central: boolean): Box => {
  const w = textWidth(content, fontSize);
  const h = fontSize * 1.1;
  const left = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
  return { x: left, y: central ? y - h / 2 : y - fontSize * 0.8, w, h };
};

/** 外层 `<g>` 上继承来的 text-anchor / font-size / font-weight。 */
const inheritedFrom = (svg: string, index: number): { anchor: Anchor | null; fontSize: number | null; bold: boolean } => {
  const stack: string[] = [];
  for (const match of svg.slice(0, index).matchAll(/<g\b[^>]*>|<\/g>/gi)) {
    if (match[0].startsWith('</')) stack.pop();
    else stack.push(match[0]);
  }
  let anchor: Anchor | null = null;
  let fontSize: number | null = null;
  let bold = false;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const tag = stack[i];
    anchor ??= (/text-anchor\s*[=:]\s*"?(start|middle|end)/i.exec(tag)?.[1] as Anchor | undefined) ?? null;
    if (fontSize == null) {
      const raw = /font-size\s*[:=]\s*"?([\d.]+)/i.exec(tag)?.[1];
      fontSize = raw ? Number.parseFloat(raw) : null;
    }
    bold ||= /font-weight\s*[:=]\s*"?(?:[5-9]00|bold)/i.test(tag);
  }
  return { anchor, fontSize, bold };
};

const parseTexts = (svg: string): TextEl[] => {
  const texts: TextEl[] = [];
  for (const match of svg.matchAll(/(<text\b[^>]*>)([\s\S]*?)<\/text>/gi)) {
    const tag = match[1] ?? '';
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    const content = decodeXml((match[2] ?? '').replace(/<[^>]*>/g, '')).trim();
    if (x == null || y == null || !content) continue;
    const start = match.index ?? 0;
    const inherited = inheritedFrom(svg, start);
    const anchor = ((/text-anchor\s*[=:]\s*"?(start|middle|end)/i.exec(tag)?.[1] as Anchor | undefined)
      ?? inherited.anchor ?? 'start');
    const central = /dominant-baseline\s*[=:]\s*"?(?:central|middle)/i.test(tag);
    const fontSize = fontSizeOf(tag, inherited.fontSize);
    const bold = /font-weight\s*[:=]\s*"?(?:[5-9]00|bold)/i.test(tag) || inherited.bold;
    // 旋转等变换过的文字（竖排 y 轴名称）不参与「是不是点标签」的判断，也不参与避让。
    const box = attr(tag, 'transform') ? null : boxOf(x, y, content, fontSize, anchor, central);
    texts.push({ x, y, content, box, fontSize, anchor, bold, start, end: start + match[0].length });
  }
  return texts;
};

const parsePoints = (svg: string): Point[] | null => {
  const points: Point[] = [];
  for (const match of svg.matchAll(/<circle\b[^>]*>/gi)) {
    const tag = match[0];
    if (attr(tag, 'data-x') == null) continue;
    const raw = attr(tag, 'data-y');
    const cx = numAttr(tag, 'cx');
    const cy = numAttr(tag, 'cy');
    if (raw == null || !raw.trim() || cx == null || cy == null || attr(tag, 'transform') != null) return null;
    points.push({ x: cx, y: cy, raw: decodeXml(raw.trim()), value: parseDisplayNumber(raw) });
  }
  return points;
};

const intersects = (a: Box, b: Box): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** 线段与矩形是否相交（Liang–Barsky）。 */
const segmentHitsBox = (ax: number, ay: number, bx: number, by: number, box: Box): boolean => {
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

/**
 * 数据点标签位置：首选按公式（与常驻提示词「数据点标签位置公式」同源），其后是备选。
 * 峰 / 谷按**局部**判断（比左右相邻点都高 / 都低）。SVG y 向下：下一点 y 更小 = 右侧线段上升。
 */
export const dataPointLabelPlacements = (points: Array<{ x: number; y: number }>, index: number): Placement[] => {
  const g = CanvasDataLabelGeometry;
  const { x, y } = points[index];
  const prev = points[index - 1];
  const next = points[index + 1];
  const above: Placement = { x, y: y - g.AbovePx, anchor: 'middle' };
  const below: Placement = { x, y: y + g.BelowPx, anchor: 'middle' };
  const upLeft: Placement = { x: x - g.SideGapPx, y: y - g.SideRisePx, anchor: 'end' };
  const upRight: Placement = { x: x + g.SideGapPx, y: y - g.SideRisePx, anchor: 'start' };
  const isPeak = (!prev || prev.y >= y) && (!next || next.y >= y);
  const isValley = prev != null && next != null && prev.y < y && next.y < y;
  if (isValley) return [below, upLeft, upRight];
  if (!next || isPeak) return [above, upLeft, upRight, below];
  if (next.y < y) return [upLeft, above, below];
  return [upRight, above, below];
};

/** 根上没写 data-chart 时，是否能认定为单折线（有数据线串起 ≥2 个 data-x 点）。 */
const looksLikeLineChart = (svg: string, points: Point[]): boolean => {
  const hits = (vertices: Array<{ x: number; y: number }>) =>
    points.filter(p => vertices.some(v => Math.abs(v.x - p.x) <= 1 && Math.abs(v.y - p.y) <= 1)).length;
  for (const match of svg.matchAll(/<(path|polyline)\b[^>]*>/gi)) {
    const tag = match[0];
    if (/marker-(?:start|end|mid)/i.test(tag)) continue;
    let vertices: Array<{ x: number; y: number }> | null = null;
    if (match[1].toLowerCase() === 'path') {
      vertices = parsePathVertices(attr(tag, 'd') ?? '')?.vertices ?? null;
    } else {
      const nums = (attr(tag, 'points') ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
      if (nums.length >= 4 && nums.every(Number.isFinite)) {
        vertices = [];
        for (let k = 0; k + 1 < nums.length; k += 2) vertices.push({ x: nums[k], y: nums[k + 1] });
      }
    }
    if (vertices && hits(vertices) >= 2) return true;
  }
  return false;
};

/** 点数超过阈值时要标的点：最大值、最小值（并列取第一个）、末点。 */
const keyPointIndexes = (points: Point[]): Set<number> => {
  let max = 0;
  let min = 0;
  points.forEach((p, i) => {
    if (p.y < points[max].y) max = i;
    if (p.y > points[min].y) min = i;
  });
  return new Set([max, min, points.length - 1]);
};

const fixLineSvg = (svg: string): { svg: string; fixed: number } => {
  const unchanged = { svg, fixed: 0 };
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const chart = (attr(root, 'data-chart') ?? '').toLowerCase();
  if (chart && chart !== 'line') return unchanged;
  if (/<g\b[^>]*\stransform\s*=\s*"[^"]*(?:translate|scale|matrix)/i.test(svg)) return unchanged;
  if ([...svg.matchAll(/<rect\b[^>]*>/gi)].some(match => attr(match[0], 'data-x') != null)) return unchanged;
  if ([...svg.matchAll(/<circle\b[^>]*>/gi)].some(match => attr(match[0], 'data-x') != null
    && /stroke-dasharray/i.test(match[0]))) return unchanged; // 环形图段
  const series = new Set([...svg.matchAll(/<circle\b[^>]*>/gi)]
    .map(match => attr(match[0], 'data-series'))
    .filter((name): name is string => Boolean(name)));
  if (series.size > 1) return unchanged;

  const parsed = parsePoints(svg);
  if (!parsed || parsed.length < MIN_POINTS) return unchanged;
  if (!chart && !looksLikeLineChart(svg, parsed)) return unchanged;
  const points = [...parsed].sort((a, b) => a.x - b.x);
  const dense = points.some((point, i) => i > 0 && point.x - points[i - 1].x < MIN_POINT_GAP_PX);
  const labelAll = points.length <= MAX_POINTS;
  const wanted = labelAll ? new Set(points.map((_, i) => i)) : keyPointIndexes(points);

  const viewBox = /viewBox\s*=\s*"\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/i.exec(root);
  const canvas: Box | null = viewBox
    ? { x: Number(viewBox[1]), y: Number(viewBox[2]), w: Number(viewBox[3]), h: Number(viewBox[4]) }
    : null;
  const outside = (box: Box) => canvas != null && (box.x < canvas.x || box.y < canvas.y
    || box.x + box.w > canvas.x + canvas.w || box.y + box.h > canvas.y + canvas.h);
  const hitsLine = (box: Box) => points.some((p, k) => k + 1 < points.length
    && segmentHitsBox(p.x, p.y, points[k + 1].x, points[k + 1].y, box));

  const texts = parseTexts(svg);
  const categories = new Set([...svg.matchAll(/<(?:circle|rect)\b[^>]*>/gi)]
    .map(match => attr(match[0], 'data-x'))
    .filter((name): name is string => Boolean(name))
    .map(name => decodeXml(name).trim()));
  const labelOf = matchDataPointLabels(
    points,
    texts.map(text => ({ content: text.content, x: text.x, anchor: text.anchor, box: text.box })),
    categories,
  );
  const labelTexts = new Set(labelOf.values());

  // 沿用模型已写的点标签字号；没有就按规范 12px。
  const fontSize = labelOf.size > 0 ? texts[[...labelOf.values()][0]].fontSize : DEFAULT_FONT_SIZE;
  const occupied: Box[] = texts.flatMap((text, i) => (text.box && !labelTexts.has(i) ? [text.box] : []));
  const removed = new Set<number>();
  const relocate: number[] = [];

  // 第一轮：贴着自己的点、不叠字、不压线的标签保留；不该标的点删掉；其余待重排。
  points.forEach((point, index) => {
    const t = labelOf.get(index);
    if (t == null) {
      if (wanted.has(index) && labelAll && !dense) relocate.push(index);
      return;
    }
    if (!wanted.has(index)) {
      removed.add(t);
      return;
    }
    const box = texts[t].box!;
    const attached = pointToBoxDistance(point, box) <= CanvasDataLabelGeometry.MaxLabelGapPx;
    if (attached && !occupied.some(other => intersects(box, other)) && !hitsLine(box)) {
      occupied.push(box);
      return;
    }
    relocate.push(index);
  });

  // 第二轮：按公式重新放。
  const added: string[] = [];
  let replaced = 0;
  for (const index of relocate) {
    const point = points[index];
    const t = labelOf.get(index);
    const old = t == null ? null : texts[t];
    const size = old?.fontSize ?? fontSize;
    let placed = false;
    for (const place of dataPointLabelPlacements(points, index)) {
      const box = boxOf(place.x, place.y, point.raw, size, place.anchor, false);
      if (outside(box) || occupied.some(other => intersects(box, other)) || hitsLine(box)) continue;
      occupied.push(box);
      const weight = old?.bold ? ';font-weight:500' : '';
      added.push(`<text x="${round(place.x)}" y="${round(place.y)}" text-anchor="${place.anchor}" `
        + `style="${LABEL_STYLE};font-size:${size}px${weight}">${escapeXml(old?.content ?? point.raw)}</text>`);
      if (t != null) {
        removed.add(t);
        replaced += 1;
      }
      placed = true;
      break;
    }
    if (placed || old?.box == null) continue;
    // 放不下：原本贴着点的留着（几何校验会报叠字），离了点的删掉（指错点比没有标签更糟）。
    if (pointToBoxDistance(point, old.box) > CanvasDataLabelGeometry.MaxLabelGapPx) removed.add(t!);
    else occupied.push(old.box);
  }

  const inferChart = !chart;
  if (added.length === 0 && removed.size === 0 && !inferChart) return unchanged;
  let out = svg;
  if (added.length > 0) {
    const group = `<g data-nw-line-labels="">${added.join('')}</g>`;
    out = out.replace(/<\/svg>\s*$/i, `${group}</svg>`);
  }
  for (const t of [...removed].sort((a, b) => texts[b].start - texts[a].start)) {
    out = out.slice(0, texts[t].start) + out.slice(texts[t].end);
  }
  if (inferChart) out = out.replace(/<svg\b/i, '<svg data-chart="line"');
  // 挪位的标签（删旧 + 补新）只算一次。
  return { svg: out, fixed: added.length + removed.size - replaced + (inferChart ? 1 : 0) };
};

export const fixWidgetLineLabels = (widgetCode: string): LineLabelFixResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixLineSvg(svg);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
