import {
  type ApiFormat,
  type ProviderConfig as SharedProviderConfig,
  ProviderName,
  ProviderRegistry,
  resolveCodingPlanBaseUrl,
  resolveServerModelSupportsImage,
} from '../../shared/providers';
import {
  type LobsterAIRequestCapability,
  parseLobsterAIRequestCapabilities,
} from '../../shared/providers/lobsterAIRequestOptions';
import {
  applyModelRuntimeProfileMetadata,
  ModelRuntimeProfile,
  type ModelRuntimeProfile as ModelRuntimeProfileType,
  normalizeModelIdForComparison,
  parseModelRuntimeProfile,
} from '../../shared/providers/modelRuntimeProfiles';
import {
  type ModelThinkingConfig,
  parseModelThinkingConfig,
} from '../../shared/providers/modelThinking';
import type { SqliteStore } from '../sqliteStore';
import type { CoworkApiConfig } from './coworkConfigStore';
import { type AnthropicApiFormat,normalizeProviderApiFormat } from './coworkFormatTransform';
import {
  configureCoworkOpenAICompatProxy,
  getCoworkOpenAICompatProxyBaseURL,
  getCoworkOpenAICompatProxyStatus,
  type OpenAICompatProxyTarget,
} from './coworkOpenAICompatProxy';
import { readOpenAICodexAuthFile } from './openaiCodexAuth';
import { hasXaiOAuthCredential } from './xaiAuth';
// 手选专用（自部署）模型：不在服务端目录，主进程静态供给元数据（2026-11-16，
// 详见 coworkAutoFailover.ts 该常量的注释；循环引用不存在——那边只 import 类型）。
import {
  AUTO_FAILOVER_MANUAL_ONLY_MODEL_METADATA,
  isAutoFailoverManualOnlyModel,
} from './agentEngine/coworkAutoFailover';

type LocalProviderConfig = Omit<SharedProviderConfig, 'apiFormat'> & {
  apiFormat?: ApiFormat | 'native';
};

type ProviderModelConfig = {
  id: string;
  name: string;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  customParams?: Record<string, unknown>;
};

type ProviderModelInputConfig = {
  id: string;
  name?: string;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  customParams?: Record<string, unknown>;
};

type AppConfig = {
  model?: {
    defaultModel?: string;
    defaultModelProvider?: string;
  };
  providers?: Record<string, LocalProviderConfig>;
};

export type ServerModelMetadata = {
  modelId: string;
  modelName?: string;
  provider?: string;
  apiFormat?: string;
  runtimeProfile?: ModelRuntimeProfileType;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  thinkingConfig?: ModelThinkingConfig;
  requestCapabilities?: LobsterAIRequestCapability[];
  supportsToolCalling?: boolean;
  agenticReady?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  explicitContextCache?: boolean;
  isDefaultText?: number;
  isDefaultImage?: number;
  modelType?: number;
  group?: string;
  sortOrder?: number;
  /**
   * 模型评分（2026-11-09 后端在 /api/platform/modellist 新增，共 9 个字段：
   * 1 个综合分 + 8 个维度分，来自 model_type_mapping 表，运营改表即时生效）。
   *
   * 字段 → 意图路由维度的映射见 intentModelRouting.ts 的 SERVER_SCORE_DIMENSION_KEYS：
   * score=综合（BenchAlign 加权），scoreAg/scoreCo/scoreRe/scoreMm/scoreKn/scoreMl/
   * scoreIf/scoreMa = 智能体/编程/推理/多模态/知识/多语言/指令遵循/数学。
   *
   * ⚠️ null 语义是「未核实」，映射层已归一成 undefined —— 消费方判空即可，
   * **绝不能当 0 分**（对接文档《模型评分字段-前端对接文档.md》§4.1/4.3）。
   * 两套分数量纲不同（综合分≠维度分加权可推导），别混排。
   */
  score?: number;
  scoreAg?: number;
  scoreCo?: number;
  scoreRe?: number;
  scoreMm?: number;
  scoreKn?: number;
  scoreMl?: number;
  scoreIf?: number;
  scoreMa?: number;
};

type CachedServerModelMetadata = Omit<ServerModelMetadata, 'modelId'> & {
  invalidRuntimeProfile?: boolean;
};

export type ServerModelMetadataInput =
  Omit<ServerModelMetadata, 'runtimeProfile' | 'thinkingConfig' | 'requestCapabilities'>
  & { runtimeProfile?: unknown; thinkingConfig?: unknown; requestCapabilities?: unknown };

export const ServerModelRunGateReason = {
  MetadataMissing: 'metadata_missing',
  RuntimeProfileMissing: 'runtime_profile_missing',
  RuntimeProfileUnsupported: 'runtime_profile_unsupported',
  TransportUnsupported: 'transport_unsupported',
  ToolCallingUnavailable: 'tool_calling_unavailable',
  AgenticNotReady: 'agentic_not_ready',
} as const;

export type ServerModelRunGateReason =
  typeof ServerModelRunGateReason[keyof typeof ServerModelRunGateReason];

export type ServerModelRunGateResult =
  | { allowed: true; metadata: ServerModelMetadata }
  | { allowed: false; reason: ServerModelRunGateReason };

const KIMI_K3_SERVER_MODEL_IDS = new Set([
  'kimik3',
  'kimik3youdaoinner',
]);

/**
 * 套餐专属 K3 id 判定，喂给 resolveServerModelRefForRun 的
 * isKnownServerModelCandidate（main.ts 的 ensureServerModelReadyForRun）：裸 id
 * 不在任何 provider 清单里时，若命中则 fail-closed 要求刷新目录，避免把一个其实
 * 属于套餐的模型错分给 custom provider。
 *
 * 认的是上游套餐的命名习惯（`-YoudaoInner` 后缀）。2026-10-10 实测 NextWork 服务端
 * 29 条模型全为纯模型名、`YoudaoInner` 出现 0 次，所以当前恒为 false —— 但这条
 * fail-closed 通路本身要守住，别随上游命名变化再漏掉。
 */
export const isKnownPackageKimiK3ModelId = (modelId: string): boolean =>
  modelId.trim().toLowerCase() === 'kimi-k3-youdaoinner';

const isServerKimiK3Candidate = (
  metadata: Pick<ServerModelMetadataInput, 'modelId' | 'modelName' | 'provider'>,
): boolean => {
  const normalizedProvider = metadata.provider?.trim().toLowerCase();
  const normalizedName = metadata.modelName
    ? normalizeModelIdForComparison(metadata.modelName)
    : '';
  return KIMI_K3_SERVER_MODEL_IDS.has(normalizeModelIdForComparison(metadata.modelId))
    || (normalizedProvider === 'moonshot' && normalizedName === 'kimik3');
};

export type ApiConfigResolution = {
  config: CoworkApiConfig | null;
  error?: string;
  providerMetadata?: {
    providerName: string;
    authType?: SharedProviderConfig['authType'];
    codingPlanEnabled: boolean;
    runtimeProfile?: ModelRuntimeProfileType;
    supportsImage?: boolean;
    supportsVideo?: boolean;
    supportsThinking?: boolean;
    modelName?: string;
    contextWindow?: number;
    maxTokens?: number;
    thinkingConfig?: ModelThinkingConfig;
    requestCapabilities?: LobsterAIRequestCapability[];
  };
};

// Store getter function injected from main.ts
let storeGetter: (() => SqliteStore | null) | null = null;

export function setStoreGetter(getter: () => SqliteStore | null): void {
  storeGetter = getter;
}

// Auth token getter injected from main.ts for server model provider
let authTokensGetter: (() => { accessToken: string; refreshToken: string } | null) | null = null;

export function setAuthTokensGetter(getter: () => { accessToken: string; refreshToken: string } | null): void {
  authTokensGetter = getter;
}

// Server base URL getter injected from main.ts
let serverBaseUrlGetter: (() => string) | null = null;

export function setServerBaseUrlGetter(getter: () => string): void {
  serverBaseUrlGetter = getter;
}

// Cached server model metadata (populated when auth:getModels is called).
// Keyed by modelId -> server-provided metadata used for OpenClaw config sync.
let serverModelMetadataCache: Map<string, CachedServerModelMetadata> = new Map();
let defaultImageModelId: string | null = null;

type ComparableServerModelMetadata =
  Omit<ServerModelMetadata, 'runtimeProfile'>
  & { runtimeProfile?: string };

const serializeServerModelMetadata = (
  models: ComparableServerModelMetadata[],
): string => JSON.stringify(
  models
    .map((model) => ({
      modelId: model.modelId,
      modelName: model.modelName,
      provider: model.provider,
      apiFormat: model.apiFormat,
      runtimeProfile: model.runtimeProfile,
      supportsImage: model.supportsImage,
      supportsVideo: model.supportsVideo,
      supportsThinking: model.supportsThinking,
      thinkingConfig: model.thinkingConfig,
      requestCapabilities: model.requestCapabilities,
      supportsToolCalling: model.supportsToolCalling,
      agenticReady: model.agenticReady,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      explicitContextCache: model.explicitContextCache,
      isDefaultText: model.isDefaultText,
      isDefaultImage: model.isDefaultImage,
      modelType: model.modelType,
      group: model.group,
      sortOrder: model.sortOrder,
      score: model.score,
      scoreAg: model.scoreAg,
      scoreCo: model.scoreCo,
      scoreRe: model.scoreRe,
      scoreMm: model.scoreMm,
      scoreKn: model.scoreKn,
      scoreMl: model.scoreMl,
      scoreIf: model.scoreIf,
      scoreMa: model.scoreMa,
    }))
    .sort((a, b) => a.modelId.localeCompare(b.modelId)),
);

const getComparableServerModelMetadata = (
  cache: Map<string, CachedServerModelMetadata>,
): ComparableServerModelMetadata[] => Array.from(cache.entries()).map(([modelId, meta]) => ({
  modelId,
  modelName: meta.modelName,
  provider: meta.provider,
  apiFormat: meta.apiFormat,
  runtimeProfile: meta.invalidRuntimeProfile ? '__invalid__' : meta.runtimeProfile,
  supportsImage: meta.supportsImage,
  supportsVideo: meta.supportsVideo,
  supportsThinking: meta.supportsThinking,
  thinkingConfig: meta.thinkingConfig,
  requestCapabilities: meta.requestCapabilities,
  supportsToolCalling: meta.supportsToolCalling,
  agenticReady: meta.agenticReady,
  contextWindow: meta.contextWindow,
  maxTokens: meta.maxTokens,
  explicitContextCache: meta.explicitContextCache,
  isDefaultText: meta.isDefaultText,
  isDefaultImage: meta.isDefaultImage,
  modelType: meta.modelType,
  group: meta.group,
  sortOrder: meta.sortOrder,
  score: meta.score,
  scoreAg: meta.scoreAg,
  scoreCo: meta.scoreCo,
  scoreRe: meta.scoreRe,
  scoreMm: meta.scoreMm,
  scoreKn: meta.scoreKn,
  scoreMl: meta.scoreMl,
  scoreIf: meta.scoreIf,
  scoreMa: meta.scoreMa,
}));

export function updateServerModelMetadata(models: ServerModelMetadataInput[]): boolean {
  const previous = serializeServerModelMetadata(
    getComparableServerModelMetadata(serverModelMetadataCache),
  );
  const nextCache = new Map<string, CachedServerModelMetadata>();
  for (const model of models) {
    const modelId = model.modelId?.trim();
    if (!modelId) continue;

    const runtimeProfile = parseModelRuntimeProfile(model.runtimeProfile);
    const hasRuntimeProfileValue = model.runtimeProfile !== undefined
      && model.runtimeProfile !== null
      && model.runtimeProfile !== '';
    const invalidRuntimeProfile = hasRuntimeProfileValue && !runtimeProfile;
    if (invalidRuntimeProfile) {
      console.warn(
        `[ClaudeSettings] ignored unsupported runtime profile for server model "${modelId}".`,
      );
    }
    const runtimeMetadata = applyModelRuntimeProfileMetadata({
      supportsImage: model.supportsImage,
      supportsVideo: model.supportsVideo,
      supportsThinking: model.supportsThinking,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
    }, runtimeProfile);
    const thinkingConfig = runtimeMetadata.supportsThinking === true
      ? parseModelThinkingConfig(model.thinkingConfig)
      : undefined;
    const requestCapabilities = parseLobsterAIRequestCapabilities(model.requestCapabilities);

    nextCache.set(modelId, {
      modelName: model.modelName,
      provider: model.provider,
      apiFormat: model.apiFormat,
      runtimeProfile,
      ...(invalidRuntimeProfile
        ? { invalidRuntimeProfile: true }
        : {}),
      supportsImage: runtimeMetadata.supportsImage,
      supportsVideo: runtimeMetadata.supportsVideo,
      supportsThinking: runtimeMetadata.supportsThinking,
      thinkingConfig,
      requestCapabilities,
      supportsToolCalling: model.supportsToolCalling,
      agenticReady: model.agenticReady,
      contextWindow: runtimeMetadata.contextWindow,
      maxTokens: runtimeMetadata.maxTokens,
      explicitContextCache: model.explicitContextCache,
      isDefaultText: model.isDefaultText,
      isDefaultImage: model.isDefaultImage,
      modelType: model.modelType,
      group: model.group,
      sortOrder: model.sortOrder,
      score: model.score,
      scoreAg: model.scoreAg,
      scoreCo: model.scoreCo,
      scoreRe: model.scoreRe,
      scoreMm: model.scoreMm,
      scoreKn: model.scoreKn,
      scoreMl: model.scoreMl,
      scoreIf: model.scoreIf,
      scoreMa: model.scoreMa,
    });
  }
  const defaultImageModel = models.find(m => m.isDefaultImage === 1);
  defaultImageModelId = defaultImageModel?.modelId?.trim() || null;

  console.log('[ClaudeSettings] updateServerModelMetadata called');
  console.log('[ClaudeSettings] Total models cached:', models.length);
  console.log('[ClaudeSettings] Image generation models:', models.filter(m => m.modelType === 2).map(m => m.modelId));
  console.log('[ClaudeSettings] Default image model:', defaultImageModelId || 'not set');

  const next = serializeServerModelMetadata(getComparableServerModelMetadata(nextCache));
  // [2026-11-25] 目录「缩容」通知：本次刷新里被移除的模型（上一份有、这一份
  // 没有）。只在两侧都非空时计算——logout/清缓存（clearServerModelMetadata 或
  // 传入空数组）不是「全部下架」，绝不能触发（否则登录态一变就把在飞轮全杀
  // 了）。处理器在缓存切换前同步调用，异常各自兜住不许炸 getModels 主流程。
  if (serverModelMetadataCache.size > 0 && nextCache.size > 0) {
    const removedModelIds = new Set<string>();
    for (const modelId of serverModelMetadataCache.keys()) {
      if (!nextCache.has(modelId)) removedModelIds.add(modelId);
    }
    if (removedModelIds.size > 0 && serverCatalogChangeHandlers.size > 0) {
      for (const handler of serverCatalogChangeHandlers) {
        try {
          handler(removedModelIds);
        } catch (error) {
          console.warn(
            '[ClaudeSettings] server catalog change handler failed; continuing.',
            error,
          );
        }
      }
    }
  }
  serverModelMetadataCache = nextCache;
  return previous !== next;
}

/**
 * [2026-11-25] 目录变更处理器：入参 = 本次刷新中被移除的模型裸 id 集合（非空
 * 才会唤起）。用途见 adapter 的 abortCronRunsForRemovedModels——「执行中途模型
 * 被后台下架 → 在飞 cron run 立即停 + 落条」的第三道闸（前两道都在起跑时刻
 * 判定，盖不住起跑后才下架的窗口，现场 2026-11-25 16:12 喝水任务复现）。返回
 * 注销函数。处理器同步调用、异常已兜。
 */
export function registerServerCatalogChangeHandler(
  handler: (removedModelIds: ReadonlySet<string>) => void,
): () => void {
  serverCatalogChangeHandlers.add(handler);
  return () => {
    serverCatalogChangeHandlers.delete(handler);
  };
}

const serverCatalogChangeHandlers = new Set<(removedModelIds: ReadonlySet<string>) => void>();

export function clearServerModelMetadata(): void {
  serverModelMetadataCache.clear();
  defaultImageModelId = null;
}

/**
 * [2026-11-25] 判定一个模型 ref 是否仍在**服务端目录**（/api/platform/modellist，
 * 即 serverModelMetadataCache 的来源）里。口径（产品/算法拍板）：以后端模型列表
 * 为准——列表里没有 = 不可用，**不以 NewAPI 通道的实际行为为准**。现场反例
 * （job 5ae2d03a「查询北京天气」）：qwen3.5-plus 已从目录下架，上游通道却仍返回
 * 200，引擎 allowlist 又因 config 重写漂移而放行 → 任务在「模型不可用」的红字下
 * 跑出一轮「成功 24.6s」，界面自相矛盾。此函数给主进程两道拦截（发起前预检、
 * cron started 事件闸）提供统一判据。
 *
 * 保守口径（与 main.ts openClawModelAllowedByEnginePolicy 的纪律一致：
 * 宁可判不了，绝不误判 false）：
 *   - true：ref 剥掉 provider 前缀与 #profile 后缀后的裸 id 在缓存里；
 *   - false：缓存非空且裸 id 确定不在（手选专用模型除外，见下）；
 *   - null：ref 空 / 剥不出裸 id / 缓存整体为空（未登录、getModels 尚未返回、
 *     拉取失败）—— 判不了，调用方一律放行。
 *
 * 手选专用（自部署）模型（AUTO_FAILOVER_MANUAL_ONLY_MODEL_METADATA，如
 * xjyh-ds-flash）本就不在服务端目录里，但它是合法可跑的通道（详见
 * coworkAutoFailover.ts 的注释）—— 永远返回 null（判不了），不参与「目录
 * 没有 = 不可用」的判定，否则用户钉了手选模型的任务会被误拦。
 */
/**
 * [2026-11-25] 从模型 ref（`provider/model`、可能带 `#profile` 后缀）剥出裸模型
 * id。isServerCatalogModelAvailable 与目录变更闸（adapter 的
 * abortCronRunsForRemovedModels）共用同一剥法，避免两处口径漂移。
 */
export function serverCatalogModelBareId(modelRef: string | undefined | null): string | null {
  const ref = (modelRef ?? '').trim().split('#')[0]?.trim() ?? '';
  if (!ref) return null;
  const lastSlash = ref.lastIndexOf('/');
  const bareId = (lastSlash >= 0 ? ref.slice(lastSlash + 1) : ref).trim();
  return bareId || null;
}

export function isServerCatalogModelAvailable(modelRef: string | undefined | null): boolean | null {
  const bareId = serverCatalogModelBareId(modelRef);
  if (!bareId) return null;
  if (isAutoFailoverManualOnlyModel(bareId)) return null;
  if (serverModelMetadataCache.size === 0) return null;
  return serverModelMetadataCache.has(bareId);
}

export function getDefaultImageModelId(): string | null {
  return defaultImageModelId;
}

export function getAllServerModelMetadata(): ServerModelMetadata[] {
  return Array.from(serverModelMetadataCache.entries()).map(([modelId, meta]) => ({
    modelId,
    modelName: meta.modelName,
    provider: meta.provider,
    apiFormat: meta.apiFormat,
    runtimeProfile: meta.runtimeProfile,
    supportsImage: meta.supportsImage,
    supportsVideo: meta.supportsVideo,
    supportsThinking: meta.supportsThinking,
    thinkingConfig: meta.thinkingConfig,
    requestCapabilities: meta.requestCapabilities,
    supportsToolCalling: meta.supportsToolCalling,
    agenticReady: meta.agenticReady,
    contextWindow: meta.contextWindow,
    maxTokens: meta.maxTokens,
    explicitContextCache: meta.explicitContextCache,
    isDefaultText: meta.isDefaultText,
    isDefaultImage: meta.isDefaultImage,
    modelType: meta.modelType,
    group: meta.group,
    sortOrder: meta.sortOrder,
    // 模型评分（2026-11-12 补）：这 9 个字段此前只在 getServerModelMetadata
    // 单条查询里透传，本函数（**意图路由 provider 唯一的数据源**，见 main.ts 的
    // setModelRoutingCatalogProvider）漏了，导致 resolveModelDimensionScore 连
    // composite 回落都拿不到 → 维度链恒等、按任务类型选模型整条链路不生效。
    // 与 serializeServerModelMetadata / getComparableServerModelMetadata 保持同款。
    score: meta.score,
    scoreAg: meta.scoreAg,
    scoreCo: meta.scoreCo,
    scoreRe: meta.scoreRe,
    scoreMm: meta.scoreMm,
    scoreKn: meta.scoreKn,
    scoreMl: meta.scoreMl,
    scoreIf: meta.scoreIf,
    scoreMa: meta.scoreMa,
  }));
}

export function getServerModelMetadata(modelId: string): ServerModelMetadata | null {
  const normalizedModelId = modelId.trim();
  if (!normalizedModelId) return null;
  const metadata = serverModelMetadataCache.get(normalizedModelId);
  if (!metadata) return null;
  return {
    modelId: normalizedModelId,
    modelName: metadata.modelName,
    provider: metadata.provider,
    apiFormat: metadata.apiFormat,
    runtimeProfile: metadata.runtimeProfile,
    supportsImage: metadata.supportsImage,
    supportsVideo: metadata.supportsVideo,
    supportsThinking: metadata.supportsThinking,
    thinkingConfig: metadata.thinkingConfig,
    requestCapabilities: metadata.requestCapabilities,
    supportsToolCalling: metadata.supportsToolCalling,
    agenticReady: metadata.agenticReady,
    contextWindow: metadata.contextWindow,
    maxTokens: metadata.maxTokens,
    explicitContextCache: metadata.explicitContextCache,
    group: metadata.group,
    sortOrder: metadata.sortOrder,
    score: metadata.score,
    scoreAg: metadata.scoreAg,
    scoreCo: metadata.scoreCo,
    scoreRe: metadata.scoreRe,
    scoreMm: metadata.scoreMm,
    scoreKn: metadata.scoreKn,
    scoreMl: metadata.scoreMl,
    scoreIf: metadata.scoreIf,
    scoreMa: metadata.scoreMa,
  };
}

export function evaluateServerModelRunGate(modelId: string): ServerModelRunGateResult {
  const normalizedModelId = modelId.trim();
  // 手选专用（自部署）模型不在服务端目录，缓存里自然没有 —— 静态元数据放行
  // （2026-11-16）。字段口径按「无 runtimeProfile 的服务端模型」那条既有回退：
  // Kimi-K3 候选走内置档案，其余按 metadata 原样放行（下面的强校验只对「服务端
  // 明确声明过 runtimeProfile」的模型生效，注释见 MoonshotKimiK3 那段）。静态
  // 元数据已含 apiFormat=openai / supportsToolCalling / agenticReady，即按无
  // runtimeProfile 形态放行后链路仍能对齐 direct 通道的最低要求。
  if (!normalizedModelId || !serverModelMetadataCache.has(normalizedModelId)) {
    const manualOnlyMetadata = normalizedModelId
      ? AUTO_FAILOVER_MANUAL_ONLY_MODEL_METADATA[normalizedModelId]
      : undefined;
    if (manualOnlyMetadata) {
      const { modelId: _ignored, ...metadata } = manualOnlyMetadata;
      return { allowed: true, metadata: { modelId: normalizedModelId, ...metadata } };
    }
  }
  const cachedMetadata = normalizedModelId
    ? serverModelMetadataCache.get(normalizedModelId)
    : undefined;
  if (!cachedMetadata) {
    return { allowed: false, reason: ServerModelRunGateReason.MetadataMissing };
  }
  if (cachedMetadata.invalidRuntimeProfile) {
    return {
      allowed: false,
      reason: ServerModelRunGateReason.RuntimeProfileUnsupported,
    };
  }

  const metadata = getServerModelMetadata(normalizedModelId);
  if (!metadata) {
    return { allowed: false, reason: ServerModelRunGateReason.MetadataMissing };
  }
  if (!metadata.runtimeProfile) {
    if (isServerKimiK3Candidate(metadata)) {
      // 服务端没下发 runtimeProfile，但模型名明确是 K3 → 回退到内置档案放行，
      // 而不是硬拦。
      //
      // 2026-10-10：这里原来直接返回 RuntimeProfileMissing，结果是客户端把 K3
      // 自己关在了门外 —— NextWork 的服务端是 new-api 转发网关，清单里从来不带
      // runtimeProfile（22 个文本模型一个都没有，连 modelId/provider 都没有），
      // 拦下之后请求根本到不了网关，用户看到的就是「当前模型配置暂不兼容」。
      // 回退理由与 resolveModelRuntimeProfile 同源：K3 需要哪套 transport 是
      // Kimi 官方文档规定的，客户端本来就掌握这个知识，而清单里其他需要非标准
      // 兼容的模型（DeepSeek v4 / Qwen 系）也一直是按模型名自判的。
      //
      // 注意下面那组校验：apiFormat / supportsToolCalling / agenticReady 仍然
      // 只对「服务端明确声明过 runtimeProfile」的模型生效（见本函数下半段）。
      // 服务端既然一个受控字段都没声明，这几项无从校验，只能按「模型名命中即
      // 信任」处理 —— 这是本条回退成立的代价，写在这里以免日后误当成漏检。
      return {
        allowed: true,
        metadata: {
          ...metadata,
          runtimeProfile: ModelRuntimeProfile.MoonshotKimiK3,
        },
      };
    }
    return { allowed: true, metadata };
  }
  if (metadata.runtimeProfile !== ModelRuntimeProfile.MoonshotKimiK3) {
    return {
      allowed: false,
      reason: ServerModelRunGateReason.RuntimeProfileUnsupported,
    };
  }
  if (metadata.apiFormat?.trim().toLowerCase() !== 'openai') {
    return { allowed: false, reason: ServerModelRunGateReason.TransportUnsupported };
  }
  if (metadata.supportsToolCalling !== true) {
    return { allowed: false, reason: ServerModelRunGateReason.ToolCallingUnavailable };
  }
  if (metadata.agenticReady !== true) {
    return { allowed: false, reason: ServerModelRunGateReason.AgenticNotReady };
  }
  return { allowed: true, metadata };
}

/**
 * 服务端模型清单里最合适的兜底文本模型。口径与 main.ts 的 resolveDirectModel
 * 保持一致：优先服务端标记的默认文本模型，其次清单首个。清单为空时返回 null。
 */
function resolveCatalogFallbackModelId(): string | null {
  const models = getAllServerModelMetadata();
  if (models.length === 0) return null;
  return models.find(model => model.isDefaultText === 1)?.modelId
    ?? models[0]?.modelId
    ?? null;
}

/**
 * 服务端模型清单里的向量（embedding）模型。用于文档归类等需要向量的链路：
 * 向量模型不能用对话模型顶替，清单里没有时返回 null，由调用方回退默认字面量。
 */
export function resolveEmbeddingModelIdFromCatalog(): string | null {
  const models = getAllServerModelMetadata();
  return models.find(model => /embedding/i.test(model.modelId))?.modelId ?? null;
}

/**
 * 在服务端模型清单里挑选入云前审计（模型裁决 / 模型提取）使用的模型 id。
 *
 * 清单里的 id 是服务端实际下发的名字（例如 `deepseek-v4.1-flash-1017`），
 * 早期硬编码的 `deepseek-v4.1-flash` 往往不在清单中；此处按优先级兜底，
 * 避免整条模型链路因一个过时的字面量而静默降级：
 *   1. 精确命中首选 id；
 *   2. 首选 id 的同族（前缀命中，如 `deepseek-v4.1-flash` → `…-1017`）；
 *   3. 调用方给的候选顺序（聊天 auto 模式的实时候选链：fast/default 档在前，
 *      已由调用方按实时清单过滤）；
 *   4. 服务端标记的默认文本模型；
 *   5. 首个名字含 flash 的文本模型（便宜、稳定、出干净 JSON）；
 *   6. 清单首个文本模型。
 * 清单为空返回 null（调用方降级规则）。
 */
export function resolveKnowledgeAuditModelId(
  preferred: string,
  candidateIds: readonly string[] = [],
): string | null {
  const models = getAllServerModelMetadata();
  if (models.length === 0) return null;

  const textModels = models.filter(model => model.modelType !== 2 && model.isDefaultImage !== 1);
  const pool = textModels.length > 0 ? textModels : models;
  const has = (modelId: string): boolean => pool.some(model => model.modelId === modelId);

  const trimmed = preferred.trim();
  if (trimmed) {
    const exact = pool.find(model => model.modelId === trimmed);
    if (exact) return exact.modelId;
    const family = pool.find(model => model.modelId.startsWith(trimmed));
    if (family) return family.modelId;
  }

  for (const candidateId of candidateIds) {
    if (candidateId && has(candidateId)) return candidateId;
  }

  return pool.find(model => model.isDefaultText === 1)?.modelId
    ?? pool.find(model => /flash/i.test(model.modelId))?.modelId
    ?? pool[0]?.modelId
    ?? null;
}

function buildServerFallbackModels(effectiveModelId: string): NonNullable<LocalProviderConfig['models']> {
  const models = getAllServerModelMetadata().map((model) => ({
    id: model.modelId,
    name: model.modelName || model.modelId,
    supportsImage: resolveServerModelSupportsImage(model.modelId, model.supportsImage),
    supportsVideo: model.supportsVideo,
    supportsThinking: model.supportsThinking,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  }));

  // 只在清单里确实有这个模型（有元数据）时才补一条。模型已被服务端下架时
  // 补进去等于把一个服务端不认的模型报给引擎，调用必然失败。
  // 手选专用（自部署）模型例外（2026-11-16）：服务端目录不下发它是常态，
  // 用户手选要求跑它就得注册——静态元数据供给，真跑不通由引擎如实报错。
  let cachedMeta = serverModelMetadataCache.get(effectiveModelId);
  if (!cachedMeta && isAutoFailoverManualOnlyModel(effectiveModelId)) {
    cachedMeta = AUTO_FAILOVER_MANUAL_ONLY_MODEL_METADATA[effectiveModelId];
  }
  if (cachedMeta && !models.some(model => model.id === effectiveModelId)) {
    models.unshift({
      id: effectiveModelId,
      name: cachedMeta?.modelName || effectiveModelId,
      supportsImage: resolveServerModelSupportsImage(effectiveModelId, cachedMeta?.supportsImage),
      supportsVideo: cachedMeta?.supportsVideo,
      supportsThinking: cachedMeta?.supportsThinking,
      contextWindow: cachedMeta?.contextWindow,
      maxTokens: cachedMeta?.maxTokens,
    });
  }

  return models;
}

function normalizeProviderModels(providerName: string, models?: ProviderModelInputConfig[]): ProviderModelConfig[] {
  return (models ?? [])
    .filter(model => model.id?.trim())
    .map(model => {
      const contextWindow = ProviderRegistry.resolveModelContextWindow(
        providerName,
        model.id,
        model.contextWindow,
      );
      const supportsThinking = ProviderRegistry.resolveModelSupportsThinking(
        providerName,
        model.id,
        model.supportsThinking,
      );
      const supportsVideo = ProviderRegistry.resolveModelSupportsVideo(
        providerName,
        model.id,
        model.supportsVideo,
      );
      const maxTokens = ProviderRegistry.resolveModelMaxTokens(
        providerName,
        model.id,
        model.maxTokens,
      );
      return {
        ...model,
        name: model.name || model.id,
        supportsImage: ProviderRegistry.resolveModelSupportsImage(
          providerName,
          model.id,
          model.supportsImage,
        ),
        ...(supportsVideo ? { supportsVideo } : {}),
        ...(supportsThinking ? { supportsThinking } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {}),
      };
    });
}

const getStore = (): SqliteStore | null => {
  if (!storeGetter) {
    return null;
  }
  return storeGetter();
};

export function getNewApiConfigFromStore(): { apiKey?: string; apiUrl?: string } | null {
  return getStore()?.get('newapi_config') ?? null;
}

type MatchedProvider = {
  providerName: string;
  providerConfig: LocalProviderConfig;
  modelId: string;
  apiFormat: AnthropicApiFormat;
  baseURL: string;
  runtimeProfile?: ModelRuntimeProfileType;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  modelName?: string;
  contextWindow?: number;
  maxTokens?: number;
};

function getEffectiveProviderApiFormat(providerName: string, apiFormat: unknown): AnthropicApiFormat {
  if (
    providerName === ProviderName.OpenAI
    || providerName === ProviderName.Gemini
    || providerName === ProviderName.Xai
    || providerName === ProviderName.StepFun
    || providerName === ProviderName.Youdaozhiyun
    || providerName === ProviderName.Copilot
  ) {
    return 'openai';
  }
  if (providerName === ProviderName.Anthropic) {
    return 'anthropic';
  }
  return normalizeProviderApiFormat(apiFormat);
}

function providerRequiresApiKey(providerName: string): boolean {
  return providerName !== ProviderName.Ollama
    && providerName !== ProviderName.LmStudio
    && providerName !== ProviderName.Copilot;
}

function shouldUseOpenAICodexOAuth(providerName: string, providerConfig: LocalProviderConfig): boolean {
  if (providerName !== ProviderName.OpenAI) {
    return false;
  }
  if (providerConfig.authType === 'oauth') {
    return true;
  }
  if (providerConfig.apiKey?.trim()) {
    return false;
  }
  return readOpenAICodexAuthFile() !== null;
}

/**
 * xAI OAuth mode: the credential lives in the OpenClaw auth-profiles store
 * (written by xaiAuth.ts) and the runtime's bundled xai plugin injects and
 * refreshes the Bearer token, so no local API key exists in oauth mode.
 */
function shouldUseXaiOAuth(providerName: string, providerConfig: LocalProviderConfig): boolean {
  return providerName === ProviderName.Xai && providerConfig.authType === 'oauth';
}

function tryLobsteraiServerFallback(modelId?: string): MatchedProvider | null {
  const tokens = authTokensGetter?.();
  const serverBaseUrl = serverBaseUrlGetter?.();
  console.log('[ClaudeSettings] tryLobsteraiServerFallback called:', { hasTokens: !!tokens, hasServerBaseUrl: !!serverBaseUrl, modelId });
  
  if (!tokens?.accessToken || !serverBaseUrl) return null;
  
  // 尝试从 newapi_config 中获取配置
  const sqliteStore = getStore();
  let baseURL = `${serverBaseUrl}/api/proxy/v1`; // 默认路径
  let apiKey = tokens.accessToken; // 默认使用 accessToken
  
  console.log('[ClaudeSettings] Checking newapi_config, hasStore:', !!sqliteStore);
  
  if (sqliteStore) {
    try {
      const newapiConfig = sqliteStore.get<{ apiKey: string; apiUrl: string }>('newapi_config');
      console.log('[ClaudeSettings] Retrieved newapi_config:', { hasConfig: !!newapiConfig, hasApiUrl: !!newapiConfig?.apiUrl, hasApiKey: !!newapiConfig?.apiKey });
      
      if (newapiConfig?.apiUrl && newapiConfig?.apiKey) {
        // 使用 NewAPI 配置
        baseURL = `${newapiConfig.apiUrl}/v1`;
        apiKey = newapiConfig.apiKey;
        console.log('[ClaudeSettings] Using NewAPI config:', { baseURL: baseURL, hasApiKey: !!apiKey });
      } else {
        console.log('[ClaudeSettings] NewAPI config incomplete, using default');
      }
    } catch (error) {
      console.error('[ClaudeSettings] Failed to get newapi_config:', error);
    }
  }
  
  // 如果没有指定 modelId，尝试从配置或服务端模型列表中获取
  let effectiveModelId = modelId?.trim();
  
  if (!effectiveModelId && sqliteStore) {
    try {
      // 方法1：尝试从 app_config 中获取默认模型
      const appConfig = sqliteStore.get<AppConfig>('app_config');
      effectiveModelId = appConfig?.model?.defaultModel?.trim();
      console.log('[ClaudeSettings] Got default model from app_config:', effectiveModelId);
      
      // 方法2：如果还是没有，从服务端模型元数据中选择第一个
      if (!effectiveModelId && serverModelMetadataCache.size > 0) {
        const firstModel = Array.from(serverModelMetadataCache.keys())[0];
        effectiveModelId = firstModel;
        console.log('[ClaudeSettings] Using first available server model:', effectiveModelId);
      }
    } catch (error) {
      console.error('[ClaudeSettings] Failed to get default model:', error);
    }
  }
  
  // 如果仍然没有模型，返回 null 而不是使用占位符
  if (!effectiveModelId) {
    console.warn('[ClaudeSettings] No model available for lobsterai-server fallback');
    return null;
  }
  
  // 悬空模型守卫：全局默认模型（或用户上次选的模型）已被服务端下架时，
  // 不能再把这个名字往下传。它会经 openclawConfigSync 的
  // addExplicitContextCacheDefault 落进 agents.defaults.models，而
  // models.providers["lobsterai-server"].models 只由服务端清单构建 —— 引擎
  // 随即抛「Found agents.defaults.models[...], but no matching
  // models.providers[...].models[] entry」并拒绝整个 turn，用户看到的是
  // 模型不可用。回退到清单里的默认文本模型，让 primary 与 allowlist 都落在
  // 可用模型上。
  //
  // 2026-11-16 例外：手选专用（自部署）模型不在服务端目录里是常态而非下架
  // ——用户手选它就是明确要求跑它（用户口径「非要选择，那是他自己的要求」），
  // 判成「已下架」无声换成目录默认等于无视手选。这里注入静态元数据放行；
  // 真跑不通时由引擎/运行时如实报错，用户看得见、可重试。auto 侧不受影响：
  // 一切 auto 自动选择仍被 isAutoFailoverManualOnlyModel 挡在这批模型之外。
  let cachedMeta = serverModelMetadataCache.get(effectiveModelId)
    ?? (isAutoFailoverManualOnlyModel(effectiveModelId)
      ? AUTO_FAILOVER_MANUAL_ONLY_MODEL_METADATA[effectiveModelId]
      : undefined);
  if (!cachedMeta && serverModelMetadataCache.size > 0) {
    const fallbackModelId = resolveCatalogFallbackModelId();
    if (fallbackModelId) {
      console.warn(
        `[ClaudeSettings] server model "${effectiveModelId}" is no longer in the server catalog; falling back to "${fallbackModelId}".`,
      );
      effectiveModelId = fallbackModelId;
      cachedMeta = serverModelMetadataCache.get(effectiveModelId);
    }
  }

  const effectiveApiFormat = cachedMeta?.apiFormat
    ? normalizeProviderApiFormat(cachedMeta.apiFormat)
    : 'openai';
  
  console.log('[ClaudeSettings] lobsterai-server fallback activated:', {
    baseURL,
    modelId: effectiveModelId,
    apiFormat: effectiveApiFormat,
    supportsImage: resolveServerModelSupportsImage(effectiveModelId, cachedMeta?.supportsImage),
    supportsThinking: cachedMeta?.supportsThinking,
  });
  const resolvedSupportsImage = resolveServerModelSupportsImage(effectiveModelId, cachedMeta?.supportsImage);
  return {
    providerName: ProviderName.LobsteraiServer,
    providerConfig: { 
      enabled: true, 
      apiKey: apiKey, 
      baseUrl: baseURL, 
      apiFormat: effectiveApiFormat,
      models: buildServerFallbackModels(effectiveModelId),
    },
    modelId: effectiveModelId,
    apiFormat: effectiveApiFormat,
    baseURL,
    runtimeProfile: cachedMeta?.runtimeProfile,
    supportsImage: resolvedSupportsImage,
    supportsVideo: cachedMeta?.supportsVideo,
    supportsThinking: cachedMeta?.supportsThinking,
    modelName: cachedMeta?.modelName,
    contextWindow: cachedMeta?.contextWindow,
    maxTokens: cachedMeta?.maxTokens,
  };
}

function resolveMatchedProvider(appConfig: AppConfig, explicitSelection = false): { matched: MatchedProvider | null; error?: string } {
  const providers = appConfig.providers ?? {};

  const resolveFallbackModel = (): {
    providerName: string;
    providerConfig: LocalProviderConfig;
    modelId: string;
  } | null => {
    for (const [providerName, providerConfig] of Object.entries(providers)) {
      if (!providerConfig?.enabled || !providerConfig.models || providerConfig.models.length === 0) {
        continue;
      }
      const fallbackModel = providerConfig.models.find((model) => model.id?.trim());
      if (!fallbackModel) {
        continue;
      }
      return {
        providerName,
        providerConfig,
        modelId: fallbackModel.id.trim(),
      };
    }
    return null;
  };

  const configuredModelId = appConfig.model?.defaultModel?.trim();
  const preferredProviderName = appConfig.model?.defaultModelProvider?.trim();
  
  console.log('[ClaudeSettings] resolveMatchedProvider called:', { 
    configuredModelId, 
    preferredProviderName,
    hasProviders: !!appConfig.providers,
    providersCount: Object.keys(appConfig.providers || {}).length
  });
  
  // 优先尝试使用 lobsterai-server（NewAPI）
  // 如果用户已登录并配置了 newapi_config，应该优先使用
  // 即使 preferredProviderName 没有设置，也尝试使用 lobsterai-server
  const shouldTryLobsteraiServer = 
    !preferredProviderName || // 没有指定 provider
    preferredProviderName === ProviderName.LobsteraiServer || // 明确指定了 lobsterai-server
    configuredModelId; // 有配置的模型 ID（可能是从 NewAPI 获取的）
  
  if (shouldTryLobsteraiServer && (!explicitSelection || preferredProviderName === ProviderName.LobsteraiServer)) {
    console.log('[ClaudeSettings] Trying lobsterai-server fallback...');
    const serverFallback = tryLobsteraiServerFallback(configuredModelId);
    if (serverFallback) {
      console.log('[ClaudeSettings] Using lobsterai-server fallback');
      return { matched: serverFallback };
    } else {
      console.log('[ClaudeSettings] lobsterai-server fallback returned null');
    }
  }
  
  let modelId = configuredModelId || '';
  
  // 如果没有配置模型，尝试从 provider 中查找
  if (!modelId) {
    const fallback = resolveFallbackModel();
    if (!fallback) {
      return { matched: null, error: 'No available model configured in enabled providers.' };
    }
    modelId = fallback.modelId;
  }

  let providerEntry: [string, LocalProviderConfig] | undefined;

  console.log(`[ClaudeSettings] Resolving model: ${modelId}, preferredProvider: ${preferredProviderName}`);

  if (preferredProviderName && preferredProviderName !== ProviderName.LobsteraiServer) {
    const preferredProvider = providers[preferredProviderName];
    console.log(`[ClaudeSettings] Checking preferred provider ${preferredProviderName}:`, {
      enabled: preferredProvider?.enabled,
      hasModels: !!preferredProvider?.models,
      modelCount: preferredProvider?.models?.length,
      models: preferredProvider?.models?.map(m => m.id),
    });
    if (
      preferredProvider?.enabled
      && preferredProvider.models?.some((model) => model.id === modelId)
    ) {
      console.log(`[ClaudeSettings] Found model ${modelId} in preferred provider ${preferredProviderName}`);
      providerEntry = [preferredProviderName, preferredProvider];
    }
  }

  if (!providerEntry) {
    console.log(`[ClaudeSettings] Searching for model ${modelId} in all enabled providers...`);
    providerEntry = Object.entries(providers).find(([provName, provider]) => {
      if (!provider?.enabled || !provider.models) {
        return false;
      }
      const hasModel = provider.models.some((model) => model.id === modelId);
      if (hasModel) {
        console.log(`[ClaudeSettings] Found model ${modelId} in provider ${provName}`);
      }
      return hasModel;
    });
  }

  // 如果找不到精确匹配的模型，尝试根据模型名称前缀推断提供商
  if (!providerEntry && modelId) {
    const modelPrefix = modelId.split('-')[0].toLowerCase();
    const providerByPrefix: Record<string, string> = {
      'qwen': ProviderName.Qwen,
      'glm': ProviderName.Zhipu,
      'deepseek': ProviderName.DeepSeek,
      'kimi': ProviderName.Moonshot,
      'moonshot': ProviderName.Moonshot,
      'gpt': ProviderName.OpenAI,
      'claude': ProviderName.Anthropic,
      'gemini': ProviderName.Gemini,
      'doubao': ProviderName.Volcengine,
      'minimax': ProviderName.Minimax,
      'step': ProviderName.StepFun,
      'mimo': ProviderName.Xiaomi,
    };
    
    const inferredProviderName = providerByPrefix[modelPrefix];
    if (inferredProviderName) {
      const inferredProvider = providers[inferredProviderName];
      if (inferredProvider?.enabled && inferredProvider.baseUrl) {
        console.log(`[ClaudeSettings] Model ${modelId} not found in provider list, inferring provider: ${inferredProviderName}`);
        providerEntry = [inferredProviderName, inferredProvider];
      }
    }
  }

  if (!providerEntry) {
    const fallback = resolveFallbackModel();
    if (fallback) {
      modelId = fallback.modelId;
      providerEntry = [fallback.providerName, fallback.providerConfig];
    } else {
      const serverFallback = tryLobsteraiServerFallback(modelId);
      if (serverFallback) return { matched: serverFallback };
      return { matched: null, error: `No enabled provider found for model: ${modelId}` };
    }
  }

  const [providerName, storedProviderConfig] = providerEntry;
  const providerConfig = shouldUseOpenAICodexOAuth(providerName, storedProviderConfig)
    ? { ...storedProviderConfig, authType: 'oauth' as const }
    : storedProviderConfig;
  const normalizedProviderModels = normalizeProviderModels(providerName, providerConfig.models);

  // MiniMax OAuth mode guard: if OAuth is selected but login has not been completed,
  // do not use a stale API key as an OAuth token.
  if (
    providerName === ProviderName.Minimax
    && providerConfig.authType === 'oauth'
    && !providerConfig.oauthAccessToken?.trim()
  ) {
    const serverFallback = tryLobsteraiServerFallback(modelId);
    if (serverFallback) return { matched: serverFallback };
    return { matched: null, error: 'MiniMax OAuth mode selected but login not completed.' };
  }

  // xAI OAuth mode guard: without a credential in the OpenClaw auth-profiles
  // store the provider cannot serve requests yet.
  if (shouldUseXaiOAuth(providerName, providerConfig) && !hasXaiOAuthCredential()) {
    const serverFallback = tryLobsteraiServerFallback(modelId);
    if (serverFallback) return { matched: serverFallback };
    return { matched: null, error: 'xAI OAuth mode selected but login not completed.' };
  }

  let apiFormat = getEffectiveProviderApiFormat(providerName, providerConfig.apiFormat);
  let baseURL = providerConfig.baseUrl?.trim();

  if (providerConfig.codingPlanEnabled) {
    const resolved = resolveCodingPlanBaseUrl(providerName, true, apiFormat, baseURL ?? '');
    baseURL = resolved.baseUrl;
    apiFormat = resolved.effectiveFormat;
  }

  if (!baseURL) {
    const serverFallback = tryLobsteraiServerFallback(modelId);
    if (serverFallback) return { matched: serverFallback };
    return { matched: null, error: `Provider ${providerName} is missing base URL.` };
  }

  const hasApiKey = providerConfig.apiKey?.trim();
  const hasOAuthCreds =
    (providerName === ProviderName.Minimax && providerConfig.authType === 'oauth' && !!providerConfig.oauthAccessToken?.trim())
    || shouldUseOpenAICodexOAuth(providerName, providerConfig)
    || (shouldUseXaiOAuth(providerName, providerConfig) && hasXaiOAuthCredential());
  if (apiFormat === 'anthropic' && providerRequiresApiKey(providerName) && !hasApiKey && !hasOAuthCreds) {
    const serverFallback = tryLobsteraiServerFallback(modelId);
    if (serverFallback) return { matched: serverFallback };
    return { matched: null, error: `Provider ${providerName} requires API key for Anthropic-compatible mode.` };
  }

  const matchedModel = normalizedProviderModels.find((m) => m.id === modelId);

  // 如果在模型列表中找不到该模型，但提供商已启用且有 baseURL，
  // 仍然允许使用（可能是后端新增的模型）
  // 使用默认的 supportsImage 和 modelName
  const supportsImage = matchedModel?.supportsImage ?? false;
  const modelName = matchedModel?.name ?? modelId;

  return {
    matched: {
      providerName,
      providerConfig: {
        ...providerConfig,
        models: normalizedProviderModels,
      },
      modelId,
      apiFormat,
      baseURL,
      supportsImage,
      supportsVideo: matchedModel?.supportsVideo,
      supportsThinking: matchedModel?.supportsThinking,
      modelName,
      contextWindow: matchedModel?.contextWindow,
      maxTokens: matchedModel?.maxTokens,
    },
  };
}

export function resolveCurrentApiConfig(target: OpenAICompatProxyTarget = 'local'): ApiConfigResolution {
  const sqliteStore = getStore();
  if (!sqliteStore) {
    return {
      config: null,
      error: 'Store is not initialized.',
    };
  }

  const appConfig = sqliteStore.get<AppConfig>('app_config');
  if (!appConfig) {
    return {
      config: null,
      error: 'Application config not found.',
    };
  }

  const { matched, error } = resolveMatchedProvider(appConfig);
  if (!matched) {
    return {
      config: null,
      error,
    };
  }

  const resolvedBaseURL = matched.baseURL;
  const resolvedApiKey = matched.providerConfig.apiKey?.trim() || '';
  // Providers that don't require auth (e.g. Ollama) still need a non-empty
  // placeholder so downstream components (OpenClaw gateway, compat proxy)
  // don't reject the request with "No API key found for provider".
  const effectiveApiKey = resolvedApiKey
    || (!providerRequiresApiKey(matched.providerName) ? 'sk-lobsterai-local' : '');

  if (matched.apiFormat === 'anthropic') {
    return {
      config: {
        apiKey: effectiveApiKey,
        baseURL: resolvedBaseURL,
        model: matched.modelId,
        apiType: 'anthropic',
      },
      providerMetadata: {
        providerName: matched.providerName,
        authType: matched.providerConfig.authType,
        codingPlanEnabled: !!matched.providerConfig.codingPlanEnabled,
        runtimeProfile: matched.runtimeProfile,
        supportsImage: matched.supportsImage,
        supportsVideo: matched.supportsVideo,
        supportsThinking: matched.supportsThinking,
        modelName: matched.modelName,
        contextWindow: matched.contextWindow,
        maxTokens: matched.maxTokens,
      },
    };
  }

  const proxyStatus = getCoworkOpenAICompatProxyStatus();
  if (!proxyStatus.running) {
    return {
      config: null,
      error: 'OpenAI compatibility proxy is not running.',
    };
  }

  configureCoworkOpenAICompatProxy({
    baseURL: resolvedBaseURL,
    apiKey: resolvedApiKey || undefined,
    model: matched.modelId,
    provider: matched.providerName,
  });

  const proxyBaseURL = getCoworkOpenAICompatProxyBaseURL(target);
  if (!proxyBaseURL) {
    return {
      config: null,
      error: 'OpenAI compatibility proxy base URL is unavailable.',
    };
  }

  return {
    config: {
      apiKey: resolvedApiKey || 'lobsterai-openai-compat',
      baseURL: proxyBaseURL,
      model: matched.modelId,
      apiType: 'openai',
    },
    providerMetadata: {
      providerName: matched.providerName,
      authType: matched.providerConfig.authType,
      codingPlanEnabled: !!matched.providerConfig.codingPlanEnabled,
      runtimeProfile: matched.runtimeProfile,
      supportsImage: matched.supportsImage,
      supportsVideo: matched.supportsVideo,
      supportsThinking: matched.supportsThinking,
      modelName: matched.modelName,
      contextWindow: matched.contextWindow,
      maxTokens: matched.maxTokens,
    },
  };
}

export function getCurrentApiConfig(target: OpenAICompatProxyTarget = 'local'): CoworkApiConfig | null {
  return resolveCurrentApiConfig(target).config;
}

/**
 * Resolve the raw API config directly from the app config,
 * without requiring the OpenAI compatibility proxy.
 * Used by OpenClaw config sync which has its own model routing.
 */
export function resolveRawApiConfig(selection?: { modelId: string; providerName: string }): ApiConfigResolution {
  const sqliteStore = getStore();
  if (!sqliteStore) {
    return { config: null, error: 'Store is not initialized.' };
  }
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  if (!appConfig) {
    return { config: null, error: 'Application config not found.' };
  }
  const selectedConfig = selection ? {
    ...appConfig,
    model: { ...appConfig.model, defaultModel: selection.modelId, defaultModelProvider: selection.providerName },
  } : appConfig;
  if (selection && selection.providerName !== ProviderName.LobsteraiServer) {
    const provider = appConfig.providers?.[selection.providerName];
    if (!provider?.enabled || !provider.models?.some(model => model.id === selection.modelId)) {
      return { config: null, error: 'Selected model is not available in the configured provider.' };
    }
  }
  const { matched, error } = resolveMatchedProvider(selectedConfig, Boolean(selection));
  if (selection && matched && (matched.modelId !== selection.modelId || matched.providerName !== selection.providerName)) {
    return { config: null, error: 'Selected model is unavailable; automatic fallback is disabled.' };
  }
  if (!matched) {
    return { config: null, error };
  }
  let apiKey = matched.providerConfig.apiKey?.trim() || '';
  let effectiveBaseURL = matched.baseURL;
  let effectiveApiFormat = matched.apiFormat;

  // Handle MiniMax OAuth: use oauthAccessToken and oauthBaseUrl (independent of apiKey).
  if (matched.providerName === ProviderName.Minimax && matched.providerConfig.authType === 'oauth') {
    const oauthToken = matched.providerConfig.oauthAccessToken?.trim();
    const oauthBaseUrl = matched.providerConfig.oauthBaseUrl?.trim();
    if (oauthToken) {
      apiKey = oauthToken;
      if (oauthBaseUrl) effectiveBaseURL = oauthBaseUrl;
      effectiveApiFormat = 'anthropic';
    }
  }

  console.log('[ClaudeSettings] resolved raw API config:', JSON.stringify({
    providerName: matched.providerName,
    modelId: matched.modelId,
    apiFormat: effectiveApiFormat,
    runtimeProfile: matched.runtimeProfile,
    supportsImage: matched.supportsImage,
    supportsVideo: matched.supportsVideo,
    supportsThinking: matched.supportsThinking,
    contextWindow: matched.contextWindow,
    maxTokens: matched.maxTokens,
    codingPlanEnabled: !!matched.providerConfig.codingPlanEnabled,
    authType: matched.providerConfig.authType,
  }));
  // OpenClaw's gateway requires a non-empty apiKey for every provider — even
  // local servers (Ollama, vLLM, etc.) that don't enforce auth.  When the user
  // leaves the key blank we supply a placeholder so the gateway doesn't reject
  // the request with "No API key found for provider".
  const effectiveApiKey = apiKey
    || (!providerRequiresApiKey(matched.providerName) ? 'sk-lobsterai-local' : '');
  return {
    config: {
      apiKey: effectiveApiKey,
      baseURL: effectiveBaseURL,
      model: matched.modelId,
      apiType: effectiveApiFormat === 'anthropic' ? 'anthropic' : 'openai',
    },
    providerMetadata: {
      providerName: matched.providerName,
      authType: matched.providerConfig.authType,
      codingPlanEnabled: !!matched.providerConfig.codingPlanEnabled,
      runtimeProfile: matched.runtimeProfile,
      supportsImage: matched.supportsImage,
      supportsVideo: matched.supportsVideo,
      supportsThinking: matched.supportsThinking,
      modelName: matched.modelName,
      contextWindow: matched.contextWindow,
      maxTokens: matched.maxTokens,
    },
  };
}

/**
 * Collect apiKeys for ALL configured providers (not just the currently selected one).
 * Used by OpenClaw config sync to pre-register all apiKeys as env vars at gateway
 * startup, so switching between providers doesn't require a process restart.
 *
 * Returns a map of env-var-safe provider name → apiKey.
 */
export function resolveAllProviderApiKeys(): Record<string, string> {
  const result: Record<string, string> = {};

  // lobsterai-server token is now managed by the token proxy
  // (openclawTokenProxy.ts) — no longer injected as an env var.
  // 不再添加 SERVER token，避免环境变量频繁变化导致重启

  // newapi token 也通过 lobsterai-server provider 处理，不需要单独的环境变量

  // All configured custom providers
  const sqliteStore = getStore();
  if (!sqliteStore) return result;
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  if (!appConfig?.providers) return result;

  for (const [providerName, providerConfig] of Object.entries(appConfig.providers)) {
    if (!providerConfig?.enabled) continue;
    // 跳过 lobsterai-server，它通过 token proxy 管理
    if (providerName === 'lobsterai-server') continue;
    if (shouldUseOpenAICodexOAuth(providerName, providerConfig)) {
      continue;
    }
    // xAI OAuth: the Bearer comes from the OpenClaw auth-profiles store, no env key.
    if (shouldUseXaiOAuth(providerName, providerConfig)) {
      continue;
    }
    // For MiniMax OAuth, inject oauthAccessToken instead of apiKey
    let apiKey = providerConfig.apiKey?.trim();
    if (providerName === ProviderName.Minimax && providerConfig.authType === 'oauth') {
      const oauthToken = providerConfig.oauthAccessToken?.trim();
      if (!oauthToken) continue;
      apiKey = oauthToken;
    } else if (!apiKey && providerRequiresApiKey(providerName)) {
      continue;
    }
    const envName = providerName.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    result[envName] = apiKey || 'sk-lobsterai-local';
  }

  console.log('[ClaudeSettings] resolveAllProviderApiKeys result keys:', Object.keys(result).sort());
  // 同时写入文件以便调试
  try {
    const fs = require('fs');
    const path = require('path');
    const logPath = path.join(require('electron').app.getPath('userData'), 'provider-keys.log');
    fs.appendFileSync(logPath, `${new Date().toISOString()} - Keys: ${Object.keys(result).sort().join(', ')}\n`);
  } catch {
    // ignore
  }
  return result;
}

/**
 * Volcengine 方舟（Seedream / Seedance）与对话模型共用同一类 API Key。
 * 从已启用的服务商配置里取出火山引擎密钥，供 ARK_API_KEY 注入子进程。
 */
export function resolveArkApiKeyFromAppProviders(): string | undefined {
  const keys = resolveAllProviderApiKeys();
  const candidates = [keys.VOLCENGINE, keys.VOLCENGINE_PLAN].filter(
    (k): k is string => typeof k === 'string' && k.length > 0,
  );
  for (const k of candidates) {
    if (k !== 'sk-lobsterai-local') {
      return k;
    }
  }
  return undefined;
}

export type ProviderRawConfig = {
  providerName: string;
  baseURL: string;
  apiKey: string;
  apiType: 'anthropic' | 'openai';
  authType?: SharedProviderConfig['authType'];
  codingPlanEnabled: boolean;
  models: ProviderModelConfig[];
};

export type ProviderSourceEntry = {
  providerName: string;
  codingPlanEnabled: boolean;
  authType?: SharedProviderConfig['authType'];
  displayName?: string;
};

/**
 * Lightweight view of every configured provider (enabled or not) for
 * classifying which Settings entry a runtime error's provider id belongs to.
 */
export function listProviderSourceEntries(): ProviderSourceEntry[] {
  const sqliteStore = getStore();
  const appConfig = sqliteStore?.get<AppConfig>('app_config');
  if (!appConfig?.providers) return [];

  const entries: ProviderSourceEntry[] = [];
  for (const [providerName, providerConfig] of Object.entries(appConfig.providers)) {
    if (!providerConfig) continue;
    entries.push({
      providerName,
      codingPlanEnabled: !!providerConfig.codingPlanEnabled,
      authType: providerConfig.authType,
      displayName: providerConfig.displayName?.trim() || undefined,
    });
  }
  return entries;
}

export function resolveAllEnabledProviderConfigs(): ProviderRawConfig[] {
  const sqliteStore = getStore();
  if (!sqliteStore) return [];
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  if (!appConfig?.providers) return [];

  const result: ProviderRawConfig[] = [];

  for (const [providerName, providerConfig] of Object.entries(appConfig.providers)) {
    if (!providerConfig?.enabled) continue;
    if (providerName === ProviderName.LobsteraiServer) continue;

    // When minimax is in OAuth mode, use oauthAccessToken and oauthBaseUrl
    // (independent from the user's manually entered apiKey/baseUrl).
    if (providerName === ProviderName.Minimax && providerConfig.authType === 'oauth') {
      const oauthToken = providerConfig.oauthAccessToken?.trim();
      if (!oauthToken) continue;
      const oauthBaseUrl = providerConfig.oauthBaseUrl?.trim() || providerConfig.baseUrl?.trim() || '';
      if (!oauthBaseUrl) continue;
      const models = normalizeProviderModels(providerName, providerConfig.models);
      if (models.length === 0) continue;
      result.push({
        providerName,
        baseURL: oauthBaseUrl,
        apiKey: oauthToken,
        apiType: 'anthropic',
        authType: providerConfig.authType,
        codingPlanEnabled: false,
        models,
      });
      continue;
    }

    if (shouldUseOpenAICodexOAuth(providerName, providerConfig)) {
      const baseURL = providerConfig.baseUrl?.trim() || 'https://api.openai.com/v1';
      const models = normalizeProviderModels(providerName, providerConfig.models);
      if (models.length === 0) continue;
      result.push({
        providerName,
        baseURL,
        apiKey: '',
        apiType: 'openai',
        authType: 'oauth',
        codingPlanEnabled: false,
        models,
      });
      continue;
    }

    // xAI OAuth: declare the provider only once login has completed, so the
    // gateway never sees an xai provider it cannot authenticate.
    if (shouldUseXaiOAuth(providerName, providerConfig)) {
      if (!hasXaiOAuthCredential()) continue;
      const baseURL = providerConfig.baseUrl?.trim() || 'https://api.x.ai/v1';
      const models = normalizeProviderModels(providerName, providerConfig.models);
      if (models.length === 0) continue;
      result.push({
        providerName,
        baseURL,
        apiKey: '',
        apiType: 'openai',
        authType: 'oauth',
        codingPlanEnabled: false,
        models,
      });
      continue;
    }

    const apiKey = providerConfig.apiKey?.trim() || '';
    if (!apiKey && providerRequiresApiKey(providerName)) continue;

    const baseURL = providerConfig.baseUrl?.trim() || '';

    let effectiveBaseURL = baseURL;
    let effectiveApiFormat = getEffectiveProviderApiFormat(providerName, providerConfig.apiFormat);

    if (providerConfig.codingPlanEnabled) {
      const resolved = resolveCodingPlanBaseUrl(providerName, true, effectiveApiFormat, effectiveBaseURL);
      effectiveBaseURL = resolved.baseUrl;
      effectiveApiFormat = resolved.effectiveFormat;
    }

    if (!effectiveBaseURL) continue;

    const models = normalizeProviderModels(providerName, providerConfig.models);
    if (models.length === 0) continue;

    result.push({
      providerName,
      baseURL: effectiveBaseURL,
      apiKey: apiKey || 'sk-lobsterai-local',
      apiType: effectiveApiFormat === 'anthropic' ? 'anthropic' : 'openai',
      authType: providerConfig.authType,
      codingPlanEnabled: !!providerConfig.codingPlanEnabled,
      models,
    });
  }

  return result;
}

export function buildEnvForConfig(config: CoworkApiConfig): Record<string, string> {
  const baseEnv = { ...process.env } as Record<string, string>;

  baseEnv.ANTHROPIC_AUTH_TOKEN = config.apiKey;
  baseEnv.ANTHROPIC_API_KEY = config.apiKey;
  baseEnv.ANTHROPIC_BASE_URL = config.baseURL;
  baseEnv.ANTHROPIC_MODEL = config.model;

  return baseEnv;
}
