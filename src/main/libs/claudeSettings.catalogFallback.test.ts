import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import type { SqliteStore } from '../sqliteStore';
import {
  clearServerModelMetadata,
  resolveRawApiConfig,
  setAuthTokensGetter,
  setServerBaseUrlGetter,
  setStoreGetter,
  updateServerModelMetadata,
} from './claudeSettings';

/**
 * 悬空服务端模型回退（2026-10-13 诊断包 d7a23739，macOS 生产 1.0.1）。
 *
 * 全局默认模型被服务端下架后，`tryLobsteraiServerFallback` 原本会把这个已经
 * 不存在的 id 原样往下传。它会经 openclawConfigSync 的
 * `addExplicitContextCacheDefault` 落进 `agents.defaults.models`，而
 * `models.providers["lobsterai-server"].models` 只由服务端清单构建 —— 引擎
 * 随即抛「Found agents.defaults.models[...], but no matching
 * models.providers[...].models[] entry」并拒绝整个 turn，用户看到的是
 * 「请求的模型不存在或不可用」。
 *
 * 这里锁住修复后的行为：清单里有这个 id 就照用，没有就回退到清单的默认文本
 * 模型（口径同 main.ts 的 resolveDirectModel：isDefaultText === 1 优先，
 * 其次清单首个）；清单为空时不猜。
 */
const makeStore = (appConfig: unknown): SqliteStore => ({
  get: (key: string) => (key === 'app_config' ? appConfig : undefined),
} as unknown as SqliteStore);

const CATALOG = [
  { modelId: 'glm-5.3' },
  { modelId: 'qwen3.6-flash', isDefaultText: 1 },
  { modelId: 'MiniMax-M2.5' },
];

describe('tryLobsteraiServerFallback 悬空服务端模型回退', () => {
  test('explicit server model overrides the global default without mutating settings', () => {
    updateServerModelMetadata(CATALOG);
    const config = { model: { defaultModel: 'glm-5.3' } };
    setStoreGetter(() => makeStore(config));
    expect(resolveRawApiConfig({ modelId: 'MiniMax-M2.5', providerName: 'lobsterai-server' }).config?.model).toBe('MiniMax-M2.5');
    expect(config.model.defaultModel).toBe('glm-5.3');
    expect(resolveRawApiConfig({ modelId: 'removed-model', providerName: 'lobsterai-server' }).config).toBeNull();
  });

  test('explicit local provider is not replaced by a same-ID server model', () => {
    updateServerModelMetadata(CATALOG);
    const config = { model: { defaultModel: 'glm-5.3' }, providers: {
      openai: { enabled: true, apiKey: 'local-key', baseUrl: 'https://local.test/v1', apiFormat: 'openai', models: [{ id: 'glm-5.3', name: 'Local model' }] },
    } };
    setStoreGetter(() => makeStore(config));
    const result = resolveRawApiConfig({ modelId: 'glm-5.3', providerName: 'openai' });
    expect(result.config?.baseURL).toBe('https://local.test/v1');
    expect(result.providerMetadata?.providerName).toBe('openai');
    expect(resolveRawApiConfig({ modelId: 'missing', providerName: 'openai' }).config).toBeNull();
  });

  beforeEach(() => {
    clearServerModelMetadata();
    setAuthTokensGetter(() => ({ accessToken: 'test-token', refreshToken: '' }));
    setServerBaseUrlGetter(() => 'https://server.test');
  });

  afterEach(() => {
    setStoreGetter(() => null);
    setAuthTokensGetter(() => null);
    setServerBaseUrlGetter(() => '');
    clearServerModelMetadata();
  });

  test('全局默认模型已被服务端下架 → 回退到清单里 isDefaultText 的那个', () => {
    updateServerModelMetadata(CATALOG);
    setStoreGetter(() => makeStore({ model: { defaultModel: 'deepseek-v4.1-flash' } }));

    const resolution = resolveRawApiConfig();

    expect(resolution.config?.model).toBe('qwen3.6-flash');
    expect(resolution.providerMetadata?.providerName).toBe('lobsterai-server');
  });

  test('清单里没有 isDefaultText → 回退到清单首个', () => {
    updateServerModelMetadata([{ modelId: 'glm-5.3' }, { modelId: 'MiniMax-M2.5' }]);
    setStoreGetter(() => makeStore({ model: { defaultModel: 'deepseek-v4.1-flash' } }));

    expect(resolveRawApiConfig().config?.model).toBe('glm-5.3');
  });

  test('默认模型仍在清单里 → 原样使用，不回退', () => {
    updateServerModelMetadata(CATALOG);
    setStoreGetter(() => makeStore({ model: { defaultModel: 'glm-5.3' } }));

    expect(resolveRawApiConfig().config?.model).toBe('glm-5.3');
  });

  test('清单为空 → 不猜（保持原值，既有行为不变）', () => {
    setStoreGetter(() => makeStore({ model: { defaultModel: 'deepseek-v4.1-flash' } }));

    expect(resolveRawApiConfig().config?.model).toBe('deepseek-v4.1-flash');
  });
});
