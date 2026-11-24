/**
 * Widget 出图服务（主进程侧）：接 `nextwork-widget-renderer` 插件的回调，按
 * widgetRenderRouting 的规则挑模型、生成 widget 代码。设计背景见
 * widgetRenderRouting.ts 文件头。
 *
 * 依赖全部注入（模型调用、会话解析、本轮原模型），本文件不碰 electron，方便单测。
 */

import { validateSvgGeometry } from './canvasGeometryValidator';
import { snapWidgetConnectors } from './widgetConnectorSnap';
import {
  extractWidgetCode,
  parseWidgetInput,
  resolveWidgetRenderModelChain,
  WIDGET_RENDER_PRO_THRESHOLD,
  WidgetDissatisfactionTracker,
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
  /** 单个模型的生成超时。 */
  attemptTimeoutMs?: number;
  /**
   * 开思考那一轮的超时（不传 = 同 attemptTimeoutMs）。思考把预算烧光时不会提前告知
   * （非流式请求），只能靠超时止损；到点后同模型关思考重试。
   */
  thinkingAttemptTimeoutMs?: number;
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

const buildRenderInput = (
  title: string,
  brief: string,
  previousCode: string | null,
): string => [
  `# 图标题\n${title || '（未提供）'}`,
  `# 绘图说明书（由对话模型撰写，内容与文字以此为准）\n${brief}`,
  ...(previousCode
    ? [`# 上一版 widget 代码（本次是修改它：在它的基础上按说明书改，没要求改的部分保持不变）\n\`\`\`html\n${previousCode.slice(0, MAX_PREVIOUS_CODE_CHARS)}\n\`\`\``]
    : []),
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

export class WidgetRenderService {
  private readonly tracker: WidgetDissatisfactionTracker;
  private readonly lastCodeBySession = new Map<string, string>();

  constructor(private readonly deps: WidgetRenderServiceDeps) {
    this.tracker = deps.tracker ?? new WidgetDissatisfactionTracker();
  }

  async handle(request: WidgetRenderRequest, signal?: AbortSignal): Promise<WidgetRenderResponse> {
    const log = this.deps.log ?? (() => undefined);
    const parsed = parseWidgetInput(request.widgetCode ?? '');
    const session = this.deps.resolveSession(request.sessionKey);
    if (parsed.kind === 'code') {
      // 主模型自己写了完整代码：原样放行，记下来作为下次修改的底稿。
      if (session) this.lastCodeBySession.set(session.sessionId, request.widgetCode.trim());
      log(`[WidgetRender] passthrough: widget_code is already code (session=${session?.sessionId ?? 'unknown'}).`);
      return { action: 'passthrough' };
    }
    if (!parsed.brief) return { action: 'block', reason: 'widget_code 为空，请写绘图说明书后重试。' };

    const sessionId = session?.sessionId ?? `key:${request.sessionKey}`;
    const dissatisfiedCount = this.tracker.record(sessionId, session?.userMessageId ?? null, parsed);
    const fallback = session ? this.deps.getFallbackModel(session.sessionId) : null;
    const chain = resolveWidgetRenderModelChain(dissatisfiedCount, fallback);
    const previousCode = parsed.revision ? this.lastCodeBySession.get(sessionId) ?? null : null;
    const graphHint = [
      request.title?.trim() ?? '',
      parsed.kind === 'brief' ? parsed.brief : '',
    ].filter(Boolean).join('\n');
    const system = this.deps.getSystemPrompt(graphHint);
    const thinking = this.deps.shouldThink?.(graphHint) ?? true;
    const input = buildRenderInput(request.title?.trim() ?? '', parsed.brief, previousCode);
    log(
      `[WidgetRender] session=${sessionId} revision=${parsed.revision} dissatisfied=${parsed.dissatisfied} thinking=${thinking} `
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
          const repair = await this.repairSevereGeometry({
            modelRef, system, title: request.title?.trim() ?? '', brief: parsed.brief, code, signal, log,
          });
          if (repair) {
            code = repair.code;
            snapped += repair.snapped;
          }
          this.lastCodeBySession.set(sessionId, code);
          log(
            `[WidgetRender] rendered by ${modelRef} in ${Date.now() - startedAt}ms `
            + `(${code.length} chars, snapped ${snapped} connector endpoints, text fixed ${normalized.fixed}, thinking=${thinkingForAttempt}, `
            + `${describeGeometry(code)}${repair ? `, repaired severe ${repair.before}->${repair.after}` : ''}).`,
          );
          return { action: 'replace', widgetCode: code, model: modelRef };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failures.push(`${modelRef}: ${message}`);
          log(`[WidgetRender] ${modelRef} failed after ${Date.now() - startedAt}ms: ${message}`);
          if (!(thinkingForAttempt && hitThinkingBudget(error, attemptSignal, signal))) break;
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
  }): Promise<{ code: string; snapped: number; before: number; after: number } | null> {
    if (this.deps.repairSevereGeometry === false || options.signal?.aborted) return null;
    const before = severeIssuesOf(options.code);
    if (before.length === 0) return null;
    const startedAt = Date.now();
    try {
      const feedback = before.slice(0, MAX_REPAIR_ISSUES).map((issue, index) => `${index + 1}. ${issue.description}`);
      const input = buildRenderInput(
        options.title,
        [
          options.brief,
          '# 上一版的几何问题（必须逐条修正，其余部分保持不变）',
          ...feedback,
          '修正方法：直接采用上面每条给出的新坐标；带箭头连线的终点必须正好落在目标节点的边上。',
        ].join('\n'),
        options.code,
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
      const code = normalizeWidgetText(snappedResult.code).code;
      const snapped = snappedResult.snapped;
      const after = severeIssuesOf(code).length;
      if (after >= before.length) {
        options.log(`[WidgetRender] repair discarded in ${Date.now() - startedAt}ms: severe ${before.length}->${after}, 保留原图。`);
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
    this.lastCodeBySession.delete(sessionId);
  }
}
