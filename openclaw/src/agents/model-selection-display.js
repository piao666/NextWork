/**
 * Formats selected model references for UI/session display.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
/** Resolves the most specific provider/model ref for display. */
export function resolveModelDisplayRef(params) {
    const runtimeModel = normalizeOptionalString(params.runtimeModel);
    const runtimeProvider = normalizeOptionalString(params.runtimeProvider);
    if (runtimeModel) {
        if (runtimeModel.includes("/")) {
            return runtimeModel;
        }
        if (runtimeProvider) {
            return `${runtimeProvider}/${runtimeModel}`;
        }
        return runtimeModel;
    }
    if (runtimeProvider) {
        return runtimeProvider;
    }
    const overrideModel = normalizeOptionalString(params.overrideModel);
    const overrideProvider = normalizeOptionalString(params.overrideProvider);
    if (overrideModel) {
        if (overrideModel.includes("/")) {
            return overrideModel;
        }
        if (overrideProvider) {
            return `${overrideProvider}/${overrideModel}`;
        }
        return overrideModel;
    }
    if (overrideProvider) {
        return overrideProvider;
    }
    const fallbackModel = normalizeOptionalString(params.fallbackModel);
    return fallbackModel || undefined;
}
/** Resolves the model name shown in compact status output. */
export function resolveModelDisplayName(params) {
    const modelRef = resolveModelDisplayRef(params);
    if (!modelRef) {
        return "model n/a";
    }
    const slash = modelRef.lastIndexOf("/");
    if (slash >= 0 && slash < modelRef.length - 1) {
        return modelRef.slice(slash + 1);
    }
    return modelRef;
}
/** Resolves session-info model selection from entry, override, and fallback data. */
export function resolveSessionInfoModelSelection(params) {
    const fallbackProvider = normalizeOptionalString(params.currentProvider) ??
        normalizeOptionalString(params.defaultProvider) ??
        undefined;
    const fallbackModel = normalizeOptionalString(params.currentModel) ??
        normalizeOptionalString(params.defaultModel) ??
        undefined;
    if (params.entryProvider !== undefined || params.entryModel !== undefined) {
        return {
            modelProvider: normalizeOptionalString(params.entryProvider) ?? fallbackProvider,
            model: normalizeOptionalString(params.entryModel) ?? fallbackModel,
        };
    }
    const overrideModel = normalizeOptionalString(params.overrideModel);
    if (overrideModel) {
        const overrideProvider = normalizeOptionalString(params.overrideProvider);
        return {
            modelProvider: overrideProvider || fallbackProvider,
            model: overrideModel,
        };
    }
    return {
        modelProvider: fallbackProvider,
        model: fallbackModel,
    };
}
