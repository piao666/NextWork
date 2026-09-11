import { resolveProviderAuthProfileId } from "../../../plugins/provider-runtime.js";
import { resolveExternalCliAuthOverlayScopeFromSelection } from "../../auth-profiles/external-cli-auth-selection.js";
import { ensureAuthProfileStore, ensureAuthProfileStoreWithoutExternalProfiles, } from "../../model-auth.js";
import { OPENAI_PROVIDER_ID } from "../../openai-routing.js";
import { createPreparedRuntimeModelMaterializer, providerUsesCredentialScopedModelMetadata, } from "../../runtime-plan/credential-scoped-model.js";
import { prepareAgentRuntimeAuth, } from "../../runtime-plan/prepare-auth.js";
import { resolveModelAsync } from "../model.js";
function loadEmbeddedRunAuthProfileStore(params) {
    // Provider pins own ambient overlays at this loader seam. Genuinely stored profiles and
    // explicit bindings remain available for the cross-class contracts in prepare-auth.test.ts.
    return ensureAuthProfileStore(params.agentDir, {
        config: params.config,
        externalCliProviderIds: params.externalCliProviderIds,
        allowKeychainPrompt: false,
    });
}
// Test-only seam access mirrors external-auth.ts; the config-threading regression
// must stay provable without composing a full embedded runner.
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.embeddedRunAuthPlanTestApi")] =
        { loadEmbeddedRunAuthProfileStore };
}
export async function prepareEmbeddedRunAuthPlan(params) {
    const runParams = params.runParams;
    const usesOpenAIAuthRouting = params.provider === OPENAI_PROVIDER_ID;
    const initialHarness = params.getAgentHarness();
    const initialPluginHarnessOwnsTransport = initialHarness.id !== "openclaw";
    const openClawNativeCodexResponsesNeedsAuthBootstrap = !initialPluginHarnessOwnsTransport &&
        usesOpenAIAuthRouting &&
        params.getEffectiveModel().api === "openai-chatgpt-responses";
    let externalCliAuthScope = initialPluginHarnessOwnsTransport
        ? { ignoreAutoPreferredProfile: false }
        : openClawNativeCodexResponsesNeedsAuthBootstrap
            ? {
                providerIds: [OPENAI_PROVIDER_ID],
                ignoreAutoPreferredProfile: false,
            }
            : resolveExternalCliAuthOverlayScopeFromSelection({
                provider: params.provider,
                cfg: runParams.config,
                agentId: runParams.agentId,
                modelId: params.modelId,
                workspaceDir: params.workspaceDir,
                userPinnedAuthProfileId: runParams.authProfileIdSource === "user" ? runParams.authProfileId : undefined,
            });
    let noExternalAuthStore;
    if (!initialPluginHarnessOwnsTransport && !externalCliAuthScope.providerIds) {
        noExternalAuthStore = ensureAuthProfileStoreWithoutExternalProfiles(params.agentDir, {
            allowKeychainPrompt: false,
        });
        externalCliAuthScope = resolveExternalCliAuthOverlayScopeFromSelection({
            provider: params.provider,
            cfg: runParams.config,
            agentId: runParams.agentId,
            modelId: params.modelId,
            workspaceDir: params.workspaceDir,
            store: noExternalAuthStore,
            userPinnedAuthProfileId: runParams.authProfileIdSource === "user" ? runParams.authProfileId : undefined,
        });
    }
    params.markStage?.("scope");
    const attemptAuthProfileStore = usesOpenAIAuthRouting
        ? loadEmbeddedRunAuthProfileStore({
            agentDir: params.agentDir,
            config: runParams.config,
            externalCliProviderIds: [OPENAI_PROVIDER_ID],
        })
        : initialPluginHarnessOwnsTransport
            ? ensureAuthProfileStoreWithoutExternalProfiles(params.agentDir, {
                allowKeychainPrompt: false,
            })
            : externalCliAuthScope.providerIds
                ? loadEmbeddedRunAuthProfileStore({
                    agentDir: params.agentDir,
                    config: runParams.config,
                    externalCliProviderIds: externalCliAuthScope.providerIds,
                })
                : (noExternalAuthStore ??
                    ensureAuthProfileStoreWithoutExternalProfiles(params.agentDir, {
                        allowKeychainPrompt: false,
                    }));
    params.markStage?.("store");
    const requestedProfileId = runParams.authProfileId?.trim() || undefined;
    const lockedProfileId = runParams.authProfileIdSource === "user" ? requestedProfileId : undefined;
    const preferredProfileId = externalCliAuthScope.ignoreAutoPreferredProfile && !lockedProfileId
        ? undefined
        : requestedProfileId;
    const createAuthPreparation = () => {
        const harness = params.getAgentHarness();
        return prepareAgentRuntimeAuth({
            provider: params.provider,
            modelId: params.modelId,
            modelApi: params.model.api,
            modelBaseUrl: params.model.baseUrl,
            requestTransportOverrides: params.requestStreamTransportOverrides,
            config: runParams.config,
            env: process.env,
            agentDir: params.agentDir,
            workspaceDir: params.workspaceDir,
            metadataSnapshot: params.preparedModelRuntime?.metadataSnapshot,
            authProfileStore: attemptAuthProfileStore,
            sessionAuthProfileId: preferredProfileId,
            sessionAuthProfileSource: runParams.authProfileIdSource,
            harnessId: harness.id,
            harnessRuntime: harness.id,
            harnessAuthBootstrap: harness.authBootstrap,
            allowHarnessAuthProfileForwarding: true,
            allowTransientCooldownProbe: runParams.allowTransientCooldownProbe === true,
            resolveProviderPreferredProfileId: (context) => resolveProviderAuthProfileId({
                provider: params.provider,
                config: runParams.config,
                workspaceDir: params.workspaceDir,
                env: process.env,
                context,
            }),
        });
    };
    const providerUsesProfileScopedModelMetadata = providerUsesCredentialScopedModelMetadata({
        provider: params.provider,
        modelId: params.modelId,
        config: runParams.config,
        agentDir: params.agentDir,
        workspaceDir: params.workspaceDir,
    });
    const { materialize: materializeAuthPlan, materializeUncached: materializeAuthPlanUncached } = createPreparedRuntimeModelMaterializer({
        provider: params.provider,
        modelId: params.modelId,
        config: runParams.config,
        getModel: params.getRuntimeModel,
        nativeModelOwned: params.nativeModelOwned,
        requestedProfileId: runParams.authProfileId,
        providerUsesProfileScopedModelMetadata,
        resolveModel: ({ config, authProfileId, authProfileMode }) => resolveModelAsync(params.provider, params.modelId, params.agentDir, config, {
            authStorage: params.authStorage,
            modelRegistry: params.modelRegistry,
            skipAgentDiscovery: true,
            allowBundledStaticCatalogFallback: true,
            preferBundledStaticCatalogTransport: true,
            preparedModelRuntime: params.preparedModelRuntime,
            workspaceDir: params.workspaceDir,
            authProfileId,
            authProfileMode,
        }),
    });
    let resolvedAuthPreparation = createAuthPreparation();
    let preparedAuthAttempts = resolvedAuthPreparation.attempts;
    let activePreparedAuthPlan = resolvedAuthPreparation.plan;
    params.applyResolvedRuntimeModel(await materializeAuthPlan(activePreparedAuthPlan));
    params.markStage?.("prepare-plan");
    const finalizedHarness = params.selectHarnessForPreparedAttempts(params.getEffectiveModel(), preparedAuthAttempts);
    if (finalizedHarness.id !== params.getAgentHarness().id) {
        params.setAgentHarness(finalizedHarness);
        resolvedAuthPreparation = createAuthPreparation();
        preparedAuthAttempts = resolvedAuthPreparation.attempts;
        activePreparedAuthPlan = resolvedAuthPreparation.plan;
        params.applyResolvedRuntimeModel(await materializeAuthPlan(activePreparedAuthPlan));
        const confirmedHarness = params.selectHarnessForPreparedAttempts(params.getEffectiveModel(), preparedAuthAttempts);
        if (confirmedHarness.id !== params.getAgentHarness().id) {
            throw new Error(`Prepared auth route did not converge on one agent harness for ${params.provider}/${params.modelId}.`);
        }
    }
    params.markStage?.("harness");
    return {
        usesOpenAIAuthRouting,
        attemptAuthProfileStore,
        lockedProfileId,
        preferredProfileId,
        providerUsesProfileScopedModelMetadata,
        materializeAuthPlan,
        materializeAuthPlanUncached,
        preparedAuthAttempts,
        activePreparedAuthPlan,
    };
}
