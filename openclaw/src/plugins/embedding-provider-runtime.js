import { resolveConfiguredGenericEmbeddingProviderId } from "./embedding-provider-config.js";
import { getRuntimeEmbeddingProviderAdapter, listRuntimeEmbeddingProviderAdapters, resolveRuntimeEmbeddingProviderLookupIds, } from "./embedding-provider-runtime-shared.js";
import { getRegisteredEmbeddingProvider, listRegisteredEmbeddingProviders, } from "./embedding-providers.js";
/** Lists embedding provider adapters registered directly with the process registry. */
function listRegisteredEmbeddingProviderAdapters() {
    return listRegisteredEmbeddingProviders().map((entry) => entry.adapter);
}
/** Lists embedding providers from registered adapters and plugin capabilities. */
export function listEmbeddingProviders(cfg) {
    return listRuntimeEmbeddingProviderAdapters({
        key: "embeddingProviders",
        cfg,
        registered: listRegisteredEmbeddingProviderAdapters(),
    });
}
function resolveConfiguredEmbeddingProviderId(providerId, cfg) {
    return resolveConfiguredGenericEmbeddingProviderId(providerId, cfg);
}
function resolveEmbeddingProviderLookupIds(id, cfg) {
    return resolveRuntimeEmbeddingProviderLookupIds({
        id,
        cfg,
        resolveConfiguredProviderId: resolveConfiguredEmbeddingProviderId,
    });
}
/** Resolves one embedding provider adapter by id, including configured API aliases. */
export function getEmbeddingProvider(id, cfg) {
    return getRuntimeEmbeddingProviderAdapter({
        key: "embeddingProviders",
        cfg,
        lookupIds: resolveEmbeddingProviderLookupIds(id, cfg),
        getRegisteredProvider: getRegisteredEmbeddingProvider,
    });
}
