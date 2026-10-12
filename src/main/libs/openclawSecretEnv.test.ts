import { describe, expect, test } from 'vitest';

import { collectReferencedEnvVarNames, pickReferencedSecretEnvVars } from './openclawSecretEnv';

describe('collectReferencedEnvVarNames', () => {
  test('extracts OpenClaw env placeholders from serialized config', () => {
    const refs = collectReferencedEnvVarNames({
      models: {
        providers: {
          openai: { apiKey: '${LOBSTER_APIKEY_OPENAI}' },
          server: { apiKey: '${LOBSTER_PROXY_TOKEN}' },
        },
      },
      ignored: '${not-uppercase}',
    });

    expect([...refs].sort()).toEqual([
      'LOBSTER_APIKEY_OPENAI',
      'LOBSTER_PROXY_TOKEN',
    ]);
  });
});

describe('pickReferencedSecretEnvVars', () => {
  test('treats a rotated nextclaw CLI token as non-restarting', () => {
    // 这 4 个变量刻意不写进 openclaw.json 的 ${VAR} 占位符(只被引擎内的 CLI 现读),
    // 所以 token 轮换不进「已引用密钥」集合 → 不触发引擎硬重启。这是有意设计:
    // 刷新 token 很频繁,若算作变更会演成重启风暴。
    const referenced = collectReferencedEnvVarNames({
      models: { providers: { server: { apiKey: '${LOBSTER_PROXY_TOKEN}' } } },
      agents: {},
    });
    expect(referenced.has('LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN')).toBe(false);

    const before = pickReferencedSecretEnvVars({
      LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN: 'old-access-token',
      LOBSTER_APIKEY_NEXTCLAW_BASE_URL: 'https://zs-admin.maas.com.cn',
    }, referenced);
    const after = pickReferencedSecretEnvVars({
      LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN: 'new-access-token',
      LOBSTER_APIKEY_NEXTCLAW_BASE_URL: 'https://zs-admin.maas.com.cn',
    }, referenced);

    expect(before).toEqual({});
    expect(JSON.stringify(before)).toBe(JSON.stringify(after));
  });

  test('ignores dynamic secrets that are not referenced by openclaw config', () => {
    const referenced = new Set(['LOBSTER_PROXY_TOKEN']);

    const before = pickReferencedSecretEnvVars({
      LOBSTER_APIKEY_SERVER: 'old-access-token',
      LOBSTER_PROXY_TOKEN: 'stable-proxy-token',
    }, referenced);
    const after = pickReferencedSecretEnvVars({
      LOBSTER_APIKEY_SERVER: 'new-access-token',
      LOBSTER_PROXY_TOKEN: 'stable-proxy-token',
    }, referenced);

    expect(before).toEqual({ LOBSTER_PROXY_TOKEN: 'stable-proxy-token' });
    expect(JSON.stringify(before)).toBe(JSON.stringify(after));
  });

  test('keeps referenced secret changes visible for restart decisions', () => {
    const referenced = new Set(['LOBSTER_APIKEY_OPENAI']);

    const before = pickReferencedSecretEnvVars({
      LOBSTER_APIKEY_OPENAI: 'sk-old',
      LOBSTER_APIKEY_SERVER: 'old-access-token',
    }, referenced);
    const after = pickReferencedSecretEnvVars({
      LOBSTER_APIKEY_OPENAI: 'sk-new',
      LOBSTER_APIKEY_SERVER: 'new-access-token',
    }, referenced);

    expect(JSON.stringify(before)).not.toBe(JSON.stringify(after));
  });
});
