import * as capabilityProviderRuntime from "../plugins/capability-provider-runtime.js";
import { buildCapabilityProviderMaps, normalizeCapabilityProviderId, } from "../plugins/provider-registry-shared.js";
/** Shares normalized provider listing while preserving targeted transcription lookup. */
export function createMediaProviderRegistry(key, options = {}) {
    const buildProviderMaps = (cfg) => buildCapabilityProviderMaps(
    // The capability runtime's private provider type uses this same registry mapping.
    capabilityProviderRuntime.resolvePluginCapabilityProviders({
        key,
        cfg,
    }));
    return {
        listProviders: (cfg) => [...buildProviderMaps(cfg).canonical.values()],
        getProvider: (providerId, cfg) => {
            const normalized = normalizeCapabilityProviderId(providerId);
            if (!normalized) {
                return undefined;
            }
            return options.directLookup
                ? capabilityProviderRuntime.resolvePluginCapabilityProvider({
                    key,
                    providerId: normalized,
                    cfg,
                })
                : buildProviderMaps(cfg).aliases.get(normalized);
        },
    };
}
