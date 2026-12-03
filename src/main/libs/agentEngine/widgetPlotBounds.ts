/**
 * 绘图区左右 / 上下边界的解析（2026-12-03）。
 *
 * 现场（会话 d922c759「张杰演唱会到访城市次数 TOP 12」）：根 `<svg>` 只写了
 * `data-chart="bar"`，漏了 `data-plot`。比例尺校验与柱高校正都把「所有数据柱的最左 x」当绘图区左边界，
 * 而这一版的首根柱（北京）被排到了 y 轴左边（x=38，轴在 60）—— 刻度列 x=52 因此被判成
 * 「绘图区内的文字」整列丢弃，左轴拟合不出来，`findAxisScaleIssues` 返回空、`fixWidgetBarScale`
 * 也找不到刻度，三道程序防线静默跳过，柱压刻度、柱高全乱的图原样交付。
 *
 * 所以绘图区不能从数据元素反推（数据本身可能就是错的），优先：
 *   1. 根上的 `data-plot="x0 y0 x1 y1"`；
 *   2. 图上真实的轴线 / 网格线：最长的那条横线的两端是左右边界与基线，与它相接的竖线给出顶边。
 * 都拿不到才由调用方退回元素范围。
 */

export type PlotBox = { x0: number; y0: number; x1: number; y1: number };

/** 横线至少占 viewBox 宽度的这个比例才算 x 轴 / 网格线（排除图例短线、节点框）。 */
const MIN_HORIZONTAL_SPAN_RATIO = 0.4;
/** 没有 viewBox 时的最小横线跨度（px）。 */
const MIN_HORIZONTAL_SPAN_PX = 120;

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const numAttr = (tag: string, name: string): number | null => {
  const raw = attr(tag, name);
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const stripDefinitions = (svg: string): string =>
  svg.replace(/<defs\b[\s\S]*?<\/defs>/gi, '').replace(/<marker\b[\s\S]*?<\/marker>/gi, '');

/** 根上的 `data-plot="x0 y0 x1 y1"`（绘图区左上、右下）；没写或写坏返回 null。 */
export const parsePlotAttr = (svg: string): PlotBox | null => {
  const rootTag = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const plot = (attr(rootTag, 'data-plot') ?? '').trim().split(/[\s,]+/).map(Number);
  if (plot.length !== 4 || !plot.every(Number.isFinite)) return null;
  if (!(plot[2] > plot[0]) || !(plot[3] > plot[1])) return null;
  return { x0: plot[0], y0: plot[1], x1: plot[2], y1: plot[3] };
};

/**
 * 从轴线 / 网格线推绘图区：最长横线（x 轴或最宽的一条网格线）给左右边界与基线，
 * 与它相接的竖线（y 轴）给顶边。认不出返回 null。
 */
export const derivePlotFromAxes = (svg: string): PlotBox | null => {
  const body = stripDefinitions(svg);
  const rootTag = /<svg\b[^>]*>/i.exec(body)?.[0] ?? '';
  const viewBox = (attr(rootTag, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const viewWidth = viewBox.length === 4 && viewBox.every(Number.isFinite) ? viewBox[2] : null;
  const minSpan = viewWidth != null ? viewWidth * MIN_HORIZONTAL_SPAN_RATIO : MIN_HORIZONTAL_SPAN_PX;

  const horizontals: Array<{ left: number; right: number; y: number }> = [];
  const verticals: Array<{ x: number; top: number; bottom: number }> = [];
  for (const match of body.matchAll(/<line\b[^>]*>/gi)) {
    const tag = match[0];
    const x1 = numAttr(tag, 'x1');
    const x2 = numAttr(tag, 'x2');
    const y1 = numAttr(tag, 'y1');
    const y2 = numAttr(tag, 'y2');
    if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
    if (Math.abs(y1 - y2) <= 0.5) {
      horizontals.push({ left: Math.min(x1, x2), right: Math.max(x1, x2), y: y1 });
    } else if (Math.abs(x1 - x2) <= 0.5) {
      verticals.push({ x: x1, top: Math.min(y1, y2), bottom: Math.max(y1, y2) });
    }
  }
  const main = horizontals
    .filter(line => line.right - line.left >= minSpan)
    .sort((a, b) => (b.right - b.left) - (a.right - a.left) || b.y - a.y)[0];
  if (!main) return null;

  // 顶边：与 x 轴相接（上下端点越过基线）的竖线里最高的那条；没有就用最高的一条横线。
  const axisLines = verticals.filter(line => line.bottom >= main.y - 1 && line.top <= main.y);
  const top = Math.min(
    ...horizontals.filter(line => line.y <= main.y + 0.5).map(line => line.y),
    ...axisLines.map(line => line.top),
  );
  return {
    x0: main.left,
    y0: Number.isFinite(top) ? top : main.y,
    x1: main.right,
    y1: main.y,
  };
};

/** 绘图区：根上的 `data-plot` 优先，其次从轴线推。 */
export const resolvePlot = (svg: string): PlotBox | null => parsePlotAttr(svg) ?? derivePlotFromAxes(svg);

/** 柱的几何（只需要认「这根文字是不是某根柱的柱顶标签」）。 */
export type AxisBarBox = { x: number; y: number; w: number; h: number };

/** 柱顶标签搜索窗口：柱顶上方多少 px 内的文字视为该柱的数值标签。 */
const BAR_TOP_LABEL_WINDOW_PX = 30;

/**
 * 这段文字是不是某根柱的柱顶数值标签（柱顶上方窗口内、横向落在柱宽内）。
 *
 * 找 y 轴刻度列时必须排掉它：2026-12-02 诊断包 d922c759 里首根柱的柱顶标签「6」恰好写在刻度列
 * （x=52），与真正的刻度「6」同列同值 —— 一列里出现重复数值，整列被当成「不是刻度列」丢掉，
 * 比例尺校验与柱高校正又都静默跳过。
 */
export const isBarTopLabel = (
  text: { x: number; y: number },
  bars: readonly AxisBarBox[],
  windowPx: number = BAR_TOP_LABEL_WINDOW_PX,
): boolean => bars.some(bar =>
  text.x >= bar.x && text.x <= bar.x + bar.w && text.y < bar.y && text.y >= bar.y - windowPx);
