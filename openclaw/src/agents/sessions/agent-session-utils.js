import { estimateTokens } from "../runtime/index.js";
export function unwrapCoreResult(result) {
    if (result.ok) {
        return result.value;
    }
    throw result.error;
}
export function normalizeBranchSummaryResult(result) {
    if (result.ok) {
        return result.value;
    }
    if (result.error.code === "aborted") {
        return { aborted: true, error: result.error.message };
    }
    return { error: result.error.message };
}
export function hasPersistedAssistantContent(content) {
    return (typeof content === "string" || Array.isArray(content)) && content.length > 0;
}
export function extractTextContent(content) {
    if (typeof content === "string") {
        return content;
    }
    if (!Array.isArray(content)) {
        return "";
    }
    let text = "";
    for (const block of content) {
        if (!block || typeof block !== "object") {
            continue;
        }
        const candidate = block;
        if (candidate.type === "text" && typeof candidate.text === "string") {
            text += candidate.text;
        }
    }
    return text;
}
export function replaceAgentMessageInPlace(target, replacement) {
    // Agent-core stores the finalized message object before emitting message_end.
    // Mutating it in place keeps agent state, later events, and persistence in sync.
    if (target === replacement) {
        return;
    }
    for (const key of Object.keys(target)) {
        Reflect.deleteProperty(target, key);
    }
    Object.assign(target, replacement);
}
export function estimateMessagesFromContent(messages) {
    return messages.reduce((total, message) => total + estimateTokens(message), 0);
}
