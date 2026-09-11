import { generateSecureToken } from "../../infra/secure-random.js";
import { isRealConversationMessage } from "../compaction-real-conversation.js";
import { registerProviderStreamForModel } from "../provider-stream.js";
import { estimateTokens } from "../sessions/index.js";
export const hasRealConversationContent = isRealConversationMessage;
export function createDirectCompactionDiagId() {
    return `cmp-${Date.now().toString(36)}-${generateSecureToken(4)}`;
}
export function resolveCompactionProviderStream(params) {
    return registerProviderStreamForModel({
        model: params.effectiveModel,
        cfg: params.config,
        agentDir: params.agentDir,
        workspaceDir: params.effectiveWorkspace,
        apiRegistry: params.apiRegistry,
    });
}
export function normalizeObservedTokenCount(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : undefined;
}
function getMessageTextChars(msg) {
    const content = msg.content;
    if (typeof content === "string") {
        return content.length;
    }
    return Array.isArray(content)
        ? content.reduce((total, block) => {
            const text = block && typeof block === "object" ? block.text : undefined;
            return total + (typeof text === "string" ? text.length : 0);
        }, 0)
        : 0;
}
function resolveMessageToolLabel(msg) {
    const candidate = msg.toolName ??
        msg.name ??
        msg.tool;
    return typeof candidate === "string" && candidate.trim().length > 0 ? candidate : undefined;
}
export function summarizeCompactionMessages(messages) {
    let historyTextChars = 0;
    let toolResultChars = 0;
    const contributors = [];
    let estTokens = 0;
    let tokenEstimationFailed = false;
    for (const msg of messages) {
        const role = typeof msg.role === "string" ? msg.role : "unknown";
        const chars = getMessageTextChars(msg);
        historyTextChars += chars;
        if (role === "toolResult") {
            toolResultChars += chars;
        }
        contributors.push({ role, chars, tool: resolveMessageToolLabel(msg) });
        if (!tokenEstimationFailed) {
            try {
                estTokens += estimateTokens(msg);
            }
            catch {
                tokenEstimationFailed = true;
            }
        }
    }
    return {
        messages: messages.length,
        historyTextChars,
        toolResultChars,
        estTokens: tokenEstimationFailed ? undefined : estTokens,
        contributors: contributors.toSorted((left, right) => right.chars - left.chars).slice(0, 3),
    };
}
export function containsRealConversationMessages(messages) {
    return messages.some((message, index, allMessages) => hasRealConversationContent(message, allMessages, index));
}
