import { getActiveRuntimePluginRegistry } from "../plugins/active-runtime-registry.js";
import { resolvePluginCapabilityProvider, resolvePluginCapabilityProviders, } from "../plugins/capability-provider-runtime.js";
import { createSpeechProviderRegistry, } from "./provider-registry-core.js";
export { normalizeSpeechProviderId } from "./provider-registry-core.js";
/** Resolve speech providers from configured plugin capabilities. */
function resolveSpeechProviderPluginEntries(cfg) {
    return resolvePluginCapabilityProviders({
        key: "speechProviders",
        cfg,
    });
}
function resolveLoadedSpeechProviderPluginEntries() {
    return (getActiveRuntimePluginRegistry()?.speechProviders ?? []).map((entry) => entry.provider);
}
const defaultSpeechProviderRegistryResolver = {
    getProvider: (providerId, cfg) => resolvePluginCapabilityProvider({
        key: "speechProviders",
        providerId,
        cfg,
    }),
    listProviders: resolveSpeechProviderPluginEntries,
};
/** Config-aware registry used by setup/status/runtime paths before plugins are loaded. */
const defaultSpeechProviderRegistry = createSpeechProviderRegistry(defaultSpeechProviderRegistryResolver);
/** Loaded-only registry for runtime paths that must not rediscover plugin manifests. */
const loadedSpeechProviderRegistry = createSpeechProviderRegistry({
    getProvider: (providerId) => resolveLoadedSpeechProviderPluginEntries().find((provider) => {
        if (provider.id === providerId) {
            return true;
        }
        return provider.aliases?.includes(providerId) ?? false;
    }),
    listProviders: () => resolveLoadedSpeechProviderPluginEntries(),
});
/** List configured speech providers using manifest/capability discovery. */
export const listSpeechProviders = defaultSpeechProviderRegistry.listSpeechProviders;
/** List currently loaded speech providers from the active runtime registry. */
export const listLoadedSpeechProviders = loadedSpeechProviderRegistry.listSpeechProviders;
/** Resolve a configured speech provider by canonical ID or alias. */
export const getSpeechProvider = defaultSpeechProviderRegistry.getSpeechProvider;
/** Resolve an input provider ID or alias to the provider's canonical ID. */
export const canonicalizeSpeechProviderId = defaultSpeechProviderRegistry.canonicalizeSpeechProviderId;
