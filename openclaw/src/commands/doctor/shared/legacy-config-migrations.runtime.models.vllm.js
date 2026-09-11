import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { splitTrailingAuthProfile } from "../../../agents/model-ref-profile.js";
import { ensureRecord, getRecord } from "../../../config/legacy.shared.js";
import { isModelThinkingFormat } from "../../../config/types.models.js";
import { hasInvalidThinkingFormat, hasStaleContextWindowValue, } from "./legacy-config-migrations.runtime.models.catalog.js";
const QWEN_THINKING_FORMAT_KEYS = ["qwenThinkingFormat", "qwen_thinking_format"];
function normalizeLegacyVllmQwenThinkingFormat(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = value
        .trim()
        .toLowerCase()
        .replace(/[_\s]+/g, "-");
    switch (normalized) {
        case "chat-template":
        case "chat-template-argument":
        case "chat-template-arguments":
        case "chat-template-kwarg":
        case "chat-template-kwargs":
        case "qwen-chat-template":
            return "qwen-chat-template";
        case "enable-thinking":
        case "qwen":
        case "request-body":
        case "top-level":
            return "qwen";
        default:
            return undefined;
    }
}
export function getLegacyVllmQwenThinkingFormat(params) {
    for (const key of QWEN_THINKING_FORMAT_KEYS) {
        if (Object.hasOwn(params, key)) {
            return {
                key,
                value: params[key],
                compat: normalizeLegacyVllmQwenThinkingFormat(params[key]),
            };
        }
    }
    return undefined;
}
export function parseVllmAgentModelKey(key) {
    const trimmed = splitTrailingAuthProfile(key).model.trim();
    const slashIndex = trimmed.indexOf("/");
    if (slashIndex <= 0) {
        return undefined;
    }
    const providerId = trimmed.slice(0, slashIndex);
    if (normalizeProviderId(providerId) !== "vllm") {
        return undefined;
    }
    const modelId = trimmed.slice(slashIndex + 1).trim();
    return modelId && modelId !== "*" ? modelId : undefined;
}
function hasLegacyVllmQwenThinkingFormat(defaultModels) {
    const models = getRecord(defaultModels);
    if (!models) {
        return false;
    }
    for (const [key, entry] of Object.entries(models)) {
        if (!parseVllmAgentModelKey(key)) {
            continue;
        }
        const params = getRecord(getRecord(entry)?.params);
        if (params && getLegacyVllmQwenThinkingFormat(params)) {
            return true;
        }
    }
    return false;
}
function hasLegacyVllmQwenThinkingProviderParams(provider) {
    const params = getRecord(getRecord(provider)?.params);
    return Boolean(params && getLegacyVllmQwenThinkingFormat(params));
}
function hasLegacyVllmQwenThinkingModelParams(provider) {
    const models = getRecord(provider)?.models;
    if (!Array.isArray(models)) {
        return false;
    }
    return models.some((model) => {
        const params = getRecord(getRecord(model)?.params);
        return Boolean(params && getLegacyVllmQwenThinkingFormat(params));
    });
}
function hasLegacyVllmQwenThinkingParams(params) {
    const record = getRecord(params);
    return Boolean(record && getLegacyVllmQwenThinkingFormat(record));
}
function hasLegacyVllmQwenThinkingAgentParams(agents) {
    const list = getRecord(agents)?.list;
    if (!Array.isArray(list)) {
        return false;
    }
    return list.some((agent) => hasLegacyVllmQwenThinkingParams(getRecord(agent)?.params));
}
export function findOrCreateVllmModelEntry(raw, modelId) {
    const modelsRoot = getOrCreateRecord(raw, "models");
    const providers = modelsRoot ? getOrCreateRecord(modelsRoot, "providers") : undefined;
    const vllm = providers ? getOrCreateVllmProvider(providers) : undefined;
    if (!vllm) {
        return undefined;
    }
    if (vllm.models !== undefined && !Array.isArray(vllm.models)) {
        return undefined;
    }
    const models = Array.isArray(vllm.models) ? vllm.models : [];
    vllm.models = models;
    const providerModelId = `vllm/${modelId}`;
    for (const [index, model] of models.entries()) {
        const record = getRecord(model);
        if (record?.id === modelId || record?.id === providerModelId) {
            return { model: record, index };
        }
    }
    const model = { id: modelId, name: modelId };
    models.push(model);
    return { model, index: models.length - 1 };
}
export function listExistingVllmModelTargets(raw) {
    const models = findVllmProvider(getRecord(getRecord(raw.models)?.providers))?.models;
    if (!Array.isArray(models)) {
        return [];
    }
    return models.flatMap((model, index) => {
        const record = getRecord(model);
        return record ? [{ model: record, index }] : [];
    });
}
export function collectVllmModelIdsFromSelection(value) {
    if (typeof value === "string") {
        const modelId = parseVllmAgentModelKey(value);
        return modelId ? [modelId] : [];
    }
    const record = getRecord(value);
    if (!record) {
        return [];
    }
    const ids = [];
    if (typeof record.primary === "string") {
        const primary = parseVllmAgentModelKey(record.primary);
        if (primary) {
            ids.push(primary);
        }
    }
    if (Array.isArray(record.fallbacks)) {
        for (const fallback of record.fallbacks) {
            if (typeof fallback !== "string") {
                continue;
            }
            const modelId = parseVllmAgentModelKey(fallback);
            if (modelId) {
                ids.push(modelId);
            }
        }
    }
    return ids;
}
export function collectVllmModelIdsFromAgentModelMap(value) {
    const models = getRecord(value);
    if (!models) {
        return [];
    }
    return Object.keys(models).flatMap((key) => {
        const modelId = parseVllmAgentModelKey(key);
        return modelId ? [modelId] : [];
    });
}
export function createVllmModelTargets(raw, modelIds) {
    const targets = [];
    const seen = new Set();
    for (const modelId of modelIds) {
        const target = findOrCreateVllmModelEntry(raw, modelId);
        if (!target || seen.has(target.model)) {
            continue;
        }
        seen.add(target.model);
        targets.push(target);
    }
    return targets;
}
export function combineVllmModelTargets(...groups) {
    const targets = [];
    const seen = new Set();
    for (const group of groups) {
        for (const target of group) {
            if (seen.has(target.model)) {
                continue;
            }
            seen.add(target.model);
            targets.push(target);
        }
    }
    return targets;
}
export function collectVllmModelIdsFromAgentList(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.flatMap((agent) => {
        const record = getRecord(agent);
        return record
            ? [
                ...collectVllmModelIdsFromSelection(record.model),
                ...collectVllmModelIdsFromAgentModelMap(record.models),
            ]
            : [];
    });
}
function getOrCreateRecord(root, key) {
    if (root[key] === undefined) {
        const next = {};
        root[key] = next;
        return next;
    }
    return getRecord(root[key]) ?? undefined;
}
export function findVllmProvider(providers) {
    if (!providers) {
        return undefined;
    }
    const key = Object.keys(providers).find((entry) => normalizeProviderId(entry) === "vllm");
    return key ? (getRecord(providers[key]) ?? undefined) : undefined;
}
function getOrCreateVllmProvider(providers) {
    const key = Object.keys(providers).find((entry) => normalizeProviderId(entry) === "vllm");
    if (key) {
        return getRecord(providers[key]) ?? undefined;
    }
    return getOrCreateRecord(providers, "vllm");
}
function hasLegacyVllmQwenThinkingNormalizedProvider(providers) {
    const providersRecord = getRecord(providers);
    if (!providersRecord || getRecord(providersRecord.vllm)) {
        return false;
    }
    const vllmProvider = findVllmProvider(providersRecord);
    return (hasLegacyVllmQwenThinkingProviderParams(vllmProvider) ||
        hasLegacyVllmQwenThinkingModelParams(vllmProvider));
}
function preserveMigratedVllmQwenReasoning(model) {
    if (model.reasoning === undefined) {
        model.reasoning = true;
    }
}
function removeLegacyVllmQwenThinkingParams(params) {
    for (const key of QWEN_THINKING_FORMAT_KEYS) {
        delete params[key];
    }
}
export function applyLegacyVllmQwenThinkingFormat(params) {
    if (!params.legacyFormat.compat) {
        removeLegacyVllmQwenThinkingParams(params.legacyParams);
        params.changes.push(`Removed ${params.sourcePath}.${params.legacyFormat.key} (unrecognized value ${JSON.stringify(params.legacyFormat.value)}; configure models.providers.vllm.models[].compat.thinkingFormat if needed).`);
        return true;
    }
    preserveMigratedVllmQwenReasoning(params.target.model);
    const compat = ensureRecord(params.target.model, "compat");
    const currentThinkingFormat = compat.thinkingFormat;
    if (typeof currentThinkingFormat === "string" && isModelThinkingFormat(currentThinkingFormat)) {
        removeLegacyVllmQwenThinkingParams(params.legacyParams);
        params.changes.push(`Removed ${params.sourcePath}.${params.legacyFormat.key}; models.providers.vllm.models[${params.target.index}].compat.thinkingFormat is already ${JSON.stringify(currentThinkingFormat)}.`);
        return true;
    }
    compat.thinkingFormat = params.legacyFormat.compat;
    removeLegacyVllmQwenThinkingParams(params.legacyParams);
    params.changes.push(`Moved ${params.sourcePath}.${params.legacyFormat.key} to models.providers.vllm.models[${params.target.index}].compat.thinkingFormat (${JSON.stringify(params.legacyFormat.compat)}).`);
    return true;
}
export function removeUntargetedLegacyVllmQwenThinkingFormat(params) {
    removeLegacyVllmQwenThinkingParams(params.legacyParams);
    params.changes.push(`Removed ${params.sourcePath}.${params.legacyFormat.key}; no concrete vLLM model row or agent model ref exists, so configure models.providers.vllm.models[].compat.thinkingFormat on each Qwen model that needs it.`);
}
export const LEGACY_VLLM_QWEN_AGENT_THINKING_FORMAT_RULE = {
    path: ["agents", "defaults", "models"],
    message: 'agents.defaults.models.<vllm-model>.params.qwenThinkingFormat is legacy; run "openclaw doctor --fix" to move it to models.providers.vllm.models[].compat.thinkingFormat.',
    match: (value) => hasLegacyVllmQwenThinkingFormat(value),
};
export const LEGACY_VLLM_QWEN_PROVIDER_THINKING_FORMAT_RULE = {
    path: ["models", "providers", "vllm", "params"],
    message: 'models.providers.vllm.params.qwenThinkingFormat is legacy; run "openclaw doctor --fix" to move it to models.providers.vllm.models[].compat.thinkingFormat.',
    match: (value) => hasLegacyVllmQwenThinkingProviderParams({ params: value }),
};
export const LEGACY_VLLM_QWEN_PROVIDER_MODEL_THINKING_FORMAT_RULE = {
    path: ["models", "providers", "vllm", "models"],
    message: 'models.providers.vllm.models[*].params.qwenThinkingFormat is legacy; run "openclaw doctor --fix" to move it to models.providers.vllm.models[].compat.thinkingFormat.',
    match: (value) => hasLegacyVllmQwenThinkingModelParams({ models: value }),
};
export const LEGACY_VLLM_QWEN_NORMALIZED_PROVIDER_THINKING_FORMAT_RULE = {
    path: ["models", "providers"],
    message: 'models.providers.<vllm>.params.qwenThinkingFormat is legacy; run "openclaw doctor --fix" to move it to models.providers.<vllm>.models[].compat.thinkingFormat.',
    match: (value) => hasLegacyVllmQwenThinkingNormalizedProvider(value),
};
export const LEGACY_VLLM_QWEN_DEFAULT_PARAMS_THINKING_FORMAT_RULE = {
    path: ["agents", "defaults", "params"],
    message: 'agents.defaults.params.qwenThinkingFormat is legacy; run "openclaw doctor --fix" to move it to models.providers.vllm.models[].compat.thinkingFormat.',
    match: (value) => hasLegacyVllmQwenThinkingParams(value),
};
export const LEGACY_VLLM_QWEN_AGENT_PARAMS_THINKING_FORMAT_RULE = {
    path: ["agents"],
    message: 'agents.list[].params.qwenThinkingFormat is legacy; run "openclaw doctor --fix" to move it to models.providers.vllm.models[].compat.thinkingFormat.',
    match: (value) => hasLegacyVllmQwenThinkingAgentParams(value),
};
export const INVALID_THINKING_FORMAT_RULE = {
    path: ["models", "providers"],
    message: 'models.providers.<id>.models[*].compat.thinkingFormat has an unrecognized value; run "openclaw doctor --fix" to remove it and restore the runtime default.',
    match: (value) => hasInvalidThinkingFormat(value),
};
export const STALE_CONTEXT_WINDOW_RULE = {
    path: ["models", "providers"],
    message: 'models.providers.<id>.models[*].contextWindow has a stale catalog value; run "openclaw doctor --fix" to repair it.',
    match: (value) => hasStaleContextWindowValue(value),
};
