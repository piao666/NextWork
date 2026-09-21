import { useMemo } from 'react';
import { useSelector } from 'react-redux';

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
 * Inside a **session** (has sessionId) the agent-level resolution
 * (session override → agent model → fallback) is authoritative.
 */
export function resolveEffectiveModel({
  sessionId,
  agentSelectedModel,
  globalSelectedModel,
}: {
  sessionId: string | undefined;
  agentSelectedModel: Model | null;
  globalSelectedModel: Model | null;
}): Model | null {
  return sessionId ? agentSelectedModel : globalSelectedModel;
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
