import { OpenClawApi, OpenClawProviderId } from './constants';

export const ModelRuntimeProfile = {
  MoonshotKimiK3: 'moonshot-kimi-k3',
} as const;
export type ModelRuntimeProfile =
  typeof ModelRuntimeProfile[keyof typeof ModelRuntimeProfile];

export const ModelRuntimeProfileSource = {
  BuiltIn: 'built-in',
  Custom: 'custom',
  Server: 'server',
} as const;
export type ModelRuntimeProfileSource =
  typeof ModelRuntimeProfileSource[keyof typeof ModelRuntimeProfileSource];

export const LOBSTERAI_CLIENT_CAPABILITIES_HEADER = 'X-LobsterAI-Client-Capabilities';
export const LOBSTERAI_CLIENT_VERSION_HEADER = 'X-LobsterAI-Client-Version';
export const KIMI_K3_AGENTIC_CAPABILITY = 'kimi-k3-agentic-v1';
export const THINKING_LEVEL_CONTROL_CAPABILITY = 'thinking-level-control-v1';
export const LOBSTERAI_CLIENT_CAPABILITIES = [
  KIMI_K3_AGENTIC_CAPABILITY,
  THINKING_LEVEL_CONTROL_CAPABILITY,
].join(',');

const KIMI_K3_REASONING_EFFORTS = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

export const KIMI_K3_RUNTIME_PROFILE = {
  reasoning: true,
  input: ['text', 'image', 'video'],
  contextWindow: 1_048_576,
  maxTokens: 1_048_576,
  thinkingLevelMap: {
    off: null as null,
    minimal: 'max',
    low: 'max',
    medium: 'max',
    high: 'max',
    xhigh: 'max',
    max: 'max',
  },
  compat: {
    maxTokensField: 'max_tokens',
    supportsUsageInStreaming: false,
    requiresStringContent: true,
    supportsReasoningEffort: true,
    supportedReasoningEfforts: KIMI_K3_REASONING_EFFORTS,
  },
} as const;

export const MODEL_RUNTIME_PROFILES = {
  [ModelRuntimeProfile.MoonshotKimiK3]: KIMI_K3_RUNTIME_PROFILE,
} as const;

export type ModelRuntimeProfileDefinition =
  typeof MODEL_RUNTIME_PROFILES[ModelRuntimeProfile];

export interface ModelRuntimeProfileMetadata {
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  contextWindow?: number;
  maxTokens?: number;
}

export const getModelRuntimeProfileDefinition = (
  profile: ModelRuntimeProfile,
): ModelRuntimeProfileDefinition => MODEL_RUNTIME_PROFILES[profile];

export const applyModelRuntimeProfileMetadata = (
  metadata: ModelRuntimeProfileMetadata,
  profile: ModelRuntimeProfile | undefined,
): ModelRuntimeProfileMetadata => {
  if (!profile) {
    return metadata;
  }

  const definition = getModelRuntimeProfileDefinition(profile);
  return {
    ...metadata,
    supportsImage: definition.input.includes('image'),
    supportsVideo: definition.input.includes('video'),
    supportsThinking: definition.reasoning,
    contextWindow: definition.contextWindow,
    maxTokens: definition.maxTokens,
  };
};

const MODEL_RUNTIME_PROFILE_VALUES = new Set<string>(
  Object.values(ModelRuntimeProfile),
);

export const parseModelRuntimeProfile = (
  value: unknown,
): ModelRuntimeProfile | undefined => (
  typeof value === 'string' && MODEL_RUNTIME_PROFILE_VALUES.has(value)
    ? value as ModelRuntimeProfile
    : undefined
);

export const normalizeModelIdForComparison = (modelId: string): string =>
  modelId.trim().toLowerCase().replace(/[^a-z0-9]/g, '');

export interface ResolveModelRuntimeProfileInput {
  source: ModelRuntimeProfileSource;
  providerId: string;
  modelId: string;
  api: string;
  serverRuntimeProfile?: unknown;
}

const isKimiK3ModelId = (modelId: string): boolean =>
  normalizeModelIdForComparison(modelId) === 'kimik3';

/**
 * Server 源专用的 K3 名字判定。
 *
 * 名字集合必须与 `claudeSettings.isServerKimiK3Candidate` 保持一致（后者还认历史
 * ID `kimi-k3-YoudaoInner`）——两边不一致会出现「gate 放行、configSync 却不写
 * compat」的错配：消息发得出去，但请求按普通 OpenAI 协议发，K3 拿不到
 * `max_tokens` / `reasoning_effort`。
 */
const isKimiK3ServerModelId = (modelId: string): boolean => {
  const normalized = normalizeModelIdForComparison(modelId);
  return normalized === 'kimik3' || normalized === 'kimik3youdaoinner';
};

export const resolveModelRuntimeProfile = ({
  source,
  providerId,
  modelId,
  api,
  serverRuntimeProfile,
}: ResolveModelRuntimeProfileInput): ModelRuntimeProfile | undefined => {
  if (api !== OpenClawApi.OpenAICompletions) {
    return undefined;
  }

  if (source === ModelRuntimeProfileSource.Server) {
    if (providerId !== OpenClawProviderId.LobsteraiServer) {
      return undefined;
    }
    // 服务端下发的值优先：仍走白名单校验后原样照搬，顺序与取值都不推导。
    const declared = parseModelRuntimeProfile(serverRuntimeProfile);
    if (declared) {
      return declared;
    }
    // 服务端「明确表了态但不在白名单」= 非法值，照旧不猜（与
    // claudeSettings 的 invalidRuntimeProfile 拦截口径一致）。
    if (
      serverRuntimeProfile !== undefined
      && serverRuntimeProfile !== null
      && serverRuntimeProfile !== ''
    ) {
      return undefined;
    }
    // 服务端没下发时，按模型名回退到内置档案。
    //
    // 2026-10-10：原来这里对 Server 源是「服务端不说就返回 undefined」，
    // 于是唯一的 K3 被 `evaluateServerModelRunGate` 判成 runtime_profile_missing
    // 拦死在发请求之前（日志：`blocked server model run for "kimi-k3"`）。
    // 但 NextWork 的服务端是 new-api 转发网关，它下发的清单是展示型结构
    // （只有 name/price/contextWindow/maxTokens 这类字段，22 个文本模型连
    // modelId/provider 都没有），**从来不下发 runtimeProfile** —— 等它下发是
    // 一条死路。
    //
    // 而同一份清单里，但凡需要非标准兼容处理的模型（DeepSeek v4 系要
    // `thinkingFormat: 'deepseek'`、Qwen 系要 `cacheControlFormat: 'anthropic'`），
    // 本来就是客户端按模型名自己判的（见 openclawConfigSync 的
    // resolveDeepSeekDsmlThinkingFormat / resolveExplicitContextCacheDefault）。
    // K3 走同一条路子即可 —— 它需要哪套 transport 由 Kimi 官方文档规定，
    // 客户端本来就掌握这个知识（built-in / custom 源就是这么干的），
    // 不必等一个不存在权威方来盖章。
    return isKimiK3ServerModelId(modelId)
      ? ModelRuntimeProfile.MoonshotKimiK3
      : undefined;
  }

  if (
    source !== ModelRuntimeProfileSource.BuiltIn
    && source !== ModelRuntimeProfileSource.Custom
  ) {
    return undefined;
  }

  return isKimiK3ModelId(modelId)
    ? ModelRuntimeProfile.MoonshotKimiK3
    : undefined;
};

export const KIMI_K3_RESERVED_CUSTOM_PARAM_KEYS = [
  'compat',
  'frequencyPenalty',
  'frequency_penalty',
  'maxCompletionTokens',
  'maxTokens',
  'max_completion_tokens',
  'max_tokens',
  'n',
  'presencePenalty',
  'presence_penalty',
  'reasoning',
  'reasoningEffort',
  'reasoning_effort',
  'requiresStringContent',
  'streamOptions',
  'stream_options',
  'supportedReasoningEfforts',
  'supportsReasoningEffort',
  'supportsUsageInStreaming',
  'temperature',
  'thinking',
  'thinkingLevelMap',
  'topP',
  'top_p',
] as const;

const KIMI_K3_RESERVED_CUSTOM_PARAM_KEY_SET = new Set<string>(
  KIMI_K3_RESERVED_CUSTOM_PARAM_KEYS,
);

export const findKimiK3ReservedCustomParamKeys = (
  customParams: Record<string, unknown> | undefined,
): string[] => {
  if (!customParams) {
    return [];
  }
  return Object.keys(customParams)
    .filter(key => KIMI_K3_RESERVED_CUSTOM_PARAM_KEY_SET.has(key))
    .sort();
};
