import { parseDisplayNumber } from './widgetBarScaleFix';

/**
 * 出图后程序补齐单折线图漏写的 data-x / data-y，并把挤歪的类目横向重新等距排开（2026-11-26 新增）。
 *
 * 现场（诊断包 b765184e「连续 8 天评分 6.0…6.7」，cv_988d190e）：刻度只画到 6.5，第 7、8 天写成
 * cy=0 / cy=-40 冲出绘图区；第 8 天横向本该在 x≈682，被硬压到绘图区右沿 640，和第 7 天挤在一起。
 * `<circle>` 全没写 data-x / data-y，单轴折线比例尺校正（fixWidgetLineAxisScale）只认带标注的点，
 * 整张图跳过。刻度、点位都是纯算术，这里先把标注补上，后面的比例尺校正就能直接重算，
 * 不必让出图模型再修一次（一次修复 6–8 秒、常只修好一半，偶尔 60 秒超时）。
 *
 * 两步，判据都收得很窄，任何一条不满足就原样返回（交给几何校验打回重画）：
 *
 *   1. 补标注（只处理整张图一个 data-x / data-y 都没写的）：
 *      - 根 `data-chart="line"`，没有 translate / scale / matrix；
 *      - 恰好一条数据折线：不带箭头、每个顶点上都有一个 `<circle>`（±1px），N ≥ 2；
 *      - x 轴标签：绘图区下沿以下同一行恰好 N 个文字，按 x 排序后与各点 x 一一对齐；
 *      - 数值取自绘图说明书：恰好一串（按值去重后）由「、，, / ；」分隔、个数正好为 N 的数字，
 *        且不是 x 轴标签本身的数字（「1月、2月、3月、4月」）；
 *      - 绘图区内的点高低顺序与数值大小基本一致（防止把别的数据串套到这张图上）。
 *      满足后给每个点写 `data-x`（x 轴标签）与 `data-y`（说明书里的写法）。
 *   2. 横向重排（带标注的单折线图都适用）：x 轴标签与点一一对齐、点间距明显不等（偏离中位数
 *      超过 25%）或有点出了绘图区左右沿时，按类目带宽 (x1 − x0) / N 把第 i 个类目放在
 *      x0 + 带宽 × (i + 0.5)，点、折线顶点、x 轴标签一起挪。
 */

export type LineAnnotateFixResult = {
  code: string;
  /** 补上标注或挪动横坐标的点个数。 */
  fixed: number;
};

type Pt = { x: number; y: number };
type Edit = { start: number; end: number; text: string };
type Circle = Pt & { tag: string; start: number; end: number };
type Label = Pt & { tag: string; start: number; end: number; content: string };
type DataLine = { tag: string; start: number; end: number; vertices: Pt[] };

const VERTEX_MATCH_PX = 1;
const UNEVEN_GAP_RATIO = 0.25;
const LABEL_ALIGN_MIN_PX = 3;
const LABEL_ALIGN_GAP_RATIO = 0.15;
/** 点高低顺序与数值大小一致的点对比例下限。 */
const MIN_ORDER_AGREEMENT = 0.75;

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const numAttr = (tag: string, name: string): number | null => {
  const raw = attr(tag, name);
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const formatCoord = (value: number): string => String(Math.round(value * 10) / 10);

const setNumAttr = (tag: string, name: string, value: number): string =>
  tag.replace(new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i'), `$1${formatCoord(value)}$2`);

const escapeAttr = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** defs / marker 等不参与绘制的区间（里面的 path 不是数据线）。 */
const excludedRanges = (svg: string): Array<[number, number]> =>
  [...svg.matchAll(/<(defs|marker|clipPath|mask|pattern)\b[\s\S]*?<\/\1>/gi)]
    .map(match => [match.index ?? 0, (match.index ?? 0) + match[0].length]);

const parsePlot = (rootTag: string): { x0: number; y0: number; x1: number; y1: number } | null => {
  const p = (attr(rootTag, 'data-plot') ?? '').trim().split(/[\s,]+/).map(Number);
  return p.length === 4 && p.every(Number.isFinite) && p[2] > p[0] && p[3] > p[1]
    ? { x0: p[0], y0: p[1], x1: p[2], y1: p[3] } : null;
};

/** polyline points / 只含绝对 M、L 的 path d 的顶点；其余写法返回 null。 */
const lineVertices = (name: string, tag: string): Pt[] | null => {
  const raw = attr(tag, name === 'polyline' ? 'points' : 'd');
  if (!raw) return null;
  if (name === 'path' && !/^[\sML\d.,-]+$/.test(raw)) return null;
  const nums = (raw.match(/-?\d*\.?\d+/g) ?? []).map(Number);
  if (nums.length < 4 || nums.length % 2 !== 0 || !nums.every(Number.isFinite)) return null;
  const out: Pt[] = [];
  for (let k = 0; k < nums.length; k += 2) out.push({ x: nums[k], y: nums[k + 1] });
  return out;
};

/** 顶点按 (旧 x, 旧 y) 对上后改成新坐标。 */
const rewriteVertices = (line: DataLine, moves: Array<{ from: Pt; to: Pt }>): string | null => {
  const name = /^<polyline\b/i.test(line.tag) ? 'points' : 'd';
  const raw = attr(line.tag, name);
  if (!raw) return null;
  let changed = false;
  const next = raw.replace(/(-?\d*\.?\d+)([\s,]+)(-?\d*\.?\d+)/g, (whole, xs: string, sep: string, ys: string) => {
    const move = moves.find(m => Math.abs(m.from.x - Number(xs)) < VERTEX_MATCH_PX && Math.abs(m.from.y - Number(ys)) < VERTEX_MATCH_PX);
    if (!move) return whole;
    changed = true;
    return `${formatCoord(move.to.x)}${sep}${formatCoord(move.to.y)}`;
  });
  return changed ? line.tag.replace(new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i'), `$1${next}$2`) : null;
};

const parseCircles = (svg: string, excluded: Array<[number, number]>): Circle[] => {
  const circles: Circle[] = [];
  for (const match of svg.matchAll(/<circle\b[^>]*>/gi)) {
    const start = match.index ?? 0;
    if (excluded.some(([a, b]) => start >= a && start < b)) continue;
    const tag = match[0];
    if (/stroke-dasharray/i.test(tag)) continue;
    const cx = numAttr(tag, 'cx');
    const cy = numAttr(tag, 'cy');
    if (cx == null || cy == null) continue;
    circles.push({ tag, start, end: start + tag.length, x: cx, y: cy });
  }
  return circles;
};

/** 恰好一条数据折线（每个顶点上都有圆点）时返回它与按 x 排序的点；否则 null。 */
const findSingleDataLine = (svg: string, circles: Circle[], excluded: Array<[number, number]>):
  { line: DataLine; points: Circle[] } | null => {
  const found: Array<{ line: DataLine; points: Circle[] }> = [];
  for (const match of svg.matchAll(/<(polyline|path)\b[^>]*>/gi)) {
    const start = match.index ?? 0;
    if (excluded.some(([a, b]) => start >= a && start < b)) continue;
    const tag = match[0];
    if (/marker-(?:start|end|mid)\s*[=:]\s*"?\s*url/i.test(tag)) continue;
    const vertices = lineVertices(match[1].toLowerCase(), tag);
    if (!vertices || vertices.length < 2) continue;
    const points = vertices.map(v => circles.find(c => Math.abs(c.x - v.x) <= VERTEX_MATCH_PX && Math.abs(c.y - v.y) <= VERTEX_MATCH_PX));
    const hits = points.filter(Boolean).length;
    if (hits < 2) continue;
    if (hits !== vertices.length) return null; // 有顶点没有圆点：认不准，不碰
    found.push({ line: { tag, start, end: start + tag.length, vertices }, points: (points as Circle[]).slice().sort((a, b) => a.x - b.x) });
  }
  if (found.length !== 1) return null;
  const { points } = found[0];
  if (new Set(points).size !== points.length) return null;
  return found[0];
};

const parseTexts = (svg: string): Label[] => {
  const texts: Label[] = [];
  for (const match of svg.matchAll(/(<text\b[^>]*>)([\s\S]*?)<\/text>/gi)) {
    const tag = match[1];
    if (attr(tag, 'transform') != null) continue;
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    if (x == null || y == null) continue;
    const start = match.index ?? 0;
    texts.push({ tag, start, end: start + match[0].length, x, y, content: match[2].replace(/<[^>]*>/g, '').trim() });
  }
  return texts;
};

/** 绘图区下沿以下、恰好 N 个文字的一行，按 x 排序后与各点 x 一一对齐；否则 null。 */
const findCategoryLabels = (texts: Label[], points: Pt[], plotBottom: number): Label[] | null => {
  const rows = new Map<number, Label[]>();
  for (const text of texts) {
    if (text.y <= plotBottom || !text.content) continue;
    const key = Math.round(text.y);
    rows.set(key, [...(rows.get(key) ?? []), text]);
  }
  const gaps = points.slice(1).map((p, i) => p.x - points[i].x);
  const tolerance = Math.max(LABEL_ALIGN_MIN_PX, median(gaps) * LABEL_ALIGN_GAP_RATIO);
  const candidates = [...rows.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, row]) => row.slice().sort((a, b) => a.x - b.x))
    .filter(row => row.length === points.length && row.every((label, i) => Math.abs(label.x - points[i].x) <= tolerance));
  return candidates[0] ?? null;
};

const NUM = String.raw`-?\d+(?:\.\d+)?`;
const ITEM = `${NUM}%?`;
const RUN_RE = new RegExp(`${ITEM}(?:\\s*[、，,/；;]\\s*${ITEM})+`, 'g');

/**
 * 说明书里个数正好为 n 的数字串（按值去重后恰好一串才算）；x 轴标签本身的数字串不算。
 * 返回每一项的原样写法（「6.0」「3.2%」），认不出返回 null。
 */
export const findBriefSeries = (brief: string, n: number, labelNumbers: Array<number | null>): string[] | null => {
  const runs = new Map<string, string[]>();
  for (const match of brief.matchAll(RUN_RE)) {
    const items = match[0].split(/\s*[、，,/；;]\s*/).map(item => item.trim()).filter(Boolean);
    if (items.length !== n) continue;
    const values = items.map(item => Number.parseFloat(item));
    const isLabelRun = labelNumbers.length === values.length && labelNumbers.every((v, i) => v != null && v === values[i]);
    if (isLabelRun) continue;
    runs.set(values.join('|'), items);
  }
  return runs.size === 1 ? [...runs.values()][0] : null;
};

/** 绘图区内的点高低顺序与数值大小是否基本一致（SVG y 向下：数值大 → y 小）。 */
const orderAgrees = (points: Pt[], values: number[], top: number, bottom: number): boolean => {
  const inside = points.map((p, i) => ({ y: p.y, v: values[i] })).filter(p => p.y >= top && p.y <= bottom);
  let agree = 0;
  let total = 0;
  for (let i = 0; i < inside.length; i += 1) {
    for (let j = i + 1; j < inside.length; j += 1) {
      if (inside[i].v === inside[j].v) continue;
      total += 1;
      if ((inside[i].v - inside[j].v) * (inside[j].y - inside[i].y) > 0) agree += 1;
    }
  }
  return total === 0 || agree / total >= MIN_ORDER_AGREEMENT;
};

const fixSvg = (svg: string, brief: string): { svg: string; fixed: number } => {
  const unchanged = { svg, fixed: 0 };
  const rootTag = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  if ((attr(rootTag, 'data-chart') ?? '').trim().toLowerCase() !== 'line') return unchanged;
  if (/\sdata-axis\s*=\s*"right"/i.test(svg)) return unchanged;
  if (/<(?:g|rect|circle|polyline|path|line|text)\b[^>]*\stransform\s*=\s*"[^"]*(?:translate|scale|matrix)/i.test(svg)) return unchanged;
  const plot = parsePlot(rootTag);
  if (!plot) return unchanged;
  const excluded = excludedRanges(svg);
  const circles = parseCircles(svg, excluded);
  const data = findSingleDataLine(svg, circles, excluded);
  if (!data) return unchanged;
  const { line, points } = data;
  const labels = findCategoryLabels(parseTexts(svg), points, plot.y1);
  if (!labels) return unchanged;

  const annotatedCount = points.filter(p => attr(p.tag, 'data-x') != null && attr(p.tag, 'data-y') != null).length;
  const anyAnnotation = /\sdata-(?:x|y)\s*=/i.test(svg);
  let values: string[] | null = null;
  if (annotatedCount === 0) {
    if (anyAnnotation) return unchanged; // 部分标注：认不准哪里漏了，不碰
    values = findBriefSeries(brief, points.length, labels.map(label => parseDisplayNumber(label.content)));
    if (!values || !orderAgrees(points, values.map(v => Number.parseFloat(v)), plot.y0, plot.y1)) return unchanged;
  } else if (annotatedCount !== points.length) {
    return unchanged;
  }

  // 横向：点间距明显不等或有点出了左右沿 → 按类目带宽重排。
  const gaps = points.slice(1).map((p, i) => p.x - points[i].x);
  const gap = median(gaps);
  const uneven = gaps.some(g => Math.abs(g - gap) > gap * UNEVEN_GAP_RATIO);
  const outside = points.some(p => p.x < plot.x0 || p.x > plot.x1);
  const band = (plot.x1 - plot.x0) / points.length;
  const newX = (uneven || outside) && gap > 0
    ? points.map((_, i) => plot.x0 + band * (i + 0.5))
    : points.map(p => p.x);

  const edits: Edit[] = [];
  let fixed = 0;
  points.forEach((point, i) => {
    let tag = point.tag;
    if (values) {
      tag = tag.replace(/\s*\/?>$/, end => ` data-x="${escapeAttr(labels[i].content)}" data-y="${escapeAttr(values![i])}"${end}`);
    }
    if (Math.abs(newX[i] - point.x) >= 0.5) tag = setNumAttr(tag, 'cx', newX[i]);
    if (tag !== point.tag) {
      edits.push({ start: point.start, end: point.end, text: tag });
      fixed += 1;
    }
    if (Math.abs(newX[i] - labels[i].x) >= 0.5) {
      edits.push({ start: labels[i].start, end: labels[i].start + labels[i].tag.length, text: setNumAttr(labels[i].tag, 'x', newX[i]) });
    }
  });
  const moves = points
    .map((p, i) => ({ from: { x: p.x, y: p.y }, to: { x: newX[i], y: p.y } }))
    .filter(m => Math.abs(m.to.x - m.from.x) >= 0.5);
  if (moves.length > 0) {
    const next = rewriteVertices(line, moves);
    if (next) edits.push({ start: line.start, end: line.end, text: next });
  }
  if (fixed === 0) return unchanged;

  edits.sort((a, b) => b.start - a.start);
  let out = svg;
  let lastStart = Infinity;
  for (const edit of edits) {
    if (edit.end > lastStart) continue;
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    lastStart = edit.start;
  }
  return { svg: out, fixed };
};

/**
 * 补齐单折线图漏写的数据标注、横向重排挤歪的类目（见文件头）。
 * `brief` 是本次的绘图说明书（数值来源）。不满足判据时原样返回。
 */
export const fixWidgetLineAnnotations = (widgetCode: string, brief: string): LineAnnotateFixResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixSvg(svg, brief);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
