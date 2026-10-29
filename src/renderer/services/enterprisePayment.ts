import { ENTERPRISE_AUTH_TIMEOUT_MS, EnterpriseAuthCode } from '@shared/auth/enterpriseAuth';
import { EnterprisePaymentMethod } from '@shared/enterpriseAccount/constants';
import type { EnterprisePaymentConfig } from '@shared/enterpriseAccount/types';

import { getEnterpriseContractCreditUrl } from './endpoints';

export async function fetchEnterprisePaymentConfig(enterpriseId: number, token: string): Promise<EnterprisePaymentConfig | null> {
  if (!Number.isSafeInteger(enterpriseId) || enterpriseId <= 0) {
    console.warn('[EnterprisePayment] Missing or invalid enterprise ID');
    return null;
  }
  try {
    const response = await window.electron.api.fetch({
      url: getEnterpriseContractCreditUrl(enterpriseId),
      method: 'GET',
      timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        'tenant-id': '1',
        Authorization: `Bearer ${token}`,
      },
    });
    const body = response.data as { code?: unknown; data?: { paymentMethod?: unknown } | null } | null;
    const contract = body?.data;
    if (!response.ok || body?.code !== EnterpriseAuthCode.Success
      || (contract !== null && contract?.paymentMethod !== EnterprisePaymentMethod.Postpaid)) {
      console.warn('[EnterprisePayment] Payment configuration unavailable', response.status, body?.code);
      return null;
    }
    const isPostpaid = contract !== null;
    return {
      paymentMethod: isPostpaid ? EnterprisePaymentMethod.Postpaid : EnterprisePaymentMethod.Prepaid,
      showComputeBalance: !isPostpaid,
    };
  } catch (error) {
    console.warn('[EnterprisePayment] Failed to load payment configuration', error);
    return null;
  }
}
