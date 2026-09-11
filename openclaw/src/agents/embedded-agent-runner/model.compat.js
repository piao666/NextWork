import { normalizeProviderId } from "../model-selection.js";
export function mergeModelMediaInput(base, override) {
    if (!base) {
        return override;
    }
    if (!override) {
        return base;
    }
    return {
        ...base,
        ...override,
        image: base.image || override.image
            ? {
                ...base.image,
                ...override.image,
            }
            : undefined,
    };
}
export function resolveConfiguredFallbackReasoning(params) {
    return resolveConfiguredModelReasoning(params) ?? false;
}
function resolveConfiguredModelReasoning(params) {
    if (params.reasoning !== undefined) {
        return params.reasoning;
    }
    return isVllmQwenThinkingCompat(params) ? true : undefined;
}
export function resolveMergedConfiguredModelReasoning(params) {
    if (params.configuredReasoning !== undefined) {
        return params.configuredReasoning;
    }
    if (isVllmQwenThinkingCompat({ provider: params.provider, compat: params.configuredCompat })) {
        return true;
    }
    return (resolveConfiguredModelReasoning({
        provider: params.provider,
        compat: params.resolvedCompat,
        reasoning: params.discoveredReasoning,
    }) ?? false);
}
function isVllmQwenThinkingCompat(params) {
    const thinkingFormat = readCompatThinkingFormat(params.compat);
    return (normalizeProviderId(params.provider) === "vllm" &&
        (thinkingFormat === "qwen" || thinkingFormat === "qwen-chat-template"));
}
function readCompatThinkingFormat(compat) {
    if (!compat || typeof compat !== "object" || Array.isArray(compat)) {
        return undefined;
    }
    const thinkingFormat = compat.thinkingFormat;
    return typeof thinkingFormat === "string" ? thinkingFormat : undefined;
}
export function mergeModelCompat(base, override) {
    if (!base) {
        return override;
    }
    if (!override) {
        return base;
    }
    return { ...base, ...override };
}
