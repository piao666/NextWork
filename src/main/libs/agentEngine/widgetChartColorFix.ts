import { CanvasChartPalette, canvasMixColor } from '../../../shared/canvas/constants';
import { parseDisplayNumber } from './widgetBarScaleFix';

/**
 * 出图后程序统一数据图配色（2026-11-24）。
 *
 * 现场：
 *   - 柱状图改饼图（会话 aec4bc43）：A、C 两段都是 `--accent-fill`——模型沿用了上一张柱状图
 *     「最大值用主色」，C 又恰好与 A 首尾相邻，环上两段蓝连成一片；
 *   - 测试包 Q1–Q4 柱状图：四根柱里混进一根灰色，哪套配色方案都对不上。
 * 颜色完全靠模型自选、几何校验也不查颜色。配色是纯规则（按 data-* 标注就能算出来），
 * 与柱高校正（widgetBarScaleFix）一样由程序直接改，不再让模型重画。
 *
 * 规则（数值见 shared/canvas/constants 的 CanvasChartPalette，与常驻提示词同源）：
 *   - 饼图 / 环形图（`data-chart="pie"`）：带 data-x 的段按出现顺序取
 *     `--accent-fill` → `--ok` → `--warn` → `--danger` → `--muted`，超过一轮取 55% 浅色；
 *   - 柱状图（`data-chart="bar"`）柱有多个 `data-series`：按系列首次出现的顺序取同一色序；
 *   - 单序列柱状图：最大值（并列都算）用 80% 主色，其余 60% 中间色；柱不加描边
 *     （深色描边让柱子显得发黑，和深色文字分不开）。
 *     2026-11-30（春节旅游 Top10，data-y 写「第N名」）：说明书「强调：X」点名了类目时强调色只给 X；
 *     data-y 是名次而说明书没点名时不改单序列配色（「第10名」不是最大值）。
 *   - 柱线组合图：柱按上面两条，折线系列接着柱后面的色序（见 fixBar）。
 *   - 图例色块：色块右侧同一行的文字含某个类目 / 系列名时，跟着改成同色；对不上的不动。
 * 纯折线图（没有数据柱）不改。没有 data-* 标注的图原样返回。
 */
export type ChartColorFixResult = {
  code: string;
  /** 颜色被改动的元素个数（数据元素 + 图例色块）。 */
  fixed: number;
};

const LEGEND_SWATCH_MAX_PX = 16;
/** 图例文字左边界距色块右边界的最大距离。 */
const LEGEND_TEXT_MAX_GAP_PX = 40;
/** 图例文字与色块中心的最大垂直偏差（基线写法与 central 写法都要覆盖）。 */
const LEGEND_TEXT_MAX_DY_PX = 12;

type Paint = 'fill' | 'stroke';

type Shape = { tag: string; start: number; end: number };

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const numAttr = (tag: string, name: string): number | null => {
  const raw = attr(tag, name);
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normalizePaint = (value: string | null | undefined): string =>
  (value ?? '').replace(/\s+/g, '').toLowerCase();

/** 元素当前的 fill / stroke：style 声明优先，其次属性。 */
const currentPaint = (tag: string, prop: Paint): string | null => {
  const style = attr(tag, 'style') ?? '';
  const fromStyle = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i').exec(style)?.[1];
  return fromStyle?.trim() ?? attr(tag, prop);
};

const paintMatches = (tag: string, prop: Paint, wanted: string): boolean => {
  const current = currentPaint(tag, prop);
  if (prop === 'stroke' && wanted === 'none' && current == null) return true;
  return normalizePaint(current) === normalizePaint(wanted);
};

/**
 * 把元素的 fill / stroke 统一写进 style 末尾（style 优先级高于属性，属性一并删掉）。
 * 颜色本来就对的元素原样返回，不计入改动。
 */
const setPaint = (tag: string, paints: Partial<Record<Paint, string>>): string => {
  const entries = Object.entries(paints) as Array<[Paint, string]>;
  if (entries.every(([prop, value]) => paintMatches(tag, prop, value))) return tag;
  let next = tag;
  const decls: string[] = [];
  for (const [prop, value] of entries) {
    next = next.replace(new RegExp(`\\s${prop}\\s*=\\s*"[^"]*"`, 'gi'), '');
    decls.push(`${prop}:${value}`);
  }
  const styleRe = /\sstyle\s*=\s*"([^"]*)"/i;
  const style = styleRe.exec(next);
  const props = entries.map(([prop]) => escapeRe(prop)).join('|');
  if (style) {
    const kept = style[1].split(';').map(part => part.trim())
      .filter(part => part && !new RegExp(`^(?:${props})\\s*:`, 'i').test(part));
    return next.replace(styleRe, () => ` style="${[...kept, ...decls].join(';')}"`);
  }
  return next.replace(/\s*(\/?)>$/, ` style="${decls.join(';')}"$1>`);
};

const findShapes = (svg: string, tagName: string): Shape[] => {
  const shapes: Shape[] = [];
  for (const match of svg.matchAll(new RegExp(`<${tagName}\\b[^>]*>`, 'gi'))) {
    shapes.push({ tag: match[0], start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  return shapes;
};

const seriesColor = (index: number): string => {
  const palette = CanvasChartPalette.Series;
  const token = palette[index % palette.length];
  return index < palette.length ? `var(${token})` : canvasMixColor(token, CanvasChartPalette.RepeatMixPct);
};

type LegendText = { x: number; y: number; content: string };

const parseTexts = (svg: string): LegendText[] => {
  const texts: LegendText[] = [];
  for (const match of svg.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/gi)) {
    const x = numAttr(match[1] ?? '', 'x');
    const y = numAttr(match[1] ?? '', 'y');
    const content = (match[2] ?? '').trim();
    if (x != null && y != null && content) texts.push({ x, y, content });
  }
  return texts;
};

/** 图例色块的几何：小矩形或小圆点，且不是数据元素。 */
const swatchBox = (tag: string): { right: number; cy: number } | null => {
  if (/\bdata-(?:x|y|pct)\s*=/.test(tag)) return null;
  if (/^<rect\b/i.test(tag)) {
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    const w = numAttr(tag, 'width');
    const h = numAttr(tag, 'height');
    if (x == null || y == null || w == null || h == null) return null;
    if (w <= 0 || h <= 0 || w > LEGEND_SWATCH_MAX_PX || h > LEGEND_SWATCH_MAX_PX) return null;
    return { right: x + w, cy: y + h / 2 };
  }
  const cx = numAttr(tag, 'cx');
  const cy = numAttr(tag, 'cy');
  const r = numAttr(tag, 'r');
  if (cx == null || cy == null || r == null || r <= 0 || r * 2 > LEGEND_SWATCH_MAX_PX) return null;
  return { right: cx + r, cy };
};

/** 文字里出现的最长的那个名字；两个名字一样长都出现视为对不上。 */
const matchName = (content: string, names: string[]): string | null => {
  const hits = names.filter(name => name && content.includes(name)).sort((a, b) => b.length - a.length);
  if (hits.length === 0) return null;
  if (hits.length > 1 && hits[0].length === hits[1].length) return null;
  return hits[0];
};

/** 折线图例的短横线：水平、不超过 24px、不是数据元素。 */
const LEGEND_LINE_MAX_PX = 24;
const legendLineBox = (tag: string): { right: number; cy: number } | null => {
  if (/\bdata-(?:x|y|pct)\s*=/.test(tag)) return null;
  const x1 = numAttr(tag, 'x1');
  const y1 = numAttr(tag, 'y1');
  const x2 = numAttr(tag, 'x2');
  const y2 = numAttr(tag, 'y2');
  if (x1 == null || y1 == null || x2 == null || y2 == null) return null;
  if (Math.abs(y1 - y2) > 0.5 || Math.abs(x2 - x1) > LEGEND_LINE_MAX_PX || x1 === x2) return null;
  return { right: Math.max(x1, x2), cy: y1 };
};

/**
 * 按色块右侧同一行的图例文字，把色块改成对应名字的颜色：
 * 实心块 / 圆点用 fill，折线图例的短横线用 stroke。
 */
const legendEdits = (svg: string, colorByName: Map<string, string>): Map<Shape, string> => {
  const edits = new Map<Shape, string>();
  if (colorByName.size === 0) return edits;
  const texts = parseTexts(svg);
  const names = [...colorByName.keys()];
  const candidates: Array<{ shape: Shape; paint: Paint; box: { right: number; cy: number } | null }> = [
    ...[...findShapes(svg, 'rect'), ...findShapes(svg, 'circle')]
      .map(shape => ({ shape, paint: 'fill' as const, box: swatchBox(shape.tag) })),
    ...findShapes(svg, 'line').map(shape => ({ shape, paint: 'stroke' as const, box: legendLineBox(shape.tag) })),
  ];
  for (const { shape, paint, box } of candidates) {
    if (!box) continue;
    const label = texts
      .filter(text => text.x >= box.right && text.x - box.right <= LEGEND_TEXT_MAX_GAP_PX
        && Math.abs(text.y - box.cy) <= LEGEND_TEXT_MAX_DY_PX)
      .sort((a, b) => (a.x - box.right) - (b.x - box.right))[0];
    const name = label ? matchName(label.content, names) : null;
    const color = name ? colorByName.get(name) : undefined;
    if (!color) continue;
    edits.set(shape, setPaint(shape.tag, paint === 'fill' ? { fill: color } : { stroke: color }));
  }
  return edits;
};

/** 折线（polyline / 只含绝对 M/L 的 path）的顶点；认不出的写法返回 null。 */
const lineVertices = (shape: Shape): Array<[number, number]> | null => {
  if (/\bdata-(?:x|y)\s*=/.test(shape.tag)) return null;
  const raw = /^<polyline\b/i.test(shape.tag) ? attr(shape.tag, 'points') : attr(shape.tag, 'd');
  if (!raw) return null;
  if (/^<path\b/i.test(shape.tag) && !/^[\sML\d.,\-eE]+$/.test(raw)) return null;
  const numbers = (raw.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) ?? []).map(Number);
  if (numbers.length < 4 || numbers.length % 2 !== 0) return null;
  const points: Array<[number, number]> = [];
  for (let i = 0; i < numbers.length; i += 2) points.push([numbers[i], numbers[i + 1]]);
  return points;
};

/** 把串起某个系列数据点的折线描边改成该系列颜色（多数顶点落在这些点上才算）。 */
const seriesLineEdits = (svg: string, points: Shape[], color: string): Map<Shape, string> => {
  const edits = new Map<Shape, string>();
  const centers = points
    .map(point => [numAttr(point.tag, 'cx'), numAttr(point.tag, 'cy')] as const)
    .filter((c): c is readonly [number, number] => c[0] != null && c[1] != null);
  for (const shape of [...findShapes(svg, 'polyline'), ...findShapes(svg, 'path')]) {
    const vertices = lineVertices(shape);
    if (!vertices) continue;
    const hits = vertices.filter(([x, y]) => centers.some(([cx, cy]) => Math.abs(cx - x) < 1 && Math.abs(cy - y) < 1)).length;
    if (hits >= 2 && hits * 2 >= vertices.length) edits.set(shape, setPaint(shape.tag, { stroke: color }));
  }
  return edits;
};

const seriesOrder = (shapes: Shape[]): string[] => {
  const order: string[] = [];
  for (const shape of shapes) {
    const series = attr(shape.tag, 'data-series') ?? '';
    if (!order.includes(series)) order.push(series);
  }
  return order;
};

/**
 * `data-y` 是名次 / 序号而不是量值（「第3名」「No.2」「TOP1」「#4」）。按最大值取强调色时，
 * 「第10名」会被当成最大值（2026-11-30 春节旅游 Top10：说明书「强调：北京，第1名」，
 * 程序把武汉染成了深色）。
 */
const ORDINAL_VALUE_RE = /^\s*(?:第\s*\d+\s*(?:名|位|档|级)|(?:No\.?|TOP|#)\s*\d+)\s*$/i;

export const isOrdinalDisplayValue = (raw: string): boolean => ORDINAL_VALUE_RE.test(raw);

/**
 * 说明书里「强调：…」点名的类目：第一个出现在该行里的 data-x（按最长匹配，免得「北京」命中
 * 「北京市」时取错）。没写「强调」或点名的不是类目（如「强调：最大值」）返回 null。
 */
export const findBriefEmphasisLabel = (brief: string | undefined, labels: string[]): string | null => {
  if (!brief) return null;
  const line = /强调\s*[：:]\s*([^\n]+)/.exec(brief)?.[1];
  if (!line) return null;
  let best: { label: string; index: number } | null = null;
  for (const label of new Set(labels.map(l => l.trim()).filter(Boolean))) {
    const index = line.indexOf(label);
    if (index < 0) continue;
    if (!best || index < best.index || (index === best.index && label.length > best.label.length)) {
      best = { label, index };
    }
  }
  return best?.label ?? null;
};

/**
 * 单序列柱：强调色给谁。
 *   - 说明书「强调：X」点名了某个类目 → 只给 X（以说明书为准，不再按数值猜）；
 *   - 否则 data-y 是量值 → 最大值（并列都算）；
 *   - data-y 是名次（第N名）且说明书没点名 → 不判断强调，返回 null，原样保留模型的配色。
 * 其余 45% 浅色。data-y 解析不出时返回 null。
 */
const singleSeriesBarColors = (bars: Shape[], brief?: string): { colors: string[]; soft: string } | null => {
  const raws = bars.map(bar => attr(bar.tag, 'data-y') ?? '');
  const labels = bars.map(bar => (attr(bar.tag, 'data-x') ?? '').trim());
  const [token] = CanvasChartPalette.Series;
  const strong = canvasMixColor(token, CanvasChartPalette.BarEmphasisMixPct);
  const soft = canvasMixColor(token, CanvasChartPalette.BarBaseMixPct);
  const emphasis = findBriefEmphasisLabel(brief, labels);
  if (emphasis) return { colors: labels.map(label => (label === emphasis ? strong : soft)), soft };
  if (raws.some(isOrdinalDisplayValue)) return null;
  const values = raws.map(raw => parseDisplayNumber(raw));
  if (values.some(value => value == null)) return null;
  const max = Math.max(...(values as number[]));
  return { colors: values.map(value => (value === max ? strong : soft)), soft };
};

const applyEdits = (svg: string, edits: Map<Shape, string>): { svg: string; fixed: number } => {
  const ordered = [...edits.entries()].sort((a, b) => b[0].start - a[0].start);
  let next = svg;
  let fixed = 0;
  for (const [shape, tag] of ordered) {
    if (tag === shape.tag) continue;
    next = next.slice(0, shape.start) + tag + next.slice(shape.end);
    fixed += 1;
  }
  return { svg: next, fixed };
};

const fixPie = (svg: string): Map<Shape, string> => {
  const edits = new Map<Shape, string>();
  const segments = findShapes(svg, 'circle')
    .filter(shape => /\bdata-x\s*=/.test(shape.tag) && /stroke-dasharray/i.test(shape.tag));
  if (segments.length < 2) return edits;
  const colorByName = new Map<string, string>();
  segments.forEach((segment, index) => {
    const color = seriesColor(index);
    edits.set(segment, setPaint(segment.tag, { stroke: color }));
    const name = attr(segment.tag, 'data-x');
    if (name) colorByName.set(name, color);
  });
  for (const [shape, tag] of legendEdits(svg, colorByName)) {
    if (!edits.has(shape)) edits.set(shape, tag);
  }
  return edits;
};

/**
 * 柱状图 / 柱线组合图。
 *
 * 2026-11-25 双轴图现场（客单价柱 + 订单量折线）：柱写了 `data-series="客单价"`，旧逻辑一看到
 * data-series 就当多序列柱，给第 1 个系列实色 `--accent-fill`；折线也是 `--accent-fill`，柱和线
 * 同一种蓝，且违反「柱不用实色主色」。现在按「柱有几个系列」判断：
 *   - 柱只有一个系列（含没写 data-series）：按单序列规则 80% / 45% 主色；
 *   - 柱有多个系列：按色序每个系列一色；
 *   - 有折线数据点时，折线系列接着柱后面的色序取色（单序列柱之后是 `--ok`），
 *     数据点 fill、串起这些点的折线描边、图例色块 / 短横线一起改。
 */
const fixBar = (svg: string, brief?: string): Map<Shape, string> => {
  const edits = new Map<Shape, string>();
  const bars = findShapes(svg, 'rect').filter(shape => /\bdata-x\s*=/.test(shape.tag));
  const points = findShapes(svg, 'circle')
    .filter(shape => /\bdata-x\s*=/.test(shape.tag) && !/stroke-dasharray/i.test(shape.tag));
  if (bars.length === 0) return edits;
  const colorByName = new Map<string, string>();
  const barSeries = seriesOrder(bars);
  if (barSeries.length > 1) {
    for (const bar of bars) {
      const series = attr(bar.tag, 'data-series') ?? '';
      const color = seriesColor(barSeries.indexOf(series));
      edits.set(bar, setPaint(bar.tag, { fill: color, stroke: 'none' }));
      if (series) colorByName.set(series, color);
    }
  } else {
    const single = singleSeriesBarColors(bars, brief);
    if (!single) return edits;
    bars.forEach((bar, index) => {
      edits.set(bar, setPaint(bar.tag, { fill: single.colors[index], stroke: 'none' }));
      const name = attr(bar.tag, 'data-x');
      if (name) colorByName.set(name, single.colors[index]);
    });
    // 组合图里柱系列的图例色块取浅色（与多数柱一致）。
    if (barSeries[0]) colorByName.set(barSeries[0], single.soft);
  }
  const lineSeries = seriesOrder(points).filter(series => !barSeries.includes(series) || series === '');
  lineSeries.forEach((series, index) => {
    const color = seriesColor(barSeries.length + index);
    const own = points.filter(point => (attr(point.tag, 'data-series') ?? '') === series);
    for (const point of own) edits.set(point, setPaint(point.tag, { fill: color }));
    for (const [shape, tag] of seriesLineEdits(svg, own, color)) edits.set(shape, tag);
    if (series) colorByName.set(series, color);
  });
  for (const [shape, tag] of legendEdits(svg, colorByName)) {
    if (!edits.has(shape)) edits.set(shape, tag);
  }
  return edits;
};

/** 元素是不是已经由出图模型指定过颜色（fill / stroke 之一是具体色值）。 */
const hasExplicitPaint = (tag: string): boolean => {
  const isColor = (value: string | null): boolean => {
    const normalized = normalizePaint(value);
    return normalized !== ''
      && normalized !== 'none'
      && normalized !== 'transparent'
      && normalized !== 'inherit'
      && normalized !== 'currentcolor';
  };
  return isColor(currentPaint(tag, 'fill')) || isColor(currentPaint(tag, 'stroke'));
};

/**
 * 饼图是否出现「相邻段同色」（含首尾相接）—— `_core.md` 与 `chart.md` 都明确禁止。
 *
 * 2026-12-03：配色默认改为「只补缺失」后，模型自己写的颜色不再被覆盖。但相邻同色不是
 * 配色偏好而是硬错误：同色两段在环上连成一片，读不出边界。这类结构错误仍按色序重排。
 */
const pieHasAdjacentSameColor = (svg: string): boolean => {
  const segments = findShapes(svg, 'circle')
    .filter(shape => /\bdata-x\s*=/.test(shape.tag) && /stroke-dasharray/i.test(shape.tag));
  if (segments.length < 2) return false;
  const colors = segments.map(shape => normalizePaint(currentPaint(shape.tag, 'stroke')));
  if (colors.some(color => !color || color === 'none' || color === 'transparent')) return false;
  return colors.some((color, index) => color === colors[(index + 1) % colors.length]);
};

const fixChartSvg = (
  svg: string,
  brief?: string,
  options?: { onlyMissing?: boolean },
): { svg: string; fixed: number } => {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const kind = (attr(root, 'data-chart') ?? '').toLowerCase();
  let edits: Map<Shape, string>;
  if (kind === 'pie') edits = fixPie(svg);
  // 柱线组合图有时根上标 line（2026-11-25 现场第一版），有数据柱就按柱状 / 组合图处理。
  else if (kind === 'bar' || kind === 'line') edits = fixBar(svg, brief);
  else return { svg, fixed: 0 };
  // 2026-12-03：只补缺失（WorkBuddy 链路）。模型按 _core.md 的色卡自己选色写进代码时，
  // 程序不再覆盖 —— 覆盖会把模型按规范画对的配色抹回默认色，也就是诊断包 79739252
  // 「用户要深色、程序改回浅色」的机制。没有写颜色的元素仍然按规范补齐。
  if (options?.onlyMissing) {
    // 饼图相邻同色是硬错误，即使模型写了颜色也重排（见 pieHasAdjacentSameColor）。
    if (kind === 'pie' && pieHasAdjacentSameColor(svg)) return applyEdits(svg, edits);
    edits = new Map([...edits].filter(([shape]) => !hasExplicitPaint(shape.tag)));
  }
  return applyEdits(svg, edits);
};

/**
 * @param brief 出图说明书：单序列柱状图的强调色优先给「强调：X」点名的类目。
 * @param options.onlyMissing 只给没写颜色的元素补色，不覆盖模型已写的配色（默认 false = 旧行为）。
 */
export const fixWidgetChartColors = (
  widgetCode: string,
  brief?: string,
  options?: { onlyMissing?: boolean },
): ChartColorFixResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixChartSvg(svg, brief, options);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};

/** 数据元素在图里的身份：类目 + 系列（没写系列视为空）。 */
const dataKey = (tag: string): string | null => {
  const x = attr(tag, 'data-x');
  return x == null ? null : `${x.trim()}\u0000${(attr(tag, 'data-series') ?? '').trim()}`;
};

/** 数据元素靠哪种画法上色：饼图环段（带 dasharray 的圆）用描边，其余用填充。 */
const dataPaintProp = (shape: Shape): Paint =>
  (/^<circle\b/i.test(shape.tag) && /stroke-dasharray/i.test(shape.tag) ? 'stroke' : 'fill');

const dataShapes = (svg: string): Shape[] =>
  ['rect', 'circle', 'path']
    .flatMap(tagName => findShapes(svg, tagName))
    .filter(shape => /\bdata-x\s*=/.test(shape.tag));

/**
 * 把上一版里用户点名定下的数据元素颜色按 `data-x`（+ `data-series`）原样带到新一版
 * （2026-11-25 现场：「柱子颜色改深一点」之后「把 B 改成 95」，出图模型按默认 80% / 45%
 * 配色重画，加深的颜色丢了——说明书没提颜色、设计规范又写死了默认配色，光靠提示词留不住）。
 *
 * 只在两版图型（`data-chart`）相同时搬；新一版里上一版没有的类目（新增的柱）不动。
 */
export const carryOverChartColors = (previousCode: string, widgetCode: string): ChartColorFixResult => {
  const prevSvg = /<svg\b[\s\S]*?<\/svg>/i.exec(previousCode)?.[0];
  if (!prevSvg) return { code: widgetCode, fixed: 0 };
  const kindOf = (svg: string) => (attr(/<svg\b[^>]*>/i.exec(svg)?.[0] ?? '', 'data-chart') ?? '').toLowerCase();
  const prevKind = kindOf(prevSvg);
  const colorByKey = new Map<string, { prop: Paint; color: string }>();
  for (const shape of dataShapes(prevSvg)) {
    const key = dataKey(shape.tag);
    const prop = dataPaintProp(shape);
    const color = currentPaint(shape.tag, prop);
    if (key && color && normalizePaint(color) !== 'none' && !colorByKey.has(key)) colorByKey.set(key, { prop, color: color.trim() });
  }
  if (colorByKey.size === 0) return { code: widgetCode, fixed: 0 };
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    if (kindOf(svg) !== prevKind) return svg;
    const edits = new Map<Shape, string>();
    for (const shape of dataShapes(svg)) {
      const key = dataKey(shape.tag);
      const carried = key ? colorByKey.get(key) : undefined;
      if (!carried || carried.prop !== dataPaintProp(shape)) continue;
      edits.set(shape, setPaint(shape.tag, { [carried.prop]: carried.color }));
    }
    const result = applyEdits(svg, edits);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
