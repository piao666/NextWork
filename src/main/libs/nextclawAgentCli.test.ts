import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// vi.mock 的工厂会被提升到文件顶部,变量必须用 vi.hoisted 一起提升。
const { appState } = vi.hoisted(() => ({ appState: { isPackaged: false } }));

vi.mock('electron', () => ({
  app: appState,
}));

import { getNextclawAdminBaseUrl } from './endpoints';
import {
  NEXTCLAW_CLI_AES_REQUEST_KEY,
  NEXTCLAW_CLI_AES_RESPONSE_KEY,
  buildNextclawAgentCliEnvVars,
} from './nextclawAgentCli';

const ORIGINAL_API_ENV = process.env.NEXTWORK_API_ENV;

beforeEach(() => {
  delete process.env.NEXTWORK_API_ENV;
  appState.isPackaged = false;
});

afterEach(() => {
  if (ORIGINAL_API_ENV === undefined) {
    delete process.env.NEXTWORK_API_ENV;
  } else {
    process.env.NEXTWORK_API_ENV = ORIGINAL_API_ENV;
  }
});

describe('getNextclawAdminBaseUrl', () => {
  test('follows the enterprise auth environment, not the persisted testMode', () => {
    // 与登录链路(zs-admin 的 send-sms-code / sms-login / logout)保持同一判定。
    // 打包版里残留的本地 testMode 不能把 CLI 指向测试域名 —— 那样 token 与实际
    // 站点不匹配,CLI 会以权限/登录失败告终。
    appState.isPackaged = true;
    expect(getNextclawAdminBaseUrl()).toBe('https://zs-admin.maas.com.cn');

    appState.isPackaged = false;
    expect(getNextclawAdminBaseUrl()).toBe('https://zs-admin-test.maas.com.cn');
  });

  test('NEXTWORK_API_ENV wins over packaging state', () => {
    process.env.NEXTWORK_API_ENV = 'test';
    appState.isPackaged = true;
    expect(getNextclawAdminBaseUrl()).toBe('https://zs-admin-test.maas.com.cn');

    process.env.NEXTWORK_API_ENV = 'prod';
    appState.isPackaged = false;
    expect(getNextclawAdminBaseUrl()).toBe('https://zs-admin.maas.com.cn');
  });
});

describe('buildNextclawAgentCliEnvVars', () => {
  test('emits the four managed variables the CLI reads', () => {
    appState.isPackaged = true;

    expect(buildNextclawAgentCliEnvVars({ accessToken: 'tok-123' })).toEqual({
      LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN: 'tok-123',
      LOBSTER_APIKEY_NEXTCLAW_BASE_URL: 'https://zs-admin.maas.com.cn',
      LOBSTER_APIKEY_NEXTCLAW_AES_REQUEST_KEY: NEXTCLAW_CLI_AES_REQUEST_KEY,
      LOBSTER_APIKEY_NEXTCLAW_AES_RESPONSE_KEY: NEXTCLAW_CLI_AES_RESPONSE_KEY,
    });
  });

  test('missing login session degrades to an empty token, not a placeholder', () => {
    // 空串在 CLI 侧被当作「未登录」处理并给出 exit 3 的中文提示。
    for (const value of [null, undefined, '', '   ']) {
      expect(buildNextclawAgentCliEnvVars({ accessToken: value }))
        .toHaveProperty('LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN', '');
    }
    expect(buildNextclawAgentCliEnvVars({})).toHaveProperty('LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN', '');
  });

  test('trims the token', () => {
    expect(buildNextclawAgentCliEnvVars({ accessToken: '  tok-123  ' }))
      .toHaveProperty('LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN', 'tok-123');
  });

  test('AES keys match the server-side contract (32 bytes each)', () => {
    expect(Buffer.byteLength(NEXTCLAW_CLI_AES_REQUEST_KEY, 'utf8')).toBe(32);
    expect(Buffer.byteLength(NEXTCLAW_CLI_AES_RESPONSE_KEY, 'utf8')).toBe(32);
    expect(NEXTCLAW_CLI_AES_REQUEST_KEY).not.toBe(NEXTCLAW_CLI_AES_RESPONSE_KEY);
  });
});