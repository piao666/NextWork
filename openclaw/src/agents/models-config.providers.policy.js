import { normalizeProviderConfigWithPlugin, resolveProviderConfigApiKeyWithPlugin, } from "../plugins/provider-runtime.js";
import { resolveProviderPluginLookupKey } from "./models-config.providers.policy.lookup.js";
/**
 * Provider-specific config policy adapters.
 *
 * These helpers call plugin hooks without triggering runtime plugin loading
 * from config assembly.
 */
/** Normalizes a provider config according to provider-specific runtime policy. */
export function normalizeProviderSpecificConfig(providerKey, provider, manifestRegistry) {
    const runtimeProviderKey = resolveProviderPluginLookupKey(providerKey, provider);
    return (normalizeProviderConfigWithPlugin({
        provider: runtimeProviderKey,
        allowRuntimePluginLoad: false,
        ...(manifestRegistry ? { manifestRegistry } : {}),
        context: {
            provider: providerKey,
            providerConfig: provider,
        },
    }) ?? provider);
}
/** Resolves a provider-specific API key env lookup policy when one exists. */
export function resolveProviderConfigApiKeyResolver(providerKey, provider, manifestRegistry) {
    const runtimeProviderKey = resolveProviderPluginLookupKey(providerKey, provider).trim();
    return (env) => resolveProviderConfigApiKeyWithPlugin({
        provider: runtimeProviderKey,
        allowRuntimePluginLoad: false,
        ...(manifestRegistry ? { manifestRegistry } : {}),
        context: {
            provider: providerKey,
            env,
        },
    });
}
