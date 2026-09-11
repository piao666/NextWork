/**
 * Resolves cache-TTL eligibility and session markers for prompt-cache retention.
 */
import { normalizeLowercaseStringOrEmpty, normalizeOptionalLowercaseString, } from "@openclaw/normalization-core/string-coerce";
import { isAnthropicFamilyCacheTtlEligible, isAnthropicModelRef, } from "../../llm/providers/stream-wrappers/anthropic-family-cache-semantics.js";
import { resolveProviderCacheTtlEligibility } from "../../plugins/provider-runtime.js";
import { isGooglePromptCacheEligible } from "./prompt-cache-retention.js";
const CACHE_TTL_CUSTOM_TYPE = "openclaw.cache-ttl";
/** Returns whether this provider/model pair supports cache-TTL session markers. */
export function isCacheTtlEligibleProvider(provider, modelId, modelApi) {
    const normalizedProvider = normalizeLowercaseStringOrEmpty(provider);
    const normalizedModelId = normalizeLowercaseStringOrEmpty(modelId);
    const pluginEligibility = resolveProviderCacheTtlEligibility({
        provider: normalizedProvider,
        context: {
            provider: normalizedProvider,
            modelId: normalizedModelId,
            modelApi,
        },
    });
    if (pluginEligibility !== undefined) {
        return pluginEligibility;
    }
    return (isAnthropicFamilyCacheTtlEligible({
        provider: normalizedProvider,
        modelId: normalizedModelId,
        modelApi,
    }) ||
        (normalizedProvider === "kilocode" && isAnthropicModelRef(normalizedModelId)) ||
        isGooglePromptCacheEligible({ modelApi, modelId: normalizedModelId }));
}
function normalizeCacheTtlKey(value) {
    return normalizeOptionalLowercaseString(value);
}
function matchesCacheTtlContext(data, context) {
    if (!context) {
        return true;
    }
    const expectedProvider = normalizeCacheTtlKey(context.provider);
    if (expectedProvider && normalizeCacheTtlKey(data?.provider) !== expectedProvider) {
        return false;
    }
    const expectedModelId = normalizeCacheTtlKey(context.modelId);
    if (expectedModelId && normalizeCacheTtlKey(data?.modelId) !== expectedModelId) {
        return false;
    }
    return true;
}
/** Reads the most recent cache-TTL marker that matches the optional provider/model context. */
export function readLastCacheTtlTimestamp(sessionManager, context) {
    const sm = sessionManager;
    if (!sm?.getEntries) {
        return null;
    }
    try {
        const entries = sm.getEntries();
        let last = null;
        for (let i = entries.length - 1; i >= 0; i--) {
            const entry = entries[i];
            if (entry?.type !== "custom" || entry?.customType !== CACHE_TTL_CUSTOM_TYPE) {
                continue;
            }
            const data = entry?.data;
            if (!matchesCacheTtlContext(data, context)) {
                continue;
            }
            const ts = typeof data?.timestamp === "number" ? data.timestamp : null;
            if (ts && Number.isFinite(ts)) {
                last = ts;
                break;
            }
        }
        return last;
    }
    catch {
        return null;
    }
}
