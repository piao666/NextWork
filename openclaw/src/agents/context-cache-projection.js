import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { providerContextTokenCacheKey } from "./context-cache.js";
import { resolveAnthropicFixedContextWindow } from "./context-resolution.js";
import { normalizeProviderId } from "./model-selection.js";
const CONTEXT_PROJECTION_BATCH_SIZE = 512;
function cacheMinimum(cache, key, contextTokens) {
    const existing = cache.get(key);
    if (existing === undefined || contextTokens < existing) {
        cache.set(key, contextTokens);
    }
}
function applyDiscoveredContextWindow(cache, model) {
    if (!model?.id) {
        return;
    }
    const discoveredContextTokens = typeof model.contextTokens === "number"
        ? Math.trunc(model.contextTokens)
        : typeof model.contextWindow === "number"
            ? Math.trunc(model.contextWindow)
            : undefined;
    const contextTokens = resolveDiscoveredAnthropicFixedContextWindow(model) ?? discoveredContextTokens;
    if (!contextTokens || contextTokens <= 0) {
        return;
    }
    cacheMinimum(cache, model.id, contextTokens);
    if (typeof model.provider !== "string") {
        return;
    }
    const provider = normalizeProviderId(model.provider);
    if (!provider) {
        return;
    }
    cacheMinimum(cache, providerContextTokenCacheKey(provider, model.id), contextTokens);
    const slash = model.id.indexOf("/");
    const prefixedProvider = slash > 0 ? normalizeProviderId(model.id.slice(0, slash)) : "";
    const bareModelId = slash > 0 ? model.id.slice(slash + 1).trim() : "";
    if (prefixedProvider === provider && bareModelId) {
        cacheMinimum(cache, providerContextTokenCacheKey(provider, bareModelId), contextTokens);
    }
}
export function applyDiscoveredContextWindows(params) {
    for (const model of params.models) {
        applyDiscoveredContextWindow(params.cache, model);
    }
}
export function applyConfiguredContextWindows(params) {
    const providers = params.modelsConfig?.providers;
    if (!providers || typeof providers !== "object") {
        return;
    }
    for (const [providerId, provider] of Object.entries(providers)) {
        if (!Array.isArray(provider?.models)) {
            continue;
        }
        for (const model of provider.models) {
            applyConfiguredContextWindow({
                cache: params.cache,
                windowCache: params.windowCache,
                providerId,
                model,
            });
        }
    }
}
function applyConfiguredContextWindow(params) {
    const modelId = typeof params.model?.id === "string" ? params.model.id : undefined;
    const contextTokens = typeof params.model?.contextTokens === "number" ? params.model.contextTokens : undefined;
    const contextWindow = typeof params.model?.contextWindow === "number" ? params.model.contextWindow : undefined;
    const configuredValue = contextTokens && contextTokens > 0
        ? { cache: params.cache, value: contextTokens }
        : contextWindow && contextWindow > 0
            ? { cache: params.windowCache, value: contextWindow }
            : undefined;
    if (!modelId || !configuredValue) {
        return;
    }
    const provider = normalizeProviderId(params.providerId);
    configuredValue.cache.set(modelId, configuredValue.value);
    configuredValue.cache.set(providerContextTokenCacheKey(provider, modelId), configuredValue.value);
    const slash = modelId.indexOf("/");
    const prefixedProvider = slash > 0 ? normalizeProviderId(modelId.slice(0, slash)) : "";
    const bareModelId = slash > 0 ? modelId.slice(slash + 1).trim() : "";
    if (provider && prefixedProvider === provider && bareModelId) {
        configuredValue.cache.set(providerContextTokenCacheKey(provider, bareModelId), configuredValue.value);
    }
}
function resolveDiscoveredAnthropicFixedContextWindow(model) {
    const provider = typeof model.provider === "string" ? normalizeProviderId(model.provider) : undefined;
    if (provider) {
        return resolveAnthropicFixedContextWindow(provider, model.id);
    }
    const normalized = normalizeLowercaseStringOrEmpty(model.id);
    const slash = normalized.indexOf("/");
    if (slash < 0) {
        return undefined;
    }
    const inferredProvider = normalizeProviderId(normalized.slice(0, slash));
    const inferredModel = normalized.slice(slash + 1);
    return inferredProvider === "claude-cli"
        ? resolveAnthropicFixedContextWindow(inferredProvider, inferredModel)
        : undefined;
}
function yieldToGateway() {
    return new Promise((resolve) => {
        setImmediate(resolve);
    });
}
async function projectModels(params) {
    for (const model of params.models) {
        applyDiscoveredContextWindow(params.cache, model);
        params.processed.count += 1;
        if (params.processed.count % CONTEXT_PROJECTION_BATCH_SIZE === 0) {
            await yieldToGateway();
            params.assertCurrent?.();
        }
    }
}
export async function prepareContextWindowCaches(params) {
    const caches = {
        configuredTokenCache: new Map(),
        discoveredTokenCache: new Map(),
        contextWindowCache: new Map(),
    };
    const processed = { count: 0 };
    const providers = params.config.models?.providers;
    if (providers && typeof providers === "object") {
        for (const [providerId, provider] of Object.entries(providers)) {
            if (!Array.isArray(provider?.models)) {
                continue;
            }
            for (const model of provider.models) {
                applyConfiguredContextWindow({
                    cache: caches.configuredTokenCache,
                    windowCache: caches.contextWindowCache,
                    providerId,
                    model,
                });
                processed.count += 1;
                if (processed.count % CONTEXT_PROJECTION_BATCH_SIZE === 0) {
                    await yieldToGateway();
                    params.assertCurrent?.();
                }
            }
        }
    }
    await projectModels({
        cache: caches.discoveredTokenCache,
        models: params.modelCatalog.entries,
        processed,
        assertCurrent: params.assertCurrent,
    });
    await projectModels({
        cache: caches.discoveredTokenCache,
        models: params.modelCatalog.staticEntries ?? [],
        processed,
        assertCurrent: params.assertCurrent,
    });
    params.assertCurrent?.();
    return caches;
}
export async function prepareDiscoveredContextTokenCache(params) {
    const cache = new Map();
    const processed = { count: 0 };
    await projectModels({
        cache,
        models: params.modelCatalog.entries,
        processed,
        assertCurrent: params.assertCurrent,
    });
    await projectModels({
        cache,
        models: params.modelCatalog.staticEntries ?? [],
        processed,
        assertCurrent: params.assertCurrent,
    });
    params.assertCurrent?.();
    return cache;
}
