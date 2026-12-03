/**
 * 出图后程序重排单序列横向条形图（2026-11-28）。
 *
 * 现场（诊断包 4f3b8cc6「2026年春节长线与家庭出游结构」，3 根横向柱：68% / 59.6% / 34%）：
 * 出图模型把竖向柱状图的坐标套到了横向条形图上——
 *   - 每根柱的 `y` 按数值走竖向比例尺（`y = 基线 − 数值 × 2.8`），宽度又按数值画了一遍，
 *     68 与 59.6 只差 23.5px、柱高 32px，两根柱直接叠在一起；
 *   - 0 / 20 / 40 / 60 / 80 的数值刻度画在竖轴上，与类目标签挤在同一列；
 *   - 类目标签等距排在 y=80/160/240，与柱子对不上，「5天以上长线订单」右对齐在 x=52 伸出画布左边。
 * 几何重驱只用 flash 关思考重画一次，模型只挪了左边距，柱仍重叠、标签仍错位，最终交付了坏图。
 *
 * 横向条形图的排版是纯算术，不需要让模型重画：类目按柱的上下顺序在绘图区里等分成带，
 * 柱垂直居中在带内、宽度按 `data-y` 数值和整齐刻度重算；数值刻度与竖向网格移到 x 轴，
 * 类目标签右对齐在 y 轴左侧、与柱中心对齐，柱端数值标签跟在柱右端。
 * 判据收得很窄，任何一条不满足就原样返回：
 *   - 只处理 `data-chart="bar"`、没有右轴（`data-axis="right"`）、柱和分组没有 transform 的图；
 *   - 带 `data-x` / `data-y` 的数据柱至少 2 根，每个类目一根（单序列），数值都为正；
 *   - 所有柱左边对齐同一条 x（竖轴）、柱高一致，且宽度与数值成正比（是横向条形图）；
 *   - 只在排版确实坏了时才改：柱上下互相重叠、类目标签与柱中心对不上、数值刻度画在类目轴上、
 *     类目标签伸出画布 / 压进绘图区，或柱子伸出绘图区。
 */

export type HorizontalBarLayoutFixResult = {
  code: string;
  /** 被改动的柱个数（标签、刻度、网格跟随重排，不计）。 */
  fixed: number;
};

/** 柱左边 / 柱高对齐容差（px）。 */
const ALIGN_TOLERANCE_PX = 1.5;
/** 宽度与数值成正比的判定：各柱「宽 ÷ 数值」与中位数的相对差。 */
const PROPORTION_TOLERANCE = 0.05;
/** 柱高最多占带高的比例。 */
const BAR_FILL_RATIO = 0.6;
/** 柱高下限：带太窄、重排也放不下时不动。 */
const MIN_BAR_HEIGHT_PX = 8;
/** 类目标签 / 刻度与轴线的间距（与常驻规范 y 轴刻度 x=52、轴线 x=60 同口径）。 */
const AXIS_LABEL_GAP_PX = 8;
/** 柱端数值标签与柱右端的间距。 */
const VALUE_LABEL_GAP_PX = 6;
/** x 轴刻度标签相对基线的下移量；x 轴标题至少比基线低这么多。 */
const TICK_LABEL_OFFSET_PX = 16;
const AXIS_TITLE_OFFSET_PX = 40;
/** 画布边缘留白。 */
const CANVAS_MARGIN_PX = 4;
/** 绘图区重排后最窄宽度，再窄说明画布放不下，不动。 */
const MIN_PLOT_WIDTH_PX = 120;
const DEFAULT_FONT_SIZE = 12;

type Bar = {
  tag: string;
  start: number;
  x: number;
  y: number;
  w: number;
  h: number;
  category: string;
  value: number;
};
type TextEl = {
  tag: string;
  start: number;
  end: number;
  x: number;
  y: number;
  content: string;
  anchor: string;
  central: boolean;
  fontSize: number;
  transformed: boolean;
};
type LineEl = { tag: string; start: number; end: number; x1: number; y1: number; x2: number; y2: number };
type Splice = { start: number; end: number; text: string };

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const numAttr = (tag: string, name: string): number | null => {
  const raw = attr(tag, name);
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const styleValue = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*([^;]+)`, 'i').exec(attr(tag, 'style') ?? '')?.[1]?.trim() ?? null;

const formatCoord = (value: number): string => String(Math.round(value * 100) / 100);

/** 改写（没有就补上）一个属性；同名的 inline style 声明一并去掉，免得覆盖新属性。 */
const setAttr = (tag: string, name: string, value: string): string => {
  let out = tag;
  const style = attr(out, 'style');
  if (style != null && new RegExp(`(?:^|;)\\s*${name}\\s*:`, 'i').test(style)) {
    const cleaned = style.split(';').filter(part => !new RegExp(`^\\s*${name}\\s*:`, 'i').test(part)).join(';');
    out = out.replace(/(\sstyle\s*=\s*")[^"]*(")/i, `$1${cleaned}$2`);
  }
  const re = new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i');
  if (re.test(out)) return out.replace(re, `$1${value}$2`);
  return out.replace(/\s*(\/?)>$/, ` ${name}="${value}"$1>`);
};

const setNum = (tag: string, name: string, value: number): string => setAttr(tag, name, formatCoord(value));

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** 中文/全角按字号 × 1，英文数字按字号 × 0.6（与几何校验同一算法）。 */
const estimateTextWidth = (text: string, fontSize: number): number => {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    width += code >= 0x2e80 && code <= 0xfeff ? fontSize : fontSize * 0.6;
  }
  return width;
};

const firstNumber = (text: string): number | null => {
  const match = /-?\d+(?:\.\d+)?/.exec(text.replace(/,/g, ''));
  if (!match) return null;
  const value = Number.parseFloat(match[0]);
  return Number.isFinite(value) ? value : null;
};

const PURE_NUMBER_RE = /^-?\d+(?:\.\d+)?\s*%?$/;

/** 文字视觉中心的 y：central 基线就是 y，字母基线约在中心下方 0.35em。 */
const textCenterY = (text: TextEl): number => (text.central ? text.y : text.y - text.fontSize * 0.35);

/** 文字左右边界（按 text-anchor 估算）。 */
const textSpan = (text: TextEl): { left: number; right: number } => {
  const width = estimateTextWidth(text.content, text.fontSize);
  if (text.anchor === 'end') return { left: text.x - width, right: text.x };
  if (text.anchor === 'middle') return { left: text.x - width / 2, right: text.x + width / 2 };
  return { left: text.x, right: text.x + width };
};

/** 按文档顺序扫 rect / text / line，text-anchor、基线、字号沿 `<g>` 继承。 */
const parseElements = (svg: string): { bars: Bar[]; texts: TextEl[]; lines: LineEl[] } => {
  const bars: Bar[] = [];
  const texts: TextEl[] = [];
  const lines: LineEl[] = [];
  type Inherit = { anchor: string | null; central: boolean | null; fontSize: number | null };
  const stack: Inherit[] = [];
  const inherited = <K extends keyof Inherit>(key: K): Inherit[K] | null => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i][key] != null) return stack[i][key];
    }
    return null;
  };
  const readAnchor = (tag: string) => (attr(tag, 'text-anchor') ?? styleValue(tag, 'text-anchor'))?.toLowerCase() ?? null;
  const readCentral = (tag: string): boolean | null => {
    const raw = attr(tag, 'dominant-baseline') ?? styleValue(tag, 'dominant-baseline');
    return raw == null ? null : /^(?:central|middle)$/i.test(raw.trim());
  };
  const readFontSize = (tag: string): number | null => {
    const raw = numAttr(tag, 'font-size');
    if (raw != null) return raw;
    const fromStyle = styleValue(tag, 'font-size');
    const value = fromStyle == null ? NaN : Number.parseFloat(fromStyle);
    return Number.isFinite(value) ? value : null;
  };
  const re = /<g\b[^>]*>|<\/g\s*>|(<text\b[^>]*>)([\s\S]*?)<\/text\s*>|<rect\b[^>]*>|<line\b[^>]*?\/>|<line\b[^>]*>\s*<\/line\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg))) {
    const whole = match[0];
    if (/^<g\b/i.test(whole)) {
      if (!/\/>$/.test(whole)) stack.push({ anchor: readAnchor(whole), central: readCentral(whole), fontSize: readFontSize(whole) });
      continue;
    }
    if (/^<\/g/i.test(whole)) {
      stack.pop();
      continue;
    }
    if (match[1]) {
      const tag = match[1];
      const x = numAttr(tag, 'x');
      const y = numAttr(tag, 'y');
      if (x == null || y == null) continue;
      texts.push({
        tag,
        start: match.index,
        end: match.index + whole.length,
        x,
        y,
        content: match[2].replace(/<[^>]*>/g, '').trim(),
        anchor: readAnchor(tag) ?? inherited('anchor') ?? 'start',
        central: readCentral(tag) ?? inherited('central') ?? false,
        fontSize: readFontSize(tag) ?? inherited('fontSize') ?? DEFAULT_FONT_SIZE,
        transformed: attr(tag, 'transform') != null,
      });
      continue;
    }
    if (/^<line\b/i.test(whole)) {
      const x1 = numAttr(whole, 'x1');
      const y1 = numAttr(whole, 'y1');
      const x2 = numAttr(whole, 'x2');
      const y2 = numAttr(whole, 'y2');
      if (x1 == null || y1 == null || x2 == null || y2 == null) continue;
      lines.push({ tag: /^<line\b[^>]*>/i.exec(whole)![0], start: match.index, end: match.index + whole.length, x1, y1, x2, y2 });
      continue;
    }
    const category = attr(whole, 'data-x');
    const rawValue = attr(whole, 'data-y');
    if (category == null || rawValue == null) continue;
    const value = firstNumber(rawValue);
    const x = numAttr(whole, 'x');
    const y = numAttr(whole, 'y');
    const w = numAttr(whole, 'width');
    const h = numAttr(whole, 'height');
    if (value == null || x == null || y == null || w == null || h == null || !(w > 0) || !(h > 0)) continue;
    bars.push({ tag: whole, start: match.index, x, y, w, h, category, value });
  }
  return { bars, texts, lines };
};

/** 整齐刻度（与常驻规范同一算法）：档数 3–6，步长取 1 / 2 / 2.5 / 5 × 10ᵏ，取上限最小的。 */
export const niceValueAxis = (max: number): { step: number; count: number } => {
  let best: { step: number; count: number } | null = null;
  for (let count = 3; count <= 6; count += 1) {
    const raw = (max * 1.05) / count;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(m => m * magnitude).find(s => s >= raw - 1e-9)!;
    const upper = step * count;
    if (!best || upper < best.step * best.count - 1e-9 || (Math.abs(upper - best.step * best.count) < 1e-9 && count > best.count)) {
      best = { step, count };
    }
  }
  return best!;
};

const formatTick = (value: number): string => String(Math.round(value * 1e6) / 1e6);

const fixHorizontalBarSvg = (svg: string): { svg: string; fixed: number } => {
  const unchanged = { svg, fixed: 0 };
  const rootTag = /^<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  if ((attr(rootTag, 'data-chart') ?? '').toLowerCase() !== 'bar') return unchanged;
  if (/\sdata-axis\s*=\s*"right"/i.test(svg)) return unchanged;
  if (/<(?:g|rect)\b[^>]*\stransform\s*=/i.test(svg)) return unchanged;
  const viewBox = (attr(rootTag, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[0] !== 0 || viewBox[1] !== 0) return unchanged;
  const [, , vbWidth, vbHeight] = viewBox;

  const { bars, texts, lines } = parseElements(svg);
  if (bars.length < 2) return unchanged;
  if (new Set(bars.map(bar => bar.category)).size !== bars.length) return unchanged;
  if (bars.some(bar => !(bar.value > 0))) return unchanged;
  // 横向条形图：左边对齐、柱高一致、宽度与数值成正比。
  const axisX = median(bars.map(bar => bar.x));
  if (bars.some(bar => Math.abs(bar.x - axisX) > ALIGN_TOLERANCE_PX)) return unchanged;
  const barH = median(bars.map(bar => bar.h));
  if (bars.some(bar => Math.abs(bar.h - barH) > ALIGN_TOLERANCE_PX)) return unchanged;
  const ratio = median(bars.map(bar => bar.w / bar.value));
  if (bars.some(bar => Math.abs(bar.w / bar.value - ratio) > ratio * PROPORTION_TOLERANCE)) return unchanged;
  // 两根柱数值相同、宽度又一样时分不出横竖：竖向柱左边不会对齐，这里至少要有两种宽度。
  if (Math.max(...bars.map(bar => bar.w)) - Math.min(...bars.map(bar => bar.w)) < ALIGN_TOLERANCE_PX) return unchanged;

  // 绘图区：竖轴（柱左边那条竖线）给上下边界，基线上的横线给右边界；缺了退回 data-plot。
  const plotAttr = (attr(rootTag, 'data-plot') ?? '').trim().split(/[\s,]+/).map(Number);
  const dataPlot = plotAttr.length === 4 && plotAttr.every(Number.isFinite) ? plotAttr : null;
  const vertical = lines
    .filter(l => Math.abs(l.x1 - axisX) <= ALIGN_TOLERANCE_PX && Math.abs(l.x2 - axisX) <= ALIGN_TOLERANCE_PX)
    .sort((a, b) => Math.abs(b.y2 - b.y1) - Math.abs(a.y2 - a.y1))[0];
  const top = vertical ? Math.min(vertical.y1, vertical.y2) : dataPlot?.[1];
  const bottom = vertical ? Math.max(vertical.y1, vertical.y2) : dataPlot?.[3];
  if (top == null || bottom == null || !(bottom - top > 0)) return unchanged;
  const horizontal = lines
    .filter(l => Math.abs(l.y1 - bottom) <= ALIGN_TOLERANCE_PX && Math.abs(l.y2 - bottom) <= ALIGN_TOLERANCE_PX
      && Math.min(l.x1, l.x2) <= axisX + ALIGN_TOLERANCE_PX)
    .sort((a, b) => Math.abs(b.x2 - b.x1) - Math.abs(a.x2 - a.x1))[0];
  const right = horizontal ? Math.max(horizontal.x1, horizontal.x2) : dataPlot?.[2];
  if (right == null || !(right - axisX > 0)) return unchanged;

  // 按柱的上下顺序定类目顺序（同 y 按文档顺序）。
  const ordered = [...bars].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.start - b.start);
  const categories = new Set(ordered.map(bar => bar.category));

  // 文字分类：数值刻度（类目轴左侧 / x 轴下方的纯数字）、类目标签、柱端数值标签、x 轴标题、类目轴标题。
  const plain = texts.filter(t => !t.transformed);
  const isLeftTick = (t: TextEl) => PURE_NUMBER_RE.test(t.content)
    && t.x <= axisX + ALIGN_TOLERANCE_PX && t.x >= axisX - 48
    && t.y >= top - 12 && t.y <= bottom + 12;
  const isBottomTick = (t: TextEl) => PURE_NUMBER_RE.test(t.content)
    && t.y > bottom && t.y <= bottom + 28
    && t.x >= axisX - 12 && t.x <= right + 24;
  const leftTicks = plain.filter(isLeftTick);
  const bottomTicks = plain.filter(t => !leftTicks.includes(t) && isBottomTick(t));
  const categoryLabels = new Map<string, TextEl>();
  for (const t of plain) {
    if (!categories.has(t.content) || leftTicks.includes(t)) continue;
    // 同名文字取离对应柱最近的那个（另一处可能是图例或注释）。
    const bar = bars.find(b => b.category === t.content)!;
    const current = categoryLabels.get(t.content);
    const distance = (text: TextEl) => Math.abs(textCenterY(text) - (bar.y + bar.h / 2)) + Math.abs(text.x - axisX) / 4;
    if (!current || distance(t) < distance(current)) categoryLabels.set(t.content, t);
  }
  const used = new Set<TextEl>([...leftTicks, ...bottomTicks, ...categoryLabels.values()]);
  const valueLabels = new Map<Bar, TextEl>();
  for (const t of plain) {
    if (used.has(t) || t.x <= axisX) continue;
    const value = firstNumber(t.content);
    if (value == null || estimateTextWidth(t.content, t.fontSize) > 80) continue;
    const owners = bars.filter(bar => Math.abs(bar.value - value) <= Math.max(1e-6, Math.abs(bar.value) * 1e-6) && !valueLabels.has(bar));
    if (owners.length === 0) continue;
    const owner = owners.sort((a, b) => Math.abs(textCenterY(t) - (a.y + a.h / 2)) - Math.abs(textCenterY(t) - (b.y + b.h / 2)))[0];
    if (Math.abs(textCenterY(t) - (owner.y + owner.h / 2)) > owner.h + 40) continue;
    valueLabels.set(owner, t);
    used.add(t);
  }
  const xTitle = plain.find(t => !used.has(t) && !PURE_NUMBER_RE.test(t.content)
    && t.y > bottom && t.y <= bottom + 60 && t.x > axisX && t.x < right);
  const yTitle = texts.find(t => t.transformed && /rotate\(\s*-?90\b/i.test(attr(t.tag, 'transform') ?? '') && t.x < axisX);

  // 排版是否坏了。
  const broken = (() => {
    for (let i = 1; i < ordered.length; i += 1) {
      if (ordered[i].y < ordered[i - 1].y + ordered[i - 1].h - 0.5) return true;
    }
    if (leftTicks.length > 0) return true;
    for (const bar of bars) {
      if (bar.y < top - ALIGN_TOLERANCE_PX || bar.y + bar.h > bottom + ALIGN_TOLERANCE_PX) return true;
      if (bar.x + bar.w > vbWidth) return true;
      const label = categoryLabels.get(bar.category);
      if (!label) continue;
      if (Math.abs(textCenterY(label) - (bar.y + bar.h / 2)) > bar.h / 2) return true;
      const span = textSpan(label);
      if (span.left < 0 || span.right > axisX + ALIGN_TOLERANCE_PX) return true;
    }
    return false;
  })();
  if (!broken) return unchanged;

  // 新绘图区左边：类目标签右对齐在轴线左侧 8px，左边再给竖排的类目轴标题留出位置。
  const labelWidth = Math.max(0, ...[...categoryLabels.values()].map(t => estimateTextWidth(t.content, t.fontSize)));
  const titleRight = yTitle ? yTitle.x + yTitle.fontSize / 2 + AXIS_LABEL_GAP_PX : CANVAS_MARGIN_PX;
  const left = Math.max(axisX, titleRight + labelWidth + AXIS_LABEL_GAP_PX);
  const { step, count } = niceValueAxis(Math.max(...bars.map(bar => bar.value)));
  const upper = step * count;
  // 绘图区右边：不超过原右边界、最大刻度标签不出画布，且每根柱的柱端数值标签不出画布。
  let plotRight = Math.min(right, vbWidth - CANVAS_MARGIN_PX - estimateTextWidth(formatTick(upper), DEFAULT_FONT_SIZE) / 2);
  for (const bar of ordered) {
    const label = valueLabels.get(bar);
    if (!label) continue;
    const needed = vbWidth - CANVAS_MARGIN_PX - VALUE_LABEL_GAP_PX - estimateTextWidth(label.content, label.fontSize);
    // left + (right − left) × value / upper ≤ needed
    const maxRight = left + ((needed - left) * upper) / bar.value;
    plotRight = Math.min(plotRight, maxRight);
  }
  const plotWidth = plotRight - left;
  if (plotWidth < MIN_PLOT_WIDTH_PX) return unchanged;

  const band = (bottom - top) / ordered.length;
  const newH = Math.min(barH, band * BAR_FILL_RATIO);
  if (newH < MIN_BAR_HEIGHT_PX) return unchanged;
  const xOf = (value: number) => left + (value / upper) * plotWidth;

  const splices: Splice[] = [];
  const replaceTag = (start: number, from: string, to: string) => {
    if (from !== to) splices.push({ start, end: start + from.length, text: to });
  };
  // 删元素时连同紧跟的换行一起删，不留一串空行。
  const remove = (start: number, end: number) => {
    const trailing = /^\r?\n/.exec(svg.slice(end))?.[0].length ?? 0;
    splices.push({ start, end: end + trailing, text: '' });
  };

  let fixed = 0;
  ordered.forEach((bar, index) => {
    const center = top + (index + 0.5) * band;
    let tag = setNum(bar.tag, 'x', left);
    tag = setNum(tag, 'y', center - newH / 2);
    tag = setNum(tag, 'width', xOf(bar.value) - left);
    tag = setNum(tag, 'height', newH);
    const rx = numAttr(tag, 'rx');
    if (rx != null && rx > newH / 2) tag = setNum(tag, 'rx', newH / 2);
    if (tag !== bar.tag) fixed += 1;
    replaceTag(bar.start, bar.tag, tag);

    const label = categoryLabels.get(bar.category);
    if (label) {
      let labelTag = setNum(label.tag, 'x', left - AXIS_LABEL_GAP_PX);
      labelTag = setNum(labelTag, 'y', center);
      labelTag = setAttr(labelTag, 'text-anchor', 'end');
      labelTag = setAttr(labelTag, 'dominant-baseline', 'central');
      replaceTag(label.start, label.tag, labelTag);
    }
    const valueLabel = valueLabels.get(bar);
    if (valueLabel) {
      let valueTag = setNum(valueLabel.tag, 'x', xOf(bar.value) + VALUE_LABEL_GAP_PX);
      valueTag = setNum(valueTag, 'y', center);
      valueTag = setAttr(valueTag, 'text-anchor', 'start');
      valueTag = setAttr(valueTag, 'dominant-baseline', 'central');
      replaceTag(valueLabel.start, valueLabel.tag, valueTag);
    }
  });
  if (fixed === 0) return unchanged;

  // 旧的数值刻度、横向网格（竖向柱状图的写法）、x 轴上已有的刻度与竖向网格全部删掉重画。
  for (const tick of [...leftTicks, ...bottomTicks]) remove(tick.start, tick.end);
  for (const line of lines) {
    if (line === vertical || line === horizontal) continue;
    const isHorizontalGrid = Math.abs(line.y1 - line.y2) <= 0.5 && line.y1 > top - 0.5 && line.y1 < bottom - 0.5
      && Math.min(line.x1, line.x2) <= axisX + ALIGN_TOLERANCE_PX && Math.max(line.x1, line.x2) >= axisX + (right - axisX) / 2;
    const isVerticalGrid = Math.abs(line.x1 - line.x2) <= 0.5 && line.x1 > axisX + 0.5 && line.x1 <= right + 0.5
      && Math.min(line.y1, line.y2) <= top + ALIGN_TOLERANCE_PX && Math.max(line.y1, line.y2) >= bottom - ALIGN_TOLERANCE_PX;
    if (isHorizontalGrid || isVerticalGrid) remove(line.start, line.end);
  }
  if (vertical) {
    replaceTag(vertical.start, vertical.tag, setNum(setNum(vertical.tag, 'x1', left), 'x2', left));
  }
  if (horizontal) {
    const leftKey = horizontal.x1 <= horizontal.x2 ? 'x1' : 'x2';
    const rightKey = leftKey === 'x1' ? 'x2' : 'x1';
    replaceTag(horizontal.start, horizontal.tag, setNum(setNum(horizontal.tag, leftKey, left), rightKey, plotRight));
  }

  // 新的 x 轴刻度与竖向网格，插在第一根柱前面（网格压在柱下面）。
  const additions: string[] = [];
  for (let i = 0; i <= count; i += 1) {
    const x = formatCoord(left + (i / count) * plotWidth);
    if (i > 0) {
      additions.push(`<line x1="${x}" y1="${formatCoord(top)}" x2="${x}" y2="${formatCoord(bottom)}" stroke="var(--border)" stroke-width="0.5" stroke-dasharray="4"/>`);
    }
    additions.push(`<text x="${x}" y="${formatCoord(bottom + TICK_LABEL_OFFSET_PX)}" text-anchor="middle" dominant-baseline="central" font-size="${DEFAULT_FONT_SIZE}" fill="var(--muted)">${formatTick(i * step)}</text>`);
  }
  const firstBar = [...bars].sort((a, b) => a.start - b.start)[0];
  splices.push({ start: firstBar.start, end: firstBar.start, text: additions.join('') });

  let maxY = bottom + TICK_LABEL_OFFSET_PX + DEFAULT_FONT_SIZE / 2;
  if (xTitle) {
    let titleTag = xTitle.anchor === 'middle' ? setNum(xTitle.tag, 'x', (left + plotRight) / 2) : xTitle.tag;
    let titleY = xTitle.y;
    if (titleY < bottom + AXIS_TITLE_OFFSET_PX - xTitle.fontSize / 2) {
      titleY = bottom + AXIS_TITLE_OFFSET_PX;
      titleTag = setNum(titleTag, 'y', titleY);
      titleTag = setAttr(titleTag, 'dominant-baseline', 'central');
    }
    replaceTag(xTitle.start, xTitle.tag, titleTag);
    maxY = Math.max(maxY, titleY + xTitle.fontSize);
  }

  let newRoot = rootTag;
  if (dataPlot) newRoot = setAttr(newRoot, 'data-plot', [left, top, plotRight, bottom].map(formatCoord).join(' '));
  if (maxY + CANVAS_MARGIN_PX > vbHeight) {
    newRoot = setAttr(newRoot, 'viewBox', `0 0 ${formatCoord(vbWidth)} ${formatCoord(Math.ceil(maxY + CANVAS_MARGIN_PX))}`);
  }
  replaceTag(0, rootTag, newRoot);

  splices.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let cursor = 0;
  for (const splice of splices) {
    if (splice.start < cursor) continue;
    out += svg.slice(cursor, splice.start) + splice.text;
    cursor = splice.end;
  }
  out += svg.slice(cursor);
  return { svg: out, fixed };
};

/** 重排 widget 代码里所有单序列横向条形图。不是横向条形图或排版正常时原样返回。 */
export const fixWidgetHorizontalBarLayout = (widgetCode: string): HorizontalBarLayoutFixResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixHorizontalBarSvg(svg);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
