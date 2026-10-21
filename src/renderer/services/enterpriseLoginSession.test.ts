import { EnterpriseAuthStorageKey } from '@shared/auth/enterpriseAuth';
import { EnterprisePaymentMethod } from '@shared/enterpriseAccount/constants';
import type { EnterprisePaymentConfig } from '@shared/enterpriseAccount/types';
import { describe, expect, test, vi } from 'vitest';

import type { UserInfo } from '../store/slices/loginSlice';
import {
  completeEnterpriseLoginSession,
  EnterpriseLoginSessionIssue,
  getMissingEnterpriseUserFields,
} from './enterpriseLoginSession';

const credentials = { userId: 1024, deptId: 216, accessToken: 'access-token', refreshToken: 'refresh-token', expiresTime: '2026-10-14 18:00:00' };

function createDependencies() {
  const values = new Map<string, unknown>();
  const dependencies = {
    isCurrent: vi.fn(() => true),
    getProfile: vi.fn(async () => ({ success: true, deptId: 216, username: 'employee_216', nickname: 'Employee', enterpriseName: 'Enterprise', apiKey: 'model-api-key', apiUrl: 'https://model.example.test' })),
    getBalance: vi.fn(async () => ({ success: true, balance: 42 })),
    getPaymentConfig: vi.fn(async (): Promise<EnterprisePaymentConfig | null> => ({
      paymentMethod: EnterprisePaymentMethod.Prepaid,
      showComputeBalance: true,
    })),
    getTokens: vi.fn(async () => values.get(EnterpriseAuthStorageKey.Tokens) as { accessToken?: string } | null),
    set: vi.fn(async (key: string, value: unknown) => { values.set(key, value); }),
    loadModels: vi.fn(async () => true),
    connect: vi.fn(),
  };
  return { dependencies, values };
}

describe('enterprise session completion', () => {
  test.each([
    [EnterprisePaymentMethod.Prepaid, true],
    [EnterprisePaymentMethod.Postpaid, false],
  ] as const)('persists payment method %s with the authenticated enterprise', async (paymentMethod, showComputeBalance) => {
    const { dependencies, values } = createDependencies();
    const paymentConfig = { paymentMethod, showComputeBalance };
    dependencies.getPaymentConfig.mockResolvedValue(paymentConfig);

    const user = await completeEnterpriseLoginSession({ credentials }, dependencies);

    expect(dependencies.getPaymentConfig).toHaveBeenCalledExactlyOnceWith(credentials.deptId, credentials.accessToken);
    expect(user.paymentConfig).toEqual(paymentConfig);
    expect(user.computeBalance).toBe(42);
    expect(values.get(EnterpriseAuthStorageKey.UserConfig)).toMatchObject({
      isLoggedIn: true,
      userInfo: { deptId: String(credentials.deptId), paymentConfig },
    });
  });

  test('keeps the existing login and balance flow when payment configuration is unavailable', async () => {
    const { dependencies } = createDependencies();
    dependencies.getPaymentConfig.mockResolvedValue(null);
    const user = await completeEnterpriseLoginSession({ credentials }, dependencies);
    expect(user.computeBalance).toBe(42);
    expect(user.paymentConfig).toBeUndefined();
    expect(dependencies.connect).toHaveBeenCalledExactlyOnceWith(credentials.accessToken);
  });

  test('does not persist payment configuration from a cancelled login attempt', async () => {
    const { dependencies } = createDependencies();
    dependencies.getPaymentConfig.mockImplementation(async () => {
      dependencies.isCurrent.mockReturnValue(false);
      return { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false };
    });
    await expect(completeEnterpriseLoginSession({ credentials }, dependencies))
      .rejects.toMatchObject({ issue: EnterpriseLoginSessionIssue.Cancelled });
    expect(dependencies.set).not.toHaveBeenCalled();
    expect(dependencies.connect).not.toHaveBeenCalled();
  });

  test.each([credentials.expiresTime, 1_791_972_000_000, 1_791_972_000])('persists expiry %s unchanged through session completion', async expiresTime => {
    const { dependencies, values } = createDependencies();
    const user = await completeEnterpriseLoginSession({ credentials: { ...credentials, expiresTime } }, dependencies);
    expect(user.expiresTime).toBe(expiresTime);
    expect(values.get(EnterpriseAuthStorageKey.UserConfig)).toMatchObject({ isLoggedIn: true, userInfo: { expiresTime } });
    const restoredUser = JSON.parse(JSON.stringify(user)) as UserInfo;
    expect(restoredUser.expiresTime).toBe(expiresTime);
    expect(getMissingEnterpriseUserFields(restoredUser)).toEqual([]);
    expect(dependencies.loadModels).toHaveBeenCalledOnce();
    expect(dependencies.connect).toHaveBeenCalledExactlyOnceWith(credentials.accessToken);
  });

  test.each([0, -1, NaN, Infinity, -Infinity])('rejects invalid numeric expiry %s before loading profile or persisting', async expiresTime => {
    const { dependencies } = createDependencies();
    await expect(completeEnterpriseLoginSession({ credentials: { ...credentials, expiresTime } }, dependencies)).rejects.toMatchObject({ issue: EnterpriseLoginSessionIssue.InvalidResponse });
    expect(dependencies.getProfile).not.toHaveBeenCalled();
    expect(dependencies.set).not.toHaveBeenCalled();
    expect(dependencies.connect).not.toHaveBeenCalled();
  });

  test('persists the complete account before model loading and connects once without fabricating a phone', async () => {
    const { dependencies, values } = createDependencies();
    dependencies.loadModels.mockImplementation(async () => {
      expect(values.get(EnterpriseAuthStorageKey.UserConfig)).toMatchObject({ isLoggedIn: true, userInfo: { deptId: '216', username: 'employee_216', phone: '' } });
      expect(values.get(EnterpriseAuthStorageKey.Tokens)).toMatchObject({ accessToken: credentials.accessToken });
      expect(values.get(EnterpriseAuthStorageKey.NewapiConfig)).toMatchObject({ apiKey: 'model-api-key' });
      return true;
    });
    const user = await completeEnterpriseLoginSession({ credentials, username: 'employee_216' }, dependencies);
    expect(user).toMatchObject({ id: '1024', deptId: '216', username: 'employee_216', phone: '', computeBalance: 42 });
    expect(dependencies.connect).toHaveBeenCalledExactlyOnceWith(credentials.accessToken);
    expect(dependencies.loadModels).toHaveBeenCalledOnce();
  });

  test('completes SMS direct login using its phone and the profile enterprise', async () => {
    const { dependencies } = createDependencies();
    const user = await completeEnterpriseLoginSession({ credentials: { ...credentials, deptId: undefined }, phone: '13800138000' }, dependencies);
    expect(user).toMatchObject({ phone: '13800138000', deptId: '216' });
    expect(dependencies.getPaymentConfig).toHaveBeenCalledExactlyOnceWith(216, credentials.accessToken);
  });

  test('preserves the selected SMS enterprise identity without adding a model gate', async () => {
    const { dependencies } = createDependencies();
    const user = await completeEnterpriseLoginSession({
      credentials,
      phone: '13800138000',
      enterprise: { userId: 1024, deptId: 216, nickname: 'Selected name', enterpriseName: 'Selected enterprise', role: '普通角色' },
      waitForModels: false,
    }, dependencies);
    expect(user).toMatchObject({ nickname: 'Selected name', enterpriseName: 'Selected enterprise', enterpriseId: 216 });
    expect(dependencies.loadModels).not.toHaveBeenCalled();
  });

  test('rejects a mismatched enterprise without saving credentials', async () => {
    const { dependencies } = createDependencies();
    await expect(completeEnterpriseLoginSession({ credentials: { ...credentials, deptId: 999 } }, dependencies)).rejects.toMatchObject({ issue: EnterpriseLoginSessionIssue.Profile });
    expect(dependencies.getPaymentConfig).not.toHaveBeenCalled();
    expect(dependencies.set).not.toHaveBeenCalled();
    expect(dependencies.connect).not.toHaveBeenCalled();
  });

  test('does not persist a login cancelled during profile loading', async () => {
    const { dependencies } = createDependencies();
    dependencies.getBalance.mockImplementation(async () => {
      dependencies.isCurrent.mockReturnValue(false);
      return { success: true, balance: 42 };
    });
    await expect(completeEnterpriseLoginSession({ credentials }, dependencies)).rejects.toMatchObject({ issue: EnterpriseLoginSessionIssue.Cancelled });
    expect(dependencies.set).not.toHaveBeenCalled();
  });

  test('rolls back only this attempt when cancellation occurs after saving', async () => {
    const { dependencies, values } = createDependencies();
    dependencies.loadModels.mockImplementation(async () => { dependencies.isCurrent.mockReturnValue(false); return true; });
    await expect(completeEnterpriseLoginSession({ credentials }, dependencies)).rejects.toMatchObject({ issue: EnterpriseLoginSessionIssue.Cancelled });
    expect(values.get(EnterpriseAuthStorageKey.Tokens)).toBeNull();
    expect(values.get(EnterpriseAuthStorageKey.UserConfig)).toEqual({ isLoggedIn: false, userInfo: null });
    expect(dependencies.connect).not.toHaveBeenCalled();
  });

  test('does not delete credentials belonging to a newer session', async () => {
    const { dependencies, values } = createDependencies();
    dependencies.loadModels.mockImplementation(async () => {
      values.set(EnterpriseAuthStorageKey.Tokens, { accessToken: 'newer-session' });
      dependencies.isCurrent.mockReturnValue(false);
      return true;
    });
    await expect(completeEnterpriseLoginSession({ credentials }, dependencies)).rejects.toMatchObject({ issue: EnterpriseLoginSessionIssue.Cancelled });
    expect(values.get(EnterpriseAuthStorageKey.Tokens)).toEqual({ accessToken: 'newer-session' });
  });

  test('does not swallow a persistence failure or leave a partial session', async () => {
    const { dependencies, values } = createDependencies();
    dependencies.set.mockImplementation(async (key, value) => {
      if (key === EnterpriseAuthStorageKey.UserConfig && (value as { isLoggedIn: boolean }).isLoggedIn) throw new Error('write failed');
      values.set(key, value);
    });
    await expect(completeEnterpriseLoginSession({ credentials }, dependencies)).rejects.toMatchObject({ issue: EnterpriseLoginSessionIssue.Storage });
    expect(values.get(EnterpriseAuthStorageKey.Tokens)).toBeNull();
    expect(dependencies.loadModels).not.toHaveBeenCalled();
    expect(dependencies.connect).not.toHaveBeenCalled();
  });

  test('retains model gate failure semantics and clears partial credentials', async () => {
    const { dependencies, values } = createDependencies();
    dependencies.loadModels.mockResolvedValue(false);
    await expect(completeEnterpriseLoginSession({ credentials }, dependencies)).rejects.toMatchObject({ issue: EnterpriseLoginSessionIssue.Models });
    expect(values.get(EnterpriseAuthStorageKey.Tokens)).toBeNull();
    expect(dependencies.connect).not.toHaveBeenCalled();
  });
});

test('restores password users without a phone and remains compatible with old SMS users', () => {
  const user: UserInfo = { id: '1024', deptId: '216', phone: '', username: 'employee_216', token: credentials.accessToken, refreshToken: credentials.refreshToken };
  expect(getMissingEnterpriseUserFields(user)).toEqual([]);
  expect(getMissingEnterpriseUserFields({ ...user, username: undefined, phone: '13800138000' })).toEqual([]);
  expect(getMissingEnterpriseUserFields({ ...user, deptId: '' })).toEqual(['deptId']);
  expect(getMissingEnterpriseUserFields(null)).not.toHaveLength(0);
});
