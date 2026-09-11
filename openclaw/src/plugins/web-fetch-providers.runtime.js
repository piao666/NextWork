import { resolveBundledWebFetchResolutionConfig, sortWebFetchProviders, } from "./web-fetch-providers.shared.js";
import { resolveBundledRuntimeWebFetchProvidersFromPublicArtifacts, resolveBundledWebFetchProvidersFromPublicArtifacts, } from "./web-provider-public-artifacts.js";
import { mapRegistryProviders, resolveManifestDeclaredWebProviderCandidatePluginIds, } from "./web-provider-resolution-shared.js";
import { resolvePluginWebProviders } from "./web-provider-runtime-shared.js";
function resolveWebFetchCandidatePluginIds(params) {
    return resolveManifestDeclaredWebProviderCandidatePluginIds({
        contract: "webFetchProviders",
        configKey: "webFetch",
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env,
        onlyPluginIds: params.onlyPluginIds,
        origin: params.origin,
        sandboxed: params.sandboxed,
        manifestRecords: params.manifestRecords,
    });
}
function mapRegistryWebFetchProviders(params) {
    return mapRegistryProviders({
        entries: params.registry.webFetchProviders,
        onlyPluginIds: params.onlyPluginIds,
        sortProviders: sortWebFetchProviders,
    });
}
/** Resolves web fetch providers, activating plugin runtimes when requested. */
export function resolvePluginWebFetchProviders(params) {
    return resolvePluginWebProviders(params, {
        resolveBundledResolutionConfig: resolveBundledWebFetchResolutionConfig,
        resolveCandidatePluginIds: resolveWebFetchCandidatePluginIds,
        mapRegistryProviders: mapRegistryWebFetchProviders,
        resolveBundledPublicArtifactProviders: resolveBundledWebFetchProvidersFromPublicArtifacts,
        resolveBundledRuntimeArtifactProviders: resolveBundledRuntimeWebFetchProvidersFromPublicArtifacts,
    });
}
/** Resolves already-eligible runtime web fetch providers without setup-mode activation. */
export function resolveRuntimeWebFetchProviders(params) {
    return resolvePluginWebProviders(params, {
        resolveBundledResolutionConfig: resolveBundledWebFetchResolutionConfig,
        resolveCandidatePluginIds: resolveWebFetchCandidatePluginIds,
        mapRegistryProviders: mapRegistryWebFetchProviders,
        resolveBundledRuntimeArtifactProviders: resolveBundledRuntimeWebFetchProvidersFromPublicArtifacts,
    });
}
