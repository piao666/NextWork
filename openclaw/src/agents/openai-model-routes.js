/** Cold adapter for provider-owned OpenAI model route facts. */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { resolveMergedModelProviderConfig } from "../config/model-provider-config.js";
import { createProviderModelRoutesResolver } from "../plugins/provider-model-routes.js";
import { splitTrailingAuthProfile } from "./model-ref-profile.js";
import { selectProviderModelRouteAuth } from "./provider-model-route-auth.js";
import { createProviderModelCatalogRoutePolicy } from "./provider-model-route.js";
const OPENAI_PROVIDER_ID = "openai";
export function createOpenAIModelRoutesResolver(params) {
    const resolveRoutes = createProviderModelRoutesResolver({
        provider: OPENAI_PROVIDER_ID,
        config: params.config,
        env: params.env,
        requestTransportOverrides: params.requestTransportOverrides,
    });
    return (observed) => resolveRoutes({
        modelId: observed.modelId ? splitTrailingAuthProfile(observed.modelId).model : undefined,
        observedRoutes: observed.observedRoutes ??
            (observed.api != null || (observed.baseUrl !== undefined && observed.baseUrl !== null)
                ? [
                    {
                        api: observed.api,
                        baseUrl: observed.baseUrl,
                    },
                ]
                : undefined),
    });
}
/** Returns the authored OpenAI provider auth mode, if one exists. */
export function resolveConfiguredOpenAIAuthMode(config) {
    return resolveMergedModelProviderConfig(config, OPENAI_PROVIDER_ID)?.auth;
}
export function selectOpenAIModelRouteAuth(params) {
    return selectProviderModelRouteAuth({ provider: OPENAI_PROVIDER_ID, ...params });
}
export const openAIModelCatalogRoutePolicy = createProviderModelCatalogRoutePolicy(OPENAI_PROVIDER_ID);
/** Canonical catalog identity key: route-policy identity, else normalized provider/id. */
export function resolveModelCatalogIdentityKey(entry) {
    return (openAIModelCatalogRoutePolicy.resolveIdentity(entry)?.key ??
        `${normalizeProviderId(entry.provider)}/${entry.id}`);
}
/** Resolves provider-owned OpenAI route state without loading the full provider runtime. */
export function resolveOpenAIModelRoutes(params) {
    if (normalizeProviderId(params.provider ?? "") !== OPENAI_PROVIDER_ID) {
        return null;
    }
    return createOpenAIModelRoutesResolver({
        config: params.config,
        env: params.env,
        requestTransportOverrides: params.requestTransportOverrides,
    })({
        modelId: params.modelId,
        api: params.api,
        baseUrl: params.baseUrl,
    });
}
