/**
 * 文档分类调用的模型配置。
 *
 * 链路与聊天、冲突检测统一：默认走本机 token 代理（`http://127.0.0.1:<port>/v1`，代理
 * 自动注入鉴权），对话模型取自服务端模型清单；只有本机显式逃生舱或代理不可用时才直连。
 *
 * 优先级：
 *   1. 开发环境变量 DOC_CLASSIFY_API_BASE + DOC_CLASSIFY_API_KEY（只在开发机上设，端点级逃生舱）；
 *   2. sqlite kv 的 doc_classify_config（手动配置，便于测试环境换网关或模型，端点级逃生舱）；
 *   3. 本机 token 代理（与聊天、冲突检测同一条链路，模型取自服务端清单）；
 *   4. 登录时服务端下发的 newapi_config（历史直连，代理不可用时兜底）。
 *
 * 模型名：对话默认 `deepseek-v4.1-flash`（在服务端清单里按同族兜底），向量默认
 * `text-embedding-v3`；两者都能被上面的 override / 环境变量覆盖。向量模型必须是向量
 * 模型，不会拿对话模型顶替（清单里没有向量模型时才回退默认字面量）。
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

/**
 * 主进程注入的「统一模型链路」依赖：token 代理端口 + 服务端清单里的模型解析。
 * 不直接 import claudeSettings / openclawTokenProxy，保持本模块可单测、不依赖 Electron。
 */
export interface DocClassifyModelLinkDeps {
  /** 本机 token 代理端口（聊天/冲突检测同一条链路）；null/缺省 = 代理不可用。 */
  getProxyPort?: () => number | null;
  /** 在服务端清单里给对话模型做同族兜底；null/缺省 = 无清单。返回 null = 清单里没有可用对话模型。 */
  resolveChatModelId?: (preferred: string) => string | null;
  /** 服务端清单里的向量模型；null/缺省 = 无清单。返回 null = 清单里没有向量模型。 */
  resolveEmbedModelId?: () => string | null;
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

export function resolveDocClassifyModelConfig(
  store: SqliteStore | null,
  deps: DocClassifyModelLinkDeps = {},
): DocClassifyModelConfig | null {
  const envBase = process.env.DOC_CLASSIFY_API_BASE?.trim();
  const envKey = process.env.DOC_CLASSIFY_API_KEY?.trim();
  if (envBase && envKey) return withModels(envBase, envKey, LocalKbModelSource.Env);

  const override = store?.get<StoredOverride>(DOC_CLASSIFY_CONFIG_KEY) ?? null;
  if (override?.baseUrl?.trim() && override.apiKey?.trim()) {
    return withModels(override.baseUrl.trim(), override.apiKey.trim(), LocalKbModelSource.Override, override);
  }

  // 统一链路：本机 token 代理自动注入鉴权，无需 apiKey；对话/向量模型都取自服务端清单。
  const proxyPort = deps.getProxyPort?.() ?? null;
  if (proxyPort) {
    const chatModel = override?.chatModel?.trim()
      || process.env.DOC_CLASSIFY_CHAT_MODEL?.trim()
      || deps.resolveChatModelId?.(DOC_CLASSIFY_DEFAULT_CHAT_MODEL)
      || DOC_CLASSIFY_DEFAULT_CHAT_MODEL;
    const embedModel = override?.embedModel?.trim()
      || process.env.DOC_CLASSIFY_EMBED_MODEL?.trim()
      || deps.resolveEmbedModelId?.()
      || DOC_CLASSIFY_DEFAULT_EMBED_MODEL;
    return {
      baseUrl: `http://127.0.0.1:${proxyPort}/v1`,
      apiKey: '',
      chatModel,
      embedModel,
      source: LocalKbModelSource.Proxy,
    };
  }

  const newapi = store?.get<{ apiKey?: string; apiUrl?: string }>(NEWAPI_CONFIG_KEY);
  if (newapi?.apiUrl?.trim() && newapi.apiKey?.trim()) {
    return withModels(`${newapi.apiUrl.trim().replace(/\/+$/, '')}/v1`, newapi.apiKey.trim(), LocalKbModelSource.NewApi,
      override ?? {});
  }
  return null;
}

/** 给渲染层看的配置状态，不含地址和密钥。 */
export function getDocClassifyModelConfigStatus(
  store: SqliteStore | null,
  deps: DocClassifyModelLinkDeps = {},
): LocalKbModelConfigStatus {
  const cfg = resolveDocClassifyModelConfig(store, deps);
  return {
    configured: !!cfg,
    source: cfg?.source ?? null,
    chatModel: cfg?.chatModel ?? DOC_CLASSIFY_DEFAULT_CHAT_MODEL,
    embedModel: cfg?.embedModel ?? DOC_CLASSIFY_DEFAULT_EMBED_MODEL,
  };
}
