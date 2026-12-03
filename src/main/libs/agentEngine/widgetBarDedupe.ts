/**
 * 数据柱去重（2026-11-30，春节旅游「特色目的地订单同比增长」）。
 *
 * 出图模型为了强调最大值，常把那根柱画两遍：底色组里一根 45% 浅色，紧跟一个「强调组」再叠一根
 * 坐标、类目、数值完全相同的 80% 深色柱。浏览器里看不出（后画的盖住前画的），但按柱子做算术的
 * 程序会把它当成两根：
 *   - 比例尺校验（widgetAxisScale.hasStackedBars）看到同一 data-x 的两根柱横向完全重叠，判成
 *     堆叠柱，整张图的柱顶全部跳过不查 —— 柱高与刻度对不上、最大值超出坐标轴都没报；
 *   - 柱高校正（widgetBarScaleFix）会把同一根柱改两遍。
 *
 * 判据很窄：同一 data-x、同一 data-series、同一 data-y，且 x / y / width / height 都在 0.5px 内，
 * 才算同一根柱的重复绘制。真正的堆叠柱上下段 y 不同，分组柱 x 不同，都不会被去掉。
 */

type BarGeometry = { x: number; y: number; w: number; h: number };

export type DedupableBar = BarGeometry & {
  label: string;
  series: string;
  raw: string;
};

const SAME_PX = 0.5;

const sameGeometry = (a: BarGeometry, b: BarGeometry): boolean =>
  Math.abs(a.x - b.x) <= SAME_PX
  && Math.abs(a.y - b.y) <= SAME_PX
  && Math.abs(a.w - b.w) <= SAME_PX
  && Math.abs(a.h - b.h) <= SAME_PX;

/** 是否同一根柱的重复绘制（类目、系列、数值、几何全部相同）。 */
export const isDuplicateBar = (a: DedupableBar, b: DedupableBar): boolean =>
  a.label === b.label && a.series === b.series && a.raw.trim() === b.raw.trim() && sameGeometry(a, b);

/**
 * 去掉重复绘制的柱，保留**最后**一份（SVG 后画的在上层，强调色写在它上面）。
 * 返回去重后的柱，以及被视为重复、应忽略的那些。
 */
export const dedupeBars = <T extends DedupableBar>(bars: T[]): { kept: T[]; duplicates: T[] } => {
  const kept: T[] = [];
  const duplicates: T[] = [];
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    if (bars.slice(i + 1).some(later => isDuplicateBar(bar, later))) duplicates.push(bar);
    else kept.push(bar);
  }
  return { kept, duplicates };
};
