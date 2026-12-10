import { resolvePlot } from './widgetPlotBounds';

/**
 * 出图后程序校正柱状图的横向落位（2026-12-03）。
 *
 * 现场（会话 d922c759「张杰演唱会到访城市次数 TOP 12」，cv_737d528d）：根上漏写 `data-plot`，
 * 首根柱（北京，强调色单独写在 `<g>` 外）排到 y 轴（x=60）左边，x=38–66 整个盖住刻度列
 * （x=52 右对齐）。连带后果：
 *   - 比例尺校验把「所有柱的最左 x（38）」当绘图区左边界，x=52 的刻度列被判成绘图区内文字、
 *     整列丢弃 → 左轴拟合不出来 → 0 条问题，单轴柱重算与严重问题修复都不触发；
 *   - 柱高与数值也不成比例（5 次比 4 次矮、四根 2 次与 6 次同高），没有一道程序检查发现。
 *
 * 横向落位是纯算术，和分组柱重排（widgetGroupedBarLayout）同一套思路：
 *   - 绘图区取自根上的 `data-plot`，缺了就从轴线 / 网格线推（见 widgetPlotBounds）；
 *   - 类目按柱的左右顺序，在绘图区内等分成带，柱在带内居中，宽度不超过带宽的 80%；
 *   - 柱顶数值标签、x 轴类目标签跟着柱中心平移；根上缺 `data-plot` 时补写。
 * 判据收得很窄，任何一条不满足就原样返回：
 *   - 只处理 `data-chart="bar"`、没有右轴、分组 / 柱没有 transform 的图；
 *   - 带 data-series 的（分组 / 堆叠柱）交给 widgetGroupedBarLayout；
 *   - 至少 3 根柱、底边对齐同一条基线（竖向柱）、柱宽为正、柱子左边不在同一条竖线上（排除横向条形图）；
 *   - 只在柱子确实伸出绘图区左右边界时才重排。
 */

export type PlotBoundsFixResult = {
  code: string;
  /** 被改动的数据柱个数；只补写 data-plot 时记 1。 */
  fixed: number;
};

/** 柱伸出绘图区多少 px 才算越界。 */
const PLOT_EDGE_TOLERANCE_PX = 1;
/** 一组柱最多占带宽的比例。 */
const BAND_FILL_RATIO = 0.8;
/** 柱宽算出来小于它说明类目太密，重排也救不了，不动。 */
const MIN_BAR_WIDTH_PX = 3;
/** 柱底对齐容差（px）。 */
const ALIGN_TOLERANCE_PX = 1.5;
/** 柱顶标签搜索窗口：柱顶上方多少 px 内的文字视为该柱的标签。 */
const LABEL_WINDOW_PX = 30;
/** 类目标签与柱中心的水平容差（px）。 */
const LABEL_MATCH_PX = 2;
const MIN_BARS = 3;

type Bar = {
  tag: string;
  start: number;
  x: number;
  y: number;
  w: number;
  h: number;
  category: string;
};
type TextEl = {
  tag: string;
  start: number;
  x: number;
  y: number;
  content: string;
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

const formatCoord = (value: number): string => String(Math.round(value * 100) / 100);

const setNumAttr = (tag: string, name: string, value: number): string =>
  tag.replace(new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i'), `$1${formatCoord(value)}$2`);

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const parseBars = (svg: string): Bar[] => {
  const bars: Bar[] = [];
  for (const match of svg.matchAll(/<rect\b[^>]*>/gi)) {
    const tag = match[0];
    const category = attr(tag, 'data-x');
    if (category == null) continue;
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    const w = numAttr(tag, 'width');
    const h = numAttr(tag, 'height');
    if (x == null || y == null || w == null || h == null || !(w > 0) || !(h > 0)) continue;
    bars.push({ tag, start: match.index, x, y, w, h, category });
  }
  return bars;
};

const parseTexts = (svg: string): TextEl[] => {
  const texts: TextEl[] = [];
  for (const match of svg.matchAll(/(<text\b[^>]*>)([\s\S]*?)<\/text>/gi)) {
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
      transformed: attr(tag, 'transform') != null,
    });
  }
  return texts;
};

const fixBarSvg = (svg: string): { svg: string; fixed: number } => {
  const unchanged = { svg, fixed: 0 };
  const rootTag = /^<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  if ((attr(rootTag, 'data-chart') ?? '').toLowerCase() !== 'bar') return unchanged;
  if (/\sdata-axis\s*=\s*"right"/i.test(svg)) return unchanged;
  // 分组 / 柱带 transform 时坐标不在根坐标系里，按字面值改会改错。
  if (/<(?:g|rect)\b[^>]*\stransform\s*=/i.test(svg)) return unchanged;
  // 分组 / 堆叠柱的横向布局归 widgetGroupedBarLayout。
  if (/\sdata-series\s*=/i.test(svg)) return unchanged;

  const bars = parseBars(svg);
  if (bars.length < MIN_BARS) return unchanged;
  const baseline = median(bars.map(bar => bar.y + bar.h));
  if (bars.some(bar => Math.abs(bar.y + bar.h - baseline) > ALIGN_TOLERANCE_PX)) return unchanged;
  // 横向条形图：柱左边对齐同一条竖线，宽度编码数值，不按竖向等分重排。
  if (bars.every(bar => Math.abs(bar.x - bars[0].x) <= ALIGN_TOLERANCE_PX)) return unchanged;

  const plot = resolvePlot(svg);
  if (!plot) return unchanged;

  const texts = parseTexts(svg);
  const edits = new Map<number, Edit>();
  const ordered = [...bars].sort((a, b) => a.x - b.x);

  const outside = ordered.some(bar =>
    bar.x < plot.x0 - PLOT_EDGE_TOLERANCE_PX || bar.x + bar.w > plot.x1 + PLOT_EDGE_TOLERANCE_PX);

  if (outside) {
    const n = ordered.length;
    const band = (plot.x1 - plot.x0) / n;
    const width = Math.min(median(ordered.map(bar => bar.w)), band * BAND_FILL_RATIO);
    if (!(width >= MIN_BAR_WIDTH_PX)) return unchanged;

    ordered.forEach((bar, index) => {
      const center = plot.x0 + (index + 0.5) * band;
      const newX = center - width / 2;
      const deltaX = newX - bar.x;
      if (Math.abs(deltaX) < 0.05 && Math.abs(width - bar.w) < 0.05) return;
      let tag = setNumAttr(bar.tag, 'x', newX);
      tag = setNumAttr(tag, 'width', width);
      const rx = numAttr(tag, 'rx');
      if (rx != null && rx > width / 2) tag = setNumAttr(tag, 'rx', width / 2);
      edits.set(bar.start, { from: bar.tag, to: tag });

      for (const text of texts) {
        if (text.transformed || edits.has(text.start)) continue;
        // 柱顶数值标签：柱顶上方窗口内、横向落在柱宽内。
        const isTopLabel = text.y < bar.y && text.y >= bar.y - LABEL_WINDOW_PX
          && text.x >= bar.x && text.x <= bar.x + bar.w;
        // x 轴类目标签：在基线下方、内容就是类目名。
        const isCategoryLabel = text.y > baseline && text.content === bar.category
          && Math.abs(text.x - (bar.x + bar.w / 2)) <= (bar.w / 2) + LABEL_MATCH_PX;
        if (!isTopLabel && !isCategoryLabel) continue;
        edits.set(text.start, { from: text.tag, to: setNumAttr(text.tag, 'x', text.x + deltaX) });
      }
    });
  }

  // 根上漏写 data-plot：柱的位置改对之后补上，宿主悬浮 / 比例尺校验 / 后续校正都认它。
  const plotAttr = `data-plot="${formatCoord(plot.x0)} ${formatCoord(plot.y0)} ${formatCoord(plot.x1)} ${formatCoord(plot.y1)}"`;
  const hasPlot = attr(rootTag, 'data-plot') != null;
  if (!hasPlot) edits.set(0, { from: rootTag, to: `${rootTag.slice(0, -1)} ${plotAttr}>` });

  if (edits.size === 0) return unchanged;
  let out = '';
  let cursor = 0;
  for (const start of [...edits.keys()].sort((a, b) => a - b)) {
    const edit = edits.get(start)!;
    out += svg.slice(cursor, start) + edit.to;
    cursor = start + edit.from.length;
  }
  out += svg.slice(cursor);
  return { svg: out, fixed: outside ? ordered.length : 1 };
};

/** 重排 widget 代码里所有竖向柱状图的横向落位。柱都在绘图区内、且写了 data-plot 时原样返回。 */
export const fixWidgetPlotBounds = (widgetCode: string): PlotBoundsFixResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixBarSvg(svg);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
