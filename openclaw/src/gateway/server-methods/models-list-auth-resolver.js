import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { resolveAgentDir } from "../../agents/agent-scope.js";
import { resolveExternalCliAuthScopeFromConfig } from "../../agents/auth-profiles/external-cli-scope.js";
import { applyCliRuntimeModelAuthAvailability, createModelAuthAvailabilityResolver, } from "../../agents/model-auth-availability.js";
import { openAIModelCatalogRoutePolicy, resolveModelCatalogIdentityKey, } from "../../agents/openai-model-routes.js";
import { isManifestPluginAvailableForControlPlane } from "../../plugins/manifest-contract-eligibility.js";
function listEnabledSyntheticAuthProviderRefs(metadataSnapshot, config) {
    return metadataSnapshot.plugins
        .filter((plugin) => isManifestPluginAvailableForControlPlane({ snapshot: metadataSnapshot, plugin, config }))
        .flatMap((plugin) => plugin.syntheticAuthRefs ?? []);
}
export function createModelsListAuthResolver(params) {
    const agentDir = resolveAgentDir(params.cfg, params.agentId);
    return createModelAuthAvailabilityResolver({
        cfg: params.cfg,
        authStore: params.preparedAuthStore,
        agentDir,
        workspaceDir: params.workspaceDir,
        env: process.env,
        metadataSnapshot: params.metadataSnapshot,
        preparedRuntimeAuthModes: params.preparedRuntimeAuthModes,
        preparedRuntimeAuthMaterializations: params.preparedRuntimeAuthMaterializations,
        skipSetupProviderFallback: true,
        syntheticAuthProviderRefs: listEnabledSyntheticAuthProviderRefs(params.metadataSnapshot, params.cfg),
        externalCliProviderIds: resolveExternalCliAuthScopeFromConfig(params.cfg)?.providerIds ?? [],
        preparedRuntimeAuthStore: params.preparedAuthStore,
        routeResolverFactory: params.routeResolverFactory,
    });
}
export function createModelsListEntryEvaluator(params) {
    const pending = new Map();
    return (entry, routeVariants = [entry]) => {
        const identity = openAIModelCatalogRoutePolicy.resolveIdentity(entry);
        const cacheKey = resolveModelCatalogIdentityKey(entry);
        const cached = pending.get(cacheKey);
        if (cached) {
            return cached;
        }
        const next = Promise.resolve().then(() => {
            const evaluation = params.authResolver.evaluateModelAuth(entry.provider, {
                modelId: identity?.id ?? entry.id,
                ...(params.preferredProfileId ? { preferredProfileId: params.preferredProfileId } : {}),
                ...(params.lockedProfileId ? { lockedProfileId: params.lockedProfileId } : {}),
                observedRoutes: routeVariants.map((variant) => ({
                    api: variant.api,
                    baseUrl: variant.baseUrl,
                })),
            });
            const resolved = applyCliRuntimeModelAuthAvailability({
                authResolver: params.authResolver,
                evaluation,
                cfg: params.cfg,
                agentId: params.agentId,
                metadataSnapshot: params.metadataSnapshot,
                provider: entry.provider,
                modelId: entry.id,
            });
            const provider = normalizeProviderId(entry.provider);
            // Stored credentials prove presence, not acceptance. Apply the live rejection only to the
            // profile discovery tested; widening it would hide routes backed by another valid profile.
            return params.providerOutcomes?.some((outcome) => outcome.status === "auth-rejected" &&
                outcome.rejectionScope !== "catalog" &&
                normalizeProviderId(outcome.provider) === provider &&
                (outcome.profileId === undefined || outcome.profileId === resolved.selectedProfileId))
                ? {
                    ...resolved,
                    availability: false,
                    unavailableReason: "auth-failed",
                    unavailableUntil: undefined,
                }
                : resolved;
        });
        pending.set(cacheKey, next);
        return next;
    };
}
