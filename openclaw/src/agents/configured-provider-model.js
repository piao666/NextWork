/** Configured provider rows own exact model ids before plugin normalization. */
import { findNormalizedProviderValue } from "@openclaw/model-catalog-core/provider-id";
import { normalizePluginsConfig } from "../plugins/config-state.js";
/** Find the first configured provider without rediscovering its normalized key. */
export function findConfiguredModelProvider(cfg, provider) {
    return provider.trim()
        ? findNormalizedProviderValue(cfg?.models?.providers, provider)
        : undefined;
}
/** Exact configured model rows must survive provider-owned alias rewriting. */
export function hasExactConfiguredProviderModel(params) {
    const model = params.model.trim();
    return Boolean(model &&
        findConfiguredModelProvider(params.cfg, params.provider)?.models?.some((entry) => entry.id.trim() === model));
}
/** Disabled plugins and exact configured rows both prohibit runtime alias rewriting. */
export function allowsPluginModelNormalization(params) {
    const provider = findConfiguredModelProvider(params.cfg, params.provider);
    if (!provider) {
        return true;
    }
    if (!normalizePluginsConfig(params.cfg?.plugins).enabled) {
        return false;
    }
    const model = params.model.trim();
    return !model || !(provider.models ?? []).some((entry) => entry.id.trim() === model);
}
