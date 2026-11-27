import { describe, expect, test } from 'vitest';

import {
  ALWAYS_COMPARE_SECRET_ENV_VAR_KEYS,
  collectReferencedEnvVarNames,
  expandReferencedSecretEnvVarNames,
  pickReferencedSecretEnvVars,
} from './openclawSecretEnv';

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

describe('expandReferencedSecretEnvVarNames', () => {
  test('pulls the placeholder-free nextclaw CLI keys into the compared set', () => {
    // 这 4 个变量刻意不写进 openclaw.json 的 ${VAR} 占位符（只被引擎内的 CLI
    // 现读），占位符扫描天然看不见它们；强制比较集合负责把 token 的
    // 空→有值翻转（登出态 fork 后重登）送进 secretEnvVarsChanged，
    // 否则引擎不换进程、CLI 读到空 token 报 exit 3（2026-11-16 现场）。
    const referenced = collectReferencedEnvVarNames({
      models: { providers: { server: { apiKey: '${LOBSTER_PROXY_TOKEN}' } } },
      agents: {},
    });
    expect(referenced.has('LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN')).toBe(false);

    const expanded = expandReferencedSecretEnvVarNames(referenced);
    for (const key of ALWAYS_COMPARE_SECRET_ENV_VAR_KEYS) {
      expect(expanded.has(key)).toBe(true);
    }
    expect(expanded.has('LOBSTER_PROXY_TOKEN')).toBe(true);
  });
});

describe('pickReferencedSecretEnvVars', () => {
  test('a flipped nextclaw CLI token (empty → logged in) forces a restart', () => {
    // 2026-11-16 现场：登出钩子用空 token 重启引擎 → 短信登录写 auth_tokens →
    // sync 的 referenced 过滤把这次翻转抹掉 → 引擎 env 里的空 token 一直活到
    // 冷启动。expandReferencedSecretEnvVarNames 之后这里必须判「变了」。
    const referenced = expandReferencedSecretEnvVarNames(
      collectReferencedEnvVarNames({
        models: { providers: { server: { apiKey: '${LOBSTER_PROXY_TOKEN}' } } },
      }),
    );

    const before = pickReferencedSecretEnvVars({
      LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN: '',
      LOBSTER_APIKEY_NEXTCLAW_BASE_URL: 'https://zs-admin.maas.com.cn',
      LOBSTER_PROXY_TOKEN: 'stable-proxy-token',
    }, referenced);
    const after = pickReferencedSecretEnvVars({
      LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN: 'new-access-token',
      LOBSTER_APIKEY_NEXTCLAW_BASE_URL: 'https://zs-admin.maas.com.cn',
      LOBSTER_PROXY_TOKEN: 'stable-proxy-token',
    }, referenced);

    expect(JSON.stringify(before)).not.toBe(JSON.stringify(after));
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
