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
} as const;

export type ParsedWidgetInput =
  | { kind: 'code' }
  | { kind: 'brief'; revision: boolean; dissatisfied: boolean; brief: string };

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
 */
export const looksLikeWidgetCode = (input: string): boolean => {
  const text = input.trim();
  if (!text.startsWith('<')) return false;
  return /^<(?:svg|!doctype|html|div|section|main|style|canvas)\b/i.test(text)
    || /<svg[\s>]/i.test(text.slice(0, 400));
};

export const parseWidgetInput = (input: string): ParsedWidgetInput => {
  if (looksLikeWidgetCode(input)) return { kind: 'code' };
  const brief = input.trim();
  return {
    kind: 'brief',
    revision: readMarker(brief, WidgetBriefMarker.Revision) === true,
    dissatisfied: readMarker(brief, WidgetBriefMarker.Dissatisfied) === true,
    brief,
  };
};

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
