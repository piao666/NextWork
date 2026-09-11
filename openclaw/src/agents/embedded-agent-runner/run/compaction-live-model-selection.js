import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
export function resolveCompactionLiveModelSelection(params) {
    const { current, requested } = params;
    if (!requested) {
        return current;
    }
    if (requested.authProfileId) {
        return {
            provider: requested.provider,
            model: requested.model,
            authProfileId: requested.authProfileId,
            authProfileIdSource: requested.authProfileIdSource ?? "auto",
        };
    }
    if (normalizeProviderId(requested.provider) === normalizeProviderId(current.provider)) {
        return { ...current, provider: requested.provider, model: requested.model };
    }
    return {
        provider: requested.provider,
        model: requested.model,
        authProfileIdSource: "auto",
    };
}
