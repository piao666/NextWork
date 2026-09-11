// Resolves whether completed replies should send visibly or stay tool-only.
import { normalizeChatType } from "../../channels/chat-type.js";
import { deriveSessionChatTypeFromKey } from "../../sessions/session-chat-type-shared.js";
import { sessionDeliveryOrigin } from "../../utils/delivery-context.shared.js";
import { resolveSourceReplyDeliveryMode } from "./source-reply-delivery-mode.js";
function resolveCompletionChatType(params) {
    const explicit = normalizeChatType(params.requesterEntry?.chatType ?? sessionDeliveryOrigin(params.requesterEntry)?.chatType);
    if (explicit) {
        return explicit;
    }
    for (const key of [params.targetRequesterSessionKey, params.requesterSessionKey]) {
        const derived = deriveSessionChatTypeFromKey(key);
        if (derived !== "unknown") {
            return derived;
        }
    }
    return inferCompletionChatTypeFromTarget(params.directOrigin?.to ?? params.requesterSessionOrigin?.to);
}
export function completionRequiresMessageToolDelivery(params) {
    return (resolveSourceReplyDeliveryMode({
        cfg: params.cfg,
        ctx: {
            ChatType: resolveCompletionChatType(params),
        },
        messageToolAvailable: params.messageToolAvailable,
    }) === "message_tool_only");
}
/** Resolve transport authority for a durable, fixed-route agent completion. */
export function resolveDurableCompletionDeliveryMode(sourceReplyDeliveryMode) {
    // Message-tool-only blocks ambient model replies. A durable completion is an
    // explicit system send: the host fixes route/payload and withholds the message tool.
    return sourceReplyDeliveryMode === "message_tool_only" ? "host_owned" : "automatic";
}
export function shouldRouteCompletionThroughRequesterSession(sessionKey) {
    const chatType = deriveSessionChatTypeFromKey(sessionKey);
    return chatType === "group" || chatType === "channel";
}
function inferCompletionChatTypeFromTarget(to) {
    const normalized = to?.trim().toLowerCase();
    if (!normalized) {
        return "unknown";
    }
    if (normalized.startsWith("group:")) {
        return "group";
    }
    if (normalized.startsWith("channel:") || normalized.startsWith("thread:")) {
        return "channel";
    }
    if (normalized.startsWith("dm:") ||
        normalized.startsWith("direct:") ||
        normalized.startsWith("user:")) {
        return "direct";
    }
    return "unknown";
}
