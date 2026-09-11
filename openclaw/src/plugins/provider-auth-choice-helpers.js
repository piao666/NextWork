// Normalizes provider auth choice metadata from plugin setup surfaces.
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { isRecord as isPlainRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeLowercaseStringOrEmpty, normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { listAgentEntries, readAgentRosterProperty, toAgentEntriesRecord, } from "../agents/agent-scope-config.js";
import { normalizeConfiguredProviderCatalogModelId } from "../agents/model-ref-shared.js";
import { normalizeAgentModelMapForConfig, normalizeAgentModelRefForConfig, } from "../config/model-input.js";
import { normalizeProviderConfigForConfigDefaults } from "../config/provider-policy.js";
export function resolveProviderMatch(providers, rawProvider) {
    const raw = normalizeOptionalString(rawProvider);
    if (!raw) {
        return null;
    }
    const normalized = normalizeProviderId(raw);
    return (providers.find((provider) => normalizeProviderId(provider.id) === normalized) ??
        providers.find((provider) => provider.aliases?.some((alias) => normalizeProviderId(alias) === normalized) ?? false) ??
        null);
}
export function pickAuthMethod(provider, rawMethod) {
    const raw = normalizeOptionalString(rawMethod);
    if (!raw) {
        return null;
    }
    const normalized = normalizeOptionalLowercaseString(raw);
    return (provider.auth.find((method) => normalizeLowercaseStringOrEmpty(method.id) === normalized) ??
        provider.auth.find((method) => normalizeLowercaseStringOrEmpty(method.label) === normalized) ??
        null);
}
// Guard config patches against prototype-pollution payloads if a patch ever
// arrives from a JSON-parsed source that preserves these keys.
const BLOCKED_MERGE_KEYS = new Set(["__proto__", "prototype", "constructor"]);
function sanitizeConfigPatchValue(value) {
    if (Array.isArray(value)) {
        return value.map((entry) => sanitizeConfigPatchValue(entry));
    }
    if (!isPlainRecord(value)) {
        return value;
    }
    const next = {};
    for (const [key, nestedValue] of Object.entries(value)) {
        if (BLOCKED_MERGE_KEYS.has(key)) {
            continue;
        }
        next[key] = sanitizeConfigPatchValue(nestedValue);
    }
    return next;
}
function mergeConfigPatch(base, patch) {
    if (!isPlainRecord(base) || !isPlainRecord(patch)) {
        return sanitizeConfigPatchValue(patch);
    }
    const next = { ...base };
    for (const [key, value] of Object.entries(patch)) {
        if (BLOCKED_MERGE_KEYS.has(key)) {
            continue;
        }
        const existing = next[key];
        if (isPlainRecord(existing) && isPlainRecord(value)) {
            next[key] = mergeConfigPatch(existing, value);
        }
        else {
            next[key] = sanitizeConfigPatchValue(value);
        }
    }
    return next;
}
function deleteUndefinedPatchLeaves(target, patch) {
    if (!isPlainRecord(target) || !isPlainRecord(patch)) {
        return target;
    }
    const targetRecord = target;
    for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) {
            delete targetRecord[key];
            continue;
        }
        deleteUndefinedPatchLeaves(targetRecord[key], value);
    }
    return target;
}
function normalizeAgentModelConfigForWrite(value) {
    if (typeof value === "string") {
        return normalizeAgentModelRefForConfig(value);
    }
    if (!isPlainRecord(value)) {
        return value;
    }
    const next = { ...value };
    if (typeof next.primary === "string") {
        next.primary = normalizeAgentModelRefForConfig(next.primary);
    }
    if (Array.isArray(next.fallbacks)) {
        next.fallbacks = next.fallbacks.map((fallback) => typeof fallback === "string" ? normalizeAgentModelRefForConfig(fallback) : fallback);
    }
    return next;
}
function normalizeAgentModelMapForWrite(value) {
    if (!isPlainRecord(value)) {
        return value;
    }
    return normalizeAgentModelMapForConfig(value);
}
function normalizeAgentModelPolicyForWrite(value) {
    if (!isPlainRecord(value) || !Array.isArray(value.allow)) {
        return value;
    }
    return {
        ...value,
        allow: value.allow.map((ref) => typeof ref === "string" ? normalizeAgentModelRefForConfig(ref) : ref),
    };
}
function normalizeProviderCatalogModelIdForWrite(provider, modelId) {
    const trimmed = modelId.trim();
    if (!trimmed) {
        return trimmed;
    }
    return normalizeConfiguredProviderCatalogModelId(normalizeProviderId(provider), trimmed);
}
function normalizeProviderCatalogModelIdsForWrite(provider, providerConfig) {
    const models = providerConfig.models;
    if (!Array.isArray(models) || models.length === 0) {
        return providerConfig;
    }
    let mutated = false;
    const nextModels = models.map((model) => {
        const nextId = normalizeProviderCatalogModelIdForWrite(provider, model.id);
        if (nextId === model.id) {
            return model;
        }
        mutated = true;
        return Object.assign({}, model, { id: nextId });
    });
    return mutated ? { ...providerConfig, models: nextModels } : providerConfig;
}
function normalizeModelProviderConfigsForWrite(cfg, providerConfigNormalizer) {
    const providers = cfg.models?.providers;
    if (!providers) {
        return cfg;
    }
    let mutated = false;
    const nextProviders = { ...providers };
    for (const [provider, providerConfig] of Object.entries(providers)) {
        const normalizedProviderConfig = normalizeProviderCatalogModelIdsForWrite(provider, providerConfigNormalizer({
            provider,
            providerConfig,
        }));
        if (normalizedProviderConfig === providerConfig) {
            continue;
        }
        nextProviders[provider] = normalizedProviderConfig;
        mutated = true;
    }
    if (!mutated) {
        return cfg;
    }
    return {
        ...cfg,
        models: {
            ...cfg.models,
            providers: nextProviders,
        },
    };
}
function normalizeAgentListForWrite(value) {
    if (!Array.isArray(value)) {
        return value;
    }
    let mutated = false;
    const next = value.map((agent) => {
        if (!isPlainRecord(agent)) {
            return agent;
        }
        let nextAgent = agent;
        if (Object.hasOwn(agent, "model")) {
            const normalizedModel = normalizeAgentModelConfigForWrite(agent.model);
            if (normalizedModel !== agent.model) {
                nextAgent = { ...nextAgent, model: normalizedModel };
                mutated = true;
            }
        }
        if (Object.hasOwn(agent, "models")) {
            const normalizedModels = normalizeAgentModelMapForWrite(agent.models);
            if (normalizedModels !== agent.models) {
                nextAgent = { ...nextAgent, models: normalizedModels };
                mutated = true;
            }
        }
        if (Object.hasOwn(agent, "modelPolicy")) {
            const normalizedModelPolicy = normalizeAgentModelPolicyForWrite(agent.modelPolicy);
            if (normalizedModelPolicy !== agent.modelPolicy) {
                nextAgent = { ...nextAgent, modelPolicy: normalizedModelPolicy };
                mutated = true;
            }
        }
        return nextAgent;
    });
    return mutated ? next : value;
}
function normalizeConfigModelRefsForWrite(cfg, providerConfigNormalizer) {
    const providerNormalized = normalizeModelProviderConfigsForWrite(cfg, providerConfigNormalizer);
    const defaults = providerNormalized.agents?.defaults;
    const agentsList = listAgentEntries(providerNormalized);
    const roster = readAgentRosterProperty(providerNormalized);
    let nextDefaults = defaults;
    if (defaults) {
        nextDefaults = { ...defaults };
        if (defaults.model !== undefined) {
            nextDefaults.model = normalizeAgentModelConfigForWrite(defaults.model);
        }
        if (defaults.models !== undefined) {
            nextDefaults.models = normalizeAgentModelMapForWrite(defaults.models);
        }
        if (defaults.modelPolicy !== undefined) {
            nextDefaults.modelPolicy = normalizeAgentModelPolicyForWrite(defaults.modelPolicy);
        }
    }
    const nextAgentsList = normalizeAgentListForWrite(agentsList);
    if (nextDefaults === defaults && nextAgentsList === agentsList) {
        return providerNormalized;
    }
    return {
        ...providerNormalized,
        agents: {
            ...providerNormalized.agents,
            ...(nextDefaults ? { defaults: nextDefaults } : {}),
            ...(nextAgentsList !== agentsList && roster?.kind === "entries"
                ? { entries: toAgentEntriesRecord(nextAgentsList) }
                : nextAgentsList !== agentsList && roster?.kind === "list"
                    ? { list: nextAgentsList }
                    : {}),
        },
    };
}
export function applyProviderAuthConfigPatch(cfg, patch, options) {
    const providerConfigNormalizer = options?.providerConfigNormalizer ?? normalizeProviderConfigForConfigDefaults;
    const merged = normalizeConfigModelRefsForWrite(deleteUndefinedPatchLeaves(mergeConfigPatch(cfg, patch), patch), providerConfigNormalizer);
    if (!options?.replaceDefaultModels || !isPlainRecord(patch)) {
        return merged;
    }
    const patchModels = patch.agents?.defaults
        ?.models;
    if (!isPlainRecord(patchModels)) {
        return merged;
    }
    return normalizeConfigModelRefsForWrite({
        ...merged,
        agents: {
            ...merged.agents,
            defaults: {
                ...merged.agents?.defaults,
                // Opt-in replacement for migrations that rename/remove model keys.
                models: sanitizeConfigPatchValue(patchModels),
            },
        },
    }, providerConfigNormalizer);
}
/**
 * Restore `agents.defaults.model` after a provider auth config merge when the user did not pass
 * `--set-default`, so `applyConfig` patches cannot replace the primary without an explicit opt-in.
 */
export function restorePriorAgentsDefaultsModelUnlessOptIn(params) {
    if (params.setDefault || params.priorAgentsDefaultsModel === undefined) {
        return params.cfg;
    }
    return {
        ...params.cfg,
        agents: {
            ...params.cfg.agents,
            defaults: {
                ...params.cfg.agents?.defaults,
                model: params.priorAgentsDefaultsModel,
            },
        },
    };
}
export function applyDefaultModel(cfg, model, opts) {
    const normalizedModel = normalizeAgentModelRefForConfig(model);
    const models = {
        ...normalizeAgentModelMapForConfig(cfg.agents?.defaults?.models ?? {}),
    };
    models[normalizedModel] = models[normalizedModel] ?? {};
    const existingModel = cfg.agents?.defaults?.model;
    const existingPrimary = typeof existingModel === "string"
        ? existingModel
        : existingModel && typeof existingModel === "object"
            ? existingModel.primary
            : undefined;
    const normalizedExistingPrimary = existingPrimary
        ? normalizeAgentModelRefForConfig(existingPrimary)
        : undefined;
    const existingFallbacks = existingModel && typeof existingModel === "object" && "fallbacks" in existingModel
        ? existingModel.fallbacks?.map((fallback) => normalizeAgentModelRefForConfig(fallback))
        : undefined;
    return {
        ...cfg,
        agents: {
            ...cfg.agents,
            defaults: {
                ...cfg.agents?.defaults,
                models,
                model: {
                    ...(existingFallbacks ? { fallbacks: existingFallbacks } : undefined),
                    primary: opts?.preserveExistingPrimary === true
                        ? (normalizedExistingPrimary ?? normalizedModel)
                        : normalizedModel,
                },
            },
        },
    };
}
