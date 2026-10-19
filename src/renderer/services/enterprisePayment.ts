import { ENTERPRISE_AUTH_TIMEOUT_MS, EnterpriseAuthCode } from '@shared/auth/enterpriseAuth';
import { EnterprisePaymentMethod } from '@shared/enterpriseAccount/constants';
import type { EnterprisePaymentConfig } from '@shared/enterpriseAccount/types';

import { getCurrentEnterprisePaymentUrl } from './endpoints';

export async function fetchEnterprisePaymentConfig(token: string): Promise<EnterprisePaymentConfig | null> {
  try {
    const response = await window.electron.api.fetch({
      url: getCurrentEnterprisePaymentUrl(),
      method: 'GET',
      timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        'tenant-id': '1',
        Authorization: `Bearer ${token}`,
      },
    });
    const body = response.data as { code?: unknown; data?: Partial<EnterprisePaymentConfig> } | null;
    const config = body?.data;
    if (!response.ok || body?.code !== EnterpriseAuthCode.Success
      || !config
      || (config.paymentMethod !== EnterprisePaymentMethod.Prepaid
        && config.paymentMethod !== EnterprisePaymentMethod.Postpaid)
      || typeof config.showComputeBalance !== 'boolean') {
      console.warn('[EnterprisePayment] Payment configuration unavailable', response.status, body?.code);
      return null;
    }
    return {
      paymentMethod: config.paymentMethod,
      showComputeBalance: config.showComputeBalance,
    };
  } catch (error) {
    console.warn('[EnterprisePayment] Failed to load payment configuration', error);
    return null;
  }
}
