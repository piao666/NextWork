import { resolveProviderTextTransforms } from "../../plugins/provider-runtime.js";
import { wrapStreamFnTextTransforms } from "../plugin-text-transforms.js";
import { applyExtraParamsToAgent } from "./extra-params.js";
import { resolveEmbeddedAgentApiKey, resolveEmbeddedAgentBaseStreamFn, resolveEmbeddedAgentStreamFn, } from "./stream-resolution.js";
import { mapThinkingLevelForProvider } from "./utils.js";
export async function prepareCompactionSessionAgent(params) {
    const authStorage = params.authStorage &&
        typeof params.authStorage === "object" &&
        "getApiKey" in params.authStorage &&
        typeof params.authStorage.getApiKey === "function"
        ? params.authStorage
        : undefined;
    const transportApiKey = authStorage
        ? await resolveEmbeddedAgentApiKey({
            provider: params.effectiveModel.provider,
            resolvedApiKey: params.resolvedApiKey,
            authStorage,
        })
        : params.resolvedApiKey;
    params.session.agent.streamFn = resolveEmbeddedAgentStreamFn({
        llmRuntime: params.llmRuntime,
        currentStreamFn: resolveEmbeddedAgentBaseStreamFn({ session: params.session }),
        providerStreamFn: params.providerStreamFn,
        sessionId: params.sessionId,
        signal: params.signal,
        model: params.effectiveModel,
        resolvedApiKey: params.resolvedApiKey,
        transportAuthAvailable: Boolean(transportApiKey?.trim()),
        authProfileId: params.runtimePlan?.auth.forwardedAuthProfileId,
        authStorage: params.authStorage,
    });
    const providerTextTransforms = resolveProviderTextTransforms({
        provider: params.provider,
        config: params.config,
        workspaceDir: params.effectiveWorkspace,
    });
    if (providerTextTransforms) {
        params.session.agent.streamFn = wrapStreamFnTextTransforms({
            streamFn: params.session.agent.streamFn,
            input: providerTextTransforms.input,
            output: providerTextTransforms.output,
            transformSystemPrompt: false,
        });
    }
    const providerThinkingLevel = mapThinkingLevelForProvider(params.thinkLevel);
    const preparedRuntimeExtraParams = params.runtimePlan?.transport.resolveExtraParams({
        thinkingLevel: providerThinkingLevel,
        agentId: params.sessionAgentId,
        workspaceDir: params.effectiveWorkspace,
        model: params.effectiveModel,
    });
    const extraParams = applyExtraParamsToAgent(params.session.agent, params.config, params.provider, params.modelId, undefined, providerThinkingLevel, params.sessionAgentId, params.effectiveWorkspace, params.effectiveModel, params.agentDir, undefined, {
        ...(preparedRuntimeExtraParams ? { preparedExtraParams: preparedRuntimeExtraParams } : {}),
        nativeWebSearchPolicyContext: {
            // Summaries have no tool loop; provider-hosted tools must not inherit
            // the originating conversation's broader web-search authority.
            sessionKey: params.sessionKey,
            webSearchEnabled: false,
            runtimeToolAllowlist: [],
            sandboxToolPolicy: params.sandboxToolPolicy,
            messageProvider: params.messageProvider,
            agentAccountId: params.agentAccountId,
            groupId: params.groupId,
            groupChannel: params.groupChannel,
            groupSpace: params.groupSpace,
            spawnedBy: params.spawnedBy,
            senderId: params.senderId,
            senderName: params.senderName,
            senderUsername: params.senderUsername,
            senderE164: params.senderE164,
        },
    });
    return { ...extraParams, transportApiKey };
}
