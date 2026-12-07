import { afterEach, expect, test, vi } from 'vitest';

import { EnterpriseAuthEndpoint } from '../../shared/auth/enterpriseAuth';
import { configService } from './config';
import {
  getEmployeeCascadeUrl,
  getEnterpriseContractCreditUrl,
  getPasswordLoginUrl,
  getSmsLoginUrl,
  getUpdateOwnPasswordUrl,
} from './endpoints';

const mockTestMode = (testMode: boolean) => {
  vi.spyOn(configService, 'getConfig').mockReturnValue({
    app: { testMode },
  } as ReturnType<typeof configService.getConfig>);
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test.each(['test', 'prod'])('enterprise contract credit uses the login backend in %s', environment => {
  vi.stubEnv('NEXTWORK_API_ENV', environment);
  const credit = new URL(getEnterpriseContractCreditUrl(300));
  expect(credit.origin).toBe(new URL(getSmsLoginUrl()).origin);
  expect(credit.pathname).toBe('/admin-api/contract/contract/credit');
  expect(Object.fromEntries(credit.searchParams)).toEqual({ enterpriseId: '300', group_name: 'nextclaw' });
});

test.each([
  ['test', 'zs-admin-test.maas.com.cn'],
  ['prod', 'zs-admin.maas.com.cn'],
])('password endpoints follow the SMS authentication environment %s', (environment, hostname) => {
  vi.stubEnv('NEXTWORK_API_ENV', environment);
  const login = new URL(getPasswordLoginUrl());
  const update = new URL(getUpdateOwnPasswordUrl());
  const sms = new URL(getSmsLoginUrl());
  expect(login.hostname).toBe(hostname);
  expect(update.origin).toBe(sms.origin);
  expect(login.origin).toBe(sms.origin);
  expect(login.pathname).toBe(EnterpriseAuthEndpoint.PasswordLogin);
  expect(update.pathname).toBe(EnterpriseAuthEndpoint.UpdateOwnPassword);
});

// 2026-10-26：原先这里还有 4 个用例断言网易门户 URL
// （c.youdao.com/dict/hardware/*/nextclaw-portal.html 的 profile / recharge / invitation /
// pricing / credits_reset）。那些派生函数已删除，用例随之移除。
test('employee cascade url uses the production backend directly', () => {
  mockTestMode(false);

  expect(getEmployeeCascadeUrl()).toBe(
    'https://konikoni-server.zoellent.com/api/admin/digital-employee/primary-category/cascade',
  );
});

test('employee cascade url uses the test backend directly', () => {
  mockTestMode(true);

  expect(getEmployeeCascadeUrl()).toBe(
    'https://konikoni-server-test.zoellent.com/api/admin/digital-employee/primary-category/cascade',
  );
});
