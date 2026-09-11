// Config provider model helpers discover image-capable custom providers for
// media-understanding auto-registration.
import { normalizeMediaProviderId } from "../../packages/media-understanding-common/src/provider-id.js";
function hasImageCapableModel(providerCfg) {
    const models = providerCfg.models ?? [];
    return models.some((model) => Array.isArray(model?.input) && model.input.includes("image"));
}
/** Finds configured model providers that can be auto-registered for image understanding. */
export function resolveImageCapableConfigProviderIds(cfg) {
    const configProviders = cfg?.models?.providers;
    if (!configProviders || typeof configProviders !== "object") {
        return [];
    }
    const providerIds = [];
    for (const [providerKey, providerCfg] of Object.entries(configProviders)) {
        if (!providerKey?.trim() || !hasImageCapableModel(providerCfg)) {
            continue;
        }
        providerIds.push(normalizeMediaProviderId(providerKey));
    }
    return providerIds;
}
