import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const tokenStore = vi.hoisted(() => ({
  loadDingtalkToken: vi.fn(),
  saveDingtalkToken: vi.fn(),
}));

// 抬升器来自 dingtalkDwsInstall（内部依赖 electron 的 app），这里只需要一个可观测的替身。
const raiser = vi.hoisted(() => ({
  start: vi.fn(),
}));

vi.mock('../libs/dingtalkDwsInstall', () => ({
  startDwsAuthWindowRaiser: raiser.start,
}));

// coworkLog 会写文件，测试里不落盘。
vi.mock('../libs/coworkLogger', () => ({
  coworkLog: vi.fn(),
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
  AuthWindowRaiserScope,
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

/**
 * A 轨应用内授权窗存活期间，要抬升本机钉钉客户端弹出的「DingTalk-Workspace」确认窗。
 *
 * 事故（2026-12-02，Windows x64）：用户在授权窗里点自己的头像后，本机钉钉客户端弹出的
 * 确认窗被压在所有应用下面，用户看不见 →「点头像没反应」，点 13 次无一次成功。11-03
 * 已为 B 轨做了同一个抬升器，但只挂在 B 轨两条链路上，A 轨这条没挂。
 *
 * 这里锁的是抬升器的生命周期：授权一结束（成功 / 关窗 / 超时）就必须停——否则一个
 * PowerShell 进程会在后台持续扫描并抢夺窗口前台，直到超时才退。
 */
describe('AuthWindowRaiserScope', () => {
  // start 是模块级共享替身：调用记录与上一个用例留下的 mockReturnValue 都会串到
  // 下一个用例（表现为「期望 0 次、实际 2 次」），每条用例前整体重置。
  beforeEach(() => {
    raiser.start.mockReset();
  });

  const makeStop = () => {
    const stop = vi.fn();
    return { stop, handle: { stop } };
  };

  test('启动后处于活动状态，并把时长原样交给抬升器', () => {
    const started = makeStop();
    raiser.start.mockReturnValueOnce(started.handle);
    const scope = new AuthWindowRaiserScope(raiser.start);

    scope.start(630_000);

    expect(raiser.start).toHaveBeenCalledTimes(1);
    expect(raiser.start).toHaveBeenCalledWith(630_000);
    expect(scope.active).toBe(true);
  });

  test('停止会停掉自己启动的抬升器，且只停一次（settle 会被多条出口触发）', () => {
    const started = makeStop();
    raiser.start.mockReturnValueOnce(started.handle);
    const scope = new AuthWindowRaiserScope(raiser.start);
    scope.start(630_000);

    scope.stop();
    scope.stop();
    scope.stop();

    expect(started.stop).toHaveBeenCalledTimes(1);
    expect(scope.active).toBe(false);
  });

  test('未启动就停止是无害的（授权窗创建前就失败）', () => {
    const scope = new AuthWindowRaiserScope(raiser.start);

    expect(() => scope.stop()).not.toThrow();
    expect(raiser.start).not.toHaveBeenCalled();
    expect(scope.active).toBe(false);
  });

  test('停止之后不再启动（授权已结束，不该再把确认窗掀到前台）', () => {
    const started = makeStop();
    raiser.start.mockReturnValue(started.handle);
    const scope = new AuthWindowRaiserScope(raiser.start);
    scope.stop();

    scope.start(630_000);

    expect(raiser.start).not.toHaveBeenCalled();
    expect(scope.active).toBe(false);
  });

  test('重复启动只生效一次', () => {
    const first = makeStop();
    const second = makeStop();
    raiser.start.mockReturnValueOnce(first.handle).mockReturnValueOnce(second.handle);
    const scope = new AuthWindowRaiserScope(raiser.start);

    scope.start(1_000);
    scope.start(2_000);
    scope.stop();

    expect(raiser.start).toHaveBeenCalledTimes(1);
    expect(first.stop).toHaveBeenCalledTimes(1);
    expect(second.stop).not.toHaveBeenCalled();
  });

  test('非 win32 抬升器返回 null：不活动，停止不报错', () => {
    raiser.start.mockReturnValueOnce(null);
    const scope = new AuthWindowRaiserScope(raiser.start);

    scope.start(630_000);

    expect(scope.active).toBe(false);
    expect(() => scope.stop()).not.toThrow();
  });

  test('抬升器启动抛错不影响授权流程，也不处于活动状态', () => {
    raiser.start.mockImplementationOnce(() => {
      throw new Error('powershell not found');
    });
    const scope = new AuthWindowRaiserScope(raiser.start);

    expect(() => scope.start(630_000)).not.toThrow();

    expect(scope.active).toBe(false);
    expect(() => scope.stop()).not.toThrow();
  });

  test('抬升器停止抛错被吞掉，不向调用方传播', () => {
    const stop = vi.fn(() => {
      throw new Error('already killed');
    });
    raiser.start.mockReturnValueOnce({ stop });
    const scope = new AuthWindowRaiserScope(raiser.start);
    scope.start(630_000);

    expect(() => scope.stop()).not.toThrow();

    expect(stop).toHaveBeenCalledTimes(1);
    expect(scope.active).toBe(false);
  });
});