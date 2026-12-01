/**
 * 出图后程序重排分组柱状图的横向布局（2026-11-27）。
 *
 * 现场（诊断包 0ff7619e / 04df1110「各星期 A–E 数据柱状图」，7 天 × 5 系列，组间距 82.86）：
 *   - 0ff7619e：每组 5 根柱 w=12、步长 20，组宽 92 > 组间距 82.86，相邻两天互相压住 9px
 *     （星期一 E 被星期二 A 盖住一半）；第一根柱 x=46 伸到 y 轴（x=60）左边。模型注释写着
 *     「星期一 cx=72」，柱子实际从 46 排到 138——算术自己错了。
 *   - 04df1110：w=11、步长 17，组间只剩 3.9px，比组内 6px 还窄，35 根柱等距排开看不出分组。
 * 柱高 / data-y 都对，只是横向排布算错；原有校验也没拦住（widgetAxisScale 把横向重叠的
 * 两根不同类目柱当成「堆叠柱」，整张图跳过）。
 *
 * 横向布局是纯算术，不需要让模型重画：按 `data-x` 分组、按 `data-series` 定组内顺序，
 * 以 x 轴类目标签（或绘图区等分）为组中心，重算每根柱的 `x` / `width`，柱顶标签跟着平移。
 * 判据收得很窄，任何一条不满足就原样返回：
 *   - 只处理 `data-chart="bar"`、柱和分组没有 transform、没有右轴（`data-axis="right"`）的图；
 *   - 带 `data-series` 的数据柱至少 2 个系列、2 个类目，同一类目里每个系列最多一根；
 *   - 所有数据柱底边对齐同一条基线（竖向柱；横向条形图、正负柱跳过）；
 *   - 同一类目的柱横向重叠过半视为堆叠柱，跳过；
 *   - 并排多块小图（类目标签重复出现、同类目柱之间夹着另一块的 y 轴）跳过，见 isSmallMultiples；
 *   - 只在布局确实坏了时才改：不同类目的柱互相重叠、组间空隙不比组内空隙明显大、
 *     同组柱互相压住，或柱子伸出绘图区左右边界。
 */

export type GroupedBarLayoutFixResult = {
  code: string;
  /** 被改动的柱个数（柱顶标签、类目标签跟随平移，不计）。 */
  fixed: number;
};

/** 柱底与基线对齐容差（px）。 */
const ALIGN_TOLERANCE_PX = 1.5;
/** 一组柱最多占类目间距的比例（ECharts 默认 barCategoryGap 20%）。 */
const GROUP_FILL_RATIO = 0.8;
/** 组内柱间距 = 柱宽 × 该比例，夹在下面的上下限内。 */
const BAR_GAP_RATIO = 0.3;
const MIN_BAR_GAP_PX = 2;
const MAX_BAR_GAP_PX = 8;
/** 组间空隙下限（px），且要至少是组内空隙的 GROUP_GAP_FACTOR 倍，才看得出分组。 */
const MIN_GROUP_GAP_PX = 8;
const GROUP_GAP_FACTOR = 2;
/** 柱宽算出来小于它说明类目太密，重排也救不了，不动。 */
const MIN_BAR_WIDTH_PX = 3;
/** 柱伸出绘图区左右边界多少 px 才算越界。 */
const PLOT_EDGE_TOLERANCE_PX = 1;
/** 标签组中心判等距、判是否落在绘图区内的容差。 */
const SPACING_TOLERANCE_PX = 2;
const SPACING_TOLERANCE_RATIO = 0.03;
/** 柱顶标签搜索窗口：柱顶上方多少 px 内的文字视为该柱的标签。 */
const LABEL_WINDOW_PX = 30;

type Bar = {
  tag: string;
  start: number;
  x: number;
  w: number;
  y: number;
  h: number;
  category: string;
  series: string;
};
type TextEl = {
  tag: string;
  start: number;
  x: number;
  y: number;
  content: string;
  anchor: string;
  transformed: boolean;
};
type Edit = { from: string; to: string };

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

const anchorOf = (tag: string): string | null =>
  (attr(tag, 'text-anchor') ?? styleValue(tag, 'text-anchor'))?.toLowerCase() ?? null;

const formatCoord = (value: number): string => String(Math.round(value * 100) / 100);

const setNumAttr = (tag: string, name: string, value: number): string =>
  tag.replace(new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i'), `$1${formatCoord(value)}$2`);

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * 按文档顺序扫一遍 rect / text，text-anchor 沿 `<g>` 继承（现场 x 轴标签的
 * `text-anchor="middle"` 写在外层 `<g>` 上）。
 */
const parseElements = (svg: string): { bars: Bar[]; texts: TextEl[] } => {
  const bars: Bar[] = [];
  const texts: TextEl[] = [];
  const anchorStack: Array<string | null> = [];
  const inherited = (): string | null => {
    for (let i = anchorStack.length - 1; i >= 0; i -= 1) {
      if (anchorStack[i]) return anchorStack[i];
    }
    return null;
  };
  const re = /<g\b[^>]*>|<\/g\s*>|(<text\b[^>]*>)([\s\S]*?)<\/text>|<rect\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg))) {
    const whole = match[0];
    if (/^<g\b/i.test(whole)) {
      if (!/\/>$/.test(whole)) anchorStack.push(anchorOf(whole));
      continue;
    }
    if (/^<\/g/i.test(whole)) {
      anchorStack.pop();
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
        x,
        y,
        content: match[2].replace(/<[^>]*>/g, '').trim(),
        anchor: anchorOf(tag) ?? inherited() ?? 'start',
        transformed: attr(tag, 'transform') != null,
      });
      continue;
    }
    const category = attr(whole, 'data-x');
    const series = attr(whole, 'data-series');
    if (category == null || series == null || attr(whole, 'data-y') == null) continue;
    const x = numAttr(whole, 'x');
    const w = numAttr(whole, 'width');
    const y = numAttr(whole, 'y');
    const h = numAttr(whole, 'height');
    if (x == null || w == null || y == null || h == null || !(w > 0)) continue;
    bars.push({ tag: whole, start: match.index, x, w, y, h, category, series });
  }
  return { bars, texts };
};

/** 绘图区左右边界：根上的 `data-plot`，否则取基线上最长的那条横线（x 轴）。 */
const plotRange = (svg: string, rootTag: string, baseline: number): { left: number; right: number } | null => {
  const plot = (attr(rootTag, 'data-plot') ?? '').trim().split(/[\s,]+/).map(Number);
  if (plot.length === 4 && plot.every(Number.isFinite) && plot[2] > plot[0]) return { left: plot[0], right: plot[2] };
  let best: { left: number; right: number } | null = null;
  for (const match of svg.matchAll(/<line\b[^>]*>/gi)) {
    const tag = match[0];
    const x1 = numAttr(tag, 'x1');
    const x2 = numAttr(tag, 'x2');
    const y1 = numAttr(tag, 'y1');
    const y2 = numAttr(tag, 'y2');
    if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
    if (Math.abs(y1 - baseline) > ALIGN_TOLERANCE_PX || Math.abs(y2 - baseline) > ALIGN_TOLERANCE_PX) continue;
    const left = Math.min(x1, x2);
    const right = Math.max(x1, x2);
    if (!best || right - left > best.right - best.left) best = { left, right };
  }
  return best;
};

/** 类目 → 柱列表；同一类目同一系列出现两次（数据写重）返回 null。 */
const groupByCategory = (bars: Bar[]): Map<string, Bar[]> | null => {
  const groups = new Map<string, Bar[]>();
  for (const bar of bars) {
    const group = groups.get(bar.category) ?? [];
    if (group.some(other => other.series === bar.series)) return null;
    group.push(bar);
    groups.set(bar.category, group);
  }
  for (const group of groups.values()) group.sort((a, b) => a.x - b.x);
  return groups;
};

const overlapOf = (a: Bar, b: Bar): number => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);

/** 组内顺序：各系列在所属类目里的平均名次，名次相同按首次出现。 */
const seriesOrder = (bars: Bar[], groups: Map<string, Bar[]>): string[] => {
  const firstSeen = [...new Set(bars.map(bar => bar.series))];
  const rank = new Map<string, number[]>();
  for (const group of groups.values()) {
    group.forEach((bar, index) => rank.set(bar.series, [...(rank.get(bar.series) ?? []), index]));
  }
  const mean = (series: string) => {
    const ranks = rank.get(series) ?? [];
    return ranks.reduce((s, r) => s + r, 0) / ranks.length;
  };
  return [...firstSeen].sort((a, b) => mean(a) - mean(b) || firstSeen.indexOf(a) - firstSeen.indexOf(b));
};

/** 布局是否坏了：类目之间重叠 / 组间空隙不够、同组柱互相压住、柱伸出绘图区。 */
const layoutBroken = (
  ordered: Bar[][],
  plot: { left: number; right: number } | null,
): boolean => {
  let intraGap = 0;
  for (const group of ordered) {
    for (let i = 1; i < group.length; i += 1) {
      const gap = group[i].x - (group[i - 1].x + group[i - 1].w);
      if (gap < 0) return true;
      intraGap = Math.max(intraGap, gap);
    }
  }
  for (let i = 1; i < ordered.length; i += 1) {
    const prev = ordered[i - 1];
    const prevRight = Math.max(...prev.map(bar => bar.x + bar.w));
    const nextLeft = Math.min(...ordered[i].map(bar => bar.x));
    if (nextLeft - prevRight < Math.max(MIN_GROUP_GAP_PX, GROUP_GAP_FACTOR * intraGap)) return true;
  }
  if (plot) {
    const all = ordered.flat();
    if (Math.min(...all.map(bar => bar.x)) < plot.left - PLOT_EDGE_TOLERANCE_PX) return true;
    if (Math.max(...all.map(bar => bar.x + bar.w)) > plot.right + PLOT_EDGE_TOLERANCE_PX) return true;
  }
  return false;
};

/** x 轴类目标签：内容等于类目名、在基线下方、没旋转的文字，取离基线最近的一个。 */
const findCategoryLabels = (texts: TextEl[], categories: string[], baseline: number): Map<string, TextEl> => {
  const labels = new Map<string, TextEl>();
  for (const text of texts) {
    if (text.transformed || text.y <= baseline || !categories.includes(text.content)) continue;
    const current = labels.get(text.content);
    if (!current || text.y < current.y) labels.set(text.content, text);
  }
  return labels;
};

/**
 * 同一个 SVG 里并排画了多块小图（small multiples）：每块有自己的 y 轴和 x 轴类目标签。
 * 2026-12-01 春节旅游「日均热度」：左块日均出游（万人次）、右块日均花费（亿元），两块的类目都是
 * 2025年 / 2026年、系列各一个。按 data-x 分组会把左右两块的柱凑成「一组」，组宽横跨两块被判成
 * 布局坏了，四根柱全挤进左块（右块的柱还按右块刻度高），右块只剩空坐标轴。
 * 判据（任一成立即视为多块小图，不动）：
 *   - 同一类目名在基线下方出现不止一次（每块各写一份 x 轴标签）；
 *   - 有一条从基线往上的竖线（另一块的 y 轴）把每个类目的柱都分在它左右两侧。
 */
const isSmallMultiples = (svg: string, texts: TextEl[], groups: Map<string, Bar[]>, baseline: number): boolean => {
  const categories = new Set(groups.keys());
  const seen = new Map<string, number>();
  for (const text of texts) {
    if (text.transformed || text.y <= baseline || !categories.has(text.content)) continue;
    seen.set(text.content, (seen.get(text.content) ?? 0) + 1);
  }
  if ([...seen.values()].some(count => count > 1)) return true;
  const axisXs: number[] = [];
  for (const match of svg.matchAll(/<line\b[^>]*>/gi)) {
    const tag = match[0];
    const x1 = numAttr(tag, 'x1');
    const x2 = numAttr(tag, 'x2');
    const y1 = numAttr(tag, 'y1');
    const y2 = numAttr(tag, 'y2');
    if (x1 == null || x2 == null || y1 == null || y2 == null || Math.abs(x1 - x2) > 0.5) continue;
    if (Math.abs(Math.max(y1, y2) - baseline) > ALIGN_TOLERANCE_PX || Math.abs(y2 - y1) < 20) continue;
    axisXs.push(x1);
  }
  // 分隔两块的 y 轴会把「每一个」类目都劈成左右两半。只有个别组跨过去不算：0ff7619e 首组
  // 第一根柱伸到主 y 轴左边（x=46–58，y 轴 60），主轴就夹在星期一 A / B 之间，那正是要修的坏布局。
  const splitsGroup = (axisX: number, group: Bar[]) =>
    group.some(bar => bar.x + bar.w <= axisX - 0.5) && group.some(bar => bar.x >= axisX + 0.5);
  return axisXs.some(axisX => [...groups.values()].every(group => splitsGroup(axisX, group)));
};

type Bands = { centers: number[]; step: number; moveLabels: boolean };

/**
 * 每个类目的组中心：类目标签居中、等距、整体落在绘图区内 → 直接用标签位置；
 * 否则在绘图区内等分，居中写的类目标签跟着挪到新中心。两条都不成立返回 null。
 */
const resolveBands = (
  categories: string[],
  labels: Map<string, TextEl>,
  plot: { left: number; right: number } | null,
): Bands | null => {
  const n = categories.length;
  const labelsCentered = categories.every(c => labels.get(c)?.anchor === 'middle');
  if (labelsCentered) {
    const xs = categories.map(c => labels.get(c)!.x);
    const step = (xs[n - 1] - xs[0]) / (n - 1);
    const tolerance = Math.max(SPACING_TOLERANCE_PX, step * SPACING_TOLERANCE_RATIO);
    const even = step > 0 && xs.every((x, i) => Math.abs(x - (xs[0] + i * step)) <= tolerance);
    const inside = plot == null
      || (xs[0] - step / 2 >= plot.left - tolerance && xs[n - 1] + step / 2 <= plot.right + tolerance);
    if (even && inside) return { centers: xs, step, moveLabels: false };
  }
  if (!plot) return null;
  // 类目标签存在却不是居中写法时，挪了中心标签就对不上，不动。
  if (!labelsCentered && labels.size > 0) return null;
  const step = (plot.right - plot.left) / n;
  return {
    centers: categories.map((_, i) => plot.left + (i + 0.5) * step),
    step,
    moveLabels: labelsCentered,
  };
};

const fixGroupedBarSvg = (svg: string): { svg: string; fixed: number } => {
  const unchanged = { svg, fixed: 0 };
  const rootTag = /^<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  if ((attr(rootTag, 'data-chart') ?? '').toLowerCase() !== 'bar') return unchanged;
  if (/\sdata-axis\s*=\s*"right"/i.test(svg)) return unchanged;
  // 分组 / 柱带 transform 时坐标不在根坐标系里，按字面值改会改错。
  if (/<(?:g|rect)\b[^>]*\stransform\s*=/i.test(svg)) return unchanged;

  const { bars, texts } = parseElements(svg);
  if (bars.length < 4) return unchanged;
  const baseline = median(bars.map(bar => bar.y + bar.h));
  if (bars.some(bar => Math.abs(bar.y + bar.h - baseline) > ALIGN_TOLERANCE_PX)) return unchanged;

  const groups = groupByCategory(bars);
  if (!groups || groups.size < 2) return unchanged;
  const order = seriesOrder(bars, groups);
  if (order.length < 2) return unchanged;
  // 同一类目里横向重叠过半：堆叠柱，不是分组柱。
  for (const group of groups.values()) {
    for (let i = 1; i < group.length; i += 1) {
      if (overlapOf(group[i - 1], group[i]) > 0.5 * Math.min(group[i - 1].w, group[i].w)) return unchanged;
    }
  }

  // 多块小图并排（每块自己的 y 轴 / x 轴标签）不是分组柱，按分组重排会把柱全挤进第一块。
  if (isSmallMultiples(svg, texts, groups, baseline)) return unchanged;

  const plot = plotRange(svg, rootTag, baseline);
  const centerOf = (group: Bar[]) => group.reduce((s, bar) => s + bar.x + bar.w / 2, 0) / group.length;
  const labels = findCategoryLabels(texts, [...groups.keys()], baseline);
  const byLabel = [...groups.keys()].every(c => labels.has(c));
  const categories = [...groups.keys()].sort((a, b) => (byLabel
    ? labels.get(a)!.x - labels.get(b)!.x
    : centerOf(groups.get(a)!) - centerOf(groups.get(b)!)));
  const ordered = categories.map(c => groups.get(c)!);
  if (!layoutBroken(ordered, plot)) return unchanged;

  const bands = resolveBands(categories, labels, plot);
  if (!bands) return unchanged;
  const n = order.length;
  const maxWidth = (GROUP_FILL_RATIO * bands.step) / (n + BAR_GAP_RATIO * (n - 1));
  const width = Math.min(median(bars.map(bar => bar.w)), maxWidth);
  if (width < MIN_BAR_WIDTH_PX) return unchanged;
  const gap = Math.min(MAX_BAR_GAP_PX, Math.max(MIN_BAR_GAP_PX, width * BAR_GAP_RATIO));
  const groupWidth = n * width + (n - 1) * gap;
  if (groupWidth > bands.step) return unchanged;

  const edits = new Map<number, Edit>();
  const placed: Array<{ bar: Bar; newX: number }> = [];
  categories.forEach((category, index) => {
    const left = bands.centers[index] - groupWidth / 2;
    for (const bar of groups.get(category)!) {
      const newX = left + order.indexOf(bar.series) * (width + gap);
      placed.push({ bar, newX });
      let tag = setNumAttr(bar.tag, 'x', newX);
      tag = setNumAttr(tag, 'width', width);
      const rx = numAttr(tag, 'rx');
      if (rx != null && rx > width / 2) tag = setNumAttr(tag, 'rx', width / 2);
      if (tag !== bar.tag) edits.set(bar.start, { from: bar.tag, to: tag });
    }
    const label = labels.get(category);
    if (bands.moveLabels && label && Math.abs(label.x - bands.centers[index]) > 0.05) {
      edits.set(label.start, { from: label.tag, to: setNumAttr(label.tag, 'x', bands.centers[index]) });
    }
  });

  // 柱顶标签：柱顶上方窗口内、横向落在柱宽内的文字，归给中心最近的那根柱，按柱中心的位移平移。
  for (const text of texts) {
    if (text.transformed || edits.has(text.start)) continue;
    let owner: { bar: Bar; newX: number } | null = null;
    for (const item of placed) {
      const { bar } = item;
      if (text.x < bar.x - 0.5 || text.x > bar.x + bar.w + 0.5) continue;
      if (text.y >= bar.y || text.y < bar.y - LABEL_WINDOW_PX) continue;
      if (!owner || Math.abs(text.x - (bar.x + bar.w / 2)) < Math.abs(text.x - (owner.bar.x + owner.bar.w / 2))) owner = item;
    }
    if (!owner) continue;
    const delta = owner.newX + width / 2 - (owner.bar.x + owner.bar.w / 2);
    if (Math.abs(delta) > 0.05) edits.set(text.start, { from: text.tag, to: setNumAttr(text.tag, 'x', text.x + delta) });
  }

  const fixed = placed.filter(({ bar }) => edits.has(bar.start)).length;
  if (fixed === 0) return unchanged;
  let out = '';
  let cursor = 0;
  for (const start of [...edits.keys()].sort((a, b) => a - b)) {
    const edit = edits.get(start)!;
    out += svg.slice(cursor, start) + edit.to;
    cursor = start + edit.from.length;
  }
  out += svg.slice(cursor);
  return { svg: out, fixed };
};

/** 重排 widget 代码里所有分组柱状图的横向布局。不是分组柱或布局正常时原样返回。 */
export const fixWidgetGroupedBarLayout = (widgetCode: string): GroupedBarLayoutFixResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixGroupedBarSvg(svg);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
