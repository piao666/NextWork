import { canvasAlphaColor, CanvasRadarPalette } from '../../../shared/canvas/constants';
import { fixWidgetRadarGrid } from './widgetRadarGridFix';

/**
 * 出图后程序修正雷达图（2026-11-30 新增）。
 *
 * 现场（诊断包 bd352e19「PDF 工具对比雷达图」，4 款工具 × 4 维度）：
 *   1. 系列多边形填充写成 `color-mix(in srgb, #22c55e 12%, var(--card))`——与卡片底色混出来是
 *      不透明的浅色，12% 几乎全白；雷达图多边形必然互相重叠，后画的把先画的整块盖住，
 *      Smallpdf（每维都比 Foxit 低）整块藏在蓝色下面只剩几个点；
 *   2. 最后一版绿色多边形画的是 Adobe 的数据、红色画的是 Foxit 的数据，与蓝色（Foxit）坐标完全
 *      重合被盖住，WPS 的数据根本没画——图例与图形对不上，读者看到「WPS 综合最强」。
 * 颜色和点位都是能从说明书 + 图例直接算出来的东西，与柱高校正一样由程序改，不再让模型重画。
 *
 * 修正（任何一步认不准就跳过那一步，不硬改）：
 *   - 填充：系列多边形一律改成 `color-mix(in srgb, <描边色> N%, transparent)`（真半透明），
 *     描边最粗的那一个算强调系列用更高一档（数值见 CanvasRadarPalette）；去掉 fill-opacity。
 *   - 数据：按图例（色块 → 系列名）+ 说明书（系列名 → 各维度分值）+ 轴标签（维度名 → 辐条方向）
 *     核对每个系列的顶点，偏离的按「半径 = 分值 × k」重写，漏画的系列补上多边形与数据点；
 *     k 取说明书写的满分（「0 到 10」「满分 10」「10 分制」），没写时用各多边形拟合。
 *     图上有按系列着色的数值标签时不改数据（标签会和新点位对不上）。
 *   - 画序：面积大的先画、小的后画，强调填充系列最后画，无填充基准线在所有填充之上。
 *
 * 认雷达图：根 `data-chart="radar"`；或至少一个不填色的正多边形网格 + 至少两个系列多边形（含无填充基准线），
 * 顶点都落在网格的辐条上（同中心）。有 transform 时只改填充（坐标系不一致，不重排、不改数据）。
 */
export type RadarFixResult = {
  code: string;
  /** 被改动的元素个数（多边形填充 / 点位 / 画序、数据点、补画的元素）。 */
  fixed: number;
  /** 按说明书重写或补画的系列个数。 */
  dataFixed: number;
};

export type RadarFixOptions = {
  /** 用户本轮点名要改颜色时保留出图模型画的填充，只修数据与画序。 */
  keepFill?: boolean;
};

type Pt = { x: number; y: number };
type Tag = { tag: string; start: number; end: number };
type Poly = Tag & { points: Pt[] };
type Geometry = { center: Pt; radius: number; angles: number[] };

/** 网格多边形各顶点到中心的半径最大 / 最小比不超过它才算正多边形。 */
const REGULAR_RATIO_MAX = 1.04;
/** 顶点方向与辐条方向的最大夹角（度）。 */
const SPOKE_ANGLE_TOL_DEG = 4;
/** 轴标签方向与辐条方向的最大夹角（度）。 */
const LABEL_ANGLE_TOL_DEG = 25;
/** 图例文字左边界距色块右边界的最大距离。 */
const LEGEND_TEXT_MAX_GAP_PX = 40;
/** 图例文字与色块中心的最大垂直偏差。 */
const LEGEND_TEXT_MAX_DY_PX = 12;
const LEGEND_SWATCH_MAX_PX = 16;
/** 数据点圆心离多边形顶点在这个距离内才算这个顶点的数据点。 */
const DOT_VERTEX_TOL_PX = 2;

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const numAttr = (tag: string, name: string): number | null => {
  const value = Number.parseFloat(attr(tag, name) ?? '');
  return Number.isFinite(value) ? value : null;
};

const styleProp = (tag: string, prop: string): string | null =>
  new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i').exec(attr(tag, 'style') ?? '')?.[1]?.trim() ?? null;

/** 元素自己的 fill / stroke 等：style 声明优先，其次属性；继承来的不算。 */
const ownProp = (tag: string, prop: string): string | null => styleProp(tag, prop) ?? attr(tag, prop);

const isNonePaint = (value: string | null): boolean => value == null || /^(?:none|transparent)$/i.test(value.trim());

const normColor = (value: string | null | undefined): string => (value ?? '').replace(/\s+/g, '').toLowerCase();

const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const fmt = (value: number): string => String(Math.round(value * 10) / 10);

const parsePoints = (raw: string | null): Pt[] | null => {
  const nums = (raw ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (nums.length < 6 || nums.length % 2 !== 0 || !nums.every(Number.isFinite)) return null;
  const out: Pt[] = [];
  for (let i = 0; i < nums.length; i += 2) out.push({ x: nums[i], y: nums[i + 1] });
  return out;
};

const formatPoints = (points: Pt[]): string => points.map(p => `${fmt(p.x)},${fmt(p.y)}`).join(' ');

const polygonArea = (points: Pt[]): number => {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
};

const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);

const angleOf = (center: Pt, p: Pt): number => Math.atan2(p.y - center.y, p.x - center.x) * 180 / Math.PI;

const angleDiff = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

const findTags = (svg: string, name: string): Tag[] =>
  [...svg.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))]
    .map(match => ({ tag: match[0], start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }));

/**
 * 把若干样式声明写进 style 末尾（style 优先级高于属性，同名属性一并删掉）；
 * `remove` 里的属性 / 声明直接去掉。
 */
const setStyle = (tag: string, decls: Record<string, string>, remove: string[] = []): string => {
  const props = [...Object.keys(decls), ...remove];
  let next = tag;
  for (const prop of props) next = next.replace(new RegExp(`\\s${escapeRe(prop)}\\s*=\\s*"[^"]*"`, 'gi'), '');
  const added = Object.entries(decls).map(([prop, value]) => `${prop}:${value}`);
  const styleRe = /\sstyle\s*=\s*"([^"]*)"/i;
  const style = styleRe.exec(next);
  const propRe = new RegExp(`^(?:${props.map(escapeRe).join('|')})\\s*:`, 'i');
  if (style) {
    const kept = style[1].split(';').map(part => part.trim()).filter(part => part && !propRe.test(part));
    const merged = [...kept, ...added];
    return merged.length > 0
      ? next.replace(styleRe, () => ` style="${merged.join(';')}"`)
      : next.replace(styleRe, '');
  }
  return added.length > 0 ? next.replace(/\s*(\/?)>$/, ` style="${added.join(';')}"$1>`) : next;
};

const setAttr = (tag: string, name: string, value: string): string => {
  const re = new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i');
  return re.test(tag) ? tag.replace(re, `$1${value}$2`) : tag.replace(/\s*(\/?)>$/, ` ${name}="${value}"$1>`);
};

const strokeWidthOf = (tag: string): number => {
  const value = Number.parseFloat(ownProp(tag, 'stroke-width') ?? '');
  return Number.isFinite(value) ? value : 1;
};

/** 网格：不填色的正多边形里半径最大的那个，给出中心、外圈半径与辐条方向。 */
const radarGeometry = (grids: Poly[], series: Poly[]): Geometry | null => {
  let best: Geometry | null = null;
  for (const grid of grids) {
    const n = grid.points.length;
    const center = {
      x: grid.points.reduce((sum, p) => sum + p.x, 0) / n,
      y: grid.points.reduce((sum, p) => sum + p.y, 0) / n,
    };
    const radii = grid.points.map(p => dist(p, center));
    const min = Math.min(...radii);
    const max = Math.max(...radii);
    if (min < 5 || max / min > REGULAR_RATIO_MAX) continue;
    if (best && max <= best.radius) continue;
    best = { center, radius: max, angles: grid.points.map(p => angleOf(center, p)) };
  }
  if (!best) return null;
  const geometry = best;
  // 系列顶点数与辐条数相同，且每个顶点都在某条辐条上、不超出外圈太多。
  const onSpokes = series.every(poly => poly.points.length === geometry.angles.length && poly.points.every((p) => {
    const r = dist(p, geometry.center);
    if (r > geometry.radius * 1.08) return false;
    return r < 1 || geometry.angles.some(a => angleDiff(a, angleOf(geometry.center, p)) <= SPOKE_ANGLE_TOL_DEG);
  }));
  return onSpokes ? geometry : null;
};

/** 每条辐条上的顶点半径（按辐条顺序）；认不出返回 null。 */
const radiiBySpoke = (poly: Poly, geometry: Geometry): { radii: number[]; vertexOfSpoke: number[] } | null => {
  const n = geometry.angles.length;
  const vertexOfSpoke = new Array<number>(n).fill(-1);
  const atCenter: number[] = [];
  poly.points.forEach((p, index) => {
    if (dist(p, geometry.center) < 1) {
      atCenter.push(index);
      return;
    }
    const angle = angleOf(geometry.center, p);
    const spoke = geometry.angles.findIndex(a => angleDiff(a, angle) <= SPOKE_ANGLE_TOL_DEG);
    if (spoke >= 0 && vertexOfSpoke[spoke] < 0) vertexOfSpoke[spoke] = index;
  });
  const missing = vertexOfSpoke.map((v, i) => (v < 0 ? i : -1)).filter(i => i >= 0);
  if (missing.length !== atCenter.length) return null;
  missing.forEach((spoke, i) => { vertexOfSpoke[spoke] = atCenter[i]; });
  return { radii: vertexOfSpoke.map(v => dist(poly.points[v], geometry.center)), vertexOfSpoke };
};

type TextItem = { x: number; y: number; content: string; tag: string };

const parseTexts = (svg: string): TextItem[] => {
  const texts: TextItem[] = [];
  for (const match of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const tag = `<text${match[1] ?? ''}>`;
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    const content = (match[2] ?? '').replace(/<[^>]*>/g, '').trim();
    if (x != null && y != null && content) texts.push({ x, y, content, tag });
  }
  return texts;
};

const textWidth = (content: string, fontSize: number): number =>
  [...content].reduce((sum, ch) => sum + (/[\x20-\x7e]/.test(ch) ? fontSize * 0.6 : fontSize), 0);

/** 文字的视觉中心（按 text-anchor 估算宽度）。 */
const textCenter = (text: TextItem): Pt => {
  const fontSize = Number.parseFloat(ownProp(text.tag, 'font-size') ?? '') || 13;
  const width = textWidth(text.content, fontSize);
  const anchor = (ownProp(text.tag, 'text-anchor') ?? 'start').toLowerCase();
  const x = anchor === 'middle' ? text.x : anchor === 'end' ? text.x - width / 2 : text.x + width / 2;
  return { x, y: text.y };
};

const isNumericText = (content: string): boolean => /^[-+]?\d+(?:\.\d+)?%?$/.test(content);

/** 每条辐条外侧的轴标签（维度名）；有一条认不出返回 null。 */
const axisLabels = (texts: TextItem[], geometry: Geometry): string[] | null => {
  const labels = geometry.angles.map((angle) => {
    let best: { content: string; diff: number } | null = null;
    for (const text of texts) {
      if (isNumericText(text.content)) continue;
      const c = textCenter(text);
      const r = dist(c, geometry.center);
      if (r < geometry.radius * 0.9 || r > geometry.radius * 1.6 + 40) continue;
      const diff = angleDiff(angle, angleOf(geometry.center, c));
      if (diff > LABEL_ANGLE_TOL_DEG || (best && diff >= best.diff)) continue;
      best = { content: text.content, diff };
    }
    return best?.content ?? null;
  });
  return labels.every((label): label is string => label != null) ? labels : null;
};

type LegendEntry = { name: string; color: string };

/** 图例：小色块（rect）右侧同一行的文字。 */
const legendEntries = (svg: string, texts: TextItem[]): LegendEntry[] => {
  const entries: LegendEntry[] = [];
  for (const { tag } of findTags(svg, 'rect')) {
    const x = numAttr(tag, 'x');
    const y = numAttr(tag, 'y');
    const w = numAttr(tag, 'width');
    const h = numAttr(tag, 'height');
    const fill = ownProp(tag, 'fill');
    if (x == null || y == null || w == null || h == null || isNonePaint(fill)) continue;
    if (w > LEGEND_SWATCH_MAX_PX || h > LEGEND_SWATCH_MAX_PX) continue;
    const right = x + w;
    const cy = y + h / 2;
    const label = texts
      .filter(t => t.x >= right - 2 && t.x - right <= LEGEND_TEXT_MAX_GAP_PX && Math.abs(t.y - cy) <= LEGEND_TEXT_MAX_DY_PX)
      .sort((a, b) => a.x - b.x)[0];
    if (label && fill) entries.push({ name: label.content, color: fill });
  }
  return entries;
};

const DIM_VALUE_RE = /([一-鿿A-Za-z]+)\s*[:：=]?\s*(-?\d+(?:\.\d+)?)/g;

/** 说明书里某个系列在各轴上的分值（按辐条顺序）；找不全返回 null。 */
const briefValues = (brief: string, name: string, otherNames: string[], labels: string[]): number[] | null => {
  let from = 0;
  for (;;) {
    const index = brief.indexOf(name, from);
    if (index < 0) return null;
    from = index + name.length;
    let segment = brief.slice(from);
    const cut = [/[\n）)]/.exec(segment)?.index, ...otherNames.map(other => segment.indexOf(other))]
      .filter((i): i is number => i != null && i >= 0);
    if (cut.length > 0) segment = segment.slice(0, Math.min(...cut));
    const pairs = [...segment.matchAll(DIM_VALUE_RE)].map(match => ({ dim: match[1], value: Number(match[2]) }));
    const values = labels.map((label) => {
      const hit = pairs.find(pair => label.includes(pair.dim) || pair.dim.includes(label));
      return hit ? hit.value : null;
    });
    if (values.every((v): v is number => v != null)) return values;
  }
};

/** 说明书写明的满分（「0 到 10」「满分 10」「10 分制」）。 */
const briefMaxScore = (brief: string): number | null => {
  const match = /(?:^|[^\d.])0\s*(?:到|至|-|~|～|–|—)\s*(\d+(?:\.\d+)?)/.exec(brief)
    ?? /满分\s*(\d+(?:\.\d+)?)/.exec(brief)
    ?? /(\d+(?:\.\d+)?)\s*分制/.exec(brief);
  const value = match ? Number(match[1]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : null;
};

const cosine = (a: number[], b: number[]): number => {
  const dot = a.reduce((sum, v, i) => sum + v * b[i], 0);
  const na = Math.hypot(...a);
  const nb = Math.hypot(...b);
  return na === 0 || nb === 0 ? 0 : dot / (na * nb);
};

type Series = { name: string; color: string; values: number[] };

type DataPlan = {
  /** 多边形下标 → 新顶点（按辐条顺序）与旧顶点（按辐条顺序）。 */
  rewrite: Map<number, { next: Pt[]; old: Pt[] }>;
  /** 漏画的系列：颜色与顶点。 */
  added: Array<{ color: string; points: Pt[] }>;
};

const planData = (svg: string, series: Poly[], geometry: Geometry, brief: string): DataPlan | null => {
  const texts = parseTexts(svg);
  const labels = axisLabels(texts, geometry);
  if (!labels) return null;
  const legend = legendEntries(svg, texts);
  if (legend.length < 2) return null;
  const names = legend.map(entry => entry.name);
  const all: Series[] = [];
  for (const entry of legend) {
    const values = briefValues(brief, entry.name, names.filter(n => n !== entry.name && !entry.name.includes(n)), labels);
    if (!values) return null;
    all.push({ ...entry, values });
  }
  // 图上有按系列着色的数值标签：改了点位标签就对不上，不动数据。
  const seriesColors = new Set(series.map(poly => normColor(ownProp(poly.tag, 'stroke'))));
  if (texts.some(t => isNumericText(t.content) && seriesColors.has(normColor(ownProp(t.tag, 'fill'))))) return null;

  const measured = series.map(poly => radiiBySpoke(poly, geometry));
  const max = briefMaxScore(brief);
  let k: number;
  if (max != null) {
    k = geometry.radius / max;
  } else {
    // 没写满分：每个多边形按形状最像的系列拟合 k（多边形画错了系列也不影响比例）。
    let num = 0;
    let den = 0;
    measured.forEach((m) => {
      if (!m) return;
      const best = all.reduce((acc, s) => (cosine(m.radii, s.values) > cosine(m.radii, acc.values) ? s : acc), all[0]);
      num += m.radii.reduce((sum, r, i) => sum + r * best.values[i], 0);
      den += best.values.reduce((sum, v) => sum + v * v, 0);
    });
    if (den === 0) return null;
    k = num / den;
  }
  if (!(k > 0) || all.some(s => s.values.some(v => v < 0 || v * k > geometry.radius * 1.05))) return null;

  const tolerance = Math.max(3, geometry.radius * 0.03);
  const pointsOf = (values: number[]): Pt[] => values.map((v, i) => {
    const rad = geometry.angles[i] * Math.PI / 180;
    return { x: geometry.center.x + v * k * Math.cos(rad), y: geometry.center.y + v * k * Math.sin(rad) };
  });
  const plan: DataPlan = { rewrite: new Map(), added: [] };
  for (const s of all) {
    const matches = series
      .map((poly, index) => ({ poly, index }))
      .filter(({ poly }) => normColor(ownProp(poly.tag, 'stroke')) === normColor(s.color));
    if (matches.length > 1) return null;
    const next = pointsOf(s.values);
    if (matches.length === 0) {
      plan.added.push({ color: s.color, points: next });
      continue;
    }
    const { index } = matches[0];
    const m = measured[index];
    if (!m) return null;
    if (m.radii.every((r, i) => Math.abs(r - s.values[i] * k) <= tolerance)) continue;
    plan.rewrite.set(index, { next, old: m.vertexOfSpoke.map(v => series[index].points[v]) });
  }
  return plan;
};

type Edit = { start: number; end: number; text: string };

const fixSvg = (svg: string, brief: string, options: RadarFixOptions): { svg: string; fixed: number; dataFixed: number } => {
  const unchanged = { svg, fixed: 0, dataFixed: 0 };
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0];
  if (!root) return unchanged;
  const kind = (attr(root, 'data-chart') ?? '').trim().toLowerCase();
  // 出图模型偶尔把雷达图标成 line：宿主的悬浮会按折线图画直角准线（用户看到图上多出虚线）。
  // line 仍走下面的几何判定，认不出就原样返回；其他图型（pie / bar）直接跳过。
  if (kind && kind !== 'radar' && kind !== 'line') return unchanged;
  const polygons: Poly[] = findTags(svg, 'polygon')
    .map(tag => ({ ...tag, points: parsePoints(attr(tag.tag, 'points')) }))
    .filter((poly): poly is Poly => poly.points != null);
  // A stroke-only benchmark is a series, not a grid. Keep regular unfilled
  // polygons as grids; an irregular outline must still pass the spoke check.
  const grids = polygons.filter(poly => isNonePaint(ownProp(poly.tag, 'fill'))
    && radarGeometry([poly], []) != null);
  const series = polygons.filter(poly => !isNonePaint(ownProp(poly.tag, 'stroke'))
    && (!isNonePaint(ownProp(poly.tag, 'fill'))
      || (ownProp(poly.tag, 'fill') != null && !grids.includes(poly))));
  const hasTransform = /\btransform\s*=/i.test(svg);
  const geometry = radarGeometry(grids, series);
  if (kind !== 'radar' && series.length < 2) return unchanged;
  // 网格 / 系列各在不同坐标系（网格写在 translate 的 <g> 里）时对不上辐条：只要有 ≥2 个同心正多边形
  // 网格、系列多边形顶点数都与网格相同，也认作雷达图，但只改填充。
  const looseRadar = (): boolean => {
    const regular = grids.filter(grid => radarGeometry([grid], []) != null);
    const sides = regular[0]?.points.length;
    return regular.length >= 2 && regular.every(grid => grid.points.length === sides)
      && series.every(poly => poly.points.length === sides);
  };
  if (kind !== 'radar' && !geometry && !(hasTransform && looseRadar())) return unchanged;
  if (series.length === 0) return unchanged;

  const usable = hasTransform ? null : geometry;
  const plan = usable && brief ? planData(svg, series, usable, brief) : null;

  const widths = series.map(poly => strokeWidthOf(poly.tag));
  const maxWidth = Math.max(...widths);
  const emphasis = widths.filter(w => w === maxWidth).length === 1 ? widths.indexOf(maxWidth) : -1;
  const fillOf = (color: string, isEmphasis: boolean): string =>
    canvasAlphaColor(color, isEmphasis ? CanvasRadarPalette.EmphasisFillMixPct : CanvasRadarPalette.FillMixPct);

  type Entry = { tag: string; area: number; emphasis: boolean; outline: boolean; changed: boolean };
  const entries: Entry[] = series.map((poly, index) => {
    let tag = poly.tag;
    let points = poly.points;
    const rewrite = plan?.rewrite.get(index);
    if (rewrite) {
      points = rewrite.next;
      tag = setAttr(tag, 'points', formatPoints(points));
    }
    const outline = isNonePaint(ownProp(poly.tag, 'fill'));
    if (!options.keepFill && !outline) {
      const stroke = ownProp(poly.tag, 'stroke') ?? '';
      const wanted = fillOf(stroke, index === emphasis);
      const opacity = ownProp(tag, 'fill-opacity');
      if (normColor(ownProp(tag, 'fill')) !== normColor(wanted) || opacity != null) {
        tag = setStyle(tag, { fill: wanted }, ['fill-opacity']);
      }
    }
    return { tag, area: polygonArea(points), emphasis: index === emphasis, outline, changed: tag !== poly.tag };
  });
  const baseWidth = widths.find((_, i) => i !== emphasis) ?? 2;
  const addedEntries: Entry[] = (plan?.added ?? []).map(added => ({
    tag: `<polygon points="${formatPoints(added.points)}" style="fill:${fillOf(added.color, false)};stroke:${added.color};stroke-width:${baseWidth}" vector-effect="non-scaling-stroke"/>`,
    area: polygonArea(added.points),
    emphasis: false,
    outline: false,
    changed: true,
  }));

  // 画序：填充系列面积大的先画、强调系列随后，无填充基准线最后画。只在没有 transform、系列多边形都是兄弟元素时重排。
  const siblings = series.every((poly, i) => i === 0 || !/<\/?g\b/i.test(svg.slice(series[i - 1].end, poly.start)));
  const canReorder = !hasTransform && siblings;
  const combined = [...entries, ...addedEntries];
  const ordered = canReorder
    ? [...combined].sort((a, b) => Number(a.outline) - Number(b.outline)
      || Number(a.emphasis) - Number(b.emphasis) || b.area - a.area)
    : combined;
  const edits: Edit[] = [];
  series.forEach((poly, i) => {
    // 补画的系列跟在最后一个系列多边形后面（不重排时也一样）。
    const slot = i === series.length - 1 ? ordered.slice(i) : [ordered[i]];
    const text = slot.map(entry => entry.tag).join('\n');
    if (text !== poly.tag) edits.push({ start: poly.start, end: poly.end, text });
  });
  const reordered = ordered.some((entry, i) => entry !== combined[i]);
  let fixed = combined.filter(entry => entry.changed).length + (reordered ? 1 : 0);
  // 认出来的雷达图补上（或改回）data-chart="radar"：几何校验见到数据图标注就不把 4 轴多边形当成流程图菱形，
  // 宿主悬浮也才会走「只出提示框、不画直角准线」的雷达分支。
  if (kind !== 'radar') {
    const nextRoot = kind
      ? root.replace(/(\sdata-chart\s*=\s*")[^"]*(")/i, '$1radar$2')
      : root.replace(/^<svg\b/i, '<svg data-chart="radar"');
    edits.push({ start: 0, end: root.length, text: nextRoot });
    fixed += 1;
  }

  // Radar rings are a closed scale scaffold, not the faint dashed grid used by
  // Cartesian charts. Keep their geometry and layer order; only strengthen the
  // neutral rings. Never recolor a colored, stroke-only benchmark as a grid.
  if (usable) {
    for (const grid of grids) {
      const stroke = ownProp(grid.tag, 'stroke');
      if (stroke && !/border|grid|neutral|gray|grey|^#([0-9a-f])\1{2}(?:\1{3})?$/i.test(stroke)) continue;
      const text = setStyle(grid.tag, {
        fill: 'none', stroke: 'var(--viz-border-default, #cbd5e1)',
        'stroke-width': '1', 'stroke-dasharray': 'none', 'stroke-opacity': '1', opacity: '1',
      });
      if (text !== grid.tag) {
        edits.push({ start: grid.start, end: grid.end, text });
        fixed += 1;
      }
    }
  }

  // 数据点：跟着重写的多边形挪；补画的系列补点。
  if (plan) {
    const circles = findTags(svg, 'circle');
    let dotRadius: number | null = null;
    let lastDotEnd = -1;
    for (const circle of circles) {
      const cx = numAttr(circle.tag, 'cx');
      const cy = numAttr(circle.tag, 'cy');
      const fill = normColor(ownProp(circle.tag, 'fill'));
      if (cx == null || cy == null) continue;
      const ownerIndex = series.findIndex(poly => normColor(ownProp(poly.tag, 'stroke')) === fill);
      if (ownerIndex < 0) continue;
      const atVertex = series[ownerIndex].points.some(p => dist(p, { x: cx, y: cy }) <= DOT_VERTEX_TOL_PX);
      if (!atVertex) continue;
      dotRadius ??= numAttr(circle.tag, 'r');
      lastDotEnd = Math.max(lastDotEnd, circle.end);
      const rewrite = plan.rewrite.get(ownerIndex);
      if (!rewrite) continue;
      const spoke = rewrite.old.findIndex(p => dist(p, { x: cx, y: cy }) <= DOT_VERTEX_TOL_PX);
      if (spoke < 0) continue;
      const target = rewrite.next[spoke];
      const moved = setAttr(setAttr(circle.tag, 'cx', fmt(target.x)), 'cy', fmt(target.y));
      if (moved !== circle.tag) {
        edits.push({ start: circle.start, end: circle.end, text: moved });
        fixed += 1;
      }
    }
    if (plan.added.length > 0 && dotRadius != null && lastDotEnd >= 0) {
      const dots = plan.added
        .flatMap(added => added.points.map(p => `<circle cx="${fmt(p.x)}" cy="${fmt(p.y)}" r="${fmt(dotRadius ?? 3)}" style="fill:${added.color}"/>`))
        .join('\n');
      edits.push({ start: lastDotEnd, end: lastDotEnd, text: `\n${dots}` });
      fixed += plan.added.reduce((sum, added) => sum + added.points.length, 0);
    }
  }

  if (edits.length === 0) return unchanged;
  let out = svg;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  const dataFixed = (plan?.rewrite.size ?? 0) + (plan?.added.length ?? 0);
  return { svg: out, fixed, dataFixed };
};

/**
 * @param brief 出图说明书：各系列在各维度上的分值，用来核对 / 重写点位。
 */
export const fixWidgetRadar = (widgetCode: string, brief = '', options: RadarFixOptions = {}): RadarFixResult => {
  let fixed = 0;
  let dataFixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const grid = fixWidgetRadarGrid(svg);
    const result = fixSvg(grid.svg, brief, options);
    fixed += grid.fixed + result.fixed;
    dataFixed += result.dataFixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0, dataFixed: 0 } : { code, fixed, dataFixed };
};
