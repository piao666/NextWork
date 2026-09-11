import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { resolveNodeRequireFromMeta } from "../../logging/node-require.js";
import { isRateLimitErrorMessage } from "./message-patterns.js";
import { FAILOVER_REASONS } from "./signal.js";
/**
 * Provider-specific patterns that map to specific failover reasons.
 * These handle cases where the generic message tables produce wrong results
 * for specific providers.
 */
const PROVIDER_SPECIFIC_PATTERNS = [
    {
        test: /\bworkers_ai\b.*\bquota limit exceeded\b/i,
        reason: "rate_limit",
    },
    {
        test: /\bmodelnotreadyexception\b/i,
        reason: "overloaded",
    },
    // Groq does not currently ship a bundled provider hook.
    {
        test: /model(?:_is)?_deactivated|model has been deactivated/i,
        reason: "model_not_found",
    },
];
const requireProviderRuntime = resolveNodeRequireFromMeta(import.meta.url);
let cachedProviderRuntimeHooks;
const PROVIDER_CONTEXT_OVERFLOW_SIGNAL_RE = /\b(?:context|window|prompt|token|tokens|input|request|model)\b/i;
const PROVIDER_CONTEXT_OVERFLOW_ACTION_RE = /\b(?:too\s+(?:large|long|many)|exceed(?:s|ed|ing)?|overflow|limit|maximum|max)\b/i;
function isFailoverReason(value) {
    return typeof value === "string" && FAILOVER_REASONS.some((reason) => reason === value);
}
function resolveProviderRuntimeHooks() {
    if (cachedProviderRuntimeHooks !== undefined) {
        return cachedProviderRuntimeHooks;
    }
    if (!requireProviderRuntime) {
        cachedProviderRuntimeHooks = null;
        return cachedProviderRuntimeHooks;
    }
    try {
        const runtime = requireProviderRuntime("../../plugins/provider-runtime.js");
        const classify = isRecord(runtime) ? runtime.classifyProviderFailoverSignalWithPlugin : null;
        if (typeof classify !== "function") {
            cachedProviderRuntimeHooks = null;
            return cachedProviderRuntimeHooks;
        }
        cachedProviderRuntimeHooks = {
            classifyProviderFailoverSignalWithPlugin: (params) => {
                const result = classify(params);
                return result === null || result === undefined || isFailoverReason(result)
                    ? result
                    : undefined;
            },
        };
    }
    catch {
        cachedProviderRuntimeHooks = null;
    }
    return cachedProviderRuntimeHooks ?? null;
}
export function looksLikeProviderContextOverflowCandidate(errorMessage) {
    return (!isRateLimitErrorMessage(errorMessage) &&
        PROVIDER_CONTEXT_OVERFLOW_SIGNAL_RE.test(errorMessage) &&
        PROVIDER_CONTEXT_OVERFLOW_ACTION_RE.test(errorMessage));
}
export function classifyProviderPluginError(context) {
    const { providerPlugin, ...providerContext } = context;
    if (providerPlugin) {
        const ownedContext = { ...providerContext, provider: providerPlugin.id };
        if (providerPlugin.matchesContextOverflowError?.(ownedContext)) {
            return "context_overflow";
        }
        return providerPlugin.classifyFailoverReason?.(ownedContext) ?? null;
    }
    return (resolveProviderRuntimeHooks()?.classifyProviderFailoverSignalWithPlugin({
        provider: context.provider,
        context: providerContext,
    }) ?? null);
}
export function classifyLegacyProviderSpecificError(context) {
    for (const pattern of PROVIDER_SPECIFIC_PATTERNS) {
        if (pattern.test.test(context.errorMessage)) {
            return pattern.reason;
        }
    }
    return null;
}
