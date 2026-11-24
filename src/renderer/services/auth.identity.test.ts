import { EnterpriseAuthCode, EnterpriseAuthStorageKey, EnterpriseLoginNextAction } from '@shared/auth/enterpriseAuth';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { store } from '../store';
import { logout, type UserInfo } from '../store/slices/loginSlice';
import { AUTH_USER_STORE_KEY, authService } from './auth';
import { coworkService } from './cowork';
import { websocketService } from './websocket';

vi.mock('./cowork', () => ({
  coworkService: { clearSession: vi.fn(), loadSessions: vi.fn(async () => {}) },
}));

const credentials = {
  userId: 1024, deptId: 216, accessToken: 'test-access', refreshToken: 'test-refresh',
  expiresTime: 1_791_972_000_000,
};
const user: UserInfo = {
  id: '1024', phone: '13800138000', deptId: '216',
  token: credentials.accessToken, refreshToken: credentials.refreshToken,
};
const previousProfile = { yid: 'previous-yid', userId: 'previous-user', phone: '13900139000' };
const currentProfile = { yid: 'current-yid', userId: 'current-user', phone: user.phone };
const values = new Map<string, unknown>();
const apiFetch = vi.fn();
const storeSet = vi.fn(async (key: string, value: unknown) => {
  values.set(key, structuredClone(value));
});
const response = (data: unknown) => ({ ok: true, status: 200, data: { code: EnterpriseAuthCode.Success, data } });

beforeEach(() => {
  values.clear();
  values.set(AUTH_USER_STORE_KEY, previousProfile);
  storeSet.mockClear();
  apiFetch.mockReset();
  store.dispatch(logout());
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(websocketService, 'connect').mockImplementation(() => {});
  vi.spyOn(websocketService, 'disconnect').mockImplementation(() => {});
  vi.spyOn(authService, 'getUserNewapiConfig').mockResolvedValue({ success: true, deptId: 216, nickname: 'Employee' });
  vi.spyOn(authService, 'getEnterpriseBalance').mockResolvedValue({ success: true, balance: 12 });
  vi.stubGlobal('window', {
    electron: {
      api: { fetch: apiFetch },
      store: { get: vi.fn(async (key: string) => values.get(key) ?? null), set: storeSet },
      auth: { getModels: vi.fn(async () => ({ success: true, models: [{ id: 'test-model', name: 'Test model', apiModel: 'test-model' }] })) },
    },
  });
});

afterEach(() => {
  authService.destroy();
  store.dispatch(logout());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('main-process account identity persistence', () => {
  test('keeps the authoritative profile when saving ordinary balance or profile updates', async () => {
    values.set(AUTH_USER_STORE_KEY, currentProfile);
    const updated = { ...user, computeBalance: 24, nickname: 'Updated' };

    await authService.saveUserToConfig(updated);

    expect(storeSet).toHaveBeenCalledExactlyOnceWith(EnterpriseAuthStorageKey.UserConfig, { isLoggedIn: true, userInfo: updated });
    expect(values.get(AUTH_USER_STORE_KEY)).toEqual(currentProfile);
  });

  test('replaces the previous profile before reloading sessions for an explicit account switch', async () => {
    let identityAtReload: unknown;
    vi.mocked(coworkService.loadSessions).mockImplementationOnce(async () => {
      identityAtReload = values.get(AUTH_USER_STORE_KEY);
    });

    await authService.completeAccountSwitch(user);

    expect(values.get(AUTH_USER_STORE_KEY)).toEqual(user);
    expect(identityAtReload).toEqual(user);
    expect(coworkService.loadSessions).toHaveBeenCalledOnce();
  });

  test('leaves the main-process profile intact for the portal login completion path', async () => {
    values.set(AUTH_USER_STORE_KEY, currentProfile);

    await authService.completeAccountSwitch();

    expect(storeSet).not.toHaveBeenCalled();
    expect(values.get(AUTH_USER_STORE_KEY)).toEqual(currentProfile);
    expect(coworkService.loadSessions).toHaveBeenCalledOnce();
  });

  const loginFlows = {
    password: () => authService.passwordLogin('employee', 'test-password'),
    sms: () => authService.smsLoginMultiEnterprise(user.phone, '1234'),
    enterprise: () => authService.confirmEnterpriseSelection('test-prelogin', credentials.deptId, {
      phone: user.phone,
      enterprise: { userId: credentials.userId, deptId: credentials.deptId, nickname: 'Selected', enterpriseName: 'Enterprise', role: 'Member', roleId: 1 },
    }),
  };

  test.each(Object.entries(loginFlows))('%s login replaces the previous identity before connecting', async (_name, login) => {
    apiFetch.mockResolvedValue(response({ ...credentials, nextAction: EnterpriseLoginNextAction.DirectLogin }));
    let identityAtConnect: unknown;
    vi.mocked(websocketService.connect).mockImplementation(() => {
      identityAtConnect = values.get(AUTH_USER_STORE_KEY);
    });

    const result = await login();

    expect(result.success).toBe(true);
    expect(identityAtConnect).toEqual(result.user);
    expect(values.get(AUTH_USER_STORE_KEY)).toEqual(result.user);
    expect(values.get(AUTH_USER_STORE_KEY)).not.toHaveProperty('yid');
    expect(values.get(AUTH_USER_STORE_KEY)).not.toHaveProperty('userId');

    // auth:getUser may enrich the new identity after login. Routine saves must not undo it.
    values.set(AUTH_USER_STORE_KEY, currentProfile);
    await authService.saveUserToConfig({ ...result.user!, computeBalance: 24 });
    expect(values.get(AUTH_USER_STORE_KEY)).toEqual(currentProfile);
  });

  test('clears the newly persisted identity when the enterprise model gate fails', async () => {
    apiFetch.mockResolvedValue(response(credentials));
    vi.mocked(window.electron.auth.getModels).mockResolvedValue({ success: false, error: 'OPENCLAW_CONFIG_SYNC_FAILED' });

    const result = await authService.smsLoginMultiEnterprise(user.phone, '1234');

    expect(result.success).toBe(false);
    expect(values.get(AUTH_USER_STORE_KEY)).toBeNull();
    expect(values.get(EnterpriseAuthStorageKey.Tokens)).toBeNull();
    expect(websocketService.connect).not.toHaveBeenCalled();
  });

  test('does not replace an identity while SMS enterprise selection is still pending', async () => {
    apiFetch.mockResolvedValue(response({
      nextAction: EnterpriseLoginNextAction.SelectEnterprise,
      preLoginToken: 'test-prelogin', enterprises: [{ deptId: 216 }],
    }));

    const result = await authService.smsLoginMultiEnterprise(user.phone, '1234');

    expect(result.nextAction).toBe(EnterpriseLoginNextAction.SelectEnterprise);
    expect(values.get(AUTH_USER_STORE_KEY)).toEqual(previousProfile);
    expect(storeSet).not.toHaveBeenCalled();
  });

  test('does not replace the previous identity when an in-flight enterprise login is cancelled', async () => {
    apiFetch.mockResolvedValue(response(credentials));
    let resolveProfile!: (profile: Awaited<ReturnType<typeof authService.getUserNewapiConfig>>) => void;
    vi.mocked(authService.getUserNewapiConfig).mockReturnValueOnce(new Promise(resolve => { resolveProfile = resolve; }));
    const pending = authService.smsLoginMultiEnterprise(user.phone, '1234');
    await vi.waitFor(() => expect(authService.getUserNewapiConfig).toHaveBeenCalledOnce());

    authService.cancelEnterpriseLogin();
    resolveProfile({ success: true, deptId: credentials.deptId });

    expect(await pending).toMatchObject({ success: false, cancelled: true });
    expect(values.get(AUTH_USER_STORE_KEY)).toEqual(previousProfile);
    expect(storeSet).not.toHaveBeenCalled();
  });

  test('replaces the previous identity in the legacy single-enterprise SMS login', async () => {
    apiFetch.mockResolvedValue(response(credentials));
    let identityAtConnect: unknown;
    vi.mocked(websocketService.connect).mockImplementation(() => {
      identityAtConnect = values.get(AUTH_USER_STORE_KEY);
      // A subsequent profile refresh must survive the later deptId save in smsLogin.
      values.set(AUTH_USER_STORE_KEY, currentProfile);
    });

    const result = await authService.smsLogin(user.phone, '1234');

    expect(result.success).toBe(true);
    expect(identityAtConnect).toMatchObject({ id: user.id, phone: user.phone, token: user.token });
    expect(identityAtConnect).not.toHaveProperty('yid');
    expect(storeSet.mock.calls.filter(([key]) => key === AUTH_USER_STORE_KEY)).toHaveLength(1);
    expect(values.get(AUTH_USER_STORE_KEY)).toEqual(currentProfile);
  });
});
