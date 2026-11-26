/**
 * Widget 出图服务（主进程侧）：接 `nextwork-widget-renderer` 插件的回调，按
 * widgetRenderRouting 的规则挑模型、生成 widget 代码。设计背景见
 * widgetRenderRouting.ts 文件头。
 *
 * 依赖全部注入（模型调用、会话解析、本轮原模型），本文件不碰 electron，方便单测。
 */

import { CanvasLayoutLimits } from '../../../shared/canvas/constants';
import { countFlowSemanticIssues, validateSvgGeometry } from './canvasGeometryValidator';
import { fixWidgetArcStroke } from './widgetArcStrokeFix';
import { AXIS_SCALE_ISSUE_KINDS, isAxisScaleCheckable } from './widgetAxisScale';
import { fixWidgetBarScale } from './widgetBarScaleFix';
import { carryOverChartColors, fixWidgetChartColors } from './widgetChartColorFix';
import { snapWidgetConnectors } from './widgetConnectorSnap';
import { fixWidgetDualAxisScale, fixWidgetLineAxisScale } from './widgetDualAxisFix';
import { compactWidgetFlowRows } from './widgetFlowRowCompact';
import { fixWidgetLineLabels } from './widgetLineLabelFix';
import { briefRequestsSmoothLine, straightenWidgetDataLines } from './widgetLineStraighten';
import {
  briefRequestsColorChange,
  checkFlowBriefBudget,
  countBriefFlowDecisions,
  extractWidgetCode,
  parseWidgetInput,
  resolveWidgetRenderModelChain,
  WIDGET_RENDER_PRO_THRESHOLD,
  WidgetBriefMarker,
  WidgetDissatisfactionTracker,
  WidgetTurnQuota,
} from './widgetRenderRouting';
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
   * 开思考那一轮的超时（不传 = 同 attemptTimeoutMs）。思考把预算烧光时不会提前告知
   * （非流式请求），只能靠超时止损；到点后同模型关思考重试。
   */
  thinkingAttemptTimeoutMs?: number;
  /**
   * 这张图是不是结构图（流程 / 架构 / 状态机等要推连线的图）。不传 = 一律不是（行为同前）。
   * 结构图开思考超时后**不再同模型关思考重画**，改由下一个候选模型开着思考画
   * （2026-11-26 诊断包 fef1484c：登录图三版都是关思考画的，连线全部连错）。
   */
  isStructureChart?: (hint: string) => boolean;
  /** 出图后对 severe 几何问题做一次关思考修复；false 关闭。默认开。 */
  repairSevereGeometry?: boolean;
  repairTimeoutMs?: number;
  log?: (message: string) => void;
};

const DEFAULT_ATTEMPT_TIMEOUT_MS = 75_000;
const DEFAULT_REPAIR_TIMEOUT_MS = 60_000;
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
  + `viewBox 宽不超过 ${CanvasLayoutLimits.MaxViewBoxWidthPx}、节点文字 13px；文字放不下就换纵向 / 多行排列，不要加宽画布或缩小字号）`;

/**
 * 出图后几何修复的问题清单标题。必须与说明书分段（2026-11-25 诊断包 d5fafb2c）：说明书标题
 * 要求「坐标一律忽略」，修复清单原先拼在说明书里，程序算好的新坐标也跟着被忽略，修复
 * 6→8 越修越差。这里的坐标来自几何校验器，不是对话模型写的，必须照做。
 */
const GEOMETRY_REPAIR_HEADING = '# 上一版的几何问题（由程序校验得出，必须逐条修正，其余部分保持不变；'
  + '这里给出的坐标是程序算好的，直接采用，不受上面「说明书坐标一律忽略」的约束）';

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

const severeIssuesOf = (code: string) => {
  try {
    return validateSvgGeometry(code).filter(issue => issue.severe);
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
const describeGeometry = (code: string): string => {
  try {
    const issues = validateSvgGeometry(code);
    return `geometry issues=${issues.length} severe=${issues.filter(issue => issue.severe).length}`;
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

type ColorMode = 'keep' | 'carry' | 'unify';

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

  constructor(private readonly deps: WidgetRenderServiceDeps) {
    this.tracker = deps.tracker ?? new WidgetDissatisfactionTracker();
    this.turnQuota = new WidgetTurnQuota(deps.maxWidgetsPerTurn ?? CanvasLayoutLimits.MaxWidgetsPerTurn);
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

    const sessionId = session?.sessionId ?? `key:${request.sessionKey}`;
    const dissatisfiedCount = this.tracker.record(sessionId, session?.userMessageId ?? null, parsed);
    const fallback = session ? this.deps.getFallbackModel(session.sessionId) : null;
    const chain = resolveWidgetRenderModelChain(dissatisfiedCount, fallback);
    const userMessageId = session?.userMessageId ?? null;
    // 几何重驱重画时主模型常写成「修改上一张图: 否」（2026-11-25 会话 7ece4db7：重画的三张图
    // 全是 revision=false），出图模型拿不到上一版、从头重画，退款图连线从 12 根掉到 2 根。
    // 同一条用户消息里同标题再画一次只可能是重画：照样带上上一版当底稿。
    const sameTurnRedraw = !parsed.revision && this.drafts.getSameTurn(sessionId, request.title, userMessageId) != null;
    const previousDraft = parsed.revision
      ? this.drafts.get(sessionId, request.title)
      : sameTurnRedraw ? this.drafts.getSameTurn(sessionId, request.title, userMessageId) : null;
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
    const thinking = this.deps.shouldThink?.(graphHint) ?? true;
    const structureChart = this.deps.isStructureChart?.(graphHint) ?? false;
    const input = buildRenderInput(request.title?.trim() ?? '', parsed.brief, previousCode);
    log(
      `[WidgetRender] session=${sessionId} revision=${parsed.revision}${sameTurnRedraw ? ' sameTurnRedraw=true' : ''} dissatisfied=${parsed.dissatisfied} thinking=${thinking} `
      + `count=${dissatisfiedCount}/${WIDGET_RENDER_PRO_THRESHOLD} chain=${chain.join(' -> ')}`,
    );

    const attemptTimeoutMs = this.deps.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
    const failures: string[] = [];
    for (const modelRef of chain) {
      // 同一个模型最多两轮：第一轮按 shouldThink 的判定；开思考的那一轮若把思考预算烧光
      // （输出被截断 / 超时），第二轮在同一个模型上关思考重来，而不是直接回落到慢得多的
      // 原模型（2026-11-22 实测：截断白等 166–228 秒，回落 qwen 又 200–300 秒甚至超时）。
      let thinkingForAttempt = thinking;
      for (let pass = 0; pass < 2; pass += 1) {
        if (signal?.aborted) return { action: 'block', reason: '出图已取消。' };
        const timeoutMs = thinkingForAttempt
          ? Math.min(attemptTimeoutMs, this.deps.thinkingAttemptTimeoutMs ?? attemptTimeoutMs)
          : attemptTimeoutMs;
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
          // 程序修正「差几像素没接上」的连线端点（见 widgetConnectorSnap），不再为此重画。
          let { code, snapped } = snapWidgetConnectors(extracted);
          // 程序修正文字排版写坏的 style 声明（见 widgetTextNormalize），不再为此重画。
          const normalized = normalizeWidgetText(code);
          code = normalized.code;
          // 程序收紧流程图两行之间多余的空白（见 widgetFlowRowCompact），换行箭头不再固定 170px。
          // 须在端点吸附之后：按吸好的端点判断竖线是否贯穿空白带。
          const rowCompact = compactWidgetFlowRows(code);
          code = rowCompact.code;
          // 程序校正柱状图柱高 / y 轴刻度的比例尺（见 widgetBarScaleFix），不再为此重画。
          const barScale = fixWidgetBarScale(code);
          code = barScale.code;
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
          const chartColors = this.applyChartColors(colorMode, previousDraft, code);
          code = chartColors.code;
          // 程序补齐单折线图缺的数据点数值标签（见 widgetLineLabelFix），不再为此重画。
          // 须在双轴校正之后：点位挪动后再按新坐标放标签。
          const lineLabels = fixWidgetLineLabels(code);
          code = lineLabels.code;
          // 圆弧分段去掉 non-scaling-stroke（见 widgetArcStrokeFix），否则窗口一窄后几段消失。
          const arcStroke = fixWidgetArcStroke(code);
          code = arcStroke.code;
          const repair = await this.repairSevereGeometry({
            modelRef, system, title: request.title?.trim() ?? '', brief: parsed.brief, code, signal, log, allowSmooth,
            recolor: (repaired: string) => this.applyChartColors(colorMode, previousDraft, repaired).code,
          });
          if (repair) {
            code = repair.code;
            snapped += repair.snapped;
          }
          this.drafts.set(sessionId, request.title, code, colorMode !== 'unify', userMessageId);
          const colorLog = colorMode === 'unify' ? `${chartColors.fixed}` : `${colorMode}(${chartColors.fixed})`;
          log(
            `[WidgetRender] rendered by ${modelRef} in ${Date.now() - startedAt}ms `
            + `(${code.length} chars, snapped ${snapped} connector endpoints, text fixed ${normalized.fixed}, flow rows compacted ${rowCompact.fixed}, bar scale fixed ${barScale.fixed}, dual axis fixed ${dualAxis.fixed}, line axis fixed ${lineAxis.fixed}, data lines straightened ${straightened.fixed}, chart colors fixed ${colorLog}, line labels added ${lineLabels.fixed}, arc stroke fixed ${arcStroke.fixed}, thinking=${thinkingForAttempt}, `
            + `${describeGeometry(code)}${repair ? `, repaired severe ${repair.before}->${repair.after}` : ''}).`,
          );
          return { action: 'replace', widgetCode: code, model: modelRef };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failures.push(`${modelRef}: ${message}`);
          log(`[WidgetRender] ${modelRef} failed after ${Date.now() - startedAt}ms: ${message}`);
          if (!(thinkingForAttempt && hitThinkingBudget(error, attemptSignal, signal))) break;
          // 结构图关思考画出来的连线常常是错的（2026-11-26 诊断包 fef1484c：登录图三版全是关
          // 思考画的，菱形缺入边、「是」写在菱形里）。不在同模型上关思考重来，交给下一个候选
          // 模型开着思考画；已经是最后一个候选时，才退而求其次关思考重画，总比不出图好。
          if (structureChart && modelRef !== chain[chain.length - 1]) {
            log(`[WidgetRender] ${modelRef} 思考预算耗尽，结构图不关思考重画，换下一个模型。`);
            break;
          }
          thinkingForAttempt = false;
          log(`[WidgetRender] ${modelRef} 思考预算耗尽，同模型关思考重试。`);
        }
      }
    }
    return {
      action: 'block',
      reason: `图表生成失败（${failures.join('；')}）。请如实告诉用户这张图暂时没能生成，不要改用文字或代码代替。`,
    };
  }

  /**
   * 这一版数据图怎么上色：
   *   - `keep`：本轮用户点名改色，保留出图模型画的颜色；
   *   - `carry`：上一版同图型是用户定的配色，按 data-x 把上一版颜色带过来；
   *   - `unify`：其余情况按设计规范统一改色。
   */
  private resolveColorMode(colorRequested: boolean, previousDraft: WidgetDraft | null, code: string): ColorMode {
    if (colorRequested) return 'keep';
    if (previousDraft?.userColors && chartKindOf(previousDraft.code) === chartKindOf(code)) return 'carry';
    return 'unify';
  }

  private applyChartColors(mode: ColorMode, previousDraft: WidgetDraft | null, code: string) {
    if (mode === 'keep') return { code, fixed: 0 };
    if (mode === 'carry' && previousDraft) return carryOverChartColors(previousDraft.code, code);
    return fixWidgetChartColors(code);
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
  }): Promise<{ code: string; snapped: number; before: number; after: number } | null> {
    if (this.deps.repairSevereGeometry === false || options.signal?.aborted) return null;
    const before = severeIssuesOf(options.code);
    if (before.length === 0) return null;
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
        AbortSignal.timeout(this.deps.repairTimeoutMs ?? DEFAULT_REPAIR_TIMEOUT_MS),
      ]);
      const reply = await this.deps.generate({
        modelRef: options.modelRef, system: options.system, input, signal, thinking: false,
      });
      const extracted = extractWidgetCode(reply);
      if (!extracted) throw new Error('repair reply contained no svg/html code');
      const snappedResult = snapWidgetConnectors(extracted);
      const scaled = fixWidgetLineAxisScale(
        fixWidgetDualAxisScale(fixWidgetBarScale(compactWidgetFlowRows(normalizeWidgetText(snappedResult.code).code).code).code).code,
      ).code;
      const colored = options.recolor(straightenWidgetDataLines(scaled, options.allowSmooth ?? false).code);
      const code = fixWidgetArcStroke(fixWidgetLineLabels(colored).code).code;
      const snapped = snappedResult.snapped;
      const afterIssues = severeIssuesOf(code);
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
  }
}
