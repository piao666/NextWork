/**
 * 模型 chat/completions 请求的共享助手（提取与裁决两个客户端复用）。
 *
 * 只负责与重试相关的通用逻辑：带超时的 fetch、HTTP 状态判定、限流与瞬时错误的
 * 指数退避重试。请求体构造、响应正文提取与结构解析由调用方通过 parse 回调决定：
 * parse 返回 ok 结束、retry 在剩余额度内继续、fatal 立即放弃。
 *
 * 重试策略：HTTP 429/5xx 与超时/网络错误视为瞬时错误，指数退避 + 抖动重试（若有
 * 服务端 Retry-After 则优先采用）；其余 4xx 视为不可重试。任何失败最终返回 null，
 * 永不 reject（与两个客户端既有的“诚实降级”纪律一致）。
 */

/** 可重试的 HTTP 状态：限流与常见网关/上游瞬时错误。 */
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

/** 首次退避基数（毫秒）。 */
export const RETRY_BASE_DELAY_MS = 500;
/** 单次退避上限（毫秒）。 */
export const RETRY_MAX_DELAY_MS = 5_000;

export type CompletionParseResult<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'retry' }
  | { kind: 'fatal' };

export interface ChatCompletionRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  /** 日志前缀（如 [KnowledgeAuditModel]），只用于诊断，不含正文或密钥。 */
  logTag: string;
}

export interface ChatCompletionRetryConfig {
  fetchFn: typeof fetch;
  timeoutMs: number;
  /** 总尝试次数（含首次）；1 表示不重试。 */
  maxAttempts: number;
  /** 首次退避基数，默认 RETRY_BASE_DELAY_MS。 */
  baseDelayMs?: number;
  /** 单次退避上限，默认 RETRY_MAX_DELAY_MS。 */
  maxDelayMs?: number;
  /** 测试可注入，默认真实 setTimeout。 */
  sleep?: (ms: number) => Promise<void>;
  /** 测试可注入，默认 Math.random（退避抖动）。 */
  random?: () => number;
  /** 测试可注入，默认 Date.now（解析 Retry-After 的 HTTP 日期形式）。 */
  now?: () => number;
}

/** 解析 Retry-After（秒数或 HTTP 日期）；不可解析返回 undefined。 */
export function parseRetryAfter(header: string | null, now: number): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (trimmed === '') return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) return undefined;
  return Math.max(0, timestamp - now);
}

/** 指数退避 + 抖动；有服务端 Retry-After 时优先采用（仍受 maxDelayMs 封顶）。 */
export function computeRetryDelayMs(
  attempt: number,
  options: { baseDelayMs: number; maxDelayMs: number; retryAfterMs?: number; random: () => number },
): number {
  const exponential = options.baseDelayMs * 2 ** (attempt - 1);
  const jitter = options.random() * options.baseDelayMs;
  const target = options.retryAfterMs ?? exponential + jitter;
  return Math.min(target, options.maxDelayMs);
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * 发一次 chat/completions 请求并返回 parse 结果；超时/可重试 HTTP 按退避重试，
 * 额度耗尽或不可重试失败返回 null。
 */
export async function postChatCompletion<T>(
  request: ChatCompletionRequest,
  config: ChatCompletionRetryConfig,
  parse: (rawText: string, attempt: number) => CompletionParseResult<T>,
): Promise<T | null> {
  const baseDelayMs = config.baseDelayMs ?? RETRY_BASE_DELAY_MS;
  const maxDelayMs = config.maxDelayMs ?? RETRY_MAX_DELAY_MS;
  const random = config.random ?? Math.random;
  const now = config.now ?? Date.now;
  const sleep = config.sleep ?? defaultSleep;
  const backoff = (attempt: number, retryAfterMs?: number): Promise<void> =>
    sleep(computeRetryDelayMs(attempt, { baseDelayMs, maxDelayMs, retryAfterMs, random }));

  for (let attempt = 1; attempt <= config.maxAttempts; attempt += 1) {
    const outcome = await fetchOnce(config.fetchFn, request, config.timeoutMs);
    if (outcome.ok === false) {
      // 超时 / 网络错误 → 可重试；只记录错误名，不记录请求体。
      console.warn(`${request.logTag} request error (${outcome.errorName}) on attempt ${attempt}`);
      if (attempt < config.maxAttempts) {
        await backoff(attempt);
        continue;
      }
      return null;
    }

    const { response } = outcome;
    if (!response.ok || response.status >= 400) {
      if (RETRYABLE_STATUS.has(response.status) && attempt < config.maxAttempts) {
        const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'), now());
        console.warn(`${request.logTag} HTTP ${response.status} on attempt ${attempt}, retrying`);
        await backoff(attempt, retryAfterMs);
        continue;
      }
      console.warn(`${request.logTag} HTTP ${response.status} on attempt ${attempt}, no retry`);
      return null;
    }

    const parsed = parse(await response.text(), attempt);
    if (parsed.kind === 'ok') return parsed.value;
    if (parsed.kind === 'fatal') return null;
    if (attempt < config.maxAttempts) {
      await backoff(attempt);
      continue;
    }
    return null;
  }
  return null;
}

/** 带超时的单次 fetch；超时/网络错误归一为 { ok:false, errorName }。 */
async function fetchOnce(
  fetchFn: typeof fetch,
  request: ChatCompletionRequest,
  timeoutMs: number,
): Promise<{ ok: true; response: Response } | { ok: false; errorName: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(request.url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      signal: controller.signal,
    });
    return { ok: true, response };
  } catch (err) {
    return { ok: false, errorName: (err as { name?: string })?.name ?? 'unknown' };
  } finally {
    clearTimeout(timer);
  }
}
