import { net } from 'electron';
import http from 'http';

import { isLobsterAIQuotaExhaustedError } from '../../common/coworkErrorClassify';
import {
  AuthRefreshOutcome,
  AuthRefreshReason,
  type AuthRefreshReason as AuthRefreshReasonValue,
  type AuthTokenRefreshResult,
} from '../../shared/auth/constants';
import {
  KIMI_K3_AGENTIC_CAPABILITY,
  LOBSTERAI_CLIENT_CAPABILITIES_HEADER,
  LOBSTERAI_CLIENT_VERSION_HEADER,
} from '../../shared/providers/modelRuntimeProfiles';
import {
  listenWithLoopbackPortCandidates,
  LOOPBACK_FIXED_PORT_BASES,
  loopbackPortCandidates,
} from './loopbackFixedPort';

const PROXY_BIND_HOST = '127.0.0.1';
/**
 * 欠费证据的保鲜窗口。
 *
 * 30_000 原是照「一次瞬时抖动」定的，但**余额/额度不足是持续状态**：余额为 0 不会
 * 30 秒后自己恢复；而引擎从收到上游 403 到发出 chat.error 要过一整段请求超时，
 * 常常把 30 秒窗口耗光 —— 证据还没被读就过期，等于没记。
 * 2026-09-26 客户机实证：cron run 报 `failoverReason:"auth"` 的那次，上游 403 原文是
 * 「用户额度不足, 剩余额度: ¥0.000000」，证据没能活到判定时刻，于是被判成登录过期。
 * 放宽到 5 分钟。证据仍是「取出即清」（consume），只会作用于紧随其后的第一条错误。
 */
const RECENT_QUOTA_ERROR_TTL_MS = 300_000;
const GEMINI_FALLBACK_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';
const TRANSIENT_UPSTREAM_CONNECT_ERROR_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_NAME_NOT_RESOLVED',
  'UND_ERR_CONNECT_TIMEOUT',
]);
const CHROMIUM_CONNECT_ERROR_CODE_RE = /\b(ERR_(?:ADDRESS_UNREACHABLE|CONNECTION_REFUSED|CONNECTION_TIMED_OUT|NAME_NOT_RESOLVED))\b/i;

let proxyServer: http.Server | null = null;
let proxyPort: number | null = null;
let recentQuotaError: OpenClawTokenProxyQuotaError | null = null;
let proxyConfig: OpenClawTokenProxyConfig | null = null;
let proxyStopping = false;

// Injected dependencies
let tokenGetter: (() => { accessToken: string; refreshToken: string } | null) | null = null;
let tokenRefresher: (
  (reason: AuthRefreshReasonValue) => Promise<AuthTokenRefreshResult>
) | null = null;
let serverBaseUrlGetter: (() => string) | null = null;
let newapiConfigGetter: (() => { apiUrl: string; apiKey: string } | null) | null = null;
let clientVersionGetter: (() => string) | null = null;
let serverModelsGetter: (() => { modelId: string }[]) | null = null;

export type OpenClawTokenProxyConfig = {
  getAuthTokens: () => { accessToken: string; refreshToken: string } | null;
  refreshToken: (reason: AuthRefreshReasonValue) => Promise<AuthTokenRefreshResult>;
  getServerBaseUrl: () => string;
  getNewapiConfig?: () => { apiUrl: string; apiKey: string } | null;
  getClientVersion: () => string;
  /**
   * Known server-side model ids. Used to answer OpenClaw's cron preflight
   * `GET /v1/models` probe locally without forwarding to an upstream endpoint
   * that the LobsterAI server does not implement (the server exposes model
   * lists via `/api/models/available`, not the OpenAI-compatible `/v1/models`).
   * Returning any 200 here satisfies the preflight (it treats any HTTP
   * response as "endpoint alive"), so cron runs are no longer skipped.
   */
  getServerModels?: () => { modelId: string }[];
  onUnexpectedClose?: () => void;
};

type OpenClawTokenProxyQuotaError = {
  message: string;
  code?: string | number;
  capturedAt: number;
};

export function startOpenClawTokenProxy(config: OpenClawTokenProxyConfig): Promise<{ port: number }> {
  proxyStopping = false;
  proxyConfig = config;
  tokenGetter = config.getAuthTokens;
  tokenRefresher = config.refreshToken;
  serverBaseUrlGetter = config.getServerBaseUrl;
  newapiConfigGetter = config.getNewapiConfig || null;
  clientVersionGetter = config.getClientVersion;
  serverModelsGetter = config.getServerModels || null;

  return new Promise((resolve, reject) => {
    if (proxyServer) {
      if (proxyPort) {
        resolve({ port: proxyPort });
        return;
      }
      reject(new Error('Token proxy is starting'));
      return;
    }

    const server = http.createServer(handleRequest);

    server.on('close', () => {
      if (proxyServer === server) {
        proxyServer = null;
        proxyPort = null;
        const stoppedIntentionally = proxyStopping;
        proxyStopping = false;
        if (stoppedIntentionally) {
          console.log('[OpenClawTokenProxy] stopped');
          return;
        }
        console.warn('[OpenClawTokenProxy] stopped unexpectedly');
        queueMicrotask(() => proxyConfig?.onUnexpectedClose?.());
      }
    });

    // Fixed candidate ports keep the proxy port (and therefore the engine
    // config's lobsterai-server baseUrl) stable across restarts; random ports
    // made every boot look like a config change and re-triggered the engine's
    // full startup preflight. Busy candidates fall through to an OS-assigned
    // port — same behavior as the old listen(0).
    listenWithLoopbackPortCandidates(
      server,
      PROXY_BIND_HOST,
      loopbackPortCandidates(LOOPBACK_FIXED_PORT_BASES.openClawTokenProxy),
    ).then(
      (port) => {
        server.on('error', (err) => {
          console.error('[OpenClawTokenProxy] server error:', err);
        });
        proxyPort = port;
        proxyServer = server;
        console.log(`[OpenClawTokenProxy] started on ${PROXY_BIND_HOST}:${port}`);
        resolve({ port });
      },
      (err) => {
        reject(err);
      },
    );
  });
}

export function stopOpenClawTokenProxy(): void {
  if (proxyServer) {
    proxyStopping = true;
    proxyServer.close();
    recentQuotaError = null;
    newapiConfigGetter = null;
    clientVersionGetter = null;
    serverModelsGetter = null;
  }
}

export function getOpenClawTokenProxyPort(): number | null {
  return proxyServer?.listening ? proxyPort : null;
}

export function isOpenClawTokenProxyRunning(): boolean {
  return proxyServer?.listening === true && proxyPort !== null;
}

export async function restartOpenClawTokenProxy(): Promise<{ port: number }> {
  if (isOpenClawTokenProxyRunning() && proxyPort) {
    return { port: proxyPort };
  }
  if (!proxyConfig) {
    throw new Error('Token proxy has not been configured');
  }
  return startOpenClawTokenProxy(proxyConfig);
}

export function consumeRecentOpenClawTokenProxyQuotaError(
  now = Date.now(),
): OpenClawTokenProxyQuotaError | null {
  const error = recentQuotaError;
  recentQuotaError = null;
  if (!error) {
    return null;
  }
  if (now - error.capturedAt > RECENT_QUOTA_ERROR_TTL_MS) {
    return null;
  }
  return error;
}

function collectRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * LobsterAI Server 的上游 403 既可能是「access token 过期」，也可能是网关层直接拒绝，
 * 两种都值得先换一次 token 再试，所以这里把 403 与 401 一并视为刷新信号。
 *
 * 坑：与 coworkOpenAICompatProxy.ts 里的同名判断 shouldRefreshProxyToken **语义相反** ——
 * 那边对 LobsterAI Server 的 403 明确「不刷新」（只认 401），只有非 LobsterAI provider
 * 才认 403。两条 proxy 打的是同一批上游却对 403 判然相反，改这里之前先确认另一条的行为，
 * 否则会出现「一条在刷新、一条在干等」的错位。
 */
function shouldRefreshLobsterAIToken(status: number): boolean {
  return status === 401 || status === 403;
}

function isTemporaryAuthRefreshFailure(result: AuthTokenRefreshResult): boolean {
  return result.outcome === AuthRefreshOutcome.TransientFailure;
}

/**
 * 本地自造的 503 —— **不是上游返回的**。
 *
 * 上游那一步的结果是 403（见调用点的 `received ${status}` 日志），这里把「刷新也没成功」
 * 包装成 503 + Retry-After 交回引擎，语义是「稍后重试」。
 *
 * 排查时的坑：日志里会同时出现「上游 received 403」和「HTTP 503 Login verification is
 * temporarily unavailable」，很容易顺着 503 去查后端；后端从头到尾只回过 403，这个 503
 * 是代理层生成的。
 *
 * 它是否出现，取决于 authSessionManager 对刷新失败的定性：只有 TransientFailure 才走到
 * 这里。若上游 403 的同时刷新也 403（这对凭证确已作废），该分支就会永远成立 —— 引擎无限
 * 重试、界面永远停在「暂时不可用」，用户拿不到任何自救入口。定性逻辑与阈值见
 * authSessionManager.ts 的 REFRESH_REJECTION_TERMINAL_THRESHOLD。
 */
function writeTemporaryAuthRefreshFailure(res: http.ServerResponse): void {
  res.writeHead(503, {
    'Content-Type': 'application/json',
    'Retry-After': '1',
  });
  res.end(JSON.stringify({
    error: {
      message: 'Login verification is temporarily unavailable. Please retry.',
      type: 'service_unavailable',
      code: 'auth_refresh_temporarily_unavailable',
    },
  }));
}

function getTransportErrorCode(error: unknown): string | null {
  let current = error;
  const visited = new Set<unknown>();
  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current);
    const record = current as Record<string, unknown>;
    if (typeof record.code === 'string' && record.code.trim()) {
      return record.code.trim().toUpperCase();
    }
    if (typeof record.message === 'string') {
      const chromiumCode = record.message.match(CHROMIUM_CONNECT_ERROR_CODE_RE)?.[1];
      if (chromiumCode) return chromiumCode.toUpperCase();
    }
    current = record.cause;
  }
  return null;
}

function isTransientUpstreamConnectError(error: unknown): boolean {
  const code = getTransportErrorCode(error);
  return code !== null && TRANSIENT_UPSTREAM_CONNECT_ERROR_CODES.has(code);
}

async function retryTransientUpstreamRequest<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (!isTransientUpstreamConnectError(error)) throw error;
    console.warn(
      '[OpenClawTokenProxy] transient upstream connection failed; retrying once:',
      getTransportErrorCode(error),
    );
    return request();
  }
}

function isModelsProbeRequest(method: string | undefined, url: string | undefined): boolean {
  if (method !== 'GET') return false;
  const path = (url ?? '').split('?')[0].replace(/\/+$/, '');
  return path === '/v1/models' || path === '/models';
}

function buildModelsProbeBody(models: { modelId: string }[]): string {
  const data = models.map(model => ({
    id: model.modelId,
    object: 'model',
    created: 0,
    owned_by: 'lobsterai-server',
  }));
  return JSON.stringify({ object: 'list', data });
}

function writeModelsProbeResponse(res: http.ServerResponse): void {
  const models = serverModelsGetter?.() ?? [];
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(buildModelsProbeBody(models));
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  try {
    // Short-circuit OpenClaw's cron preflight `GET /v1/models` probe.
    // The LobsterAI server does not implement the OpenAI-compatible
    // `/api/proxy/v1/models` endpoint (model lists live at
    // `/api/models/available`), so forwarding this probe upstream hangs past
    // the preflight's 2.5s timeout and causes cron runs to be skipped.
    // Any HTTP response satisfies the preflight, so answer locally.
    if (isModelsProbeRequest(req.method, req.url)) {
      writeModelsProbeResponse(res);
      return;
    }
    const tokens = tokenGetter?.();
    const serverBaseUrl = serverBaseUrlGetter?.();

    if (!tokens?.accessToken || !serverBaseUrl) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No auth tokens available' }));
      return;
    }

    const body = await collectRequestBody(req);
    const upstreamBody = shouldHydrateGeminiChatCompletionsBody(req.url)
      ? hydrateGeminiChatCompletionsBody(body)
      : body;

    // 检查是否配置了 NewAPI
    const newapiConfig = newapiConfigGetter?.();
    const isNewAPI = newapiConfig?.apiUrl && newapiConfig?.apiKey;

    let upstreamUrl: string;
    let apiKey: string;

    if (isNewAPI) {
      // NewAPI 模式: 直接使用 NewAPI 的 URL,不添加 /api/proxy 前缀
      upstreamUrl = `${newapiConfig.apiUrl}${req.url || '/'}`;
      apiKey = newapiConfig.apiKey;
      console.log('[OpenClawTokenProxy] Using NewAPI mode:', upstreamUrl);
    } else {
      // LobsterAI Server 模式: 添加 /api/proxy 前缀
      const upstreamPath = `/api/proxy${req.url || '/'}`;
      upstreamUrl = `${serverBaseUrl}${upstreamPath}`;
      apiKey = tokens.accessToken;
      console.log('[OpenClawTokenProxy] Using LobsterAI Server mode:', upstreamUrl);
    }

    const clientVersion = clientVersionGetter?.() ?? '';
    let requestBody = upstreamBody;
    let result = await forwardRequestWithTransientRetry(
      upstreamUrl,
      req.method || 'POST',
      apiKey,
      requestBody,
      req.headers,
      clientVersion,
    );

    if (isNewAPI && result.status === 400 && !result.isStream && Buffer.isBuffer(result.body)) {
      const firstErrorMessage = extractErrorMessageFromBody(result.body);
      const thinkingBudgetFixResult = fixThinkingBudgetConstraintInBuffer(requestBody, firstErrorMessage);
      if (thinkingBudgetFixResult.changed) {
        requestBody = thinkingBudgetFixResult.body;
        result = await forwardRequestWithTransientRetry(
          upstreamUrl,
          req.method || 'POST',
          apiKey,
          requestBody,
          req.headers,
          clientVersion,
        );
        console.info(
          '[OpenClawTokenProxy] Retried request after fixing thinking budget constraint'
          + ` (thinking_budget=${thinkingBudgetFixResult.adjustedThinkingBudget ?? 'unchanged'}`
          + `, max_completion_tokens=${thinkingBudgetFixResult.adjustedMaxCompletionTokens ?? 'unchanged'})`,
        );
      }
    }

    // 只在 LobsterAI Server 模式下尝试刷新 token (NewAPI 使用固定 API Key)
    //
    // 401/403 走两段式补救，顺序别调换：
    //   ① 先用 tokenGetter 的最新 accessToken 原样重试一次 —— 廉价路径。同机多实例共用
    //      同一账号时，另一个实例可能刚换过凭证，本地这份还没更新（不透明 token，无法
    //      自查有效期），直接重试往往就好了。
    //   ② 仍然被拒才真正打 /api/auth/refresh，拿到新 token 再试。
    // ②之后仍无 accessToken 时，回给引擎的响应由 refreshResult 的定性决定：瞬态 → 503
    // （见 writeTemporaryAuthRefreshFailure），终态 → 落到下面 pipeResponse 把上游 403 原样透出。
    if (!isNewAPI && shouldRefreshLobsterAIToken(result.status) && tokenRefresher) {
      const latestAccessToken = tokenGetter?.()?.accessToken;
      if (latestAccessToken && latestAccessToken !== tokens.accessToken) {
        result = await forwardRequestWithTransientRetry(
          upstreamUrl,
          req.method || 'POST',
          latestAccessToken,
          requestBody,
          req.headers,
          clientVersion,
        );
        if (!shouldRefreshLobsterAIToken(result.status)) {
          pipeResponse(result, res);
          return;
        }
      }

      console.log(`[OpenClawTokenProxy] received ${result.status}, attempting token refresh`);
      const refreshResult = await tokenRefresher(AuthRefreshReason.OpenClawProxy);
      if (refreshResult.accessToken) {
        const retryResult = await forwardRequestWithTransientRetry(
          upstreamUrl,
          req.method || 'POST',
          refreshResult.accessToken,
          requestBody,
          req.headers,
          clientVersion,
        );
        pipeResponse(retryResult, res);
        return;
      }
      if (isTemporaryAuthRefreshFailure(refreshResult)) {
        writeTemporaryAuthRefreshFailure(res);
        return;
      }
    }

    pipeResponse(result, res);
  } catch (err) {
    console.error('[OpenClawTokenProxy] request handling error:', err);
    if (!res.headersSent) {
      const errorCode = getTransportErrorCode(err);
      const isTransient = isTransientUpstreamConnectError(err);
      res.writeHead(isTransient ? 503 : 502, {
        'Content-Type': 'application/json',
        ...(isTransient ? { 'Retry-After': '1' } : {}),
      });
      res.end(JSON.stringify({
        error: {
          message: 'Token proxy upstream error',
          type: 'upstream_transport_error',
          ...(errorCode ? { code: errorCode } : {}),
          retryable: isTransient,
        },
      }));
    }
  }
}

type UpstreamResult = {
  status: number;
  headers: Record<string, string>;
  body: NodeJS.ReadableStream | Buffer;
  isStream: boolean;
};

type ParsedProxySSEPacket = {
  event: string;
  payload: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function toOptionalRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function isGeminiModel(model: unknown): boolean {
  return typeof model === 'string' && model.toLowerCase().includes('gemini');
}

function shouldHydrateGeminiChatCompletionsBody(url?: string): boolean {
  const path = url?.split('?')[0] ?? '';
  return path.endsWith('/chat/completions');
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getGoogleThoughtSignatureFromExtraContent(extraContent: unknown): string | null {
  const extraContentObj = toOptionalRecord(extraContent);
  const googleObj = toOptionalRecord(extraContentObj?.google);
  return toNonEmptyString(googleObj?.thought_signature);
}

function getGeminiThoughtSignature(toolCallObj: Record<string, unknown>): string | null {
  const functionObj = toOptionalRecord(toolCallObj.function);
  return getGoogleThoughtSignatureFromExtraContent(toolCallObj.extra_content)
    ?? getGoogleThoughtSignatureFromExtraContent(functionObj?.extra_content)
    ?? toNonEmptyString(functionObj?.thought_signature);
}

function withGoogleThoughtSignature(extraContent: unknown, signature: string): Record<string, unknown> {
  const extraContentObj = toOptionalRecord(extraContent);
  const nextExtraContent = extraContentObj ? { ...extraContentObj } : {};
  const googleObj = toOptionalRecord(nextExtraContent.google);
  nextExtraContent.google = {
    ...(googleObj ?? {}),
    thought_signature: signature,
  };
  return nextExtraContent;
}

function ensureGeminiToolCallThoughtSignature(toolCallObj: Record<string, unknown>): boolean {
  const functionObj = toOptionalRecord(toolCallObj.function);
  const signature = getGeminiThoughtSignature(toolCallObj)
    ?? GEMINI_FALLBACK_THOUGHT_SIGNATURE;
  let changed = false;

  if (getGoogleThoughtSignatureFromExtraContent(toolCallObj.extra_content) !== signature) {
    toolCallObj.extra_content = withGoogleThoughtSignature(toolCallObj.extra_content, signature);
    changed = true;
  }

  if (functionObj) {
    if (getGoogleThoughtSignatureFromExtraContent(functionObj.extra_content) !== signature) {
      functionObj.extra_content = withGoogleThoughtSignature(functionObj.extra_content, signature);
      changed = true;
    }

    if (functionObj.thought_signature !== signature) {
      functionObj.thought_signature = signature;
      changed = true;
    }
  }

  return changed;
}

function hydrateGeminiToolCallThoughtSignatures(body: unknown): boolean {
  const bodyObj = toOptionalRecord(body);
  if (!bodyObj || !isGeminiModel(bodyObj.model)) {
    return false;
  }

  let changed = false;
  for (const message of toArray(bodyObj.messages)) {
    const messageObj = toOptionalRecord(message);
    if (!messageObj) {
      continue;
    }

    for (const toolCall of toArray(messageObj.tool_calls)) {
      const toolCallObj = toOptionalRecord(toolCall);
      if (!toolCallObj) {
        continue;
      }

      changed = ensureGeminiToolCallThoughtSignature(toolCallObj) || changed;
    }
  }

  return changed;
}

function hydrateGeminiChatCompletionsBody(body: Buffer): Buffer {
  if (body.length === 0) {
    return body;
  }

  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    if (!hydrateGeminiToolCallThoughtSignatures(parsed)) {
      return body;
    }
    return Buffer.from(JSON.stringify(parsed));
  } catch {
    return body;
  }
}

function extractErrorMessageFromBody(body: Buffer): string {
  if (body.length === 0) {
    return '';
  }

  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    if (isRecord(parsed)) {
      return getErrorMessage(parsed);
    }
  } catch {
    // ignore parse failures and fall back to raw body text
  }

  return body.toString('utf8');
}

function fixThinkingBudgetConstraintInBuffer(
  body: Buffer,
  errorMessage: string,
): { changed: boolean; body: Buffer; adjustedThinkingBudget?: number; adjustedMaxCompletionTokens?: number } {
  const normalized = errorMessage.toLowerCase();
  if (
    !normalized.includes('max_completion_tokens')
    || !normalized.includes('thinking_budget')
    || !normalized.includes('must be greater than')
  ) {
    return { changed: false, body };
  }

  if (body.length === 0) {
    return { changed: false, body };
  }

  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    if (!isRecord(parsed)) {
      return { changed: false, body };
    }

    const maxCompletionTokensRaw = parsed.max_completion_tokens;
    const maxTokensRaw = parsed.max_tokens;
    const thinkingBudgetRaw = parsed.thinking_budget;
    const maxCompletionTokens = typeof maxCompletionTokensRaw === 'number'
      ? maxCompletionTokensRaw
      : typeof maxTokensRaw === 'number'
        ? maxTokensRaw
        : null;
    const thinkingBudget = typeof thinkingBudgetRaw === 'number' ? thinkingBudgetRaw : null;

    if (
      maxCompletionTokens === null
      || !Number.isFinite(maxCompletionTokens)
      || thinkingBudget === null
      || !Number.isFinite(thinkingBudget)
    ) {
      return { changed: false, body };
    }

    const normalizedMaxCompletionTokens = Math.max(1, Math.floor(maxCompletionTokens));
    const normalizedThinkingBudget = Math.max(0, Math.floor(thinkingBudget));

    if (normalizedMaxCompletionTokens > normalizedThinkingBudget) {
      return { changed: false, body };
    }

    if (normalizedMaxCompletionTokens > 1) {
      const nextThinkingBudget = normalizedMaxCompletionTokens - 1;
      parsed.thinking_budget = nextThinkingBudget;
      return {
        changed: true,
        body: Buffer.from(JSON.stringify(parsed)),
        adjustedThinkingBudget: nextThinkingBudget,
      };
    }

    const nextMaxCompletionTokens = normalizedThinkingBudget + 1;
    parsed.max_completion_tokens = nextMaxCompletionTokens;
    if ('max_tokens' in parsed) {
      delete parsed.max_tokens;
    }
    return {
      changed: true,
      body: Buffer.from(JSON.stringify(parsed)),
      adjustedMaxCompletionTokens: nextMaxCompletionTokens,
    };
  } catch {
    return { changed: false, body };
  }
}

function getErrorMessage(value: Record<string, unknown>): string {
  const nestedError = value.error;
  if (isRecord(nestedError) && typeof nestedError.message === 'string') {
    return nestedError.message;
  }
  if (typeof value.message === 'string') {
    return value.message;
  }
  return '';
}

function getErrorCode(value: Record<string, unknown>): string | number | undefined {
  const nestedError = value.error;
  if (
    isRecord(nestedError)
    && (typeof nestedError.code === 'string' || typeof nestedError.code === 'number')
  ) {
    return nestedError.code;
  }
  if (typeof value.code === 'string' || typeof value.code === 'number') {
    return value.code;
  }
  return undefined;
}

function parseProxySSEPacket(packet: string): ParsedProxySSEPacket {
  const lines = packet.split(/\r?\n/);
  const dataLines: string[] = [];
  let event = '';

  for (const line of lines) {
    if (line.startsWith('event:')) {
      event = line.slice(6).trimStart();
      continue;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  return {
    event,
    payload: dataLines.join('\n'),
  };
}

const ProxySSETerminalKind = {
  Done: 'done',
  FinishReason: 'finish_reason',
  MessageStop: 'message_stop',
  Error: 'error',
} as const;
type ProxySSETerminalKindValue =
  typeof ProxySSETerminalKind[keyof typeof ProxySSETerminalKind];

const PROXY_SSE_TERMINAL_KIND_PRIORITY: Record<ProxySSETerminalKindValue, number> = {
  [ProxySSETerminalKind.FinishReason]: 1,
  [ProxySSETerminalKind.MessageStop]: 2,
  [ProxySSETerminalKind.Done]: 3,
  [ProxySSETerminalKind.Error]: 4,
};

// Tracks SSE completion without logging individual chunks. Upstream connection
// resets can surface as a clean 'end' with no terminal packet, which downstream
// OpenClaw would otherwise treat as a completed turn.
type ProxySSEStreamScanState = {
  sawTerminalPacket: boolean;
  terminalKind: ProxySSETerminalKindValue | null;
  eventCount: number;
  startedAt: number;
  downstreamClosedAt: number | null;
  upstreamSettled: boolean;
};

function createProxySSEStreamScanState(now = Date.now()): ProxySSEStreamScanState {
  return {
    sawTerminalPacket: false,
    terminalKind: null,
    eventCount: 0,
    startedAt: now,
    downstreamClosedAt: null,
    upstreamSettled: false,
  };
}

function classifyTerminalProxySSEPacket(
  packet: ParsedProxySSEPacket,
): ProxySSETerminalKindValue | null {
  const { event, payload } = packet;
  if (!payload) {
    return null;
  }
  if (event === 'error') {
    return ProxySSETerminalKind.Error;
  }
  if (payload === '[DONE]') {
    return ProxySSETerminalKind.Done;
  }
  // Explicit upstream error payloads must pass through untouched so the client
  // receives the error details instead of a connection reset.
  if (event === 'message_stop') {
    return ProxySSETerminalKind.MessageStop;
  }

  try {
    const parsed = JSON.parse(payload) as unknown;
    if (!isRecord(parsed)) {
      return null;
    }
    if (parsed.type === 'error' || parsed.error != null) {
      return ProxySSETerminalKind.Error;
    }
    if (parsed.type === 'message_stop') {
      return ProxySSETerminalKind.MessageStop;
    }
    for (const choice of toArray(parsed.choices)) {
      if (isRecord(choice) && choice.finish_reason != null && choice.finish_reason !== '') {
        return ProxySSETerminalKind.FinishReason;
      }
    }
  } catch {
    return null;
  }

  return null;
}

function isTerminalProxySSEPacket(packet: ParsedProxySSEPacket): boolean {
  return classifyTerminalProxySSEPacket(packet) !== null;
}

function recordProxySSETerminalKind(
  scanState: ProxySSEStreamScanState,
  terminalKind: ProxySSETerminalKindValue,
): void {
  scanState.sawTerminalPacket = true;
  if (
    scanState.terminalKind === null
    || PROXY_SSE_TERMINAL_KIND_PRIORITY[terminalKind]
      > PROXY_SSE_TERMINAL_KIND_PRIORITY[scanState.terminalKind]
  ) {
    scanState.terminalKind = terminalKind;
  }
}

function findSSEPacketBoundary(buffer: string): { index: number; separatorLength: number } | null {
  const match = /\r?\n\r?\n/.exec(buffer);
  if (!match || typeof match.index !== 'number') {
    return null;
  }
  return {
    index: match.index,
    separatorLength: match[0].length,
  };
}

function extractQuotaErrorFromProxyErrorPayload(
  payload: string,
  event = '',
): Omit<OpenClawTokenProxyQuotaError, 'capturedAt'> | null {
  if (!payload || payload === '[DONE]') {
    return null;
  }

  try {
    const parsed = JSON.parse(payload) as unknown;
    if (!isRecord(parsed)) {
      return null;
    }

    const message = getErrorMessage(parsed);
    const code = getErrorCode(parsed);
    const isErrorPayload = event === 'error' || parsed.type === 'error' || parsed.error != null;
    const searchable = `${message} ${code ?? ''} ${payload}`;
    if (isErrorPayload && isLobsterAIQuotaExhaustedError(searchable)) {
      return {
        message: message || payload,
        ...(code !== undefined ? { code } : {}),
      };
    }
  } catch {
    if (event === 'error' && isLobsterAIQuotaExhaustedError(payload)) {
      return { message: payload };
    }
  }

  return null;
}

function extractQuotaErrorFromProxySSEPacket(
  packet: string,
): Omit<OpenClawTokenProxyQuotaError, 'capturedAt'> | null {
  const parsed = parseProxySSEPacket(packet);
  return extractQuotaErrorFromProxyErrorPayload(parsed.payload, parsed.event);
}

function rememberQuotaError(error: Omit<OpenClawTokenProxyQuotaError, 'capturedAt'>, now = Date.now()): void {
  recentQuotaError = {
    ...error,
    capturedAt: now,
  };
}

function inspectProxySSEPacket(
  packet: string,
  now: number,
  scanState?: ProxySSEStreamScanState,
): void {
  const parsed = parseProxySSEPacket(packet);
  const quotaError = extractQuotaErrorFromProxyErrorPayload(parsed.payload, parsed.event);
  if (quotaError) {
    rememberQuotaError(quotaError, now);
  }
  if (!scanState) {
    return;
  }

  if (parsed.event || parsed.payload) {
    scanState.eventCount += 1;
  }
  const terminalKind = classifyTerminalProxySSEPacket(parsed);
  if (terminalKind) {
    recordProxySSETerminalKind(scanState, terminalKind);
  }
}

function scanProxySSEBufferForQuotaError(
  buffer: string,
  now = Date.now(),
  scanState?: ProxySSEStreamScanState,
): string {
  let remaining = buffer;
  let boundary = findSSEPacketBoundary(remaining);

  while (boundary) {
    const packet = remaining.slice(0, boundary.index);
    remaining = remaining.slice(boundary.index + boundary.separatorLength);

    inspectProxySSEPacket(packet, now, scanState);

    boundary = findSSEPacketBoundary(remaining);
  }

  return remaining;
}

function flushProxySSEBufferForQuotaError(
  buffer: string,
  now = Date.now(),
  scanState?: ProxySSEStreamScanState,
): void {
  const remaining = scanProxySSEBufferForQuotaError(buffer, now, scanState);
  if (!remaining.trim()) {
    return;
  }
  inspectProxySSEPacket(remaining, now, scanState);
}

function scanProxyBodyForQuotaError(body: Buffer, now = Date.now()): void {
  const text = body.toString('utf8');
  const quotaError = extractQuotaErrorFromProxyErrorPayload(text);
  if (quotaError) {
    rememberQuotaError(quotaError, now);
  }
}

async function forwardRequest(
  url: string,
  method: string,
  accessToken: string,
  body: Buffer,
  incomingHeaders: http.IncomingHttpHeaders,
  clientVersion: string,
): Promise<UpstreamResult> {
  const headers = buildUpstreamRequestHeaders(
    accessToken,
    incomingHeaders,
    clientVersion,
  );

  const resp = await net.fetch(url, {
    method,
    headers,
    body: body.length > 0 ? new Uint8Array(body) : undefined,
  });

  const contentType = resp.headers.get('content-type') || '';
  const isStream = contentType.includes('text/event-stream');

  const responseHeaders: Record<string, string> = {};
  resp.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });

  if (isStream && resp.body) {
    return {
      status: resp.status,
      headers: responseHeaders,
      body: resp.body as unknown as NodeJS.ReadableStream,
      isStream: true,
    };
  }

  const respBuffer = Buffer.from(await resp.arrayBuffer());
  return {
    status: resp.status,
    headers: responseHeaders,
    body: respBuffer,
    isStream: false,
  };
}

async function forwardRequestWithTransientRetry(
  url: string,
  method: string,
  accessToken: string,
  body: Buffer,
  incomingHeaders: http.IncomingHttpHeaders,
  clientVersion: string,
): Promise<UpstreamResult> {
  return retryTransientUpstreamRequest(() => forwardRequest(
    url,
    method,
    accessToken,
    body,
    incomingHeaders,
    clientVersion,
  ));
}

function buildUpstreamRequestHeaders(
  accessToken: string,
  incomingHeaders: http.IncomingHttpHeaders,
  clientVersion: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Authorization': `Bearer ${accessToken}`,
    'Content-Type': incomingHeaders['content-type'] || 'application/json',
    [LOBSTERAI_CLIENT_CAPABILITIES_HEADER]: KIMI_K3_AGENTIC_CAPABILITY,
    [LOBSTERAI_CLIENT_VERSION_HEADER]: clientVersion,
  };

  // Forward accept header for SSE streaming
  if (incomingHeaders.accept) {
    headers['Accept'] = incomingHeaders.accept;
  }

  return headers;
}

function pipeResponse(result: UpstreamResult, res: http.ServerResponse): void {
  res.writeHead(result.status, result.headers);

  if (result.isStream) {
    pipeStreamingResponseWithQuotaScan(result.body, res);
  } else if (Buffer.isBuffer(result.body)) {
    scanProxyBodyForQuotaError(result.body);
    res.end(result.body);
  } else {
    pipeWebReadableResponseWithQuotaScan(result.body as unknown as ReadableStream<Uint8Array>, res);
  }
}

function isNodeReadableStream(body: unknown): body is NodeJS.ReadableStream {
  return Boolean(
    body
    && typeof body === 'object'
    && typeof (body as NodeJS.ReadableStream).on === 'function',
  );
}

function pipeStreamingResponseWithQuotaScan(
  body: NodeJS.ReadableStream | Buffer,
  res: http.ServerResponse,
): void {
  if (Buffer.isBuffer(body)) {
    scanProxyBodyForQuotaError(body);
    res.end(body);
    return;
  }

  // SSE responses must end with a terminal packet ([DONE], finish_reason, or an
  // error payload). Anything else is a truncated stream and must not be
  // presented to the client as a cleanly completed response.
  const scanState = createProxySSEStreamScanState();

  if (isNodeReadableStream(body)) {
    pipeNodeReadableResponseWithQuotaScan(body, res, scanState);
    return;
  }

  pipeWebReadableResponseWithQuotaScan(body as unknown as ReadableStream<Uint8Array>, res, scanState);
}

// Destroying the response mid-stream aborts the chunked encoding, so the
// client observes a network error instead of a clean end and can retry or
// surface the failure. res.destroy() must stay argument-less: passing an error
// would re-emit it on the response with no listener attached.
function abortProxyResponse(res: http.ServerResponse): void {
  if (res.destroyed) {
    return;
  }
  res.destroy();
}

function formatProxySSEOutcome(
  outcome: string,
  scanState: ProxySSEStreamScanState,
  now = Date.now(),
): string {
  const durationMs = Math.max(0, now - scanState.startedAt);
  const downstreamClosedAfterMs = scanState.downstreamClosedAt === null
    ? 'none'
    : Math.max(0, scanState.downstreamClosedAt - scanState.startedAt);
  return `[OpenClawTokenProxy] upstream SSE outcome=${outcome}`
    + ` terminal=${scanState.terminalKind ?? 'none'}`
    + ` events=${scanState.eventCount}`
    + ` durationMs=${durationMs}`
    + ` downstreamClosedAfterMs=${downstreamClosedAfterMs}`;
}

function observeProxyResponseClose(
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
): void {
  if (!scanState) {
    return;
  }
  res.on('close', () => {
    if (!scanState.upstreamSettled && scanState.downstreamClosedAt === null) {
      scanState.downstreamClosedAt = Date.now();
    }
  });
}

function writeProxyResponseChunk(
  res: http.ServerResponse,
  chunk: Buffer | Uint8Array,
): void {
  if (!res.destroyed && !res.writableEnded) {
    res.write(chunk);
  }
}

function endProxyResponseAfterScan(
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
): void {
  if (scanState) {
    scanState.upstreamSettled = true;
  }
  if (scanState && scanState.downstreamClosedAt !== null) {
    if (scanState.terminalKind === ProxySSETerminalKind.Error) {
      console.error(formatProxySSEOutcome('late_error_after_downstream_close', scanState));
    } else if (scanState.sawTerminalPacket) {
      console.warn(formatProxySSEOutcome('late_completion_after_downstream_close', scanState));
    } else {
      console.error(formatProxySSEOutcome('incomplete_end_after_downstream_close', scanState));
    }
    return;
  }
  if (scanState && !scanState.sawTerminalPacket) {
    console.error(formatProxySSEOutcome('unexpected_eof', scanState));
    abortProxyResponse(res);
    return;
  }
  if (!res.destroyed && !res.writableEnded) {
    res.end();
  }
}

function abortProxyResponseAfterReadError(
  res: http.ServerResponse,
  error: unknown,
  scanState?: ProxySSEStreamScanState,
): void {
  if (scanState) {
    scanState.upstreamSettled = true;
    const outcome = scanState.downstreamClosedAt === null
      ? 'transport_error'
      : 'transport_error_after_downstream_close';
    console.error(formatProxySSEOutcome(outcome, scanState), error);
  } else {
    console.error('[OpenClawTokenProxy] upstream stream read error', error);
  }
  abortProxyResponse(res);
}

function pipeNodeReadableResponseWithQuotaScan(
  stream: NodeJS.ReadableStream,
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
): void {
  const decoder = new TextDecoder();
  let sseBuffer = '';

  observeProxyResponseClose(res, scanState);
  res.on('error', (err) => {
    console.debug('[OpenClawTokenProxy] response write error:', err);
  });

  stream.on('data', (chunk: Buffer | Uint8Array | string) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    sseBuffer = scanProxySSEBufferForQuotaError(
      sseBuffer + decoder.decode(buffer, { stream: true }),
      Date.now(),
      scanState,
    );
    writeProxyResponseChunk(res, buffer);
  });

  stream.on('end', () => {
    const tail = decoder.decode();
    flushProxySSEBufferForQuotaError(sseBuffer + tail, Date.now(), scanState);
    endProxyResponseAfterScan(res, scanState);
  });

  stream.on('error', (err) => {
    flushProxySSEBufferForQuotaError(sseBuffer + decoder.decode(), Date.now(), scanState);
    abortProxyResponseAfterReadError(res, err, scanState);
  });
}

function pipeWebReadableResponseWithQuotaScan(
  webStream: ReadableStream<Uint8Array>,
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
): void {
  const reader = webStream.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';

  observeProxyResponseClose(res, scanState);
  res.on('error', (err) => {
    console.debug('[OpenClawTokenProxy] response write error:', err);
  });

  const pump = (): void => {
    reader.read().then(({ done, value }) => {
      if (done) {
        const tail = decoder.decode();
        flushProxySSEBufferForQuotaError(sseBuffer + tail, Date.now(), scanState);
        endProxyResponseAfterScan(res, scanState);
        return;
      }

      sseBuffer = scanProxySSEBufferForQuotaError(
        sseBuffer + decoder.decode(value, { stream: true }),
        Date.now(),
        scanState,
      );
      writeProxyResponseChunk(res, value);
      pump();
    }).catch((err) => {
      flushProxySSEBufferForQuotaError(sseBuffer + decoder.decode(), Date.now(), scanState);
      abortProxyResponseAfterReadError(res, err, scanState);
    });
  };

  pump();
}

export const __openClawTokenProxyTestUtils = {
  extractErrorMessageFromBody,
  extractQuotaErrorFromProxyErrorPayload,
  extractQuotaErrorFromProxySSEPacket,
  fixThinkingBudgetConstraintInBuffer,
  hydrateGeminiChatCompletionsBody,
  hydrateGeminiToolCallThoughtSignatures,
  buildUpstreamRequestHeaders,
  scanProxySSEBufferForQuotaError,
  flushProxySSEBufferForQuotaError,
  rememberQuotaError,
  ProxySSETerminalKind,
  classifyTerminalProxySSEPacket,
  createProxySSEStreamScanState,
  isTerminalProxySSEPacket,
  parseProxySSEPacket,
  pipeNodeReadableResponseWithQuotaScan,
  pipeWebReadableResponseWithQuotaScan,
  pipeStreamingResponseWithQuotaScan,
  isTemporaryAuthRefreshFailure,
  shouldRefreshLobsterAIToken,
  isModelsProbeRequest,
  buildModelsProbeBody,
  getTransportErrorCode,
  isTransientUpstreamConnectError,
  retryTransientUpstreamRequest,
};
