import { parsePathVertices } from './widgetLineStraighten';

/**
 * 出图后补上数据图根 `<svg>` 漏写的 `data-chart`（2026-11-26 新增）。
 *
 * 现场（2026-11-25 诊断包 7cbfcb81「各星期数据柱状图」，5 系列 × 7 天分组柱状图）：鼠标悬浮
 * 没有高亮、没有准线。悬浮交互由宿主脚本按 `data-*` 标注提供，入口只认根上的
 * `data-chart="bar|line|pie"`；出图模型漏写它时整张图静默失去悬浮。本机抽样 41 张数据图里
 * 4 张漏写（柱上 data-x / data-y 都写了，唯独根上没写）。程序修正链路里 widgetBarScaleFix、
 * widgetChartColorFix、fixWidgetLineAxisScale 也都按 `data-chart` 认图，漏写时一并失效。
 *
 * 推断（只看带 `data-x` 的数据元素，没有就不动）：
 *   - 有 `data-pct`，或带 `data-x` 的 `<circle>` 用 stroke-dasharray 画圆弧 → `pie`；
 *   - 有带 `data-x` 的 `<rect>` → `bar`（柱线组合图同样按 bar，悬浮按列高亮）；
 *   - 带 `data-x` 的 `<circle>` 被一条 path / polyline 串起至少 2 个 → `line`
 *     （与 widgetLineLabelFix 同口径：散点图之类认不准的不标）。
 * 根上已写了 bar / line / pie 的原样保留；写了别的值（如 `column`、`grouped-bar`，宿主不认）
 * 且能推断出图型时改成推断值。
 */
export type ChartKind = 'bar' | 'line' | 'pie';

export type ChartKindFixResult = {
  code: string;
  /** 补上 / 改正 data-chart 的 svg 个数。 */
  fixed: number;
};

const KNOWN_KINDS = new Set<string>(['bar', 'line', 'pie']);

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const hasDash = (tag: string): boolean => {
  const style = attr(tag, 'style') ?? '';
  const raw = /(?:^|;)\s*stroke-dasharray\s*:\s*([^;]+)/i.exec(style)?.[1] ?? attr(tag, 'stroke-dasharray');
  return raw != null && raw.trim() !== '' && !/^\s*none\s*$/i.test(raw);
};

type Pt = { x: number; y: number };

const lineVertices = (tag: string, name: string): Pt[] | null => {
  if (name === 'path') return parsePathVertices(attr(tag, 'd') ?? '')?.vertices ?? null;
  const nums = (attr(tag, 'points') ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (nums.length < 4 || !nums.every(Number.isFinite)) return null;
  const out: Pt[] = [];
  for (let k = 0; k + 1 < nums.length; k += 2) out.push({ x: nums[k], y: nums[k + 1] });
  return out;
};

/** 有没有一条数据线串起至少 2 个数据点（顶点与圆心 ±1px）。 */
const hasConnectingLine = (svg: string, points: Pt[]): boolean => {
  for (const match of svg.matchAll(/<(path|polyline)\b[^>]*>/gi)) {
    const tag = match[0];
    if (/marker-(?:start|end|mid)/i.test(tag)) continue;
    const vertices = lineVertices(tag, match[1].toLowerCase());
    if (!vertices) continue;
    const hits = points.filter(p => vertices.some(v => Math.abs(v.x - p.x) <= 1 && Math.abs(v.y - p.y) <= 1)).length;
    if (hits >= 2) return true;
  }
  return false;
};

/** 按数据元素推断一个 svg 的图型；认不出返回 null。 */
export const inferWidgetChartKind = (svg: string): ChartKind | null => {
  const elements = [...svg.matchAll(/<(rect|circle|path|polygon|ellipse)\b[^>]*>/gi)]
    .map(match => ({ name: match[1].toLowerCase(), tag: match[0] }))
    .filter(el => attr(el.tag, 'data-x') != null);
  if (elements.length === 0) return null;
  if (elements.some(el => attr(el.tag, 'data-pct') != null || (el.name === 'circle' && hasDash(el.tag)))) return 'pie';
  if (elements.some(el => el.name === 'rect')) return 'bar';
  const points = elements
    .filter(el => el.name === 'circle')
    .map(el => ({ x: Number.parseFloat(attr(el.tag, 'cx') ?? ''), y: Number.parseFloat(attr(el.tag, 'cy') ?? '') }))
    .filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (points.length >= 2 && hasConnectingLine(svg, points)) return 'line';
  return null;
};

const fixSvg = (svg: string): { svg: string; fixed: number } => {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0];
  if (!root) return { svg, fixed: 0 };
  const current = attr(root, 'data-chart');
  if (current != null && KNOWN_KINDS.has(current.trim().toLowerCase())) return { svg, fixed: 0 };
  const kind = inferWidgetChartKind(svg);
  if (!kind) return { svg, fixed: 0 };
  const nextRoot = current != null
    ? root.replace(/(\sdata-chart\s*=\s*")[^"]*(")/i, `$1${kind}$2`)
    : root.replace(/^<svg\b/i, `<svg data-chart="${kind}"`);
  return { svg: nextRoot + svg.slice(root.length), fixed: 1 };
};

/**
 * 只处理顶层 `<svg>`（与其他程序修正同样按 `<svg…</svg>` 非贪婪切块）。
 * 不是数据图、或已标了宿主认识的图型时原样返回。
 */
export const fixWidgetChartKind = (widgetCode: string): ChartKindFixResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixSvg(svg);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
