import { resolveBundledProviderPolicySurface } from "../plugins/provider-public-artifacts.js";
/** Applies bundled provider-owned normalization to one provider config during config defaults. */
export function normalizeProviderConfigForConfigDefaults(params) {
    const normalized = resolveBundledProviderPolicySurface(params.provider, {
        manifestRegistry: params.manifestRegistry,
    })?.normalizeConfig?.({
        provider: params.provider,
        providerConfig: params.providerConfig,
    });
    // Preserve object identity when the provider policy declines to change config; defaults callers
    // use identity to avoid unnecessary config rewrites.
    return normalized && normalized !== params.providerConfig ? normalized : params.providerConfig;
}
/** Applies bundled provider-owned defaults to the full config when that provider has policy. */
export function applyProviderConfigDefaultsForConfig(params) {
    return (resolveBundledProviderPolicySurface(params.provider, {
        manifestRegistry: params.manifestRegistry,
        loadManifestRegistry: params.loadManifestRegistry,
    })?.applyConfigDefaults?.({
        provider: params.provider,
        config: params.config,
        env: params.env,
    }) ?? params.config);
}
