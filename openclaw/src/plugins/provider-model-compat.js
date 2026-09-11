// Normalizes provider model compatibility metadata from plugins.
import { resolveUnsupportedToolSchemaKeywords } from "@openclaw/ai/internal/openai";
import { resolveOpenAICompletionsCompat } from "@openclaw/ai/transports";
import { resolveProviderRequestCapabilities } from "../agents/provider-attribution.js";
import { getModelProviderRequestRouteFacts } from "../agents/provider-request-config.js";
export function extractModelCompat(modelOrCompat) {
    if (!modelOrCompat || typeof modelOrCompat !== "object") {
        return undefined;
    }
    if ("compat" in modelOrCompat) {
        const compat = modelOrCompat.compat;
        return compat && typeof compat === "object" ? compat : undefined;
    }
    return modelOrCompat;
}
/** @deprecated Provider-owned model compat helper; do not use from third-party plugins. */
export function applyModelCompatPatch(model, patch) {
    const nextCompat = { ...model.compat, ...patch };
    const currentCompat = model.compat;
    if (model.compat &&
        Object.entries(patch).every(([key, value]) => currentCompat?.[key] === value)) {
        return model;
    }
    return {
        ...model,
        compat: nextCompat,
    };
}
export function hasToolSchemaProfile(modelOrCompat, profile) {
    return extractModelCompat(modelOrCompat)?.toolSchemaProfile === profile;
}
export function resolveToolCallArgumentsEncoding(modelOrCompat) {
    return extractModelCompat(modelOrCompat)?.toolCallArgumentsEncoding;
}
// Tool-schema compat predicates moved into @openclaw/ai (agent-tools-parameter-schema);
// re-export so existing core/plugin callers keep one canonical import site.
export { resolveUnsupportedToolSchemaKeywords };
function isOpenAiCompletionsModel(model) {
    return model.api === "openai-completions";
}
function isAnthropicMessagesModel(model) {
    return model.api === "anthropic-messages";
}
function normalizeAnthropicBaseUrl(baseUrl) {
    return baseUrl.replace(/\/v1\/?$/, "");
}
export function normalizeModelCompat(model, providerMetadataOwners) {
    const baseUrl = model.baseUrl ?? "";
    if (isAnthropicMessagesModel(model) && baseUrl) {
        const normalized = normalizeAnthropicBaseUrl(baseUrl);
        if (normalized !== baseUrl) {
            return { ...model, baseUrl: normalized };
        }
    }
    if (!isOpenAiCompletionsModel(model)) {
        return model;
    }
    const compat = model.compat ?? undefined;
    if (!baseUrl) {
        return model;
    }
    const resolvedProviderMetadataOwners = providerMetadataOwners ?? getModelProviderRequestRouteFacts(model)?.providerMetadataOwners;
    // Metadata supplies its capability resolver explicitly; only execution facades
    // install the transport host, which would pull runtime into plugin discovery.
    const resolved = resolveOpenAICompletionsCompat(model, (input) => resolveProviderRequestCapabilities({
        ...input,
        ...(resolvedProviderMetadataOwners
            ? { providerMetadataOwners: resolvedProviderMetadataOwners }
            : {}),
    }));
    if (resolved.supportsDeveloperRole &&
        resolved.supportsUsageInStreaming &&
        resolved.supportsStrictMode) {
        return model;
    }
    const patch = {
        ...(compat?.supportsDeveloperRole === undefined
            ? { supportsDeveloperRole: resolved.supportsDeveloperRole }
            : {}),
        ...(compat?.supportsUsageInStreaming === undefined
            ? { supportsUsageInStreaming: resolved.supportsUsageInStreaming }
            : {}),
        ...(compat?.supportsStrictMode === undefined
            ? { supportsStrictMode: resolved.supportsStrictMode }
            : {}),
    };
    if (Object.keys(patch).length === 0) {
        return model;
    }
    return {
        ...model,
        compat: { ...compat, ...patch },
    };
}
