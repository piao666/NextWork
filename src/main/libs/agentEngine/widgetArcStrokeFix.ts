/**
 * 出图后去掉圆弧分段上的 `vector-effect="non-scaling-stroke"`（2026-11-24 新增）。
 *
 * 现场（会话 01e03dcb，饼图改环形图）：出图模型按常驻提示词「画布」段的
 * 「描边加 non-scaling-stroke」，给环形图每个分段 `<circle>` 都加了
 * `vector-effect="non-scaling-stroke"`。该属性让 `stroke-dasharray` / `stroke-dashoffset`
 * 改按**屏幕像素**计算：SVG 一被缩小（聊天窗口窄于 viewBox 宽 680），屏幕上的周长随之
 * 变短，而各段长度 / 偏移仍是 viewBox 下算好的像素数 —— 前几段被拉长、后几段的偏移
 * 越过周长直接消失；放大窗口到 1:1 才完整。几何校验按 viewBox 核对，全部通过。
 *
 * 识别：`<circle>` 的 dasharray 一个重复周期 ≥ 周长的 90%，即「用虚线画圆弧」
 * （饼图 / 环形图分段、进度环）。普通虚线圆（`4 4` 这类）周期远小于周长，不动。
 * 不依赖 `data-chart` 标注：没标的进度环同样会被挤坏。
 */
export type ArcStrokeFixResult = {
  code: string;
  /** 去掉了 vector-effect 的圆弧个数。 */
  fixed: number;
};

/** dasharray 周期达到周长的这个比例即视为圆弧分段。 */
const ARC_PATTERN_MIN_RATIO = 0.9;

const NON_SCALING_ATTR_RE = /\s+vector-effect\s*=\s*"\s*non-scaling-stroke\s*"/gi;
const NON_SCALING_STYLE_RE = /(?:^|;)\s*vector-effect\s*:\s*non-scaling-stroke\s*(?=;|$)/i;

const readAttr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const readStyleProp = (tag: string, name: string): string | null => {
  const style = readAttr(tag, 'style') ?? '';
  return new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(style)?.[1]?.trim() ?? null;
};

/** dasharray 一个完整重复周期的长度（奇数个值时 SVG 会把列表重复一遍）。 */
export const dashPatternLength = (raw: string | null): number | null => {
  if (!raw || /^\s*none\s*$/i.test(raw)) return null;
  const values = raw.trim().split(/[\s,]+/).map(part => Number.parseFloat(part));
  if (values.length === 0 || values.some(value => !Number.isFinite(value) || value < 0)) return null;
  const sum = values.reduce((total, value) => total + value, 0);
  return values.length % 2 === 1 ? sum * 2 : sum;
};

const hasNonScalingStroke = (tag: string): boolean =>
  /\svector-effect\s*=\s*"\s*non-scaling-stroke\s*"/i.test(tag)
  || NON_SCALING_STYLE_RE.test(readAttr(tag, 'style') ?? '');

/** `<circle>` 是否「用虚线画圆弧」（饼图 / 环形图分段、进度环），widgetPieBounds 共用。 */
export const isArcSegment = (tag: string): boolean => {
  const r = Number.parseFloat(readAttr(tag, 'r') ?? '');
  if (!Number.isFinite(r) || r <= 0) return false;
  const pattern = dashPatternLength(readStyleProp(tag, 'stroke-dasharray') ?? readAttr(tag, 'stroke-dasharray'));
  return pattern != null && pattern >= 2 * Math.PI * r * ARC_PATTERN_MIN_RATIO;
};

const stripNonScalingStroke = (tag: string): string => {
  let next = tag.replace(NON_SCALING_ATTR_RE, '');
  next = next.replace(/\sstyle\s*=\s*"([^"]*)"/i, (_match, style: string) => {
    const kept = style.split(';').map(part => part.trim())
      .filter(part => part && !/^vector-effect\s*:/i.test(part));
    return kept.length ? ` style="${kept.join(';')}"` : '';
  });
  return next;
};

export const fixWidgetArcStroke = (widgetCode: string): ArcStrokeFixResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<circle\b[^>]*>/gi, (tag) => {
    if (!hasNonScalingStroke(tag) || !isArcSegment(tag)) return tag;
    fixed += 1;
    return stripNonScalingStroke(tag);
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
