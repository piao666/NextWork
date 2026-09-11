import { shouldPreferProviderRuntimeResolvedModel } from "../../plugins/provider-runtime.js";
import { resolveProviderModelMaterializationAuthMode, resolveProviderModelRouteAuthRequirement, } from "../provider-model-route-auth.js";
import { materializePreparedRuntimeModel } from "./materialize-model.js";
import { agentRuntimeAuthPlanMatchesTarget, } from "./prepare-auth.js";
export function providerUsesCredentialScopedModelMetadata(params) {
    return shouldPreferProviderRuntimeResolvedModel({
        provider: params.provider,
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env ?? process.env,
        context: {
            config: params.config,
            agentDir: params.agentDir,
            workspaceDir: params.workspaceDir,
            provider: params.provider,
            modelId: params.modelId,
        },
    });
}
/** Reuses forwarded model auth only when the prepared plan owns the exact target. */
export function resolveReusableRuntimeModelAuth(params) {
    const plan = params.plan &&
        agentRuntimeAuthPlanMatchesTarget(params.plan, {
            provider: params.provider,
            modelId: params.modelId,
        })
        ? params.plan
        : undefined;
    const authProfileId = params.authProfileId ?? plan?.forwardedAuthProfileId;
    const authProfileMode = resolveProviderModelMaterializationAuthMode(plan?.selectedAuthMode);
    const modelAuth = authProfileId !== undefined
        ? { authProfileId }
        : authProfileMode !== undefined
            ? { authProfileMode }
            : undefined;
    return { plan, authProfileId, modelAuth };
}
/** Direct auth after a profile attempt must drop credential-scoped model metadata. */
export function shouldForceDirectAuthFallbackModelResolve(params) {
    return params.attempt.kind === "direct" && params.priorProfileAttempted;
}
/** Re-resolves when the selected profile or direct credential can change provider metadata. */
function shouldForceCredentialScopedModelResolve(plan, requestedProfileId, providerUsesProfileScopedModelMetadata = false) {
    return Boolean(plan.forwardedAuthProfileId ||
        requestedProfileId ||
        (providerUsesProfileScopedModelMetadata && plan.selectedAuthMode));
}
/** Re-resolves metadata whenever the prepared credential can change provider limits. */
function shouldMaterializeAuthPlanModel(plan, requestedProfileId, providerUsesProfileScopedModelMetadata = false) {
    return Boolean(plan.modelRoute ||
        shouldForceCredentialScopedModelResolve(plan, requestedProfileId, providerUsesProfileScopedModelMetadata));
}
export function resolveCredentialScopedAuthAttemptModelDecision(params) {
    const forceResolve = shouldForceDirectAuthFallbackModelResolve(params);
    const shouldMaterialize = shouldMaterializeAuthPlanModel(params.attempt.plan, params.requestedProfileId, params.providerUsesProfileScopedModelMetadata) || forceResolve;
    return {
        forceResolve,
        shouldMaterialize,
        authRequirement: params.attempt.plan.modelRoute?.authRequirement ??
            (shouldMaterialize && params.providerUsesProfileScopedModelMetadata
                ? resolveProviderModelRouteAuthRequirement(params.attempt.plan.selectedAuthMode)
                : undefined),
    };
}
export function hasPreparedAuthAttemptModelMetadata(params) {
    return params.attempts.some((attempt) => (params.providerUsesProfileScopedModelMetadata &&
        (attempt.kind === "profile" || Boolean(attempt.plan.forwardedAuthProfileId))) ||
        Boolean(attempt.plan.modelRoute) ||
        attempt.allowAuthProfileFallback !== undefined);
}
export function createPreparedRuntimeModelMaterializer(params) {
    const materializedRouteModels = new WeakMap();
    const materializeUncached = async (plan, forceResolve = false) => {
        const model = params.getModel();
        // Native harness sessions own their model tuple. Route preparation may
        // attest auth/transport, but must not rediscover or replace that model.
        if (params.nativeModelOwned) {
            return model;
        }
        return ((await materializePreparedRuntimeModel({
            plan,
            provider: params.provider,
            modelId: params.modelId,
            config: params.config,
            model,
            // Credential-scoped providers must replace metadata whenever the
            // prepared profile or direct auth source changes.
            forceResolve: forceResolve ||
                shouldForceCredentialScopedModelResolve(plan, params.requestedProfileId, params.providerUsesProfileScopedModelMetadata),
            resolveModel: (request) => params.resolveModel(request),
        })) ?? model);
    };
    const materialize = (plan) => {
        if (!plan.modelRoute) {
            return materializeUncached(plan);
        }
        const cached = materializedRouteModels.get(plan);
        if (cached) {
            return cached;
        }
        // Prepared plans are immutable within one run. Carry their exact model
        // tuple into auth initialization instead of repeating provider discovery.
        const materialized = materializeUncached(plan);
        materializedRouteModels.set(plan, materialized);
        return materialized;
    };
    return { materialize, materializeUncached };
}
