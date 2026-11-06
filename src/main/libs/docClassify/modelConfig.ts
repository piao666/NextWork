/**
 * 文档分类调用的模型配置。
 *
 * 优先级：
 *   1. 开发环境变量 DOC_CLASSIFY_API_BASE + DOC_CLASSIFY_API_KEY（只在开发机上设，不进代码和配置文件）；
 *   2. sqlite kv 的 doc_classify_config（手动配置，便于测试环境换网关或模型）；
 *   3. 登录时服务端下发的 newapi_config（OpenAI 兼容网关，地址拼成 `${apiUrl}/v1`）。
 * 模型名默认对话 deepseek-v4.1-flash、向量 text-embedding-v3，和预研时一致。
 */
import {
  type LocalKbModelConfigStatus,
  LocalKbModelSource,
} from '../../../shared/docClassify/constants';
import type { SqliteStore } from '../../sqliteStore';

export const DOC_CLASSIFY_CONFIG_KEY = 'doc_classify_config';
export const DOC_CLASSIFY_DEFAULT_CHAT_MODEL = 'deepseek-v4.1-flash';
export const DOC_CLASSIFY_DEFAULT_EMBED_MODEL = 'text-embedding-v3';

const NEWAPI_CONFIG_KEY = 'newapi_config';

export interface DocClassifyModelConfig {
  baseUrl: string;
  apiKey: string;
  chatModel: string;
  embedModel: string;
  source: LocalKbModelSource;
}

interface StoredOverride {
  baseUrl?: string;
  apiKey?: string;
  chatModel?: string;
  embedModel?: string;
}

function withModels(
  baseUrl: string,
  apiKey: string,
  source: LocalKbModelSource,
  models: { chatModel?: string; embedModel?: string } = {},
): DocClassifyModelConfig {
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
    chatModel: models.chatModel?.trim() || process.env.DOC_CLASSIFY_CHAT_MODEL?.trim() || DOC_CLASSIFY_DEFAULT_CHAT_MODEL,
    embedModel: models.embedModel?.trim() || process.env.DOC_CLASSIFY_EMBED_MODEL?.trim() || DOC_CLASSIFY_DEFAULT_EMBED_MODEL,
    source,
  };
}

export function resolveDocClassifyModelConfig(store: SqliteStore | null): DocClassifyModelConfig | null {
  const envBase = process.env.DOC_CLASSIFY_API_BASE?.trim();
  const envKey = process.env.DOC_CLASSIFY_API_KEY?.trim();
  if (envBase && envKey) return withModels(envBase, envKey, LocalKbModelSource.Env);

  if (!store) return null;
  const override = store.get<StoredOverride>(DOC_CLASSIFY_CONFIG_KEY);
  if (override?.baseUrl?.trim() && override.apiKey?.trim()) {
    return withModels(override.baseUrl.trim(), override.apiKey.trim(), LocalKbModelSource.Override, override);
  }

  const newapi = store.get<{ apiKey?: string; apiUrl?: string }>(NEWAPI_CONFIG_KEY);
  if (newapi?.apiUrl?.trim() && newapi.apiKey?.trim()) {
    return withModels(`${newapi.apiUrl.trim().replace(/\/+$/, '')}/v1`, newapi.apiKey.trim(), LocalKbModelSource.NewApi,
      override ?? {});
  }
  return null;
}

/** 给渲染层看的配置状态，不含地址和密钥。 */
export function getDocClassifyModelConfigStatus(store: SqliteStore | null): LocalKbModelConfigStatus {
  const cfg = resolveDocClassifyModelConfig(store);
  return {
    configured: !!cfg,
    source: cfg?.source ?? null,
    chatModel: cfg?.chatModel ?? DOC_CLASSIFY_DEFAULT_CHAT_MODEL,
    embedModel: cfg?.embedModel ?? DOC_CLASSIFY_DEFAULT_EMBED_MODEL,
  };
}
