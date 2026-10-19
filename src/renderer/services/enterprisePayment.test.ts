import { ENTERPRISE_AUTH_TIMEOUT_MS, EnterpriseAuthCode } from '@shared/auth/enterpriseAuth';
import { EnterprisePaymentMethod } from '@shared/enterpriseAccount/constants';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { getCurrentEnterprisePaymentUrl } from './endpoints';
import { fetchEnterprisePaymentConfig } from './enterprisePayment';

vi.mock('./endpoints', () => ({
  getCurrentEnterprisePaymentUrl: () => 'https://auth.example.test/admin-api/contract/payment/current',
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

describe('current enterprise payment configuration', () => {
  test.each([
    [EnterprisePaymentMethod.Prepaid, true],
    [EnterprisePaymentMethod.Postpaid, false],
  ] as const)('loads payment method %s using the current login token without an enterprise id', async (paymentMethod, showComputeBalance) => {
    const config = { paymentMethod, showComputeBalance };
    const fetch = mockResponse({ code: EnterpriseAuthCode.Success, data: config });

    await expect(fetchEnterprisePaymentConfig('current-token')).resolves.toEqual(config);
    expect(fetch).toHaveBeenCalledExactlyOnceWith({
      url: getCurrentEnterprisePaymentUrl(),
      method: 'GET',
      timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        'tenant-id': '1',
        Authorization: 'Bearer current-token',
      },
    });
  });

  test('does not confuse a configured credit limit or activation status with the payment method', async () => {
    mockResponse({
      code: EnterpriseAuthCode.Success,
      data: {
        paymentMethod: EnterprisePaymentMethod.Postpaid,
        showComputeBalance: false,
        opened: false,
        creditEnabled: false,
        creditLimit: 0,
      },
    });
    await expect(fetchEnterprisePaymentConfig('current-token')).resolves.toEqual({
      paymentMethod: EnterprisePaymentMethod.Postpaid,
      showComputeBalance: false,
    });
  });

  test.each([
    null,
    {},
    { code: -1, data: { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false } },
    { code: EnterpriseAuthCode.Success, data: null },
    { code: EnterpriseAuthCode.Success, data: { paymentMethod: 9, showComputeBalance: false } },
    { code: EnterpriseAuthCode.Success, data: { paymentMethod: EnterprisePaymentMethod.Postpaid } },
    { code: EnterpriseAuthCode.Success, data: { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: 'false' } },
  ])('ignores unavailable or invalid configuration %j without blocking login', async body => {
    mockResponse(body);
    await expect(fetchEnterprisePaymentConfig('current-token')).resolves.toBeNull();
  });

  test('ignores unsuccessful HTTP responses even if the response body looks successful', async () => {
    mockResponse({
      code: EnterpriseAuthCode.Success,
      data: { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false },
    }, false);
    await expect(fetchEnterprisePaymentConfig('current-token')).resolves.toBeNull();
  });

  test('handles network failures without throwing or exposing the token in diagnostics', async () => {
    const fetch = mockResponse(null);
    fetch.mockRejectedValue(new Error('Request timed out'));
    await expect(fetchEnterprisePaymentConfig('private-token')).resolves.toBeNull();
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('private-token');
  });
});
