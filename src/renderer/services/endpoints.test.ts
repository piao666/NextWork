import { afterEach, expect, test, vi } from 'vitest';

import { EnterpriseAuthEndpoint } from '../../shared/auth/enterpriseAuth';
import { configService } from './config';
import {
  getEmployeeCascadeUrl,
  getEnterpriseContractCreditUrl,
  getPasswordLoginUrl,
  getPortalCreditsResetActivityUrl,
  getPortalInvitationUrl,
  getPortalPricingUrl,
  getPortalProfileUrl,
  getPortalRechargeUrl,
  getSmsLoginUrl,
  getUpdateOwnPasswordUrl,
  PortalPricingKeyfrom,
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

test('portal account urls use production base when test mode is disabled', () => {
  mockTestMode(false);

  expect(getPortalProfileUrl()).toBe('https://c.youdao.com/dict/hardware/octopus/nextclaw-portal.html#/profile');
  expect(getPortalRechargeUrl()).toBe('https://c.youdao.com/dict/hardware/octopus/nextclaw-portal.html#/');
  expect(getPortalInvitationUrl()).toBe('https://c.youdao.com/dict/hardware/octopus/nextclaw-portal.html#/invitation');
  expect(getPortalCreditsResetActivityUrl()).toBe('https://c.youdao.com/dict/hardware/octopus/nextclaw-portal.html#/profile?activity=credits_reset');
  expect(getPortalCreditsResetActivityUrl('credits_final_reward_2026_07')).toBe(
    'https://c.youdao.com/dict/hardware/octopus/nextclaw-portal.html#/profile?activity=credits_reset&campaignCode=credits_final_reward_2026_07',
  );
});

test('portal account urls use test base when test mode is enabled', () => {
  mockTestMode(true);

  expect(getPortalProfileUrl()).toBe('https://c.youdao.com/dict/hardware/cowork/nextclaw-portal.html#/profile');
  expect(getPortalRechargeUrl()).toBe('https://c.youdao.com/dict/hardware/cowork/nextclaw-portal.html#/');
  expect(getPortalInvitationUrl()).toBe('https://c.youdao.com/dict/hardware/cowork/nextclaw-portal.html#/invitation');
  expect(getPortalCreditsResetActivityUrl()).toBe('https://c.youdao.com/dict/hardware/cowork/nextclaw-portal.html#/profile?activity=credits_reset');
});

test('portal pricing url can include html share keyfrom', () => {
  mockTestMode(false);

  expect(getPortalPricingUrl(PortalPricingKeyfrom.HtmlShare)).toBe(
    'https://c.youdao.com/dict/hardware/octopus/nextclaw-portal.html#/pricing?keyfrom=html_share',
  );
});

test('employee cascade url uses the production backend directly', () => {
  mockTestMode(false);

  expect(getEmployeeCascadeUrl()).toBe(
    'https://nextclaw-server.maas.com.cn/api/admin/digital-employee/primary-category/cascade',
  );
});

test('employee cascade url uses the test backend directly', () => {
  mockTestMode(true);

  expect(getEmployeeCascadeUrl()).toBe(
    'https://nextclaw-server-test.maas.com.cn/api/admin/digital-employee/primary-category/cascade',
  );
});
