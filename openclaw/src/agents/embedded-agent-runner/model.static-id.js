import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { createStaticProviderModelIdNormalizer, normalizeStaticProviderModelId, } from "../model-ref-shared.js";
function matchesStaticModelId(params, normalizeModelId) {
    const normalizedProvider = normalizeProviderId(params.provider);
    if (params.rowProvider && normalizeProviderId(params.rowProvider) !== normalizedProvider) {
        return false;
    }
    return (normalizeModelId(normalizedProvider, params.candidateId).trim().toLowerCase() ===
        normalizeModelId(normalizedProvider, params.modelId).trim().toLowerCase());
}
export function staticModelIdMatches(params) {
    return matchesStaticModelId(params, normalizeStaticProviderModelId);
}
/** Builds a matcher pinned to one prepared manifest-policy generation. */
export function createStaticModelIdMatcher(options = {}) {
    const normalizeModelId = createStaticProviderModelIdNormalizer(options);
    return (params) => matchesStaticModelId(params, normalizeModelId);
}
