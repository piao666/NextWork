/**
 * Classifies transcript messages that contain real user-visible conversation
 * for compaction and history pruning.
 */
import { stripHeartbeatToken } from "../auto-reply/heartbeat.js";
import { isSilentReplyText } from "../auto-reply/tokens.js";
const TOOL_RESULT_REAL_CONVERSATION_LOOKBACK = 20;
const NON_CONVERSATION_BLOCK_TYPES = new Set([
    "toolCall",
    "toolUse",
    "functionCall",
    "thinking",
    "reasoning",
]);
function hasMeaningfulText(text) {
    const trimmed = text.trim();
    if (!trimmed || isSilentReplyText(trimmed)) {
        return false;
    }
    const heartbeat = stripHeartbeatToken(trimmed, { mode: "message" });
    return !heartbeat.didStrip || heartbeat.text.trim().length > 0;
}
function isSummaryRole(role) {
    return role === "branchSummary" || role === "compactionSummary";
}
/** Returns whether a message has content worth preserving as conversation. */
export function hasMeaningfulConversationContent(message) {
    if ("excludeFromContext" in message && message.excludeFromContext === true) {
        return false;
    }
    if (message.role === "custom") {
        const custom = message;
        return custom.display !== false && hasMeaningfulMessageContent(custom.content);
    }
    if (message.role === "bashExecution") {
        const bash = message;
        const command = typeof bash.command === "string" ? bash.command : "";
        const output = typeof bash.output === "string" ? bash.output : "";
        return hasMeaningfulText(`${command}\n${output}`);
    }
    if (isSummaryRole(message.role)) {
        const summary = message.summary;
        return typeof summary === "string" && hasMeaningfulText(summary);
    }
    const content = message.content;
    return hasMeaningfulMessageContent(content);
}
function hasMeaningfulMessageContent(content) {
    if (typeof content === "string") {
        return hasMeaningfulText(content);
    }
    if (!Array.isArray(content)) {
        return false;
    }
    let sawMeaningfulNonTextBlock = false;
    for (const block of content) {
        if (!block || typeof block !== "object") {
            continue;
        }
        const { type, text } = block;
        if (type === "text") {
            if (typeof text === "string" && hasMeaningfulText(text)) {
                return true;
            }
        }
        else if (typeof type !== "string" || !NON_CONVERSATION_BLOCK_TYPES.has(type)) {
            // Tool-call metadata and internal reasoning blocks do not make a
            // heartbeat-only transcript count as real conversation.
            sawMeaningfulNonTextBlock = true;
        }
    }
    return sawMeaningfulNonTextBlock;
}
function isToolResultConversationAnchor(message) {
    const role = message.role;
    return ((role === "user" || role === "custom" || role === "bashExecution" || isSummaryRole(role)) &&
        hasMeaningfulConversationContent(message));
}
/** Returns whether a transcript message should count as real conversation. */
export function isRealConversationMessage(message, messages, index) {
    if (message.role === "user" ||
        message.role === "assistant" ||
        message.role === "custom" ||
        message.role === "bashExecution" ||
        isSummaryRole(message.role)) {
        return hasMeaningfulConversationContent(message);
    }
    if (message.role !== "toolResult") {
        return false;
    }
    const start = Math.max(0, index - TOOL_RESULT_REAL_CONVERSATION_LOOKBACK);
    for (let i = index - 1; i >= start; i -= 1) {
        const candidate = messages[i];
        if (candidate && isToolResultConversationAnchor(candidate)) {
            return true;
        }
    }
    return false;
}
