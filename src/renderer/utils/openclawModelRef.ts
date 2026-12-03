import { OpenClawProviderId, ProviderName, ProviderRegistry } from '@shared/providers/constants';

import type { Model } from '../store/slices/modelSlice';

type ModelRefInput = Pick<Model, 'id' | 'providerKey' | 'openClawProviderId' | 'isServerModel'>;

// Deduplicate the "exact match failed" diagnostic: it fires on every model
// resolution that runs before the available-model list is populated (e.g.
// cowork session restore during startup). Reporting one log per unique ref
// keeps the signal without spamming a whole burst on each launch.
const reportedExactMatchFailures = new Set<string>();

function resolveModelOpenClawProviderId(model: ModelRefInput): string {
  if (model.isServerModel) {
    return OpenClawProviderId.LobsteraiServer;
  }
  return model.openClawProviderId || ProviderRegistry.getOpenClawProviderId(model.providerKey ?? '');
}

export function toOpenClawModelRef(model: ModelRefInput): string {
  // 空 id 是「服务端没有下发任何模型」的占位（见 modelSlice 的 unavailableFallbackModel），
  // 不是真的模型。这类占位必须转成空串 —— 否则会拼出 `"/"` 这种畸形 ref，被下面那些
  // `model ? toOpenClawModelRef(model) : ''` 的调用点当成有效模型写进定时任务定义、
  // 数字员工默认模型、agent 设置（2026-10-13）。空串在所有调用点的语义都是"无模型"。
  if (!model.id) return '';
  return `${resolveModelOpenClawProviderId(model)}/${model.id}`;
}

export function matchesOpenClawModelRef(
  modelRef: string,
  model: ModelRefInput,
): boolean {
  const normalizedRef = modelRef.trim();
  if (!normalizedRef) return false;
  if (normalizedRef.includes('/')) {
    return normalizedRef === toOpenClawModelRef(model);
  }
  return normalizedRef === model.id;
}

export function resolveOpenClawModelRef<T extends ModelRefInput>(
  modelRef: string,
  availableModels: T[],
): T | null {
  const normalizedRef = modelRef.trim();
  if (!normalizedRef) return null;

  if (normalizedRef.includes('/')) {
    const exactMatches = availableModels.filter((model) => toOpenClawModelRef(model) === normalizedRef);
    const exact = exactMatches.length > 1 ? pickFromSameRefDuplicates(exactMatches) : exactMatches[0] ?? null;
    if (exact) return exact;

    // Only diagnose a genuine mismatch once the *server* model list has been
    // synced. During startup the local bootstrap list exists but has no
    // isServerModel entries, so the agent's lobsterai-server ref resolves
    // against it before auth:getModels fills in the real server models on
    // `+~1s`. Missing against the bootstrap list is just launch noise, not an
    // invalid ref. After server models arrive, a miss means the ref genuinely
    // isn't available — surface that once per ref.
    const hasServerModels = availableModels.some(m => m.isServerModel);
    if (hasServerModels && !reportedExactMatchFailures.has(normalizedRef)) {
      reportedExactMatchFailures.add(normalizedRef);
      console.warn('[openclawModelRef] exact match failed for', normalizedRef,
        'available refs:', availableModels.map(m => toOpenClawModelRef(m)));
    }

    const slashIndex = normalizedRef.indexOf('/');
    const providerId = normalizedRef.slice(0, slashIndex);
    const modelId = normalizedRef.slice(slashIndex + 1);

    // OpenAI OAuth provider migration compatibility between older
    // `openai-codex/*` refs and the current `openai/*` refs.
    if (providerId === OpenClawProviderId.OpenAI || providerId === OpenClawProviderId.OpenAICodex) {
      const migratedProviderId = providerId === OpenClawProviderId.OpenAICodex
        ? OpenClawProviderId.OpenAI
        : OpenClawProviderId.OpenAICodex;
      const migratedMatch = availableModels.find((model) => (
        model.id === modelId
        && model.providerKey === ProviderName.OpenAI
        && resolveModelOpenClawProviderId(model) === migratedProviderId
      )) ?? null;
      if (migratedMatch) return migratedMatch;
    }

    // Generic provider fallback: match by model ID if unique
    const idMatches = availableModels.filter((model) => model.id === modelId);
    if (idMatches.length === 1) {
      console.log('[openclawModelRef] provider fallback: resolved', normalizedRef, 'to', toOpenClawModelRef(idMatches[0]));
      return idMatches[0];
    }
    return null;
  }

  const matchingModels = availableModels.filter((model) => model.id === normalizedRef);
  if (matchingModels.length === 1) return matchingModels[0];
  return pickFromSameRefDuplicates(matchingModels);
}

/**
 * 同一个 ref（provider + id 都一样）出现多条时，它们是同一模型的重复条目而非真歧义
 * （2026-12-02 会话 cf85302b：服务端下发的 xjyh-ds-flash 与本地手选专用静态条目并存，
 * 消息 metadata 只存裸 id，解析返回 null，底部图标回落成通用立方体）。优先取带图标
 * 的那条。不同 provider 同 id 仍是真歧义，返回 null。
 */
function pickFromSameRefDuplicates<T extends ModelRefInput>(models: T[]): T | null {
  if (models.length === 0) return null;
  const ref = toOpenClawModelRef(models[0]);
  if (!models.every((model) => toOpenClawModelRef(model) === ref)) return null;
  return models.find((model) => hasModelIcon(model)) ?? models[0];
}

function hasModelIcon(model: ModelRefInput): boolean {
  const { iconUrl, iconUrlDark } = model as Partial<Pick<Model, 'iconUrl' | 'iconUrlDark'>>;
  return Boolean(iconUrl || iconUrlDark);
}
