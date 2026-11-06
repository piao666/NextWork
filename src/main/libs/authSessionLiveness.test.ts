import { describe, expect, test } from 'vitest';

import {
  AuthSessionLiveness,
  judgeEnterpriseBalanceLiveness,
  probeAuthSessionLiveness,
} from './authSessionLiveness';

describe('judgeEnterpriseBalanceLiveness', () => {
  test('envelope code 0 means alive (report: 42/42 code:0 whole day)', () => {
    expect(
      judgeEnterpriseBalanceLiveness(200, { code: 0, data: { balance: 9206.36 } }),
    ).toBe(AuthSessionLiveness.Alive);
  });

  test('zs-admin rejects a dead session inside HTTP 200: code 401 账号未登录', () => {
    expect(
      judgeEnterpriseBalanceLiveness(200, { code: 401, msg: '账号未登录' }),
    ).toBe(AuthSessionLiveness.Dead);
  });

  test('hard HTTP 401 and known rejection envelope codes are dead', () => {
    expect(judgeEnterpriseBalanceLiveness(401, null)).toBe(AuthSessionLiveness.Dead);
    expect(judgeEnterpriseBalanceLiveness(200, { code: 40100 })).toBe(AuthSessionLiveness.Dead);
    expect(judgeEnterpriseBalanceLiveness(200, { code: 40101 })).toBe(AuthSessionLiveness.Dead);
  });

  test('anything inconclusive (5xx, other codes, malformed body) is unknown, not dead', () => {
    expect(judgeEnterpriseBalanceLiveness(503, null)).toBe(AuthSessionLiveness.Unknown);
    expect(judgeEnterpriseBalanceLiveness(200, { code: 500, msg: 'server error' }))
      .toBe(AuthSessionLiveness.Unknown);
    expect(judgeEnterpriseBalanceLiveness(200, null)).toBe(AuthSessionLiveness.Unknown);
    expect(judgeEnterpriseBalanceLiveness(200, 'not-an-envelope')).toBe(AuthSessionLiveness.Unknown);
    // 网关层偶发 403 不作为死亡证据（与 authSessionManager 的 403 谨慎处理对齐）。
    expect(judgeEnterpriseBalanceLiveness(403, null)).toBe(AuthSessionLiveness.Unknown);
  });
});

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('probeAuthSessionLiveness', () => {
  const baseInput = {
    fetchFn: async () => jsonResponse(200, { code: 0 }),
    baseUrl: 'https://zs-admin-test.maas.com.cn',
    departmentId: '142',
    accessToken: 'opaque-token',
  };

  test('probes the balance endpoint with Bearer token and tenant-id', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const liveness = await probeAuthSessionLiveness({
      ...baseInput,
      fetchFn: async (url, init) => {
        calls.push({ url, init });
        return jsonResponse(200, { code: 0, data: { balance: 1 } });
      },
    });
    expect(liveness).toBe(AuthSessionLiveness.Alive);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      'https://zs-admin-test.maas.com.cn/admin-api/system/enterprise/balance?id=142',
    );
    const headers = new Headers(calls[0].init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer opaque-token');
    expect(headers.get('tenant-id')).toBe('1');
    expect(calls[0].init?.method).toBe('GET');
  });

  test('trims trailing slashes from the base url', async () => {
    const calls: Array<string> = [];
    await probeAuthSessionLiveness({
      ...baseInput,
      baseUrl: 'https://zs-admin-test.maas.com.cn//',
      fetchFn: async (url) => {
        calls.push(url);
        return jsonResponse(200, { code: 0 });
      },
    });
    expect(calls[0]).toBe(
      'https://zs-admin-test.maas.com.cn/admin-api/system/enterprise/balance?id=142',
    );
  });

  test('dead envelope keeps the session-death verdict', async () => {
    const liveness = await probeAuthSessionLiveness({
      ...baseInput,
      fetchFn: async () => jsonResponse(200, { code: 401, msg: '账号未登录' }),
    });
    expect(liveness).toBe(AuthSessionLiveness.Dead);
  });

  test('network errors and malformed responses are unknown', async () => {
    expect(
      await probeAuthSessionLiveness({
        ...baseInput,
        fetchFn: async () => { throw new Error('socket hang up'); },
      }),
    ).toBe(AuthSessionLiveness.Unknown);

    expect(
      await probeAuthSessionLiveness({
        ...baseInput,
        fetchFn: async () => new Response('<html>bad gateway</html>', { status: 502 }),
      }),
    ).toBe(AuthSessionLiveness.Unknown);
  });

  test('times out to unknown instead of hanging the terminal-failure path', async () => {
    const liveness = await probeAuthSessionLiveness({
      ...baseInput,
      timeoutMs: 10,
      fetchFn: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('The operation was aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    });
    expect(liveness).toBe(AuthSessionLiveness.Unknown);
  });
});
