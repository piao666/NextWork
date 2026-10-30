import { EnterpriseLoginNextAction } from '@shared/auth/enterpriseAuth';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { createEnterpriseAuthTrace, EnterpriseAuthOperation, EnterpriseAuthOutcome, EnterpriseAuthStage } from './enterpriseAuthDiagnostics';

const fromRenderer = vi.fn();

beforeEach(() => {
  fromRenderer.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('window', { electron: { log: { fromRenderer } } });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const parseDiagnostic = (output: unknown) => JSON.parse(String(output).replace(/^\[EnterpriseAuth\] /, ''));

describe('enterprise authentication diagnostics', () => {
  test('prints successful session completion to the console and existing main-process bridge', () => {
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.PasswordLogin);
    trace.log(EnterpriseAuthStage.Session, EnterpriseAuthOutcome.Succeeded, { userId: '1024', deptId: '216' });
    expect(console.log).toHaveBeenCalledOnce();
    expect(fromRenderer).toHaveBeenCalledOnce();
    const payload = parseDiagnostic(vi.mocked(console.log).mock.calls[0][0]);
    expect(payload).toMatchObject({ operation: EnterpriseAuthOperation.PasswordLogin, stage: EnterpriseAuthStage.Session, outcome: EnterpriseAuthOutcome.Succeeded, userId: 1024, deptId: 216 });
    expect(JSON.parse(fromRenderer.mock.calls[0][2])).toEqual(payload);
  });

  test('retains the HTTP status and business rejection separately', () => {
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.PasswordLogin);
    trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { httpStatus: 200, code: 1002000000, message: '登录失败，账号密码不正确' });
    expect(parseDiagnostic(vi.mocked(console.warn).mock.calls[0][0])).toMatchObject({ httpStatus: 200, code: 1002000000, message: '登录失败，账号密码不正确', outcome: EnterpriseAuthOutcome.Failed });
    expect(fromRenderer.mock.calls[0][0]).toBe('warn');
  });

  test('reports response field types rather than raw credentials or unknown backend fields', () => {
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.PasswordLogin);
    trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Failed, {
      httpStatus: 200,
      code: 0,
      invalidFields: ['expiresTime', 'secret-injected-field'],
      response: { code: 0, data: { userId: 1024, deptId: 216, expiresTime: -1, accessToken: 'private-access', refreshToken: 'private-refresh', nextAction: EnterpriseLoginNextAction.DirectLogin, password: 'private-password', other: 'private-extra' } },
    });
    const output = String(vi.mocked(console.error).mock.calls[0][0]);
    expect(parseDiagnostic(output)).toMatchObject({ invalidFields: ['expiresTime'], responseShape: { expiresTimeType: 'number', hasAccessCredential: true, hasRefreshCredential: true } });
    for (const secret of ['private-access', 'private-refresh', 'private-password', 'private-extra', 'secret-injected-field']) expect(output).not.toContain(secret);
    expect(fromRenderer).not.toHaveBeenCalled();
  });

  test('redacts credentials echoed in backend messages before either console or persistent output', () => {
    const password = 'a"quoted\\password8';
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.PasswordLogin, ['employee_214', password]);
    trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, {
      message: `employee_214 supplied ${JSON.stringify(password)} and response-access`,
      response: { code: 1, data: { accessToken: 'response-access', refreshToken: 'response-refresh' } },
    });
    const output = JSON.stringify([vi.mocked(console.warn).mock.calls, fromRenderer.mock.calls]);
    for (const secret of ['employee_214', password, JSON.stringify(password), 'response-access', 'response-refresh']) expect(output).not.toContain(secret);
    expect(output).toContain('[redacted]');
  });

  test('removes bearer tokens, quoted secret fields and URL query credentials from error details', () => {
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.PasswordLogin);
    trace.log(EnterpriseAuthStage.Persistence, EnterpriseAuthOutcome.Failed, {
      endpoint: 'https://hidden-user:hidden-password@example.test/login?accessToken=hidden-query',
      error: new Error('Bearer hidden-bearer {"oldPassword":"hidden-old","apiKey":"hidden-key"} https://example.test/path?token=hidden-link'),
    });
    const output = String(vi.mocked(console.error).mock.calls[0][0]);
    for (const secret of ['hidden-user', 'hidden-password', 'hidden-query', 'hidden-bearer', 'hidden-old', 'hidden-key', 'hidden-link']) expect(output).not.toContain(secret);
    expect(parseDiagnostic(output).endpoint).toBe('https://example.test/login');
  });

  test('correlates one attempt without sharing identifiers between attempts', () => {
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.SmsLogin);
    trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Started);
    trace.log(EnterpriseAuthStage.EnterpriseSelection, EnterpriseAuthOutcome.Required);
    createEnterpriseAuthTrace(EnterpriseAuthOperation.PasswordLogin).log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Started);
    const entries = vi.mocked(console.log).mock.calls.map(([output]) => parseDiagnostic(output));
    expect(entries[0].requestId).toBe(entries[1].requestId);
    expect(entries[0].requestId).not.toBe(entries[2].requestId);
  });

  test.each([true, false, null, 'private-result', { password: 'private-result' }])('logs only the boolean password update result for %j', data => {
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.UpdatePassword, ['old-secret', 'new-secret', 'access-secret']);
    trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Succeeded, {
      httpStatus: 200,
      code: 0,
      message: 'old-secret new-secret access-secret',
      response: { code: 0, data, unexpected: 'private-extra' },
    });
    const output = String(vi.mocked(console.log).mock.calls[0][0]);
    const payload = parseDiagnostic(output);
    expect(payload.operation).toBe(EnterpriseAuthOperation.UpdatePassword);
    expect(payload.responseShape).toEqual({
      bodyType: 'object',
      codeType: 'number',
      dataType: data === null ? 'null' : typeof data,
      ...(typeof data === 'boolean' ? { dataValue: data } : {}),
    });
    for (const secret of ['old-secret', 'new-secret', 'access-secret', 'private-result', 'private-extra']) expect(output).not.toContain(secret);
    expect(JSON.parse(fromRenderer.mock.calls[0][2])).toEqual(payload);
  });

  test('a missing or failing diagnostics bridge cannot interrupt authentication', () => {
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.PasswordLogin);
    fromRenderer.mockImplementation(() => { throw new Error('bridge unavailable'); });
    expect(() => trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Started)).not.toThrow();
    vi.stubGlobal('window', undefined);
    expect(() => trace.log(EnterpriseAuthStage.Session, EnterpriseAuthOutcome.Succeeded)).not.toThrow();
  });
});
