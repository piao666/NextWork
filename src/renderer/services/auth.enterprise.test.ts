import { EnterpriseAuthCode, EnterpriseAuthEndpoint, EnterpriseAuthStorageKey, EnterpriseLoginNextAction } from '@shared/auth/enterpriseAuth';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { store } from '../store';
import { setLoggedOut } from '../store/slices/authSlice';
import { loginSuccess, logout as clearLogin } from '../store/slices/loginSlice';
import { authService } from './auth';
import { EnterpriseAuthOperation, EnterpriseAuthOutcome, EnterpriseAuthStage } from './enterpriseAuthDiagnostics';
import { i18nService } from './i18n';
import { websocketService } from './websocket';

const credentials = { userId: 1024, deptId: 216, accessToken: 'test-access', refreshToken: 'test-refresh', expiresTime: '2026-10-14 18:00:00' };
const apiFetch = vi.fn();
const values = new Map<string, unknown>();
const storeSet = vi.fn(async (key: string, value: unknown) => { values.set(key, value); });
const response = (data: unknown, code: number = EnterpriseAuthCode.Success, msg = '') => ({ ok: true, status: 200, data: { code, msg, data } });
const loginDiagnostics = () => [
  ...vi.mocked(console.log).mock.calls,
  ...vi.mocked(console.warn).mock.calls,
  ...vi.mocked(console.error).mock.calls,
].filter(([output]) => typeof output === 'string' && output.startsWith('[EnterpriseAuth] '))
  .map(([output]) => JSON.parse(String(output).replace(/^\[EnterpriseAuth\] /, '')));

beforeEach(() => {
  apiFetch.mockReset();
  storeSet.mockClear();
  values.clear();
  store.dispatch(clearLogin());
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(websocketService, 'connect').mockImplementation(() => {});
  vi.spyOn(websocketService, 'disconnect').mockImplementation(() => {});
  vi.spyOn(authService, 'getUserNewapiConfig').mockResolvedValue({ success: true, username: 'employee', deptId: 216, nickname: 'Employee', apiKey: 'model-key', apiUrl: 'https://models.example.test' });
  vi.spyOn(authService, 'getEnterpriseBalance').mockResolvedValue({ success: true, balance: 12 });
  vi.stubGlobal('window', {
    electron: {
      api: { fetch: apiFetch },
      store: { get: vi.fn(async (key: string) => values.get(key) ?? null), set: storeSet },
      auth: { getModels: vi.fn(async () => ({ success: true, models: [{ id: 'test-model', name: 'Test model', apiModel: 'test-model', contextWindow: 100000 }] })) },
    },
  });
});

afterEach(() => {
  authService.destroy();
  store.dispatch(clearLogin());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('enterprise login integration', () => {
  test.each([true, false])('limits access token console output to development mode: %s', async developmentMode => {
    vi.stubEnv('DEV', developmentMode);
    const fromRenderer = vi.fn();
    vi.stubGlobal('window', { electron: { ...window.electron, log: { fromRenderer } } });
    apiFetch.mockResolvedValue(response({ ...credentials, nextAction: EnterpriseLoginNextAction.DirectLogin }));

    expect(await authService.passwordLogin('employee', '123456')).toMatchObject({ success: true });

    const credentialOutput = vi.mocked(console.log).mock.calls.filter(([message]) => message === '[EnterpriseAuthDebug] accessToken:');
    expect(credentialOutput).toEqual(developmentMode ? [['[EnterpriseAuthDebug] accessToken:', credentials.accessToken]] : []);
    const consoleOutput = JSON.stringify(vi.mocked(console.log).mock.calls);
    expect(consoleOutput).not.toContain(credentials.refreshToken);
    if (!developmentMode) expect(consoleOutput).not.toContain(credentials.accessToken);
    expect(JSON.stringify(fromRenderer.mock.calls)).not.toContain(credentials.accessToken);
    expect(JSON.stringify(fromRenderer.mock.calls)).not.toContain(credentials.refreshToken);
  });

  test('does not print an access token when login session initialization fails', async () => {
    vi.stubEnv('DEV', true);
    vi.mocked(authService.getUserNewapiConfig).mockResolvedValue({ success: false });
    apiFetch.mockResolvedValue(response({ ...credentials, nextAction: EnterpriseLoginNextAction.DirectLogin }));

    expect(await authService.passwordLogin('employee', '123456')).toMatchObject({ success: false });
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(credentials.accessToken);
    expect(console.log).not.toHaveBeenCalledWith('[EnterpriseAuthDebug] accessToken:', expect.anything());
  });

  test.each([credentials.expiresTime, 1_791_972_000_000, 1_791_972_000])('completes password login with backend expiry %s', async expiresTime => {
    apiFetch.mockResolvedValue(response({ ...credentials, expiresTime, nextAction: EnterpriseLoginNextAction.DirectLogin }));
    const result = await authService.passwordLogin('employee', '123456');
    expect(result).toMatchObject({ success: true, user: { expiresTime, username: 'employee', phone: '' } });
    expect(authService.getUserNewapiConfig).toHaveBeenCalledExactlyOnceWith(credentials.userId, credentials.accessToken);
    expect(values.get(EnterpriseAuthStorageKey.UserConfig)).toMatchObject({ isLoggedIn: true, userInfo: { expiresTime } });
    expect(websocketService.connect).toHaveBeenCalledExactlyOnceWith(credentials.accessToken);
    expect(loginDiagnostics()).toContainEqual(expect.objectContaining({ stage: EnterpriseAuthStage.Session, outcome: EnterpriseAuthOutcome.Succeeded }));
    expect(loginDiagnostics().some(entry => entry.outcome === EnterpriseAuthOutcome.Failed)).toBe(false);
  });

  test.each([EnterpriseLoginNextAction.DirectLogin, null])('keeps SMS direct login with numeric expiry and nextAction %s', async nextAction => {
    const expiresTime = 1_791_972_000_000;
    apiFetch.mockResolvedValue(response({ ...credentials, expiresTime, nextAction }));
    const result = await authService.smsLoginMultiEnterprise('13800138000', '1234');
    expect(result).toMatchObject({ success: true, user: { phone: '13800138000', expiresTime } });
    expect(values.get(EnterpriseAuthStorageKey.UserConfig)).toMatchObject({ isLoggedIn: true, userInfo: { expiresTime } });
    expect(window.electron.auth.getModels).toHaveBeenCalledOnce();
    expect(websocketService.connect).toHaveBeenCalledOnce();
  });

  test('completes SMS enterprise selection with numeric expiry without adding a model gate', async () => {
    const expiresTime = 1_791_972_000_000;
    const enterprise = { userId: 1024, deptId: 216, nickname: 'Selected', enterpriseName: 'Enterprise', role: '普通角色', roleId: 2 };
    apiFetch.mockResolvedValue(response({ ...credentials, expiresTime }));
    const result = await authService.confirmEnterpriseSelection('prelogin', 216, { phone: '13800138000', enterprise });
    expect(result).toMatchObject({ success: true, user: { nickname: 'Selected', phone: '13800138000', expiresTime } });
    expect(values.get(EnterpriseAuthStorageKey.UserConfig)).toMatchObject({ isLoggedIn: true, userInfo: { expiresTime } });
    expect(window.electron.auth.getModels).not.toHaveBeenCalled();
    expect(websocketService.connect).toHaveBeenCalledOnce();
  });

  test('completes password login without a phone and preserves the authentication model gate', async () => {
    apiFetch.mockResolvedValue(response({ ...credentials, nextAction: EnterpriseLoginNextAction.DirectLogin }));
    const result = await authService.passwordLogin('employee', '123456');
    expect(result.success).toBe(true);
    expect(result.user).toMatchObject({ id: '1024', deptId: '216', username: 'employee', phone: '' });
    expect(values.get(EnterpriseAuthStorageKey.UserConfig)).toMatchObject({ isLoggedIn: true, userInfo: result.user });
    expect(websocketService.connect).toHaveBeenCalledExactlyOnceWith(credentials.accessToken);
    expect(window.electron.auth.getModels).toHaveBeenCalledOnce();
    const completion = loginDiagnostics().filter(entry => entry.stage === EnterpriseAuthStage.Session && entry.outcome === EnterpriseAuthOutcome.Succeeded);
    expect(completion).toHaveLength(1);
    expect(completion[0]).toMatchObject({ operation: EnterpriseAuthOperation.PasswordLogin, userId: 1024, deptId: 216 });
  });

  test.each([EnterpriseLoginNextAction.DirectLogin, null])('keeps SMS direct login compatible with nextAction %s', async nextAction => {
    apiFetch.mockResolvedValue(response({ ...credentials, nextAction }));
    const result = await authService.smsLoginMultiEnterprise('13800138000', '1234');
    expect(result.user).toMatchObject({ phone: '13800138000', deptId: '216' });
    expect(JSON.parse(apiFetch.mock.calls[0][0].body)).toEqual({ mobile: '13800138000', code: '1234', loginChannel: '3' });
    expect(new URL(apiFetch.mock.calls[0][0].url).pathname).toBe(EnterpriseAuthEndpoint.SmsLogin);
  });

  test('does not persist the SMS enterprise selection response until selection is confirmed', async () => {
    const enterprise = { userId: 1024, deptId: 216, nickname: 'Selected', enterpriseName: 'Enterprise', role: '普通角色', roleId: 2 };
    apiFetch.mockResolvedValueOnce(response({ nextAction: EnterpriseLoginNextAction.SelectEnterprise, preLoginToken: 'prelogin', enterprises: [enterprise] }));
    expect(await authService.smsLoginMultiEnterprise('13800138000', '1234')).toMatchObject({ success: true, nextAction: EnterpriseLoginNextAction.SelectEnterprise });
    expect(storeSet).not.toHaveBeenCalled();
    expect(websocketService.connect).not.toHaveBeenCalled();
    expect(loginDiagnostics()).toContainEqual(expect.objectContaining({ stage: EnterpriseAuthStage.EnterpriseSelection, outcome: EnterpriseAuthOutcome.Required }));
    expect(loginDiagnostics().some(entry => entry.stage === EnterpriseAuthStage.Session && entry.outcome === EnterpriseAuthOutcome.Succeeded)).toBe(false);
    apiFetch.mockResolvedValueOnce(response(credentials));
    const confirmed = await authService.confirmEnterpriseSelection('prelogin', 216, { phone: '13800138000', enterprise });
    expect(confirmed.user).toMatchObject({ nickname: 'Selected', enterpriseName: 'Enterprise', phone: '13800138000' });
    expect(window.electron.auth.getModels).not.toHaveBeenCalled();
    expect(websocketService.connect).toHaveBeenCalledOnce();
  });

  test('uses the explicit pre-login expiry code', async () => {
    apiFetch.mockResolvedValue(response(null, EnterpriseAuthCode.PreLoginExpired, '请重新登录'));
    expect(await authService.confirmEnterpriseSelection('expired', 216)).toMatchObject({ success: false, needRelogin: true, message: '请重新登录' });
    expect(storeSet).not.toHaveBeenCalled();
  });

  test('cancels in-flight password login without persisting its response', async () => {
    let resolveResponse!: (value: ReturnType<typeof response>) => void;
    apiFetch.mockReturnValue(new Promise(resolve => { resolveResponse = resolve; }));
    const request = authService.passwordLogin('employee', '123456');
    authService.cancelEnterpriseLogin();
    resolveResponse(response({ ...credentials, nextAction: EnterpriseLoginNextAction.DirectLogin }));
    expect(await request).toMatchObject({ success: false, cancelled: true });
    expect(storeSet).not.toHaveBeenCalled();
    expect(loginDiagnostics()).toContainEqual(expect.objectContaining({ outcome: EnterpriseAuthOutcome.Cancelled }));
  });

  test('logs profile rejection separately from successful password authentication', async () => {
    apiFetch.mockResolvedValue(response({ ...credentials, nextAction: EnterpriseLoginNextAction.DirectLogin }));
    vi.mocked(authService.getUserNewapiConfig).mockResolvedValue({ success: false, code: 403, httpStatus: 200, message: '无权读取用户资料' });
    expect(await authService.passwordLogin('employee', '123456')).toMatchObject({ success: false });
    expect(loginDiagnostics()).toContainEqual(expect.objectContaining({ stage: EnterpriseAuthStage.Profile, outcome: EnterpriseAuthOutcome.Failed, code: 403, httpStatus: 200, message: '无权读取用户资料' }));
    expect(storeSet).not.toHaveBeenCalled();
    expect(loginDiagnostics().some(entry => entry.stage === EnterpriseAuthStage.Session && entry.outcome === EnterpriseAuthOutcome.Succeeded)).toBe(false);
  });

  test('retains the persistence failure stage and safely reports the underlying cause', async () => {
    apiFetch.mockResolvedValue(response({ ...credentials, nextAction: EnterpriseLoginNextAction.DirectLogin }));
    storeSet.mockImplementationOnce(async () => { throw new Error(`storage failed for accessToken=${credentials.accessToken}`); });
    expect(await authService.passwordLogin('employee', '123456')).toMatchObject({ success: false });
    const failure = loginDiagnostics().find(entry => entry.stage === EnterpriseAuthStage.Persistence && entry.outcome === EnterpriseAuthOutcome.Failed);
    expect(failure?.error).toContain('storage failed');
    expect(failure?.error).not.toContain(credentials.accessToken);
    expect(websocketService.connect).not.toHaveBeenCalled();
  });

  test('reports a model gate failure without mistaking token issuance for completed login', async () => {
    apiFetch.mockResolvedValue(response({ ...credentials, nextAction: EnterpriseLoginNextAction.DirectLogin }));
    vi.mocked(window.electron.auth.getModels).mockResolvedValue({ success: false, error: 'OPENCLAW_CONFIG_SYNC_FAILED' });
    expect(await authService.passwordLogin('employee', '123456')).toMatchObject({ success: false });
    expect(loginDiagnostics()).toContainEqual(expect.objectContaining({ stage: EnterpriseAuthStage.Models, outcome: EnterpriseAuthOutcome.Failed }));
    expect(loginDiagnostics().some(entry => entry.stage === EnterpriseAuthStage.Session && entry.outcome === EnterpriseAuthOutcome.Succeeded)).toBe(false);
  });
});

describe('enterprise balance session ownership', () => {
  test('keeps a balance response while the enterprise session is unchanged', async () => {
    vi.mocked(authService.getEnterpriseBalance).mockRestore();
    apiFetch.mockResolvedValue(response({ balance: 24 }));
    expect(await authService.getEnterpriseBalance(credentials.deptId, credentials.accessToken)).toEqual({ success: true, balance: 24 });
  });

  test('discards a balance response arriving after the enterprise session is cancelled', async () => {
    vi.mocked(authService.getEnterpriseBalance).mockRestore();
    const user = { id: '1024', deptId: '216', phone: '', token: credentials.accessToken };
    store.dispatch(loginSuccess(user));
    let resolveResponse!: (value: ReturnType<typeof response>) => void;
    apiFetch.mockReturnValue(new Promise(resolve => { resolveResponse = resolve; }));
    const request = authService.getEnterpriseBalance(credentials.deptId, credentials.accessToken);
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledOnce());
    authService.cancelEnterpriseLogin();
    expect(store.getState().login.userInfo).toEqual(user);
    resolveResponse(response({ balance: 24 }));
    expect(await request).toEqual({ success: false });
    expect(storeSet).not.toHaveBeenCalled();
  });

  test('logout invalidates a pending balance refresh and keeps persisted login cleared', async () => {
    vi.mocked(authService.getEnterpriseBalance).mockRestore();
    const user = { id: '1024', deptId: '216', phone: '', token: credentials.accessToken };
    store.dispatch(setLoggedOut());
    store.dispatch(loginSuccess(user));
    values.set(EnterpriseAuthStorageKey.UserConfig, { isLoggedIn: true, userInfo: user });
    vi.stubGlobal('window', {
      electron: {
        ...window.electron,
        store: { ...window.electron.store, remove: vi.fn(async (key: string) => { values.delete(key); }) },
        auth: { ...window.electron.auth, logout: vi.fn(async () => {}) },
      },
    });
    let resolveResponse!: (value: ReturnType<typeof response>) => void;
    apiFetch.mockReturnValueOnce(new Promise(resolve => { resolveResponse = resolve; })).mockResolvedValue(response(true));
    const request = authService.getEnterpriseBalance(credentials.deptId, credentials.accessToken);
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledOnce());
    await authService.logout();
    resolveResponse(response({ balance: 24 }));
    expect(await request).toEqual({ success: false });
    expect(store.getState().login).toMatchObject({ isLoggedIn: false, userInfo: null });
    expect(values.get(EnterpriseAuthStorageKey.UserConfig)).toEqual({ isLoggedIn: false, userInfo: null });
    expect(window.electron.auth.logout).toHaveBeenCalledOnce();
  });
});

describe('own password update integration', () => {
  const user = { id: '1024', deptId: '216', phone: '', username: 'employee', token: credentials.accessToken, refreshToken: credentials.refreshToken };

  test('correlates a confirmed update with the current user without logging passwords', async () => {
    store.dispatch(loginSuccess(user));
    apiFetch.mockResolvedValue(response(true));
    expect(await authService.updateOwnPassword({ oldPassword: '123456', newPassword: 'Nextwork123' })).toEqual({ success: true });
    const entries = loginDiagnostics();
    const completed = entries.find(entry => entry.stage === EnterpriseAuthStage.PasswordUpdate && entry.outcome === EnterpriseAuthOutcome.Succeeded);
    expect(completed).toMatchObject({ operation: EnterpriseAuthOperation.UpdatePassword, userId: 1024, deptId: 216 });
    expect(entries.every(entry => entry.requestId === completed.requestId)).toBe(true);
    expect(entries).toContainEqual(expect.objectContaining({ stage: EnterpriseAuthStage.Response, httpStatus: 200, code: EnterpriseAuthCode.Success, responseShape: { bodyType: 'object', codeType: 'number', dataType: 'boolean', dataValue: true } }));
    for (const secret of ['123456', 'Nextwork123', user.username, user.token]) expect(JSON.stringify(entries)).not.toContain(secret);
    expect(storeSet).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledOnce();
  });

  test('backend password errors leave the current login intact', async () => {
    store.dispatch(loginSuccess(user));
    const forceLogout = vi.spyOn(authService, 'forceLogout').mockResolvedValue();
    apiFetch.mockResolvedValue(response(null, EnterpriseAuthCode.InvalidOldPassword, '用户密码校验失败'));
    expect(await authService.updateOwnPassword({ oldPassword: 'wrong', newPassword: 'Nextwork123' })).toMatchObject({ success: false, message: '用户密码校验失败' });
    expect(store.getState().login.isLoggedIn).toBe(true);
    expect(forceLogout).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledOnce();
    expect(loginDiagnostics()).toContainEqual(expect.objectContaining({ operation: EnterpriseAuthOperation.UpdatePassword, outcome: EnterpriseAuthOutcome.Failed, code: EnterpriseAuthCode.InvalidOldPassword }));
    expect(loginDiagnostics().some(entry => entry.outcome === EnterpriseAuthOutcome.Succeeded)).toBe(false);
  });

  test('genuine expiry uses the existing forced logout path', async () => {
    store.dispatch(loginSuccess(user));
    const forceLogout = vi.spyOn(authService, 'forceLogout').mockResolvedValue();
    apiFetch.mockResolvedValue(response(null, EnterpriseAuthCode.Unauthorized, 'expired'));
    await authService.updateOwnPassword({ oldPassword: '123456', newPassword: 'Nextwork123' });
    expect(forceLogout).toHaveBeenCalledExactlyOnceWith(i18nService.t('enterpriseAuthLoginExpired'));
  });

  test('ignores an old password update response after switching accounts', async () => {
    store.dispatch(loginSuccess(user));
    let resolveResponse!: (value: ReturnType<typeof response>) => void;
    apiFetch.mockReturnValue(new Promise(resolve => { resolveResponse = resolve; }));
    const forceLogout = vi.spyOn(authService, 'forceLogout').mockResolvedValue();
    const request = authService.updateOwnPassword({ oldPassword: '123456', newPassword: 'Nextwork123' });
    store.dispatch(loginSuccess({ ...user, id: '2048', token: 'new-account-token' }));
    resolveResponse(response(null, EnterpriseAuthCode.Unauthorized));
    expect(await request).toMatchObject({ success: false, cancelled: true });
    expect(forceLogout).not.toHaveBeenCalled();
    expect(loginDiagnostics()).toContainEqual(expect.objectContaining({ stage: EnterpriseAuthStage.PasswordUpdate, outcome: EnterpriseAuthOutcome.Cancelled }));
  });

  test('does not claim an update succeeded after logout starts but before the user is cleared', async () => {
    store.dispatch(loginSuccess(user));
    let resolveResponse!: (value: ReturnType<typeof response>) => void;
    apiFetch.mockReturnValue(new Promise(resolve => { resolveResponse = resolve; }));
    const request = authService.updateOwnPassword({ oldPassword: '123456', newPassword: 'Nextwork123' });
    authService.cancelEnterpriseLogin();
    expect(store.getState().login.userInfo).toEqual(user);
    resolveResponse(response(true));
    expect(await request).toMatchObject({ success: false, cancelled: true });
    expect(loginDiagnostics()).toContainEqual(expect.objectContaining({ stage: EnterpriseAuthStage.PasswordUpdate, outcome: EnterpriseAuthOutcome.Cancelled }));
    expect(loginDiagnostics().some(entry => entry.stage === EnterpriseAuthStage.PasswordUpdate && entry.outcome === EnterpriseAuthOutcome.Succeeded)).toBe(false);
  });
});
