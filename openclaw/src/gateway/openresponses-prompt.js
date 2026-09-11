// Prompt adapter from OpenAI Responses input items to OpenClaw agent messages.
import { buildAgentMessageFromConversationEntries, IMAGE_ONLY_USER_MESSAGE, renderConversationToolCall, } from "./agent-prompt.js";
const FILE_ONLY_USER_MESSAGE = "User sent file(s) with no text.";
function extractTextContent(content) {
    if (typeof content === "string") {
        return content;
    }
    return content
        .map((part) => {
        if (part.type === "input_text") {
            return part.text;
        }
        if (part.type === "output_text") {
            return part.text;
        }
        return "";
    })
        .filter(Boolean)
        .join("\n");
}
function hasImageContent(content) {
    return typeof content !== "string" && content.some((part) => part.type === "input_image");
}
function hasFileContent(content) {
    return typeof content !== "string" && content.some((part) => part.type === "input_file");
}
function placeholderForActiveTurn(content) {
    if (hasImageContent(content)) {
        return IMAGE_ONLY_USER_MESSAGE;
    }
    if (hasFileContent(content)) {
        return FILE_ONLY_USER_MESSAGE;
    }
    return "";
}
/** A tool result starts its own turn and cannot inherit an earlier user's media. */
function resolveActiveUserMessage(input) {
    for (let i = input.length - 1; i >= 0; i -= 1) {
        const item = input[i];
        if (item?.type === "function_call_output") {
            return undefined;
        }
        if (item?.type === "message" && item.role === "user") {
            return item;
        }
    }
    return undefined;
}
/** Build the user message and optional system prompt from Responses API input. */
export function buildAgentPrompt(input) {
    if (typeof input === "string") {
        return { message: input };
    }
    const systemParts = [];
    const conversationEntries = [];
    const activeUserMessage = resolveActiveUserMessage(input);
    for (const item of input) {
        if (item.type === "message") {
            const content = extractTextContent(item.content).trim();
            // Substitute a placeholder for an image-only or file-only active user turn
            // so the turn is not dropped and the downstream agent command (which requires
            // non-empty message text) still runs with the attached image or file context,
            // matching /v1/chat/completions. Historical media-only turns stay skipped
            // because their bytes are not replayed.
            const body = content || (item === activeUserMessage ? placeholderForActiveTurn(item.content) : "");
            if (!body) {
                continue;
            }
            if (item.role === "system" || item.role === "developer") {
                systemParts.push(body);
                continue;
            }
            const normalizedRole = item.role === "assistant" ? "assistant" : "user";
            const sender = normalizedRole === "assistant" ? "Assistant" : "User";
            conversationEntries.push({
                role: normalizedRole,
                entry: { sender, body },
            });
        }
        else if (item.type === "function_call") {
            conversationEntries.push({
                role: "assistant",
                entry: {
                    sender: "Assistant",
                    body: renderConversationToolCall({ ...item, id: item.call_id ?? item.id }),
                },
            });
        }
        else if (item.type === "function_call_output") {
            conversationEntries.push({
                role: "tool",
                entry: { sender: `Tool:${item.call_id}`, body: item.output },
            });
        }
        // Reasoning and item references are not user-visible prompt text in this adapter.
    }
    const message = buildAgentMessageFromConversationEntries(conversationEntries);
    return {
        message,
        extraSystemPrompt: systemParts.length > 0 ? systemParts.join("\n\n") : undefined,
        activeUserMessage,
    };
}
