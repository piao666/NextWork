/**
 * 先写的文字被后画的实心色块盖住、而色块上没有把它重写一遍（2026-11-30 春节旅游
 * 「热门旅游城市双榜」）。
 *
 * 现场：两栏排名卡片先把「名次 + 城市」逐行写好（名次 x=46、城市 x=76），再为了「强调两榜
 * 共同的头部城市」在后面叠了一组 60×28 的实心色块（x=46）和居中的城市名。色块从 x=46 起，
 * 正好盖住名次数字 1 / 3 / 4 / 5 / 6 —— 截图里左栏只剩 2、7、8、9、10。叠上去的城市名还有一
 * 列落在 x=224（本该在右栏 x≥350），整个强调层位置就是错的。
 *
 * SVG 后画的盖在上面，所以「文字 bbox 中心落在一个更晚写的不透明矩形里，且这块矩形上没有同
 * 内容的文字重写」= 读者看不到这段字。普通的「字压框」检查按框内标签放行（色块比字大），
 * 叠字检查只比文字与文字，都查不出来。
 *
 * 判据收窄：
 *   - 只看实心矩形（fill 不是 none / transparent，fill-opacity / opacity 不低于 0.5）；
 *     带 data-x 的数据柱不算（柱上写数值是正常写法，由数据标签检查负责）；
 *   - 矩形整个写在文字之后（源码位置更靠后）；
 *   - 文字中心落在矩形内；
 *   - 矩形之后、范围内没有同内容的文字（重写了就不算丢）。
 * 容器背景（先画、再写字）天然不会命中：它写在文字前面。
 */

export type TextCoverupIssue = {
  kind: 'text-covered-by-later-shape';
  severe: true;
  description: string;
};

/** 校验器解析出的文字；offset 是在 SVG 源码里的位置（书写顺序即绘制顺序）。 */
export type CoverupText = {
  content: string;
  x: number;
  y: number;
  offset: number;
  bbox: { x: number; y: number; w: number; h: number };
};

type SolidRect = { x: number; y: number; w: number; h: number; offset: number };

const MIN_OPACITY = 0.5;

const attr = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? null;

const styleValue = (tag: string, name: string): string | null =>
  new RegExp(`(?:^|[;\\s"])${name}\\s*:\\s*([^;"]+)`, 'i').exec(attr(tag, 'style') ?? '')?.[1]?.trim() ?? null;

const num = (raw: string | null): number | null => {
  if (raw == null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
};

/** `<g fill="…">` 这类继承来的填充：取矩形之前最近一个尚未闭合的 `<g>` 上的 fill。 */
const inheritedFill = (svg: string, offset: number): string | null => {
  const stack: Array<string | null> = [];
  for (const match of svg.slice(0, offset).matchAll(/<g\b([^>]*)>|<\/g>/gi)) {
    if (match[0].startsWith('</')) stack.pop();
    else stack.push(attr(match[1] ?? '', 'fill') ?? styleValue(match[1] ?? '', 'fill'));
  }
  for (let i = stack.length - 1; i >= 0; i -= 1) if (stack[i]) return stack[i];
  return null;
};

const isTransparent = (fill: string | null): boolean =>
  !fill || /^(?:none|transparent)$/i.test(fill.trim()) || /rgba\([^)]*,\s*0(?:\.0*)?\s*\)$/i.test(fill.trim());

const parseSolidRects = (svg: string): SolidRect[] => {
  const rects: SolidRect[] = [];
  for (const match of svg.matchAll(/<rect\b([^>]*)\/?>/gi)) {
    const tag = match[1] ?? '';
    if (attr(tag, 'data-x') != null) continue;
    const x = num(attr(tag, 'x')) ?? 0;
    const y = num(attr(tag, 'y')) ?? 0;
    const w = num(attr(tag, 'width'));
    const h = num(attr(tag, 'height'));
    if (w == null || h == null || !(w > 0) || !(h > 0)) continue;
    const offset = match.index ?? 0;
    const fill = styleValue(tag, 'fill') ?? attr(tag, 'fill') ?? inheritedFill(svg, offset);
    if (isTransparent(fill)) continue;
    const opacity = Math.min(
      num(styleValue(tag, 'fill-opacity') ?? attr(tag, 'fill-opacity')) ?? 1,
      num(styleValue(tag, 'opacity') ?? attr(tag, 'opacity')) ?? 1,
    );
    if (opacity < MIN_OPACITY) continue;
    rects.push({ x, y, w, h, offset });
  }
  return rects;
};

const inside = (px: number, py: number, r: { x: number; y: number; w: number; h: number }): boolean =>
  px > r.x && px < r.x + r.w && py > r.y && py < r.y + r.h;

export const findTextCoverupIssues = (svg: string, texts: readonly CoverupText[]): TextCoverupIssue[] => {
  const rects = parseSolidRects(svg);
  if (rects.length === 0) return [];
  const covered: Array<{ text: CoverupText; rect: SolidRect }> = [];
  for (const text of texts) {
    const cx = text.bbox.x + text.bbox.w / 2;
    const cy = text.bbox.y + text.bbox.h / 2;
    const rect = rects.find(r => r.offset > text.offset && inside(cx, cy, r));
    if (!rect) continue;
    // 色块之后在色块范围里把同一段字重写了：没丢。
    const rewritten = texts.some(other => other.offset > rect.offset && other.content === text.content
      && inside(other.bbox.x + other.bbox.w / 2, other.bbox.y + other.bbox.h / 2, rect));
    if (!rewritten) covered.push({ text, rect });
  }
  if (covered.length === 0) return [];
  const shown = covered.slice(0, 5).map(({ text }) => `「${text.content}」(x=${text.x} y=${text.y})`).join('、');
  return [{
    kind: 'text-covered-by-later-shape',
    severe: true,
    description: `文字 ${shown}${covered.length > 5 ? ` 等 ${covered.length} 处` : ''} 被后面画的实心色块整个盖住，读者看不到。`
      + '强调某项时**不要另画一层色块 + 文字叠在原内容上**（坐标稍错就会盖掉名次、错配内容），'
      + '直接改那一项自己的样式：给它所在的行加浅底色（底色写在文字之前），或把文字加粗；每段内容只写一次。',
  }];
};
