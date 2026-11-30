/**
 * 把只做平移的分组 `<g transform="translate(tx,ty)">` 展开成根坐标系（2026-11-27 新增）。
 *
 * 现场（诊断包「饼图异常」会话 632a90d2，cv_4a75ef3e）：出图模型把每个图例项写成
 * `<g transform="translate(60,330)"><rect x="0" y="0" …/><text x="18" y="10">A 20%</text></g>`，
 * 5 项局部坐标完全相同。后处理与校验都只读元素自身的 x / y：
 *   - 几何校验认为 5 段图例文字全叠在 (18,10)，报 C(5,2)=10 条 severe 叠字，修复 / 重画都消不掉，
 *     最后耗尽重画预算弹「排版可能还有问题」；
 *   - 配色修正按「色块右侧同一行的文字」认图例，5 个色块都配到「A 20%」，图例全成 A 的颜色；
 *   - widgetPieBounds / widgetPieShapeFix 见到 translate 整图跳过，`r=90 stroke-width=180`
 *     的实心饼外沿 180，压住了图例也没人修、没人报。
 *
 * 在所有后处理之前把平移加到子元素坐标上、删掉 transform，下游一律按根坐标系工作。
 * 只展开能精确换算的情况，其余原样保留：
 *   - transform 只能是单个 translate；分组自身或子元素带 clip-path / mask / filter 不动
 *     （引用的定义按分组坐标系解释）；
 *   - 子元素只认 rect / text / tspan / circle / ellipse / line / polyline / polygon / 无 transform 的 g，
 *     以及 title / desc；有 path、use、image、foreignObject、带 transform 的子元素等就整组不动；
 *   - 坐标必须是单个数值（百分比、列表写法不动）。
 * 嵌套的平移分组由内向外逐层展开。
 */

export type GroupTranslateFlattenResult = {
  code: string;
  /** 展开的分组个数。 */
  fixed: number;
};

/** 各元素要平移的坐标属性；缺省值为 0 的属性缺失时补上（tspan 缺 x / y 表示接着排，不补）。 */
const SHIFTED_ATTRS: Record<string, { x: string[]; y: string[]; fillMissing: boolean }> = {
  rect: { x: ['x'], y: ['y'], fillMissing: true },
  text: { x: ['x'], y: ['y'], fillMissing: true },
  tspan: { x: ['x'], y: ['y'], fillMissing: false },
  circle: { x: ['cx'], y: ['cy'], fillMissing: true },
  ellipse: { x: ['cx'], y: ['cy'], fillMissing: true },
  line: { x: ['x1', 'x2'], y: ['y1', 'y2'], fillMissing: true },
};
const POINTS_ELEMENTS = new Set(['polyline', 'polygon']);
const PASSTHROUGH_ELEMENTS = new Set(['g', 'title', 'desc']);
/** 上限：防止异常输入下反复展开。 */
const MAX_PASSES = 32;

const NUMBER = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[-+]?\\d+)?';
const TRANSLATE_RE = new RegExp(`^\\s*translate\\(\\s*(${NUMBER})(?:\\s*[,\\s]\\s*(${NUMBER}))?\\s*\\)\\s*$`, 'i');
const SINGLE_NUMBER_RE = new RegExp(`^\\s*${NUMBER}\\s*$`, 'i');
const UNSAFE_REF_RE = /(?:^|\s|;|")(?:clip-path|mask|filter)\s*[=:]/i;
/** 属性写法完好（全是 name="value"）：写坏的 style（引号提前闭合）交给 widgetTextNormalize，这里不碰。 */
const WELL_FORMED_ATTRS_RE = /^(?:\s+[\w:-]+\s*=\s*"[^"]*")*\s*\/?$/;

const round = (value: number): number => Math.round(value * 100) / 100;

const attrRe = (name: string) => new RegExp(`(\\s${name}\\s*=\\s*")([^"]*)(")`, 'i');

/** 平移一个开始标签；无法精确换算时返回 null。 */
const shiftTag = (tag: string, name: string, tx: number, ty: number): string | null => {
  const attrs = /^<[\w:-]+((?:\s[^>]*)?)>$/.exec(tag)?.[1] ?? '';
  if (!WELL_FORMED_ATTRS_RE.test(attrs)) return null;
  if (/\stransform\s*=/i.test(tag) || /\sstyle\s*=\s*"[^"]*\btransform\s*:/i.test(tag)) return null;
  if (UNSAFE_REF_RE.test(tag)) return null;
  if (PASSTHROUGH_ELEMENTS.has(name)) return tag;
  if (POINTS_ELEMENTS.has(name)) {
    const re = attrRe('points');
    const raw = re.exec(tag)?.[2];
    if (raw == null) return tag;
    const values = raw.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (values.length % 2 !== 0 || values.some(value => !Number.isFinite(value))) return null;
    const shifted: string[] = [];
    for (let i = 0; i < values.length; i += 2) shifted.push(`${round(values[i] + tx)},${round(values[i + 1] + ty)}`);
    return tag.replace(re, (_m, head: string, _v: string, tail: string) => `${head}${shifted.join(' ')}${tail}`);
  }
  const spec = SHIFTED_ATTRS[name];
  if (!spec) return null;
  let next = tag;
  const apply = (attr: string, delta: number): boolean => {
    const re = attrRe(attr);
    const raw = re.exec(next)?.[2];
    if (raw == null) {
      if (spec.fillMissing && delta !== 0) next = next.replace(/\s*(\/?)>$/, ` ${attr}="${round(delta)}"$1>`);
      return true;
    }
    if (!SINGLE_NUMBER_RE.test(raw)) return false;
    if (delta === 0) return true;
    next = next.replace(re, (_m, head: string, value: string, tail: string) => `${head}${round(Number(value) + delta)}${tail}`);
    return true;
  };
  for (const attr of spec.x) if (!apply(attr, tx)) return null;
  for (const attr of spec.y) if (!apply(attr, ty)) return null;
  return next;
};

/** 平移分组内的全部开始标签；有任何一个不能换算返回 null。 */
const shiftBody = (body: string, tx: number, ty: number): string | null => {
  let failed = false;
  const next = body.replace(/<([a-zA-Z][\w:-]*)\b[^>]*>/g, (tag, rawName: string) => {
    if (failed) return tag;
    const shifted = shiftTag(tag, rawName.toLowerCase(), tx, ty);
    if (shifted == null) failed = true;
    return shifted ?? tag;
  });
  return failed ? null : next;
};

/** 找到与 openEnd 处开始标签配对的 `</g>` 的起点。 */
const findGroupClose = (svg: string, openEnd: number): number => {
  const re = /<g\b[^>]*?(\/?)>|<\/g\s*>/gi;
  re.lastIndex = openEnd;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg))) {
    if (match[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) return match.index;
    } else if (match[1] !== '/') {
      depth += 1;
    }
  }
  return -1;
};

/** 展开一层：只处理内部没有平移分组的那些（由内向外）。 */
const flattenOnce = (svg: string): { svg: string; fixed: number } => {
  const edits: Array<{ start: number; end: number; text: string }> = [];
  for (const match of svg.matchAll(/<g\b([^>]*)>/gi)) {
    if (match[0].endsWith('/>')) continue;
    if (!WELL_FORMED_ATTRS_RE.test(match[1])) continue;
    const transform = /\stransform\s*=\s*"([^"]*)"/i.exec(match[1])?.[1];
    if (transform == null) continue;
    const translate = TRANSLATE_RE.exec(transform);
    if (!translate) continue;
    if (UNSAFE_REF_RE.test(match[1])) continue;
    const openStart = match.index ?? 0;
    const openEnd = openStart + match[0].length;
    const closeStart = findGroupClose(svg, openEnd);
    if (closeStart < 0) continue;
    const body = svg.slice(openEnd, closeStart);
    // 内层还有平移分组：先展开内层，本层留到下一轮。
    if (/<g\b[^>]*\stransform\s*=/i.test(body)) continue;
    const tx = Number(translate[1]);
    const ty = translate[2] != null ? Number(translate[2]) : 0;
    const shifted = shiftBody(body, tx, ty);
    if (shifted == null) continue;
    const open = match[0].replace(/\s+transform\s*=\s*"[^"]*"/i, '');
    edits.push({ start: openStart, end: closeStart, text: open + shifted });
  }
  let next = svg;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
  }
  return { svg: next, fixed: edits.length };
};

const flattenSvg = (svg: string): { svg: string; fixed: number } => {
  let next = svg;
  let fixed = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const result = flattenOnce(next);
    if (result.fixed === 0) break;
    next = result.svg;
    fixed += result.fixed;
  }
  return { svg: next, fixed };
};

export const flattenWidgetGroupTranslates = (widgetCode: string): GroupTranslateFlattenResult => {
  if (!/\stransform\s*=\s*"\s*translate\(/i.test(widgetCode)) return { code: widgetCode, fixed: 0 };
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
    const result = flattenSvg(svg);
    fixed += result.fixed;
    return result.svg;
  });
  return fixed === 0 ? { code: widgetCode, fixed: 0 } : { code, fixed };
};
