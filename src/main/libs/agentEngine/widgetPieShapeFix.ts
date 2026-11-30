import { isArcSegment } from './widgetArcStrokeFix';

/**
 * 饼图 / 环形图出图后的程序修正（2026-11-26 新增）。
 *
 * 现场（会话 c8f62cd1「分别饼图和环形图展示 A 20%、B 30%…，饼图实心圆形切分成扇形，环形图中间空心的圆环」，
 * 出图模型 deepseek-v4.1-flash 关思考，两张图并发出、`geometry issues=0` 放行）：
 *   1. 说明书写「环形图（中间空心的圆环）」，模型照搬了提示词④的实心写法 `r=70 stroke-width=140`，
 *      两张图都是实心饼 —— 没按用户说的画；
 *   2. 饼图 dashoffset 按「实画长」累加（应按整段长），A 段又没扣间隙：段间全无缝，
 *      5 份 2px 间隙全挤到 12 点方向成一道 8px 楔形；每段只差 2–6px，在 2% 容差（8.8px）内漏检；
 *   3. 实心饼按③在中心写「合计 / 100% / 100%」，字压在彩色扇区上看不清（用户：实心的中间不要写字）；
 *   4. 环形图 cy=150、外沿 140，图例放 y=286 压在下沿（锚点刚好在外沿之外，coveredLabels 没认出）；
 *   5. 环形图的 data-x 没写在分段上，而是叠了 5 个同心同半径的透明圆，最上面的 E 盖住其余，
 *      悬浮永远只显示 E。
 *
 * 这些都能按 `data-*` 标注与说明书直接算出来，程序改，不再交给模型重画：
 *   - 数据标注写在透明叠加圆上 → 按顺序搬到分段上，删掉叠加圆；
 *   - 说明书明确要环形（环形 / 圆环 / 空心）却画成实心 → 保持外沿改成环（环宽 = 外沿 × 0.4）；
 *     明确要实心（实心 / 扇形）却画成环 → 改成 `r = R/2、stroke-width = R`；
 *   - 外沿压住图例 / 越出画布 → 按最近的文字 / 色块缩小外沿（最多缩到 60%）；
 *   - 各段 dasharray / dashoffset 按 data-pct 重算（实画长 = C × 占比 − 2，偏移累加整段长）；
 *   - 实心饼删掉中心文字（`data-pie-center` 与落在饼中心区的 `<text>`），悬浮明细由宿主提示框给出；
 *   - 环上 / 环外的段标签（「B 30%」）删掉，图例只写了类目名（「A」）时补上数值（「A 20%」）
 *     —— 2026-11-27 会话 f8668490：说明书要求「每段环上标注类别 + 百分比，图例项为类别名」，
 *     出图模型照画，图例丢了百分比，环上只标了 B、E 两段且叠在色块上。
 *
 * 只认根坐标系（同 widgetPieBounds）：有 translate / scale 等变换时不做依赖坐标的缩小与删字。
 */

export type PieShape = 'solid' | 'donut';

export type PieShapeFixResult = {
  code: string;
  /** 被改动的饼图个数。 */
  fixed: number;
};

/** 与 widgetPieGeometry 的 PIE_SEGMENT_GAP_PX 同源。 */
const GAP_PX = 2;
/** 实心改环形时的环宽 / 外沿。 */
const DONUT_WIDTH_RATIO = 0.4;
/** 内沿 ≤ 此值视为实心写法。 */
const SOLID_INNER_MAX_PX = 1;
/** 外沿与图例 / 文字之间至少留的距离。 */
const LABEL_CLEARANCE_PX = 12;
/** 外沿与画布边至少留的距离。 */
const CANVAS_MARGIN_PX = 8;
/** 为避让最多缩到原外沿的这个比例；再小说明排版本身有问题，交给校验打回。 */
const MIN_SHRINK_RATIO = 0.6;
const MIN_OUTER_PX = 40;
/** 小于此差值的数值改动不算改动（避免四舍五入引起的无谓改写）。 */
const EPSILON = 0.05;

type Box = { x0: number; y0: number; x1: number; y1: number };

type Ring = {
  cx: number;
  cy: number;
  r: number;
  sw: number;
  tags: string[];
};

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const styleProp = (tag: string, name: string): string | null => {
  const style = attr(tag, 'style') ?? '';
  return new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(style)?.[1]?.trim() ?? null;
};

const presentation = (tag: string, name: string): string | null => styleProp(tag, name) ?? attr(tag, name);

const num = (raw: string | null): number | null => {
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

const round = (value: number): number => Math.round(value * 100) / 100;
const round1 = (value: number): number => Math.round(value * 10) / 10;

/** 改写（或补上）一个表现属性：style 里有就改 style，属性有就改属性，都没有补成属性。 */
const setProp = (tag: string, name: string, value: string): string => {
  const styleRe = new RegExp(`((?:^|;)\\s*${name}\\s*:\\s*)([^;]+)`, 'i');
  let found = false;
  let next = tag.replace(/(\sstyle\s*=\s*")([^"]*)(")/i, (whole, head: string, style: string, tail: string) => {
    if (!styleRe.test(style)) return whole;
    found = true;
    return `${head}${style.replace(styleRe, `$1${value}`)}${tail}`;
  });
  const attrRe = new RegExp(`(\\s${name}\\s*=\\s*")[^"]*(")`, 'i');
  if (attrRe.test(next)) {
    next = next.replace(attrRe, `$1${value}$2`);
    found = true;
  }
  return found ? next : next.replace(/\s*(\/?)>$/, ` ${name}="${value}"$1>`);
};

const stripDefinitions = (svg: string): string =>
  svg.replace(/<defs\b[\s\S]*?<\/defs>/gi, '').replace(/<marker\b[\s\S]*?<\/marker>/gi, '');

const viewBoxOf = (svg: string): Box | null => {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const parts = (attr(root, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some(value => !Number.isFinite(value)) || parts[2] <= 0 || parts[3] <= 0) return null;
  return { x0: parts[0], y0: parts[1], x1: parts[0] + parts[2], y1: parts[1] + parts[3] };
};

/** 所有 transform 都只是「绕该圆心旋转」时才认（同 widgetPieBounds）。 */
const coordinatesAreRoot = (svg: string, cx: number, cy: number): boolean => {
  for (const match of svg.matchAll(/\stransform\s*=\s*"([^"]*)"/gi)) {
    const value = match[1];
    if (/translate|scale|matrix|skew/i.test(value)) return false;
    for (const rotate of value.matchAll(/rotate\(([^)]*)\)/gi)) {
      const args = rotate[1].trim().split(/[\s,]+/).map(Number);
      if (args.length === 1 && args[0] % 360 === 0) continue;
      if (args.length !== 3 || Math.abs(args[1] - cx) > 1 || Math.abs(args[2] - cy) > 1) return false;
    }
  }
  return true;
};

/**
 * 饼图分段：dasharray 周期够一整圈的圆弧，或带 data-pct 的 dasharray 圆。
 * 后者不看周期 —— 2026-11-27 会话 e47ce8ff：环形图 r=120（C≈754）每段写成 `段长 377`，
 * 间隔只有半圈，各段在一圈内重复两次、互相盖住，按周期识别会把整个环漏掉；有 data-pct 就能按占比重算。
 */
const isPieSegment = (tag: string): boolean =>
  isArcSegment(tag) || (/stroke-dasharray/i.test(tag) && attr(tag, 'data-pct') != null);

/** 同圆心、同半径、同线宽的圆弧分段归成一个饼；至少 2 段。 */
const findRings = (svg: string): Ring[] => {
  const groups = new Map<string, Ring>();
  for (const match of svg.matchAll(/<circle\b[^>]*>/gi)) {
    const tag = match[0];
    if (!isPieSegment(tag)) continue;
    const cx = num(attr(tag, 'cx')) ?? 0;
    const cy = num(attr(tag, 'cy')) ?? 0;
    const r = num(attr(tag, 'r'));
    const sw = num(presentation(tag, 'stroke-width')) ?? 1;
    if (r == null || r <= 0 || sw <= 0) continue;
    const key = `${round1(cx)},${round1(cy)},${round1(r)},${round1(sw)}`;
    const ring = groups.get(key) ?? { cx, cy, r, sw, tags: [] };
    ring.tags.push(tag);
    groups.set(key, ring);
  }
  return [...groups.values()].filter(ring => ring.tags.length >= 2);
};

/**
 * 说明书要的形状：明确写环形 / 圆环 / 空心 → donut；明确写实心 / 扇形 → solid；
 * 两样都提（如「环形图改成实心饼」）时只看「改成 / 换成」后面的目标；判断不了返回 null。
 */
export const resolvePieShapeIntent = (brief: string): PieShape | null => {
  const classify = (text: string): PieShape | null => {
    const donut = /环形|圆环|空心|甜甜圈|donut|doughnut/i.test(text);
    const solid = /实心|扇形/.test(text);
    if (donut && !solid) return 'donut';
    if (solid && !donut) return 'solid';
    return null;
  };
  const target = /(?:改成|改为|换成|变成|改画成)\s*([^，。,;；\n]{1,16})/.exec(brief)?.[1];
  return (target ? classify(target) : null) ?? classify(brief);
};

/** 数据标注写在透明叠加圆上（分段本身没有 data-x）：按顺序搬到分段上，删掉叠加圆。 */
const moveOverlayAnnotations = (svg: string, ring: Ring): { svg: string; tags: string[] } | null => {
  if (ring.tags.some(tag => attr(tag, 'data-x') != null)) return null;
  const overlays = [...svg.matchAll(/<circle\b[^>]*>(?:\s*<\/circle>)?/gi)]
    .map(match => match[0])
    .filter((whole) => {
      const tag = /<circle\b[^>]*>/i.exec(whole)?.[0] ?? '';
      return attr(tag, 'data-x') != null
        && !isArcSegment(tag)
        && Math.abs((num(attr(tag, 'cx')) ?? 0) - ring.cx) <= 1
        && Math.abs((num(attr(tag, 'cy')) ?? 0) - ring.cy) <= 1;
    });
  if (overlays.length !== ring.tags.length) return null;
  let next = svg;
  const tags = ring.tags.map((tag, index) => {
    const overlay = /<circle\b[^>]*>/i.exec(overlays[index])?.[0] ?? '';
    let moved = tag;
    for (const name of ['data-x', 'data-y', 'data-pct', 'data-series']) {
      const value = attr(overlay, name);
      if (value != null) moved = setProp(moved, name, value);
    }
    next = next.replace(tag, moved);
    return moved;
  });
  for (const overlay of overlays) next = next.replace(overlay, '');
  return { svg: next, tags };
};

type TextItem = { whole: string; content: string; plain: boolean; x: number; y: number; box: Box; center: boolean };

const fontSizeOf = (attrs: string): number => num(presentation(attrs, 'font-size')) ?? 12;

const textBox = (attrs: string, content: string, x: number, y: number): Box => {
  const fs = fontSizeOf(attrs);
  const width = [...content].reduce((sum, ch) => sum + (/[⺀-￿]/.test(ch) ? fs : fs * 0.6), 0);
  const anchor = presentation(attrs, 'text-anchor') ?? 'start';
  const x0 = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
  const central = /central|middle/i.test(presentation(attrs, 'dominant-baseline') ?? '');
  return central
    ? { x0, y0: y - fs / 2, x1: x0 + width, y1: y + fs / 2 }
    : { x0, y0: y - fs * 0.8, x1: x0 + width, y1: y + fs * 0.2 };
};

const textsOf = (svg: string, ring: Ring, outer: number, inner: number): TextItem[] => {
  const items: TextItem[] = [];
  for (const match of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const x = num(attr(match[1], 'x'));
    const y = num(attr(match[1], 'y'));
    const content = match[2].replace(/<[^>]+>/g, '').trim();
    if (x == null || y == null || !content) continue;
    const dist = Math.hypot(x - ring.cx, y - ring.cy);
    items.push({
      whole: match[0],
      content,
      plain: !/<[^>]+>/.test(match[2]),
      x,
      y,
      box: textBox(match[1], content, x, y),
      center: /\sdata-pie-center\s*=/.test(match[1]) || dist < Math.max(outer * 0.5, inner - 2),
    });
  }
  return items;
};

/** 点到框的最近距离。 */
const distanceToBox = (cx: number, cy: number, box: Box): number =>
  Math.hypot(Math.max(box.x0 - cx, 0, cx - box.x1), Math.max(box.y0 - cy, 0, cy - box.y1));

/** 外沿最多能有多大：不压图例 / 文字，不出画布。 */
const allowedOuter = (svg: string, ring: Ring, outer: number, inner: number, viewBox: Box | null): number => {
  let limit = outer;
  if (viewBox) {
    limit = Math.min(
      limit,
      ring.cy - viewBox.y0 - CANVAS_MARGIN_PX,
      viewBox.y1 - ring.cy - CANVAS_MARGIN_PX,
      ring.cx - viewBox.x0 - CANVAS_MARGIN_PX,
      viewBox.x1 - ring.cx - CANVAS_MARGIN_PX,
    );
  }
  for (const text of textsOf(svg, ring, outer, inner)) {
    if (text.center) continue;
    limit = Math.min(limit, distanceToBox(ring.cx, ring.cy, text.box) - LABEL_CLEARANCE_PX);
  }
  for (const match of svg.matchAll(/<rect\b[^>]*>/gi)) {
    const w = num(attr(match[0], 'width')) ?? 0;
    const h = num(attr(match[0], 'height')) ?? 0;
    if (w <= 0 || h <= 0 || w > 24 || h > 24) continue; // 只看图例色块，背景 / 卡片不算
    const x = num(attr(match[0], 'x')) ?? 0;
    const y = num(attr(match[0], 'y')) ?? 0;
    const box = { x0: x, y0: y, x1: x + w, y1: y + h };
    if (distanceToBox(ring.cx, ring.cy, box) < Math.max(inner - 2, 0)) continue; // 环孔里的
    limit = Math.min(limit, distanceToBox(ring.cx, ring.cy, box) - LABEL_CLEARANCE_PX);
  }
  if (limit >= outer) return outer;
  return limit >= Math.max(outer * MIN_SHRINK_RATIO, MIN_OUTER_PX) ? limit : outer;
};

const parsePct = (raw: string | null): number | null => {
  const value = num(raw);
  return value != null && value > 0 ? value : null;
};

/** 按 data-pct 重算各段（顺序即文档顺序）；有段缺占比或各段自带不同旋转时，按半径比缩放原值。 */
const rewriteSegments = (tags: string[], rOld: number, rNew: number, sw: number): string[] => {
  const C = 2 * Math.PI * rNew;
  const pcts = tags.map(tag => parsePct(attr(tag, 'data-pct')));
  const rotations = new Set(tags.map(tag => attr(tag, 'transform') ?? ''));
  const withGeometry = (tag: string) => setProp(setProp(tag, 'r', `${round(rNew)}`), 'stroke-width', `${round(sw)}`);
  if (pcts.every(pct => pct != null) && rotations.size === 1) {
    const total = pcts.reduce<number>((sum, pct) => sum + (pct ?? 0), 0);
    let cumulative = 0;
    return tags.map((tag, index) => {
      const length = C * (pcts[index] ?? 0) / total;
      const drawn = Math.max(length - GAP_PX, 0.5);
      const next = setProp(
        setProp(withGeometry(tag), 'stroke-dasharray', `${round(drawn)} ${round(C)}`),
        'stroke-dashoffset',
        `${round(-cumulative)}`,
      );
      cumulative += length;
      return next;
    });
  }
  if (Math.abs(rNew - rOld) < EPSILON) return tags.map(withGeometry);
  const k = rNew / rOld;
  const scale = (raw: string | null, map: (value: number, index: number) => number): string | null => {
    if (raw == null) return null;
    const values = raw.trim().split(/[\s,]+/).map(Number);
    return values.some(value => !Number.isFinite(value)) ? null : values.map(map).map(round).join(' ');
  };
  return tags.map((tag) => {
    let next = withGeometry(tag);
    const dash = scale(presentation(tag, 'stroke-dasharray'), (value, index) =>
      (index % 2 === 0 ? Math.max((value + GAP_PX) * k - GAP_PX, 0.5) : value * k));
    if (dash) next = setProp(next, 'stroke-dasharray', dash);
    const offset = scale(presentation(tag, 'stroke-dashoffset'), value => value * k);
    if (offset) next = setProp(next, 'stroke-dashoffset', offset);
    return next;
  });
};

/** value：图例要补的显示值（优先 data-y，与悬浮回显一致）；matches：段标签里可能出现的数值写法。 */
type Segment = { name: string; value: string; matches: string[] };

const segmentsOf = (tags: string[]): Segment[] => tags.flatMap((tag) => {
  const name = (attr(tag, 'data-x') ?? '').trim();
  const y = (attr(tag, 'data-y') ?? '').trim();
  const pct = (attr(tag, 'data-pct') ?? '').trim();
  const value = y || pct;
  return name && value ? [{ name, value, matches: [y, pct].filter(Boolean) }] : [];
});


/**
 * 段标签：环带上 / 环外写的「名称 + 数值」文字（如「B 30%」），规范禁止（数值由图例给出）。
 * 2026-11-27 会话 f8668490：说明书要求「每段环上标注类别 + 百分比」，出图模型只写了 B、E 两个，
 * 叠在环上。认定条件：文字是某段的「名称 + 数值」或只有该段数值，锚点离圆心 > 内沿，且不是图例
 * （左侧 30px 内没有图例色块）。
 */
const removeSegmentLabels = (svg: string, ring: Ring, segments: Segment[], inner: number, outer: number): { svg: string; removed: number } => {
  const swatches = [...svg.matchAll(/<rect\b[^>]*>/gi)].map(match => match[0]).flatMap((tag) => {
    const w = num(attr(tag, 'width')) ?? 0;
    const h = num(attr(tag, 'height')) ?? 0;
    if (w <= 0 || h <= 0 || w > 24 || h > 24) return [];
    return [{ x: num(attr(tag, 'x')) ?? 0, y: num(attr(tag, 'y')) ?? 0, w, h }];
  });
  const isLegend = (text: TextItem) => swatches.some(s =>
    text.box.x0 >= s.x + s.w - 2 && text.box.x0 - (s.x + s.w) <= 30 && Math.abs(text.y - (s.y + s.h / 2)) <= 12);
  let next = svg;
  let removed = 0;
  for (const text of textsOf(svg, ring, outer, inner)) {
    if (text.center || /\sdata-pie-center\s*=/.test(text.whole)) continue;
    const dist = Math.hypot(text.x - ring.cx, text.y - ring.cy);
    if (dist <= Math.max(inner - 2, 0) || dist > outer + 60 || isLegend(text)) continue;
    const label = text.content.replace(/\s+/g, '');
    // 「B 30%」「B: 30%」「B（30%）」这类名称 + 数值，或只有数值「30%」（2026-11-27 会话 6432d534：
    // 环外 5 个裸百分比）。数值只认该段自己的 data-y / data-pct，避免误删别的文字。
    const hit = segments.some((segment) => {
      const name = segment.name.replace(/\s+/g, '');
      return segment.matches.some((raw) => {
        const value = raw.replace(/\s+/g, '');
        if (label === value) return true;
        if (!label.startsWith(name) || !label.includes(value)) return false;
        return label.slice(name.length).replace(value, '').replace(/[:：()（）,，、\-—|/]/g, '') === '';
      });
    });
    if (!hit) continue;
    next = next.replace(text.whole, '');
    removed += 1;
  }
  return { svg: next, removed };
};

/** 图例文字只写了名称（「A」）时补上该段数值（「A 20%」）；只改纯文本 `<text>`。 */
const completeLegend = (svg: string, segments: Segment[]): { svg: string; fixed: number } => {
  let fixed = 0;
  const byName = new Map(segments.map(segment => [segment.name, segment.value]));
  const next = svg.replace(/(<text\b[^>]*>)([^<]*)(<\/text>)/gi, (whole, open: string, content: string, close: string) => {
    if (/\sdata-pie-center\s*=/.test(open)) return whole;
    const value = byName.get(content.trim());
    if (!value) return whole;
    fixed += 1;
    return `${open}${content.replace(content.trim(), `${content.trim()} ${value}`)}${close}`;
  });
  return { svg: next, fixed };
};

/** 环形图中心文字离内沿至少留的距离。 */
const CENTER_CLEARANCE_PX = 4;
/** 为放下中心文字，内沿最多扩到外沿的这个比例（环宽 ≥ 0.3R，再细就不像环形图了）。 */
const MAX_HOLE_RATIO = 0.7;
/** 中心文字最小字号；缩到这里仍放不下也不再缩。 */
const MIN_CENTER_FONT_PX = 10;

type CenterText = { whole: string; open: string; content: string; x: number; y: number; fs: number; longest: string };

/** `<style>` 里 `.cls { font-size: Npx }` 这类简单规则给出的字号。 */
const classFontSize = (svg: string, open: string): number | null => {
  const classes = (attr(open, 'class') ?? '').trim().split(/\s+/).filter(Boolean);
  for (const cls of classes.reverse()) {
    const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rule = new RegExp(`\\.${escaped}\\s*\\{([^}]*)\\}`).exec(svg)?.[1];
    const value = num(/font-size\s*:\s*([\d.]+)/i.exec(rule ?? '')?.[1] ?? null);
    if (value != null) return value;
  }
  return null;
};

/** 按估算字宽取最宽的那段文字（中文按 1 个字号、其余按 0.6）。 */
const widest = (candidates: string[]): string => candidates.reduce((best, text) => {
  const width = (s: string) => [...s].reduce((sum, ch) => sum + (/[⺀-￿]/.test(ch) ? 1 : 0.6), 0);
  return width(text) > width(best) ? text : best;
}, '');

/**
 * 环形图中心文字（data-pie-center，悬浮时换成各段名称 / 数值 / 占比，按最宽的那个算）。
 * 有一行读不出字号（继承自外层分组等）就返回 null，不冒险改。
 */
const centerTextsOf = (svg: string, ring: Ring, tags: string[], outer: number, inner: number): CenterText[] | null => {
  const swapped: Record<string, string[]> = { label: [], value: [], pct: [] };
  for (const tag of tags) {
    swapped.label.push(attr(tag, 'data-x') ?? '');
    swapped.value.push(attr(tag, 'data-y') ?? '');
    swapped.pct.push(attr(tag, 'data-pct') ?? '');
  }
  const items: CenterText[] = [];
  for (const match of svg.matchAll(/(<text\b[^>]*>)([^<]*)<\/text>/gi)) {
    const open = match[1];
    const content = match[2].trim();
    const x = num(attr(open, 'x'));
    const y = num(attr(open, 'y'));
    if (x == null || y == null || !content || /\s(?:transform|dy)\s*=/i.test(open)) continue;
    const role = attr(open, 'data-pie-center');
    if (role == null && Math.hypot(x - ring.cx, y - ring.cy) >= Math.max(outer * 0.5, inner - 2)) continue;
    const fs = num(presentation(open, 'font-size')) ?? classFontSize(svg, open);
    if (fs == null) return null;
    items.push({ whole: match[0], open, content, x, y, fs, longest: widest([content, ...(swapped[role ?? ''] ?? [])]) });
  }
  return items;
};

/** 文字框最远角到圆心的距离（这一行要放进去所需的内沿半径）。 */
const neededRadius = (ring: Ring, text: CenterText, fs: number, x: number, y: number): number => {
  const box = textBox(setProp(text.open, 'font-size', `${fs}`), text.longest, x, y);
  return Math.max(...[box.x0, box.x1].flatMap(bx => [box.y0, box.y1].map(by => Math.hypot(bx - ring.cx, by - ring.cy))));
};

/** 在 style 里写字号（压过 class / 属性），去掉同名属性。 */
const setFontSize = (open: string, fs: number): string => {
  const withoutAttr = open.replace(/\sfont-size\s*=\s*"[^"]*"/i, '');
  if (/\sstyle\s*=\s*"[^"]*font-size\s*:/i.test(withoutAttr)) {
    return withoutAttr.replace(/(\sstyle\s*=\s*"[^"]*?font-size\s*:\s*)[^;"]+/i, `$1${fs}px`);
  }
  if (/\sstyle\s*=\s*"/i.test(withoutAttr)) {
    return withoutAttr.replace(/(\sstyle\s*=\s*")([^"]*)(")/i, (_, head: string, style: string, tail: string) =>
      `${head}${style.trim() && !/;\s*$/.test(style) ? `${style};` : style}font-size:${fs}px${tail}`);
  }
  return withoutAttr.replace(/\s*>$/, ` style="font-size:${fs}px">`);
};

/**
 * 环形图中心文字放不进空心（2026-11-27「春节出行方式占比」：中心写「74.6亿人次」24px，
 * 内沿只有外沿的三分之一，字压在环上；悬浮时换成「自驾出行 / 79.3%」同样压环）。
 * 先把内沿扩到放得下（最多 MAX_HOLE_RATIO），仍放不下就按比例缩小中心文字的字号与行距。
 * 返回新内沿与改好的 svg；不需要改返回 null。
 */
const fitCenterText = (
  svg: string, ring: Ring, tags: string[], outer: number, inner: number,
): { svg: string; inner: number } | null => {
  const texts = centerTextsOf(svg, ring, tags, outer, inner);
  if (!texts || texts.length === 0) return null;
  const need = Math.max(...texts.map(text => neededRadius(ring, text, text.fs, text.x, text.y)));
  // 留半像素余量：字号 / 坐标四舍五入后再跑一遍不该又缩一次（保证可重复执行）。
  if (need + CENTER_CLEARANCE_PX <= inner + 0.5) return null;
  const newInner = Math.max(inner, Math.min(need + CENTER_CLEARANCE_PX, outer * MAX_HOLE_RATIO));
  if (need + CENTER_CLEARANCE_PX <= newInner) return { svg, inner: newInner };
  // 文字框随字号与到圆心的偏移线性缩放：按同一比例缩，最远角正好落到内沿内。
  const k = (newInner - CENTER_CLEARANCE_PX) / need;
  let next = svg;
  for (const text of texts) {
    const fs = Math.max(round1(text.fs * k), MIN_CENTER_FONT_PX);
    const x = round(ring.cx + (text.x - ring.cx) * k);
    const y = round(ring.cy + (text.y - ring.cy) * k);
    const open = setFontSize(setProp(setProp(text.open, 'x', `${x}`), 'y', `${y}`), fs);
    next = next.replace(text.whole, text.whole.replace(text.open, open));
  }
  return { svg: next, inner: newInner };
};

/** 两个分段的 dasharray / dashoffset 在 EPSILON 内相同（只差四舍五入不算改动）。 */
const sameNumbers = (a: string, b: string): boolean => ['stroke-dasharray', 'stroke-dashoffset'].every((name) => {
  const parse = (tag: string) => (presentation(tag, name) ?? '0').trim().split(/[\s,]+/).map(Number);
  const x = parse(a);
  const y = parse(b);
  return x.length === y.length && x.every((value, index) => Math.abs(value - y[index]) < EPSILON * 2);
});

const fixSvg = (svg: string, intent: PieShape | null): { svg: string; fixed: number } => {
  let next = svg;
  let fixed = 0;
  const viewBox = viewBoxOf(svg);
  const pieChart = /\sdata-chart\s*=\s*"pie"/i.test(svg);
  for (const found of findRings(stripDefinitions(svg))) {
    // 只动饼图 / 环形图：进度环、仪表盘这类圆弧不按说明书改形状
    if (!pieChart && !found.tags.some(tag => attr(tag, 'data-pct') != null)) continue;
    const ring: Ring = { ...found, tags: [...found.tags] };
    let changed = false;

    const moved = moveOverlayAnnotations(next, ring);
    if (moved) {
      next = moved.svg;
      ring.tags = moved.tags;
      changed = true;
    }

    const rootCoords = coordinatesAreRoot(stripDefinitions(next), ring.cx, ring.cy);
    const outer0 = ring.r + ring.sw / 2;
    const inner0 = Math.max(ring.r - ring.sw / 2, 0);
    const segments = segmentsOf(ring.tags);

    // 段标签删掉、图例补数值（数值统一由图例给出）。须在避让图例之前：环上的段标签不该让环缩小。
    if (rootCoords && segments.length >= 2) {
      const labels = removeSegmentLabels(next, ring, segments, inner0, outer0);
      if (labels.removed > 0) {
        next = labels.svg;
        changed = true;
      }
    }
    const legend = completeLegend(next, segments);
    if (legend.fixed === segments.length && segments.length >= 2) {
      next = legend.svg;
      changed = true;
    }

    const body = stripDefinitions(next);
    const solid0 = inner0 <= SOLID_INNER_MAX_PX;
    const shape: PieShape = intent ?? (solid0 ? 'solid' : 'donut');
    const outer = rootCoords ? allowedOuter(body, ring, outer0, inner0, viewBox) : outer0;
    let inner = shape === 'solid'
      ? 0
      : solid0 ? outer * (1 - DONUT_WIDTH_RATIO) : inner0 * (outer / outer0);
    // 环形图中心文字放不进空心：扩内沿、必要时缩字（见 fitCenterText）。
    if (shape === 'donut' && rootCoords) {
      const fit = fitCenterText(next, ring, ring.tags, outer, inner);
      if (fit) {
        if (fit.svg !== next) changed = true;
        next = fit.svg;
        inner = fit.inner;
      }
    }
    const rNew = shape === 'solid' ? outer / 2 : (outer + inner) / 2;
    const swNew = shape === 'solid' ? outer : outer - inner;
    if (Math.abs(rNew - ring.r) >= EPSILON || Math.abs(swNew - ring.sw) >= EPSILON) changed = true;

    const rewritten = rewriteSegments(ring.tags, ring.r, rNew, swNew);
    if (rewritten.some((tag, index) => !sameNumbers(tag, ring.tags[index]))) changed = true;
    if (changed) ring.tags.forEach((before, index) => { next = next.replace(before, rewritten[index]); });

    // 实心饼中间不写字：删掉 data-pie-center 文字与落在饼中心区的文字。
    if (shape === 'solid') {
      const texts = textsOf(stripDefinitions(next), ring, outer, 0)
        .filter(text => (rootCoords ? text.center : /\sdata-pie-center\s*=/.test(text.whole)));
      for (const text of texts) {
        next = next.replace(text.whole, '');
        changed = true;
      }
    }
    if (changed) fixed += 1;
  }
  return { svg: next, fixed };
};

/**
 * @param brief 本次出图的标题 + 说明书，用来判断用户要实心饼还是环形图；判断不了时保持模型画的形状。
 */
export const fixWidgetPieShape = (widgetCode: string, brief = ''): PieShapeFixResult => {
  const intent = resolvePieShapeIntent(brief);
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = fixSvg(svg, intent);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
