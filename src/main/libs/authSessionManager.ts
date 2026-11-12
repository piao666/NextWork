import {
  type AuthLifecycleEvent,
  AuthLifecycleEventType,
  AuthRefreshFailureKind,
  type AuthRefreshFailureKind as AuthRefreshFailureKindValue,
  AuthRefreshOutcome,
  type AuthRefreshOutcome as AuthRefreshOutcomeValue,
  AuthRefreshReason,
  type AuthRefreshReason as AuthRefreshReasonValue,
  AuthSessionStatus,
  type AuthSessionStatus as AuthSessionStatusValue,
} from '../../shared/auth/constants';
import { EnterpriseRefreshTokenError } from '../../shared/auth/enterpriseAuth';
import { EnterpriseApiErrorCode } from '../../shared/enterpriseAccount/constants';

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
};

export type AuthRefreshResult = {
  outcome: AuthRefreshOutcomeValue;
  reason: AuthRefreshReasonValue;
  durationMs: number;
  joinedRequests: number;
  accessToken?: string;
  failureKind?: AuthRefreshFailureKindValue;
  httpStatus?: number;
  errorCode?: number;
};

type AuthRefreshResultWithoutTiming = Omit<AuthRefreshResult, 'durationMs' | 'joinedRequests'>;

type AuthFetch = (url: string, init?: RequestInit) => Promise<Response>;

type AuthSessionManagerOptions = {
  getTokens: () => AuthTokens | null;
  saveTokens: (tokens: AuthTokens) => void;
  fetch: AuthFetch;
  // refreshToken 拼进 URL query：zs-admin 的 refresh-token 端点用 @RequestParam
  // 接收（POST .../auth/refresh-token?refreshToken=<token>），JSON body 不生效。
  //（11-30 分支 442763602 同款修复，两端已合流。）
  getRefreshUrl: (refreshToken: string) => string;
  buildRefreshRequestBody: (refreshToken: string) => string;
  onTerminalFailure: (result: AuthRefreshResultWithoutTiming) => void;
  onRefreshSuccess?: (result: AuthRefreshResultWithoutTiming) => void;
  onLifecycleEvent?: (event: AuthLifecycleEvent) => void;
  timeoutMs?: number;
  now?: () => number;
  log?: {
    info: (message: string) => void;
    warn: (message: string, error?: unknown) => void;
  };
};

type PendingRefresh = {
  promise: Promise<AuthRefreshResult>;
  joinedRequests: number;
};

const DEFAULT_REFRESH_TIMEOUT_MS = 15_000;
// 41602（企业成员已被移出/本地企业上下文失效）必须走终态失败：继续重试只会
// 拿着已失效的企业上下文反复打刷新接口，客户端该做的是登出并让用户重新登录。
//
// 401 仍要留在这里：zs-admin 是**信封体**，把业务错误包在 HTTP 200 里，刷新的
// 真实端点对「刷新令牌已过期」回 `{"code":401,"msg":"刷新令牌已过期"}`，而下面
// `response.status === 401` 那道 HTTP 判断根本命不中。漏掉它的话，刷新令牌真过期
// 时会被判成瞬态失败，用户卡在「暂时不可用」的循环里，永远等不到去重新登录
//（这正是 main.ts 接线处注释警告的那个坑）。
// 400（2026-11-04）：refresh-token 端点对无效/过期刷新令牌返回
// `{"code":400,"msg":"无效的刷新令牌"}`，是终态语义。但**裸 400 不进这个集合**
//（11-30 分支 442763602 的口径，比本仓 41b621966 更稳）：其余 400（如
//「请求参数缺失」）按瞬态处理，避免上游/客户端侧问题误踢登录态。终态判据走
// 下方 invalidRefreshToken 的精确匹配（code 400 + msg 字面量，见
// authSessionManager.enterprise.test.ts 的用例锁）。
const TERMINAL_REFRESH_ERROR_CODES = new Set([
  401,
  40100,
  40101,
  EnterpriseApiErrorCode.NotMember,
]);
// 403 的语义是「凭证被拒」，但后端（尤其是网关层）也可能偶发返回它：单次就判终态
// 会把用户误踢下线。连续多次都拿不到新凭证，才说明这对 token 确实已经作废——此时
// 继续按瞬态重试只会让引擎反复吃 503，界面永远停在「暂时不可用」，用户没有任何自救
// 入口（实测一次故障里连续 403 达 69 次，全程 0 次 refresh 成功）。
const REFRESH_REJECTION_TERMINAL_THRESHOLD = 3;

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readAccessToken(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const accessToken = (value as Record<string, unknown>).accessToken;
  return typeof accessToken === 'string' && accessToken.trim() ? accessToken : undefined;
}

function readRefreshToken(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const refreshToken = (value as Record<string, unknown>).refreshToken;
  return typeof refreshToken === 'string' && refreshToken.trim() ? refreshToken : undefined;
}

async function readRefreshResponseBody(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const value = await response.json();
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export class AuthSessionRequestError extends Error {
  readonly status: AuthSessionStatusValue;
  readonly failureKind?: AuthRefreshFailureKindValue;
  readonly originalError?: unknown;

  constructor(
    status: AuthSessionStatusValue,
    message: string,
    options: {
      failureKind?: AuthRefreshFailureKindValue;
      originalError?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'AuthSessionRequestError';
    this.status = status;
    this.failureKind = options.failureKind;
    this.originalError = options.originalError;
  }
}

export function resolveAuthSessionStatusFromError(error: unknown): AuthSessionStatusValue {
  return error instanceof AuthSessionRequestError
    ? error.status
    : AuthSessionStatus.TemporarilyUnavailable;
}

export class AuthSessionManager {
  private readonly options: Required<Pick<AuthSessionManagerOptions, 'timeoutMs' | 'now'>> &
    Omit<AuthSessionManagerOptions, 'timeoutMs' | 'now'>;
  private pendingRefresh: PendingRefresh | null = null;
  /** 连续被服务端拒绝的刷新次数；成功一次即清零（见 REFRESH_REJECTION_TERMINAL_THRESHOLD）。 */
  private consecutiveRefreshRejections = 0;

  constructor(options: AuthSessionManagerOptions) {
    this.options = {
      ...options,
      timeoutMs: options.timeoutMs ?? DEFAULT_REFRESH_TIMEOUT_MS,
      now: options.now ?? Date.now,
    };
  }

  async waitForPendingRefresh(): Promise<void> {
    await this.pendingRefresh?.promise;
  }

  refresh(reason: AuthRefreshReasonValue): Promise<AuthRefreshResult> {
    if (this.pendingRefresh) {
      this.pendingRefresh.joinedRequests += 1;
      return this.pendingRefresh.promise;
    }

    const startedAt = this.options.now();
    const pending: PendingRefresh = {
      joinedRequests: 0,
      promise: Promise.resolve({
        outcome: AuthRefreshOutcome.NoTokens,
        reason,
        durationMs: 0,
        joinedRequests: 0,
      }),
    };

    const promise = this.performRefresh(reason)
      .then(result => {
        const completed: AuthRefreshResult = {
          ...result,
          durationMs: Math.max(0, this.options.now() - startedAt),
          joinedRequests: pending.joinedRequests,
        };
        this.emitLifecycleEvent(completed);
        return completed;
      })
      .finally(() => {
        if (this.pendingRefresh?.promise === promise) {
          this.pendingRefresh = null;
        }
      });

    pending.promise = promise;
    this.pendingRefresh = pending;
    return promise;
  }

  async fetchWithAuth(url: string, options?: RequestInit): Promise<Response> {
    const initialTokens = this.options.getTokens();
    if (!initialTokens) {
      throw new AuthSessionRequestError(
        AuthSessionStatus.Unauthenticated,
        'No auth tokens are available',
      );
    }

    const doFetch = async (accessToken: string): Promise<Response> => {
      const headers = new Headers(options?.headers);
      headers.set('Authorization', `Bearer ${accessToken}`);
      try {
        return await this.options.fetch(url, {
          ...options,
          headers,
        });
      } catch (error) {
        throw new AuthSessionRequestError(
          AuthSessionStatus.TemporarilyUnavailable,
          'Authenticated request failed',
          {
            failureKind: AuthRefreshFailureKind.Network,
            originalError: error,
          },
        );
      }
    };

    let rejectedAccessToken = initialTokens.accessToken;
    let response = await doFetch(rejectedAccessToken);
    if (response.status !== 401) {
      return response;
    }

    const latestTokens = this.options.getTokens();
    if (latestTokens?.accessToken && latestTokens.accessToken !== rejectedAccessToken) {
      rejectedAccessToken = latestTokens.accessToken;
      response = await doFetch(rejectedAccessToken);
      if (response.status !== 401) {
        return response;
      }
    }

    const refreshResult = await this.refresh(AuthRefreshReason.Passive);
    if (refreshResult.outcome === AuthRefreshOutcome.Success && refreshResult.accessToken) {
      return doFetch(refreshResult.accessToken);
    }
    if (refreshResult.outcome === AuthRefreshOutcome.TerminalFailure) {
      throw new AuthSessionRequestError(
        AuthSessionStatus.Expired,
        'Refresh token was rejected',
        { failureKind: refreshResult.failureKind },
      );
    }
    if (refreshResult.outcome === AuthRefreshOutcome.NoTokens) {
      throw new AuthSessionRequestError(
        AuthSessionStatus.Unauthenticated,
        'Auth tokens were cleared before refresh',
      );
    }
    throw new AuthSessionRequestError(
      AuthSessionStatus.TemporarilyUnavailable,
      'Token refresh is temporarily unavailable',
      { failureKind: refreshResult.failureKind },
    );
  }

  private async performRefresh(
    reason: AuthRefreshReasonValue,
  ): Promise<AuthRefreshResultWithoutTiming> {
    const tokens = this.options.getTokens();
    if (!tokens?.refreshToken) {
      return {
        outcome: AuthRefreshOutcome.NoTokens,
        reason,
      };
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.options.timeoutMs);

    try {
      const refreshUrl = this.options.getRefreshUrl(tokens.refreshToken);
      this.options.log?.info(`[Auth] requesting token refresh (reason: ${reason})`);
      const response = await this.options.fetch(refreshUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: this.options.buildRefreshRequestBody(tokens.refreshToken),
        signal: controller.signal,
      });
      const body = await readRefreshResponseBody(response);
      const errorCode = readNumber(body?.code);
      const errorMessage = typeof body?.msg === 'string' ? body.msg : undefined;
      const data = body?.data;
      const accessToken = readAccessToken(data);
      const currentTokens = this.options.getTokens();

      if (!currentTokens) {
        this.options.log?.info(
          `[Auth] ignored token refresh response after credentials were cleared (reason: ${reason})`,
        );
        return {
          outcome: AuthRefreshOutcome.NoTokens,
          reason,
        };
      }
      if (currentTokens.refreshToken !== tokens.refreshToken) {
        this.options.log?.info(
          `[Auth] ignored token refresh response for a superseded session (reason: ${reason})`,
        );
        return {
          outcome: AuthRefreshOutcome.Success,
          reason,
          accessToken: currentTokens.accessToken,
        };
      }

      if (response.ok && errorCode === 0 && accessToken) {
        const nextTokens = {
          accessToken,
          refreshToken: readRefreshToken(data) ?? tokens.refreshToken,
        };
        this.options.saveTokens(nextTokens);
        this.consecutiveRefreshRejections = 0;
        const result: AuthRefreshResultWithoutTiming = {
          outcome: AuthRefreshOutcome.Success,
          reason,
          accessToken,
          httpStatus: response.status,
          errorCode,
        };
        this.invokeSafely(this.options.onRefreshSuccess, result);
        this.options.log?.info(`[Auth] token refresh succeeded (reason: ${reason})`);
        return result;
      }

      // 401 与已知业务码立即判定终态；403 语义上同为「凭证被拒」，但可能来自网关层
      // 的偶发抖动，故累计到阈值才升级（阈值理由见常量声明处）。
      //
      // 正确的刷新端点（/auth/refresh-token）用业务码 400 + 「无效的刷新令牌」
      // 表示刷新令牌本身已失效/被删除：这是终态（该去重登），但必须精确匹配 ——
      // 400 也可能来自「请求参数缺失」等客户端契约错误，不能一律当凭据作废。
      const invalidRefreshToken = errorCode === EnterpriseRefreshTokenError.InvalidCode
        && errorMessage === EnterpriseRefreshTokenError.InvalidMessage;
      const rejectedByServer = invalidRefreshToken || response.status === 401
        || response.status === 403
        || (errorCode !== undefined && TERMINAL_REFRESH_ERROR_CODES.has(errorCode));
      if (rejectedByServer) this.consecutiveRefreshRejections += 1;
      const isTerminalFailure = invalidRefreshToken || response.status === 401
        || (errorCode !== undefined && TERMINAL_REFRESH_ERROR_CODES.has(errorCode))
        || (rejectedByServer && this.consecutiveRefreshRejections >= REFRESH_REJECTION_TERMINAL_THRESHOLD);
      const result: AuthRefreshResultWithoutTiming = {
        outcome: isTerminalFailure
          ? AuthRefreshOutcome.TerminalFailure
          : AuthRefreshOutcome.TransientFailure,
        reason,
        failureKind: isTerminalFailure
          ? AuthRefreshFailureKind.Rejected
          : response.ok
            ? AuthRefreshFailureKind.InvalidResponse
            : AuthRefreshFailureKind.Http,
        httpStatus: response.status,
        errorCode,
      };
      if (result.outcome === AuthRefreshOutcome.TerminalFailure) {
        this.invokeSafely(this.options.onTerminalFailure, result);
      }
      this.options.log?.warn(
        `[Auth] token refresh rejected (reason: ${reason}, status: ${response.status}, code: ${errorCode ?? 'unknown'})`,
      );
      return result;
    } catch (error) {
      const failureKind = timedOut || isAbortError(error)
        ? AuthRefreshFailureKind.Timeout
        : AuthRefreshFailureKind.Network;
      this.options.log?.warn(
        `[Auth] token refresh failed (reason: ${reason}, kind: ${failureKind})`,
        error,
      );
      return {
        outcome: AuthRefreshOutcome.TransientFailure,
        reason,
        failureKind,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  private emitLifecycleEvent(result: AuthRefreshResult): void {
    this.invokeSafely(this.options.onLifecycleEvent, {
      eventType: AuthLifecycleEventType.TokenRefresh,
      outcome: result.outcome,
      reason: result.reason,
      durationMs: result.durationMs,
      failureKind: result.failureKind,
      httpStatus: result.httpStatus,
      errorCode: result.errorCode,
      joinedRequests: result.joinedRequests,
    });
  }

  private invokeSafely<T>(callback: ((value: T) => void) | undefined, value: T): void {
    try {
      callback?.(value);
    } catch (error) {
      this.options.log?.warn('[Auth] lifecycle callback failed', error);
    }
  }
}
