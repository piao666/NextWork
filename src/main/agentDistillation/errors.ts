import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';

export class DistillationError extends Error {
  constructor(public readonly code: DistillationErrorCode, detail?: string, cause?: unknown) {
    super(detail ?? code, cause === undefined ? undefined : { cause });
    this.name = 'DistillationError';
  }
}

export class TruncatedModelOutputError extends DistillationError {
  constructor(public readonly finishReason: string, public readonly outputTokenLimit: number, public readonly maximumOutputTokens: number) {
    super(DistillationErrorCode.InvalidOutput, `Model output was truncated (finish_reason=${finishReason}, outputTokenLimit=${outputTokenLimit}); partial output cannot be published`);
  }
}

export class InvalidModelJsonError extends DistillationError {
  constructor(detail: string) {
    super(DistillationErrorCode.InvalidOutput, detail);
    this.name = 'InvalidModelJsonError';
  }
}

export class ModelHttpError extends DistillationError {
  constructor(public readonly status: number, public readonly retryAfterMs?: number) {
    super(DistillationErrorCode.ModelFailed, `HTTP ${status}`);
    this.name = 'ModelHttpError';
  }
}

/**
 * 请求还没发到服务端就在本机失败了（断网、网络切换、域名解析失败）。与 ModelHttpError
 * （服务端真的返回了某个状态码）分开，调用方才能决定「等一会儿重试」还是「换模型」。
 * 2026-12-08 诊断包「流程图」：出图途中本机断网约 5 秒，本机代理把连接失败包成 503，
 * 出图服务当成服务端错误去换备用模型，同一个网络下必然再失败一次。
 */
export class ModelNetworkError extends DistillationError {
  constructor(public readonly transportCode?: string) {
    super(DistillationErrorCode.ModelFailed, transportCode ? `network error (${transportCode})` : 'network error');
    this.name = 'ModelNetworkError';
  }
}

/** Chromium / Node 连接阶段的错误码：出现即说明请求没有到达服务端。 */
const NETWORK_TRANSPORT_ERROR_CODES = new Set([
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NETWORK_CHANGED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_CONNECTION_CLOSED',
  'ERR_CONNECTION_RESET',
  'ERR_PROXY_CONNECTION_FAILED',
  'ERR_TUNNEL_CONNECTION_FAILED',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ETIMEDOUT',
]);

/** 从 net.fetch 抛出的错误里取连接阶段错误码（认不出返回 undefined）。 */
export function networkTransportCode(error: unknown): string | undefined {
  const direct = (error as { code?: unknown } | null)?.code;
  const fromMessage = Array.from(
    String((error as { message?: unknown } | null)?.message ?? '').matchAll(/\b(ERR_[A-Z_]+|EAI_AGAIN|ECONN[A-Z_]+|EHOSTUNREACH|ENETUNREACH)\b/g),
    match => match[1],
  );
  for (const candidate of [typeof direct === 'string' ? direct : undefined, ...fromMessage]) {
    if (candidate && NETWORK_TRANSPORT_ERROR_CODES.has(candidate)) return candidate;
  }
  return undefined;
}

export function errorCode(error: unknown): DistillationErrorCode {
  return error instanceof DistillationError ? error.code : DistillationErrorCode.ModelFailed;
}

export function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new DistillationError(DistillationErrorCode.Cancelled);
}
