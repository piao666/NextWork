import { readChannelSourceTurnId, readChannelSourceTurnSameThreadRequired, } from "../../../auto-reply/reply/source-turn-id.js";
import { isTrustedMessageActionTurnIngress, mintMessageActionTurnCapability, resolveMessageActionTurnCapabilityLifetime, } from "../../../gateway/message-action-turn-capability.js";
import { normalizeMessageChannel } from "../../../utils/message-channel-normalize.js";
/** Reconstructs a one-run action capability from host-only restart correlation. */
export function createRecoveryMessageActionTurnCapability(params) {
    const sourceTurnId = readChannelSourceTurnId(params);
    const sourceChannel = normalizeMessageChannel(params.messageProvider ?? params.messageChannel);
    if (params.messageActionTurnCapability ||
        !sourceTurnId ||
        !sourceChannel ||
        !isTrustedMessageActionTurnIngress(sourceChannel) ||
        !params.agentId ||
        !params.sessionKey ||
        !params.currentChannelId) {
        return undefined;
    }
    return mintMessageActionTurnCapability({
        agentId: params.agentId,
        runId: params.runId,
        sessionKey: params.sessionKey,
        sourceReplySessionKey: params.sessionKey,
        sessionId: params.sessionId,
        requesterAccountId: params.agentAccountId,
        requesterSenderId: params.senderId ?? undefined,
        requesterSenderName: params.senderName ?? undefined,
        requesterSenderUsername: params.senderUsername ?? undefined,
        requesterSenderE164: params.senderE164 ?? undefined,
        toolContext: {
            currentChannelId: params.currentChannelId,
            currentChatType: params.chatType,
            currentMessagingTarget: params.messageTo,
            currentChannelProvider: sourceChannel,
            currentThreadTs: params.currentThreadTs,
            currentSourceTurnId: sourceTurnId,
            replyToMode: params.replyToMode,
            hasRepliedRef: params.hasRepliedRef,
            sameChannelThreadRequired: readChannelSourceTurnSameThreadRequired(params),
        },
        ...resolveMessageActionTurnCapabilityLifetime(params.timeoutMs),
    });
}
