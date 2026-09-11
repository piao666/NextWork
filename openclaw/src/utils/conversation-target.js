import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { normalizeMessageChannel } from "./message-channel.js";
function normalizeConversationId(value) {
    return typeof value === "number" && Number.isFinite(value)
        ? String(Math.trunc(value))
        : typeof value === "string"
            ? normalizeOptionalString(value)
            : undefined;
}
export function normalizeConversationTargetParams(params) {
    const channel = typeof params.channel === "string"
        ? (normalizeMessageChannel(params.channel) ?? params.channel.trim())
        : undefined;
    const conversationId = normalizeConversationId(params.conversationId);
    const parentConversationId = normalizeConversationId(params.parentConversationId);
    return { channel, conversationId, parentConversationId };
}
