import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { isSilentReplyPayloadText, SILENT_REPLY_TOKEN } from "../../auto-reply/tokens.js";
import { hasReplyPayloadContent } from "../../interactive/payload.js";
import { resolveProviderRuntimePluginHandle, } from "../../plugins/provider-hook-runtime.js";
import { resolveProviderFollowupFallbackRoute, resolveProviderSystemPromptContribution, resolveProviderTextTransforms, transformProviderSystemPrompt, } from "../../plugins/provider-runtime.js";
import { resolvePreparedExtraParams } from "../embedded-agent-runner/extra-params.js";
import { classifyEmbeddedAgentRunResultForModelFallback } from "../embedded-agent-runner/result-fallback-classifier.js";
import { logProviderToolSchemaDiagnostics, normalizeProviderToolSchemas, } from "../embedded-agent-runner/tool-schema-runtime.js";
import { resolveTranscriptPolicy } from "../transcript-policy.js";
import { buildAgentRuntimeAuthPlan } from "./auth.js";
function formatResolvedRef(params) {
    return `${params.provider}/${params.modelId}`;
}
function asOpenClawConfig(value) {
    return asOptionalRecord(value);
}
function asProviderRuntimeModel(value) {
    return value !== undefined ? value : undefined;
}
function resolvePreparedMetadataSnapshot(params) {
    return params.metadataSnapshot;
}
function resolvePreparedProviderRuntimeHandle(params) {
    if (params.providerRuntimeHandle?.prepared === true &&
        params.providerRuntimeHandle.provider === params.provider &&
        params.providerRuntimeHandle.modelId === params.modelId &&
        params.providerRuntimeHandle.workspaceDir === params.workspaceDir) {
        return params.providerRuntimeHandle;
    }
    const metadataSnapshot = resolvePreparedMetadataSnapshot(params);
    return {
        ...resolveProviderRuntimePluginHandle({
            provider: params.provider,
            modelId: params.modelId,
            config: asOpenClawConfig(params.config),
            workspaceDir: params.workspaceDir,
            env: process.env,
            ...(metadataSnapshot ? { pluginMetadataSnapshot: metadataSnapshot } : {}),
        }),
        modelId: params.modelId,
        prepared: true,
    };
}
/** Build delivery-specific runtime decisions for one provider/model. */
export function buildAgentRuntimeDeliveryPlan(params) {
    const config = asOpenClawConfig(params.config);
    const providerRuntimeHandle = resolvePreparedProviderRuntimeHandle(params);
    return {
        isSilentPayload(payload) {
            return (isSilentReplyPayloadText(payload.text, SILENT_REPLY_TOKEN) &&
                !hasReplyPayloadContent({ ...payload, text: undefined }, { trimText: true }));
        },
        resolveFollowupRoute(routeParams) {
            return resolveProviderFollowupFallbackRoute({
                provider: params.provider,
                config,
                workspaceDir: params.workspaceDir,
                runtimeHandle: providerRuntimeHandle,
                context: {
                    config,
                    agentDir: params.agentDir,
                    workspaceDir: params.workspaceDir,
                    provider: params.provider,
                    modelId: params.modelId,
                    payload: routeParams.payload,
                    originatingChannel: routeParams.originatingChannel,
                    originatingTo: routeParams.originatingTo,
                    originRoutable: routeParams.originRoutable,
                    dispatcherAvailable: routeParams.dispatcherAvailable,
                },
            });
        },
    };
}
/** Build run-outcome classification hooks for model fallback decisions. */
function buildAgentRuntimeOutcomePlan() {
    return {
        classifyRunResult: classifyEmbeddedAgentRunResultForModelFallback,
    };
}
/** Build the complete runtime plan for an embedded agent attempt. */
export function buildAgentRuntimePlan(params) {
    const config = asOpenClawConfig(params.config);
    const model = asProviderRuntimeModel(params.model);
    const modelApi = params.modelApi ?? params.model?.api ?? undefined;
    const transport = params.resolvedTransport;
    const toolPlanningMetadataSnapshot = resolvePreparedMetadataSnapshot(params);
    const preparedPlanning = toolPlanningMetadataSnapshot
        ? { metadataSnapshot: toolPlanningMetadataSnapshot }
        : undefined;
    const providerRuntimeHandleForPlugins = resolvePreparedProviderRuntimeHandle(params);
    const auth = params.preparedAuthPlan ??
        buildAgentRuntimeAuthPlan({
            provider: params.provider,
            modelId: params.modelId,
            authProfileProvider: params.authProfileProvider,
            authProfileMode: params.authProfileMode,
            sessionAuthProfileId: params.sessionAuthProfileId,
            sessionAuthProfileSource: params.sessionAuthProfileSource,
            sessionAuthProfileCandidateIds: params.sessionAuthProfileCandidateIds,
            modelRoute: params.modelRoute,
            config,
            workspaceDir: params.workspaceDir,
            metadataSnapshot: toolPlanningMetadataSnapshot,
            harnessId: params.harnessId,
            harnessRuntime: params.harnessRuntime,
            allowHarnessAuthProfileForwarding: params.allowHarnessAuthProfileForwarding,
        });
    const resolvedRef = {
        provider: params.provider,
        modelId: params.modelId,
        ...(modelApi ? { modelApi } : {}),
        ...(params.harnessId ? { harnessId: params.harnessId } : {}),
        ...(transport ? { transport } : {}),
    };
    const toolContext = {
        provider: params.provider,
        config,
        workspaceDir: params.workspaceDir,
        env: process.env,
        runtimeHandle: providerRuntimeHandleForPlugins,
        modelId: params.modelId,
        modelApi,
        model,
    };
    const resolveToolContext = (overrides) => ({
        ...toolContext,
        ...(overrides?.workspaceDir !== undefined ? { workspaceDir: overrides.workspaceDir } : {}),
        ...(overrides?.modelApi !== undefined ? { modelApi: overrides.modelApi } : {}),
        ...(overrides?.model !== undefined ? { model: asProviderRuntimeModel(overrides.model) } : {}),
    });
    const resolveTranscriptRuntimePolicy = (overrides) => resolveTranscriptPolicy({
        provider: params.provider,
        modelId: params.modelId,
        config,
        workspaceDir: overrides?.workspaceDir ?? params.workspaceDir,
        env: process.env,
        runtimeHandle: providerRuntimeHandleForPlugins,
        modelApi: overrides?.modelApi ?? modelApi,
        model: asProviderRuntimeModel(overrides?.model) ?? model,
    });
    const resolveTransportExtraParams = (overrides = {}) => resolvePreparedExtraParams({
        cfg: config,
        provider: params.provider,
        modelId: params.modelId,
        agentDir: params.agentDir,
        workspaceDir: overrides.workspaceDir ?? params.workspaceDir,
        extraParamsOverride: overrides.extraParamsOverride ?? params.extraParamsOverride,
        thinkingLevel: overrides.thinkingLevel ?? params.thinkingLevel,
        agentId: overrides.agentId ?? params.agentId,
        model: asProviderRuntimeModel(overrides.model) ?? model,
        resolvedTransport: overrides.resolvedTransport ?? transport,
        providerRuntimeHandle: providerRuntimeHandleForPlugins,
    });
    let memoizedTranscriptPolicy;
    let memoizedTransportExtraParams;
    const resolveDefaultTranscriptPolicy = () => {
        // Default getters are memoized, while override resolvers remain fresh for
        // callers that intentionally vary workspace/model details.
        memoizedTranscriptPolicy ??= resolveTranscriptRuntimePolicy();
        return memoizedTranscriptPolicy;
    };
    const resolveDefaultTransportExtraParams = () => {
        memoizedTransportExtraParams ??= resolveTransportExtraParams();
        return memoizedTransportExtraParams;
    };
    const providerTextTransforms = resolveProviderTextTransforms({
        provider: params.provider,
        config,
        workspaceDir: params.workspaceDir,
        env: process.env,
        runtimeHandle: providerRuntimeHandleForPlugins,
    });
    return {
        resolvedRef,
        providerRuntimeHandle: providerRuntimeHandleForPlugins,
        auth,
        prompt: {
            provider: params.provider,
            modelId: params.modelId,
            textTransforms: providerTextTransforms,
            resolveSystemPromptContribution(context) {
                return resolveProviderSystemPromptContribution({
                    provider: params.provider,
                    config,
                    workspaceDir: context.workspaceDir ?? params.workspaceDir,
                    runtimeHandle: providerRuntimeHandleForPlugins,
                    context: {
                        ...context,
                        config: asOpenClawConfig(context.config),
                    },
                });
            },
            transformSystemPrompt(context) {
                return transformProviderSystemPrompt({
                    provider: params.provider,
                    config,
                    workspaceDir: context.workspaceDir ?? params.workspaceDir,
                    runtimeHandle: providerRuntimeHandleForPlugins,
                    context: {
                        ...context,
                        config: asOpenClawConfig(context.config),
                    },
                });
            },
        },
        tools: {
            preparedPlanning,
            normalize(tools, overrides) {
                return normalizeProviderToolSchemas({
                    ...resolveToolContext(overrides),
                    tools,
                });
            },
            logDiagnostics(tools, overrides) {
                logProviderToolSchemaDiagnostics({
                    ...resolveToolContext(overrides),
                    tools,
                });
            },
        },
        transcript: {
            get policy() {
                return resolveDefaultTranscriptPolicy();
            },
            resolvePolicy: resolveTranscriptRuntimePolicy,
        },
        delivery: buildAgentRuntimeDeliveryPlan({
            ...params,
            providerRuntimeHandle: providerRuntimeHandleForPlugins,
        }),
        outcome: buildAgentRuntimeOutcomePlan(),
        transport: {
            get extraParams() {
                return resolveDefaultTransportExtraParams();
            },
            resolveExtraParams: resolveTransportExtraParams,
        },
        observability: {
            resolvedRef: formatResolvedRef({
                provider: params.provider,
                modelId: params.modelId,
            }),
            provider: params.provider,
            modelId: params.modelId,
            ...(modelApi ? { modelApi } : {}),
            ...(params.harnessId ? { harnessId: params.harnessId } : {}),
            ...(auth.forwardedAuthProfileId ? { authProfileId: auth.forwardedAuthProfileId } : {}),
            ...(transport ? { transport } : {}),
        },
    };
}
