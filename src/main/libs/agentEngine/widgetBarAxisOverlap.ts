import { resolvePlot } from './widgetPlotBounds';

/**
 * 「数据柱盖住 y 轴刻度 / 轴标题」校验（2026-12-03）。
 *
 * 现场（会话 d922c759「张杰演唱会到访城市次数 TOP 12」，cv_737d528d）：首根柱（强调色）单独写在
 * `<g>` 外，x=38–66 整个盖住 y 轴（x=60）和刻度列（x=52 右对齐），「0 / 2 / 4 / 6 / 8」读不出来。
 * 原有检查全是盲区：
 *   - 「文字压框」显式跳过带 `data-x` 的矩形（数据柱不算节点框，组合图里折线点落在柱内是常态）；
 *   - 「文字压线」只查带箭头的连线，坐标轴不带箭头；
 *   - 刻度贴轴被 isAxisTickLabel 放行；
 *   - 「文字互叠」只差 1px 没相交（柱顶标签底边与刻度顶边贴着）。
 * 所以柱子的填充色盖住刻度这件事，没有任何一道检查看得见。
 *
 * 判据收得很窄：
 *   - 只认位于绘图区左边界左侧、且是纯数字 / 轴单位写法的文字（y 轴刻度）；
 *   - 只认竖向数据柱（带 data-x、底边对齐同一基线）；
 *   - 只在柱子与刻度文字的估算 bbox 真正相交时报（不留容差），柱顶标签在柱上方、类目标签在基线
 *     下方，都不相交；
 *   - 绘图区优先取根上的 `data-plot`，缺了从轴线推（见 widgetPlotBounds）。
 */

export type BarAxisOverlapIssue = {
  kind: 'data-bar-over-axis-label';
  description: string;
  severe: boolean;
};

const TICK_TEXT_RE = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;
const DEFAULT_FONT_SIZE = 13;
/** 字体宽度估算：中日文按全角、其余按 0.55em（与 canvasGeometryValidator 同口径）。 */
const WIDE_CHAR_RE = /[　-鿿＀-￯]/;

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

const round = (value: number): number => Math.round(value * 10) / 10;

const textWidth = (content: string, fontSize: number): number => {
  let width = 0;
  for (const char of content) width += (WIDE_CHAR_RE.test(char) ? 1 : 0.55) * fontSize;
  return width;
};

type TextBox = { content: string; x: number; y: number; w: number; h: number };
type BarBox = { label: string; x: number; y: number; w: number; h: number };

const parseTextBoxes = (svg: string, plotLeft: number): TextBox[] => {
  const boxes: TextBox[] = [];
  // text-anchor / font-size 常写在外层 `<g>` 上（现场刻度列的 `text-anchor:end` 就在 `<g>` 里），
  // 不继承会按 start 估宽，右对齐的刻度 bbox 落到轴线右边、判不出被柱盖住。
  const stack: Array<{ anchor: string | null; fontSize: number | null }> = [];
  const inherited = <T>(pick: (entry: { anchor: string | null; fontSize: number | null }) => T | null): T | null => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const value = pick(stack[i]);
      if (value != null) return value;
    }
    return null;
  };
  for (const match of svg.matchAll(/<g\b[^>]*>|<\/g\s*>|(<text\b[^>]*>)([\s\S]*?)<\/text>/gi)) {
    const whole = match[0];
    if (/^<g\b/i.test(whole)) {
      if (!/\/>$/.test(whole)) {
        const style = attr(whole, 'style') ?? '';
        const anchor = attr(whole, 'text-anchor')
          ?? /(?:^|[;\s])text-anchor\s*:\s*([a-z]+)/i.exec(style)?.[1]?.toLowerCase() ?? null;
        const size = Number.parseFloat(
          attr(whole, 'font-size') ?? /font-size\s*:\s*([\d.]+)px/i.exec(style)?.[1] ?? '',
        );
        stack.push({ anchor, fontSize: Number.isFinite(size) ? size : null });
      }
      continue;
    }
    if (/^<\/g/i.test(whole)) {
      stack.pop();
      continue;
    }
    const tag = match[1];
    const content = match[2].replace(/<[^>]*>/g, '').trim();
    if (!content) continue;
    // 旋转的轴单位标题由几何校验另行处理，这里只认水平文字。
    if (attr(tag, 'transform') != null) continue;
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    if (x == null || y == null || x >= plotLeft) continue;
    const ownSize = Number.parseFloat(
      attr(tag, 'font-size') ?? /font-size\s*:\s*([\d.]+)px/i.exec(attr(tag, 'style') ?? '')?.[1] ?? '',
    );
    const fontSize = (Number.isFinite(ownSize) ? ownSize : null) ?? inherited(entry => entry.fontSize) ?? DEFAULT_FONT_SIZE;
    const anchor = (attr(tag, 'text-anchor')
      ?? /(?:^|[;\s])text-anchor\s*:\s*([a-z]+)/i.exec(attr(tag, 'style') ?? '')?.[1]
      ?? inherited(entry => entry.anchor)
      ?? 'start').toLowerCase();
    const w = textWidth(content, fontSize);
    const left = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x;
    boxes.push({ content, x: left, y: y - fontSize * 0.8, w, h: fontSize });
  }
  return boxes;
};

const parseVerticalBars = (svg: string): BarBox[] => {
  const bars: BarBox[] = [];
  for (const match of svg.matchAll(/<rect\b[^>]*>/gi)) {
    const tag = match[0];
    const label = attr(tag, 'data-x');
    if (label == null) continue;
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    const w = numAttr(tag, 'width');
    const h = numAttr(tag, 'height');
    if (x == null || y == null || w == null || h == null || !(w > 0) || !(h > 0)) continue;
    bars.push({ label, x, y, w, h });
  }
  return bars;
};

const intersect = (text: TextBox, bar: BarBox): boolean =>
  text.x < bar.x + bar.w && text.x + text.w > bar.x && text.y < bar.y + bar.h && text.y + text.h > bar.y;

/**
 * 数据柱盖住 y 轴刻度的校验。不是数据图、认不出绘图区、柱底不齐时返回空数组。
 */
export const findBarAxisOverlapIssues = (rawSvg: string): BarAxisOverlapIssue[] => {
  const body = stripDefinitions(rawSvg);
  const rootTag = /<svg\b[^>]*>/i.exec(body)?.[0] ?? '';
  const kind = attr(rootTag, 'data-chart')?.toLowerCase();
  const hasBars = /\sdata-x\s*=/.test(body);
  if (!hasBars) return [];
  if (kind != null && kind !== 'bar' && kind !== 'line') return [];
  if (/<(?:g|rect|circle)\b[^>]*\stransform\s*=\s*"[^"]*(?:translate|scale|matrix)/i.test(body)) return [];

  const plot = resolvePlot(body);
  if (!plot) return [];
  const bars = parseVerticalBars(body);
  if (bars.length === 0) return [];
  // 横向条形图：柱左边对齐同一条竖线，柱身天然横跨轴左侧，不按这里判。
  if (bars.every(bar => Math.abs(bar.x - bars[0].x) <= 1.5)) return [];

  const covered: Array<{ label: string; text: string }> = [];
  const seen = new Set<string>();
  for (const text of parseTextBoxes(body, plot.x0)) {
    if (!TICK_TEXT_RE.test(text.content)) continue;
    const bar = bars.find(candidate => intersect(text, candidate));
    if (!bar) continue;
    const key = `${bar.label}\u0000${text.content}`;
    if (seen.has(key)) continue;
    seen.add(key);
    covered.push({ label: bar.label, text: text.content });
  }
  if (covered.length === 0) return [];
  const listed = covered.slice(0, 3)
    .map(item => `柱「${item.label}」盖住刻度「${item.text}」`)
    .join('、');
  return [{
    kind: 'data-bar-over-axis-label',
    description: `${listed}${covered.length > 3 ? ` 等 ${covered.length} 处` : ''}：柱子伸到 y 轴（x=${round(plot.x0)}）`
      + '左边，压住了刻度文字，读数看不出来。所有类目在绘图区内等距排开（首个类目的柱也不得越过 y 轴），'
      + '柱宽不超过类目间距的 80%；强调某根柱只换填充色，不要挪它的 x。',
    severe: true,
  }];
};
