/**
 * Widget 出图服务（主进程侧）：接 `nextwork-widget-renderer` 插件的回调，按
 * widgetRenderRouting 的规则挑模型、生成 widget 代码。设计背景见
 * widgetRenderRouting.ts 文件头。
 *
 * 依赖全部注入（模型调用、会话解析、本轮原模型），本文件不碰 electron，方便单测。
 */

import { setTimeout as delay } from 'node:timers/promises';

import { CanvasLayoutLimits } from '../../../shared/canvas/constants';
import { networkTransportCode } from '../../agentDistillation/errors';
import {
  type CanvasBriefContext,
  countConnectorRoutingIssues,
  countFlowSemanticIssues,
  validateSvgAgainstBrief,
} from './canvasGeometryValidator';
import { fixWidgetArcStroke } from './widgetArcStrokeFix';
import { AXIS_SCALE_ISSUE_KINDS, isAxisScaleCheckable } from './widgetAxisScale';
import { fixWidgetBarScale } from './widgetBarScaleFix';
import { carryOverChartColors, fixWidgetChartColors } from './widgetChartColorFix';
import { fixWidgetChartKind } from './widgetChartKindFix';
import { snapWidgetConnectors } from './widgetConnectorSnap';
import { fixWidgetDecisionBranchStyles } from './widgetDecisionBranchStyleFix';
import { fixWidgetDualAxisScale, fixWidgetLineAxisScale, fixWidgetSingleAxisBarScale } from './widgetDualAxisFix';
import { compactWidgetFlowRows } from './widgetFlowRowCompact';
import { fixWidgetGroupedBarLayout } from './widgetGroupedBarLayout';
import { flattenWidgetGroupTranslates } from './widgetGroupTranslateFlatten';
import { fixWidgetHorizontalBarLayout } from './widgetHorizontalBarLayout';
import { gapWidgetLabelLines } from './widgetLabelLineGap';
import { checkLaneBriefAssignments } from './widgetLaneAssignment';
import { alignWidgetLegends } from './widgetLegendAlign';
import { fixWidgetLineAnnotations } from './widgetLineAnnotateFix';
import { fixWidgetLineLabels } from './widgetLineLabelFix';
import { briefRequestsSmoothLine, straightenWidgetDataLines } from './widgetLineStraighten';
import { fixWidgetPieBounds } from './widgetPieBounds';
import { fixWidgetPieShape } from './widgetPieShapeFix';
import { fixWidgetPlotBounds } from './widgetPlotBoundsFix';
import { fixWidgetRadar } from './widgetRadarFix';
import { resolveWidgetSurface, type WidgetSurface } from './widgetRenderKind';
import {
  briefRequestsColorChange,
  checkBriefEmphasisBudget,
  checkFlowBriefBudget,
  countBriefEmphasisItems,
  countBriefFlowDecisions,
  extractWidgetCode,
  parseWidgetInput,
  resolveWidgetRenderModelChain,
  WIDGET_RENDER_PRO_THRESHOLD,
  WidgetBriefMarker,
  WidgetDissatisfactionTracker,
  WidgetTurnQuota,
} from './widgetRenderRouting';
import { fixWidgetSignedBarLayout } from './widgetSignedBarLayout';
import { normalizeWidgetText } from './widgetTextNormalize';

export type WidgetRenderRequest = {
  sessionKey: string;
  runId?: string;
  toolCallId?: string;
  title?: string;
  widgetCode: string;
};

export type WidgetRenderResponse =
  | { action: 'replace'; widgetCode: string; model: string }
  | { action: 'passthrough' }
  | { action: 'block'; reason: string };

export type WidgetRenderGenerate = (request: {
  modelRef: string;
  system: string;
  input: string;
  signal: AbortSignal;
  /** 是否开思考（结构图开、纯数据图关，见 WidgetRenderServiceDeps.shouldThink）。 */
  thinking: boolean;
}) => Promise<string>;

export type WidgetRenderServiceDeps = {
  generate: WidgetRenderGenerate;
  /** OpenClaw sessionKey → cowork 会话 id 与该会话最新一条用户消息 id。 */
  resolveSession: (sessionKey: string) => { sessionId: string; userMessageId: string | null } | null;
  /** 本轮原来的模型（用户手选或 auto 路由结果），固定模型失败时回落用。 */
  getFallbackModel: (sessionId: string) => string | null;
  /** 出图模型的 system prompt（设计规范全文）；hint 为图标题 + 说明书，用来按图型裁剪技能章节。 */
  getSystemPrompt: (hint?: string) => string;
  /**
   * 按图标题 + 说明书决定是否开思考。不传时一律开。
   * 2026-11-22 测试包会话 8e32bbf7：纯数据图（柱状 / 折线 / 饼图）只是套坐标，
   * 开思考每张 38–40 秒；结构图（架构 / 流程 / 状态机）要推连线，关了会画乱。
   */
  shouldThink?: (hint: string) => boolean;
  tracker?: WidgetDissatisfactionTracker;
  /** 每轮最多出几张图；不传 = CanvasLayoutLimits.MaxWidgetsPerTurn。 */
  maxWidgetsPerTurn?: number;
  /** 单个模型的生成超时。 */
  attemptTimeoutMs?: number;
  /**
   * 出图途中本机网络断开时，等多少毫秒再重试一次同一个模型。不传 = 5 秒。
   * 2026-12-08 诊断包「流程图」：出图途中本机断网约 5 秒，原先网络错误与普通失败同样处理，
   * 立刻换备用模型，同一个网络下必然再失败一次，最后用户看到的是「出图服务返回异常」。
   * 只认「请求没发到服务端」的连接类错误；服务端真的返回了 503 时照旧换模型。
   */
  networkRetryDelayMs?: number;
  /**
   * 开思考那一轮的超时（不传 = 同 attemptTimeoutMs）。思考把预算烧光时不会提前告知
   * （非流式请求），只能靠超时止损；到点后同模型关思考重试。
   */
  thinkingAttemptTimeoutMs?: number;
  /**
   * 一次出图（全部候选模型 + 几何修复）加起来的总时限；不传 = 不限（只受单次超时约束）。
   * 2026-11-26 诊断包 d7c2e1c6：退款流程图一次出图按候选链 150 + 150 + 285 + 修复 60 秒
   * 走了 645 秒，离插件回调上限 660 秒只差 15 秒。
   */
  renderBudgetMs?: number;
  /** 出图后对 severe 几何问题做一次关思考修复；false 关闭。默认开。 */
  repairSevereGeometry?: boolean;
  repairTimeoutMs?: number;
  /**
   * 默认按设计规范**统一改色**（旧行为）。不传 / false 时默认走 `fill` 模式 ——
   * 只给没写颜色的元素补色，模型按 `resources/widget-guidelines` 的色卡自己选的颜色保留。
   *
   * 2026-12-03：色板从「程序常量」搬进「模型可见的规范」后，覆盖式改色会把模型画对的
   * 配色抹回默认（诊断包 79739252 的机制）。留这个开关只为灰度回退。
   */
  unifyColorsByDefault?: boolean;
  /**
   * 同一条用户消息里重画同标题的图（几何重驱重画）时的总时限（含修复）。
   * 不传 = DEFAULT_SAME_TURN_REDRAW_BUDGET_MS。见 handle 里的说明。
   */
  sameTurnRedrawBudgetMs?: number;
  /**
   * 上一版问题太多、改为开思考的同轮重画的总时限（含修复）。
   * 不传 = DEFAULT_THOROUGH_REDRAW_BUDGET_MS。见 WIDGET_RENDER_POOR_DRAFT_SEVERE_THRESHOLD。
   */
  thoroughRedrawBudgetMs?: number;
  log?: (message: string) => void;
};

const DEFAULT_ATTEMPT_TIMEOUT_MS = 75_000;
/** 本机网络断开时，重试前等待的时间（用户要求：五秒之后重试）。 */
const DEFAULT_NETWORK_RETRY_DELAY_MS = 5_000;
/**
 * 网络重试仍失败时交给主模型的话术：原样转述给用户，不要意译成「出图服务异常」。
 * 2026-12-08 诊断包「流程图」：本机断网被说成「出图服务返回异常」，排查方向被带偏到后端。
 */
const WIDGET_RENDER_NETWORK_HINT = '这是用户设备当前的网络问题，不是出图服务故障：'
  + '请直接告诉用户「这张图暂时没能画出来，刚才绘制时网络连接中断，请检查网络连接（Wi-Fi 或代理）后重试」，'
  + '不要说「出图服务返回异常 / 不可用」，不要立即用同一份说明书再调用 show_widget。';
/**
 * 同轮重画总时限。2026-11-26 诊断包 32374e3b：看板第一版已画好（118 秒），几何重驱打回重画，
 * 重画按候选链 150 + 150 + 300 秒逐个超时，用户干等整整 10 分钟才拿到「没能生成」；
 * 同日诊断包 d7c2e1c6 退款流程图重画同样走满 150 + 150 + 300 秒。
 * 同轮重画手里已有能交付的上一版，只走快速通道（首选模型关思考、带上一版当底稿，
 * 平时 5–30 秒），到点直接退回上一版，不值得等满整条候选链。
 */
const DEFAULT_SAME_TURN_REDRAW_BUDGET_MS = 120_000;
/**
 * 上一版结构图 severe 问题达到这个数时，同轮重画不走快速通道（关思考），改为开思考重画。
 *
 * 2026-11-26 会话 972c9313「退货流程泳道图」：首版开思考 150 秒超时、回落关思考画出 severe 16
 * （菱形压节点、「寄回商品」放错泳道、箭头停在空白处），几何重驱的同轮重画又按快速通道关思考，
 * 修出 severe 10，重画预算用完原样交付。关思考的模型跳过了设计规范要求的「先列每条泳道的节点
 * 清单与流转表」，在一张整体排错的图上逐点改坐标改不好；少量问题（1–4 处）快速通道照旧够用。
 */
export const WIDGET_RENDER_POOR_DRAFT_SEVERE_THRESHOLD = 5;
/**
 * 开思考同轮重画的总时限（含修复）：够开思考一轮（150 秒）+ 到点后关思考补一轮（约 15 秒）+ 几何修复；
 * 到点仍退回上一版（见 handle 末尾的同轮退回）。
 */
const DEFAULT_THOROUGH_REDRAW_BUDGET_MS = 210_000;
const DEFAULT_REPAIR_TIMEOUT_MS = 60_000;
/** 总时限只剩不到这么多时不再做几何修复（关思考修复平时约 10 秒），直接交付原图。 */
const MIN_REPAIR_TIMEOUT_MS = 5_000;
/** 同轮重画失败、退回上一版时 replace 响应里的 model 标记（只进日志）。 */
export const WIDGET_RENDER_PREVIOUS_DRAFT_MODEL = 'previous-draft';
/** 修复提示里最多列几条问题，与重驱反馈（formatGeometryIssuesForModel）一致。 */
const MAX_REPAIR_ISSUES = 8;
/** 修改上一张图时随附的上一版代码上限，避免把超大文档整份塞进上下文。 */
const MAX_PREVIOUS_CODE_CHARS = 60_000;

/**
 * 改图时随附上一版代码的标题。2026-11-24 会话 d17cc773：柱状图改饼图，出图模型按「没要求改的
 * 部分保持不变」把柱状图的同色深浅配色、段旁标签、右侧图例都搬进了饼图。换图型时上一版
 * 只提供数据和文字，版式按新图型规范重画。
 *
 * 2026-11-25 诊断包 79739252：「柱子颜色改深一点」，说明书多写了「两根柱子的深色需彼此可区分」，
 * 出图模型把 B 从同色浅蓝换成了 --ok。调颜色深浅时只调深浅，沿用上一版各元素的色相。
 */
const PREVIOUS_CODE_HEADING = '# 上一版 widget 代码（本次是修改它：在它的基础上按说明书改，没要求改的部分保持不变。'
  + '**必须输出修改后的完整代码**：没改动的节点框、文字、图例照样原样写出来，不要只输出改动的部分（如只交回连线）。'
  + '**说明书没提颜色时，每个数据元素沿用上一版的颜色**（上一版可能是用户点名调过的配色），不要按设计规范的默认配色重画。'
  + '**调颜色深浅时**（加深 / 变浅），每个元素在它上一版的颜色上调深浅、保持原有色相，'
  + '不要给某个元素换成另一种颜色（上一版用同色深浅区分的，改完仍是同色深浅）。'
  + '**若说明书的图型与上一版不同**（如柱状图改饼图、流程图改泳道图），上一版只用来沿用数据和文字，'
  + '配色、标签、图例位置、版式与几何一律按新图型的设计规范重画，不要沿用上一版的写法）';

/**
 * 说明书标题。2026-11-25 会话 cf018a82：主模型违规在说明书里写了「viewBox 宽至少 2800、
 * 节点宽 600、字号 12-13px」，原标题只说「以此为准」，出图模型照做，整图被缩到卡片宽、
 * 字只剩 3–6px。说明书只管内容；尺寸、坐标、字号一律按设计规范。
 */
const BRIEF_HEADING = '# 绘图说明书（由对话模型撰写，内容与文字以此为准；'
  + '其中若写了画布宽高、viewBox、坐标、节点尺寸或字号，一律忽略，按设计规范排版——'
  + `viewBox 宽不超过 ${CanvasLayoutLimits.MaxViewBoxWidthPx}、节点文字 14px；文字放不下就换纵向 / 多行排列，不要加宽画布或缩小字号）`;

/**
 * 出图后几何修复的问题清单标题。必须与说明书分段（2026-11-25 诊断包 d5fafb2c）：说明书标题
 * 要求「坐标一律忽略」，修复清单原先拼在说明书里，程序算好的新坐标也跟着被忽略，修复
 * 6→8 越修越差。这里的坐标来自几何校验器，不是对话模型写的，必须照做。
 */
const GEOMETRY_REPAIR_HEADING = '# 上一版的几何问题（由程序校验得出，必须逐条修正，其余部分保持不变；'
  + '这里给出的坐标是程序算好的，直接采用，不受上面「说明书坐标一律忽略」的约束）';

/**
 * 上一版至少有这么多可见文字，新版一个字都没有才算「只交回了改动的部分」。
 *
 * 2026-12-02 诊断包 832d2314「手机选购筛选主链路」：几何重驱带上一版（9 个节点框、17 段文字）
 * 开思考重画，flash 只交回 1204 字符 —— `<defs>` 加两组连线，节点框和文字整块没了（按「没要求
 * 改的部分保持不变」理解成只输出改动部分）。几何校验对没有节点的图报 0 个问题，这版替换了
 * 有文字的上一版，用户看到一张只有箭头的流程图。
 */
const MIN_PREVIOUS_VISIBLE_TEXT_CHARS = 4;

/** 代码里用户能看到的文字长度（去掉脚本、样式、定义、标签与空白；HTML / SVG 通用）。 */
const visibleTextLength = (code: string): number => code
  .replace(/<(script|style|defs|title|desc)\b[\s\S]*?<\/\1\s*>/gi, '')
  .replace(/<[^>]*>/g, '')
  .replace(/&(?:[a-z]+|#\d+|#x[\da-f]+);/gi, 'x')
  .replace(/\s+/g, '')
  .length;

/**
 * 改图时新版把上一版的文字全部丢了（出图模型只交回了改动的部分）。只查结构图（流程 / 架构等）：
 * 数据图的数值挂在 data-x / data-y 上，由各数据图修正兜底，不在这里拦。
 */
export const droppedAllPreviousText = (previousCode: string, nextCode: string): boolean =>
  !/\bdata-chart\s*=|\bdata-x\s*=/i.test(nextCode)
  && visibleTextLength(previousCode) >= MIN_PREVIOUS_VISIBLE_TEXT_CHARS
  && visibleTextLength(nextCode) === 0;

const DROPPED_TEXT_ERROR = '出图模型只交回了改动的部分：上一版的节点文字全部丢失';

const buildRenderInput = (
  title: string,
  brief: string,
  previousCode: string | null,
  geometryRepair?: string,
): string => [
  `# 图标题\n${title || '（未提供）'}`,
  `${BRIEF_HEADING}\n${brief}`,
  ...(previousCode
    ? [`${PREVIOUS_CODE_HEADING}\n\`\`\`html\n${previousCode.slice(0, MAX_PREVIOUS_CODE_CHARS)}\n\`\`\``]
    : []),
  ...(geometryRepair ? [`${GEOMETRY_REPAIR_HEADING}\n${geometryRepair}`] : []),
  '只输出一个代码块（```svg 或 ```html），不要任何解释。',
].join('\n\n');

/**
 * severe 几何问题；带上说明书时一并核对流程图有没有漏画节点 / 连线（见 widgetBriefCoverage，
 * 2026-11-26 会话 5c1b705d：重画版丢了两个节点、分支全部连错，几何校验只报 1 处压线）。
 */
const severeIssuesOf = (code: string, brief?: CanvasBriefContext, surface: WidgetSurface = 'svg') => {
  // HTML 卡片（mockup / interactive）不走 SVG 几何管线：见 widgetRenderKind 文件头，
  // 否则流程图图型的 HTML 步进器会被判成「一个节点都没画」直接打回。
  if (surface === 'html') return [];
  try {
    return validateSvgAgainstBrief(code, brief).filter(issue => issue.severe);
  } catch {
    return [];
  }
};

/**
 * 这次失败是不是「思考把预算烧光了」：输出被 max_tokens 截断（客户端抛带 finishReason 的
 * 错误），或本轮尝试被我们自己的超时掐掉。用户主动取消不算，也不该重试。
 * 超时只认「我们的尝试信号已触发而用户信号没触发」，不靠错误文案匹配。
 */
const hitThinkingBudget = (error: unknown, attemptSignal: AbortSignal, userSignal?: AbortSignal): boolean => {
  if (userSignal?.aborted) return false;
  if (attemptSignal.aborted) return true;
  return typeof (error as { finishReason?: unknown } | null)?.finishReason === 'string';
};

/**
 * 出图后立即跑一遍几何校验，只用来写日志（A/B 实验统计「每张图的 issues 数」）：
 * 不改代码、不影响返回值，校验本身出错也不能拖垮出图。数值与重驱判据同源，
 * severe 才会触发重驱（见 openclawRuntimeAdapter 的 severeOnly）。
 */
const describeGeometry = (code: string, brief?: CanvasBriefContext, surface: WidgetSurface = 'svg'): string => {
  if (surface === 'html') return 'geometry skipped (html widget)';
  try {
    const issues = validateSvgAgainstBrief(code, brief);
    const severe = issues.filter(issue => issue.severe);
    return `geometry issues=${issues.length} severe=${severe.length} flow=${countFlowSemanticIssues(severe)}`;
  } catch {
    return 'geometry issues=n/a';
  }
};

const normalizeWidgetTitleKey = (title: string | undefined): string =>
  (title ?? '').trim().toLowerCase();

/** 图根上的 `data-chart`（bar / line / pie …），没有标注返回空串。 */
const chartKindOf = (code: string): string =>
  (/<svg\b[^>]*\bdata-chart\s*=\s*"([^"]*)"/i.exec(code)?.[1] ?? '').trim().toLowerCase();

type WidgetDraft = {
  code: string;
  /**
   * 这一版的配色是用户点名要的（「颜色改深一点」），出图后没有被程序统一改色。
   * 之后同图型的改图（「把 B 改成 95」）沿用它，不能被统一改色抹回默认配色。
   */
  userColors: boolean;
  /** 画这一版时的用户消息 id：同一条消息里同标题再画一次就是几何重驱重画。 */
  userMessageId: string | null;
};

/** `fill` = 只补缺失颜色（2026-12-03 起的默认）；`unify` = 按规范统一改色（旧行为）。 */
type ColorMode = 'keep' | 'carry' | 'fill' | 'unify';

/**
 * 改图底稿按「会话 + 图标题」存（2026-11-25 诊断包 a956a423）。
 *
 * 原先每个会话只记最后一张图：同一轮先后画了登录图、退款图，几何重驱重画登录图时
 * （revision=true）拿到的「上一版」是退款图，出图模型在退款图骨架上改，交出来的登录图
 * 节点互相重叠、有的框没有文字。
 *
 * 取底稿：同标题优先；没有同标题时，只有会话里只画过一张图才用它（用户改图常顺手改
 * 标题，如「柱状图」改「饼图」）；画过多张又对不上标题就不给底稿 —— 宁可从说明书
 * 重画，也不能拿另一张图当底。
 */
class WidgetDraftStore {
  private readonly bySession = new Map<string, Map<string, WidgetDraft>>();

  set(sessionId: string, title: string | undefined, code: string, userColors = false, userMessageId: string | null = null): void {
    const drafts = this.bySession.get(sessionId) ?? new Map<string, WidgetDraft>();
    const key = normalizeWidgetTitleKey(title);
    // 先删再写：Map 按插入顺序迭代，保持「最近画的在最后」。
    drafts.delete(key);
    drafts.set(key, { code, userColors, userMessageId });
    this.bySession.set(sessionId, drafts);
  }

  get(sessionId: string, title: string | undefined): WidgetDraft | null {
    const drafts = this.bySession.get(sessionId);
    if (!drafts || drafts.size === 0) return null;
    const exact = drafts.get(normalizeWidgetTitleKey(title));
    if (exact != null) return exact;
    return drafts.size === 1 ? drafts.values().next().value ?? null : null;
  }

  /** 同一条用户消息里已经画过的同标题底稿（只认标题精确匹配）。 */
  getSameTurn(sessionId: string, title: string | undefined, userMessageId: string | null): WidgetDraft | null {
    if (!userMessageId) return null;
    const draft = this.bySession.get(sessionId)?.get(normalizeWidgetTitleKey(title));
    return draft?.userMessageId === userMessageId ? draft : null;
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
  }
}

export class WidgetRenderService {
  private readonly tracker: WidgetDissatisfactionTracker;
  private readonly drafts = new WidgetDraftStore();
  private readonly turnQuota: WidgetTurnQuota;
  /** 是否默认按规范统一改色（旧行为）；默认 false = 只补缺失，模型配色保留。 */
  private readonly unifyColorsByDefault: boolean;
  /** 已因泳道归属没写全 / 强调项过多退回过的图（门禁类型 + 会话 + 用户消息 + 标题），见 handle 里的门禁。 */
  private readonly laneGateBlocked = new Set<string>();

  constructor(private readonly deps: WidgetRenderServiceDeps) {
    this.tracker = deps.tracker ?? new WidgetDissatisfactionTracker();
    this.turnQuota = new WidgetTurnQuota(deps.maxWidgetsPerTurn ?? CanvasLayoutLimits.MaxWidgetsPerTurn);
    this.unifyColorsByDefault = deps.unifyColorsByDefault === true;
  }

  async handle(request: WidgetRenderRequest, signal?: AbortSignal): Promise<WidgetRenderResponse> {
    const log = this.deps.log ?? (() => undefined);
    const parsed = parseWidgetInput(request.widgetCode ?? '');
    const session = this.deps.resolveSession(request.sessionKey);
    // 每轮张数上限（见 WidgetTurnQuota）：主模型直接写代码的那条路也计数。
    if (session && !this.turnQuota.admit(session.sessionId, session.userMessageId, {
      title: request.title,
      revision: parsed.kind === 'brief' && parsed.revision,
      moreWidgets: parsed.kind === 'brief' && parsed.moreWidgets,
    })) {
      const limit = this.deps.maxWidgetsPerTurn ?? CanvasLayoutLimits.MaxWidgetsPerTurn;
      log(`[WidgetRender] blocked: turn widget limit ${limit} reached (session=${session.sessionId}, title=${request.title ?? ''}).`);
      return {
        action: 'block',
        reason: `本轮已画满 ${limit} 张图，这张图不再生成。不要再调用 show_widget，其余内容直接用文字讲解；`
          + `正文只 embed 已经生成的图。若用户本轮明确要求画更多张，在说明书前两行之后加一行 \`${WidgetBriefMarker.MoreWidgets}: 是\` 再调用。`,
      };
    }
    if (parsed.kind === 'code') {
      // 主模型自己写了完整代码：原样放行，记下来作为下次修改的底稿。
      if (session) this.drafts.set(session.sessionId, request.title, request.widgetCode.trim(), false, session.userMessageId);
      log(`[WidgetRender] passthrough: widget_code is already code (session=${session?.sessionId ?? 'unknown'}).`);
      return { action: 'passthrough' };
    }
    if (!parsed.brief) return { action: 'block', reason: 'widget_code 为空，请写绘图说明书后重试。' };
    // 判定数超预算的流程图先退回主模型精简，不送去出图（见 checkFlowBriefBudget）。
    const overBudget = checkFlowBriefBudget(request.title, parsed.brief);
    if (overBudget) {
      log(`[WidgetRender] blocked: flow brief over decision budget (session=${session?.sessionId ?? 'unknown'}, title=${request.title ?? ''}, decisions=${countBriefFlowDecisions(parsed.brief)}).`);
      return { action: 'block', reason: overBudget };
    }
    // 泳道图说明书没写全节点归属时先退回主模型补上（见 checkLaneBriefAssignments）。同一轮同一张图
    // 只退回一次：补完仍读不全（写法太散）就放行，出图后照样按读得出的归属核对，不让用户卡在来回退。
    const laneGap = checkLaneBriefAssignments(request.title, parsed.brief);
    if (laneGap) {
      const gateKey = `${session?.sessionId ?? request.sessionKey}\u0000${session?.userMessageId ?? ''}\u0000${(request.title ?? '').trim().toLowerCase()}`;
      if (!this.laneGateBlocked.has(gateKey)) {
        this.laneGateBlocked.add(gateKey);
        log(`[WidgetRender] blocked: swimlane brief missing lane assignments (session=${session?.sessionId ?? 'unknown'}, title=${request.title ?? ''}).`);
        return { action: 'block', reason: laneGap };
      }
      log(`[WidgetRender] swimlane brief still missing lane assignments after one retry, rendering anyway (session=${session?.sessionId ?? 'unknown'}, title=${request.title ?? ''}).`);
    }
    // 「强调」一次列了多项时退回主模型只留一项（见 checkBriefEmphasisBudget）。同一轮同一张图只退一次。
    const emphasisOver = checkBriefEmphasisBudget(parsed.brief);
    if (emphasisOver) {
      const gateKey = `emphasis\u0000${session?.sessionId ?? request.sessionKey}\u0000${session?.userMessageId ?? ''}\u0000${(request.title ?? '').trim().toLowerCase()}`;
      if (!this.laneGateBlocked.has(gateKey)) {
        this.laneGateBlocked.add(gateKey);
        log(`[WidgetRender] blocked: brief emphasises ${countBriefEmphasisItems(parsed.brief)} items (session=${session?.sessionId ?? 'unknown'}, title=${request.title ?? ''}).`);
        return { action: 'block', reason: emphasisOver };
      }
      log(`[WidgetRender] brief still emphasises multiple items after one retry, rendering anyway (session=${session?.sessionId ?? 'unknown'}, title=${request.title ?? ''}).`);
    }

    const sessionId = session?.sessionId ?? `key:${request.sessionKey}`;
    const dissatisfiedCount = this.tracker.record(sessionId, session?.userMessageId ?? null, parsed);
    const fallback = session ? this.deps.getFallbackModel(session.sessionId) : null;
    const userMessageId = session?.userMessageId ?? null;
    // 同一条用户消息里同标题再画一次只可能是重画（几何重驱 / 主模型自己重画），手里已有本轮
    // 画好的上一版。
    const sameTurnDraftAtStart = this.drafts.getSameTurn(sessionId, request.title, userMessageId);
    // 几何重驱重画时主模型常写成「修改上一张图: 否」（2026-11-25 会话 7ece4db7：重画的三张图
    // 全是 revision=false），出图模型拿不到上一版、从头重画，退款图连线从 12 根掉到 2 根。
    // 同轮重画照样带上上一版当底稿。
    const sameTurnRedraw = !parsed.revision && sameTurnDraftAtStart != null;
    const previousDraft = parsed.revision
      ? this.drafts.get(sessionId, request.title)
      : sameTurnDraftAtStart;
    // 同轮重画走快速通道：只用首选模型、关思考、在上一版上改（平时 5–30 秒），失败或到点就
    // 退回上一版。2026-11-26 诊断包 d7c2e1c6：退款流程图重画按整条候选链开思考重来，
    // flash 150 秒 + qwen 150 秒 + qwen 关思考 300 秒全部超时，用户多等 10 分钟、上一版也丢了。
    const fastRedraw = sameTurnDraftAtStart != null;
    const fullChain = resolveWidgetRenderModelChain(dissatisfiedCount, fallback);
    const chain = fastRedraw ? fullChain.slice(0, 1) : fullChain;
    const previousCode = previousDraft?.code ?? null;
    // 改图时用户点名调颜色（或上一版就是用户点名的配色），出图后不再统一改色。
    const colorRequested = parsed.revision && briefRequestsColorChange(parsed.brief);
    // 说明书明确要平滑曲线时，经过每个数据点的曲线保留（见 widgetLineStraighten）。
    const allowSmooth = briefRequestsSmoothLine(parsed.brief);
    const graphHint = [
      request.title?.trim() ?? '',
      parsed.kind === 'brief' ? parsed.brief : '',
    ].filter(Boolean).join('\n');
    const system = this.deps.getSystemPrompt(graphHint);
    const graphNeedsThinking = this.deps.shouldThink?.(graphHint) ?? true;
    const briefContext: CanvasBriefContext = { brief: parsed.brief, title: request.title };
    // 产物形态（2026-12-03 P0）：mockup / interactive 出的 HTML 卡片不走 SVG 几何管线，
    // 判定规则见 widgetRenderKind。说明书点了模块就以模块为准（格式是写说明书一方的判断），
    // 没点模块时看代码形态。
    const briefModule = parsed.kind === 'brief' ? parsed.module : null;
    const surfaceOf = (code: string): WidgetSurface => resolveWidgetSurface(code, briefModule);
    // 上一版结构图问题太多（见 WIDGET_RENDER_POOR_DRAFT_SEVERE_THRESHOLD），或流程本身画错了
    // （漏画节点 / 连线、连错、判定缺分支）：同轮重画仍只用首选模型、仍带上一版，但开思考重新
    // 排版，并放宽总时限；失败或到点照旧退回上一版。
    // 2026-11-26 会话 5c1b705d：登录图上一版 severe 只有 2（其中连错 1 处），关思考快速重画后
    // 丢了两个节点、分支全部连错 —— 连线拓扑错了，关思考逐点改坐标修不好。
    // 2026-11-27 会话 b5b5f7d0：连线穿过无关节点同理（要换顶点引出、改走通道），关思考两版同一个错。
    const previousIssues = fastRedraw && graphNeedsThinking && sameTurnDraftAtStart
      ? severeIssuesOf(sameTurnDraftAtStart.code, briefContext, surfaceOf(sameTurnDraftAtStart.code))
      : [];
    const previousSevere = previousIssues.length;
    const previousFlow = countFlowSemanticIssues(previousIssues);
    const previousRouting = countConnectorRoutingIssues(previousIssues);
    const thoroughRedraw = previousSevere >= WIDGET_RENDER_POOR_DRAFT_SEVERE_THRESHOLD || previousFlow > 0 || previousRouting > 0;
    const thinking = fastRedraw && !thoroughRedraw ? false : graphNeedsThinking;
    const input = buildRenderInput(request.title?.trim() ?? '', parsed.brief, previousCode);
    log(
      `[WidgetRender] session=${sessionId} revision=${parsed.revision}${sameTurnRedraw ? ' sameTurnRedraw=true' : ''}${fastRedraw ? ' fastRedraw=true' : ''}${thoroughRedraw ? ` thoroughRedraw=true(previous severe ${previousSevere})${previousFlow > 0 ? ` previousFlow=${previousFlow}` : ''}${previousRouting > 0 ? ` previousRouting=${previousRouting}` : ''}` : ''} dissatisfied=${parsed.dissatisfied} thinking=${thinking} `
      + `count=${dissatisfiedCount}/${WIDGET_RENDER_PRO_THRESHOLD} chain=${chain.join(' -> ')}`,
    );

    const attemptTimeoutMs = this.deps.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
    const networkRetryDelayMs = this.deps.networkRetryDelayMs ?? DEFAULT_NETWORK_RETRY_DELAY_MS;
    // 总时限：同轮重画用 sameTurnRedrawBudgetMs（上一版问题太多、开思考重画时用
    // thoroughRedrawBudgetMs；到点都退回上一版），其余用 renderBudgetMs（不传不限）。
    // 每次尝试与修复的超时都截到剩余时间以内。
    const budgetMs = thoroughRedraw
      ? this.deps.thoroughRedrawBudgetMs ?? DEFAULT_THOROUGH_REDRAW_BUDGET_MS
      : fastRedraw
        ? this.deps.sameTurnRedrawBudgetMs ?? DEFAULT_SAME_TURN_REDRAW_BUDGET_MS
        : this.deps.renderBudgetMs ?? null;
    const deadline = budgetMs == null ? null : Date.now() + budgetMs;
    const remainingBudgetMs = () => (deadline == null ? Infinity : deadline - Date.now());
    let budgetExhausted = false;
    const failures: string[] = [];
    // 本机网络错误：每个候选模型只等 networkRetryDelayMs 重试一次；重试仍失败就不再换下一个模型
    //（它们走同一个网络），直接告诉主模型是本机网络问题。networkFailure 在循环外读取，所以声明在外面。
    let networkRetried = false;
    let networkFailure: string | null = null;
    for (const modelRef of chain) {
      if (budgetExhausted || networkFailure) break;
      // 同一个模型最多两轮：第一轮按 shouldThink 的判定；开思考的那一轮若把思考预算烧光
      // （输出被截断 / 超时），第二轮在同一个模型上关思考重来，而不是直接回落到慢得多的
      // 原模型（2026-11-22 实测：截断白等 166–228 秒，回落 qwen 又 200–300 秒甚至超时）。
      // 结构图同样如此：2026-11-26 诊断包 fef1484c 后曾改成结构图换 qwen 开思考画，但诊断包
      // d7c2e1c6 里 qwen 开思考 150 秒、关思考 300 秒全部超时，一次出图 645 秒。关思考画的连线
      // 问题交给出图后的几何修复与流程语义校验兜底。
      let thinkingForAttempt = thinking;
      for (let pass = 0; pass < 2; pass += 1) {
        if (signal?.aborted) return { action: 'block', reason: '出图已取消。' };
        const remainingMs = remainingBudgetMs();
        if (remainingMs <= 0) {
          budgetExhausted = true;
          break;
        }
        const timeoutMs = Math.min(
          thinkingForAttempt
            ? Math.min(attemptTimeoutMs, this.deps.thinkingAttemptTimeoutMs ?? attemptTimeoutMs)
            : attemptTimeoutMs,
          remainingMs,
        );
        const attemptSignal = AbortSignal.any([
          ...(signal ? [signal] : []),
          AbortSignal.timeout(timeoutMs),
        ]);
        const startedAt = Date.now();
        try {
          const reply = await this.deps.generate({
            modelRef, system, input, signal: attemptSignal, thinking: thinkingForAttempt,
          });
          const extracted = extractWidgetCode(reply);
          if (!extracted) throw new Error('reply contained no svg/html code');
          // 改图交回的代码丢光了上一版的文字：当作这次失败（同轮重画退回上一版，其余换下一个候选），
          // 不能拿它替换有文字的上一版（见 droppedAllPreviousText）。
          if (previousCode && droppedAllPreviousText(previousCode, extracted)) throw new Error(DROPPED_TEXT_ERROR);
          // HTML 产物（mockup / interactive）：几何校验和下面 30 多个 SVG 修正全部不适用
          // （切块按 `<svg>…</svg>`、坐标按 viewBox），直接交付。判定见 widgetRenderKind。
          // 不在这里跑校验是刻意的：HTML 卡片的正确性由模板与规范的组件规格保证，
          // 用 SVG 判据去量它只会误判（见 widgetRenderKind 文件头的「步进器被判成一个节点都没画」）。
          if (surfaceOf(extracted) === 'html') {
            const html = extracted.trim();
            this.drafts.set(sessionId, request.title, html, false, userMessageId);
            log(
              `[WidgetRender] rendered by ${modelRef} in ${Date.now() - startedAt}ms `
              + `(${html.length} chars, html widget: geometry skipped, thinking=${thinkingForAttempt}).`,
            );
            return { action: 'replace', widgetCode: html, model: modelRef };
          }
          // 平移分组展开成根坐标（见 widgetGroupTranslateFlatten，2026-11-27 诊断包「饼图异常」：
          // 图例项各包一层 translate，下游只读自身坐标，叠字误报、图例全染成 A 色、饼压图例没修）。
          // 须在所有后处理之前：它们都按根坐标系工作。
          const flattened = flattenWidgetGroupTranslates(extracted);
          // 程序修正「差几像素没接上」的连线端点（见 widgetConnectorSnap），不再为此重画。
          let { code, snapped } = snapWidgetConnectors(flattened.code);
          // 程序修正文字排版写坏的 style 声明（见 widgetTextNormalize），不再为此重画。
          const normalized = normalizeWidgetText(code);
          code = normalized.code;
          // 程序收紧流程图两行之间多余的空白（见 widgetFlowRowCompact），换行箭头不再固定 170px。
          // 须在端点吸附之后：按吸好的端点判断竖线是否贯穿空白带。
          const rowCompact = compactWidgetFlowRows(code);
          code = rowCompact.code;
          // 程序补上根上漏写的 data-chart（见 widgetChartKindFix）：宿主悬浮高亮 / 准线只认它，
          // 下面的柱高、折线轴、配色修正也按它认图，所以放在所有数据图修正之前。
          const chartKind = fixWidgetChartKind(code);
          code = chartKind.code;
          // 柱子伸出绘图区左右边界（首根强调柱排到 y 轴左边、盖住刻度列）时，在绘图区内等分重排，
          // 根上漏写 data-plot 的一并补上（见 widgetPlotBoundsFix，2026-12-02 诊断包 d922c759）。
          // 须在柱高校正之前：那边按 data-plot / 轴线认刻度列，柱盖住刻度列就整张图跳过。
          const plotBounds = fixWidgetPlotBounds(code);
          code = plotBounds.code;
          // 单折线图漏写 data-x / data-y 时按 x 轴标签与说明书数值补上，挤歪的类目横向重排
          // （见 widgetLineAnnotateFix，2026-11-26 诊断包 b765184e）：补上后下面的折线轴校正才认得出，
          // 刻度没画够、点冲出绘图区由程序直接重算，不再交给出图模型修。
          const lineAnnotate = fixWidgetLineAnnotations(code, parsed.brief);
          code = lineAnnotate.code;
          // 程序校正柱状图柱高 / y 轴刻度的比例尺（见 widgetBarScaleFix），不再为此重画。
          const signedBars = fixWidgetSignedBarLayout(code);
          code = signedBars.code;
          const barScale = fixWidgetBarScale(code);
          code = barScale.code;
          // barScaleFix 判据外的单序列柱状图（刻度没画够、柱高彼此不成比例）：网格线不动，重写刻度、
          // 重算柱高（见 widgetDualAxisFix.fixWidgetSingleAxisBarScale，2026-11-30 春节旅游现场）。
          const barAxis = fixWidgetSingleAxisBarScale(code);
          code = barAxis.code;
          // 程序重排分组柱状图的横向布局（见 widgetGroupedBarLayout，2026-11-27 诊断包 0ff7619e：
          // 组宽大于组间距，相邻两天的柱互相压住）。须在改色之前：改色按 data-series 认系列，与位置无关。
          const groupedBars = fixWidgetGroupedBarLayout(code);
          code = groupedBars.code;
          // 程序重排单序列横向条形图（见 widgetHorizontalBarLayout，2026-11-28 诊断包 4f3b8cc6：
          // 柱的 y 按竖向比例尺编码数值，两根柱叠在一起、类目标签与柱错位、数值刻度画在类目轴上，
          // 几何重驱让 flash 重画一次仍没修好）。
          const horizontalBars = fixWidgetHorizontalBarLayout(code);
          code = horizontalBars.code;
          // 程序校正双轴图两侧刻度与各系列位置（见 widgetDualAxisFix），不再为此重画。
          // 须在改色之前：改色按折线顶点与数据点重合来认折线。
          const dualAxis = fixWidgetDualAxisScale(code);
          code = dualAxis.code;
          // 单轴折线图同一套算术（2026-11-26 诊断包 72900738 连续 8 天评分：刻度没画够、点按另一套
          // 比例尺算，模型修一次反而补出写错位置的刻度）：程序重写刻度、重算点位。
          const lineAxis = fixWidgetLineAxisScale(code);
          code = lineAxis.code;
          // 程序把折线图数据线改成逐点直线（见 widgetLineStraighten）：须在双轴校正之后（按挪好的
          // 点位连线）、改色之前（改色按折线顶点与数据点重合来认折线，曲线认不出）。
          const straightened = straightenWidgetDataLines(code, allowSmooth);
          code = straightened.code;
          // 程序统一数据图配色（见 widgetChartColorFix），不再为此重画。
          // 用户点名要的颜色例外（2026-11-25 诊断包 79739252「柱子颜色改深一点」）：
          // 本轮要求改色 → 保留出图模型画的颜色；上一版同图型就是用户定的配色 → 按 data-x
          // 把上一版颜色逐个带过来（出图模型常按设计规范画回默认配色，光靠提示词留不住）。
          const colorMode = this.resolveColorMode(colorRequested, previousDraft, code);
          const chartColors = this.applyChartColors(colorMode, previousDraft, code, parsed.brief);
          code = chartColors.code;
          // 雷达图：系列多边形填充改成真半透明、按说明书核对点位、面积大的先画（见 widgetRadarFix，
          // 2026-11-30 诊断包 bd352e19：12% 混卡片底色的不透明浅色互相盖住，绿 / 红两个系列画错了数据）。
          // 用户本轮点名改颜色时保留出图模型的填充，只修数据与画序。
          const radar = fixWidgetRadar(code, parsed.brief, { keepFill: colorMode === 'keep' });
          code = radar.code;
          // 程序补齐单折线图缺的数据点数值标签（见 widgetLineLabelFix），不再为此重画。
          // 须在双轴校正之后：点位挪动后再按新坐标放标签。
          const lineLabels = fixWidgetLineLabels(code);
          code = lineLabels.code;
          // 圆弧分段去掉 non-scaling-stroke（见 widgetArcStrokeFix），否则窗口一窄后几段消失。
          const arcStroke = fixWidgetArcStroke(code);
          code = arcStroke.code;
          // 实心饼「stroke-width = 2r」写法外沿越出画布 / 压住图例时，程序按模型排版用的半径改写
          // （见 widgetPieBounds，2026-11-26 诊断包 5b33a9cf 饼图上半截被裁）。
          const pieBounds = fixWidgetPieBounds(code);
          code = pieBounds.code;
          // 饼图 / 环形图按说明书校正形状、按 data-pct 重算分段、避让图例，实心饼删掉中心文字
          // （见 widgetPieShapeFix，2026-11-26 会话 c8f62cd1：要环形画成实心、间隙挤成一道楔形）。
          // 须在 widgetPieBounds 之后：那边按模型排版用的半径把越界的实心饼缩回来。
          const pieShape = fixWidgetPieShape(code, graphHint);
          code = pieShape.code;
          // 图例文字与色块垂直居中对齐（见 widgetLegendAlign，2026-11-27「春节出行方式占比」：
          // 文字按字母基线写在色块中心线上，整排色块看着浮在字上方）。
          const legendAlign = alignWidgetLegends(code);
          code = legendAlign.code;
          // 所有精确「否」标签与其唯一对应的判定出边统一改为异常红色虚线。
          const decisionBranchStyle = fixWidgetDecisionBranchStyles(code);
          code = decisionBranchStyle.code;
          // 连线压在文字上（泳道名、分支标签）的那一段用遮罩挖掉，不挪坐标（见 widgetLabelLineGap，
          // 2026-11-27「采购申请审批泳道图」）。放在几何修复之前：挖空后不再算压线，不为此白跑一轮修复；
          // 修复版同样会再挖一次。
          const labelGap = gapWidgetLabelLines(code);
          code = labelGap.code;
          // 修复固定交给首选模型（flash，或连续不满后的 pro）关思考做，不跟随出图模型：
          // 2026-11-26 诊断包 d7c2e1c6 回落到 qwen 出图后，修复也走 qwen，60 秒超时没修成。
          const repair = await this.repairSevereGeometry({
            modelRef: fullChain[0], system, title: request.title?.trim() ?? '', brief: parsed.brief, code, signal, log, allowSmooth,
            briefContext,
            remainingMs: remainingBudgetMs(),
            recolor: (repaired: string) => fixWidgetRadar(
              this.applyChartColors(colorMode, previousDraft, repaired, parsed.brief).code,
              parsed.brief,
              { keepFill: colorMode === 'keep' },
            ).code,
          });
          if (repair) {
            code = repair.code;
            snapped += repair.snapped;
          }
          this.drafts.set(sessionId, request.title, code, colorMode !== 'unify', userMessageId);
          const colorLog = colorMode === 'unify' ? `${chartColors.fixed}` : `${colorMode}(${chartColors.fixed})`;
          log(
            `[WidgetRender] rendered by ${modelRef} in ${Date.now() - startedAt}ms `
            + `(${code.length} chars, snapped ${snapped} connector endpoints, text fixed ${normalized.fixed}, flow rows compacted ${rowCompact.fixed}, chart kind fixed ${chartKind.fixed}, plot bounds fixed ${plotBounds.fixed}, line annotated ${lineAnnotate.fixed}, signed bars fixed ${signedBars.fixed}, bar scale fixed ${barScale.fixed}, bar axis fixed ${barAxis.fixed}, grouped bars fixed ${groupedBars.fixed}, horizontal bars fixed ${horizontalBars.fixed}, dual axis fixed ${dualAxis.fixed}, line axis fixed ${lineAxis.fixed}, data lines straightened ${straightened.fixed}, chart colors fixed ${colorLog}, radar fixed ${radar.fixed}${radar.dataFixed > 0 ? `(data ${radar.dataFixed})` : ''}, line labels added ${lineLabels.fixed}, arc stroke fixed ${arcStroke.fixed}, pie bounds fixed ${pieBounds.fixed}, pie shape fixed ${pieShape.fixed}, legend aligned ${legendAlign.fixed}, label line gaps ${labelGap.fixed}, thinking=${thinkingForAttempt}, `
            + `${describeGeometry(code, briefContext)}${repair ? `, repaired severe ${repair.before}->${repair.after}` : ''}).`,
          );
          return { action: 'replace', widgetCode: code, model: modelRef };
        } catch (error) {
          // 本机网络错误（断网、网络切换）：等 networkRetryDelayMs 后重试同一个模型一次。换备用模型
          // 没有用 —— 它们走同一个网络。2026-12-08 诊断包「流程图」：出图途中断网 5 秒，flash 失败后
          // 立刻换 pro，pro 1.4 秒后又失败。只认「请求没发到服务端」的连接类错误。
          const transportCode = signal?.aborted ? undefined : networkTransportCode(error);
          if (transportCode) {
            networkFailure = `${modelRef}: 网络连接失败（${transportCode}）`;
            if (networkRetried) break;
            networkRetried = true;
            log(`[WidgetRender] ${modelRef} 出图请求遇到本机网络错误（${transportCode}），${Math.round(networkRetryDelayMs / 1000)} 秒后重试。`);
            // 等待期间只响应「用户取消」，不受单次出图超时约束。
            try {
              await delay(networkRetryDelayMs, undefined, signal ? { signal } : undefined);
            } catch {
              return { action: 'block', reason: '出图已取消。' };
            }
            if (signal?.aborted) return { action: 'block', reason: '出图已取消。' };
            if (remainingBudgetMs() <= 0) {
              budgetExhausted = true;
              networkFailure = null;
              break;
            }
            continue;
          }
          // 我们自己的单次超时掐断的，写明「超时 N 秒」：原先只有 `cancelled`，主模型把它
          // 意译成「出图服务当前不可用」（2026-11-26 诊断包 dff1fab5）。
          const timedOut = attemptSignal.aborted && !signal?.aborted;
          const message = timedOut
            ? `超时（${Math.round(timeoutMs / 1000)} 秒未出图）`
            : error instanceof Error ? error.message : String(error);
          failures.push(`${modelRef}: ${message}`);
          log(`[WidgetRender] ${modelRef} failed after ${Date.now() - startedAt}ms: ${message}`);
          if (!(thinkingForAttempt && hitThinkingBudget(error, attemptSignal, signal))) break;
          thinkingForAttempt = false;
          log(`[WidgetRender] ${modelRef} 思考预算耗尽，同模型关思考重试。`);
        }
      }
    }
    if (networkFailure) {
      // 第一次网络错误 → 等待后重试 → 仍失败：不再换模型，直接告诉主模型是本机网络问题。
      return {
        action: 'block',
        reason: `图表生成失败（${networkFailure}；已自动重试一次，仍然失败）。`
          + WIDGET_RENDER_NETWORK_HINT,
      };
    }
    if (budgetExhausted && budgetMs != null) {
      failures.push(`${fastRedraw ? '同轮重画' : '出图'}总时限 ${Math.round(budgetMs / 1000)} 秒已用完（超时）`);
    }
    // 同一条用户消息里重画同标题的图（几何重驱 / 主模型自己重画）全部失败：退回本轮已画好的
    // 上一版，而不是 block。2026-11-26 诊断包 dff1fab5：第一版已画好并 embed，被几何校验
    // 打回重画，重画三个候选全超时，block 后主模型只能告诉用户「没能生成」—— 本可交付的图丢了。
    const sameTurnDraft = signal?.aborted ? null : this.drafts.getSameTurn(sessionId, request.title, userMessageId);
    if (sameTurnDraft) {
      log(`[WidgetRender] same-turn redraw failed (${failures.join('；')}); falling back to the previous version (session=${sessionId}, title=${request.title ?? ''}).`);
      return { action: 'replace', widgetCode: sameTurnDraft.code, model: WIDGET_RENDER_PREVIOUS_DRAFT_MODEL };
    }
    const timedOut = failures.some(failure => failure.includes('超时'));
    return {
      action: 'block',
      reason: `图表生成失败（${failures.join('；')}）。`
        + (timedOut ? '这是出图模型超时，不是出图服务不可用。' : '')
        + '请如实告诉用户这张图这次没能画出来（可建议稍后重试，或把图拆小、减少节点），'
        + '不要说「出图服务不可用」，不要立即用同一份说明书再调用 show_widget，也不要改用文字或代码代替。',
    };
  }

  /**
   * 这一版数据图怎么上色：
   *   - `keep`：本轮用户点名改色，保留出图模型画的颜色；
   *   - `carry`：上一版同图型是用户定的配色，按 data-x 把上一版颜色带过来；
   *   - `fill`：只给没写颜色的元素补色，模型按规范画对的不覆盖（2026-12-03 起的默认）；
   *   - `unify`：其余情况按设计规范统一改色（旧行为，由环境变量保留以便回退）。
   */
  private resolveColorMode(colorRequested: boolean, previousDraft: WidgetDraft | null, code: string): ColorMode {
    if (colorRequested) return 'keep';
    if (previousDraft?.userColors && chartKindOf(previousDraft.code) === chartKindOf(code)) return 'carry';
    return this.unifyColorsByDefault ? 'unify' : 'fill';
  }

  private applyChartColors(mode: ColorMode, previousDraft: WidgetDraft | null, code: string, brief?: string) {
    if (mode === 'keep') return { code, fixed: 0 };
    if (mode === 'carry' && previousDraft) return carryOverChartColors(previousDraft.code, code);
    // fill：只补缺失颜色（WorkBuddy 链路：色板交给模型，程序只兜底没写色的元素）。
    if (mode === 'fill') return fixWidgetChartColors(code, brief, { onlyMissing: true });
    return fixWidgetChartColors(code, brief);
  }

  /**
   * 出图后只对 severe 几何问题（字出画布、字压节点框、线穿过字）让出图模型带着具体问题
   * 修一次：关思考、同一个模型，约 10 秒。此前这类问题要走「主模型重写说明书 + 整轮重驱 +
   * 再出图」，一轮 40–130 秒。修复失败、超时、或修完 severe 没有变少，都保留原图，
   * 绝不让修复拖垮出图。
   */
  private async repairSevereGeometry(options: {
    modelRef: string;
    system: string;
    title: string;
    brief: string;
    code: string;
    signal?: AbortSignal;
    log: (message: string) => void;
    /** 说明书明确要平滑曲线（修复版同样按它决定是否把曲线改直）。 */
    allowSmooth?: boolean;
    /** 修复版重新上色（与首版同一种配色方式：统一改色 / 保留用户色 / 沿用上一版）。 */
    recolor: (code: string) => string;
    /** 本次出图总时限还剩多少毫秒（不限为 Infinity）；修复超时截到它以内，剩得太少就不修。 */
    remainingMs?: number;
    /** 核对漏画节点 / 连线用的说明书与标题（见 widgetBriefCoverage）。 */
    briefContext?: CanvasBriefContext;
  }): Promise<{ code: string; snapped: number; before: number; after: number } | null> {
    if (this.deps.repairSevereGeometry === false || options.signal?.aborted) return null;
    const before = severeIssuesOf(options.code, options.briefContext);
    if (before.length === 0) return null;
    const repairTimeoutMs = Math.min(this.deps.repairTimeoutMs ?? DEFAULT_REPAIR_TIMEOUT_MS, options.remainingMs ?? Infinity);
    if (repairTimeoutMs < MIN_REPAIR_TIMEOUT_MS) {
      options.log(`[WidgetRender] repair skipped: render budget nearly exhausted (${Math.max(0, Math.round(repairTimeoutMs))}ms left), 保留原图。`);
      return null;
    }
    const startedAt = Date.now();
    try {
      const feedback = before.slice(0, MAX_REPAIR_ISSUES).map((issue, index) => `${index + 1}. ${issue.description}`);
      const input = buildRenderInput(
        options.title,
        options.brief,
        options.code,
        [
          ...feedback,
          '修正方法：直接采用上面每条给出的新坐标；带箭头连线的终点必须正好落在目标节点的边上。',
        ].join('\n'),
      );
      const signal = AbortSignal.any([
        ...(options.signal ? [options.signal] : []),
        AbortSignal.timeout(repairTimeoutMs),
      ]);
      const reply = await this.deps.generate({
        modelRef: options.modelRef, system: options.system, input, signal, thinking: false,
      });
      const extracted = extractWidgetCode(reply);
      if (!extracted) throw new Error('repair reply contained no svg/html code');
      if (droppedAllPreviousText(options.code, extracted)) throw new Error(DROPPED_TEXT_ERROR);
      const snappedResult = snapWidgetConnectors(flattenWidgetGroupTranslates(extracted).code);
      let scaled = fixWidgetChartKind(compactWidgetFlowRows(normalizeWidgetText(snappedResult.code).code).code).code;
      scaled = fixWidgetLineAnnotations(scaled, options.brief).code;
      // 与首版同一顺序：先按绘图区把伸出左右边界的柱排回来、补 data-plot，再校正柱高 / 刻度。
      scaled = fixWidgetPlotBounds(scaled).code;
      scaled = fixWidgetSignedBarLayout(scaled).code;
      scaled = fixWidgetBarScale(scaled).code;
      scaled = fixWidgetSingleAxisBarScale(scaled).code;
      scaled = fixWidgetGroupedBarLayout(scaled).code;
      scaled = fixWidgetHorizontalBarLayout(scaled).code;
      scaled = fixWidgetDualAxisScale(scaled).code;
      scaled = fixWidgetLineAxisScale(scaled).code;
      const colored = options.recolor(straightenWidgetDataLines(scaled, options.allowSmooth ?? false).code);
      const shaped = alignWidgetLegends(fixWidgetPieShape(
        fixWidgetPieBounds(fixWidgetArcStroke(fixWidgetLineLabels(colored).code).code).code,
        [options.title, options.brief].filter(Boolean).join('\n'),
      ).code).code;
      const decisionBranchStyle = fixWidgetDecisionBranchStyles(shaped).code;
      const code = gapWidgetLabelLines(decisionBranchStyle).code;
      const snapped = snappedResult.snapped;
      const afterIssues = severeIssuesOf(code, options.briefContext);
      const after = afterIssues.length;
      if (after >= before.length) {
        options.log(`[WidgetRender] repair discarded in ${Date.now() - startedAt}ms: severe ${before.length}->${after}, 保留原图。`);
        return null;
      }
      // 2026-11-25：双轴图修复后 severe 10→8 被采用，但 5 处数据仍偏离坐标轴。数据画错比
      // 叠字更严重——修复版只要还有数据偏轴、且偏轴处没有变少，就不采用。
      // 计数覆盖整个比例尺校验（含刻度写错位置 / 不等距 / 点跑出绘图区）。
      const offAxis = (issues: typeof before) => issues.filter(issue => AXIS_SCALE_ISSUE_KINDS.has(issue.kind)).length;
      if (offAxis(afterIssues) > 0 && offAxis(afterIssues) >= offAxis(before)) {
        options.log(`[WidgetRender] repair discarded in ${Date.now() - startedAt}ms: data off axis ${offAxis(before)}->${offAxis(afterIssues)}, 保留原图。`);
        return null;
      }
      // 2026-11-26 诊断包 72900738（连续 8 天评分）：修复版补了一个写错位置的「6.8」刻度，整列
      // 刻度拟合不成比例尺，比例尺校验整侧跳过 → severe 6→0 被采用，第 8 天的点画在绘图区外。
      // 修复前有数据 / 坐标轴问题、修复后连比例尺都核对不了：「0 个问题」不算修好。
      if (offAxis(before) > 0 && !isAxisScaleCheckable(code)) {
        options.log(`[WidgetRender] repair discarded in ${Date.now() - startedAt}ms: axis scale unverifiable after repair (data off axis ${offAxis(before)}->?), 保留原图。`);
        return null;
      }
      // 同一现场按新判据：修复版 6→3 条，但「刻度写错位置」「点跑出绘图区」是修复新引入的错。
      // 修复只该消掉问题，引入原图没有的坐标轴类错误就不采用。
      const introduced = [...new Set(afterIssues
        .filter(issue => AXIS_SCALE_ISSUE_KINDS.has(issue.kind) && !before.some(prev => prev.kind === issue.kind))
        .map(issue => issue.kind))];
      if (introduced.length > 0) {
        options.log(`[WidgetRender] repair discarded in ${Date.now() - startedAt}ms: repair introduced axis issues ${introduced.join(',')}, 保留原图。`);
        return null;
      }
      // 2026-11-26 诊断包 fef1484c：登录图修复版 severe 13→6、10→4 都被采用，但连线一直是错的
      // （判定缺入边、「是」写在菱形里）。流程连错比压线严重——修复版只要还有流程语义问题、
      // 且没有变少，就不采用。
      const flowBefore = countFlowSemanticIssues(before);
      const flowAfter = countFlowSemanticIssues(afterIssues);
      if (flowAfter > 0 && flowAfter >= flowBefore) {
        options.log(`[WidgetRender] repair discarded in ${Date.now() - startedAt}ms: flow semantics ${flowBefore}->${flowAfter}, 保留原图。`);
        return null;
      }
      return { code, snapped, before: before.length, after };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.log(`[WidgetRender] repair failed after ${Date.now() - startedAt}ms: ${message}，保留原图。`);
      return null;
    }
  }

  /** 会话删除 / 新建时清掉内存状态。 */
  clearSession(sessionId: string): void {
    this.tracker.clear(sessionId);
    this.drafts.clear(sessionId);
    for (const key of this.laneGateBlocked) if (key.startsWith(`${sessionId}\u0000`)) this.laneGateBlocked.delete(key);
  }
}
