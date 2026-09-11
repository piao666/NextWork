import { allowsPluginModelNormalization, findConfiguredModelProvider, } from "../configured-provider-model.js";
import { normalizeConfiguredProviderCatalogModelId } from "../model-ref-shared.js";
import { buildModelAliasIndex, normalizeModelRef, normalizeProviderId, resolveModelRefFromString, } from "../model-selection.js";
export function normalizeAgentCommandModelRef(cfg, provider, model, modelManifestContext) {
    return normalizeModelRef(provider, model, {
        ...modelManifestContext,
        allowPluginNormalization: allowsPluginModelNormalization({ cfg, provider, model }),
    });
}
export function normalizeAgentCommandDefaultModelRef(cfg, provider, model, modelManifestContext) {
    const normalizedProvider = normalizeProviderId(provider);
    if (findConfiguredModelProvider(cfg, normalizedProvider)) {
        return {
            provider: normalizedProvider,
            model: normalizeConfiguredProviderCatalogModelId(normalizedProvider, model, {
                manifestPlugins: modelManifestContext.manifestPlugins,
            }),
        };
    }
    return normalizeAgentCommandModelRef(cfg, provider, model, modelManifestContext);
}
export function parseAgentCommandModelRef(cfg, agentId, raw, defaultProvider, modelManifestContext) {
    const parsed = resolveModelRefFromString({
        cfg,
        agentId,
        raw,
        defaultProvider,
        aliasIndex: buildModelAliasIndex({
            cfg,
            agentId,
            defaultProvider,
            ...modelManifestContext,
            allowPluginNormalization: false,
        }),
        ...modelManifestContext,
        allowPluginNormalization: false,
    })?.ref;
    return parsed
        ? normalizeAgentCommandModelRef(cfg, parsed.provider, parsed.model, modelManifestContext)
        : null;
}
