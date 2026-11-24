import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { LocalKbModelSource } from '../../../shared/docClassify/constants';
import type { SqliteStore } from '../../sqliteStore';
import {
  DOC_CLASSIFY_CONFIG_KEY,
  DOC_CLASSIFY_DEFAULT_EMBED_MODEL,
  resolveDocClassifyModelConfig,
} from './modelConfig';

const ENV_KEYS = [
  'DOC_CLASSIFY_API_BASE',
  'DOC_CLASSIFY_API_KEY',
  'DOC_CLASSIFY_CHAT_MODEL',
  'DOC_CLASSIFY_EMBED_MODEL',
] as const;

const makeStore = (values: Record<string, unknown>): SqliteStore => ({
  get: (key: string) => values[key],
}) as unknown as SqliteStore;

describe('resolveDocClassifyModelConfig', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  test('prefers the token proxy link and resolves models from the catalog', () => {
    const cfg = resolveDocClassifyModelConfig(makeStore({}), {
      getProxyPort: () => 19099,
      resolveChatModelId: (preferred) => `${preferred}-1017`,
      resolveEmbedModelId: () => 'text-embedding-v4',
    });

    expect(cfg).toEqual({
      baseUrl: 'http://127.0.0.1:19099/v1',
      apiKey: '',
      chatModel: 'deepseek-v4.1-flash-1017',
      embedModel: 'text-embedding-v4',
      source: LocalKbModelSource.Proxy,
    });
  });

  test('keeps the embedding model an embedding model when the catalog has none', () => {
    const cfg = resolveDocClassifyModelConfig(makeStore({}), {
      getProxyPort: () => 19099,
      resolveEmbedModelId: () => null,
    });

    expect(cfg?.embedModel).toBe(DOC_CLASSIFY_DEFAULT_EMBED_MODEL);
    expect(cfg?.chatModel).toBe('deepseek-v4.1-flash');
  });

  test('lets the kv override pin model names on the proxy link', () => {
    const cfg = resolveDocClassifyModelConfig(makeStore({
      [DOC_CLASSIFY_CONFIG_KEY]: { chatModel: 'glm-5.1', embedModel: 'text-embedding-custom' },
    }), {
      getProxyPort: () => 19099,
      resolveChatModelId: () => 'catalog-chat',
      resolveEmbedModelId: () => 'catalog-embed',
    });

    expect(cfg?.chatModel).toBe('glm-5.1');
    expect(cfg?.embedModel).toBe('text-embedding-custom');
  });

  test('falls back to the newapi direct link when no proxy is available', () => {
    const cfg = resolveDocClassifyModelConfig(makeStore({
      newapi_config: { apiUrl: 'https://model-api.example/', apiKey: 'sk-raw' },
    }), { getProxyPort: () => null });

    expect(cfg).toEqual({
      baseUrl: 'https://model-api.example/v1',
      apiKey: 'sk-raw',
      chatModel: 'deepseek-v4.1-flash',
      embedModel: 'text-embedding-v3',
      source: LocalKbModelSource.NewApi,
    });
  });

  test('an explicit endpoint override still wins over the proxy', () => {
    const cfg = resolveDocClassifyModelConfig(makeStore({
      [DOC_CLASSIFY_CONFIG_KEY]: { baseUrl: 'https://gateway.example/', apiKey: 'sk-x' },
    }), { getProxyPort: () => 19099 });

    expect(cfg?.baseUrl).toBe('https://gateway.example');
    expect(cfg?.source).toBe(LocalKbModelSource.Override);
  });

  test('returns null when neither a proxy nor a direct config exists', () => {
    expect(resolveDocClassifyModelConfig(makeStore({}), { getProxyPort: () => null })).toBeNull();
  });
});
