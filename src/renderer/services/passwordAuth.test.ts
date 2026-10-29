import { ENTERPRISE_AUTH_TIMEOUT_MS, EnterpriseAuthCode, EnterpriseAuthEndpoint, EnterpriseLoginNextAction } from '@shared/auth/enterpriseAuth';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { EnterpriseAuthOutcome, EnterpriseAuthStage } from './enterpriseAuthDiagnostics';
import { i18nService } from './i18n';
import { requestOwnPasswordUpdate, requestPasswordLogin } from './passwordAuth';

const apiFetch = vi.fn();
const credentials = {
  userId: 1024,
  deptId: 216,
  accessToken: 'test-access-token',
  refreshToken: 'test-refresh-token',
  expiresTime: '2026-10-14 18:00:00',
  nextAction: EnterpriseLoginNextAction.DirectLogin,
};
const response = (data: unknown, code: number = EnterpriseAuthCode.Success, msg = '') => ({
  ok: true, status: 200, data: { code, msg, data },
});

beforeEach(() => {
  apiFetch.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('window', { electron: { api: { fetch: apiFetch } } });
});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('password login transport', () => {
  test.each([credentials.expiresTime, 1_791_972_000_000, 1_791_972_000])('accepts and preserves the backend expiry value %s', async expiresTime => {
    const data = { ...credentials, expiresTime };
    apiFetch.mockResolvedValue(response(data));
    expect(await requestPasswordLogin({ username: 'employee', password: '123456' })).toEqual({ success: true, data });
    expect(console.error).not.toHaveBeenCalled();
  });

  test('identifies the exact incompatible response field in diagnostics without declaring login success', async () => {
    apiFetch.mockResolvedValue(response({ ...credentials, expiresTime: -1 }));
    expect(await requestPasswordLogin({ username: 'employee', password: '123456' })).toMatchObject({ success: false, message: i18nService.t('enterpriseAuthInvalidResponse') });
    const output = String(vi.mocked(console.error).mock.calls[0][0]);
    const diagnostic = JSON.parse(output.replace(/^\[EnterpriseAuth\] /, ''));
    expect(diagnostic).toMatchObject({ stage: EnterpriseAuthStage.Response, outcome: EnterpriseAuthOutcome.Failed, httpStatus: 200, code: 0, invalidFields: ['expiresTime'], responseShape: { expiresTimeType: 'number' } });
    expect(output).not.toContain(credentials.accessToken);
    expect(output).not.toContain(credentials.refreshToken);
  });

  test.each([null, undefined, '', '   ', 0, -1, NaN, Infinity, -Infinity, true, {}, []])('rejects an invalid expiry value %j', async expiresTime => {
    apiFetch.mockResolvedValue(response({ ...credentials, expiresTime }));
    expect(await requestPasswordLogin({ username: 'employee', password: '123456' })).toMatchObject({ success: false, message: i18nService.t('enterpriseAuthInvalidResponse') });
  });

  test('uses the enterprise endpoint anonymously and does not transform the password', async () => {
    apiFetch.mockResolvedValue(response(credentials));
    expect(await requestPasswordLogin({ username: ' zhang3_214 ', password: ' 123456 ' })).toEqual({ success: true, data: credentials });
    const [options] = apiFetch.mock.calls[0];
    expect(new URL(options.url).pathname).toBe(EnterpriseAuthEndpoint.PasswordLogin);
    expect(options).toMatchObject({ method: 'POST', noAuth: true, timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS });
    expect(options.headers).not.toHaveProperty('Authorization');
    expect(JSON.parse(options.body)).toEqual({ username: 'zhang3_214', password: ' 123456 ' });
    expect(apiFetch).toHaveBeenCalledOnce();
  });

  test.each([EnterpriseAuthCode.InvalidCredentials, EnterpriseAuthCode.EnterpriseDisabled, EnterpriseAuthCode.UserDisabled])('preserves the backend message for business error %s', async code => {
    const message = '  后端明确的错误说明  ';
    apiFetch.mockResolvedValue(response(null, code, message));
    expect(await requestPasswordLogin({ username: 'employee', password: '123456' })).toEqual({ success: false, code, message });
  });

  test.each([
    null,
    { ...credentials, nextAction: EnterpriseLoginNextAction.SelectEnterprise },
    { ...credentials, userId: null },
    { ...credentials, deptId: 0 },
    { ...credentials, accessToken: '' },
    { ...credentials, refreshToken: null },
    { ...credentials, expiresTime: null },
  ])('rejects an incomplete or incompatible successful response', async data => {
    apiFetch.mockResolvedValue(response(data));
    expect(await requestPasswordLogin({ username: 'employee', password: '123456' })).toMatchObject({
      success: false, message: i18nService.t('enterpriseAuthInvalidResponse'),
    });
  });

  test('does not send invalid local credentials', async () => {
    expect((await requestPasswordLogin({ username: ' ', password: '123456' })).success).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  test('uses a fallback for malformed errors and distinguishes timeouts', async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: { code: EnterpriseAuthCode.InvalidCredentials, msg: {} } });
    expect(await requestPasswordLogin({ username: 'employee', password: '123456' })).toMatchObject({ message: i18nService.t('enterpriseAuthLoginFailed') });
    apiFetch.mockResolvedValue({ ok: false, status: 0, statusText: 'TimeoutError', data: null });
    expect(await requestPasswordLogin({ username: 'employee', password: '123456' })).toMatchObject({ message: i18nService.t('enterpriseAuthLoginTimeout') });
  });
});

describe('own password update transport', () => {
  test('sends only old and new passwords with the current bearer token', async () => {
    apiFetch.mockResolvedValue(response(true));
    expect(await requestOwnPasswordUpdate({ oldPassword: '123456', newPassword: 'NewPass123' }, credentials.accessToken)).toEqual({ success: true });
    const [options] = apiFetch.mock.calls[0];
    expect(new URL(options.url).pathname).toBe(EnterpriseAuthEndpoint.UpdateOwnPassword);
    expect(options).toMatchObject({ method: 'PUT', timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS });
    expect(options.noAuth).not.toBe(true);
    expect(options.headers.Authorization).toBe('Bearer ' + credentials.accessToken);
    expect(JSON.parse(options.body)).toEqual({ oldPassword: '123456', newPassword: 'NewPass123' });
    expect(apiFetch).toHaveBeenCalledOnce();
  });

  test('permits an empty old password only for the server to decide first-time setting', async () => {
    apiFetch.mockResolvedValueOnce(response(true)).mockResolvedValueOnce(response(null, EnterpriseAuthCode.InvalidOldPassword, '用户密码校验失败'));
    expect(await requestOwnPasswordUpdate({ newPassword: 'NewPass123' }, credentials.accessToken)).toEqual({ success: true });
    expect(JSON.parse(apiFetch.mock.calls[0][0].body).oldPassword).toBe('');
    expect(await requestOwnPasswordUpdate({ newPassword: 'NewPass456' }, credentials.accessToken)).toMatchObject({ success: false, message: '用户密码校验失败' });
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  test.each([false, null, undefined, 0, 1, 'true', 'false', [], {}])('does not treat an unconfirmed update as success for %j', async data => {
    apiFetch.mockResolvedValue(response(data));
    expect((await requestOwnPasswordUpdate({ newPassword: 'NewPass123' }, credentials.accessToken)).success).toBe(false);
  });

  test('does not treat HTTP 200 and data true as success when the business code rejects the update', async () => {
    apiFetch.mockResolvedValue(response(true, EnterpriseAuthCode.InvalidOldPassword, '用户密码校验失败'));
    expect(await requestOwnPasswordUpdate({ oldPassword: '123456', newPassword: 'NewPass123' }, credentials.accessToken)).toEqual({ success: false, code: EnterpriseAuthCode.InvalidOldPassword, message: '用户密码校验失败' });
  });

  test('redacts both passwords and the bearer token echoed in update failures', async () => {
    const oldPassword = 'OldPass123';
    const newPassword = 'NewPass456';
    const message = `rejected ${oldPassword} ${newPassword} ${credentials.accessToken}`;
    apiFetch.mockResolvedValue(response(false, EnterpriseAuthCode.InvalidOldPassword, message));
    expect(await requestOwnPasswordUpdate({ oldPassword, newPassword }, credentials.accessToken)).toMatchObject({ success: false, message });
    expect(console.warn).toHaveBeenCalled();
    const output = JSON.stringify([vi.mocked(console.log).mock.calls, vi.mocked(console.warn).mock.calls, vi.mocked(console.error).mock.calls]);
    for (const secret of [oldPassword, newPassword, credentials.accessToken]) expect(output).not.toContain(secret);
  });

  test('always submits the typed password and respects server rejection after an update', async () => {
    let storedPassword = '123456';
    const newPassword = 'NewPass123';
    apiFetch.mockImplementation(async options => {
      const body = JSON.parse(options.body);
      if (new URL(options.url).pathname === EnterpriseAuthEndpoint.UpdateOwnPassword) {
        expect(body.oldPassword).toBe(storedPassword);
        storedPassword = body.newPassword;
        return response(true);
      }
      expect(new URL(options.url).pathname).toBe(EnterpriseAuthEndpoint.PasswordLogin);
      expect(options.noAuth).toBe(true);
      expect(options.headers).not.toHaveProperty('Authorization');
      return body.password === storedPassword ? response(credentials) : response(null, EnterpriseAuthCode.InvalidCredentials, '账号或密码错误');
    });
    expect((await requestPasswordLogin({ username: 'employee', password: '123456' })).success).toBe(true);
    expect(await requestOwnPasswordUpdate({ oldPassword: '123456', newPassword }, credentials.accessToken)).toEqual({ success: true });
    expect(await requestPasswordLogin({ username: 'employee', password: '123456' })).toEqual({ success: false, code: EnterpriseAuthCode.InvalidCredentials, message: '账号或密码错误' });
    expect((await requestPasswordLogin({ username: 'employee', password: newPassword })).success).toBe(true);
    expect(apiFetch.mock.calls.map(([options]) => JSON.parse(options.body))).toEqual([
      { username: 'employee', password: '123456' },
      { oldPassword: '123456', newPassword },
      { username: 'employee', password: '123456' },
      { username: 'employee', password: newPassword },
    ]);
  });

  test.each([200, 401])('detects HTTP or business unauthorized with HTTP %s', async status => {
    apiFetch.mockResolvedValue({ ...response(null, EnterpriseAuthCode.Unauthorized, '登录已过期'), ok: status === 200, status });
    expect(await requestOwnPasswordUpdate({ newPassword: 'NewPass123' }, credentials.accessToken)).toMatchObject({ success: false, code: EnterpriseAuthCode.Unauthorized });
  });

  test('does not submit invalid passwords or a request without a token', async () => {
    expect((await requestOwnPasswordUpdate({ newPassword: '123456' }, credentials.accessToken)).success).toBe(false);
    expect((await requestOwnPasswordUpdate({ oldPassword: 'NewPass123', newPassword: 'NewPass123' }, credentials.accessToken)).success).toBe(false);
    expect((await requestOwnPasswordUpdate({ newPassword: 'NewPass123' }, '')).success).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  test('never automatically retries a timed out password mutation', async () => {
    apiFetch.mockRejectedValue(new Error('TimeoutError'));
    expect(await requestOwnPasswordUpdate({ oldPassword: '123456', newPassword: 'NewPass123' }, credentials.accessToken)).toMatchObject({
      success: false, message: i18nService.t('enterpriseAuthPasswordUpdateUnconfirmed'),
    });
    expect(apiFetch).toHaveBeenCalledOnce();
  });
});
