import { afterEach, describe, expect, test, vi } from 'vitest';

const tokenStore = vi.hoisted(() => ({
  loadDingtalkToken: vi.fn(),
  saveDingtalkToken: vi.fn(),
}));

// refresh 路径只依赖 token 读取与全局 fetch，把两者挡掉就能在 vitest 里整条跑通。
vi.mock('./dingtalkTokenStore', () => ({
  clearDingtalkToken: vi.fn(),
  isAccessTokenValid: () => false,
  isRefreshTokenValid: () => true,
  loadDingtalkToken: tokenStore.loadDingtalkToken,
  saveDingtalkToken: tokenStore.saveDingtalkToken,
}));

import {
  getValidDingtalkAccessToken,
  isDefinitiveTokenFailure,
  tokenRejectedError,
} from './dingtalkMcpAuth';

/**
 * 这组用例锁的是「钉钉已撤销授权」和「网络抖动」的分界。
 *
 * 线上事故（0927）：钉钉以 HTTP 200 + 业务码拒绝 refresh，响应里没有 accessToken。
 * 旧代码只抛「refresh returned no access token.」，服务端说了什么被吞掉，
 * isDefinitiveTokenFailure 认不出这是终态 → 探活返回 'unknown' → 连接卡片停在
 * 假的绿色「已连接」，而引擎侧每次取 token 都是 401，对话里连续 12 次工具调用
 * 失败后自动停止。判据错一次，用户看到的就是「mcp 显示已链接但本地链接失败」。
 */
describe('isDefinitiveTokenFailure', () => {
  test('treats a 200-with-business-error refresh rejection as definitive', () => {
    const error = tokenRejectedError(
      'DingTalk: refresh returned no access token. Server said: invalid_grant · refresh token is invalid',
    );
    expect(isDefinitiveTokenFailure(error)).toBe(true);
  });

  test('treats a marked rejection as definitive even when the server message is opaque', () => {
    // 服务端只回了一个非 ASCII 业务码、文案里没有任何已知关键词——标记是唯一线索。
    const error = tokenRejectedError('DingTalk: refresh returned no access token. Server said: 40078');
    expect(isDefinitiveTokenFailure(error)).toBe(true);
  });

  test('keeps recognizing the legacy message forms', () => {
    expect(isDefinitiveTokenFailure(new Error('DingTalk token unavailable (HTTP 401).'))).toBe(true);
    expect(isDefinitiveTokenFailure(new Error('invalid_grant'))).toBe(true);
    expect(isDefinitiveTokenFailure(new Error('DingTalk: refresh token expired, re-login required.'))).toBe(true);
  });

  test('keeps network and 5xx failures indeterminate', () => {
    // 这几类绝不能清 token：一次网络抖动就把用户登出，比多等一轮糟得多。
    expect(isDefinitiveTokenFailure(new Error('fetch failed'))).toBe(false);
    expect(isDefinitiveTokenFailure(new Error('DingTalk: refresh returned HTTP 502.'))).toBe(false);
    expect(isDefinitiveTokenFailure(new Error('The operation was aborted due to timeout'))).toBe(false);
    expect(isDefinitiveTokenFailure(undefined)).toBe(false);
  });
});

describe('refreshDingtalkToken rejection path', () => {
  const expiredToken = {
    clientId: 'client-id',
    accessToken: 'stale-access-token',
    refreshToken: 'refresh-token',
    corpId: 'corp-id',
    expiresAt: 0,
    refreshExpiresAt: Date.now() + 60_000,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const stubRejectedRefresh = () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: 'invalid_grant', message: 'refresh token is invalid' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    tokenStore.loadDingtalkToken.mockReturnValue(expiredToken);
    return fetchMock;
  };

  test('surfaces the server error and marks the failure as definitive', async () => {
    stubRejectedRefresh();

    const error = await getValidDingtalkAccessToken().then(
      () => null,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(Error);
    // 服务端原文必须在消息里：混在日志里能直接看出是授权被撤销，而不是网络问题。
    expect((error as Error).message).toContain('invalid_grant');
    expect(isDefinitiveTokenFailure(error)).toBe(true);
    expect(tokenStore.saveDingtalkToken).not.toHaveBeenCalled();
  });

  test('shares one refresh across concurrent token requests', async () => {
    // 实测一次断线是 28~30 路并发取 token；不去重就是同毫秒 30 个 refresh 打到钉钉。
    const fetchMock = stubRejectedRefresh();

    const results = await Promise.allSettled([
      getValidDingtalkAccessToken(),
      getValidDingtalkAccessToken(),
      getValidDingtalkAccessToken(),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results.every(result => result.status === 'rejected')).toBe(true);
    const reasons = results.map(result => (result as PromiseRejectedResult).reason);
    // 同一份失败结果共享，调用方拿到的是同一个错误对象。
    expect(reasons[1]).toBe(reasons[0]);
    expect(reasons[2]).toBe(reasons[0]);
  });
});