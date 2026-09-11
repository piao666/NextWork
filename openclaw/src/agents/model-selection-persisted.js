// Persisted model metadata normalization without loading the broader selection runtime.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { DEFAULT_PROVIDER } from "./defaults.js";
import { parseModelRef } from "./model-selection-normalize.js";
function normalizePersistedDefaultProvider(value) {
    return normalizeOptionalString(value) ?? DEFAULT_PROVIDER;
}
export function resolvePersistedOverrideModelRef(params) {
    const defaultProvider = normalizePersistedDefaultProvider(params.defaultProvider);
    const overrideProvider = normalizeOptionalString(params.overrideProvider);
    const overrideModel = normalizeOptionalString(params.overrideModel);
    if (!overrideModel) {
        return null;
    }
    const encodedOverride = overrideProvider ? `${overrideProvider}/${overrideModel}` : overrideModel;
    return (parseModelRef(encodedOverride, defaultProvider, {
        allowManifestNormalization: params.allowManifestNormalization,
        allowPluginNormalization: params.allowPluginNormalization,
    }) ?? {
        provider: overrideProvider || defaultProvider,
        model: overrideModel,
    });
}
export function normalizeStoredOverrideModel(params) {
    const providerOverride = normalizeOptionalString(params.providerOverride);
    const modelOverride = normalizeOptionalString(params.modelOverride);
    if (!providerOverride || !modelOverride) {
        return {
            providerOverride,
            modelOverride,
        };
    }
    const providerPrefix = `${providerOverride.toLowerCase()}/`;
    return {
        providerOverride,
        modelOverride: modelOverride.toLowerCase().startsWith(providerPrefix)
            ? modelOverride.slice(providerOverride.length + 1).trim() || modelOverride
            : modelOverride,
    };
}
