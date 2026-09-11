// Normalizes model input config into provider and model references.
import { parseModelCatalogRef } from "@openclaw/model-catalog-core/model-catalog-refs";
import { normalizeGooglePreviewModelId, normalizeTogetherModelId, } from "@openclaw/model-catalog-core/provider-model-id-normalize";
import { isRecord as isPlainRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString, resolvePrimaryStringValue, } from "@openclaw/normalization-core/string-coerce";
import { modelKey } from "../shared/model-key.js";
/** Returns the primary model ref from either string or object-style agent model config. */
export function resolveAgentModelPrimaryValue(model) {
    return resolvePrimaryStringValue(model);
}
/** Returns configured fallback model refs, preserving their configured order. */
export function resolveAgentModelFallbackValues(model) {
    if (!model || typeof model !== "object") {
        return [];
    }
    return Array.isArray(model.fallbacks) ? model.fallbacks : [];
}
/** Returns a positive finite tool timeout rounded down to whole milliseconds. */
export function resolveAgentModelTimeoutMsValue(model) {
    if (!model || typeof model !== "object") {
        return undefined;
    }
    return typeof model.timeoutMs === "number" &&
        Number.isFinite(model.timeoutMs) &&
        model.timeoutMs > 0
        ? Math.floor(model.timeoutMs)
        : undefined;
}
/** Converts legacy string model config into the object shape used by model patch helpers. */
export function toAgentModelListLike(model) {
    if (typeof model === "string") {
        const primary = normalizeOptionalString(model);
        return primary ? { primary } : undefined;
    }
    if (!model || typeof model !== "object") {
        return undefined;
    }
    return model;
}
const GOOGLE_PROVIDER_IDS = new Set(["google", "google-gemini-cli", "google-vertex"]);
/** Canonicalizes provider/model refs before they are persisted to config. */
export function normalizeAgentModelRefForConfig(model) {
    const trimmed = model.trim();
    const parsed = parseModelCatalogRef(trimmed);
    if (!parsed) {
        return trimmed;
    }
    const { provider, modelId: modelSuffix } = parsed;
    const normalizedModel = GOOGLE_PROVIDER_IDS.has(provider) || modelSuffix.startsWith("google/")
        ? normalizeGooglePreviewModelId(modelSuffix)
        : provider === "together"
            ? normalizeTogetherModelId(modelSuffix)
            : modelSuffix;
    return modelKey(provider, normalizedModel);
}
/** Normalizes primary/fallback refs without replacing unchanged config values. */
export function normalizeAgentModelSelectionForConfig(value) {
    if (typeof value === "string") {
        return normalizeAgentModelRefForConfig(value);
    }
    if (!isPlainRecord(value)) {
        return value;
    }
    let next = value;
    const assign = (key, candidate) => {
        if (candidate !== next[key]) {
            next = { ...next, [key]: candidate };
        }
    };
    if (typeof value.primary === "string") {
        assign("primary", normalizeAgentModelRefForConfig(value.primary));
    }
    if (Array.isArray(value.fallbacks)) {
        const originalFallbacks = value.fallbacks;
        const fallbacks = originalFallbacks.map((fallback) => typeof fallback === "string" ? normalizeAgentModelRefForConfig(fallback) : fallback);
        if (fallbacks.some((fallback, index) => fallback !== originalFallbacks[index])) {
            assign("fallbacks", fallbacks);
        }
    }
    return next;
}
function mergeAgentModelEntryForConfig(existing, incoming) {
    if (!isPlainRecord(existing) || !isPlainRecord(incoming)) {
        return incoming;
    }
    const existingParams = isPlainRecord(existing.params) ? existing.params : undefined;
    const incomingParams = isPlainRecord(incoming.params) ? incoming.params : undefined;
    return {
        ...existing,
        ...incoming,
        ...(existingParams || incomingParams
            ? { params: { ...existingParams, ...incomingParams } }
            : undefined),
    };
}
/** Normalizes model map keys and merges entries that collapse to the same canonical ref. */
export function normalizeAgentModelMapForConfig(models) {
    let mutated = false;
    const next = {};
    for (const [key, entry] of Object.entries(models)) {
        const normalizedKey = normalizeAgentModelRefForConfig(key);
        if (normalizedKey !== key || Object.hasOwn(next, normalizedKey)) {
            mutated = true;
        }
        // Later entries win, but nested params merge so provider defaults are not discarded.
        next[normalizedKey] = mergeAgentModelEntryForConfig(next[normalizedKey], entry);
    }
    return (mutated ? next : models);
}
