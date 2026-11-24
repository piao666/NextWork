import type { OpenClawPluginApi } from 'openclaw/plugin-sdk';

import { isLobsterAiDesktopSessionKey } from './sessionKey';

/**
 * show_widget 出图委派（2026-11-20）。
 *
 * 主模型（用户选的模型）调 `show_widget` 时，`widget_code` 只写「绘图说明书」；
 * 这里在工具执行前把说明书回调给 NextWork 主进程，由固定的出图模型
 * （deepseek-v4.1-flash-1017，同一张图连续两次不满改 deepseek-v4-pro-0813，
 * 都失败回落本轮原模型）生成 SVG/HTML，再改写 `widget_code` 交给 show_widget。
 * 选模型、计数、回落全在主进程（src/main/widgetRenderService.ts），插件只做转发。
 *
 * 失败策略：
 *  - 主进程判定「已经是完整代码」→ 原样放行；
 *  - 所有模型都失败 → block，附原因，主模型会如实告诉用户；
 *  - 回调本身不可达（bridge 未就绪等）→ 放行原参数，不因委派链路故障拖垮整轮。
 */

const PLUGIN_ID = 'nextwork-widget-renderer';
const SHOW_WIDGET_TOOL = 'show_widget';
const DEFAULT_TIMEOUT_MS = 660_000;
/** hook 超时比 HTTP 超时多留余量，避免 hook runner 先掐断。 */
const HOOK_TIMEOUT_SLACK_MS = 10_000;

type PluginConfig = {
  callbackUrl: string;
  secret: string;
  requestTimeoutMs: number;
};

type RenderResponse =
  | { action: 'replace'; widgetCode: string; model?: string }
  | { action: 'passthrough' }
  | { action: 'block'; reason: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const parsePluginConfig = (value: unknown): PluginConfig => {
  const raw = isRecord(value) ? value : {};
  return {
    callbackUrl: typeof raw.callbackUrl === 'string' ? raw.callbackUrl.trim() : '',
    secret: typeof raw.secret === 'string' ? raw.secret.trim() : '',
    requestTimeoutMs: typeof raw.requestTimeoutMs === 'number' && raw.requestTimeoutMs >= 1000
      ? raw.requestTimeoutMs
      : DEFAULT_TIMEOUT_MS,
  };
};

const isTrustedLoopbackCallback = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  } catch {
    return false;
  }
};

const parseRenderResponse = (value: unknown): RenderResponse | null => {
  if (!isRecord(value)) return null;
  if (value.action === 'replace' && typeof value.widgetCode === 'string' && value.widgetCode.trim()) {
    return {
      action: 'replace',
      widgetCode: value.widgetCode,
      model: typeof value.model === 'string' ? value.model : undefined,
    };
  }
  if (value.action === 'passthrough') return { action: 'passthrough' };
  if (value.action === 'block') {
    return { action: 'block', reason: typeof value.reason === 'string' ? value.reason : 'widget rendering failed' };
  }
  return null;
};

async function callRenderBridge(
  config: PluginConfig,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<RenderResponse | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetch(config.callbackUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mcp-bridge-secret': config.secret,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return parseRenderResponse(await response.json());
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

const plugin = {
  id: PLUGIN_ID,
  name: 'NextWork Widget Renderer',
  description: 'Delegates show_widget drawing to a dedicated widget model through the NextWork desktop bridge.',
  register(api: OpenClawPluginApi) {
    const config = parsePluginConfig(api.pluginConfig);
    if (!config.secret || !isTrustedLoopbackCallback(config.callbackUrl)) {
      api.logger.warn(`[${PLUGIN_ID}] disabled: bridge callback or secret is missing.`);
      return;
    }

    api.on('before_tool_call', async (event, ctx) => {
      if (event.toolName !== SHOW_WIDGET_TOOL) return undefined;
      if (!isLobsterAiDesktopSessionKey(ctx.sessionKey)) return undefined;
      const params = isRecord(event.params) ? event.params : {};
      const widgetCode = typeof params.widget_code === 'string' ? params.widget_code : '';
      const kind = typeof params.kind === 'string' ? params.kind : 'html';
      if (!widgetCode.trim() || kind !== 'html') return undefined;

      let result: RenderResponse | null = null;
      try {
        result = await callRenderBridge(config, {
          sessionKey: ctx.sessionKey,
          runId: ctx.runId ?? event.runId ?? '',
          toolCallId: ctx.toolCallId ?? event.toolCallId ?? '',
          title: typeof params.title === 'string' ? params.title : '',
          widgetCode,
        }, ctx.abortSignal);
      } catch (error) {
        api.logger.warn(`[${PLUGIN_ID}] render bridge failed, passing through: ${String(error)}`);
        return undefined;
      }
      if (!result || result.action === 'passthrough') return undefined;
      if (result.action === 'block') {
        return { block: true, blockReason: result.reason };
      }
      return { params: { ...params, widget_code: result.widgetCode } };
    }, {
      // before_tool_call 默认 15s 超时且 fail-closed（超时 = 拦下工具），出图要
      // 10–60s，必须显式放宽到 HTTP 超时之上。
      timeoutMs: config.requestTimeoutMs + HOOK_TIMEOUT_SLACK_MS,
      matcher: [SHOW_WIDGET_TOOL],
    });

    api.logger.info(`[${PLUGIN_ID}] registered show_widget render delegation.`);
  },
};

export default plugin;
