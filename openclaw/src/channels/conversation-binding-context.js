import { resolveCommandConversationResolution, } from "./conversation-resolution.js";
/**
 * Resolves the canonical channel/account/conversation tuple used for conversation bindings.
 */
export function resolveConversationBindingContext(params) {
    const resolution = resolveCommandConversationResolution({
        ...params,
        // Binding keys must stay canonical; placement hints are only user-facing routing guidance.
        includePlacementHint: false,
    });
    if (!resolution) {
        return null;
    }
    return {
        channel: resolution.canonical.channel,
        accountId: resolution.canonical.accountId,
        conversationId: resolution.canonical.conversationId,
        ...(resolution.canonical.parentConversationId
            ? { parentConversationId: resolution.canonical.parentConversationId }
            : {}),
        ...(resolution.threadId ? { threadId: resolution.threadId } : {}),
    };
}
