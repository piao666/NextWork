import { CanvasDataLabelGeometry, CanvasLabelGeometry, CanvasLayoutLimits } from '../../../shared/canvas/constants';
import { readCanvasDocumentHtmlFromDisk } from '../canvasDocumentFetcher';
import { type AxisScaleIssue, findAxisScaleIssues } from './widgetAxisScale';
import { type BarAxisOverlapIssue, findBarAxisOverlapIssues } from './widgetBarAxisOverlap';
import { type BriefCoverageIssue, type BriefCoverageNode, findBriefCoverageIssues } from './widgetBriefCoverage';
import { matchDataPointLabels, pointToBoxDistance } from './widgetDataLabelMatch';
import { type DataMarkBoundsIssue, findDataMarkBoundsIssues } from './widgetDataMarkBounds';
import { findGanttLayoutIssues, GanttIssueKind, type GanttLayoutIssue } from './widgetGanttLayout';
import { findLaneAssignmentIssues, type LaneAssignmentIssue } from './widgetLaneAssignment';
import { findPieBoundsIssues, type PieBoundsIssue } from './widgetPieBounds';
import { findPieGeometryIssues, type PieGeometryIssue } from './widgetPieGeometry';
import { findStateTransitionCoverageIssues, type StateTransitionCoverageIssue, StateTransitionIssueKind } from './widgetStateTransitionCoverage';
import { findTextCoverupIssues, type TextCoverupIssue } from './widgetTextCoverup';

/**
 * Canvas Widget 几何校验（2026-11-16 新增）。
 *
 * 背景：提示词里「标签不压线」是形容词式规则，模型心算坐标必然有随机性 ——
 * 2026-11-16 实测两张状态机，「支付」标签压在连线中点、「超时」标签贴着横线、
 * 「超时未支付」标签贴着节点框边。这是第八次同类教训：坐标计算靠提示词约束
 * 上限约 70%，剩下的漏必须代码兜底。
 *
 * 挂载点：openclawRuntimeAdapter 的 handleChatFinal —— 本轮有 show_widget
 * 调用时，读 canvas 文档 HTML，提取 SVG 做几何校验；发现重叠则走
 * maybeAutoRetryTurn 重驱（与裸 SVG 检测同一条链路），重发时把结构化错误
 * （哪个标签、和哪条线/框、差多少像素）带给模型，模型修正一次就过。
 *
 * 校验范围（刻意取窄，只查实测踩过坑的形态）：
 *   1. 文字 bbox 与线段相交（标签压线）
 *   2. 文字 bbox 与节点框相交（标签贴框/文字溢出框）
 *   3. 文字 bbox 超出 viewBox（越界）
 *   4. 带 marker-end 的连线终点没落在任何节点边上（箭头悬空 / 扎进框里，2026-11-20）
 *   5. 文字与文字互相重叠（2026-11-23 柱线组合图「78元」「1.8万单」叠字）
 *   6. 数据折线穿过文字（2026-11-23 同一现场；只认串起 data-x 数据点的折线）
 *   7. 饼图 / 环形图分段（2026-11-24 会话 d17cc773：path 圆弧手算扇形画坏一段；见 widgetPieGeometry）
 *   8. 数据点 / 柱顶与所属 y 轴刻度不符（2026-11-25 双轴图折线按另一套比例尺画；见 widgetAxisScale）
 *   9. 画布过宽 / 文字过小（2026-11-25 会话 cf018a82：viewBox 宽 2800 被缩到卡片宽，字只剩 3–6px）
 *  10. 不带箭头的连线留了悬空线头（2026-11-25 分层架构总线停在空白处 / 多伸出一截）
 *  11. 箭头指向空白、孤立节点（2026-11-25「下单到支付」泳道图：箭头停在泳道中间、「超时未付」无连线）
 *  12. 连线大面积漏画、箭头短到看不见（2026-11-25 会话 7ece4db7 退款图：8 个节点只画了 2 根箭头）
 *  13. 判定菱形缺入边 / 缺出边、「是 / 否」没挂在菱形出边上（2026-11-26 诊断包 fef1484c 登录图）
 *  14. 数据点 / 折线顶点跑出绘图区、数据图漏写 data-x / data-y（2026-11-26 诊断包 b765184e；见 widgetDataMarkBounds）
 *  15. 流程图漏画说明书里的节点 / 连线、节点框里没有文字（2026-11-26 会话 5c1b705d；见 widgetBriefCoverage、
 *      validateSvgAgainstBrief）
 *  16. 泳道图节点画进了说明书没指定的泳道（2026-11-27 会话 6b3aed25；见 widgetLaneAssignment）
 *  17. 数据柱盖住 y 轴刻度（2026-12-02 诊断包 d922c759：首根强调柱排到轴左边；见 widgetBarAxisOverlap）
 *
 * 不查：颜色、token、语义 —— 那些提示词已覆盖且不影响可读性。
 */

interface SvgTextElement {
  content: string;
  x: number;
  y: number;
  fontSize: number;
  anchor: 'start' | 'middle' | 'end';
  /** 估算 bbox：x, y, width, height（y 是基线，bbox 上移 fontSize*0.8）。 */
  bbox: { x: number; y: number; w: number; h: number };
  /** 在 SVG 源码里的位置：书写顺序即绘制顺序，后写的盖在上面（见 widgetTextCoverup）。 */
  offset: number;
}

interface SvgRectElement {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SvgLineElement {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /**
   * 是否带箭头（自身或外层 `<g>` 上的 marker-end / marker-start，`none` 不算）。
   * 2026-11-17（会话 b7027e6e）：只有带箭头的线才是流程图「连线」，标签压线检查
   * 只对它做；坐标轴 / 网格线 / 图例色块都不带箭头，贴着它们写字是数据图正常排版。
   */
  hasArrow: boolean;
  /** 元素上 `mask="url(#id)"` 引用的遮罩 id（见 widgetLabelLineGap：压字处的线被挖掉）。 */
  maskId?: string;
}

export interface CanvasGeometryIssue {
  kind:
    | 'text-line-overlap'
    | 'text-rect-overlap'
    | 'text-outside-viewbox'
    | 'text-tight-gap'
    | 'text-text-overlap'
    | 'data-line-through-text'
    | 'data-label-detached'
    | 'connector-endpoint-off-node'
    | 'connector-dangling-end'
    | 'connector-endpoint-dangling'
    | 'connector-too-short'
    | 'connector-self-loop'
    | 'node-isolated'
    | 'decision-branch-missing'
    | 'decision-port-reused'
    | 'branch-label-misplaced'
    | 'connector-through-node'
    | 'connector-hugs-node'
    | 'node-overlap'
    | 'node-outside-container'
    | 'viewbox-too-wide'
    | 'text-too-small'
    | PieGeometryIssue['kind']
    | PieBoundsIssue['kind']
    | 'node-empty'
    | AxisScaleIssue['kind']
    | DataMarkBoundsIssue['kind']
    | BriefCoverageIssue['kind']
    | StateTransitionCoverageIssue['kind']
    | GanttLayoutIssue['kind']
    | LaneAssignmentIssue['kind']
    | TextCoverupIssue['kind']
    | BarAxisOverlapIssue['kind'];
  description: string;
  /**
   * 给写说明书的对话模型看的说法（不带坐标，点名节点文字）；formatGeometryIssuesForBrief 优先用它。
   * 2026-11-27 会话 b5b5f7d0：「连线从无关节点中间穿过」只有坐标没有节点名，委派反馈剥掉坐标后
   * 只剩一句泛泛的话，对话模型照抄进说明书，出图模型不知道是哪根线、两版同样的错。
   */
  briefHint?: string;
  /**
   * 严重问题：用户一眼能看出来的错（字出画布、字压进节点框、线穿过字）。
   * 不严重的是「离得太近」类（标签距线 < 12px、窄间隙、端点差几像素）——
   * 出图委派模式下只有严重问题才触发几何重驱，见 openclawRuntimeAdapter。
   */
  severe: boolean;
}

export interface CanvasGeometryReport {
  documentPath: string;
  issues: CanvasGeometryIssue[];
}

/**
 * 流程语义类问题：连线连错 / 漏画、判定缺分支、「是 / 否」挂错（2026-11-26 诊断包 fef1484c）。
 * 与「离得太近」「压线」不同，这类错误让图**读出来的流程是错的**。比较两版图的好坏时不能只看
 * severe 总数：现场修复版 severe 13→6 被采用，但连线一直是错的。
 */
export const FLOW_SEMANTIC_ISSUE_KINDS: ReadonlySet<CanvasGeometryIssue['kind']> = new Set<CanvasGeometryIssue['kind']>([
  'decision-branch-missing',
  'decision-port-reused',
  'branch-label-misplaced',
  'node-isolated',
  'connector-endpoint-dangling',
  'connector-self-loop',
  'node-empty',
  'node-missing',
  'brief-edge-missing',
  StateTransitionIssueKind.ActionAsNode,
  StateTransitionIssueKind.Missing,
  StateTransitionIssueKind.LabelMissing,
  StateTransitionIssueKind.RouteShared,
  StateTransitionIssueKind.EntryInvalid,
  'node-wrong-lane',
]);

export const countFlowSemanticIssues = (issues: readonly CanvasGeometryIssue[]): number =>
  issues.filter(issue => FLOW_SEMANTIC_ISSUE_KINDS.has(issue.kind)).length;

/**
 * 连线走向类问题：关思考逐点挪坐标修不好，要重新规划连线从哪个顶点引出、走哪条通道
 * （2026-11-27 会话 b5b5f7d0：登录图「是」出边直穿错误框，关思考快速重画两版同一个结构）。
 * 不算流程语义问题（流程读出来没错），只用来决定同轮重画要不要开思考。
 */
export const CONNECTOR_ROUTING_ISSUE_KINDS: ReadonlySet<CanvasGeometryIssue['kind']> = new Set<CanvasGeometryIssue['kind']>([
  'connector-through-node',
  // 2026-12-08 诊断包 8425f413：贴边同样要换通道，逐点挪坐标修不好。
  'connector-hugs-node',
]);

export const countConnectorRoutingIssues = (issues: readonly CanvasGeometryIssue[]): number =>
  issues.filter(issue => CONNECTOR_ROUTING_ISSUE_KINDS.has(issue.kind)).length;

const SVG_TEXT_RE = /<text\b([^>]*)>([^<]*)<\/text>/gi;
const SVG_RECT_RE = /<rect\b([^>]*)\/?>/gi;
const SVG_LINE_RE = /<line\b([^>]*)\/?>/gi;
const SVG_PATH_LINE_RE = /<path\b([^>]*\bd="([^"]*)"[^>]*)\/?>/gi;
const VIEWBOX_RE = /viewBox="0 0 ([\d.]+) ([\d.]+)"/i;

const num = (attrs: string, name: string): number | null => {
  const match = new RegExp(`\\b${name}="(-?[\\d.]+)"`).exec(attrs);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
};

/** 数值同源见 shared/canvas/constants 的 CanvasLabelGeometry（提示词也引用它）。 */
const LABEL_OFFSET_FROM_VERTICAL_LINE_PX = CanvasLabelGeometry.VerticalLineLabelOffsetPx;
const LABEL_OFFSET_FROM_HORIZONTAL_LINE_PX = CanvasLabelGeometry.HorizontalLineLabelOffsetPx;

/** 属性优先，其次 `style="font-size:12px"`（模型两种写法都常见）。 */
const readFontSize = (attrs: string): number | null => {
  const fromAttr = num(attrs, 'font-size');
  if (fromAttr != null) return fromAttr;
  const styleMatch = /font-size\s*:\s*([\d.]+)px/i.exec(attrs);
  if (!styleMatch) return null;
  const value = Number.parseFloat(styleMatch[1]);
  return Number.isFinite(value) ? value : null;
};

const hasCentralBaseline = (attrs: string): boolean =>
  /dominant-baseline\s*[=:]\s*"?(?:central|middle)/i.test(attrs);

/** 中文/全角按字号 × 1，英文数字按字号 × 0.6（与常驻规范同一算法）。 */
const estimateTextWidth = (text: string, fontSize: number): number => {
  let width = 0;
  for (const char of text) {
    width += /[\u2e80-\ufeff]/.test(char) ? fontSize : fontSize * 0.6;
  }
  return width;
};

const readTextAnchor = (attrs: string): SvgTextElement['anchor'] | null =>
  (/text-anchor\s*[=:]\s*"?(start|middle|end)/.exec(attrs)?.[1] as SvgTextElement['anchor'] | undefined) ?? null;

/** 自身声明的竖向基线：central/middle → true，其他值 → false，没写 → null（继承外层 `<g>`）。 */
const readCentralBaseline = (attrs: string): boolean | null => {
  if (!/dominant-baseline\s*[=:]/i.test(attrs)) return null;
  return hasCentralBaseline(attrs);
};

const STYLE_BLOCK_RE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const CSS_RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
const CLASS_ATTR_RE = /\bclass\s*=\s*"([^"]*)"/i;

/**
 * `<style>` 里单类选择器（`.node-text { … }`）的声明，按类名索引。
 *
 * 2026-11-26 诊断包 dff1fab5（6 层组织架构图）：出图模型把 `text-anchor:middle;
 * dominant-baseline:central` 写在 `.node-text` 类里，原先只读元素自身属性和外层 `<g>`，
 * 居中的「集团总部战略决策与运营管理委员会」被当成左对齐，判「压住不属于它的节点框」
 * （severe），一张合格的图被几何重驱重画，重画又连续超时 10 分钟，用户最后什么图都没拿到。
 *
 * 只认 `.类名`（可逗号并列、可带 `text` 前缀如 `text.label`）；后代、伪类等复杂选择器跳过，
 * 宁可漏认（退回原判据）也不把规则套到不相干的元素上。同类多条规则按出现顺序后者覆盖前者。
 */
const parseClassStyles = (svg: string): Map<string, string> => {
  const styles = new Map<string, string>();
  STYLE_BLOCK_RE.lastIndex = 0;
  let block: RegExpExecArray | null;
  while ((block = STYLE_BLOCK_RE.exec(svg))) {
    const css = (block[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
    CSS_RULE_RE.lastIndex = 0;
    let rule: RegExpExecArray | null;
    while ((rule = CSS_RULE_RE.exec(css))) {
      const declarations = rule[2] ?? '';
      for (const selector of (rule[1] ?? '').split(',')) {
        const className = /^\s*(?:text)?\.([\w-]+)\s*$/.exec(selector)?.[1];
        if (!className) continue;
        styles.set(className, `${styles.get(className) ?? ''};${declarations}`);
      }
    }
  }
  return styles;
};

/** 元素 class 命中的 `<style>` 声明拼成一段（读排版属性用，同 inline style 的写法）。 */
const classStyleOf = (attrs: string, classStyles: Map<string, string>): string => {
  if (classStyles.size === 0) return '';
  const classes = CLASS_ATTR_RE.exec(attrs)?.[1]?.trim().split(/\s+/) ?? [];
  return classes.map(name => classStyles.get(name) ?? '').filter(Boolean).join(';');
};

/**
 * 文字排版属性按 SVG 规则从外层 `<g>` 继承（2026-11-25 诊断包 a956a423）：登录流程图把
 * `text-anchor="middle"` 写在包住全部节点文字的 `<g>` 上，原先只读 `<text>` 自身属性，
 * 居中文字被当成左对齐算 bbox，「账号密码正确？」被判压住右侧连线（severe），一张合格的
 * 图因此被几何重驱重画。字号、基线同理。
 *
 * 优先级：元素自身属性 / inline style → 元素 class 的 `<style>` 规则 → 外层 `<g>`
 * （`<g>` 自己的 class 规则也算它的声明）。
 */
export const parseTextElements = (svg: string): SvgTextElement[] => {
  const texts: SvgTextElement[] = [];
  const classStyles = parseClassStyles(svg);
  const withClassStyle = <T>(read: (attrs: string) => T | null) => (attrs: string): T | null =>
    read(attrs) ?? read(classStyleOf(attrs, classStyles));
  const readAnchorWithClass = withClassStyle(readTextAnchor);
  const readCentralWithClass = withClassStyle(readCentralBaseline);
  const readFontSizeWithClass = withClassStyle(readFontSize);
  const inheritedAnchor = buildInheritedGroupValueLookup(svg, readAnchorWithClass);
  const inheritedCentral = buildInheritedGroupValueLookup(svg, readCentralWithClass);
  const inheritedFontSize = buildInheritedGroupValueLookup(svg, readFontSizeWithClass);
  // 外层 `<g>` 带 transform 的文字坐标不在根坐标系里（2026-11-27 诊断包「饼图异常」：图例项各包一层
  // translate、局部坐标全是 (18,10)，被当成 5 段字叠在一起报 10 条 severe）。出图流水线会先把
  // 平移分组展开（widgetGroupTranslateFlatten），展不开的按字面值比只会误报 —— 跳过。
  const inheritedTransform = buildInheritedGroupValueLookup(
    svg,
    attrs => (/\stransform\s*=\s*"\s*[^"\s]/i.test(attrs) ? true : null),
  );
  let match: RegExpExecArray | null;
  SVG_TEXT_RE.lastIndex = 0;
  while ((match = SVG_TEXT_RE.exec(svg))) {
    const attrs = match[1] ?? '';
    const content = (match[2] ?? '').trim();
    if (!content) continue;
    const x = num(attrs, 'x');
    const y = num(attrs, 'y');
    if (x == null || y == null) continue;
    const offset = match.index;
    if (inheritedTransform(offset)) continue;
    const fontSize = readFontSizeWithClass(attrs) ?? inheritedFontSize(offset) ?? 13;
    const anchor = readAnchorWithClass(attrs) ?? inheritedAnchor(offset) ?? 'start';
    const centralBaseline = readCentralWithClass(attrs) ?? inheritedCentral(offset) ?? false;
    const width = estimateTextWidth(content, fontSize);
    const bboxH = fontSize * 1.1;
    const transform = /\btransform\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]?.trim();
    if (transform) {
      // 2026-11-22 测试包现场（会话 8e32bbf7）：折线图 y 轴标题「订单量（单）」写成
      // rotate(-90 20 254)，原先按横排算 bbox（x=-11）判「超出画布」，趋势图因此被
      // 几何重驱白画一遍。绕自身锚点转 ±90° 的居中文字按竖排 bbox 算；其他 transform
      // 坐标不在根坐标系里，按字面值比只会误报 —— 跳过这段文字。
      const rotate = /^rotate\(\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+(-?[\d.]+)\s*\)$/i.exec(transform);
      const angle = rotate ? Math.abs(Number.parseFloat(rotate[1])) % 360 : NaN;
      const isVerticalCentered = rotate != null && anchor === 'middle'
        && (angle === 90 || angle === 270)
        && Number.parseFloat(rotate[2]) === x && Number.parseFloat(rotate[3]) === y;
      if (!isVerticalCentered) continue;
      texts.push({
        content,
        x,
        y,
        fontSize,
        anchor,
        bbox: { x: x - bboxH / 2, y: y - width / 2, w: bboxH, h: width },
        offset,
      });
      continue;
    }
    const bboxX = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
    // central 基线时 y 是文字竖向中心；默认基线时 y 是基线（字身大部分在上方）。
    const bboxY = centralBaseline ? y - bboxH / 2 : y - fontSize * 0.8;
    texts.push({
      content,
      x,
      y,
      fontSize,
      anchor,
      bbox: { x: bboxX, y: bboxY, w: width, h: bboxH },
      offset,
    });
  }
  return texts;
};

const parseRectElements = (svg: string): SvgRectElement[] => {
  const rects: SvgRectElement[] = [];
  let match: RegExpExecArray | null;
  SVG_RECT_RE.lastIndex = 0;
  while ((match = SVG_RECT_RE.exec(svg))) {
    const attrs = match[1] ?? '';
    const x = num(attrs, 'x');
    const y = num(attrs, 'y');
    const w = num(attrs, 'width');
    const h = num(attrs, 'height');
    if (x == null || y == null || w == null || h == null) continue;
    if (w <= 0 || h <= 0) continue;
    rects.push({ x, y, w, h });
  }
  return rects;
};

/** 元素上的 `mask="url(#id)"`（属性或 style 写法）。 */
const MASK_REF_RE = /\bmask\s*[=:]\s*"?\s*url\(\s*#([^)\s]+)\s*\)/i;
const MARKER_ATTR_RE = /\bmarker-(?:end|start)\s*[=:]\s*"?\s*([^";\s]+)/i;
/** 只认终点箭头：端点贴边检查查的是箭头尖所在的那一端。 */
export const MARKER_END_ATTR_RE = /\bmarker-end\s*[=:]\s*"?\s*([^";\s]+)/i;
const G_TAG_RE = /<g\b([^>]*)>|<\/g>/gi;

/** 元素自身的箭头声明：`url(#…)` → true，`none` → false，没写 → null（继承外层 `<g>`）。 */
export const readOwnMarker = (attrs: string, markerRe: RegExp = MARKER_ATTR_RE): boolean | null => {
  const match = markerRe.exec(attrs);
  if (!match) return null;
  return match[1].toLowerCase() !== 'none';
};

/**
 * 某个偏移处从外层 `<g>` 继承到的属性值：就近声明过该属性的 `<g>` 优先，都没声明 → null。
 * 正则级的栈扫描：模型产出的 SVG 嵌套很浅，够用；不做完整 XML 解析。
 */
const buildInheritedGroupValueLookup = <T>(
  svg: string,
  read: (attrs: string) => T | null,
): ((offset: number) => T | null) => {
  const events: Array<{ offset: number; open: boolean; value: T | null }> = [];
  const gTagRe = new RegExp(G_TAG_RE.source, G_TAG_RE.flags);
  let match: RegExpExecArray | null;
  while ((match = gTagRe.exec(svg))) {
    const isClose = match[0].startsWith('</');
    const selfClosing = !isClose && /\/\s*>$/.test(match[0]);
    if (selfClosing) continue;
    events.push({
      offset: match.index,
      open: !isClose,
      value: isClose ? null : read(match[1] ?? ''),
    });
  }
  return (offset: number) => {
    const stack: Array<T | null> = [];
    for (const event of events) {
      if (event.offset >= offset) break;
      if (event.open) stack.push(event.value);
      else stack.pop();
    }
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i] !== null) return stack[i];
    }
    return null;
  };
};

/** 某个偏移处是否处在带箭头的 `<g>` 里（就近的 `<g>` 声明优先，`none` 可覆盖外层）。 */
export const buildInheritedMarkerLookup = (
  svg: string,
  markerRe: RegExp = MARKER_ATTR_RE,
): ((offset: number) => boolean) => {
  const lookup = buildInheritedGroupValueLookup(svg, attrs => readOwnMarker(attrs, markerRe));
  return (offset: number) => lookup(offset) ?? false;
};

const parseLineElements = (svg: string): SvgLineElement[] => {
  const lines: SvgLineElement[] = [];
  const inheritsArrow = buildInheritedMarkerLookup(svg);
  const resolveArrow = (attrs: string, offset: number): boolean => {
    const own = readOwnMarker(attrs);
    return own ?? inheritsArrow(offset);
  };
  const maskOf = (attrs: string): { maskId?: string } => {
    const maskId = MASK_REF_RE.exec(attrs)?.[1];
    return maskId ? { maskId } : {};
  };
  let match: RegExpExecArray | null;
  SVG_LINE_RE.lastIndex = 0;
  while ((match = SVG_LINE_RE.exec(svg))) {
    const attrs = match[1] ?? '';
    const x1 = num(attrs, 'x1');
    const y1 = num(attrs, 'y1');
    const x2 = num(attrs, 'x2');
    const y2 = num(attrs, 'y2');
    if (x1 == null || y1 == null || x2 == null || y2 == null) continue;
    if (x1 === x2 && y1 === y2) continue;
    lines.push({ x1, y1, x2, y2, hasArrow: resolveArrow(attrs, match.index), ...maskOf(attrs) });
  }
  // path 里的 M x,y L x,y / H / V 直线段也算线（模型常用 path 画连线）。
  // 2026-11-26 会话 94266bd2：原先只取起点和终点连成一条线，回退折线
  // `M481,184 L481,208 L332,208 L332,74` 被当成斜线 (481,184)→(332,74)，斜穿「支付失败」
  // 被判压线。能按 M/L/H/V 逐段解析的按真实折线段拆开；带曲线的仍按首尾近似。
  SVG_PATH_LINE_RE.lastIndex = 0;
  while ((match = SVG_PATH_LINE_RE.exec(svg))) {
    const d = match[2] ?? '';
    const hasArrow = resolveArrow(match[1] ?? '', match.index);
    // 闭合 path 是形状（菱形 / 多边形节点），不是连线。
    if (/[Zz]/.test(d)) continue;
    // 一个 path 里有多段（`M… L… M… L…`）时逐段解析：tracePathPoints 会把后一段的 M 当成 L，
    // 凭空连出一条图上没有的线。相对 m 起头的后续段定位不了，退回首尾近似。
    const subpaths = /m/.test(d) ? [d] : d.split(/(?=M)/).filter(part => part.trim());
    const traced = subpaths.map(tracePathPoints);
    if (traced.length > 0 && traced.every(points => points != null)) {
      for (const points of traced) {
        for (let i = 0; points && i + 1 < points.length; i += 1) {
          const [x1, y1] = points[i];
          const [x2, y2] = points[i + 1];
          if (x1 === x2 && y1 === y2) continue;
          lines.push({ x1, y1, x2, y2, hasArrow, ...maskOf(match[1] ?? '') });
        }
      }
      continue;
    }
    const coords = /M\s*(-?[\d.]+)[,\s]+(-?[\d.]+)([\s,]*[LHVlhv][\s,]*-?[\d.]+[\s,]+-?[\d.]+)+/.exec(d);
    if (!coords) continue;
    const startX = Number.parseFloat(coords[1]);
    const startY = Number.parseFloat(coords[2]);
    // 从整段 d 里抓最后两个数字作为终点（H/V 单坐标命令后仍以数字结尾）。
    const numbers = d.match(/-?[\d.]+/g);
    if (!numbers || numbers.length < 4) continue;
    const endX = Number.parseFloat(numbers[numbers.length - 2]);
    const endY = Number.parseFloat(numbers[numbers.length - 1]);
    if (!Number.isFinite(startX) || !Number.isFinite(startY)
      || !Number.isFinite(endX) || !Number.isFinite(endY)) continue;
    if (startX === endX && startY === endY) continue;
    lines.push({ x1: startX, y1: startY, x2: endX, y2: endY, hasArrow, ...maskOf(match[1] ?? '') });
  }
  // polyline 同样逐段算（2026-11-27「采购申请审批泳道图」：H-V 折线连线压在泳道名上，
  // 原先只认 line / path，折线压字完全查不到）。
  for (const polyline of svg.matchAll(/<polyline\b([^>]*)\/?>/gi)) {
    const attrs = polyline[1] ?? '';
    const points = parsePointList(/\bpoints="([^"]*)"/.exec(attrs)?.[1] ?? '');
    const hasArrow = resolveArrow(attrs, polyline.index ?? 0);
    for (let i = 0; i + 1 < points.length; i += 1) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[i + 1];
      if (x1 === x2 && y1 === y2) continue;
      lines.push({ x1, y1, x2, y2, hasArrow, ...maskOf(attrs) });
    }
  }
  return lines;
};

/**
 * 连线终点贴边检查（2026-11-20）。
 *
 * 背景：提示词只要求「端点抄节点边中点」，没有代码兜底。实测 11-20 电商架构图三根
 * 层间箭头终点 y=178 / 330 / 482，而下一层容器顶边是 182 / 334 / 486 —— 每根都悬空
 * 4px，肉眼看就是「线断了」。
 *
 * 判据（刻意取窄，只抓「差一点没接上 / 扎进框里」）：
 *   - 只查带 `marker-end` 的线（自身或继承外层 `<g>`），箭头尖在终点；
 *   - 终点落在任一形状（rect / polygon / circle）边界 ±ENDPOINT_ON_EDGE_TOLERANCE_PX
 *     内即通过 —— 外层容器也算，层间箭头指向层容器是合法写法；
 *   - 否则若终点离某个形状边界 ≤ ENDPOINT_NEAR_MISS_PX，判为「差一点没接上」报错；
 *   - 离所有形状都很远（坐标轴箭头、指向空白的示意箭头）不报，避免数据图误报。
 * 曲线 path（C/Q/A 等）终点不好算，跳过；`<defs>` / `<marker>` 里的形状不算节点。
 *
 * 阈值取 16（2026-11-20 用本机 239 份历史 widget 回放定的）：命中的 38 份里，3–14px
 * 几乎全是真缺口（主力是模型「给箭头留位置」把终点少写 3–8px，refX 又把箭头尖放在
 * 终点，于是肉眼可见断开）；18–22px 开始混入泳道背景框这类不相干形状，判不准，放过。
 */
export const ENDPOINT_ON_EDGE_TOLERANCE_PX = 2;
export const ENDPOINT_NEAR_MISS_PX = 16;

interface ArrowEndpoint {
  /** 终点前一个点（用于描述）。 */
  fromX: number;
  fromY: number;
  x: number;
  y: number;
}

export type Shape =
  | { kind: 'rect'; x: number; y: number; w: number; h: number }
  | { kind: 'polygon'; points: Array<[number, number]> }
  | { kind: 'circle'; cx: number; cy: number; r: number };

export const stripDefinitions = (svg: string): string =>
  svg.replace(/<defs\b[\s\S]*?<\/defs>/gi, '').replace(/<marker\b[\s\S]*?<\/marker>/gi, '');

/** 只支持 M/L/H/V/Z（大小写）；遇到曲线 / 圆弧返回 null，交给提示词约束。 */
export const tracePathPoints = (d: string): Array<[number, number]> | null => {
  const tokens = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g);
  if (!tokens) return null;
  const points: Array<[number, number]> = [];
  let command = '';
  let x = 0;
  let y = 0;
  let index = 0;
  const next = (): number | null => {
    const token = tokens[index];
    if (token == null || /[A-Za-z]/.test(token)) return null;
    index += 1;
    const value = Number.parseFloat(token);
    return Number.isFinite(value) ? value : null;
  };
  while (index < tokens.length) {
    const token = tokens[index];
    if (/[A-Za-z]/.test(token)) {
      if (!/[MLHVZmlhvz]/.test(token)) return null;
      command = token;
      index += 1;
      if (command === 'Z' || command === 'z') {
        if (points.length > 0) points.push([...points[0]]);
        continue;
      }
    }
    const relative = command === command.toLowerCase();
    switch (command.toUpperCase()) {
      case 'M':
      case 'L': {
        const nx = next();
        const ny = next();
        if (nx == null || ny == null) return null;
        x = relative && points.length > 0 ? x + nx : nx;
        y = relative && points.length > 0 ? y + ny : ny;
        points.push([x, y]);
        // M 之后的隐式坐标对按 L 处理。
        if (command === 'M') command = 'L';
        if (command === 'm') command = 'l';
        break;
      }
      case 'H': {
        const nx = next();
        if (nx == null) return null;
        x = relative ? x + nx : nx;
        points.push([x, y]);
        break;
      }
      case 'V': {
        const ny = next();
        if (ny == null) return null;
        y = relative ? y + ny : ny;
        points.push([x, y]);
        break;
      }
      default:
        return null;
    }
  }
  return points.length >= 2 ? points : null;
};

const parsePointList = (raw: string): Array<[number, number]> => {
  const numbers = (raw.match(/-?\d*\.?\d+/g) ?? []).map(Number.parseFloat);
  const points: Array<[number, number]> = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    if (Number.isFinite(numbers[i]) && Number.isFinite(numbers[i + 1])) {
      points.push([numbers[i], numbers[i + 1]]);
    }
  }
  return points;
};

const toEndpoint = (points: Array<[number, number]>): ArrowEndpoint | null => {
  if (points.length < 2) return null;
  const [x, y] = points[points.length - 1];
  const [fromX, fromY] = points[points.length - 2];
  if (fromX === x && fromY === y) return null;
  return { fromX, fromY, x, y };
};

/** 所有带箭头连线（自身或继承 marker-end）的折点序列；曲线 path 跳过。 */
const parseArrowConnectors = (svg: string): Array<Array<[number, number]>> => {
  const inheritsEndArrow = buildInheritedMarkerLookup(svg, MARKER_END_ATTR_RE);
  const hasEndArrow = (attrs: string, offset: number): boolean =>
    readOwnMarker(attrs, MARKER_END_ATTR_RE) ?? inheritsEndArrow(offset);
  const connectors: Array<Array<[number, number]>> = [];
  const elementRe = /<(line|path|polyline)\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = elementRe.exec(svg))) {
    const tag = match[1].toLowerCase();
    const attrs = match[2] ?? '';
    if (!hasEndArrow(attrs, match.index)) continue;
    let points: Array<[number, number]> | null = null;
    if (tag === 'line') {
      const x1 = num(attrs, 'x1');
      const y1 = num(attrs, 'y1');
      const x2 = num(attrs, 'x2');
      const y2 = num(attrs, 'y2');
      if (x1 != null && y1 != null && x2 != null && y2 != null) points = [[x1, y1], [x2, y2]];
    } else if (tag === 'path') {
      const d = /\bd="([^"]*)"/.exec(attrs)?.[1];
      if (d) points = tracePathPoints(d);
    } else {
      const raw = /\bpoints="([^"]*)"/.exec(attrs)?.[1];
      if (raw) points = parsePointList(raw);
    }
    if (points && points.length >= 2) connectors.push(points);
  }
  return connectors;
};

const parseArrowEndpoints = (svg: string): ArrowEndpoint[] => parseArrowConnectors(svg)
  .map(toEndpoint)
  .filter((endpoint): endpoint is ArrowEndpoint => endpoint != null);

/** 四个顶点正好是外接框四边中点（±2px）的菱形。 */
const isDiamond = (points: Array<[number, number]>): boolean => {
  if (points.length !== 4) return false;
  const xs = points.map(([px]) => px);
  const ys = points.map(([, py]) => py);
  const [x1, x2, y1, y2] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const [cx, cy] = [(x1 + x2) / 2, (y1 + y2) / 2];
  return ([[cx, y1], [x2, cy], [cx, y2], [x1, cy]] as Array<[number, number]>)
    .every(([mx, my]) => points.some(([px, py]) => Math.abs(px - mx) <= 2 && Math.abs(py - my) <= 2));
};

export const parseShapes = (svg: string): Shape[] => {
  const shapes: Shape[] = parseRectElements(svg).map(rect => ({ kind: 'rect' as const, ...rect }));
  let match: RegExpExecArray | null;
  const polygonRe = /<polygon\b([^>]*)\/?>/gi;
  while ((match = polygonRe.exec(svg))) {
    const raw = /\bpoints="([^"]*)"/.exec(match[1] ?? '')?.[1];
    const points = raw ? parsePointList(raw) : [];
    if (points.length >= 3) shapes.push({ kind: 'polygon', points });
  }
  // 菱形常写成闭合 path（`M614,92 L670,124 L614,156 L558,124 Z`）。2026-11-26 会话 94266bd2：
  // 只认 <polygon> 时，终点贴边 / 布局 / 连通性检查都看不见这种菱形，箭头从菱形顶点画到
  // 菱形中心、判定节点没有出边全部漏报。只收菱形（四个顶点在外接框
  // 四边中点）：漏斗图的梯形层也是闭合 path，它的引出线本来就停在旁注文字前，算成节点会误报悬空。
  const closedPathRe = /<path\b[^>]*\bd="([^"]*[Zz][^"]*)"/gi;
  while ((match = closedPathRe.exec(svg))) {
    const points = tracePathPoints(match[1]);
    // tracePathPoints 遇 Z 会把首点再推一次：去掉闭合重复点。
    const vertices = points && points.length >= 2
      && points[0][0] === points[points.length - 1][0] && points[0][1] === points[points.length - 1][1]
      ? points.slice(0, -1)
      : points;
    if (vertices && isDiamond(vertices)) shapes.push({ kind: 'polygon', points: vertices });
  }
  const circleRe = /<circle\b([^>]*)\/?>/gi;
  while ((match = circleRe.exec(svg))) {
    const attrs = match[1] ?? '';
    const cx = num(attrs, 'cx');
    const cy = num(attrs, 'cy');
    const r = num(attrs, 'r');
    if (cx != null && cy != null && r != null && r > 0) shapes.push({ kind: 'circle', cx, cy, r });
  }
  return shapes;
};

/** 点到线段的最近点。 */
const closestOnSegment = (
  px: number, py: number, ax: number, ay: number, bx: number, by: number,
): [number, number] => {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return [ax + t * dx, ay + t * dy];
};

/** 点到形状**边界**的最近点（不论点在形状内外）。 */
export const closestOnShapeBoundary = (px: number, py: number, shape: Shape): [number, number] => {
  if (shape.kind === 'circle') {
    const dx = px - shape.cx;
    const dy = py - shape.cy;
    const length = Math.hypot(dx, dy);
    if (length === 0) return [shape.cx, shape.cy - shape.r];
    return [shape.cx + (dx / length) * shape.r, shape.cy + (dy / length) * shape.r];
  }
  const points: Array<[number, number]> = shape.kind === 'rect'
    ? [[shape.x, shape.y], [shape.x + shape.w, shape.y], [shape.x + shape.w, shape.y + shape.h], [shape.x, shape.y + shape.h]]
    : shape.points;
  let best: [number, number] = points[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    const candidate = closestOnSegment(px, py, ax, ay, bx, by);
    const distance = Math.hypot(candidate[0] - px, candidate[1] - py);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
};

const describeShape = (shape: Shape): string => {
  if (shape.kind === 'rect') return `矩形 (x=${shape.x} y=${shape.y} w=${shape.w} h=${shape.h})`;
  if (shape.kind === 'circle') return `圆 (cx=${shape.cx} cy=${shape.cy} r=${shape.r})`;
  return `多边形 (${shape.points.map(([x, y]) => `${x},${y}`).join(' ')})`;
};

const formatCoord = (value: number): string => String(Math.round(value * 10) / 10);

const findConnectorEndpointIssues = (svg: string): CanvasGeometryIssue[] => {
  const body = stripDefinitions(svg);
  // 带 transform 的形状 / 连线坐标不在根坐标系里，按字面值比会误报 —— 整图跳过。
  // （旋转文字如 y 轴单位只作用于 <text>，不影响本检查。）
  if (/<(?:g|rect|line|path|polyline|polygon|circle)\b[^>]*\btransform\s*=/i.test(body)) return [];
  const shapes = parseShapes(body);
  if (shapes.length === 0) return [];
  const issues: CanvasGeometryIssue[] = [];
  for (const endpoint of parseArrowEndpoints(body)) {
    let nearest: { shape: Shape; point: [number, number]; distance: number } | null = null;
    for (const shape of shapes) {
      const point = closestOnShapeBoundary(endpoint.x, endpoint.y, shape);
      const distance = Math.hypot(point[0] - endpoint.x, point[1] - endpoint.y);
      if (!nearest || distance < nearest.distance) nearest = { shape, point, distance };
    }
    if (!nearest || nearest.distance <= ENDPOINT_ON_EDGE_TOLERANCE_PX) continue;
    if (nearest.distance > ENDPOINT_NEAR_MISS_PX) continue;
    issues.push({
      kind: 'connector-endpoint-off-node',
      severe: false,
      description: `带箭头连线 (${formatCoord(endpoint.fromX)},${formatCoord(endpoint.fromY)})→(${formatCoord(endpoint.x)},${formatCoord(endpoint.y)}) 的终点没落在节点边上：距${describeShape(nearest.shape)}的边 ${nearest.distance.toFixed(0)}px，箭头会悬空或扎进框里。终点请改为 (${formatCoord(nearest.point[0])},${formatCoord(nearest.point[1])})（该形状边上离原终点最近的点），最后一段保持水平或竖直。`,
    });
  }
  return issues;
};

/**
 * `polygon`：来自多边形 / 菱形 path 的外接框（流程图里就是判定节点）；`points` 是它的顶点 ——
 * 线与判定节点的间隙按真实斜边算，不按外接框算（外接框四角是空白）。
 */
type LayoutBox = { x: number; y: number; w: number; h: number; rounded: boolean; polygon?: boolean; points?: Array<[number, number]> };

/** 节点框最小尺寸：小于它的是图例色块、徽标、箭头头部等，不当节点。 */
const LAYOUT_NODE_MIN_W = 40;
const LAYOUT_NODE_MIN_H = 24;
/** 连线压进节点框超过这么深才算「穿过」（排除浮点 / 坐标取整级别的误差）。 */
const THROUGH_NODE_DEPTH_EPSILON_PX = 0.5;
/**
 * 连线（中心线）与节点框边至少要隔开的距离（2026-12-08 用户口径：线和框可以离得近，
 * 但不能贴上，也不能重叠）。线宽 1.5、框描边 0.5，隔 4px 时肉眼还能看到约 2.5px 的缝；
 * 再近，线和框边就连成一条了。
 */
const CONNECTOR_NODE_MIN_GAP_PX = 4;
/** 连线首尾落在节点框外扩这么多以内，视为「这条线连的就是它」。 */
const CONNECTED_NODE_PAD_PX = 3;
/** 两个节点重叠面积超过较小者的这个比例才报（排除描边级别的贴边）。 */
const NODE_OVERLAP_RATIO = 0.1;
/** 节点与容器相交面积超过节点面积的这个比例，才认为它属于这个容器。 */
const NODE_IN_CONTAINER_RATIO = 0.3;

const boxInter = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

type PlainBox = { x: number; y: number; w: number; h: number };
const boxContainsLoose = (outer: PlainBox, inner: PlainBox): boolean => inner.x >= outer.x - 1 && inner.y >= outer.y - 1
  && inner.x + inner.w <= outer.x + outer.w + 1 && inner.y + inner.h <= outer.y + outer.h + 1;

const pointInBox = (px: number, py: number, box: { x: number; y: number; w: number; h: number }, pad = 0): boolean =>
  px >= box.x - pad && px <= box.x + box.w + pad && py >= box.y - pad && py <= box.y + box.h + pad;

const describeBox = (box: LayoutBox): string => `节点框 (x=${box.x} y=${box.y} w=${box.w} h=${box.h})`;

/** 与 num 相同，但属性名前不能是 `-`：`width` 不会误读 `stroke-width`。 */
const layoutNum = (attrs: string, name: string): number | null => {
  const match = new RegExp(`(?:^|[^\\w-])${name}="(-?[\\d.]+)"`).exec(attrs);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
};

/** 结构图里的文字锚点（只取坐标与内容，给布局问题点名节点用）。 */
const parseLayoutLabels = (body: string): Array<{ x: number; y: number; content: string }> => {
  const labels: Array<{ x: number; y: number; content: string }> = [];
  for (const match of body.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/gi)) {
    const x = layoutNum(match[1] ?? '', 'x');
    const y = layoutNum(match[1] ?? '', 'y');
    const content = (match[2] ?? '').trim();
    if (x != null && y != null && content) labels.push({ x, y, content });
  }
  return labels;
};

/**
 * 「连线穿过无关节点」给对话模型的说法：点名起止节点与被穿的节点，不带坐标（2026-11-27 会话 b5b5f7d0）。
 *
 * 现场登录图：判定「密码正确？」的「否」「是」两条出边都从菱形下顶点出发，「否」连正下方的
 * 「密码错误·计数+1」，「是」要去更下面的「是否锁定？」只能直线穿过错误框。委派反馈原先只有
 * 「连线从无关节点中间穿过」，两轮重画都是同一个结构、只挪了坐标。从判定出发且与另一条出边
 * 共用同一个顶点时，直接给出改法（换一个顶点引出）。
 */
const quoteNodeLabel = (labelOf: (box: LayoutBox) => string, box?: LayoutBox): string => {
  const label = box ? labelOf(box) : '';
  return label ? `「${label}」` : '';
};

const describeConnectorRoute = (from: string, to: string): string =>
  from && to ? `${from}→${to}的连线` : from ? `从${from}出发的连线` : to ? `连到${to}的连线` : '有一条连线';

const describeThroughNodeForBrief = (options: {
  source?: LayoutBox;
  target?: LayoutBox;
  crossed: LayoutBox;
  labelOf: (box: LayoutBox) => string;
  sharesStartVertex: boolean;
}): string | undefined => {
  const crossed = quoteNodeLabel(options.labelOf, options.crossed);
  if (!crossed) return undefined;
  const from = quoteNodeLabel(options.labelOf, options.source);
  const to = quoteNodeLabel(options.labelOf, options.target);
  const route = describeConnectorRoute(from, to);
  // 2026-12-08 诊断包 8425f413：绕行竖线先从终点框「领取电脑与工位」中间穿过，再绕到它底边接入。
  if (options.crossed === options.target) {
    return `${route}先从${crossed}中间穿过、再绕回来接到它上面：请把绕行通道放到${crossed}外侧并与框边留出间隙，或改从${crossed}离起点最近的一边直接接入`;
  }
  if (options.crossed === options.source) {
    return `${route}离开${crossed}后又从它中间穿了回去：请改从${crossed}朝向目标的那一边引出，引出后与框边留出间隙`;
  }
  const fix = options.source?.polygon && options.sharesStartVertex
    ? `：${from}的两条出边从同一个顶点引出，其中一条只能直穿${crossed}；请让这条出边改从菱形的另一个顶点（左 / 右）引出，再折线连到${to || '目标节点'}`
    : `：请让这条线绕开${crossed}，或调整节点位置`;
  return `${route}从${crossed}中间穿过${fix}`;
};

/** 「连线贴着节点框边走」给对话模型的说法（2026-12-08 诊断包 8425f413，用户口径：可以近，但不能贴上）。 */
const describeHugNodeForBrief = (options: {
  source?: LayoutBox;
  target?: LayoutBox;
  crossed: LayoutBox;
  labelOf: (box: LayoutBox) => string;
}): string | undefined => {
  const crossed = quoteNodeLabel(options.labelOf, options.crossed);
  if (!crossed) return undefined;
  const route = describeConnectorRoute(
    quoteNodeLabel(options.labelOf, options.source),
    quoteNodeLabel(options.labelOf, options.target),
  );
  return `${route}紧贴着${crossed}的边框走，线和框边之间没有缝：请把这段线挪开一点，可以离框近，但不能贴上，也不能压进框里`;
};

/** 点到节点外形的有符号距离：框外为正（到框边的距离），框内为负（离最近框边的深度），正好在边上为 0。 */
const signedDistanceToNode = (px: number, py: number, node: LayoutBox): number => {
  if (node.points && node.points.length >= 3) {
    let edge = Infinity;
    for (let i = 0; i < node.points.length; i += 1) {
      edge = Math.min(edge, distanceToSegment(px, py, node.points[i], node.points[(i + 1) % node.points.length]));
    }
    return pointInPolygon(px, py, node.points) ? -edge : edge;
  }
  const right = node.x + node.w;
  const bottom = node.y + node.h;
  const dx = Math.max(node.x - px, 0, px - right);
  const dy = Math.max(node.y - py, 0, py - bottom);
  if (dx > 0 || dy > 0) return Math.hypot(dx, dy);
  return -Math.min(px - node.x, right - px, py - node.y, bottom - py);
};

/** 一段连线与节点的最大压入深度和最近间隙（逐 1px 采样；离节点远的段直接跳过）。 */
const segmentNodeClearance = (
  [ax, ay]: [number, number],
  [bx, by]: [number, number],
  node: LayoutBox,
): { depth: number; gap: number } => {
  const reach = CONNECTOR_NODE_MIN_GAP_PX;
  if (Math.max(ax, bx) < node.x - reach || Math.min(ax, bx) > node.x + node.w + reach
    || Math.max(ay, by) < node.y - reach || Math.min(ay, by) > node.y + node.h + reach) {
    return { depth: 0, gap: Infinity };
  }
  const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
  let depth = 0;
  let gap = Infinity;
  for (let k = 0; k <= steps; k += 1) {
    const t = k / steps;
    const distance = signedDistanceToNode(ax + (bx - ax) * t, ay + (by - ay) * t, node);
    if (distance < 0) depth = Math.max(depth, -distance);
    gap = Math.min(gap, Math.max(distance, 0));
  }
  return { depth, gap };
};

/**
 * 去掉重复点、合并同向共线的相邻段。`M578 74 L578 76 L578 110` 这种写法第一段只有 2px，
 * 不合并的话第二段（不再豁免）会被当成「贴着起点框」。
 */
const simplifyConnectorPoints = (points: Array<[number, number]>): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  for (const point of points) {
    const last = out[out.length - 1];
    if (last && last[0] === point[0] && last[1] === point[1]) continue;
    const prev = out[out.length - 2];
    const continuesStraight = Boolean(prev && last && (
      (prev[0] === last[0] && last[0] === point[0] && (last[1] - prev[1]) * (point[1] - last[1]) > 0)
      || (prev[1] === last[1] && last[1] === point[1] && (last[0] - prev[0]) * (point[0] - last[0]) > 0)
    ));
    if (continuesStraight) out[out.length - 1] = point;
    else out.push(point);
  }
  return out;
};

/**
 * 结构图布局检查（2026-11-23）：连线穿过无关节点、节点互相重叠、节点越出所属容器。
 *
 * 现场：用户反馈的 11 张架构 / 流程图里多数是「线从卡片中间穿过去」「卡片叠在一起」
 * 「卡片挤出外框」，原有检查只看文字，全部漏报（severe 修完 2->2 也因此修不动）。
 *
 * 判据只认结构图里的「节点」，避免误报表格、看板、数据图：
 *  - 至少 2 条带箭头连线才算结构图；
 *  - 节点 = 圆角矩形（rx ≥ 4）或多边形外接框，≥ 40×24，框内有文字，不是容器，
 *    不是表格行（同 x 同宽、上下紧贴），不是透明点击热区（fill/stroke 都是 none）；
 *  - 坐标完全相同的重复框只算一个（模型常叠一个透明框做热区）。
 * 历史 93 张结构图实测命中 17 张，抽样核对均为真问题。
 */
const findLayoutIssues = (svg: string): CanvasGeometryIssue[] => {
  const body = stripDefinitions(svg);
  if (/<(?:g|rect|line|path|polyline|polygon|circle)\b[^>]*\btransform\s*=/i.test(body)) return [];
  const connectors = parseArrowConnectors(body);
  if (connectors.length < 2) return [];
  const { containers, nodes } = collectLayoutNodes(body);
  if (nodes.length < 3) return [];

  const issues: CanvasGeometryIssue[] = [];
  const labels = parseLayoutLabels(body);
  const labelOf = (box: LayoutBox): string => labels
    .find(label => pointInBox(label.x, label.y, box) && !BRANCH_LABEL_RE.test(label.content))?.content ?? '';
  const attachedNode = (px: number, py: number): LayoutBox | undefined => nodes
    .find(candidate => pointInBox(px, py, candidate, CONNECTED_NODE_PAD_PX));

  // 1. 连线与节点框：不能穿过，也不能贴着框边走（2026-12-08 诊断包 8425f413）。
  //    原先线的首或尾只要落在某个节点上，就整条跳过这个节点；「签劳动合同」→「领取电脑与工位」
  //    的绕行竖线先从终点框中间穿过、再绕到底边接入，因此漏报；同一条竖线离「限期补交材料」
  //    右边只有 0.66px，又因为「框内缩 4px 再判」被放过。现在只豁免直接接入首尾节点的那一段，
  //    其余每段都查。用户口径：线和框可以离得近，但不能贴上，也不能重叠 —— 压进框内为
  //    connector-through-node，离框边不足 CONNECTOR_NODE_MIN_GAP_PX 为 connector-hugs-node。
  for (const connector of connectors) {
    const points = simplifyConnectorPoints(connector);
    if (points.length < 2) continue;
    const [sx, sy] = points[0];
    const [ex, ey] = points[points.length - 1];
    const lastSegment = points.length - 2;
    const source = attachedNode(sx, sy);
    const target = attachedNode(ex, ey);
    const path = points.map(([px, py]) => `(${formatCoord(px)},${formatCoord(py)})`).join('→');
    const sharesStartVertex = connectors.some(other => other !== connector
      && Math.abs(other[0][0] - sx) <= 2 && Math.abs(other[0][1] - sy) <= 2);
    for (const node of nodes) {
      const isStart = pointInBox(sx, sy, node, CONNECTED_NODE_PAD_PX);
      const isEnd = pointInBox(ex, ey, node, CONNECTED_NODE_PAD_PX);
      // 首尾都落在同一个节点（自环）另有 connector-self-loop。
      if (isStart && isEnd) continue;
      let depth = 0;
      let gap = Infinity;
      for (let i = 0; i <= lastSegment; i += 1) {
        if ((isStart && i === 0) || (isEnd && i === lastSegment)) continue;
        const clearance = segmentNodeClearance(points[i], points[i + 1], node);
        depth = Math.max(depth, clearance.depth);
        gap = Math.min(gap, clearance.gap);
      }
      const role = isEnd ? '（这是这条线自己的终点框）' : isStart ? '（这是这条线自己的起点框）' : '';
      if (depth > THROUGH_NODE_DEPTH_EPSILON_PX) {
        const briefHint = describeThroughNodeForBrief({ source, target, crossed: node, labelOf, sharesStartVertex });
        issues.push({
          kind: 'connector-through-node',
          severe: true,
          // 出图模型的修复提示只用 description：坐标之外也点名节点、带上改法。
          description: `带箭头连线 ${path} 从${describeBox(node)}中间穿过${role || '，看起来像连到了它'}。${briefHint ? `（${briefHint}）` : ''}请改走节点之间的空白通道（用水平/竖直折线绕开，线与任何节点框——包括起点、终点框——至少隔开 ${CONNECTOR_NODE_MIN_GAP_PX}px，通道宽裕时留 16px），或者调整节点位置让这条线不经过它。`,
          briefHint,
        });
      } else if (gap < CONNECTOR_NODE_MIN_GAP_PX) {
        const briefHint = describeHugNodeForBrief({ source, target, crossed: node, labelOf });
        issues.push({
          kind: 'connector-hugs-node',
          severe: true,
          description: `带箭头连线 ${path} 紧贴${describeBox(node)}的边框经过${role}，最近处离框边只有 ${formatCoord(gap)}px，线和框看起来连在一起。${briefHint ? `（${briefHint}）` : ''}请把这段线挪开，与框边至少隔开 ${CONNECTOR_NODE_MIN_GAP_PX}px：线可以离框近，但不能贴上，也不能压进框里。`,
          briefHint,
        });
      }
    }
  }

  // 2. 节点互相重叠
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i];
      const b = nodes[j];
      const area = boxInter(a, b);
      if (area <= NODE_OVERLAP_RATIO * Math.min(a.w * a.h, b.w * b.h)) continue;
      issues.push({
        kind: 'node-overlap',
        severe: true,
        description: `${describeBox(a)}与${describeBox(b)}互相重叠。请重新排布：同一行/列的节点之间留出间隙、互不压盖，必要时加大画布或换行。`,
      });
    }
  }

  // 3. 节点越出所属容器
  for (const node of nodes) {
    for (const container of containers) {
      if (boxContainsLoose(container, node)) continue;
      if (boxInter(node, container) <= NODE_IN_CONTAINER_RATIO * node.w * node.h) continue;
      const needRight = Math.max(container.x + container.w, node.x + node.w + 16);
      const needBottom = Math.max(container.y + container.h, node.y + node.h + 16);
      const needX = Math.min(container.x, node.x - 16);
      const needY = Math.min(container.y, node.y - 16);
      issues.push({
        kind: 'node-outside-container',
        severe: true,
        description: `${describeBox(node)}有一部分伸出了它所在的容器框 (x=${container.x} y=${container.y} w=${container.w} h=${container.h})。请把节点移回容器内（四周留 ≥ 16px），或把容器扩大到 x=${needX} y=${needY} w=${needRight - needX} h=${needBottom - needY}。`,
      });
      break;
    }
  }
  return issues;
};

/**
 * 结构图里的「节点」与「容器」识别（findLayoutIssues 与 findFlowConnectivityIssues 共用）：
 *  - 节点 = 圆角矩形（rx ≥ 4）或多边形外接框，≥ 40×24，框内有文字，不是容器，
 *    不是表格行（同 x 同宽、上下紧贴），不是透明点击热区（fill/stroke 都是 none）；
 *  - 容器 = 包住了另一个框的框（泳道背景、层带、分组外框）；
 *  - 坐标完全相同的重复框只算一个（模型常叠一个透明框做热区）。
 */
const collectLayoutNodes = (body: string): { containers: LayoutBox[]; nodes: LayoutBox[] } => {
  const anchors: Array<[number, number]> = [];
  for (const match of body.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/gi)) {
    const x = layoutNum(match[1] ?? '', 'x');
    const y = layoutNum(match[1] ?? '', 'y');
    if (x != null && y != null && (match[2] ?? '').trim()) anchors.push([x, y]);
  }

  const boxes: LayoutBox[] = [];
  const seen = new Set<string>();
  const addBox = (box: LayoutBox) => {
    const key = `${box.x},${box.y},${box.w},${box.h}`;
    if (seen.has(key)) return;
    seen.add(key);
    boxes.push(box);
  };
  for (const match of body.matchAll(/<rect\b([^>]*)\/?>/gi)) {
    const attrs = match[1] ?? '';
    const x = layoutNum(attrs, 'x');
    const y = layoutNum(attrs, 'y');
    const w = layoutNum(attrs, 'width');
    const h = layoutNum(attrs, 'height');
    if (x == null || y == null || w == null || h == null || w <= 0 || h <= 0) continue;
    const invisible = /\bfill\s*=\s*"none"/i.test(attrs) && /\bstroke\s*=\s*"none"/i.test(attrs);
    if (invisible) continue;
    const rx = layoutNum(attrs, 'rx') ?? layoutNum(attrs, 'ry') ?? 0;
    addBox({ x, y, w, h, rounded: rx >= 4 });
  }
  for (const shape of parseShapes(body)) {
    if (shape.kind !== 'polygon') continue;
    const xs = shape.points.map(([px]) => px);
    const ys = shape.points.map(([, py]) => py);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    if (box.w >= LAYOUT_NODE_MIN_W && box.h >= LAYOUT_NODE_MIN_H) addBox({ ...box, rounded: true, polygon: true, points: shape.points });
  }

  const containers = boxes.filter(outer => boxes.some(inner => inner !== outer
    && inner.w * inner.h < outer.w * outer.h * 0.9 && boxContainsLoose(outer, inner)));
  const isTableRow = (box: LayoutBox) => boxes.some(other => other !== box
    && Math.abs(other.w - box.w) < 1 && Math.abs(other.x - box.x) < 1
    && (Math.abs(other.y - (box.y + box.h)) <= 2 || Math.abs(box.y - (other.y + other.h)) <= 2));
  const nodes = boxes.filter(box => box.rounded && !containers.includes(box)
    && box.w >= LAYOUT_NODE_MIN_W && box.h >= LAYOUT_NODE_MIN_H && !isTableRow(box)
    && anchors.some(([ax, ay]) => pointInBox(ax, ay, box)));
  return { containers, nodes };
};

/** 线头落在节点边 / 另一段线上的容差（px）。 */
const DANGLING_ATTACH_TOLERANCE_PX = 2;

/** 所有直线段连线（line / 只含 M/L/H/V 的 path / polyline），标出是否带终点箭头；闭合 path 是形状，跳过。 */
const parseWires = (body: string): Array<{ points: Array<[number, number]>; arrow: boolean }> => {
  const inheritsEndArrow = buildInheritedMarkerLookup(body, MARKER_END_ATTR_RE);
  const wires: Array<{ points: Array<[number, number]>; arrow: boolean }> = [];
  for (const match of body.matchAll(/<(line|path|polyline)\b([^>]*)\/?>/gi)) {
    const tag = match[1].toLowerCase();
    const attrs = match[2] ?? '';
    let points: Array<[number, number]> | null = null;
    if (tag === 'line') {
      const x1 = num(attrs, 'x1');
      const y1 = num(attrs, 'y1');
      const x2 = num(attrs, 'x2');
      const y2 = num(attrs, 'y2');
      if (x1 != null && y1 != null && x2 != null && y2 != null) points = [[x1, y1], [x2, y2]];
    } else if (tag === 'path') {
      const d = /\bd="([^"]*)"/.exec(attrs)?.[1];
      if (d) points = tracePathPoints(d);
    } else {
      const raw = /\bpoints="([^"]*)"/.exec(attrs)?.[1];
      if (raw) points = parsePointList(raw);
    }
    if (!points || points.length < 2) continue;
    const [fx, fy] = points[0];
    const [lx, ly] = points[points.length - 1];
    if (fx === lx && fy === ly) continue;
    const arrow = readOwnMarker(attrs, MARKER_END_ATTR_RE) ?? inheritsEndArrow(match.index ?? 0);
    wires.push({ points, arrow });
  }
  return wires;
};

/** 射线法：点是否在多边形内。 */
const pointInPolygon = (px: number, py: number, points: Array<[number, number]>): boolean => {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** 点是否落在框的边上（±tolerance），不含框内部。 */
const pointOnBoxEdge = (px: number, py: number, box: { x: number; y: number; w: number; h: number }, tolerance: number): boolean =>
  pointInBox(px, py, box, tolerance) && !pointInBox(px, py, {
    x: box.x + tolerance, y: box.y + tolerance, w: box.w - tolerance * 2, h: box.h - tolerance * 2,
  });

/** 孤立节点判定：连线端点离节点框这么近以内算「连到了它」。 */
const ISOLATED_NODE_ATTACH_PAD_PX = 4;
/** 孤立节点只查步骤大小的框；更大的是讲解卡片 / 分组说明。 */
const ISOLATED_NODE_MAX_W = 260;
const ISOLATED_NODE_MAX_H = 90;
/**
 * 带箭头连线总长不到这么多，箭头和线基本看不见（两个节点挤在一起 / 零长度线）。
 * 取 6：本机 594 张历史图回放，8–10px 的多是相邻节点间只露箭头尖、仍看得出方向，
 * 不算错；现场退款图那根 4px（还画反了）和零长度线才是真问题。
 */
const CONNECTOR_MIN_LENGTH_PX = 6;
/** 没连线的步骤节点至少这么多、且多于已连线节点，才判「连线大面积漏画」。 */
const UNWIRED_MAJORITY_MIN_NODES = 2;
/** 箭头尖离所在形状的边至少这么深，才算「扎在节点内部」（贴边 / 差几像素是终点贴边检查的事）。 */
const ARROW_BURIED_DEPTH_PX = 8;

/** 节点框里的文字（取第一段），给反馈点名用；没有返回空串。 */
const nodeLabel = (body: string, node: LayoutBox): string => {
  for (const match of body.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/gi)) {
    const x = layoutNum(match[1] ?? '', 'x');
    const y = layoutNum(match[1] ?? '', 'y');
    const content = (match[2] ?? '').trim();
    if (x != null && y != null && content && pointInBox(x, y, node)) return content;
  }
  return '';
};

/**
 * 节点框里没有文字（2026-11-26 会话 5c1b705d 登录图重画版）：出图模型漏写「提示账号异常」的文字，
 * 中下方留下一个和其它节点同样大小、同样配色的空红框。collectLayoutNodes 只认「框内有文字」的节点，
 * 这种空框连节点都不算，任何检查都看不见它。
 *
 * 只查结构图（≥ 2 条带箭头连线、≥ 3 个节点）；空框必须与某个节点**同宽同高**（±2px，步骤节点
 * 的标准尺寸），且不与任何节点重叠（叠在节点下面的阴影 / 高亮底框不算）、不是透明热区。
 * 图里有读不出坐标的文字（只写在 tspan 上）时不查，免得把有字的框当成空框。
 */
const findEmptyNodeIssues = (svg: string): CanvasGeometryIssue[] => {
  if (/<svg\b[^>]*\bdata-chart\s*=/i.test(svg) || /\bdata-x\s*=/.test(svg)) return [];
  const body = stripDefinitions(svg);
  if (/<(?:g|rect|text|tspan)\b[^>]*\btransform\s*=/i.test(body)) return [];
  if (parseArrowConnectors(body).length < 2) return [];
  const { containers, nodes } = collectLayoutNodes(body);
  if (nodes.length < 3) return [];
  const anchors: Array<[number, number]> = [];
  for (const match of body.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    if (!(match[2] ?? '').replace(/<[^>]*>/g, '').trim()) continue;
    const x = layoutNum(match[1] ?? '', 'x');
    const y = layoutNum(match[1] ?? '', 'y');
    if (x == null || y == null) return [];
    anchors.push([x, y]);
  }
  const issues: CanvasGeometryIssue[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(/<rect\b([^>]*)\/?>/gi)) {
    const attrs = match[1] ?? '';
    const x = layoutNum(attrs, 'x');
    const y = layoutNum(attrs, 'y');
    const w = layoutNum(attrs, 'width');
    const h = layoutNum(attrs, 'height');
    if (x == null || y == null || w == null || h == null) continue;
    if (/\bfill\s*=\s*"none"/i.test(attrs) && /\bstroke\s*=\s*"none"/i.test(attrs)) continue;
    if ((layoutNum(attrs, 'rx') ?? layoutNum(attrs, 'ry') ?? 0) < 4) continue;
    const box = { x, y, w, h, rounded: true };
    const key = `${x},${y},${w},${h}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (nodes.some(node => node.x === x && node.y === y && node.w === w && node.h === h)) continue;
    if (containers.some(container => container.x === x && container.y === y && container.w === w && container.h === h)) continue;
    if (!nodes.some(node => Math.abs(node.w - w) <= 2 && Math.abs(node.h - h) <= 2)) continue;
    if (nodes.some(node => boxInter(node, box) > 0)) continue;
    if (anchors.some(([ax, ay]) => pointInBox(ax, ay, box, 2))) continue;
    issues.push({
      kind: 'node-empty',
      severe: true,
      description: `${describeBox(box)}里没有任何文字，是一个空节点（多半是漏写了节点名）。`
        + '请在框内写上说明书里对应的节点名；如果这一步不需要，删掉这个框和连到它的线。',
    });
  }
  return issues;
};

/**
 * 说明书 ↔ 成图核对的图形输入（见 widgetBriefCoverage）：节点框 + 框内文字、全部直线段连线。
 * 节点按 collectLayoutNodes 的口径；同一个框里的多行文字按从上到下拼成一个名字。
 */
const findBriefCoverageGeometryIssues = (svg: string, brief: string, title?: string): CanvasGeometryIssue[] => {
  if (/<svg\b[^>]*\bdata-chart\s*=/i.test(svg) || /\bdata-x\s*=/.test(svg)) return [];
  const body = stripDefinitions(svg);
  if (/<(?:g|rect|line|path|polyline|polygon|circle|text)\b[^>]*\btransform\s*=/i.test(body)) return [];
  const texts: Array<{ x: number | null; y: number | null; content: string }> = [];
  for (const match of body.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const content = (match[2] ?? '').replace(/<[^>]*>/g, '').trim();
    if (!content) continue;
    texts.push({ x: layoutNum(match[1] ?? '', 'x'), y: layoutNum(match[1] ?? '', 'y'), content });
  }
  const { nodes } = collectLayoutNodes(body);
  const labeledNodes: BriefCoverageNode[] = nodes.map(node => ({
    x: node.x,
    y: node.y,
    w: node.w,
    h: node.h,
    label: texts
      .filter(text => text.x != null && text.y != null && pointInBox(text.x, text.y, node))
      .sort((a, b) => (a.y ?? 0) - (b.y ?? 0))
      .map(text => text.content)
      .join(''),
  }));
  const hasCurvedWires = [...body.matchAll(/<path\b[^>]*\bd="([^"]*)"/gi)]
    .some(match => !/[Zz]/.test(match[1]) && tracePathPoints(match[1]) == null);
  const wires = parseWires(body);
  const coverage: CanvasGeometryIssue[] = findBriefCoverageIssues({
    brief,
    title,
    texts: texts.map(text => text.content),
    nodes: labeledNodes,
    wires,
    hasCurvedWires,
  });
  const stateTransitions: CanvasGeometryIssue[] = findStateTransitionCoverageIssues({
    brief,
    title,
    nodes: labeledNodes,
    texts: parseTextElements(body).map(text => ({
      content: text.content,
      x: text.x,
      y: text.y,
      bbox: text.bbox,
    })),
    wires,
    hasCurvedWires,
  });
  // 泳道归属：泳道区域取「不是节点框」的矩形（泳道背景、表头）。
  const laneRects: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (const match of body.matchAll(/<rect\b([^>]*)\/?>/gi)) {
    const attrs = match[1] ?? '';
    const x = layoutNum(attrs, 'x');
    const y = layoutNum(attrs, 'y');
    const w = layoutNum(attrs, 'width');
    const h = layoutNum(attrs, 'height');
    if (x == null || y == null || w == null || h == null || w <= 0 || h <= 0) continue;
    if (nodes.some(node => node.x === x && node.y === y && node.w === w && node.h === h)) continue;
    laneRects.push({ x, y, w, h });
  }
  const lane: CanvasGeometryIssue[] = findLaneAssignmentIssues({
    brief,
    title,
    texts: texts.filter((text): text is { x: number; y: number; content: string } => text.x != null && text.y != null),
    nodes: labeledNodes,
    rects: laneRects,
  });
  return [...stateTransitions, ...lane, ...coverage];
};

/**
 * 流程连通性（2026-11-25「下单到支付完成主流程」泳道图现场）：
 *   - **箭头指向空白**：「等待支付」往下的箭头 (339.5,540)→(339.5,600) 终点在泳道背景中间，
 *     离任何节点都 > 16px。原「终点贴边」检查只报 ≤16px 的差一点没接上（再远怕误报数据图
 *     坐标轴箭头），于是放行；
 *   - **孤立节点**：「超时未付」没有任何连线，悬在泳道里。
 * 两种都是用户一眼能看出的错，判 severe。
 *
 * 只查结构图：≥ 2 条带箭头连线、≥ 3 个节点（同 findLayoutIssues 的节点口径），数据图整图跳过。
 * 箭头终点落在任一非容器形状上 / 附近（≤ ENDPOINT_NEAR_MISS_PX，近距离的交给终点贴边检查）、
 * 容器边上（层带之间的箭头）、或另一段连线上（汇入总线）都不算空白。
 * 孤立节点只报落在「已连通节点」外接范围内的（范围外的多半是图例、注释卡片）；任何连线端点
 * 落在容器边上时（分层图层带之间一根箭头、节点本身不连线）整图不查孤立节点。
 */
const findFlowConnectivityIssues = (svg: string): CanvasGeometryIssue[] => {
  if (/<svg\b[^>]*\bdata-chart\s*=/i.test(svg) || /\bdata-x\s*=/.test(svg)) return [];
  const body = stripDefinitions(svg);
  if (/<(?:g|rect|line|path|polyline|polygon|circle)\b[^>]*\btransform\s*=/i.test(body)) return [];
  const connectors = parseArrowConnectors(body);
  if (connectors.length < 2) return [];
  const { containers, nodes } = collectLayoutNodes(body);
  if (nodes.length < 3) return [];
  const wires = parseWires(body);
  const isContainerShape = (shape: Shape): boolean => shape.kind === 'rect'
    && containers.some(box => box.x === shape.x && box.y === shape.y && box.w === shape.w && box.h === shape.h);
  // 闭合 path 画的形状（菱形之外还有平行四边形等）都算箭头的落点，否则指向它们的箭头全被当成
  // 指向空白（历史回放首轮误报的主力）。菱形 parseShapes 已收，重复一份不影响判定。
  const closedPaths: Shape[] = [];
  for (const match of body.matchAll(/<path\b[^>]*\bd="([^"]*[Zz][^"]*)"/gi)) {
    const points = tracePathPoints(match[1]);
    if (points && points.length >= 4) closedPaths.push({ kind: 'polygon', points });
  }
  const shapes = [...parseShapes(body), ...closedPaths];
  // 节点内文字不算「端点标注」：只留不在任何节点框里的文字。
  const texts = parseTextElements(body).filter(text => !nodes.some(node => pointInBox(text.x, text.y, node)));
  const nodeShapes = shapes.filter(shape => !isContainerShape(shape));
  // 落在另一段线附近（≤ ENDPOINT_NEAR_MISS_PX）就算接上：时序图消息箭头常停在生命线前 8px，
  // 那是「差一点」而不是「指向空白」（历史回放 TCP 三次握手误报）。
  const onWire = (point: [number, number], self: Array<[number, number]>): boolean => wires.some(wire => wire.points !== self
    && wire.points.slice(1).some((p, k) => distanceToSegment(point[0], point[1], wire.points[k], p) <= ENDPOINT_NEAR_MISS_PX));

  const issues: CanvasGeometryIssue[] = [];

  // 0. 箭头短到看不见（2026-11-25 会话 7ece4db7：(260,52)→(256,52) 只有 4px，比箭头本身还短）
  //    2026-12-04：反馈文案不再写「间距 ≥ 40px」。校验本身只看连线长度（< 6px 箭头画不出来），
  //    与节点间距无关；规范已把最小间距放宽到 40px，文案里的数字会把它推回宽松排版。
  for (const points of connectors) {
    let length = 0;
    for (let i = 0; i + 1 < points.length; i += 1) {
      length += Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
    }
    if (length >= CONNECTOR_MIN_LENGTH_PX) continue;
    const [fx, fy] = points[0];
    const [ex, ey] = points[points.length - 1];
    issues.push({
      kind: 'connector-too-short',
      severe: true,
      description: `带箭头连线 (${formatCoord(fx)},${formatCoord(fy)})→(${formatCoord(ex)},${formatCoord(ey)}) 只有 ${length.toFixed(0)}px，`
        + `比箭头本身还短，箭头和线都看不见。请把两端节点拉开，让这根连线有足够长度。`,
    });
  }

  // 0b. 箭头尖扎在节点内部（2026-11-26 会话 94266bd2：从「支付处理」菱形顶点画到菱形中心，
  //     箭头停在菱形正中，看起来判定节点没有任何出边）。判据收窄到「终点离形状边 ≥ 8px、
  //     起点也在同一形状里 / 边上」，且形状是步骤大小：沿节点边走的线、泳道背景里的线不算；
  //     过短的线由上一项负责。
  const insideOrOnShape = ([px, py]: [number, number], shape: Shape): boolean => {
    if (shape.kind === 'rect') return pointInBox(px, py, shape, ISOLATED_NODE_ATTACH_PAD_PX);
    if (shape.kind === 'circle') return Math.hypot(px - shape.cx, py - shape.cy) <= shape.r + ISOLATED_NODE_ATTACH_PAD_PX;
    if (pointInPolygon(px, py, shape.points)) return true;
    const [bx, by] = closestOnShapeBoundary(px, py, shape);
    return Math.hypot(bx - px, by - py) <= ISOLATED_NODE_ATTACH_PAD_PX;
  };
  const buriedIn = ([px, py]: [number, number], shape: Shape): boolean => {
    const inside = shape.kind === 'rect' ? pointInBox(px, py, shape)
      : shape.kind === 'circle' ? Math.hypot(px - shape.cx, py - shape.cy) < shape.r
        : pointInPolygon(px, py, shape.points);
    if (!inside) return false;
    const [bx, by] = closestOnShapeBoundary(px, py, shape);
    return Math.hypot(bx - px, by - py) >= ARROW_BURIED_DEPTH_PX;
  };
  const shapeSize = (shape: Shape): { w: number; h: number } => {
    if (shape.kind === 'rect') return shape;
    if (shape.kind === 'circle') return { w: shape.r * 2, h: shape.r * 2 };
    const xs = shape.points.map(([px]) => px);
    const ys = shape.points.map(([, py]) => py);
    return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  };
  for (const points of connectors) {
    let length = 0;
    for (let i = 0; i + 1 < points.length; i += 1) {
      length += Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
    }
    if (length < CONNECTOR_MIN_LENGTH_PX) continue;
    const start = points[0];
    const end = points[points.length - 1];
    // 起点接着另一根线的终点：是入边的最后一段（残差旁路线 + 单独一段箭头），不是从本节点出发。
    const continuesWire = wires.some(wire => {
      const [lx, ly] = wire.points[wire.points.length - 1];
      const same = wire.points.length === points.length
        && wire.points.every(([px, py], k) => px === points[k][0] && py === points[k][1]);
      return !same && Math.hypot(lx - start[0], ly - start[1]) <= DANGLING_ATTACH_TOLERANCE_PX
        && Math.hypot(wire.points[0][0] - start[0], wire.points[0][1] - start[1]) > DANGLING_ATTACH_TOLERANCE_PX;
    });
    if (continuesWire) continue;
    const owner = nodeShapes.find(shape => {
      const { w, h } = shapeSize(shape);
      return w >= LAYOUT_NODE_MIN_W && h >= LAYOUT_NODE_MIN_H && w <= ISOLATED_NODE_MAX_W && h <= ISOLATED_NODE_MAX_H
        && buriedIn(end, shape) && insideOrOnShape(start, shape);
    });
    if (!owner) continue;
    issues.push({
      kind: 'connector-self-loop',
      severe: true,
      description: `带箭头连线 (${formatCoord(start[0])},${formatCoord(start[1])})→(${formatCoord(end[0])},${formatCoord(end[1])}) `
        + `从${describeShape(owner)}出发，箭头又扎回它的内部，看起来这个节点没有出边。`
        + '请从这个节点的边出发，连到下一步节点的边上。',
    });
  }

  // 1. 箭头终点指向空白
  for (const points of connectors) {
    const end = points[points.length - 1];
    const [ex, ey] = end;
    const nearShape = nodeShapes.some(shape => {
      const [bx, by] = closestOnShapeBoundary(ex, ey, shape);
      if (Math.hypot(bx - ex, by - ey) <= ENDPOINT_NEAR_MISS_PX) return true;
      // 终点扎进形状内部（矩形 / 菱形 / 圆）：连到了，只是没停在边上 —— 那是终点贴边检查的事。
      if (shape.kind === 'rect') return pointInBox(ex, ey, shape);
      if (shape.kind === 'circle') return Math.hypot(ex - shape.cx, ey - shape.cy) <= shape.r;
      return pointInPolygon(ex, ey, shape.points);
    });
    if (nearShape) continue;
    // 箭头指向分组框 / 层带的边（从框外进来，「指向这一组」）是合法写法，不报。
    // 但起点所在的那条泳道 / 分组的边不算接上：横向泳道高 96、节点在中间，从节点往下悬空的
    // 箭头几乎总停在本泳道边 16px 内（相邻泳道的边与它重合，也一并不算）。
    const [sx, sy] = points[0];
    const nearEdges = containers.filter(box => pointOnBoxEdge(ex, ey, box, ENDPOINT_NEAR_MISS_PX));
    const startsInsideNearEdge = nearEdges.some(box => pointInBox(sx, sy, box));
    if (nearEdges.length > 0 && !startsInsideNearEdge) continue;
    // 指向一段无框文字（「输出」「Inputs」这类端点标注）是合法写法（历史回放 Transformer 架构图）。
    if (texts.some(text => pointInBox(ex, ey, text.bbox, ENDPOINT_NEAR_MISS_PX))) continue;
    const self = wires.find(wire => wire.points.length === points.length
      && wire.points.every(([px, py], k) => px === points[k][0] && py === points[k][1]))?.points ?? points;
    if (onWire(end, self)) continue;
    let nearest: { box: LayoutBox; point: [number, number]; distance: number } | null = null;
    for (const node of nodes) {
      const point = closestOnShapeBoundary(ex, ey, { kind: 'rect', x: node.x, y: node.y, w: node.w, h: node.h });
      const distance = Math.hypot(point[0] - ex, point[1] - ey);
      if (!nearest || distance < nearest.distance) nearest = { box: node, point, distance };
    }
    const [fx, fy] = points[points.length - 2];
    issues.push({
      kind: 'connector-endpoint-dangling',
      severe: true,
      description: `带箭头连线 (${formatCoord(fx)},${formatCoord(fy)})→(${formatCoord(ex)},${formatCoord(ey)}) 的箭头指向空白，没有连到任何节点。`
        + (nearest
          ? `如果它要连到最近的${describeBox(nearest.box)}，终点改为 (${formatCoord(nearest.point[0])},${formatCoord(nearest.point[1])})，最后一段保持水平或竖直；如果这一步本来就没有后续，删掉这根线。`
          : '把终点接到目标节点边上，或删掉这根线。'),
    });
  }

  // 2. 孤立节点（没有任何连线端点接到它）
  const endpoints = wires.flatMap(wire => [wire.points[0], wire.points[wire.points.length - 1]]);
  const containerWired = endpoints.some(([px, py]) => !nodes.some(node => pointInBox(px, py, node, ISOLATED_NODE_ATTACH_PAD_PX))
    && containers.some(box => pointOnBoxEdge(px, py, box, DANGLING_ATTACH_TOLERANCE_PX)));
  if (containerWired) return issues;
  const isWired = (node: LayoutBox): boolean => endpoints.some(([px, py]) => pointInBox(px, py, node, ISOLATED_NODE_ATTACH_PAD_PX));
  const wired = nodes.filter(isWired);
  // 2a. 连线大面积漏画（2026-11-25 会话 7ece4db7 退款图：思考超时后关思考重画，8 个节点只剩
  //     2 根箭头，「是 / 否」标签悬在空白处）。下面逐个查孤立节点只认「已连通范围内」的，
  //     连通部分只剩一角时其余节点全在范围外，漏报。没连线的步骤节点多于已连线的，每个都报：
  //     必须按节点计数，「新版更差退回旧版」和出图后修复都按 severe 条数比较 —— 只报一条时
  //     缺线版（3 处叠字 + 1 条）比连线齐全但标签压线的第一版（6 条）还「好」，退回不会触发。
  const stepNodes = nodes.filter(node => node.h <= ISOLATED_NODE_MAX_H && node.w <= ISOLATED_NODE_MAX_W);
  // 只看与流程主体同行或同列的步骤节点（从已连线节点出发，沿「同行 / 同列」逐步扩展）：
  // 讲解卡片与流程混排的图（历史回放「位置编码」：底部三张要点卡片自成一行、与流程节点
  // 既不同行也不同列）不算漏画。现场退款图缺线的节点都能沿行列连到主链上。
  const sameLane = (a: LayoutBox, b: LayoutBox) =>
    Math.abs((a.y + a.h / 2) - (b.y + b.h / 2)) <= 8 || Math.abs((a.x + a.w / 2) - (b.x + b.w / 2)) <= 8;
  // 与已连线节点同高才算步骤节点（同孤立节点检查口径）：「位置编码」底部要点卡片高 80、流程节点高 44。
  const stepSized = (node: LayoutBox) => wired.some(other => Math.abs(other.h - node.h) <= 2);
  const flowSteps = stepNodes.filter(node => wired.includes(node));
  for (let grew = true; grew;) {
    grew = false;
    for (const node of stepNodes) {
      if (flowSteps.includes(node) || !stepSized(node) || !flowSteps.some(other => sameLane(other, node))) continue;
      flowSteps.push(node);
      grew = true;
    }
  }
  const unwiredSteps = flowSteps.filter(node => !wired.includes(node));
  const wiredSteps = flowSteps.filter(node => wired.includes(node));
  // 只认「节点连节点」的流程图：至少有一根箭头两头都接在节点上。对比卡片 / 机制示意图
  //（历史回放「三种 Attention」：箭头连的是 x₁→y₁ 这类文字，标题卡片本来就不连线）不查。
  const attachedNode = (point: [number, number]) => nodes.find(node => pointInBox(point[0], point[1], node, ISOLATED_NODE_ATTACH_PAD_PX));
  const hasNodeToNodeEdge = connectors.some(points => {
    const from = attachedNode(points[0]);
    const to = attachedNode(points[points.length - 1]);
    return from != null && to != null && from !== to;
  });
  if (hasNodeToNodeEdge && unwiredSteps.length >= UNWIRED_MAJORITY_MIN_NODES
    && unwiredSteps.length > wiredSteps.length) {
    const consideredSteps = wiredSteps.length + unwiredSteps.length;
    for (const node of unwiredSteps) {
      const name = nodeLabel(body, node);
      issues.push({
        kind: 'node-isolated',
        severe: true,
        description: `${name ? `节点「${name}」` : describeBox(node)}没有任何连线：本图 ${consideredSteps} 个步骤节点里 `
          + `${unwiredSteps.length} 个没连线，流程图的连线大面积漏画。请按说明书把每条连线（含判定的「是 / 否」出边）都画出来，每个节点至少接一条线。`,
      });
    }
    return issues;
  }
  if (wired.length < 2) return issues;
  // 已连通范围向四周放宽一个节点身位（2026-11-26 会话 94266bd2：「支付失败」与流程节点同高、
  // 就在已连通范围下面一行、一根线都没连，原先按「范围外多半是图例」跳过）。图例、注释卡片
  // 通常不与流程节点同高，仍由下面的同高判据挡住。
  const rowPad = Math.max(...wired.map(node => node.h)) + 40;
  const hull = {
    x1: Math.min(...wired.map(node => node.x)),
    y1: Math.min(...wired.map(node => node.y)) - rowPad,
    x2: Math.max(...wired.map(node => node.x + node.w)),
    y2: Math.max(...wired.map(node => node.y + node.h)) + rowPad,
  };
  for (const node of nodes) {
    if (wired.includes(node)) continue;
    // 只认「步骤大小」的节点：与某个已连线节点同高、且不是大卡片。讲解卡片、图例框、
    // 分组说明（历史回放「位置编码」640×140、旧图侧栏 250×230）本来就不连线。
    if (node.h > ISOLATED_NODE_MAX_H || node.w > ISOLATED_NODE_MAX_W) continue;
    if (!wired.some(other => Math.abs(other.h - node.h) <= 2)) continue;
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    if (cx < hull.x1 || cx > hull.x2 || cy < hull.y1 || cy > hull.y2) continue;
    issues.push({
      kind: 'node-isolated',
      severe: true,
      description: `${describeBox(node)}没有任何连线接到它，孤零零地悬在流程里。请补上它与前后步骤的连线（终点落在节点边中点）；如果这一步不属于主流程，删掉它，把内容写进正文。`,
    });
  }
  return issues;
};

const distanceToSegment = (
  px: number, py: number, [ax, ay]: [number, number], [bx, by]: [number, number],
): number => {
  const [cx, cy] = closestOnSegment(px, py, ax, ay, bx, by);
  return Math.hypot(cx - px, cy - py);
};

/** 判定出边标签：两个字以内的是 / 否 / 通过 / 不通过 / 成功 / 失败 / Y / N（可带「（重试）」这类括注）。 */
const BRANCH_LABEL_RE = /^(?:是|否|通过|不通过|成功|失败|正确|错误|Y|N|Yes|No)(?:[（(][^）)]{0,6}[）)])?$/i;
/** 分支标签离它所标注出边的最大距离：按标签公式放（线旁 16 / 线上 20）再留余量。 */
const BRANCH_LABEL_MAX_DISTANCE_PX = 36;
/** 连线端点落在菱形边上 / 外接框附近这么多以内，算连到这个菱形。 */
const DECISION_ATTACH_PAD_PX = 4;
/** 端点离菱形顶点不超过此距离时，认为使用了该顶点端口。 */
const DECISION_VERTEX_ATTACH_PAD_PX = 6;

/**
 * 判定菱形与「是 / 否」标签的语义检查（2026-11-26 诊断包 fef1484c 登录流程图）。
 *
 * 现场：思考超时后关思考重画，几何上只剩 4 处小问题，语义却全乱了 ——
 *   - 「验证密码」与「密码正确？」之间没有线，菱形「密码正确？」**没有入边**；
 *   - 「首次登录？」画成了矩形，「账号正常？」的「是」出边箭头停在空白处；
 *   - 两个「是」写在菱形顶尖**内部**（不挂在任何出边上），另一个「是」贴着菱形的**入边**。
 * 原有检查只看重叠，这些全部放行，自动修复还按「severe 变少」把它们当成改进收下。
 *
 * 只查结构图：至少 2 条带箭头连线、至少 1 个菱形；数据图整图跳过。
 *   1. 每个菱形至少 1 条入边、2 条出边（缺任一判 severe，`decision-branch-missing`）；
 *   2. 入边和出边不能复用菱形的同一个顶点，否则出边看起来像从入边中途分叉
 *      （`decision-port-reused`，severe）；
 *   3. 每个「是 / 否」类标签必须靠近某个菱形的**出边**（离出边 ≤ 36px），且不在任何菱形内部、
 *      也不是更靠近一条入边（`branch-label-misplaced`，severe）。
 * 三条都只在图里画了菱形时才查：没有菱形的图（如状态机的「成功 / 失败」转移）不受影响。
 */
const findDecisionBranchIssues = (svg: string): CanvasGeometryIssue[] => {
  if (/<svg\b[^>]*\bdata-chart\s*=/i.test(svg) || /\bdata-x\s*=/.test(svg)) return [];
  const body = stripDefinitions(svg);
  if (/<(?:g|rect|line|path|polyline|polygon|circle)\b[^>]*\btransform\s*=/i.test(body)) return [];
  const connectors = parseArrowConnectors(body);
  if (connectors.length < 2) return [];
  const diamonds = parseShapes(body)
    .filter((shape): shape is Extract<Shape, { kind: 'polygon' }> => shape.kind === 'polygon' && isDiamond(shape.points))
    .filter(shape => {
      const xs = shape.points.map(([px]) => px);
      const ys = shape.points.map(([, py]) => py);
      return Math.max(...xs) - Math.min(...xs) >= LAYOUT_NODE_MIN_W && Math.max(...ys) - Math.min(...ys) >= LAYOUT_NODE_MIN_H;
    });
  if (diamonds.length === 0) return [];

  const touches = ([px, py]: [number, number], diamond: Extract<Shape, { kind: 'polygon' }>): boolean => {
    if (pointInPolygon(px, py, diamond.points)) return true;
    const [bx, by] = closestOnShapeBoundary(px, py, diamond);
    return Math.hypot(bx - px, by - py) <= DECISION_ATTACH_PAD_PX;
  };
  const attachedVertexIndex = (
    [px, py]: [number, number],
    diamond: Extract<Shape, { kind: 'polygon' }>,
  ): number | null => {
    let nearestIndex = -1;
    let nearestDistance = Number.POSITIVE_INFINITY;
    diamond.points.forEach(([vx, vy], index) => {
      const distance = Math.hypot(vx - px, vy - py);
      if (distance < nearestDistance) {
        nearestIndex = index;
        nearestDistance = distance;
      }
    });
    return nearestDistance <= DECISION_VERTEX_ATTACH_PAD_PX ? nearestIndex : null;
  };
  const describeVertexSide = (
    diamond: Extract<Shape, { kind: 'polygon' }>,
    vertexIndex: number,
  ): '上' | '右' | '下' | '左' => {
    const [vx, vy] = diamond.points[vertexIndex];
    const xs = diamond.points.map(([x]) => x);
    const ys = diamond.points.map(([, y]) => y);
    const sides = [
      { side: '上' as const, distance: Math.abs(vy - Math.min(...ys)) },
      { side: '右' as const, distance: Math.abs(vx - Math.max(...xs)) },
      { side: '下' as const, distance: Math.abs(vy - Math.max(...ys)) },
      { side: '左' as const, distance: Math.abs(vx - Math.min(...xs)) },
    ];
    return sides.reduce((nearest, current) => current.distance < nearest.distance ? current : nearest).side;
  };
  const texts = parseTextElements(body);
  const diamondName = (diamond: Extract<Shape, { kind: 'polygon' }>): string => texts
    .find(text => pointInPolygon(text.x, text.y, diamond.points) && !BRANCH_LABEL_RE.test(text.content))?.content ?? '';
  const describeDiamond = (diamond: Extract<Shape, { kind: 'polygon' }>): string => {
    const name = diamondName(diamond);
    return name ? `判定「${name}」` : `判定菱形 (${diamond.points.map(([x, y]) => `${x},${y}`).join(' ')})`;
  };

  const issues: CanvasGeometryIssue[] = [];
  const outEdges: Array<Array<[number, number]>> = [];
  const inEdges: Array<Array<[number, number]>> = [];

  // 1. 菱形的入边 / 出边是否画全
  for (const diamond of diamonds) {
    const incoming = connectors.filter(points => touches(points[points.length - 1], diamond) && !touches(points[0], diamond));
    const outgoing = connectors.filter(points => touches(points[0], diamond) && !touches(points[points.length - 1], diamond));
    inEdges.push(...incoming);
    outEdges.push(...outgoing);
    const name = describeDiamond(diamond);
    if (incoming.length === 0) {
      issues.push({
        kind: 'decision-branch-missing',
        severe: true,
        description: `${name}没有入边：前一步没有箭头连到它，看起来这个判定凭空出现。`
          + '请从上一步节点的边画一根带箭头的线，终点落在菱形的顶点上。',
      });
    }
    if (outgoing.length < 2) {
      issues.push({
        kind: 'decision-branch-missing',
        severe: true,
        description: `${name}只有 ${outgoing.length} 条出边：判定必须同时画出「是」「否」两条出边，`
          + '各自连到对应的下一步节点（从菱形左右或上下顶点引出），并在每条出边旁标「是 / 否」。',
      });
    }

    const incomingVertexIndexes = new Set(incoming
      .map(points => attachedVertexIndex(points[points.length - 1], diamond))
      .filter((index): index is number => index != null));
    const reusedVertexIndex = outgoing
      .map(points => attachedVertexIndex(points[0], diamond))
      .find((index): index is number => index != null && incomingVertexIndexes.has(index));
    if (reusedVertexIndex != null) {
      const side = describeVertexSide(diamond, reusedVertexIndex);
      const hint = `${name}的入边和一条出边共用了菱形${side}顶点，出边看起来像从入边中途分叉。`
        + '请让输入顶点只负责入边，把复用它的出边改从另一个空闲顶点引出；'
        + '例如下顶点已用于「是」时，把「否」对应节点移到上方并从上顶点接红色虚线，不要绕回输入侧。';
      issues.push({
        kind: 'decision-port-reused',
        severe: true,
        description: hint,
        briefHint: hint,
      });
    }
  }

  // 2. 「是 / 否」标签必须挂在菱形出边旁。距离按标签**外框**算，不按中心：竖线标签按公式
  //    放在线右 16px、左对齐，「否（重试）」这种长标签的中心离线 40px 以上，但外框贴着线。
  const distanceToPolyline = (box: Bbox, points: Array<[number, number]>): number => {
    const corners: Array<[number, number]> = [
      [box.x, box.y], [box.x + box.w, box.y], [box.x, box.y + box.h], [box.x + box.w, box.y + box.h],
    ];
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i + 1 < points.length; i += 1) {
      const [a, b] = [points[i], points[i + 1]];
      if (segmentIntersectsRect(a[0], a[1], b[0], b[1], box)) return 0;
      for (const corner of corners) best = Math.min(best, distanceToSegment(corner[0], corner[1], a, b));
      for (const [px, py] of [a, b]) {
        const dx = Math.max(box.x - px, 0, px - (box.x + box.w));
        const dy = Math.max(box.y - py, 0, py - (box.y + box.h));
        best = Math.min(best, Math.hypot(dx, dy));
      }
    }
    return best;
  };
  for (const text of texts) {
    if (!BRANCH_LABEL_RE.test(text.content.trim())) continue;
    const cx = text.bbox.x + text.bbox.w / 2;
    const cy = text.bbox.y + text.bbox.h / 2;
    const insideDiamond = diamonds.find(diamond => pointInPolygon(cx, cy, diamond.points));
    if (insideDiamond) {
      issues.push({
        kind: 'branch-label-misplaced',
        severe: true,
        description: `分支标签「${text.content}」写在${describeDiamond(insideDiamond)}的菱形内部，没有挂在任何出边上，读不出是哪条分支。`
          + `请把它移到对应出边旁：竖线标签 x = 线x + ${LABEL_OFFSET_FROM_VERTICAL_LINE_PX}、横线标签 y = 线y − ${LABEL_OFFSET_FROM_HORIZONTAL_LINE_PX}。`,
      });
      continue;
    }
    const nearestOut = Math.min(...outEdges.map(points => distanceToPolyline(text.bbox, points)), Number.POSITIVE_INFINITY);
    const nearestIn = Math.min(...inEdges.map(points => distanceToPolyline(text.bbox, points)), Number.POSITIVE_INFINITY);
    if (nearestOut <= BRANCH_LABEL_MAX_DISTANCE_PX && nearestOut <= nearestIn) continue;
    issues.push({
      kind: 'branch-label-misplaced',
      severe: true,
      description: nearestIn < nearestOut && nearestIn <= BRANCH_LABEL_MAX_DISTANCE_PX
        ? `分支标签「${text.content}」贴着的是判定菱形的入边，看起来在标注进入判定的那根线。请把它移到菱形对应出边旁。`
        : `分支标签「${text.content}」(x=${formatCoord(text.x)} y=${formatCoord(text.y)}) 附近没有任何判定菱形的出边，不知道在标哪条分支。`
          + '「是 / 否」只能写在菱形出边旁；这条出边如果漏画了，先把它画出来。',
    });
  }
  return issues;
};

/**
 * 不带箭头的连线留了悬空线头（2026-11-25 电商交易整体架构现场）。
 *
 * 分层架构图改成「层间总线、不带箭头」后，箭头终点检查（只查带 marker-end 的线）管不到
 * 它们：现场存储层往下三根竖线停在空白处、支付流水库右侧总线多伸出一截，全部放行。
 *
 * 判据：把不带箭头的线按「一端落在另一段线上」连成网；**只查碰到过节点的网**（时间线
 * 主轴、装饰线、分隔线碰不到带文字的节点框，不会进来）。网里每个线头必须落在节点边上 /
 * 节点框内，或落在另一段线（含带箭头的线）上，否则就是悬空。
 * 数据图（根 `data-chart`）整图跳过：坐标轴、网格线、参考线的线头本来就不接东西。
 */
const findDanglingConnectorIssues = (svg: string): CanvasGeometryIssue[] => {
  // 数据图：根 data-chart，或老图根上没写但数据点带 data-x（历史回放里有折线图漏写 data-chart）。
  if (/<svg\b[^>]*\bdata-chart\s*=/i.test(svg) || /\bdata-x\s*=/.test(svg)) return [];
  // 箭头写在 <style> 的 CSS 类里（`.arrow{marker-end:…}`，老图写法）：认不出哪些线带箭头，
  // 箭头尖（refX=0 时伸出终点外）接上节点的线会被误判悬空 —— 整图跳过。现行规范要求内联。
  if (/<style\b[^>]*>[\s\S]*?marker-end[\s\S]*?<\/style>/i.test(svg)) return [];
  const body = stripDefinitions(svg);
  if (/<(?:g|rect|line|path|polyline|polygon|circle)\b[^>]*\btransform\s*=/i.test(body)) return [];

  const anchors: Array<[number, number]> = [];
  // 文字里常带 `<tspan>`（上下标，如「Q（n×d_k）」），按整段 <text>…</text> 取，去掉内层标签再判空
  //（2026-11-25 历史回放：只认无子标签的 <text> 时 Q/K/V 节点没认成节点，误报线头悬空）。
  for (const match of body.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const x = layoutNum(match[1] ?? '', 'x');
    const y = layoutNum(match[1] ?? '', 'y');
    if (x != null && y != null && (match[2] ?? '').replace(/<[^>]*>/g, '').trim()) anchors.push([x, y]);
  }
  const shapeBox = (shape: Shape): { x: number; y: number; w: number; h: number } => {
    if (shape.kind === 'rect') return shape;
    if (shape.kind === 'circle') return { x: shape.cx - shape.r, y: shape.cy - shape.r, w: shape.r * 2, h: shape.r * 2 };
    const xs = shape.points.map(([px]) => px);
    const ys = shape.points.map(([, py]) => py);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  };
  const allShapes = parseShapes(body);
  const nodes = allShapes.filter(shape => {
    const box = shapeBox(shape);
    return box.w >= LAYOUT_NODE_MIN_W && box.h >= LAYOUT_NODE_MIN_H
      && anchors.some(([ax, ay]) => pointInBox(ax, ay, box));
  });
  if (nodes.length < 2) return [];

  type Wire = { points: Array<[number, number]>; arrow: boolean };
  const wires: Wire[] = parseWires(body);
  const plain = wires.map((wire, index) => ({ wire, index })).filter(({ wire }) => !wire.arrow);
  if (plain.length === 0) return [];

  const touches = ([px, py]: [number, number], shape: Shape): boolean => {
    if (pointInBox(px, py, shapeBox(shape))) return true;
    const [bx, by] = closestOnShapeBoundary(px, py, shape);
    return Math.hypot(bx - px, by - py) <= DANGLING_ATTACH_TOLERANCE_PX;
  };
  const onNode = (point: [number, number]): boolean => nodes.some(shape => touches(point, shape));
  /** 线头接上了任何形状都不算悬空 —— 含手画的小三角箭头（polygon）、圆点等非节点形状。 */
  const onAnyShape = (point: [number, number]): boolean => allShapes.some(shape => touches(point, shape));
  /** 线头 point（属于 wires[owner] 的 end 端）落在哪些别的线上。 */
  const attachedWires = (point: [number, number], owner: number, end: 'first' | 'last'): number[] => {
    const hits: number[] = [];
    wires.forEach((wire, index) => {
      const segments = wire.points.length - 1;
      for (let k = 0; k < segments; k += 1) {
        // 自己这一端所在的那段不算（线头当然落在自己身上）。
        if (index === owner && ((end === 'first' && k === 0) || (end === 'last' && k === segments - 1))) continue;
        if (distanceToSegment(point[0], point[1], wire.points[k], wire.points[k + 1]) <= DANGLING_ATTACH_TOLERANCE_PX) {
          hits.push(index);
          return;
        }
      }
    });
    return hits;
  };

  // 并查集：线头落在另一段线上就算连通。
  const parent = wires.map((_, index) => index);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const touchesNode = new Set<number>();
  const ends = plain.flatMap(({ wire, index }) => ([
    { index, end: 'first' as const, point: wire.points[0], prev: wire.points[1] },
    { index, end: 'last' as const, point: wire.points[wire.points.length - 1], prev: wire.points[wire.points.length - 2] },
  ]));
  const endState = ends.map(item => {
    const node = onNode(item.point);
    const attached = attachedWires(item.point, item.index, item.end);
    for (const other of attached) parent[find(item.index)] = find(other);
    return { ...item, node, attached };
  });
  for (const item of endState) if (item.node) touchesNode.add(item.index);
  wires.forEach((wire, index) => {
    if (wire.arrow) touchesNode.add(index); // 带箭头的线本来就连节点
  });
  const componentsTouchingNode = new Set([...touchesNode].map(find));
  /**
   * 骨干线（时序图生命线、时间线主轴）：一端在节点上，中段挂着别的线的端点。它的另一端
   * 本来就伸进空白（2026-11-25 历史回放：时序图 7 条生命线全被误报）。
   * 分层图的问题线不满足：竖线停在空白处的中段没挂东西；多伸出的总线另一端在线上不在节点上。
   */
  const isBackbone = (index: number): boolean => {
    const { points } = wires[index];
    if (!onNode(points[0]) && !onNode(points[points.length - 1])) return false;
    return wires.some((wire, other) => other !== index
      && [wire.points[0], wire.points[wire.points.length - 1]].some(end => {
        const isOwnEnd = (p: [number, number]) => Math.hypot(p[0] - end[0], p[1] - end[1]) <= DANGLING_ATTACH_TOLERANCE_PX;
        if (isOwnEnd(points[0]) || isOwnEnd(points[points.length - 1])) return false;
        return points.slice(1).some((p, k) => distanceToSegment(end[0], end[1], points[k], p) <= DANGLING_ATTACH_TOLERANCE_PX);
      }));
  };

  const issues: CanvasGeometryIssue[] = [];
  for (const item of endState) {
    if (item.node || item.attached.length > 0) continue;
    if (!componentsTouchingNode.has(find(item.index))) continue;
    if (onAnyShape(item.point) || isBackbone(item.index)) continue;
    const [px, py] = item.point;
    const [qx, qy] = item.prev;
    // 修正建议：这段线上离线头最近的接线点（任一别的线的端点落在这段上），多伸出来的总线
    // 截到这里；没有接线点再给最近的节点边。
    let trimTo: [number, number] | null = null;
    let trimDistance = Number.POSITIVE_INFINITY;
    wires.forEach((wire, index) => {
      if (index === item.index) return;
      for (const end of [wire.points[0], wire.points[wire.points.length - 1]]) {
        const distance = Math.hypot(end[0] - px, end[1] - py);
        if (distance > DANGLING_ATTACH_TOLERANCE_PX && distance < trimDistance
          && distanceToSegment(end[0], end[1], item.prev, item.point) <= DANGLING_ATTACH_TOLERANCE_PX) {
          trimTo = end;
          trimDistance = distance;
        }
      }
    });
    let fix: string;
    if (trimTo) {
      fix = `这一段多伸出来了，把线头截到 (${formatCoord(trimTo[0])},${formatCoord(trimTo[1])})（这段线上最外侧的接线点）。`;
    } else {
      let nearest: { point: [number, number]; distance: number } | null = null;
      for (const shape of nodes) {
        const point = closestOnShapeBoundary(px, py, shape);
        const distance = Math.hypot(point[0] - px, point[1] - py);
        if (!nearest || distance < nearest.distance) nearest = { point, distance };
      }
      fix = nearest
        ? `如果它要连到节点，线头改到最近的节点边上 (${formatCoord(nearest.point[0])},${formatCoord(nearest.point[1])})，最后一段保持水平或竖直；如果不需要这根线，删掉它。`
        : '接到目标节点边上，或删掉这根线。';
    }
    issues.push({
      kind: 'connector-dangling-end',
      severe: true,
      description: `连线 (${formatCoord(qx)},${formatCoord(qy)})→(${formatCoord(px)},${formatCoord(py)}) 的线头 (${formatCoord(px)},${formatCoord(py)}) 悬空：既没接到节点边上，也没接到其他连线上，看起来像断线。${fix}`,
    });
  }
  return issues;
};

const rectsIntersect = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** `outer` 完整包住 `inner`（允许贴边）。 */
const rectContains = (
  outer: { x: number; y: number; w: number; h: number },
  inner: { x: number; y: number; w: number; h: number },
): boolean => inner.x >= outer.x && inner.y >= outer.y
  && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

/**
 * 容器框：完整包住至少一个**比它小**的矩形的框（层带、分区容器、泳道背景）。
 *
 * 2026-11-22 测试包现场（电商架构图 20 个 issue，几何重驱把 3 张图全部重画）：层名
 * 「用户请求」「路由分发」这类标签落在层带边缘 / 两条层带之间的缝里，与 x=20 w=640
 * 的大层带相交，被判「与矩形相交但不是框内标签」。容器本来就是装东西的，文字压在
 * 它的底色上是正常排版；真正要查的是文字压**节点框**。
 *
 * 判据取「包住别的矩形」而不是「面积大」：大节点框（一张宽卡片）里没有子矩形，仍然
 * 要查文字有没有压上去。
 */
export const findContainerRects = <T extends { x: number; y: number; w: number; h: number }>(rects: T[]): Set<T> => {
  const containers = new Set<T>();
  for (const outer of rects) {
    if (rects.some(inner => inner !== outer
      && inner.w * inner.h < outer.w * outer.h
      && rectContains(outer, inner))) {
      containers.add(outer);
    }
  }
  return containers;
};

/**
 * 线段膨胀成矩形后与 bbox 求交。
 * 容差 12px（2026-11-16 15:33 实测修正）：4px 只能抓「几何相交」，抓不住「视觉贴线」
 * —— 现场标签距线 8px（x 方向 gap），几何分离但用户看到的就是压线。规范要求 ≥6px，
 * 校验取 12px 视觉安全距离（比规范宽一倍，紧凑但可读的布局仍能通过）。
 */
const LINE_OVERLAP_TOLERANCE_PX = CanvasLabelGeometry.LineClearancePx;
const lineIntersectsBbox = (
  line: SvgLineElement,
  bbox: { x: number; y: number; w: number; h: number },
): boolean => {
  const minX = Math.min(line.x1, line.x2) - LINE_OVERLAP_TOLERANCE_PX;
  const maxX = Math.max(line.x1, line.x2) + LINE_OVERLAP_TOLERANCE_PX;
  const minY = Math.min(line.y1, line.y2) - LINE_OVERLAP_TOLERANCE_PX;
  const maxY = Math.max(line.y1, line.y2) + LINE_OVERLAP_TOLERANCE_PX;
  return rectsIntersect(bbox, { x: minX, y: minY, w: maxX - minX, h: maxY - minY });
};

/** 线段真的穿过文字（不加间距容差）——字被划掉、读不清，属于严重问题。 */
const lineCrossesBbox = (
  line: SvgLineElement,
  bbox: { x: number; y: number; w: number; h: number },
): boolean => rectsIntersect(bbox, {
  x: Math.min(line.x1, line.x2),
  y: Math.min(line.y1, line.y2),
  w: Math.max(Math.abs(line.x2 - line.x1), 0.01),
  h: Math.max(Math.abs(line.y2 - line.y1), 0.01),
});

/**
 * 2026-11-17（会话 4a1be10b 折线图现场）：y 轴刻度标签贴轴线是数据图的**正常形态**
 *（ECharts/Excel 同款），但校验器把轴线当普通线段查，12px 容差把「刻度标签贴轴」
 * 全部打成压线 —— 模型改 3 次都没过（issues 3→23 暴涨），最后 as-is 收场。
 *
 * 判据（收窄，只豁免真正的刻度标签）：
 *   - 文字是**轴线刻度**：竖直轴（x1===x2）左侧的短文本（数字/单位，宽 ≤60px），
 *     且文字 y 落在轴的 y 范围内；
 *   - 或水平轴（y1===y2）下方的短文本，且文字 x 落在轴的 x 范围内。
 * 流程图的分支标签（「通过」「拒绝」）不满足「短数字文本 + 贴轴」形态，不会被豁免。
 */
const isAxisTickLabel = (
  text: { content: string; bbox: { x: number; y: number; w: number; h: number } },
  lines: SvgLineElement[],
): boolean => {
  const content = text.content.trim();
  if (!content || content.length > 8) return false;
  // 刻度值是数字（可含千分位/百分号/时间单位字），不是流程图的分支语义词。
  if (!/^[0-9.,%万亿kKmM元单位:：月日年周时点分秒\s]+$/.test(content)) return false;
  for (const line of lines) {
    // 竖直轴：文字在轴附近（左贴或轻微跨轴都算 —— anchor 写错导致文字跨轴是
    // 数据图常见形态，视觉上刻度贴轴可读性没问题），y 在轴范围附近
    //（首末刻度会略超出轴端点，容差 16px）。
    if (line.x1 === line.x2) {
      const axisX = line.x1;
      if (text.bbox.x >= axisX - 60 && text.bbox.x <= axisX + 4
        && text.bbox.y >= Math.min(line.y1, line.y2) - 16
        && text.bbox.y + text.bbox.h <= Math.max(line.y1, line.y2) + 16) {
        return true;
      }
    }
    // 水平轴：文字在轴下方、x 在轴范围附近（首末刻度容差 16px）。
    if (line.y1 === line.y2) {
      const axisBottom = line.y1;
      if (text.bbox.y >= axisBottom - 2
        && text.bbox.x >= Math.min(line.x1, line.x2) - 16
        && text.bbox.x + text.bbox.w <= Math.max(line.x1, line.x2) + 16) {
        return true;
      }
    }
  }
  return false;
};

/**
 * 给模型的**具体**新坐标（2026-11-16）：只说「按公式重算」时模型会照旧写回原值
 *（现场 4 次重画里 3 次坐标没变）；直接给数字，改一次就过。斜线不给公式，只提示换侧。
 */
const suggestLabelPlacement = (line: SvgLineElement): string => {
  const midX = Math.round((line.x1 + line.x2) / 2);
  const midY = Math.round((line.y1 + line.y2) / 2);
  if (line.x1 === line.x2) {
    return `竖线标签请改为 x=${line.x1 + LABEL_OFFSET_FROM_VERTICAL_LINE_PX} y=${midY}、text-anchor="start"、dominant-baseline="central"（x = 线x + ${LABEL_OFFSET_FROM_VERTICAL_LINE_PX}）。`;
  }
  if (line.y1 === line.y2) {
    return `横线标签请改为 x=${midX} y=${line.y1 - LABEL_OFFSET_FROM_HORIZONTAL_LINE_PX}、text-anchor="middle"、dominant-baseline="central"（y = 线y − ${LABEL_OFFSET_FROM_HORIZONTAL_LINE_PX}）。`;
  }
  return `请把标签移到线外侧，与线保持 ≥${LINE_OVERLAP_TOLERANCE_PX}px。`;
};

/**
 * 从 HTML 里提取图表的 <svg>…</svg> 块。
 * 2026-11-16 15:45 实测修正：文档 HTML 里第一个 <svg 是引擎注入脚本里的**字符串
 * 模板**（`width="'+width+'"`，161 字符），不是图表 —— 直接 indexOf 会抓错。
 * 判据改为：找带 viewBox 且不含 JS 拼接痕迹（'+）的 svg 块。
 */
export const extractSvg = (html: string): string | null => {
  let searchFrom = 0;
  for (;;) {
    const start = html.indexOf('<svg', searchFrom);
    if (start < 0) return null;
    const end = html.indexOf('</svg>', start);
    if (end < 0) return null;
    const block = html.slice(start, end + 6);
    if (VIEWBOX_RE.test(block) && !block.includes("'+")) {
      return block;
    }
    searchFrom = end + 6;
  }
};

/**
 * 校验一份 SVG 的几何（导出给测试直接用）。
 * 返回 issues 数组；空数组 = 通过。
 */
type Bbox = { x: number; y: number; w: number; h: number };

/**
 * 画布过宽 / 文字过小（2026-11-25 会话 cf018a82）。
 *
 * 6 层 × 4 个超长部门名的组织架构图：第一版画在 680 宽画布里，字出界、压框被打回，
 * 反馈里还写着「或加宽画布」；主模型于是在说明书里写了 viewBox 宽 2800，出图模型照做，
 * 元素互不相交 → 0 问题通过。卡片按约 680 宽等比缩放，13px 字在屏幕上只剩约 3px。
 *
 * 判据：屏幕显示宽度按 min(viewBox 宽, 根节点内联 max-width, 680) 估算，
 * 缩放比 = 显示宽 / viewBox 宽；最小字号 × 缩放比 < MinTextFontPx 即严重（一眼看不清）。
 * 只超宽、缩放后字号仍可读的报不严重（委派模式不为它重画）。整图只报一条。
 */
const SVG_ROOT_TAG_RE = /<svg\b[^>]*>/i;
const findCanvasScaleIssues = (
  svg: string,
  viewW: number | null,
  texts: SvgTextElement[],
): CanvasGeometryIssue[] => {
  if (viewW == null || viewW <= 0 || texts.length === 0) return [];
  const { MaxViewBoxWidthPx, MinTextFontPx } = CanvasLayoutLimits;
  const rootTag = SVG_ROOT_TAG_RE.exec(svg)?.[0] ?? '';
  const declaredMax = Number.parseFloat(/max-width\s*:\s*([\d.]+)px/i.exec(rootTag)?.[1] ?? '');
  const displayW = Math.min(
    viewW,
    MaxViewBoxWidthPx,
    Number.isFinite(declaredMax) && declaredMax > 0 ? declaredMax : Number.POSITIVE_INFINITY,
  );
  const scale = displayW / viewW;
  const minFont = Math.min(...texts.map(text => text.fontSize));
  const shownFont = Math.round(minFont * scale * 10) / 10;
  const tooWide = viewW > MaxViewBoxWidthPx;
  const tooSmall = shownFont < MinTextFontPx;
  if (!tooWide && !tooSmall) return [];
  // 2026-12-07：原建议写「把并排节点改成纵向排列」，流程图被它打回后主链改成竖排，节点一多
  // 图就拉得很长。校验器不知道图型，所以改成对图型中性的说法：放不下是换行，不是把横排改竖排。
  const layoutHint = '放不下时缩短节点文字，或减少同一行的节点数后换行排（流程图按主链横排、放不下折行的版式）；'
    + '不要把横向的主流程改成竖向单列，重写说明书时不要写画布宽度、坐标和字号';
  if (tooSmall) {
    return [{
      kind: 'text-too-small',
      severe: true,
      description: tooWide
        ? `画布 viewBox 宽 ${viewW} 超过上限 ${MaxViewBoxWidthPx}，卡片会把整图等比缩小到约 ${Math.round(scale * 100)}%，`
          + `${minFont}px 文字在屏幕上只剩约 ${shownFont}px，看不清。请把 viewBox 宽控制在 ${MaxViewBoxWidthPx} 以内、文字保持 12–14px；${layoutHint}`
        : `文字字号 ${minFont}px 在屏幕上约 ${shownFont}px，低于可读下限 ${MinTextFontPx}px。请把节点文字改回 14px、标签 12px；${layoutHint}`,
    }];
  }
  return [{
    kind: 'viewbox-too-wide',
    severe: false,
    description: `画布 viewBox 宽 ${viewW} 超过上限 ${MaxViewBoxWidthPx}，会被等比缩小到约 ${Math.round(scale * 100)}%（${minFont}px 字显示约 ${shownFont}px）。请把宽度压回 ${MaxViewBoxWidthPx} 以内；${layoutHint}`,
  }];
};

/**
 * 文字与文字互相重叠（2026-11-23 柱线组合图现场）。
 *
 * 4 月柱顶「78元」和折线点旁「1.8万单」挤在同一处，原有四项检查都只看文字和线 / 框，
 * 文字对文字是盲区，叠字图照样判通过。判据：两段文字估算 bbox 各内缩 1px 后仍相交
 *（内缩吃掉宽度估算误差，贴边不报）；同内容同位置的重复文字（描边衬底写法）不算。
 * 字压字一眼可见，按严重问题处理。
 */
const TEXT_OVERLAP_SHRINK_PX = 1;
/**
 * 数据点标签的位置建议：label 文字下标 → 「改为 x=… y=…（…）」。
 * 2026-11-25 会话 80531fab：叠字检查一律建议「上移 N px」，用在折线点标签上会把标签挪离自己的
 * 点（4 个标签上移 23px，浮到相邻点旁边）。点标签之间叠字时改给公式坐标。
 */
type DataLabelHints = Map<number, string>;
const findTextTextOverlaps = (
  texts: SvgTextElement[],
  dataLabelHints: DataLabelHints = new Map(),
  isDataChart = false,
): CanvasGeometryIssue[] => {
  const issues: CanvasGeometryIssue[] = [];
  const shrink = (b: Bbox): Bbox => ({
    x: b.x + TEXT_OVERLAP_SHRINK_PX,
    y: b.y + TEXT_OVERLAP_SHRINK_PX,
    w: Math.max(b.w - 2 * TEXT_OVERLAP_SHRINK_PX, 0),
    h: Math.max(b.h - 2 * TEXT_OVERLAP_SHRINK_PX, 0),
  });
  for (let i = 0; i < texts.length; i += 1) {
    for (let j = i + 1; j < texts.length; j += 1) {
      const a = texts[i];
      const b = texts[j];
      if (a.content === b.content && a.x === b.x && a.y === b.y) continue;
      if (!rectsIntersect(shrink(a.bbox), shrink(b.bbox))) continue;
      const pointHint = dataLabelHints.get(j) ?? dataLabelHints.get(i);
      if (pointHint) {
        const target = dataLabelHints.has(j) ? b : a;
        issues.push({
          kind: 'text-text-overlap',
          severe: true,
          description: `文字「${a.content}」(bbox x=${a.bbox.x.toFixed(0)} y=${a.bbox.y.toFixed(0)} w=${a.bbox.w.toFixed(0)}) 与文字「${b.content}」(bbox x=${b.bbox.x.toFixed(0)} y=${b.bbox.y.toFixed(0)} w=${b.bbox.w.toFixed(0)}) 互相重叠。`
            + `「${target.content}」是数据点标签，必须紧贴自己的点：请改为 ${pointHint}；**不要整体上移 / 平移远离数据点**（标签会看起来像别的点的数值）。`
            + `仍放不下就省掉这个标签（数值交给悬浮提示）。`,
        });
        continue;
      }
      // 修正坐标：把后写的那段（组合图里通常是后画的折线标签）整体上移到前一段上方。
      // 「组合图标签避让」只对数据图有意义（2026-11-26 诊断包 fef1484c：流程图节点名叠字也收到
      // 「只给折线系列写常驻标签」，被带进了说明书）；结构图改成「拉开节点」。
      const shiftUp = Math.ceil(b.bbox.y + b.bbox.h - a.bbox.y + CanvasDataLabelGeometry.TextClearancePx);
      const overlapPrefix = `文字「${a.content}」(bbox x=${a.bbox.x.toFixed(0)} y=${a.bbox.y.toFixed(0)} w=${a.bbox.w.toFixed(0)}) 与文字「${b.content}」(bbox x=${b.bbox.x.toFixed(0)} y=${b.bbox.y.toFixed(0)} w=${b.bbox.w.toFixed(0)}) 互相重叠。`;
      issues.push({
        kind: 'text-text-overlap',
        severe: true,
        description: isDataChart
          ? `${overlapPrefix}可把「${b.content}」改到 y=${Math.round(b.y - shiftUp)}（上移 ${shiftUp}px），或按「组合图标签避让」规则：只给折线系列写常驻标签（按数据点标签公式），柱顶标签省掉（仅最大值 / 末根且距同列折线点 ≥28px 时可保留），柱值交给悬浮提示。`
          : `${overlapPrefix}两段文字属于不同节点时，说明这两个节点叠在一起或挨得太近：请把节点拉开（节点框之间留出间隙），每段文字只留在自己的节点框里；同一节点的两行文字则上下错开。`,
      });
    }
  }
  return issues;
};

/** 线段与矩形是否真正相交（Liang–Barsky 裁剪；斜线不能用外接框近似）。 */
const segmentIntersectsRect = (
  ax: number, ay: number, bx: number, by: number, rect: Bbox,
): boolean => {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const clips: Array<[number, number]> = [
    [-dx, ax - rect.x],
    [dx, rect.x + rect.w - ax],
    [-dy, ay - rect.y],
    [dy, rect.y + rect.h - ay],
  ];
  for (const [p, q] of clips) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
  }
  return t0 < t1;
};

/**
 * 数据点标签的建议坐标（公式见 shared/canvas/constants 的 CanvasDataLabelGeometry，
 * 常驻提示词与技能同源）。
 */
const suggestDataPointLabel = (
  points: Array<[number, number]>,
  index: number,
): string => {
  const [px, py] = points[index];
  const prev = points[index - 1];
  const next = points[index + 1];
  const g = CanvasDataLabelGeometry;
  const isPeak = (!prev || prev[1] >= py) && (!next || next[1] >= py);
  const isValley = prev != null && next != null && prev[1] < py && next[1] < py;
  if (isValley) return `x=${px} y=${py + g.BelowPx}、text-anchor="middle"（谷值点，标签写在点正下方）`;
  if (!next || isPeak) return `x=${px} y=${py - g.AbovePx}、text-anchor="middle"（峰值 / 末点，标签写在点正上方）`;
  // SVG y 向下：下一点 y 更小 = 线段向右上升，右上方被线占住，标签放左上。
  if (next[1] < py) return `x=${px - g.SideGapPx} y=${py - g.SideRisePx}、text-anchor="end"（右侧线段上升，标签放点左上方）`;
  return `x=${px + g.SideGapPx} y=${py - g.SideRisePx}、text-anchor="start"（右侧线段下降，标签放点右上方）`;
};

/**
 * 数据折线穿过文字（2026-11-23 同一现场：折线从「78元」字身上划过）。
 *
 * 11-17 起压线检查只查带箭头的连线，为的是放过坐标轴 / 网格线 / 图例线；数据折线也
 * 不带箭头，于是一起被放过了。这里不放开那条限制，只额外认「数据折线」：不带箭头、
 * 至少 2 个折点正好落在 `data-x` 数据点 `<circle>` 圆心上（±1px）的 path / polyline。
 * 坐标轴、网格线、图例短线都串不起数据点，不会进来。只报真正穿过字身（无容差）的情况。
 */
const findDataLineThroughText = (svg: string, texts: SvgTextElement[]): CanvasGeometryIssue[] => {
  const body = stripDefinitions(svg);
  const dataPoints: Array<[number, number]> = [];
  for (const match of body.matchAll(/<circle\b([^>]*)\/?>/gi)) {
    const attrs = match[1] ?? '';
    if (!/\bdata-x\s*=/.test(attrs)) continue;
    const cx = num(attrs, 'cx');
    const cy = num(attrs, 'cy');
    if (cx != null && cy != null) dataPoints.push([cx, cy]);
  }
  if (dataPoints.length < 2) return [];
  const isDataPoint = ([x, y]: [number, number]) =>
    dataPoints.some(([cx, cy]) => Math.abs(cx - x) <= 1 && Math.abs(cy - y) <= 1);

  const inheritsArrow = buildInheritedMarkerLookup(body);
  const issues: CanvasGeometryIssue[] = [];
  for (const match of body.matchAll(/<(path|polyline)\b([^>]*)\/?>/gi)) {
    const attrs = match[2] ?? '';
    if ((readOwnMarker(attrs) ?? inheritsArrow(match.index ?? 0))) continue;
    if (/\btransform\s*=/.test(attrs)) continue;
    let points: Array<[number, number]> | null = null;
    if (match[1].toLowerCase() === 'path') {
      const d = /\bd="([^"]*)"/.exec(attrs)?.[1];
      if (d) points = tracePathPoints(d);
    } else {
      const raw = /\bpoints="([^"]*)"/.exec(attrs)?.[1];
      if (raw) points = parsePointList(raw);
    }
    if (!points || points.filter(isDataPoint).length < 2) continue;
    for (const text of texts) {
      for (let k = 0; k + 1 < points.length; k += 1) {
        const [ax, ay] = points[k];
        const [bx, by] = points[k + 1];
        if (!segmentIntersectsRect(ax, ay, bx, by, text.bbox)) continue;
        // 最近的折点：是数据点就给它的标签公式坐标（多半是这段字本来就是它的标签）。
        const textCx = text.bbox.x + text.bbox.w / 2;
        const textCy = text.bbox.y + text.bbox.h / 2;
        let nearest = 0;
        points.forEach(([x, y], idx) => {
          const [nx, ny] = points![nearest];
          if (Math.hypot(x - textCx, y - textCy) < Math.hypot(nx - textCx, ny - textCy)) nearest = idx;
        });
        const hint = isDataPoint(points[nearest])
          ? `若它是数据点 (${points[nearest][0]},${points[nearest][1]}) 的标签，请改为 ${suggestDataPointLabel(points, nearest)}；若是柱顶标签，请省掉它（数值交给悬浮提示）或移到折线另一侧。`
          : '请把文字移到折线外侧。';
        issues.push({
          kind: 'data-line-through-text',
          severe: true,
          description: `数据折线线段 (${ax},${ay})→(${bx},${by}) 从文字「${text.content}」(bbox x=${text.bbox.x.toFixed(0)} y=${text.bbox.y.toFixed(0)} w=${text.bbox.w.toFixed(0)}) 上穿过。${hint}`,
        });
        break;
      }
    }
  }
  return issues;
};

const rectKey = (r: { x: number; y: number; w: number; h: number }): string => `${r.x},${r.y},${r.w},${r.h}`;

/**
 * 数据点标签分析（2026-11-25 会话 80531fab）：按内容认出每个 data-x 圆点的数值标签
 * （见 widgetDataLabelMatch），给出两样东西：
 *   - hints：标签文字下标 → 公式坐标，供叠字检查改给「贴着点」的建议而不是「上移」；
 *   - issues：标签离自己的点超过 MaxLabelGapPx → `data-label-detached`（severe）。
 *     修复版按「上移 23px」避开叠字后 severe 归零，标签却浮到相邻点旁边；这项把它拦下。
 * 只看单系列、按 x 排序后的点（多系列标签避让另有规则，不报）；带平移分组的图跳过。
 */
const analyzeDataPointLabels = (
  svg: string,
  texts: SvgTextElement[],
): { hints: DataLabelHints; issues: CanvasGeometryIssue[] } => {
  const empty = { hints: new Map<number, string>(), issues: [] as CanvasGeometryIssue[] };
  const body = stripDefinitions(svg);
  if (/<(?:g|circle|text)\b[^>]*\stransform\s*=\s*"[^"]*(?:translate|scale|matrix)/i.test(body)) return empty;
  const points: Array<{ x: number; y: number; raw: string; series: string }> = [];
  const categories = new Set<string>();
  for (const match of body.matchAll(/<(circle|rect)\b([^>]*)\/?>/gi)) {
    const attrs = match[2] ?? '';
    const label = /\bdata-x\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
    if (label == null) continue;
    categories.add(label.trim());
    if (match[1].toLowerCase() !== 'circle' || /stroke-dasharray/i.test(attrs)) continue;
    const raw = /\bdata-y\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
    const cx = num(attrs, 'cx');
    const cy = num(attrs, 'cy');
    if (raw == null || cx == null || cy == null) continue;
    points.push({ x: cx, y: cy, raw: raw.trim(), series: /\bdata-series\s*=\s*"([^"]*)"/.exec(attrs)?.[1] ?? '' });
  }
  if (points.length < 2 || new Set(points.map(p => p.series)).size > 1) return empty;
  points.sort((a, b) => a.x - b.x);
  const labelOf = matchDataPointLabels(
    points,
    texts.map(text => ({ content: text.content, x: text.x, anchor: text.anchor, box: text.bbox })),
    categories,
  );
  const coords = points.map(p => [p.x, p.y] as [number, number]);
  const hints: DataLabelHints = new Map();
  const issues: CanvasGeometryIssue[] = [];
  for (const [p, t] of labelOf) {
    const hint = suggestDataPointLabel(coords, p);
    hints.set(t, hint);
    const gap = pointToBoxDistance(points[p], texts[t].bbox);
    if (gap <= CanvasDataLabelGeometry.MaxLabelGapPx) continue;
    issues.push({
      kind: 'data-label-detached',
      severe: true,
      description: `数据点 (${points[p].x},${points[p].y}) 的数值标签「${texts[t].content}」离点 ${gap.toFixed(0)}px，`
        + `看起来像是别的点的数值。请改为 ${hint}；与其他标签冲突时省掉它（数值交给悬浮提示），不要把标签平移到远离数据点的位置。`,
    });
  }
  return { hints, issues };
};

/** 数据柱：带 `data-x` 标注的 `<rect>`（见常驻提示词「悬浮交互标注」）。 */
const findDataBarKeys = (svg: string): Set<string> => {
  const keys = new Set<string>();
  for (const match of stripDefinitions(svg).matchAll(/<rect\b([^>]*)\/?>/gi)) {
    const attrs = match[1] ?? '';
    if (!/\bdata-x\s*=/.test(attrs)) continue;
    const x = num(attrs, 'x');
    const y = num(attrs, 'y');
    const w = num(attrs, 'width');
    const h = num(attrs, 'height');
    if (x != null && y != null && w != null && h != null) keys.add(rectKey({ x, y, w, h }));
  }
  return keys;
};

/** 框内文字：文字 bbox 四边离框边至少这么多才算收在框里（估宽有误差，留 2px）。 */
const NODE_LABEL_INSET_PX = 2;

/**
 * `<mask id>` 里挖空（fill 黑色）的矩形，按 mask id 索引（见 widgetLabelLineGap）。
 * 连线挂着这个 mask、文字落在挖空区里 = 压字的那段线已经去掉，不算压线。
 */
const parseMaskHoles = (svg: string): Map<string, LayoutBox[]> => {
  const holes = new Map<string, LayoutBox[]>();
  for (const mask of svg.matchAll(/<mask\b([^>]*)>([\s\S]*?)<\/mask>/gi)) {
    const id = /\bid="([^"]*)"/.exec(mask[1] ?? '')?.[1];
    if (!id) continue;
    const boxes: LayoutBox[] = [];
    for (const rect of (mask[2] ?? '').matchAll(/<rect\b([^>]*)\/?>/gi)) {
      const attrs = rect[1] ?? '';
      if (!/\bfill\s*[=:]\s*"?\s*(?:black|#000(?:000)?)\b/i.test(attrs)) continue;
      const [x, y, w, h] = [num(attrs, 'x'), num(attrs, 'y'), num(attrs, 'width'), num(attrs, 'height')];
      if (x != null && y != null && w != null && h != null && w > 0 && h > 0) boxes.push({ x, y, w, h, rounded: false });
    }
    holes.set(id, boxes);
  }
  return holes;
};

/**
 * 校验一份 SVG 的几何（导出给测试直接用）。
 * 返回 issues 数组；空数组 = 通过。
 */
export const validateSvgGeometry = (svg: string): CanvasGeometryIssue[] => {
  const issues: CanvasGeometryIssue[] = [];
  const viewBoxMatch = VIEWBOX_RE.exec(svg);
  const viewW = viewBoxMatch ? Number.parseFloat(viewBoxMatch[1]) : null;
  const viewH = viewBoxMatch ? Number.parseFloat(viewBoxMatch[2]) : null;

  const texts = parseTextElements(svg);
  // 遮罩里的矩形（整画布白底、挖空块）不是图上的框。
  const rects = parseRectElements(svg.replace(/<mask\b[\s\S]*?<\/mask>/gi, ''));
  const lines = parseLineElements(svg);
  // 标签压线只对「连线」查（2026-11-17 会话 b7027e6e）：数据图的坐标轴 / 网格线 /
  // 图例色块不带箭头，x 轴「Q1」贴轴、数值「610」挨网格线、「产品 A」挨图例线都是
  // 正常排版，原先一律判压线，季度营收看板一轮重画 8 次、模型最后把网格线删光。
  // 流程图连线都带 marker-end（常驻规范要求），压线检查不受影响。
  const connectorLines = lines.filter(line => line.hasArrow);
  const containerRects = findContainerRects(rects);
  const dataBarKeys = findDataBarKeys(svg);
  const maskHoles = parseMaskHoles(svg);

  for (const text of texts) {
    // 节点框内的正常标签（文字中心在框内、且文字整个收在框里）：线连的就是这个框，
    // 框内文字与框边连线「相交」是几何必然、视觉正常 —— 线检测与窄间隙检测都跳过。
    // （2026-11-16 15:41 实测修正：容差提到 12px 后，规范流程图的框内文字被误判压线。）
    // 2026-11-26 会话 94266bd2：原判据要求框宽 > 文字宽 × 1.4，「生成支付单」(65px) 放在
    // 89px 宽的框里（左右各留 12px，排版正常）不达标，被判「压住了不属于它的框」，一张
    // 合格的订单支付图因此被打回重画、重画版连线丢光。补一条「文字四边离框边 ≥ 2px」，
    // 两条满足其一即算框内（原判据保留：大框里文字略伸出框边的旧图不因此新增误报）。
    const textCx = text.bbox.x + text.bbox.w / 2;
    const textCy = text.bbox.y + text.bbox.h / 2;
    // 2026-11-27 会话 b5b5f7d0：「是」(12px) 落在「密码错误·计数+1」框的上边线上，中心在框内、
    // 框又远大于它，按「框 > 文字 × 1.4」被当成这个框的标签，压框 / 压线检查全部跳过。框里已经
    // 有自己的标签时，短的分支标签（是 / 否…）不是它的标签：只认整个收在框内（四边留 2px）的情况。
    const isBranchLabel = BRANCH_LABEL_RE.test(text.content.trim());
    const rectHasOwnLabel = (rect: SvgRectElement) => texts.some(other => other !== text
      && !BRANCH_LABEL_RE.test(other.content.trim())
      && pointInBox(other.bbox.x + other.bbox.w / 2, other.bbox.y + other.bbox.h / 2, rect));
    const isNodeLabel = rects.some(rect => (
      textCx >= rect.x && textCx <= rect.x + rect.w
      && textCy >= rect.y && textCy <= rect.y + rect.h
      && (
        ((rect.w > text.bbox.w * 1.4 && rect.h > text.bbox.h * 1.4) && !(isBranchLabel && rectHasOwnLabel(rect)))
        || (text.bbox.x >= rect.x + NODE_LABEL_INSET_PX && text.bbox.x + text.bbox.w <= rect.x + rect.w - NODE_LABEL_INSET_PX
          && text.bbox.y >= rect.y + NODE_LABEL_INSET_PX && text.bbox.y + text.bbox.h <= rect.y + rect.h - NODE_LABEL_INSET_PX)
      )
    ));
    // 2026-11-17：轴线刻度标签贴轴是数据图正常形态（见 isAxisTickLabel 注释），
    // 线检测跳过 —— 否则折线图 y 轴刻度全部误报，模型改到预算烧光也过不了。
    const isTickLabel = isAxisTickLabel(text, lines);
    // 2026-11-27「采购申请审批泳道图」：泳道名「申请人」「部门主管」写在泳道背景（容器）里，
    // 背景远大于文字，被当成「框内标签」，回退线竖穿泳道名整段没查。容器不是文字的宿主框：
    // 只有落在容器里、没有别的非容器框收着的文字，压线照查。（压框 / 窄间隙仍按原判据。）
    const isNodeLabelForLines = isNodeLabel && rects.some(rect => !containerRects.has(rect)
      && textCx >= rect.x && textCx <= rect.x + rect.w && textCy >= rect.y && textCy <= rect.y + rect.h);
    // 1. 文字与连线相交（框内标签、轴刻度标签跳过；只查带箭头的连线；压字处已被遮罩挖空的线跳过）
    if (!isNodeLabelForLines && !isTickLabel) {
      for (const line of connectorLines) {
        if (line.maskId && maskHoles.get(line.maskId)?.some(hole => boxContainsLoose(hole, text.bbox))) continue;
        if (lineIntersectsBbox(line, text.bbox)) {
          issues.push({
            kind: 'text-line-overlap',
            severe: lineCrossesBbox(line, text.bbox),
            description: `文字「${text.content}」(bbox x=${text.bbox.x.toFixed(0)} y=${text.bbox.y.toFixed(0)} w=${text.bbox.w.toFixed(0)}) 距线段 (${line.x1},${line.y1})→(${line.x2},${line.y2}) 不足 ${LINE_OVERLAP_TOLERANCE_PX}px。${suggestLabelPlacement(line)}`,
          });
        }
      }
    }
    // 2. 文字与节点框相交（框内文字除外；容器框不查，见 findContainerRects）
    //    数据柱（带 data-x 的 rect）不是节点框：组合图里折线点落在柱内是常态，
    //    压在柱上的字由文字互叠 / 数据折线穿字两项检查负责，不再按「压节点框」打回。
    for (const rect of rects) {
      if (containerRects.has(rect) || dataBarKeys.has(rectKey(rect))) continue;
      if (!rectsIntersect(text.bbox, rect)) continue;
      if (isNodeLabel) continue;
      issues.push({
        kind: 'text-rect-overlap',
        severe: true,
        description: `文字「${text.content}」(bbox x=${text.bbox.x.toFixed(0)} y=${text.bbox.y.toFixed(0)}) 与矩形 (x=${rect.x} y=${rect.y} w=${rect.w} h=${rect.h}) 相交但不是框内标签，请移开或收进框内`,
      });
    }
    // 3. 文字超出 viewBox
    if (viewW != null && viewH != null) {
      if (text.bbox.x < 0 || text.bbox.y < 0
        || text.bbox.x + text.bbox.w > viewW || text.bbox.y + text.bbox.h > viewH) {
        issues.push({
          kind: 'text-outside-viewbox',
          severe: true,
          description: `文字「${text.content}」(bbox x=${text.bbox.x.toFixed(0)} y=${text.bbox.y.toFixed(0)} w=${text.bbox.w.toFixed(0)}) 超出 viewBox (0 0 ${viewW} ${viewH})，请移回画布内；放不下时缩短文字、减少同行节点后换行排（流程图按主链横排、放不下折行的版式，不要改成竖向单列），不要加宽画布（宽度上限 ${CanvasLayoutLimits.MaxViewBoxWidthPx}）`,
        });
      }
    }
    // 4. 文字挤在两个节点框之间的窄间隙（2026-11-16 15:33 实测新增）：
    //    现场标签落在框1（底 84）与框2（顶 100）之间 —— 间隙 16px，文字高 14.3px，
    //    几何上不与任何框相交，但视觉上与上下两个框贴死。判据：文字 bbox 落在
    //    垂直方向相邻两框的间隙里，且间隙高度 < 文字高 + 8px（视觉安全余量）。
    //    只查与文字水平范围重叠的框，避免误报不相干的远处框对；框内标签跳过。
    if (!isNodeLabel) {
      const overlappingXRects = rects.filter(rect => !containerRects.has(rect) && !dataBarKeys.has(rectKey(rect))
        && text.bbox.x < rect.x + rect.w && text.bbox.x + text.bbox.w > rect.x);
      const sortedByY = [...overlappingXRects].sort((a, b) => a.y - b.y);
      for (let i = 0; i < sortedByY.length - 1; i++) {
        const upper = sortedByY[i];
        const lower = sortedByY[i + 1];
        const gapTop = upper.y + upper.h;
        const gapBottom = lower.y;
        if (gapBottom <= gapTop) continue; // 框本身相交，交给检测 2
        const gapH = gapBottom - gapTop;
        // 文字 bbox 与间隙有重叠即可（不必完全在间隙内 —— 现场文字顶部比上框底边
        // 还高 4px，同时与上框相交；那种「既压框又挤间隙」的形态两条都该报）。
        const textOverlapsGap = text.bbox.y < gapBottom && text.bbox.y + text.bbox.h > gapTop;
        if (textOverlapsGap && gapH < text.bbox.h + 8) {
          issues.push({
            kind: 'text-tight-gap',
            severe: false,
            description: `文字「${text.content}」(高 ${text.bbox.h.toFixed(0)}px) 挤在两个节点框之间的窄间隙（间隙 ${gapH.toFixed(0)}px，框底 y=${gapTop} 与框顶 y=${gapBottom}），视觉上与上下框贴死；请把标签移到框外一侧，或适当拉大节点间距`,
          });
        }
      }
    }
  }
  const dataLabels = analyzeDataPointLabels(svg, texts);
  const isDataChart = /<svg\b[^>]*\bdata-chart\s*=/i.test(svg) || /\bdata-x\s*=/.test(svg);
  issues.push(...findTextTextOverlaps(texts, dataLabels.hints, isDataChart));
  // 先写的文字被后画的实心色块盖住、且没有重写（见 widgetTextCoverup）。
  issues.push(...findTextCoverupIssues(svg, texts));
  issues.push(...dataLabels.issues);
  issues.push(...findDataLineThroughText(svg, texts));
  issues.push(...findConnectorEndpointIssues(svg));
  issues.push(...findDanglingConnectorIssues(svg));
  issues.push(...findLayoutIssues(svg));
  issues.push(...findFlowConnectivityIssues(svg));
  issues.push(...findEmptyNodeIssues(svg));
  issues.push(...findDecisionBranchIssues(svg));
  issues.push(...findPieGeometryIssues(svg));
  issues.push(...findPieBoundsIssues(svg));
  const axisIssues = findAxisScaleIssues(svg);
  issues.push(...axisIssues);
  // 比例尺校验已报「跑出绘图区」时不重复报越界（同一件事，两条指令只会让修复模型困惑）。
  const axisReportedOutside = axisIssues.some(issue => issue.kind === 'data-outside-plot');
  issues.push(...findDataMarkBoundsIssues(svg)
    .filter(issue => !(axisReportedOutside && issue.kind === 'data-mark-outside-plot')));
  // 柱盖住 y 轴刻度：「文字压框」跳过带 data-x 的柱、「文字压线」只查带箭头的连线、刻度贴轴被放行，
  // 三条都看不见这种错（2026-12-02 诊断包 d922c759）。
  issues.push(...findBarAxisOverlapIssues(svg));
  // 放最前：反馈只列前 8 条，整图级问题不能被几十条局部问题挤掉。
  issues.unshift(...findCanvasScaleIssues(svg, viewW, texts));
  return issues;
};

/** 出图说明书（委派出图时 show_widget 的 widget_code）与图标题：用来核对成图有没有漏画节点 / 连线。 */
export type CanvasBriefContext = { brief?: string | null; title?: string | null };

/**
 * validateSvgGeometry + 说明书核对（见 widgetBriefCoverage）。没有说明书、或说明书本身就是代码
 * （主模型自己写的 SVG）时等同 validateSvgGeometry。说明书类问题排在最前：反馈只列前 8 条，
 * 漏画节点 / 连线比压线严重，不能被局部问题挤掉。
 */
export const validateSvgAgainstBrief = (svg: string, context?: CanvasBriefContext): CanvasGeometryIssue[] => {
  const issues = validateSvgGeometry(svg);
  const brief = context?.brief?.trim();
  if (!brief || /^\s*</.test(brief)) return issues;
  let briefIssues: CanvasGeometryIssue[] = [];
  try {
    briefIssues = findBriefCoverageGeometryIssues(svg, brief, context?.title ?? undefined);
    const body = stripDefinitions(svg);
    // Coordinate-only checks cannot safely interpret remaining transforms or hidden content.
    if (!/\btransform\s*=|display\s*:\s*none|visibility\s*[:=]\s*["']?hidden/i.test(body)) {
      briefIssues.push(...findGanttLayoutIssues({
        brief,
        title: context?.title ?? undefined,
        texts: parseTextElements(body),
        rects: parseRectElements(body),
      }));
    }
  } catch {
    // 核对是尽力而为：解析出错不影响原有几何校验。
  }
  return [...briefIssues, ...issues];
};

/**
 * 这份文档是不是「整张图就是一个 SVG」（引擎的纯 SVG widget）。
 *
 * 引擎产出的文档在 `<body>` 里先放几个桥接脚本 / 样式，再放 widget 代码（见 wrap.ts）：
 * 纯 SVG widget 的 body 带 `svg-widget` 类，其后第一个元素是 `<svg>`；HTML 卡片
 * （mockup / interactive）没有这个类，其后第一个元素是 `<h2>` / `<div>` 之类。
 *
 * 2026-12-03 P0：不能只看「文档里有没有 `<svg>`」—— HTML 卡片里内联一个小图标
 * （12px 箭头）也会被抽出来当成整张流程图校验，判出「节点没有连线」「字出画布」这类
 * 假问题并把卡片打回重画。所以按「body 里第一个真正的元素」判。
 */
const BODY_OPEN_TAG_RE = /<body\b[^>]*>/i;
const BODY_CONTENT_RE = /<body\b[^>]*>([\s\S]*)<\/body>/i;
const LEADING_SCRIPT_OR_STYLE_RE = /^\s*(?:<(?:script|style)\b[\s\S]*?<\/(?:script|style)>\s*)+/i;

export const isSvgOnlyWidgetDocument = (html: string): boolean => {
  // 只认 `<body>` 开标签自身的 class。文档的 `<style>` 里有引擎基础样式
  // `.svg-widget{display:grid;…}`，拿整篇文档匹配会把 HTML 卡片也判成纯 SVG。
  const bodyOpenTag = BODY_OPEN_TAG_RE.exec(html)?.[0] ?? '';
  if (/\bsvg-widget\b/i.test(bodyOpenTag)) return true;
  const body = BODY_CONTENT_RE.exec(html)?.[1] ?? html;
  const first = body.replace(LEADING_SCRIPT_OR_STYLE_RE, '').trim();
  return /^<svg\b/i.test(first);
};

/**
 * 读盘 + 校验一份 canvas 文档（adapter 调用入口）。
 * 读不到文档（路径非法/文件缺失）返回 null —— 校验是尽力而为，不阻塞渲染。
 */
export const validateCanvasDocumentGeometry = async (
  stateDir: string,
  documentPath: string,
  context?: CanvasBriefContext,
): Promise<CanvasGeometryReport | null> => {
  const html = await readCanvasDocumentHtmlFromDisk(stateDir, documentPath);
  if (!html) return null;
  if (!isSvgOnlyWidgetDocument(html)) return null;
  const svg = extractSvg(html);
  if (!svg) return null;
  return { documentPath, issues: validateSvgAgainstBrief(svg, context) };
};

/** 把 issues 拼成给模型的结构化反馈文本（重驱提示词用）。
 *  `cardLabel` 用于一轮多图时标明这是哪张卡片，让重驱只改问题图、不动其余图。
 */
export const formatGeometryIssuesForModel = (
  report: CanvasGeometryReport,
  cardLabel?: string,
): string => {
  if (report.issues.length === 0) return '';
  const lines = report.issues.slice(0, 8).map((issue, index) => `${index + 1}. ${issue.description}`);
  const prefix = cardLabel?.trim() ? `【${cardLabel.trim()}】` : '';
  return [
    `${prefix}上一轮生成的可视化卡片存在几何问题（重叠或箭头没接到节点上），必须修正后重新调用 show_widget：`,
    ...lines,
    report.issues.length > 8 ? `（共 ${report.issues.length} 处，仅列前 8 处）` : '',
    `修正方法：直接采用上面每条给出的新坐标；其余标签同样按「标签位置公式」（竖线标签 x = 线x + ${LABEL_OFFSET_FROM_VERTICAL_LINE_PX}、横线标签 y = 线y − ${LABEL_OFFSET_FROM_HORIZONTAL_LINE_PX}）核对，确保文字与任何线段保持 ≥${LINE_OVERLAP_TOLERANCE_PX}px、不与节点框相交；带箭头连线的终点必须正好等于目标节点的边中点坐标。`,
  ].filter(Boolean).join('\n');
};

/** 各类问题给写说明书的对话模型看的说法：只讲现象，不带坐标。 */
const BRIEF_ISSUE_PHRASES: Record<CanvasGeometryIssue['kind'], string> = {
  'text-line-overlap': '文字压在连线上',
  'text-rect-overlap': '文字压住了不属于它的节点框',
  'text-outside-viewbox': '文字超出画布',
  'text-tight-gap': '文字挤在两个节点之间',
  'text-text-overlap': '文字互相重叠',
  'data-line-through-text': '数据折线穿过文字',
  'data-label-detached': '数值标签离开了自己的数据点',
  'connector-endpoint-off-node': '箭头没接到节点上',
  'connector-dangling-end': '连线悬空、没接到任何节点',
  'connector-endpoint-dangling': '箭头指向空白、没连到下一步',
  'connector-too-short': '连线短到看不见（两端节点挤在一起）',
  'connector-self-loop': '箭头起点终点都在同一个节点里（判定节点看不出出边）',
  'node-isolated': '有节点没有任何连线（孤立节点 / 连线漏画）',
  'decision-branch-missing': '判定节点缺入边或缺「是 / 否」出边',
  'decision-port-reused': '判定节点的入边和出边复用了同一个顶点',
  'branch-label-misplaced': '「是 / 否」标签没有挂在判定的出边上',
  'connector-through-node': '连线从无关节点中间穿过',
  'connector-hugs-node': '连线紧贴节点边框走（线和框之间没留缝）',
  'node-overlap': '节点互相重叠',
  'node-outside-container': '节点伸出所在分组框',
  'viewbox-too-wide': '画布过宽、整图被缩小',
  'text-too-small': '文字过小',
  'pie-arc-path': '饼图扇区画坏',
  'pie-segment-mismatch': '饼图扇区与占比不符',
  'pie-outside-viewbox': '饼图超出画布 / 盖住图例（描边过粗）',
  'data-point-off-axis': '数据点 / 柱子与坐标轴刻度不符',
  'data-out-of-axis-range': '数据超出坐标轴范围',
  'axis-tick-misplaced': 'y 轴有刻度位置与数值不成比例',
  'axis-ticks-uneven': 'y 轴刻度间距不等',
  'data-outside-plot': '数据点 / 柱子跑出绘图区',
  'signed-bar-axis-uncheckable': '正负柱状图的坐标轴无法核对',
  'signed-bar-category-mismatch': '正负柱状图的柱子与类别错位',
  'signed-bar-zero-mismatch': '正负柱状图没有从零线起画',
  'signed-bar-label-detached': '正负柱状图数值标签缺失或错位',
  'data-bar-over-axis-label': '柱子盖住了 y 轴刻度',
  'data-mark-outside-plot': '数据点 / 折线跑出绘图区、末端被裁掉（y 轴刻度没画够）',
  'data-annotation-missing': '数据点 / 柱没写 data-x / data-y 标注',
  'text-covered-by-later-shape': '后画的强调色块盖住了原来的文字',
  'node-empty': '有节点框里没有文字（空框）',
  'node-missing': '说明书里的节点没有画出来',
  'brief-edge-missing': '说明书要求的连线没画或连到了别的节点',
  [StateTransitionIssueKind.ActionAsNode]: '状态机把转移动作画成了状态节点',
  [StateTransitionIssueKind.Missing]: '状态机转移缺失、方向错误或连到了错误目标',
  [StateTransitionIssueKind.LabelMissing]: '状态转移动作标签缺失或挂在了别的线上',
  [StateTransitionIssueKind.EntryInvalid]: '状态转移箭头沿目标框边滑行或朝外',
  [StateTransitionIssueKind.RouteShared]: '不同状态转移共用了线段或回退总线',
  [GanttIssueKind.LabelMissing]: '甘特图的任务条缺少可见标签',
  [GanttIssueKind.OutsideTimeline]: '甘特图的任务条超出时间轴',
  'node-wrong-lane': '节点画进了说明书没指定的泳道',
};

/** 节点较多时建议拆图的阈值（几何问题条数）。 */
const BRIEF_SPLIT_HINT_MIN_ISSUES = 3;

/**
 * 出图委派模式下给对话模型的几何反馈（2026-11-25 诊断包 d5fafb2c）。
 *
 * 委派模式里对话模型只写说明书，说明书规定「不写坐标」、出图模型也会忽略说明书里的坐标。
 * formatGeometryIssuesForModel 的反馈却带着 bbox 和「直接采用新坐标」，对话模型照抄进说明书：
 * 现场退款图重画时说明书写满了节点坐标，且多处互相重叠（退款处理与显示原因同在 x=20 y=680），
 * 新版 severe 1→6。这里只告诉它「哪张图、什么问题、涉及哪些文字」，排版交给出图模型。
 */
export const formatGeometryIssuesForBrief = (
  report: CanvasGeometryReport,
  cardLabel?: string,
): string => {
  if (report.issues.length === 0) return '';
  const groups = new Map<CanvasGeometryIssue['kind'], Set<string>>();
  // 带 briefHint 的问题单独成条（已点名节点、给出改法），不并进按类型归并的泛泛说法。
  const hints: string[] = [];
  for (const issue of report.issues) {
    if (issue.briefHint) {
      if (!hints.includes(issue.briefHint)) hints.push(issue.briefHint);
      continue;
    }
    const texts = groups.get(issue.kind) ?? new Set<string>();
    for (const match of issue.description.matchAll(/「([^」]{1,24})」/g)) {
      // 跳过描述里的规则名引用（如「标签位置公式」「组合图标签避让」）。
      if (!/公式|规则|避让/.test(match[1])) texts.add(match[1]);
    }
    groups.set(issue.kind, texts);
  }
  const lines = [
    ...[...groups.entries()].map(([kind, texts]) => {
      const involved = texts.size ? `（涉及：${[...texts].slice(0, 6).map(text => `「${text}」`).join('、')}）` : '';
      return `${BRIEF_ISSUE_PHRASES[kind] ?? '排版有问题'}${involved}`;
    }),
    ...hints,
  ].map((line, index) => `${index + 1}. ${line}`);
  const prefix = cardLabel?.trim() ? `【${cardLabel.trim()}】` : '';
  return [
    `${prefix}上一轮生成的可视化卡片存在排版问题，必须重新调用 show_widget 重画：`,
    ...lines,
    '重画方法：标题沿用原图标题，说明书第一行写 `修改上一张图: 是`（出图模型才会拿到上一版在原图上修，'
    + '写「否」等于从头再画一张，原来画对的部分也可能丢）；内容和结构照原样写，在末尾把上面的问题逐条写进去，交给出图模型重新排版；'
    + '**不要在说明书里写坐标、节点位置、画布尺寸或字号**（出图模型会忽略这些，自己写的坐标还容易互相重叠）。',
    report.issues.length >= BRIEF_SPLIT_HINT_MIN_ISSUES
      ? '这张图问题较多，通常是一张图塞了太多节点或分支：重画时精简结构——合并重复节点（同名「结束」「通知用户」只留一个），把细枝末节的步骤并进相邻节点；被精简的细节写在正文讲解里。'
      : '',
  ].filter(Boolean).join('\n');
};
