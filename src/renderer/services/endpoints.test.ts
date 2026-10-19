import { afterEach, expect, test, vi } from 'vitest';

import { configService } from './config';
import {
  getEmployeeCascadeUrl,
  getPortalCreditsResetActivityUrl,
  getPortalInvitationUrl,
  getPortalPricingUrl,
  getPortalProfileUrl,
  getPortalRechargeUrl,
  PortalPricingKeyfrom,
} from './endpoints';

const mockTestMode = (testMode: boolean) => {
  vi.spyOn(configService, 'getConfig').mockReturnValue({
    app: { testMode },
  } as ReturnType<typeof configService.getConfig>);
};

afterEach(() => {
  vi.restoreAllMocks();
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
