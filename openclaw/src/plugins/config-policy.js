import { resolvePluginActivationDecisionShared, toPluginActivationState, } from "./config-activation-shared.js";
import { identityNormalizePluginId, isBundledChannelEnabledByChannelConfig, normalizePluginsConfigWithResolverCore as normalizePluginsConfigWithResolverShared, } from "./config-normalization-shared.js";
export function normalizePluginsConfigWithResolver(config, normalizePluginId = identityNormalizePluginId) {
    return normalizePluginsConfigWithResolverShared(config, normalizePluginId);
}
export function resolvePolicyPluginActivationState(params) {
    return toPluginActivationState(resolvePluginActivationDecisionShared({
        ...params,
        activationSource: {
            plugins: params.sourceConfig ?? params.config,
            rootConfig: params.sourceRootConfig ?? params.rootConfig,
        },
        isBundledChannelEnabledByChannelConfig,
    }));
}
