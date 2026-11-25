import { parseDisplayNumber } from './widgetBarScaleFix';

/**
 * 认「哪段文字是哪个数据点的数值标签」（2026-11-25 会话 80531fab 新增），供出图后标签重排
 * （widgetLineLabelFix）与几何校验（canvasGeometryValidator 的 data-label-detached）共用。
 *
 * 现场：修复版按叠字检查给的「上移 23px」把 4 个点标签挪离了自己的点，浮到相邻点旁边，
 * 用户看到「数据和点对不上」。原先只按距离认标签（≤40×30px），挪远了就认不出 ——
 * 补标签以为缺了、校验也不知道它离了家。这里改按**内容**认：文字等于该点 data-y（或数值
 * 相同），再在一个较大的半径里取最近的、一对一分配。
 *
 * 排除：y 轴刻度（同一列 ≥3 段纯数字）、x 轴类目文字（等于任一 data-x）、旋转过的文字。
 */
export type LabelBox = { x: number; y: number; w: number; h: number };
export type LabelPoint = { x: number; y: number; raw: string };
export type LabelText = { content: string; x: number; anchor: string; box: LabelBox | null };

/** 按内容认标签时的最大搜索半径（px）：挪离自己点的标签也要认得出来。 */
export const LABEL_MATCH_RADIUS_PX = 80;
const MIN_TICK_COLUMN = 3;
const PURE_NUMBER_RE = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;

/** 点到矩形的距离（点在矩形内为 0）。 */
export const pointToBoxDistance = (p: { x: number; y: number }, box: LabelBox): number => {
  const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.w));
  const dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.h));
  return Math.hypot(dx, dy);
};

/** 坐标轴刻度：同一列（x 取整 + 对齐方式相同）至少 3 段纯数字文字。 */
export const findTickTextIndexes = (texts: LabelText[]): Set<number> => {
  const columns = new Map<string, number[]>();
  texts.forEach((text, index) => {
    if (!PURE_NUMBER_RE.test(text.content.trim())) return;
    const key = `${Math.round(text.x)}|${text.anchor}`;
    columns.set(key, [...(columns.get(key) ?? []), index]);
  });
  const ticks = new Set<number>();
  for (const members of columns.values()) {
    if (members.length >= MIN_TICK_COLUMN) members.forEach(index => ticks.add(index));
  }
  return ticks;
};

const valueMatches = (content: string, raw: string): boolean => {
  if (content === raw) return true;
  const a = parseDisplayNumber(content);
  const b = parseDisplayNumber(raw);
  return a != null && b != null && a === b;
};

/**
 * 点下标 → 文字下标（一对一，最近优先）。categories：所有 data-x 文字（x 轴类目不当标签）。
 */
export const matchDataPointLabels = (
  points: LabelPoint[],
  texts: LabelText[],
  categories: Set<string>,
): Map<number, number> => {
  const ticks = findTickTextIndexes(texts);
  const pairs: Array<{ p: number; t: number; d: number }> = [];
  texts.forEach((text, t) => {
    const content = text.content.trim();
    if (!text.box || ticks.has(t) || categories.has(content)) return;
    points.forEach((point, p) => {
      if (!valueMatches(content, point.raw)) return;
      const d = pointToBoxDistance(point, text.box!);
      if (d <= LABEL_MATCH_RADIUS_PX) pairs.push({ p, t, d });
    });
  });
  pairs.sort((a, b) => a.d - b.d);
  const result = new Map<number, number>();
  const usedTexts = new Set<number>();
  for (const { p, t } of pairs) {
    if (result.has(p) || usedTexts.has(t)) continue;
    result.set(p, t);
    usedTexts.add(t);
  }
  return result;
};
