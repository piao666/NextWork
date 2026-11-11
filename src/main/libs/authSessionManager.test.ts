import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  AuthLifecycleEventType,
  AuthRefreshFailureKind,
  AuthRefreshOutcome,
  AuthSessionStatus,
} from '../../shared/auth/constants';
import {
  AuthSessionManager,
  AuthSessionRequestError,
  type AuthTokens,
} from './authSessionManager';

type TestManagerOptions = {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  tokens?: AuthTokens | null;
  timeoutMs?: number;
  getSessionKey?: () => string | null;
};

function createTestManager(options: TestManagerOptions) {
  let tokens = options.tokens === undefined
    ? { accessToken: 'access-old', refreshToken: 'refresh-old' }
    : options.tokens;
  const saveTokens = vi.fn((nextTokens: AuthTokens) => {
    tokens = nextTokens;
  });
  const onTerminalFailure = vi.fn(() => {
    tokens = null;
  });
  const onLifecycleEvent = vi.fn();
  const manager = new AuthSessionManager({
    getTokens: () => tokens,
    getSessionKey: options.getSessionKey,
    saveTokens,
    fetch: options.fetch,
    getRefreshUrl: refreshToken =>
      `https://server.example/api/auth/refresh-token?refreshToken=${encodeURIComponent(refreshToken)}`,
    buildRefreshRequestBody: refreshToken => JSON.stringify({ refreshToken }),
    onTerminalFailure,
    onLifecycleEvent,
    timeoutMs: options.timeoutMs,
  });

  return {
    manager,
    onLifecycleEvent,
    onTerminalFailure,
    saveTokens,
    setTokens(nextTokens: AuthTokens | null) {
      tokens = nextTokens;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('AuthSessionManager refresh', () => {
  test('deduplicates concurrent refreshes and rotates both tokens once', async () => {
    let resolveFetch: ((response: Response) => void) | null = null;
    const fetch = vi.fn(() => new Promise<Response>(resolve => {
      resolveFetch = resolve;
    }));
    const testManager = createTestManager({ fetch });

    const first = testManager.manager.refresh('passive');
    const second = testManager.manager.refresh('openclaw-proxy');
    resolveFetch?.(new Response(JSON.stringify({
      code: 0,
      data: {
        accessToken: 'access-new',
        refreshToken: 'refresh-new',
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(testManager.saveTokens).toHaveBeenCalledOnce();
    expect(firstResult).toMatchObject({
      outcome: AuthRefreshOutcome.Success,
      accessToken: 'access-new',
      joinedRequests: 1,
      reason: 'passive',
    });
    expect(secondResult).toEqual(firstResult);
    expect(testManager.onLifecycleEvent).toHaveBeenCalledWith(expect.objectContaining({
      eventType: AuthLifecycleEventType.TokenRefresh,
      outcome: AuthRefreshOutcome.Success,
      joinedRequests: 1,
    }));
  });

  test('treats refresh HTTP 401 without a body as terminal', async () => {
    const testManager = createTestManager({
      fetch: vi.fn(async () => new Response(null, { status: 401 })),
    });

    const result = await testManager.manager.refresh('passive');

    expect(result).toMatchObject({
      outcome: AuthRefreshOutcome.TerminalFailure,
      failureKind: AuthRefreshFailureKind.Rejected,
      httpStatus: 401,
    });
    expect(testManager.onTerminalFailure).toHaveBeenCalledOnce();
  });

  test('treats an explicit refresh-token business error as terminal', async () => {
    const testManager = createTestManager({
      fetch: vi.fn(async () => new Response(JSON.stringify({
        code: 40101,
        message: 'refresh token expired',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })),
    });

    const result = await testManager.manager.refresh('passive');

    expect(result).toMatchObject({
      outcome: AuthRefreshOutcome.TerminalFailure,
      failureKind: AuthRefreshFailureKind.Rejected,
      errorCode: 40101,
    });
    expect(testManager.onTerminalFailure).toHaveBeenCalledOnce();
  });

  // zs-admin 的刷新端点是**信封体**：业务错误包在 HTTP 200 里
  //（{"code":401,"msg":"账号未登录"}），`response.status === 401` 那道 HTTP 判断
  // 命不中，只能靠业务码。2026-10-26 客户现场（诊断包 c60883ef）就是漏了这条：
  // refreshToken 作废时被判成瞬态失败，用户卡在「暂时不可用」的循环里干等，
  // 永远等不到「去重新登录」。
  test('treats a zs-admin envelope 401 (HTTP 200) as terminal', async () => {
    const testManager = createTestManager({
      fetch: vi.fn(async () => new Response(JSON.stringify({
        code: 401,
        msg: '账号未登录',
        data: '账号未登录',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })),
    });

    const result = await testManager.manager.refresh('openclaw-proxy');

    expect(result).toMatchObject({
      outcome: AuthRefreshOutcome.TerminalFailure,
      failureKind: AuthRefreshFailureKind.Rejected,
      httpStatus: 200,
      errorCode: 401,
    });
    expect(testManager.onTerminalFailure).toHaveBeenCalledOnce();
  });

  test('treats the refresh-token endpoint business 400 无效的刷新令牌 as terminal', async () => {
    const testManager = createTestManager({
      fetch: vi.fn(async () => new Response(JSON.stringify({
        code: 400,
        msg: '无效的刷新令牌',
        data: '无效的刷新令牌',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })),
    });

    const result = await testManager.manager.refresh('passive');

    expect(result).toMatchObject({
      outcome: AuthRefreshOutcome.TerminalFailure,
      failureKind: AuthRefreshFailureKind.Rejected,
      httpStatus: 200,
      errorCode: 400,
    });
    expect(testManager.onTerminalFailure).toHaveBeenCalledOnce();
  });

  test('keeps a 400 that is not 无效的刷新令牌 as transient (e.g. missing parameter)', async () => {
    const testManager = createTestManager({
      fetch: vi.fn(async () => new Response(JSON.stringify({
        code: 400,
        msg: '请求参数缺失:refreshToken',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })),
    });

    const result = await testManager.manager.refresh('passive');

    expect(result).toMatchObject({
      outcome: AuthRefreshOutcome.TransientFailure,
      errorCode: 400,
    });
    expect(testManager.onTerminalFailure).not.toHaveBeenCalled();
  });

  test('passes the current refresh token to getRefreshUrl as an encoded query parameter', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      code: 0,
      data: { accessToken: 'access-new', refreshToken: 'a+b/c' },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    const testManager = createTestManager({
      fetch,
      tokens: { accessToken: 'access-old', refreshToken: 'a+b/c' },
    });

    await testManager.manager.refresh('passive');

    const refreshCall = fetch.mock.calls.find(([url]) => url.includes('/api/auth/refresh-token'));
    expect(refreshCall?.[0]).toBe(
      'https://server.example/api/auth/refresh-token?refreshToken=a%2Bb%2Fc',
    );
  });

  test('treats enterprise membership revocation during refresh as terminal', async () => {
    const testManager = createTestManager({
      fetch: vi.fn(async () => new Response(JSON.stringify({
        code: 41602,
        message: 'Not an enterprise member',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })),
    });

    const result = await testManager.manager.refresh('proactive');

    expect(result).toMatchObject({
      outcome: AuthRefreshOutcome.TerminalFailure,
      failureKind: AuthRefreshFailureKind.Rejected,
      errorCode: 41602,
    });
    expect(testManager.onTerminalFailure).toHaveBeenCalledWith(expect.objectContaining({
      errorCode: 41602,
    }));
  });

  test('keeps credentials for refresh 5xx responses', async () => {
    const testManager = createTestManager({
      fetch: vi.fn(async () => new Response(JSON.stringify({
        code: 50000,
        message: 'temporary failure',
      }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })),
    });

    const result = await testManager.manager.refresh('passive');

    expect(result).toMatchObject({
      outcome: AuthRefreshOutcome.TransientFailure,
      failureKind: AuthRefreshFailureKind.Http,
      httpStatus: 503,
    });
    expect(testManager.onTerminalFailure).not.toHaveBeenCalled();
  });

  test('times out refresh without marking the session expired', async () => {
    vi.useFakeTimers();
    const testManager = createTestManager({
      timeoutMs: 1_000,
      fetch: vi.fn((_url, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      })),
    });

    const refresh = testManager.manager.refresh('passive');
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await refresh;

    expect(result).toMatchObject({
      outcome: AuthRefreshOutcome.TransientFailure,
      failureKind: AuthRefreshFailureKind.Timeout,
    });
    expect(testManager.onTerminalFailure).not.toHaveBeenCalled();
  });

  test('does not restore credentials when logout completes during refresh', async () => {
    let resolveFetch: ((response: Response) => void) | null = null;
    const testManager = createTestManager({
      fetch: vi.fn(() => new Promise<Response>(resolve => {
        resolveFetch = resolve;
      })),
    });

    const refresh = testManager.manager.refresh('passive');
    testManager.setTokens(null);
    resolveFetch?.(new Response(JSON.stringify({
      code: 0,
      data: {
        accessToken: 'access-stale',
        refreshToken: 'refresh-stale',
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(refresh).resolves.toMatchObject({
      outcome: AuthRefreshOutcome.NoTokens,
    });
    expect(testManager.saveTokens).not.toHaveBeenCalled();
  });

  test('does not let an old refresh rejection clear a newly established session', async () => {
    let resolveFetch: ((response: Response) => void) | null = null;
    const testManager = createTestManager({
      fetch: vi.fn(() => new Promise<Response>(resolve => {
        resolveFetch = resolve;
      })),
    });

    const refresh = testManager.manager.refresh('passive');
    testManager.setTokens({
      accessToken: 'access-new-login',
      refreshToken: 'refresh-new-login',
    });
    resolveFetch?.(new Response(JSON.stringify({
      code: 41602,
      message: 'Not an enterprise member',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(refresh).resolves.toMatchObject({
      outcome: AuthRefreshOutcome.Success,
      accessToken: 'access-new-login',
    });
    expect(testManager.onTerminalFailure).not.toHaveBeenCalled();
    expect(testManager.saveTokens).not.toHaveBeenCalled();
  });

  test('does not let a rejection from an older account generation expire the current account', async () => {
    let resolveFetch: ((response: Response) => void) | null = null;
    let sessionKey = 'enterprise:6:1001:1';
    const testManager = createTestManager({
      getSessionKey: () => sessionKey,
      fetch: vi.fn(() => new Promise<Response>(resolve => {
        resolveFetch = resolve;
      })),
    });

    const refresh = testManager.manager.refresh('passive');
    sessionKey = 'enterprise:6:1002:2';
    testManager.setTokens({
      accessToken: 'access-enterprise-b',
      refreshToken: 'refresh-enterprise-b',
    });
    resolveFetch?.(new Response(JSON.stringify({
      code: 41602,
      message: 'Not an enterprise member',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(refresh).resolves.toMatchObject({
      outcome: AuthRefreshOutcome.Success,
      accessToken: 'access-enterprise-b',
    });
    expect(testManager.onTerminalFailure).not.toHaveBeenCalled();
    expect(testManager.saveTokens).not.toHaveBeenCalled();
  });
});

describe('AuthSessionManager authenticated fetch', () => {
  test('recovers concurrent request 401s with one refresh request', async () => {
    let resolveRefresh: ((response: Response) => void) | null = null;
    const fetch = vi.fn((url: string, init?: RequestInit): Promise<Response> => {
      if (url.includes('/api/auth/refresh-token')) {
        return new Promise<Response>(resolve => {
          resolveRefresh = resolve;
        });
      }
      const authorization = new Headers(init?.headers).get('Authorization');
      return Promise.resolve(new Response(null, {
        status: authorization === 'Bearer access-new' ? 200 : 401,
      }));
    });
    const testManager = createTestManager({ fetch });

    const first = testManager.manager.fetchWithAuth('https://server.example/api/user/profile');
    const second = testManager.manager.fetchWithAuth('https://server.example/api/user/quota');
    await vi.waitFor(() => {
      expect(resolveRefresh).not.toBeNull();
    });
    resolveRefresh?.(new Response(JSON.stringify({
      code: 0,
      data: {
        accessToken: 'access-new',
        refreshToken: 'refresh-new',
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    const refreshCalls = fetch.mock.calls.filter(([url]) => url.includes('/api/auth/refresh-token'));

    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    expect(refreshCalls).toHaveLength(1);
  });

  test('retries a stale 401 with a token already refreshed by another request', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get('Authorization');
      if (authorization === 'Bearer access-old') {
        testManager.setTokens({
          accessToken: 'access-new',
          refreshToken: 'refresh-new',
        });
        return new Response(null, { status: 401 });
      }
      return new Response('ok', { status: 200 });
    });
    const testManager = createTestManager({ fetch });

    const response = await testManager.manager.fetchWithAuth('https://server.example/api/user/profile');

    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/refresh-token'),
      expect.anything(),
    );
  });

  test('does not refresh on HTTP 403', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 403 }));
    const testManager = createTestManager({ fetch });

    const response = await testManager.manager.fetchWithAuth('https://server.example/api/user/profile');

    expect(response.status).toBe(403);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('surfaces refresh network failures as temporarily unavailable', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.includes('/api/auth/refresh-token')) {
        throw new Error('network unavailable');
      }
      return new Response(null, { status: 401 });
    });
    const testManager = createTestManager({ fetch });

    await expect(
      testManager.manager.fetchWithAuth('https://server.example/api/user/profile'),
    ).rejects.toMatchObject<AuthSessionRequestError>({
      status: AuthSessionStatus.TemporarilyUnavailable,
      failureKind: AuthRefreshFailureKind.Network,
    });
    expect(testManager.onTerminalFailure).not.toHaveBeenCalled();
  });

  // 事故回归判据（2026-11-05/06）：model-api 的 profile-summary 对 zs-admin 签发的
  // token 恒回 401。刷新路径修对之后，这类业务端点 401 应走「刷新成功 → 重试仍 401
  // → 原样返回」，**绝不能**升级成终态并清除登录态（否则每轮聊天弹「登录已过期」）。
  test('a persistent business-endpoint 401 recovers through a real refresh without expiring the session', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.includes('/api/auth/refresh-token')) {
        return new Response(JSON.stringify({
          code: 0,
          data: { accessToken: 'access-new', refreshToken: 'refresh-old' },
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 401 });
    });
    const testManager = createTestManager({ fetch });

    const response = await testManager.manager.fetchWithAuth(
      'https://model-api.example/api/user/profile-summary',
    );

    expect(response.status).toBe(401);
    expect(testManager.onTerminalFailure).not.toHaveBeenCalled();
    expect(testManager.saveTokens).toHaveBeenCalledOnce();
  });
});
