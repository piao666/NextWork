import { describe, expect, test } from 'vitest';

import {
  buildEnterpriseRefreshTokenUrl,
  EnterpriseAuthEndpoint,
  EnterpriseRefreshTokenError,
} from './enterpriseAuth';

describe('buildEnterpriseRefreshTokenUrl', () => {
  // 2026-10-26 事故把 `/auth/refresh` 的兜底 401 误读成「端点存在」，真正可用的
  // 路径是 `/auth/refresh-token`。这条用例把契约钉死，防止再次拼错。
  test('uses the real refresh-token path, never /auth/refresh', () => {
    const url = new URL(buildEnterpriseRefreshTokenUrl('https://zs-admin-test.maas.com.cn', 'r1'));
    expect(url.pathname).toBe(EnterpriseAuthEndpoint.RefreshToken);
    expect(url.pathname).toBe('/admin-api/system/auth/refresh-token');
    expect(url.pathname).not.toBe('/admin-api/system/auth/refresh');
  });

  test('carries the refresh token as a query parameter (encoded)', () => {
    const url = new URL(buildEnterpriseRefreshTokenUrl('https://zs-admin.maas.com.cn', 'a+b/c'));
    expect(url.origin).toBe('https://zs-admin.maas.com.cn');
    expect(Object.fromEntries(url.searchParams)).toEqual({ refreshToken: 'a+b/c' });
    expect(url.search).toContain('refreshToken=a%2Bb%2Fc');
  });

  test('stays on the admin origin even with a trailing slash', () => {
    const url = new URL(buildEnterpriseRefreshTokenUrl('https://zs-admin-test.maas.com.cn/', 'r1'));
    expect(url.origin).toBe('https://zs-admin-test.maas.com.cn');
    expect(url.pathname).toBe('/admin-api/system/auth/refresh-token');
  });

  test('documents the invalid-token business error contract', () => {
    expect(EnterpriseRefreshTokenError).toEqual({
      InvalidCode: 400,
      InvalidMessage: '无效的刷新令牌',
    });
  });
});
