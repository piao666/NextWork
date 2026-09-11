// Session-binding normalization creates stable channel/account/conversation keys
// and removes invalid self-parent relationships.
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { normalizeAccountId } from "../../routing/session-key.js";
/**
 * Normalizes conversation ids and drops self-referential parent ids.
 */
export function normalizeConversationTargetRef(ref) {
    const conversationId = normalizeOptionalString(ref.conversationId) ?? "";
    const parentConversationId = normalizeOptionalString(ref.parentConversationId);
    const { parentConversationId: _ignoredParentConversationId, ...rest } = ref;
    return {
        ...rest,
        conversationId,
        ...(parentConversationId && parentConversationId !== conversationId
            ? { parentConversationId }
            : {}),
    };
}
/**
 * Normalizes a full conversation reference for stable binding keys.
 */
export function normalizeConversationRef(ref) {
    const normalizedTarget = normalizeConversationTargetRef(ref);
    return {
        ...normalizedTarget,
        channel: normalizeLowercaseStringOrEmpty(ref.channel),
        accountId: normalizeAccountId(ref.accountId),
    };
}
/**
 * Builds the adapter registry key shared by channel/account scoped bindings.
 */
export function buildChannelAccountKey(params) {
    return `${normalizeLowercaseStringOrEmpty(params.channel)}:${normalizeAccountId(params.accountId)}`;
}
