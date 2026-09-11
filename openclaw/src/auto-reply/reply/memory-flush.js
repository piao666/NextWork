// Builds memory flush prompts when conversation context exceeds model budget.
import { resolveAnthropicServerCompactionPlan } from "@openclaw/ai/internal/anthropic";
import { resolveOpenAIResponsesServerCompactionPlan } from "@openclaw/ai/internal/openai-responses-payload-policy";
import { resolveContextTokensForModel } from "../../agents/context.js";
import { DEFAULT_CONTEXT_TOKENS } from "../../agents/defaults.js";
import { resolveModelExtraParamSources } from "../../agents/model-extra-params.js";
import { normalizeStaticProviderModelId } from "../../agents/model-ref-shared.js";
import { normalizeProviderId } from "../../agents/model-selection.js";
import { parseNonNegativeByteSize } from "../../config/byte-size.js";
import { resolveMergedModelProviderConfig, resolveMergedModelProviderModels, } from "../../config/model-provider-config.js";
import { resolveFreshSessionTotalTokens } from "../../config/sessions.js";
export function resolveMemoryFlushContextWindowTokens(params) {
    return (resolveContextTokensForModel({
        cfg: params.cfg,
        provider: params.provider,
        model: params.modelId,
        allowAsyncLoad: false,
    }) ?? DEFAULT_CONTEXT_TOKENS);
}
export function resolveMaxActiveTranscriptBytes(cfg) {
    const parsed = parseNonNegativeByteSize(cfg?.agents?.defaults?.compaction?.maxActiveTranscriptBytes);
    return typeof parsed === "number" && parsed > 0 ? parsed : undefined;
}
function resolvePositiveTokenCount(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : undefined;
}
/** Resolves the blocking threshold using the selected reserve and server floor. */
export function resolveCompactionThreshold(params) {
    const contextWindow = Math.max(1, Math.floor(params.contextWindowTokens));
    const reserveTokens = Math.max(0, Math.floor(params.reserveTokensFloor));
    return Math.max(0, contextWindow - reserveTokens, Math.floor(params.minimumThresholdTokens ?? 0));
}
export function resolveResponsesServerCompactionThreshold(params) {
    const provider = params.provider?.trim();
    const modelId = params.modelId?.trim();
    if (!provider || !modelId) {
        return undefined;
    }
    const normalizedProvider = normalizeProviderId(provider);
    const normalizeModelId = (value) => normalizeStaticProviderModelId(normalizedProvider, value).trim().toLowerCase();
    const providerConfig = resolveMergedModelProviderConfig(params.cfg, provider);
    const configuredModel = resolveMergedModelProviderModels({
        models: providerConfig?.models,
        normalizeModelId,
    }).get(normalizeModelId(modelId));
    const { defaultParams, modelParams } = resolveModelExtraParamSources({
        config: params.cfg,
        provider,
        modelId,
    });
    const extraParams = { ...defaultParams, ...modelParams };
    if (normalizedProvider === "anthropic") {
        return resolveAnthropicServerCompactionPlan({
            provider,
            api: configuredModel?.api ?? providerConfig?.api ?? "anthropic-messages",
            baseUrl: configuredModel?.baseUrl ?? providerConfig?.baseUrl,
            contextWindow: configuredModel?.contextWindow ??
                resolveMemoryFlushContextWindowTokens({ cfg: params.cfg, provider, modelId }),
        }, extraParams).threshold;
    }
    const defaultOpenAIBaseUrl = normalizedProvider === "openai" ? "https://api.openai.com/v1" : undefined;
    const activeContextTokens = resolveMemoryFlushContextWindowTokens({
        cfg: params.cfg,
        provider,
        modelId,
    });
    return resolveOpenAIResponsesServerCompactionPlan({
        provider,
        api: configuredModel?.api ??
            providerConfig?.api ??
            (normalizedProvider === "openai" ? "openai-responses" : undefined),
        baseUrl: configuredModel?.baseUrl ?? providerConfig?.baseUrl ?? defaultOpenAIBaseUrl,
        compat: configuredModel?.compat,
        contextTokens: configuredModel?.contextTokens ?? activeContextTokens,
        contextWindow: configuredModel?.contextWindow ?? activeContextTokens,
    }, extraParams).threshold;
}
function resolveMaintenanceGateState(params) {
    if (!params.entry) {
        return null;
    }
    const totalTokens = resolvePositiveTokenCount(params.tokenCount) ?? resolveFreshSessionTotalTokens(params.entry);
    if (!totalTokens || totalTokens <= 0) {
        return null;
    }
    const threshold = params.threshold;
    return threshold > 0 ? { entry: params.entry, totalTokens, threshold } : null;
}
export function shouldRunMemoryFlush(params) {
    const state = resolveMaintenanceGateState(params);
    if (!state || state.totalTokens < state.threshold) {
        return false;
    }
    if (hasAlreadyFlushedForCurrentCompaction(state.entry)) {
        return false;
    }
    return true;
}
export function shouldRunPreflightCompaction(params) {
    const state = resolveMaintenanceGateState(params);
    return Boolean(state && state.totalTokens >= state.threshold);
}
/**
 * Returns true when a memory flush has already been performed for the current
 * compaction cycle. This prevents repeated flush runs within the same cycle —
 * important for both the token-based and transcript-size–based trigger paths.
 */
export function hasAlreadyFlushedForCurrentCompaction(entry) {
    const compactionCount = entry.compactionCount ?? 0;
    const lastFlushAt = entry.memoryFlush?.compactionCount;
    return typeof lastFlushAt === "number" && lastFlushAt === compactionCount;
}
