import { buildAgentHookContextIdentityFields } from "../../plugins/hook-agent-context.js";
/** Builds the sparse hook context object passed to agent harness plugin hooks. */
export function buildAgentHookContext(params) {
    return {
        ...(params.runId ? { runId: params.runId } : {}),
        ...(params.trace ? { trace: params.trace } : {}),
        ...(params.jobId ? { jobId: params.jobId } : {}),
        ...(params.agentId ? { agentId: params.agentId } : {}),
        ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        ...(params.workspaceDir ? { workspaceDir: params.workspaceDir } : {}),
        ...(params.modelProviderId ? { modelProviderId: params.modelProviderId } : {}),
        ...(params.modelId ? { modelId: params.modelId } : {}),
        ...(params.messageProvider ? { messageProvider: params.messageProvider } : {}),
        ...(params.channel ? { channel: params.channel } : {}),
        ...(params.trigger ? { trigger: params.trigger } : {}),
        ...(params.channelId ? { channelId: params.channelId } : {}),
        ...(params.contextTokenBudget ? { contextTokenBudget: params.contextTokenBudget } : {}),
        ...(params.contextWindowSource ? { contextWindowSource: params.contextWindowSource } : {}),
        ...(params.contextWindowReferenceTokens
            ? { contextWindowReferenceTokens: params.contextWindowReferenceTokens }
            : {}),
        ...buildAgentHookContextIdentityFields({
            trigger: params.trigger,
            senderId: params.senderId,
            chatId: params.chatId,
            channelContext: params.channelContext,
        }),
    };
}
