/** Synthetic-auth provider ref selection and prepared-catalog resolution for model-runtime builds. */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
// Provider-scoped live builds must not fan ambient synthetic-auth discovery out to every
// registered provider; each unscoped ref can force a full plugin module load on the read path.
export function scopeSyntheticAuthProviderRefs(refs, providerDiscoveryProviderIds) {
    if (!providerDiscoveryProviderIds) {
        return [...refs];
    }
    const scoped = new Set(providerDiscoveryProviderIds.map((id) => normalizeProviderId(id)));
    return refs.filter((ref) => scoped.has(normalizeProviderId(ref)));
}
export function listPreparedSyntheticAuthProviderRefs(providers) {
    return [
        ...new Set(providers.flatMap((provider) => typeof provider.resolveSyntheticAuth === "function"
            ? [provider.id, ...(provider.aliases ?? []), ...(provider.hookAliases ?? [])]
            : [])),
    ].toSorted((left, right) => left.localeCompare(right));
}
export function resolvePreparedSyntheticAuth(params) {
    const normalizedProvider = normalizeProviderId(params.provider);
    const providerPlugin = params.providers.find((candidate) => [candidate.id, ...(candidate.aliases ?? []), ...(candidate.hookAliases ?? [])].some((ref) => normalizeProviderId(ref) === normalizedProvider));
    return (providerPlugin?.resolveSyntheticAuth?.({
        config: params.config,
        provider: params.provider,
        providerConfig: Object.entries(params.config.models?.providers ?? {}).find(([providerId]) => normalizeProviderId(providerId) === normalizedProvider)?.[1],
    }) ?? undefined);
}
