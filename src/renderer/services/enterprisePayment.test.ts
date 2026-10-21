import { ENTERPRISE_AUTH_TIMEOUT_MS, EnterpriseAuthCode } from '@shared/auth/enterpriseAuth';
import { EnterprisePaymentMethod } from '@shared/enterpriseAccount/constants';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { getEnterpriseContractCreditUrl } from './endpoints';
import { fetchEnterprisePaymentConfig } from './enterprisePayment';

vi.mock('./endpoints', () => ({
  getEnterpriseContractCreditUrl: (enterpriseId: number) => (
    `https://auth.example.test/admin-api/contract/contract/credit?enterpriseId=${enterpriseId}&group_name=nextclaw`
  ),
}));

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockResponse(data: unknown, ok = true) {
  const fetch = vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 503, data });
  vi.stubGlobal('window', { electron: { api: { fetch } } });
  return fetch;
}

describe('enterprise contract credit configuration', () => {
  test.each([10000, 0, null])('recognizes a postpaid contract with credit limit %s without a visibility field', async creditLimit => {
    const fetch = mockResponse({
      code: EnterpriseAuthCode.Success,
      data: { paymentMethod: EnterprisePaymentMethod.Postpaid, creditLimit },
    });

    await expect(fetchEnterprisePaymentConfig(300, 'current-token')).resolves.toEqual({
      paymentMethod: EnterprisePaymentMethod.Postpaid,
      showComputeBalance: false,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith({
      url: getEnterpriseContractCreditUrl(300),
      method: 'GET',
      timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        'tenant-id': '1',
        Authorization: 'Bearer current-token',
      },
    });
  });

  test('restores normal balance visibility when no active postpaid contract matches', async () => {
    mockResponse({ code: EnterpriseAuthCode.Success, data: null });
    await expect(fetchEnterprisePaymentConfig(300, 'current-token')).resolves.toEqual({
      paymentMethod: EnterprisePaymentMethod.Prepaid,
      showComputeBalance: true,
    });
  });

  test('does not rely on legacy visibility fields returned alongside a postpaid contract', async () => {
    mockResponse({
      code: EnterpriseAuthCode.Success,
      data: {
        paymentMethod: EnterprisePaymentMethod.Postpaid,
        creditLimit: 10000,
        showComputeBalance: true,
      },
    });
    await expect(fetchEnterprisePaymentConfig(300, 'current-token')).resolves.toEqual({
      paymentMethod: EnterprisePaymentMethod.Postpaid,
      showComputeBalance: false,
    });
  });

  test.each([
    null,
    {},
    { code: -1, data: null },
    { code: -1, data: { paymentMethod: EnterprisePaymentMethod.Postpaid, creditLimit: 10000 } },
    { code: EnterpriseAuthCode.Success },
    { code: EnterpriseAuthCode.Success, data: {} },
    { code: EnterpriseAuthCode.Success, data: [] },
    { code: EnterpriseAuthCode.Success, data: { creditLimit: 10000 } },
    { code: EnterpriseAuthCode.Success, data: { paymentMethod: EnterprisePaymentMethod.Prepaid, creditLimit: 10000 } },
    { code: EnterpriseAuthCode.Success, data: { paymentMethod: '1', creditLimit: 10000 } },
  ])('ignores unavailable or invalid configuration %j without blocking login', async body => {
    mockResponse(body);
    await expect(fetchEnterprisePaymentConfig(300, 'current-token')).resolves.toBeNull();
  });

  test.each([0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('does not request credit for invalid enterprise ID %s', async enterpriseId => {
    const fetch = mockResponse({ code: EnterpriseAuthCode.Success, data: null });
    await expect(fetchEnterprisePaymentConfig(enterpriseId, 'current-token')).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  test.each([
    null,
    { paymentMethod: EnterprisePaymentMethod.Postpaid, creditLimit: 10000 },
  ])('ignores unsuccessful HTTP responses even if the contract data looks valid: %j', async data => {
    mockResponse({
      code: EnterpriseAuthCode.Success,
      data,
    }, false);
    await expect(fetchEnterprisePaymentConfig(300, 'current-token')).resolves.toBeNull();
  });

  test('handles network failures without throwing or exposing the token in diagnostics', async () => {
    const fetch = mockResponse(null);
    fetch.mockRejectedValue(new Error('Request timed out'));
    await expect(fetchEnterprisePaymentConfig(300, 'private-token')).resolves.toBeNull();
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('private-token');
  });
});
