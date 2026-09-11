export const PENDING_CHAT_SEND_DEDUPE_PREFIX = "pending-chat:";
export function pendingChatSendDedupeKey(runId) {
    return `${PENDING_CHAT_SEND_DEDUPE_PREFIX}${runId}`;
}
