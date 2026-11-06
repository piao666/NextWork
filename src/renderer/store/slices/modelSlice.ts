import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { ProviderName } from '@shared/providers/constants';
import type { LobsterAIRequestCapability } from '@shared/providers/lobsterAIRequestOptions';
import type { ModelRuntimeProfile } from '@shared/providers/modelRuntimeProfiles';
import type { ModelThinkingConfig } from '@shared/providers/modelThinking';

import { defaultConfig, getProviderDisplayName } from '../../config';
import { resolveOpenClawModelRef } from '../../utils/openclawModelRef';

export interface Model {
  id: string;
  name: string;
  provider?: string; // 模型所属的提供商
  providerKey?: string; // 模型所属的提供商 key（用于唯一标识）
  openClawProviderId?: string; // OpenClaw runtime provider id
  runtimeProfile?: ModelRuntimeProfile; // 受控的运行时兼容档案
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  thinkingConfig?: ModelThinkingConfig;
  requestCapabilities?: LobsterAIRequestCapability[];
  supportsToolCalling?: boolean;
  agenticReady?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  isServerModel?: boolean; // 是否为服务端套餐模型
  serverApiFormat?: string; // 服务端模型的 API 格式 ("openai" | "anthropic")
  explicitContextCache?: boolean; // 是否支持服务端显式上下文缓存
  description?: string; // 模型能力简介
  costMultiplier?: number; // 积分消耗倍率 (1.0=标准)
  moreModel?: boolean; // 是否收起到“更多模型”分组
  accessible?: boolean; // false = 模型可见但用户无权使用（置灰）
  restrictionHint?: string; // 限制提示（如 "订阅套餐/购买加油包可用"）
  isDefault?: boolean; // NextClaw server-side default chat model
  isDefaultImageModel?: boolean; // NextClaw server-side default image model
  modelType?: number; // 1 = chat, 2 = image
  hideInUI?: boolean;
  iconUrl?: string;
  iconUrlDark?: string;
  group?: string;
  priceIndex?: number;
  sortOrder?: number;
  tags?: string[]; // 模型标签（如 "可读图", "深度思考"）
}

function isServerModelIdentity(model: Pick<Model, 'providerKey' | 'isServerModel'>): boolean {
  return model.isServerModel === true || model.providerKey === ProviderName.LobsteraiServer;
}

/**
 * 1.0.4 专用版本开关（与 Settings 的 CUSTOM_MODEL_SETTINGS_ENABLED 同性质）：
 * 平台模型（服务端套餐模型 / lobsterai-server）**一律不进 store**，模型选择面
 * 只保留用户自配的自定义模型。2026-11-05 用户要求：自定义模型与平台模型并存
 * 时存在多条「感染」路径（auto 基线、agent 默认模型、自愈对齐全都指向平台模型），
 * 与其逐条堵，不如从入口断供——列表、基线、自愈自然只剩自定义模型一途。
 * 注意引擎侧（openclaw.json 的 lobsterai-server provider）不动：那只兜底、
 * 正常轮次不会再被路由到（agent 默认会被自愈对齐到自定义模型）。
 * 通用版本翻回 true 即恢复平台模型。
 */
export const SERVER_MODELS_SELECTABLE = false;

/** 模型能否进入 store 的可选面（1.0.4 专用版：平台模型不可选）。 */
function keepSelectableModel(model: Model): boolean {
  return SERVER_MODELS_SELECTABLE || !isServerModelIdentity(model);
}

export function getModelIdentityKey(model: Pick<Model, 'id' | 'providerKey' | 'isServerModel'>): string {
  return `${model.providerKey ?? ''}::${model.id}`;
}

export function isSameModelIdentity(
  modelA: Pick<Model, 'id' | 'providerKey' | 'isServerModel'>,
  modelB: Pick<Model, 'id' | 'providerKey' | 'isServerModel'>
): boolean {
  if (modelA.id !== modelB.id) {
    return false;
  }
  if (isServerModelIdentity(modelA) !== isServerModelIdentity(modelB)) {
    return false;
  }
  if (modelA.providerKey && modelB.providerKey) {
    return modelA.providerKey === modelB.providerKey;
  }
  // 兼容旧配置：缺失 providerKey 时回退到 id 匹配
  return true;
}

function isModelAccessible(model: Model | undefined): model is Model {
  return !!model && model.accessible !== false;
}

function selectPreferredAccessibleModel(
  allAvailableModels: Model[],
  currentModel: Model,
): Model {
  const matchedModel = allAvailableModels.find(m => isSameModelIdentity(m, currentModel));
  if (isModelAccessible(matchedModel)) {
    return matchedModel;
  }
  return allAvailableModels.find(isModelAccessible) ?? matchedModel ?? allAvailableModels[0] ?? currentModel;
}

// 从 providers 配置中构建初始可用模型列表
function buildInitialModels(): Model[] {
  const models: Model[] = [];
  if (defaultConfig.providers) {
    Object.entries(defaultConfig.providers).forEach(([providerName, config]) => {
      if (config.enabled && config.models) {
        config.models.forEach(model => {
          models.push({
            id: model.id,
            name: model.name,
            provider: getProviderDisplayName(providerName, config),
            providerKey: providerName,
            supportsImage: model.supportsImage ?? false,
          });
        });
      }
    });
  }
  // 1.0.4 专用版：入口断供（见 SERVER_MODELS_SELECTABLE），内置默认清单里
  // 混进的服务端身份同样挡掉。
  return models.filter(keepSelectableModel);
}

// 初始可用模型列表（会在运行时更新）
export let availableModels: Model[] = buildInitialModels();
const defaultModelProvider = defaultConfig.model.defaultModelProvider;
/**
 * 服务端**没有返回任何可用模型**时的占位。
 *
 * 这里曾经是 `defaultConfig.model.availableModels[0]`，即写死的 `deepseek-reasoner`
 * —— 它的 provider 是内置 `deepseek`，引擎会直接拿 `app_config.providers.deepseek.apiKey`
 * 去打 api.deepseek.com。2026-10-13 现场：用户登出（服务端清单为空）后在会话里发消息，
 * auto 选中了这个兜底模型，用她早年自配、早已失效的 key（尾号 029c）换回 401
 * 「API 密钥无效或已过期」，错误横幅还把它标成「自定义模型（DeepSeek）」—— 她压根
 * 没配过这个模型，那是代码里的默认值。
 *
 * auto 的语义是**按服务端返回的模型列表挑**。服务端没返回，就是"没有可走的模型"，
 * 不该硬塞一个必然失败的本地模型。这个占位刻意不可用、id 为空：CoworkPromptInput 的
 * `effectiveModelIsAvailable` 判它不在 availableModels 里，发送前就会被拦下并提示
 * （见那里的 `!effectiveModelIsAvailable` 分支）。
 */
const unavailableFallbackModel: Model = {
  id: '',
  name: '',
  accessible: false,
};

interface ModelState {
  // Backward-compatible app-level selected model used by older NextClaw flows.
  selectedModel: Model;
  defaultSelectedModel: Model;
  selectedModelByAgent: Record<string, Model>;
  availableModels: Model[];
}

/**
 * Resolve the effective selected model for a given agent.
 *
 * Resolution chain:
 *   1. Per-agent user override from selectedModelByAgent map
 *   2. Agent's configured model string (resolved via resolveOpenClawModelRef)
 *   3. App-level defaultSelectedModel
 */
export function selectAgentSelectedModel(
  modelState: ModelState,
  agentId: string,
  agentModelRef: string,
): Model {
  const override = modelState.selectedModelByAgent[agentId];
  const trimmed = agentModelRef.trim();
  if (trimmed) {
    const resolved = resolveOpenClawModelRef(trimmed, modelState.availableModels);
    if (resolved && isModelAccessible(resolved)) {
      if (!isModelAccessible(override)) return resolved;
      return isSameModelIdentity(override, resolved) ? override : resolved;
    }
  }
  if (isModelAccessible(override)) return override;
  if (isModelAccessible(modelState.defaultSelectedModel)) {
    return modelState.defaultSelectedModel;
  }
  return modelState.availableModels.find(isModelAccessible) ?? modelState.defaultSelectedModel;
}

/**
 * Re-match each per-agent selected model against the current available models.
 * Removes entries that no longer match any available model.
 */
function syncSelectedModelByAgent(
  selectedModelByAgent: Record<string, Model>,
  allAvailableModels: Model[],
): void {
  for (const agentId of Object.keys(selectedModelByAgent)) {
    const agentModel = selectedModelByAgent[agentId];
    const matched = allAvailableModels.find(m => isSameModelIdentity(m, agentModel));
    if (isModelAccessible(matched)) {
      selectedModelByAgent[agentId] = matched;
    } else {
      delete selectedModelByAgent[agentId];
    }
  }
}

const initialState: ModelState = {
  // 使用 config 中的默认模型
  selectedModel: availableModels.find(
    model => model.id === defaultConfig.model.defaultModel
      && (!defaultModelProvider || model.providerKey === defaultModelProvider)
  ) || availableModels[0] || unavailableFallbackModel,
  defaultSelectedModel: availableModels.find(
    model => model.id === defaultConfig.model.defaultModel
      && (!defaultModelProvider || model.providerKey === defaultModelProvider)
  ) || availableModels[0] || unavailableFallbackModel,
  selectedModelByAgent: {},
  availableModels: availableModels,
};

const modelSlice = createSlice({
  name: 'model',
  initialState,
  reducers: {
    setSelectedModel: (state, action: PayloadAction<Model | { agentId: string; model: Model }>) => {
      const payload = action.payload;
      const model = 'model' in payload ? payload.model : payload;
      if (model.accessible === false) return;
      state.selectedModel = model;
      state.defaultSelectedModel = model;
      if ('agentId' in payload) {
        state.selectedModelByAgent[payload.agentId] = model;
      }
    },
    setSelectedModelAuto: (state, action: PayloadAction<Model>) => {
      if (action.payload.accessible === false) return;
      state.selectedModel = action.payload;
      state.defaultSelectedModel = action.payload;
    },
    setDefaultSelectedModel: (state, action: PayloadAction<Model | undefined>) => {
      if (!action.payload || action.payload.accessible === false) return;
      state.selectedModel = action.payload;
      state.defaultSelectedModel = action.payload;
    },
    clearAgentSelectedModel: (state, action: PayloadAction<string>) => {
      delete state.selectedModelByAgent[action.payload];
    },
    setAvailableModels: (state, action: PayloadAction<Model[]>) => {
      // 保留已有的服务端模型，用户自配模型（含 custom_N）原样并入。
      // 1.0.4 专用版：服务端模型不进 store（SERVER_MODELS_SELECTABLE），两路都过滤。
      const serverModels = SERVER_MODELS_SELECTABLE ? state.availableModels.filter(m => m.isServerModel) : [];
      state.availableModels = [...serverModels, ...action.payload.filter(keepSelectableModel)];
      // 更新导出的 availableModels
      availableModels = state.availableModels;
      // 同步 defaultSelectedModel
      if (state.availableModels.length > 0) {
        state.defaultSelectedModel = selectPreferredAccessibleModel(
          state.availableModels,
          state.defaultSelectedModel,
        );
        state.selectedModel = selectPreferredAccessibleModel(
          state.availableModels,
          state.selectedModel,
        );
      }
      // 同步 per-agent 选中模型
      syncSelectedModelByAgent(state.selectedModelByAgent, state.availableModels);
    },
    setServerModels: (state, action: PayloadAction<Model[]>) => {
      // 服务端模型在前，其余（用户自配）模型原样保留。
      // 1.0.4 专用版：服务端模型整体挡在 store 外（SERVER_MODELS_SELECTABLE），
      // 这里收到的清单直接清空；后续的选中同步仍跑（在只剩自定义模型的清单上）。
      const incomingServerModels = SERVER_MODELS_SELECTABLE ? action.payload : [];
      const userModels = state.availableModels.filter(m => !m.isServerModel);
      state.availableModels = [...incomingServerModels, ...userModels];
      availableModels = state.availableModels;
      // 同步 defaultSelectedModel（优先选择 accessible 的模型）
      if (state.availableModels.length > 0) {
        const backendDefaultModel = state.availableModels.find(m => m.isDefault && isModelAccessible(m));
        state.defaultSelectedModel = selectPreferredAccessibleModel(
          state.availableModels,
          backendDefaultModel ?? state.defaultSelectedModel,
        );
        state.selectedModel = selectPreferredAccessibleModel(
          state.availableModels,
          backendDefaultModel ?? state.selectedModel,
        );
      }
      // 同步 per-agent 选中模型
      syncSelectedModelByAgent(state.selectedModelByAgent, state.availableModels);
    },
    clearServerModels: (state) => {
      // 只清服务端模型，用户自配模型保留。
      state.availableModels = state.availableModels.filter(m => !m.isServerModel);
      availableModels = state.availableModels;
      // 如果 defaultSelectedModel 是服务端模型，切换到第一个可用模型
      if (state.defaultSelectedModel.isServerModel && state.availableModels.length > 0) {
        state.defaultSelectedModel = state.availableModels.find(isModelAccessible)
          ?? state.defaultSelectedModel;
      }
      if (state.selectedModel.isServerModel && state.availableModels.length > 0) {
        state.selectedModel = state.availableModels.find(isModelAccessible)
          ?? state.selectedModel;
      }
      // 同步 per-agent 选中模型
      syncSelectedModelByAgent(state.selectedModelByAgent, state.availableModels);
    },
  },
});

export const {
  setSelectedModel,
  setSelectedModelAuto,
  setDefaultSelectedModel,
  clearAgentSelectedModel,
  setAvailableModels,
  setServerModels,
  clearServerModels,
} = modelSlice.actions;

export function getDefaultImageModelId(): string | undefined {
  return availableModels.find(m => m.isDefaultImageModel)?.id;
}

export default modelSlice.reducer;
