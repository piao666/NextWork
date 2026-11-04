import { expect, test, vi } from 'vitest';

import { AuthRefreshFailureKind, AuthRefreshOutcome, AuthRefreshReason } from '../../shared/auth/constants';
import { EnterpriseAuthEndpoint } from '../../shared/auth/enterpriseAuth';
import { AuthSessionManager, type AuthTokens } from './authSessionManager';

const createManager = (fetch: (url: string, init?: RequestInit) => Promise<Response>) => {
  let tokens: AuthTokens = { accessToken: 'old-access', refreshToken: 'refresh+/=&?' };
  const onTerminalFailure = vi.fn();
  const manager = new AuthSessionManager({
    getTokens: () => tokens,
    saveTokens: next => { tokens = next; },
    getRefreshUrl: refreshToken => {
      const url = new URL(EnterpriseAuthEndpoint.RefreshToken, 'https://admin.example.test');
      url.searchParams.set('refreshToken', refreshToken);
      return url.toString();
    },
    buildRefreshRequestBody: () => '{}',
    fetch,
    onTerminalFailure,
  });
  return { manager, onTerminalFailure, getTokens: () => tokens };
};

test('passive refresh sends the captured refresh credential in the query and retries the request', async () => {
  const fetch = vi.fn(async (url: string, options?: RequestInit) => {
    const endpoint = new URL(url);
    if (endpoint.pathname === EnterpriseAuthEndpoint.RefreshToken) {
      expect(endpoint.searchParams.get('refreshToken')).toBe('refresh+/=&?');
      expect(options?.method).toBe('POST');
      return Response.json({ code: 0, data: { accessToken: 'new-access', refreshToken: 'new-refresh' } });
    }
    return new Response(null, { status: new Headers(options?.headers).get('Authorization') === 'Bearer new-access' ? 200 : 401 });
  });
  const { manager, onTerminalFailure, getTokens } = createManager(fetch);

  const response = await manager.fetchWithAuth('https://app.example.test/api/user/profile-summary');

  expect(response.status).toBe(200);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(getTokens()).toEqual({ accessToken: 'new-access', refreshToken: 'new-refresh' });
  expect(onTerminalFailure).not.toHaveBeenCalled();
});

test('a verified invalid refresh credential still expires the session', async () => {
  const { manager, onTerminalFailure } = createManager(async () => Response.json({ code: 400, msg: '无效的刷新令牌' }));
  await expect(manager.refresh(AuthRefreshReason.Passive)).resolves.toMatchObject({
    outcome: AuthRefreshOutcome.TerminalFailure,
    failureKind: AuthRefreshFailureKind.Rejected,
  });
  expect(onTerminalFailure).toHaveBeenCalledOnce();
});

test.each(['请求参数缺失:refreshToken', 'temporary upstream error'])('generic bad requests do not erase credentials: %s', async message => {
  const { manager, onTerminalFailure } = createManager(async () => Response.json({ code: 400, msg: message }));
  await expect(manager.refresh(AuthRefreshReason.Passive)).resolves.toMatchObject({ outcome: AuthRefreshOutcome.TransientFailure });
  expect(onTerminalFailure).not.toHaveBeenCalled();
});
