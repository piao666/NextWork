import { buildCapabilityProviderMaps, normalizeCapabilityProviderId, } from "../plugins/provider-registry-shared.js";
/** Normalize user/provider IDs into the canonical speech provider ID shape. */
export function normalizeSpeechProviderId(providerId) {
    return normalizeCapabilityProviderId(providerId);
}
/** Order speech providers by priority and provider ID for deterministic equal-priority fallback. */
export function compareSpeechProviderOrder(left, right) {
    const leftOrder = left.autoSelectOrder ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = right.autoSelectOrder ?? Number.MAX_SAFE_INTEGER;
    if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
    }
    return left.id.localeCompare(right.id);
}
/** Create a registry facade with canonical listing, alias lookup, and ID canonicalization. */
export function createSpeechProviderRegistry(resolver) {
    const buildResolvedProviderMaps = (cfg) => buildCapabilityProviderMaps(resolver.listProviders(cfg));
    const listProviders = (cfg) => [
        ...buildResolvedProviderMaps(cfg).canonical.values(),
    ];
    const getProvider = (providerId, cfg) => {
        const normalized = normalizeSpeechProviderId(providerId);
        if (!normalized) {
            return undefined;
        }
        return (resolver.getProvider(normalized, cfg) ??
            buildResolvedProviderMaps(cfg).aliases.get(normalized));
    };
    const canonicalizeProviderId = (providerId, cfg) => {
        const normalized = normalizeSpeechProviderId(providerId);
        if (!normalized) {
            return undefined;
        }
        return getProvider(normalized, cfg)?.id ?? normalized;
    };
    return {
        canonicalizeSpeechProviderId: canonicalizeProviderId,
        getSpeechProvider: getProvider,
        listSpeechProviders: listProviders,
    };
}
