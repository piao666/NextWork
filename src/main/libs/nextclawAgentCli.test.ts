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
import { ALWAYS_COMPARE_SECRET_ENV_VAR_KEYS } from './openclawSecretEnv';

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
  test('follows the enterprise auth environment, not the persisted testMode', async () => {
    // 与登录链路(zs-admin 的 send-sms-code / sms-login / logout)保持同一判定。
    // 打包版里残留的本地 testMode 不能把 CLI 指向测试域名 —— 那样 token 与实际
    // 站点不匹配,CLI 会以权限/登录失败告终。
    appState.isPackaged = true;
    expect(getNextclawAdminBaseUrl()).toBe('https://zs-admin.maas.com.cn');

    // 「未打包 → 测试域名」只在**非 prod profile** 下成立:isTestModeEnabled() 对
    // APP_PROFILE === 'prod' 直接短路成 false(那道「生产包不被残留 testMode 拽走」
    // 的保护,2026-10-12 客户现场)。vitest 里 NEXTWORK_APP_PROFILE 未设,appConstants
    // 会落到 'prod'(IS_LOCAL_DEV 为假),所以这里得自己造出真实 dev 运行的环境。
    // ⚠️ APP_PROFILE 是模块级常量、import 时就定死,光改 env 不生效 —— 必须连模块
    // 一起重建(vi.resetModules + 动态 import),否则量到的还是上面那份 prod 实例。
    vi.stubEnv('NEXTWORK_APP_PROFILE', 'dev');
    vi.resetModules();
    try {
      appState.isPackaged = false;
      const { getNextclawAdminBaseUrl: reloaded } = await import('./endpoints');
      expect(reloaded()).toBe('https://zs-admin-test.maas.com.cn');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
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

  test('the env keys stay in sync with the always-compare allowlist in openclawSecretEnv', () => {
    // openclawSecretEnv 刻意不 import 本模块（避免把 electron 依赖带进纯工具
    // 模块），ALWAYS_COMPARE_SECRET_ENV_VAR_KEYS 是手写的镜像。这里锁死两边的
    // 键集合一致：任一侧改名/增删，这个断言先红，防止「CLI 读 A、比较集合
    // 认 B」的静默脱节（那会让 nextclaw token 翻转重新漏检，回到 1116 现场）。
    const emittedKeys = Object.keys(buildNextclawAgentCliEnvVars({ accessToken: 'tok-123' })).sort();
    expect([...ALWAYS_COMPARE_SECRET_ENV_VAR_KEYS].sort()).toEqual(emittedKeys);
  });
});