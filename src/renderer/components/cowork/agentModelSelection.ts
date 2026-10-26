import { useMemo } from 'react';
import { useSelector } from 'react-redux';

import type { HomeModelContextOptions } from '../../services/modelModePreference';
import type { RootState } from '../../store';
import { type Model,selectAgentSelectedModel } from '../../store/slices/modelSlice';
import type { CoworkAgentEngine } from '../../types/cowork';
import { resolveOpenClawModelRef } from '../../utils/openclawModelRef';

type ResolveAgentModelSelectionInput = {
  sessionModel?: string;
  agentModel: string;
  availableModels: Model[];
  fallbackModel: Model | null;
  engine: CoworkAgentEngine;
};

type ResolveAgentModelSelectionResult = {
  selectedModel: Model | null;
  usesFallback: boolean;
  hasInvalidExplicitModel: boolean;
};

/**
 * Determine which Model object the prompt input should use for capability
 * checks (e.g. supportsImage).
 *
 * On the **home page** (no sessionId) the selectors use the current agent's
 * resolved model. Callers persist user changes to the agent model before
 * passing that value back here, so image capability checks must honour it.
 *
 * Inside a **session** (has sessionId) the **session's own** model_override is
 * authoritative — it is what the user picked for *this* conversation. `agentSelectedModel`
 * is an agent-level (global) value: falling back to it while the session has no override
 * makes this session's pill follow whatever the agent model was last changed to, so
 * picking a model in one conversation silently relabels every other picked-mode
 * conversation (2026-09-29 用户实测："我选了个 glm-5.1，结果之前的历史对话好几个都
 * 变成了 glm-5.1"). Only when the session has no resolvable override do we fall back.
 */
export function resolveEffectiveModel({
  sessionId,
  sessionOverrideModel,
  agentSelectedModel,
  globalSelectedModel,
}: {
  sessionId: string | undefined;
  /** 会话自己的 model_override 解析出的模型；没选过 / 解析不出来时传 null。 */
  sessionOverrideModel?: Model | null;
  agentSelectedModel: Model | null;
  globalSelectedModel: Model | null;
}): Model | null {
  if (!sessionId) return globalSelectedModel;
  return sessionOverrideModel ?? agentSelectedModel;
}

/**
 * 模型引用是否仍能解析到可用模型（上游下架后旧引用解析为 null）。
 */
export function isModelRefResolvable(modelRef: string, availableModels: Model[]): boolean {
  const normalized = modelRef?.trim() ?? '';
  if (!normalized) return false;
  return !!resolveOpenClawModelRef(normalized, availableModels);
}

/**
 * auto 模式的基线模型（简单档）。
 *
 * 首选服务端标记的默认对话模型（isDefaultText=1），这也是引擎侧
 * resolveDirectModel 的 primary。但服务端下架默认档时会连 isDefault 标记一起
 * 带走——2026-09-21 实测 qwen3.6-flash 下架后，返回的 27 个模型里
 * isDefaultText 全是 0。此时**不能返回 null**：auto 会既换不掉失效的旧模型、
 * 也没有可回落的基线，用户看到的就是"模型不可用 + auto 关着点不开"。
 * 降级链：服务端默认 → 服务端第一个可访问的对话模型 → 本地第一个可访问模型。
 *
 * ⚠️ 调用前提：`availableModels` 必须与 agent 默认模型**属于同一个账号**。
 * 模型清单按账号下发，agent 默认模型却是全局的（agents 表无账号列），跨账号调用
 * 会把「新账号清单里没有它」误判成「上游下架了」，从而把基线改写成新账号清单的
 * 第一条，且切回原账号后不会回滚（2026-09-26 实测 25 → 15 个模型的换账号场景）。
 * 守卫落在调用方（CoworkPromptInput 的自愈 effect，按 auth.accountGeneration 挡）。
 *
 * 降级链最后那级「服务端第一个可访问的对话模型」**刻意保留**：它是"服务端没有
 * isDefaultText 标记、且旧模型确实已下架"时唯一的出路（0921 实测 qwen3.6-flash
 * 下架后 27 个模型的 isDefaultText 全为 0）。去掉它会让 auto 既换不掉失效模型
 * 也没有可回落项，退回"模型不可用 + auto 关着点不开"的老 bug。去掉「清单第一条
 * 顺序不稳定」这个隐患要靠上面的账号守卫，不是靠砍这一级。
 */
export function resolveAutoBaselineModel(availableModels: Model[]): Model | null {
  const accessible = availableModels.filter(model => model.accessible !== false);
  if (accessible.length === 0) return null;
  const isTextModel = (model: Model): boolean => model.modelType !== 2;
  const textModels = accessible.filter(isTextModel);
  const serverTextModels = textModels.filter(model => model.isServerModel === true);
  return serverTextModels.find(model => model.isDefault === true)
    ?? serverTextModels[0]
    ?? textModels[0]
    ?? null;
}

/**
 * 组装「新建对话上下文」的判定输入（2026-10-26 之二 / 之三 / 之四）。
 *
 * 喂给 `modelModePreference.resolveHomeContextManualMode` / `resolveManualModelMode`
 * 的 `homeContext`。三个调用点（CoworkPromptInput 的显示态、CoworkView 的建会话、
 * cowork.ts 的提交侧）**必须同源** —— 各写一套的话，胶囊显示员工模型、主进程却按
 * auto 交给复杂度路由换档，就是"看着对了但没按它跑"。
 *
 * 四条口径的输入映射（详见 modelModePreference.ts 文件头 2026-10-26 之二 / 之四）：
 * - ① 主 agent 的新建对话恒 auto → `isPrimaryAgent`（`id === 'main'` 或 `isDefault`，
 *   与 CoworkPromptInput 里 `syncDefaultModel` 的判法一致）；
 * - ③ 员工 `model` 非空且能解析 → 手选；④ 空 / 解析不出来 → auto。
 *
 * ⚠️ 这里**刻意不算 auto 基线**：2026-10-26 之二曾比过「员工 model 是否等于
 * `resolveAutoBaselineModel`」，当晚被真机证伪 —— 服务端清单里唯一 `isDefaultText=1`
 * 的 `qwen3.6-flash` 同时又是新建员工的自动填充值，于是在数字员工设置页看到的是
 * 「默认模型 qwen3.6-flash」、进新对话却是 auto（详见 modelModePreference.ts 文件头）。
 * 判据现在只认"字段有没有 + 能不能解析"，与设置页显示的值恒等。
 *
 * 「配了模型的员工岂不是都得走手选」这个之三的代价，已由**之四**从数据层消掉：
 * `agents.model` 改成「该员工最后一次的档位」（空 = auto），用户拨一次 auto 就清空它，
 * 这个员工的新对话随即回到 auto 的复杂度升降档（写回侧见 CoworkPromptInput 的
 * persistAgentModelChoice / clearAgentModelChoice）。
 */
export function buildHomeModelContext({
  agentId,
  agentIsDefault,
  agentModel,
  availableModels,
}: {
  agentId?: string | null;
  /** `agents.isDefault` —— 主 agent 的平台标记。 */
  agentIsDefault?: boolean;
  /** `agents.model` —— 该员工**最后一次的档位**（非空且能解析 = 手选，空 = 跟随 auto）。 */
  agentModel?: string | null;
  availableModels: Model[];
}): HomeModelContextOptions {
  return {
    isPrimaryAgent: agentId?.trim() === 'main' || agentIsDefault === true,
    agentModel,
    isModelResolvable: (ref) => isModelRefResolvable(ref, availableModels),
  };
}

export function resolveAgentModelSelection({
  sessionModel,
  agentModel,
  availableModels,
  fallbackModel,
}: ResolveAgentModelSelectionInput): ResolveAgentModelSelectionResult {
  const normalizedSessionModel = sessionModel?.trim() ?? '';
  if (normalizedSessionModel) {
    const explicitSessionModel = resolveOpenClawModelRef(normalizedSessionModel, availableModels) ?? null;
    if (explicitSessionModel) {
      return { selectedModel: explicitSessionModel, usesFallback: false, hasInvalidExplicitModel: false };
    }

    return { selectedModel: fallbackModel, usesFallback: true, hasInvalidExplicitModel: true };
  }

  const normalizedAgentModel = agentModel.trim();
  if (normalizedAgentModel) {
    const explicitModel = resolveOpenClawModelRef(normalizedAgentModel, availableModels) ?? null;
    if (explicitModel) {
      return { selectedModel: explicitModel, usesFallback: false, hasInvalidExplicitModel: false };
    }

    return { selectedModel: fallbackModel, usesFallback: true, hasInvalidExplicitModel: false };
  }

  return { selectedModel: fallbackModel, usesFallback: true, hasInvalidExplicitModel: false };
}

/**
 * Hook: resolve the effective selected model for a given agent.
 *
 * Shared by CoworkView (header) and CoworkPromptInput (prompt area) to avoid
 * duplicating the per-agent model resolution logic.
 */
export function useAgentSelectedModel(agentId: string, agentModelRef: string): Model {
  const modelState = useSelector((state: RootState) => state.model);
  return useMemo(
    () => selectAgentSelectedModel(modelState, agentId, agentModelRef),
    [modelState, agentId, agentModelRef],
  );
}
