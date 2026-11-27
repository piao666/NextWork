import { isArcSegment } from './widgetArcStrokeFix';

/**
 * 饼图 / 环形图外沿越界：程序修正 + 校验兜底（2026-11-26 新增）。
 *
 * 现场（诊断包 5b33a9cf「饼图实心圆形」，cv_a931ee9b）：出图模型用「粗描边圆」画实心饼，
 * 写成 `<circle r="120" stroke-width="240">` —— 描边以半径为中线向内外各扩一半，实际是
 * 半径 0–240 的实心圆；模型却按半径 120 排版（cy=180 上留 60、图例放 y=356），
 * 饼顶到 y=−60，上半截被 viewBox 裁掉，下沿压住图例。段长 / 偏移都按 r=120 的周长算对了，
 * widgetPieGeometry 只核对分段，`geometry issues=0` 放行。
 *
 * 外沿 = r + stroke-width/2，内沿 = r − stroke-width/2。
 *   1. `fixWidgetPieBounds`：实心写法（内沿 ≤ 0）且外沿越出 viewBox / 盖住画在 r 之外的文字图例时，
 *      按模型心里的半径 R = r 改写成 `r = R/2、stroke-width = R`，dasharray / dashoffset 按周长
 *      同比缩放（保留 2px 间隙）。排版本来就是按 R 做的，改完上留白、图例位置都对上。
 *   2. `findPieBoundsIssues`：程序修不了的（普通环形图过粗、修完仍越界）报 `pie-outside-viewbox`。
 *
 * 只认根坐标系：任何 translate / scale / matrix / skew，或不以圆心为中心的 rotate，整图跳过。
 */

export type PieBoundsIssue = {
  kind: 'pie-outside-viewbox';
  description: string;
  severe: boolean;
};

export type PieBoundsFixResult = {
  code: string;
  /** 改写的饼图个数。 */
  fixed: number;
};

/** 与 widgetPieGeometry 的 PIE_SEGMENT_GAP_PX 同源（避免循环依赖，这里单独写）。 */
const GAP_PX = 2;
/** 越界容差（px），与 widgetDataMarkBounds 同口径。 */
const TOLERANCE_PX = 4;
/** 内沿 ≤ 此值视为实心写法（stroke-width ≈ 2r）。 */
const SOLID_INNER_MAX_PX = 1;

type Box = { x0: number; y0: number; x1: number; y1: number };

type PieRing = {
  cx: number;
  cy: number;
  r: number;
  sw: number;
  tags: string[];
};

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const styleProp = (tag: string, name: string): string | null => {
  const style = attr(tag, 'style') ?? '';
  return new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(style)?.[1]?.trim() ?? null;
};

const num = (raw: string | null): number | null => {
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

/** 表现属性：style 优先（CSS 覆盖属性），其次属性。 */
const presentation = (tag: string, name: string): string | null => styleProp(tag, name) ?? attr(tag, name);

const round = (value: number): number => Math.round(value * 100) / 100;
const round1 = (value: number): number => Math.round(value * 10) / 10;

const stripDefinitions = (svg: string): string =>
  svg.replace(/<defs\b[\s\S]*?<\/defs>/gi, '').replace(/<marker\b[\s\S]*?<\/marker>/gi, '');

/** 第一个带 viewBox 的 `<svg>`：整份 HTML 里宿主脚本也拼了 `'<svg xmlns=…'` 字符串，不能取第一个。 */
const viewBoxOf = (svg: string): Box | null => {
  const root = /<svg\b[^>]*\sviewBox\s*=[^>]*>/i.exec(svg)?.[0] ?? '';
  const parts = (attr(root, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some(value => !Number.isFinite(value)) || parts[2] <= 0 || parts[3] <= 0) return null;
  return { x0: parts[0], y0: parts[1], x1: parts[0] + parts[2], y1: parts[1] + parts[3] };
};

/** 所有 transform 都只是「绕该圆心旋转」时才认（饼图常见的 rotate(-90 cx cy)）。 */
const coordinatesAreRoot = (svg: string, cx: number, cy: number): boolean => {
  for (const match of svg.matchAll(/\stransform\s*=\s*"([^"]*)"/gi)) {
    const value = match[1];
    if (/translate|scale|matrix|skew/i.test(value)) return false;
    for (const rotate of value.matchAll(/rotate\(([^)]*)\)/gi)) {
      const args = rotate[1].trim().split(/[\s,]+/).map(Number);
      if (args.length === 1 && args[0] % 360 === 0) continue;
      if (args.length !== 3 || Math.abs(args[1] - cx) > 1 || Math.abs(args[2] - cy) > 1) return false;
    }
  }
  return true;
};

/** 同圆心、同半径、同线宽的圆弧分段归成一个饼；至少 2 段。 */
const findPieRings = (svg: string): PieRing[] => {
  const groups = new Map<string, PieRing>();
  for (const match of svg.matchAll(/<circle\b[^>]*>/gi)) {
    const tag = match[0];
    if (!isArcSegment(tag)) continue;
    const cx = num(attr(tag, 'cx')) ?? 0;
    const cy = num(attr(tag, 'cy')) ?? 0;
    const r = num(attr(tag, 'r'));
    const sw = num(presentation(tag, 'stroke-width')) ?? 1;
    if (r == null || r <= 0 || sw <= 0) continue;
    const key = `${round1(cx)},${round1(cy)},${round1(r)},${round1(sw)}`;
    const ring = groups.get(key) ?? { cx, cy, r, sw, tags: [] };
    ring.tags.push(tag);
    groups.set(key, ring);
  }
  return [...groups.values()].filter(ring => ring.tags.length >= 2);
};

const outerOf = (ring: Pick<PieRing, 'r' | 'sw'>): number => ring.r + ring.sw / 2;

/** 外沿越出 viewBox 的方向及越出量。 */
const overflowSides = (cx: number, cy: number, outer: number, box: Box): string[] => {
  const sides: Array<[string, number]> = [
    ['上', box.y0 - (cy - outer)],
    ['下', cy + outer - box.y1],
    ['左', box.x0 - (cx - outer)],
    ['右', cx + outer - box.x1],
  ];
  return sides.filter(([, over]) => over > TOLERANCE_PX).map(([side, over]) => `${side}边超出 ${Math.round(over)}px`);
};

/**
 * 被饼盖住的文字 / 图例方块：锚点落在「描边中线 r 之外、外沿之内」的环带里。
 * r 以内的（实心饼的中心文字、环形图孔里的文字）不算 —— 那是有意放在饼上的。
 */
const coveredLabels = (svg: string, ring: PieRing): string[] => {
  const outer = outerOf(ring);
  const covered: string[] = [];
  const inBand = (x: number, y: number) => {
    const d = Math.hypot(x - ring.cx, y - ring.cy);
    return d > ring.r + TOLERANCE_PX && d < outer - TOLERANCE_PX;
  };
  for (const match of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const x = num(attr(match[1], 'x'));
    const y = num(attr(match[1], 'y'));
    const content = match[2].replace(/<[^>]+>/g, '').trim();
    if (x != null && y != null && content && inBand(x, y)) covered.push(`「${content}」`);
  }
  for (const match of svg.matchAll(/<rect\b[^>]*>/gi)) {
    const x = num(attr(match[0], 'x')) ?? 0;
    const y = num(attr(match[0], 'y')) ?? 0;
    const w = num(attr(match[0], 'width')) ?? 0;
    const h = num(attr(match[0], 'height')) ?? 0;
    // 只看图例色块这类小方块；大矩形（背景 / 卡片）不算
    if (w > 0 && h > 0 && w <= 24 && h <= 24 && inBand(x + w / 2, y + h / 2)) covered.push('图例色块');
  }
  return covered;
};

const problemsOf = (svg: string, ring: PieRing, box: Box) => ({
  sides: overflowSides(ring.cx, ring.cy, outerOf(ring), box),
  covered: coveredLabels(svg, ring),
});

/** 改写一个数值型表现属性（属性与 style 里都改）。 */
const rewriteProp = (tag: string, name: string, map: (values: number[]) => number[]): string => {
  const apply = (raw: string): string => {
    const values = raw.trim().split(/[\s,]+/).map(Number);
    if (values.some(value => !Number.isFinite(value))) return raw;
    return map(values).map(round).join(' ');
  };
  let next = tag.replace(
    new RegExp(`(\\s${name}\\s*=\\s*")([^"]*)(")`, 'i'),
    (_m, head: string, value: string, tail: string) => `${head}${apply(value)}${tail}`,
  );
  next = next.replace(/(\sstyle\s*=\s*")([^"]*)(")/i, (_m, head: string, style: string, tail: string) =>
    `${head}${style.replace(
      new RegExp(`((?:^|;)\\s*${name}\\s*:\\s*)([^;]+)`, 'i'),
      (_s, prefix: string, value: string) => `${prefix}${apply(value)}`,
    )}${tail}`);
  return next;
};

/** 把实心写法的分段改成外沿 = 原 r：r → r/2、stroke-width → r，dash 按周长同比缩放、保留间隙。 */
const shrinkSolidSegment = (tag: string, r: number): string => {
  const k = 0.5;
  let next = rewriteProp(tag, 'r', () => [r * k]);
  next = rewriteProp(next, 'stroke-width', () => [r]);
  next = rewriteProp(next, 'stroke-dasharray', values => values.map((value, index) =>
    (index % 2 === 0 ? Math.max(0, (value + GAP_PX) * k - GAP_PX) : value * k)));
  next = rewriteProp(next, 'stroke-dashoffset', values => values.map(value => value * k));
  return next;
};

export const fixWidgetPieBounds = (widgetCode: string): PieBoundsFixResult => {
  const box = viewBoxOf(widgetCode);
  if (!box) return { code: widgetCode, fixed: 0 };
  const body = stripDefinitions(widgetCode);
  let code = widgetCode;
  let fixed = 0;
  for (const ring of findPieRings(body)) {
    if (ring.r - ring.sw / 2 > SOLID_INNER_MAX_PX) continue;
    if (!coordinatesAreRoot(body, ring.cx, ring.cy)) continue;
    const { sides, covered } = problemsOf(body, ring, box);
    if (sides.length === 0 && covered.length === 0) continue;
    for (const tag of ring.tags) code = code.replace(tag, shrinkSolidSegment(tag, ring.r));
    fixed += 1;
  }
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};

/** 外沿越出 viewBox / 盖住图例：程序没修掉的交给出图模型重画。 */
export const findPieBoundsIssues = (rawSvg: string): PieBoundsIssue[] => {
  const box = viewBoxOf(rawSvg);
  if (!box) return [];
  const svg = stripDefinitions(rawSvg);
  const issues: PieBoundsIssue[] = [];
  for (const ring of findPieRings(svg)) {
    if (!coordinatesAreRoot(svg, ring.cx, ring.cy)) continue;
    const { sides, covered } = problemsOf(svg, ring, box);
    if (sides.length === 0 && covered.length === 0) continue;
    const outer = outerOf(ring);
    const inner = ring.r - ring.sw / 2;
    const problems = [
      sides.length ? `超出画布（viewBox ${box.x0} ${box.y0} ${box.x1 - box.x0} ${box.y1 - box.y0}，${sides.join('、')}）` : '',
      covered.length ? `盖住了 ${[...new Set(covered)].slice(0, 4).join('、')}` : '',
    ].filter(Boolean).join('，');
    const solidHint = inner <= SOLID_INNER_MAX_PX
      ? `实心饼要让外半径为 R，应写 r="R/2" stroke-width="R"（周长按 2π×R/2 重算各段）；`
      : '';
    issues.push({
      kind: 'pie-outside-viewbox',
      severe: true,
      description: `饼图 / 环形图分段 <circle cx="${round1(ring.cx)}" cy="${round1(ring.cy)}" r="${round1(ring.r)}" stroke-width="${round1(ring.sw)}"> `
        + `的描边向内外各扩一半，实际外沿半径 = r + stroke-width/2 = ${round1(outer)}，${problems}。`
        + `${solidHint}请让 cy − 外沿 ≥ 20、cx ± 外沿 落在画布内，图例放在 cy + 外沿 + 24 以下，必要时缩小半径。`,
    });
  }
  return issues;
};
