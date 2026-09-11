import { resolveBundledWebSearchProvidersFromPublicArtifacts } from "./web-provider-public-artifacts.js";
import { mapRegistryProviders, resolveManifestDeclaredWebProviderCandidatePluginIds, } from "./web-provider-resolution-shared.js";
import { resolvePluginWebProviders } from "./web-provider-runtime-shared.js";
import { resolveBundledWebSearchResolutionConfig, sortWebSearchProviders, } from "./web-search-providers.shared.js";
function resolveWebSearchCandidatePluginIds(params) {
    return resolveManifestDeclaredWebProviderCandidatePluginIds({
        contract: "webSearchProviders",
        configKey: "webSearch",
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env,
        onlyPluginIds: params.onlyPluginIds,
        origin: params.origin,
        manifestRecords: params.manifestRecords,
    });
}
function mapRegistryWebSearchProviders(params) {
    return mapRegistryProviders({
        entries: params.registry.webSearchProviders,
        onlyPluginIds: params.onlyPluginIds,
        sortProviders: sortWebSearchProviders,
    });
}
export function resolvePluginWebSearchProviders(params) {
    return resolvePluginWebProviders(params, {
        resolveBundledResolutionConfig: resolveBundledWebSearchResolutionConfig,
        resolveCandidatePluginIds: resolveWebSearchCandidatePluginIds,
        mapRegistryProviders: mapRegistryWebSearchProviders,
        resolveBundledPublicArtifactProviders: resolveBundledWebSearchProvidersFromPublicArtifacts,
    });
}
export function resolveRuntimeWebSearchProviders(params) {
    return resolvePluginWebProviders(params, {
        resolveBundledResolutionConfig: resolveBundledWebSearchResolutionConfig,
        resolveCandidatePluginIds: resolveWebSearchCandidatePluginIds,
        mapRegistryProviders: mapRegistryWebSearchProviders,
    });
}
