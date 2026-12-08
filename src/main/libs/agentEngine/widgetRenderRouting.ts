/**
 * Widget 出图委派（2026-11-20 用户要求）：讲解文字由用户选的模型写，**图本身**
 * 固定交给 `deepseek-v4.1-flash-1017` 画；同一张图用户连续两次明确不满，改用
 * `deepseek-v4-pro-0813`；固定模型被限流 / 下架 / 跑失败时回落到本轮原来的模型。
 *
 * 链路：主模型调 `show_widget` 时 `widget_code` 只写「绘图说明书」（见
 * turnCapabilityPrompt 的 INLINE_WIDGET_BRIEF_PROMPT）→ 插件
 * `nextwork-widget-renderer` 的 before_tool_call hook 把说明书回调给主进程 →
 * 主进程按本模块挑模型生成 SVG/HTML → hook 改写 `widget_code` → `show_widget`
 * 照常建文档出卡片。**整轮不换模型、不写库**：会话手选、档位路由、sessions.patch
 * 一处都不碰。
 *
 * 本文件只放纯逻辑（说明书解析、不满计数、模型链、代码抽取），方便单测；网络调用
 * 在 src/main/widgetRenderService.ts。
 */

export const WIDGET_RENDER_FLASH_MODEL = 'deepseek-v4.1-flash-1017';
export const WIDGET_RENDER_PRO_MODEL = 'deepseek-v4-pro-0813';
/** 同一张图连续几次明确不满后改用 pro。 */
export const WIDGET_RENDER_PRO_THRESHOLD = 2;
/** 平台模型的 provider 前缀（与 ProviderName.LobsteraiServer 同值）。 */
export const WIDGET_RENDER_PROVIDER = 'lobsterai-server';

/** 说明书头部的两行标记 —— 主模型提示词与解析器必须逐字同源。 */
export const WidgetBriefMarker = {
  Revision: '修改上一张图',
  Dissatisfied: '用户明确不满',
  /** 可选行：用户本轮明确要求的图数超过每轮上限时写「是」，本轮不再按上限拦截。 */
  MoreWidgets: '用户要求多图',
  /** 可选行：用户给了具体步骤或要求完整 / 详细流程时写「是」，判定上限从 3 放宽到 4。 */
  DetailedFlow: '用户要求完整流程',
  /** 可选行：本张图走哪个模块（diagram / chart / mockup / interactive / art），值不是「是 / 否」。 */
  Module: '模块',
} as const;

/**
 * 出图模块（2026-12-03 P0，对标 dsh-inline-visualizer 的 diagram / chart / mockup /
 * interactive / art）。**格式由模块决定，不由出图模型猜**：主模型写说明书时按场景点名，
 * 出图模型照做。判定顺序与 turnCapabilityPrompt 的「模块选择」段逐条对应。
 */
export const WidgetModule = {
  Diagram: 'diagram',
  Chart: 'chart',
  Mockup: 'mockup',
  Interactive: 'interactive',
  Art: 'art',
} as const;
export type WidgetModule = typeof WidgetModule[keyof typeof WidgetModule];

const WIDGET_MODULES = new Set<string>(Object.values(WidgetModule));

/** 走 HTML 的模块：出图后不跑任何 SVG 几何校验与修正（见 widgetRenderKind）。 */
export const isHtmlWidgetModule = (module: WidgetModule | null | undefined): boolean =>
  module === WidgetModule.Mockup || module === WidgetModule.Interactive;

/**
 * 读说明书里的「模块: mockup」行。缺行返回 null（按代码形态推断，见 widgetRenderKind）。
 * 认不出的值同样返回 null —— 拼错不该悄悄改变出图路径。
 */
export const parseWidgetModule = (brief: string): WidgetModule | null => {
  // 冒号后可能紧跟加粗收尾（`**模块：** mockup`），一并跳过，否则整个模块行读不到。
  const re = new RegExp(`^[\\s>*-]*${WidgetBriefMarker.Module}\\s*[:：]\\s*[*_\`\\s]*([a-zA-Z]+)`, 'm');
  const value = re.exec(brief)?.[1]?.trim().toLowerCase();
  return value && WIDGET_MODULES.has(value) ? value as WidgetModule : null;
};

export type ParsedWidgetInput =
  | { kind: 'code' }
  | {
    kind: 'brief';
    revision: boolean;
    dissatisfied: boolean;
    moreWidgets: boolean;
    module: WidgetModule | null;
    brief: string;
  };

const YES_PATTERN = /^(?:是|yes|true|y)$/i;

const readMarker = (text: string, marker: string): boolean | null => {
  const re = new RegExp(`^[\\s>*-]*${marker}\\s*[:：]\\s*([^\\s\\n]+)`, 'm');
  const match = re.exec(text);
  if (!match) return null;
  return YES_PATTERN.test(match[1].replace(/[*`'"。，,.]/g, ''));
};

/**
 * 主模型的 `widget_code` 已经是完整图形代码时原样放行（主模型没按说明书写 —— 不坏，
 * 只是这张图不是 flash 画的）；否则当作说明书。
 *
 * 2026-12-03 P0：mockup / interactive 模块的 HTML 片段按规范以 `<h2 class="sr-only">` 开头，
 * 也常以 `<article>` / `<ul>` / `<form>` 等块级标签开头；只认 div / section 时这类片段被当成
 * 「抽不到代码」，出图直接失败。
 */
const WIDGET_CODE_START_RE = /^<(?:svg|!doctype|html|div|section|main|style|canvas|article|aside|header|nav|ul|ol|form|table|h[1-6])\b/i;

export const looksLikeWidgetCode = (input: string): boolean => {
  const text = input.trim();
  if (!text.startsWith('<')) return false;
  return WIDGET_CODE_START_RE.test(text)
    || /<svg[\s>]/i.test(text.slice(0, 400));
};

export const parseWidgetInput = (input: string): ParsedWidgetInput => {
  if (looksLikeWidgetCode(input)) return { kind: 'code' };
  const brief = input.trim();
  return {
    kind: 'brief',
    revision: readMarker(brief, WidgetBriefMarker.Revision) === true,
    dissatisfied: readMarker(brief, WidgetBriefMarker.Dissatisfied) === true,
    moreWidgets: readMarker(brief, WidgetBriefMarker.MoreWidgets) === true,
    module: parseWidgetModule(brief),
    brief,
  };
};

const normalizeQuotaTitle = (title: string | undefined): string => (title ?? '').trim().toLowerCase();

type TurnWidgetQuota = {
  userMessageId: string;
  titles: Set<string>;
  unlimited: boolean;
};

/**
 * 每轮出图张数上限（2026-11-25 用户要求：每轮最多 4 张，用户明确要更多时以用户为准）。
 *
 * 只靠提示词管不住：此前提示词写着「一轮里可以也应该多次调用」，模型按概念逐节画，
 * 一轮画 5–7 张。这里在出图委派入口按「会话 + 用户消息 id」计数：
 *
 * - 计的是**不同标题**的图：几何校验重驱、改图会用同一标题重画，不多占名额；
 * - `修改上一张图: 是` 的调用不占名额、不拦（重画已有的图，标题偶尔会改）；
 * - 本轮任一张说明书写了 `用户要求多图: 是`，本轮不再拦；
 * - 拿不到用户消息 id 时不拦（宁可放过，不误拦正常出图）。
 *
 * 只保留每个会话当前这条用户消息的计数，新消息到来即重置。
 */
export class WidgetTurnQuota {
  private readonly sessions = new Map<string, TurnWidgetQuota>();

  constructor(private readonly limit: number) {}

  /** 允许出图返回 true 并记下这张；超出上限返回 false（不记）。 */
  admit(
    sessionId: string,
    userMessageId: string | null,
    input: { title?: string; revision: boolean; moreWidgets: boolean },
  ): boolean {
    if (!userMessageId) return true;
    let state = this.sessions.get(sessionId);
    if (!state || state.userMessageId !== userMessageId) {
      state = { userMessageId, titles: new Set(), unlimited: false };
      this.sessions.set(sessionId, state);
    }
    if (input.moreWidgets) state.unlimited = true;
    const key = normalizeQuotaTitle(input.title);
    if (state.titles.has(key) || input.revision) return true;
    if (!state.unlimited && state.titles.size >= this.limit) return false;
    state.titles.add(key);
    return true;
  }

  clear(sessionId?: string): void {
    if (sessionId) this.sessions.delete(sessionId);
    else this.sessions.clear();
  }
}

/**
 * 说明书里用户是不是明确要求调整颜色（加深 / 变浅 / 换色）。
 *
 * 2026-11-25 诊断包 79739252：「把 A、B 的柱子颜色改深一点」画出来后，出图后的程序统一改色
 * （widgetChartColorFix）会把单序列柱改回 80% / 45% 的标准配色，用户要的加深被直接抹掉。
 * 用户点名要的颜色优先于默认配色，命中时跳过程序改色。
 *
 * 只认「颜色词 + 调整动作」或明确的调色动词；「沿用上一版的深色配色」这类沿用描述不算。
 */
const COLOR_CHANGE_PATTERNS: RegExp[] = [
  /(?:颜色|配色|色系|色调|填充色|柱色|主色)[^\n。；;，,]{0,12}?(?:改|换|调|加深|变深|深一|深些|深点|更深|浅一|浅些|浅点|更浅|变浅|亮一|暗一|太浅|太深|太淡)/,
  /(?:加深|调深|变深|调浅|变浅|换色|改色|换个颜色|换种颜色)/,
  /(?:换成|改成|改为|换为|用)[^\n。；;，,]{0,6}?(?:红|橙|黄|绿|青|蓝|紫|粉|灰|黑|棕)色/,
];

export const briefRequestsColorChange = (brief: string): boolean =>
  COLOR_CHANGE_PATTERNS.some(pattern => pattern.test(brief));

type SessionDissatisfaction = {
  count: number;
  /** 计过数的用户消息 id：一轮多张图 / 几何校验重驱不重复计数。 */
  countedUserMessageId: string | null;
};

/**
 * 按会话的「同一张图连续明确不满」计数（内存，重启清零可接受）。
 *
 * - 修改上一张图 + 明确不满 → +1（同一条用户消息只加一次）；
 * - 修改上一张图但没表达不满（「把 B 也加进去」）→ 连续性断开，清零；
 * - 画新图（不是修改上一张）→ 清零。
 *
 * 计数键是**用户消息 id**而不是 runId：一轮里按节画多张图会多次调 show_widget，
 * 几何校验 / 裸 SVG 重驱也会起新 run，但都没有新的用户消息 —— 按 runId 计会把
 * 一次不满数成好几次。
 */
export class WidgetDissatisfactionTracker {
  private readonly sessions = new Map<string, SessionDissatisfaction>();

  record(
    sessionId: string,
    userMessageId: string | null,
    input: { revision: boolean; dissatisfied: boolean },
  ): number {
    const state = this.sessions.get(sessionId) ?? { count: 0, countedUserMessageId: null };
    if (userMessageId && state.countedUserMessageId === userMessageId) {
      // 同一条用户消息里的后续出图：沿用本轮已定的档位，不再改计数。
      return state.count;
    }
    if (input.revision && input.dissatisfied) {
      state.count += 1;
    } else {
      state.count = 0;
    }
    state.countedUserMessageId = userMessageId;
    this.sessions.set(sessionId, state);
    return state.count;
  }

  peek(sessionId: string): number {
    return this.sessions.get(sessionId)?.count ?? 0;
  }

  clear(sessionId?: string): void {
    if (sessionId) this.sessions.delete(sessionId);
    else this.sessions.clear();
  }
}

/** 裸 id 补 provider 前缀；已带前缀的原样返回。 */
export const toWidgetRenderModelRef = (model: string): string => {
  const trimmed = model.trim();
  if (!trimmed) return '';
  return trimmed.includes('/') ? trimmed : `${WIDGET_RENDER_PROVIDER}/${trimmed}`;
};

const modelIdOf = (ref: string): string => {
  const index = ref.indexOf('/');
  return (index >= 0 ? ref.slice(index + 1) : ref).trim().toLowerCase();
};

/**
 * 本次出图依次尝试的模型：固定模型（flash，或连续不满 ≥2 时的 pro）→ 本轮原来
 * 的模型（回落）。
 *
 * 原模型恰好就是固定模型时（用户自己选的就是 flash-1017，2026-11-20 实测），「回落
 * 到原模型」等于重试同一个模型，固定模型一超时就没有后手。此时回落到另一个出图
 * 模型（flash ↔ pro），保证链里始终有两个不同的模型。
 */
export const resolveWidgetRenderModelChain = (
  dissatisfiedCount: number,
  fallbackModel: string | null | undefined,
): string[] => {
  const usePro = dissatisfiedCount >= WIDGET_RENDER_PRO_THRESHOLD;
  const primary = toWidgetRenderModelRef(usePro ? WIDGET_RENDER_PRO_MODEL : WIDGET_RENDER_FLASH_MODEL);
  const alternate = toWidgetRenderModelRef(usePro ? WIDGET_RENDER_FLASH_MODEL : WIDGET_RENDER_PRO_MODEL);
  const fallback = toWidgetRenderModelRef(fallbackModel ?? '');
  const fallbackIsDistinct = fallback && modelIdOf(fallback) !== modelIdOf(primary);
  return [primary, fallbackIsDistinct ? fallback : alternate];
};

/**
 * 从出图模型的回复里抽出 widget 代码：优先代码围栏里的内容，其次正文里完整的
 * `<svg>…</svg>` / HTML 文档。抽不到返回 null（视为本模型失败，换下一个）。
 */
export const extractWidgetCode = (reply: string): string | null => {
  const text = reply.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = /```(?:svg|html|xml)?\s*\n([\s\S]*?)```/i.exec(text);
  const candidate = (fence ? fence[1] : text).trim();
  // 2026-12-03 P0：HTML 卡片（mockup / interactive）里允许内联小图标（`<svg>` 画箭头 / 图标）。
  // 原先「有 svg 就返回 svg 块」，一张资讯卡片会被截成只剩那个图标。现在先认「整段就是一个
  // HTML 片段」：以 HTML 块级标签开头、以闭合标签结尾，且不是以 `<svg` 开头。
  if (WIDGET_CODE_START_RE.test(candidate) && !/^<svg[\s>]/i.test(candidate)
    && /<\/[a-z][^>]*>\s*$/i.test(candidate)) {
    return candidate;
  }
  const svg = /<svg[\s>][\s\S]*<\/svg>/i.exec(candidate);
  const html = /<(?:!doctype html|html)[\s\S]*<\/html>/i.exec(candidate);
  if (html && (!svg || html.index <= svg.index)) return html[0].trim();
  if (svg) {
    // SVG 前面紧跟的 <style> 块（少数模型会这么写）一并保留。
    const prefix = candidate.slice(0, svg.index);
    const style = /<style[\s\S]*<\/style>\s*$/i.exec(prefix);
    return `${style ? style[0] : ''}${svg[0]}`.trim();
  }
  if (looksLikeWidgetCode(candidate) && /<\/[a-z]+>\s*$/i.test(candidate)) return candidate;
  return null;
};

/**
 * 流程图说明书的判定数预算（2026-11-26 诊断包 fef1484c）。
 *
 * 常驻提示词规定常识流程「判定菱形 ≤ 3」、用户给了具体步骤 / 要求完整时 ≤ 4。现场用户只说了
 * 「分别画登录流程图和退款流程图」，主模型照样写了 4 个判定的登录图：出图模型开思考三次都在
 * 150 秒超时、关思考重画后连线全部连错。退款图 3 个判定，开思考 58 秒画对。预算只靠提示词守
 * 不住，这里在出图前数一遍。
 *
 * 判定按「问句 → 是/否」数（说明书骨架的固定写法：`格式正确？→ 是/否`），同一个问句只算一次。
 * 只查流程图 / 泳道图；数不出判定时不拦。说明书写了 `用户要求完整流程: 是` 时上限放宽到 4。
 */
export const MAX_FLOW_DECISIONS = 3;
export const MAX_DETAILED_FLOW_DECISIONS = 4;

const FLOW_BRIEF_RE = /流程图|泳道|flowchart/i;
const DECISION_QUESTION_RE = /([^\s→\-·•:：、，,（）()]{1,20}[？?])\s*(?:→|->)\s*(?:是|否|Y|N)\s*[/／|]\s*(?:是|否|Y|N)/gi;
/**
 * 连线清单写法：`- 优先入耳式？ → 降噪 ≥35dB？ （标签：是）`（2026-11-30 诊断包 ab1cc7b3「耳机
 * 选购筛选链路」）。问句作为起点、这条出边带「是 / 否」标签，也是一个判定。现场 5 个判定全是这种
 * 写法，上面那条正则一个都数不到，说明书直接放行，出图模型开思考 150 秒超时、关思考画出的图节点
 * 叠在一起、连线全部连错。
 */
const DECISION_EDGE_RE = /([^\s→\-·•:：、，,（）()]{1,20}[？?])\s*(?:→|->)[^\n]*?[（(]\s*(?:标签\s*[：:]\s*)?(?:是|否)\s*[）)]/gi;

export const countBriefFlowDecisions = (brief: string): number => {
  const questions = new Set<string>();
  for (const re of [DECISION_QUESTION_RE, DECISION_EDGE_RE]) {
    for (const match of brief.matchAll(re)) questions.add(match[1].replace(/[？?]$/, ''));
  }
  return questions.size;
};

/** 超预算时返回给主模型的退回理由；不超或不是流程图返回 null。 */
export const checkFlowBriefBudget = (title: string | undefined, brief: string): string | null => {
  // HTML 模块（mockup / interactive）不受流程图判定预算约束：循环流程按规范就该用 HTML 步进器
  // 画，不存在「出图模型推不完连线」的问题；照拦会让这类说明书永远退不回、出不了图。
  if (isHtmlWidgetModule(parseWidgetModule(brief))) return null;
  if (!FLOW_BRIEF_RE.test(`${title ?? ''}\n${brief}`)) return null;
  const detailed = readMarker(brief, WidgetBriefMarker.DetailedFlow) === true;
  const limit = detailed ? MAX_DETAILED_FLOW_DECISIONS : MAX_FLOW_DECISIONS;
  const decisions = countBriefFlowDecisions(brief);
  if (decisions <= limit) return null;
  return `这张流程图的说明书写了 ${decisions} 个判定，超过上限 ${limit} 个`
    + `（常识流程 ≤ ${MAX_FLOW_DECISIONS} 个；用户给了具体步骤或要求完整流程时 ≤ ${MAX_DETAILED_FLOW_DECISIONS} 个，`
    + `说明书加一行 \`${WidgetBriefMarker.DetailedFlow}: 是\`）。判定太多时出图模型推不完连线，画出来的「是 / 否」会挂错。`
    + '请精简后重新调用 show_widget：只保留主干上最关键的判定，次要分支写进讲解正文；确实都需要时按阶段拆成两张图。'
    + '这次退回不是用户反馈，不要向用户提起。';
};

/**
 * 说明书「强调：…」一次点名多项（2026-11-30 春节旅游「热门旅游城市双榜」）。
 *
 * 常驻提示词已写「强调点只写一处」，主模型仍写了「强调：两榜共同的头部聚集城市北京、上海、广州、
 * 成都、重庆、深圳」。出图模型为了把 6 个城市在两栏里都标出来，另画了一层色块 + 城市名叠在原排名
 * 上，坐标算错，把左栏的名次盖成了别的城市。强调本来只是一种样式，多项强调就不再是强调。
 *
 * 判据：「强调」那一行用顿号 / 逗号 / 「和、与、及」列出 ≥ 3 项短名称。2 项不拦（「A 与 B 对比」
 * 是常见写法）；整句结论（「2026 年两个指标均创历史新高」）没有分隔的短项，不拦。
 */
const EMPHASIS_LINE_RE = /强调\s*[：:]\s*([^\n]+)/;
const EMPHASIS_SPLIT_RE = /[、，,；;]|(?:以及|和|与|及)/;
export const MAX_EMPHASIS_ITEMS = 2;
/** 单项最长字数：超过就是一句话，不是被列举的名称。 */
const EMPHASIS_ITEM_MAX_CHARS = 8;

export const countBriefEmphasisItems = (brief: string): number => {
  const line = EMPHASIS_LINE_RE.exec(brief)?.[1]?.replace(/[。.！!]\s*$/, '');
  if (!line) return 0;
  const parts = line.split(EMPHASIS_SPLIT_RE).map(part => part.trim()).filter(Boolean);
  if (parts.length < 2) return parts.length;
  // 第一段常带引导语（「两榜共同的头部聚集城市北京」），只看后面的项是不是短名称。
  const listed = parts.slice(1).filter(part => part.length <= EMPHASIS_ITEM_MAX_CHARS);
  return listed.length === parts.length - 1 ? parts.length : 1;
};

/** 强调项超过上限时返回给主模型的退回理由；否则 null。 */
export const checkBriefEmphasisBudget = (brief: string): string | null => {
  const items = countBriefEmphasisItems(brief);
  if (items <= MAX_EMPHASIS_ITEMS) return null;
  return `这张图的说明书在「强调」里列了 ${items} 项，强调只能给一处（推荐项 / 关键状态 / 最大值 / 峰值）。`
    + '多项一起强调时出图模型会另画一层色块叠在原内容上，容易把原来的数据盖掉、换成别的名称。'
    + '请只保留最关键的一项写成「强调：…」后重新调用 show_widget；其余的共性（如「两榜共同的城市」）写进讲解正文。'
    + '这次退回不是用户反馈，不要向用户提起。';
};
