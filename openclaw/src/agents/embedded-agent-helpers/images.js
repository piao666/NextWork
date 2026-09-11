/**
 * Sanitizes historical embedded-agent message images and empty content blocks.
 */
import { replaceCompactionReplayOwnerContent } from "@openclaw/ai/transports";
import { sanitizeToolCallIdsForCloudCodeAssist } from "../tool-call-id.js";
import { sanitizeContentBlocksImages } from "../tool-images.js";
import { stripThoughtSignatures } from "./bootstrap.js";
const EMPTY_CONTENT_PLACEHOLDER = "[empty content omitted]";
function dropEmptyTextBlocks(content) {
    return content.filter((block) => {
        const rec = block;
        return (!block ||
            typeof block !== "object" ||
            rec.type !== "text" ||
            typeof rec.text !== "string" ||
            rec.text.trim().length > 0);
    });
}
function ensureNonEmptyContent(content) {
    if (content.length > 0) {
        return content;
    }
    return [{ type: "text", text: EMPTY_CONTENT_PLACEHOLDER }];
}
/** Resize/remove unsafe image payloads while keeping transcript turns valid. */
export async function sanitizeSessionMessagesImages(messages, label, options) {
    const imageSanitization = {
        maxDimensionPx: options?.maxDimensionPx,
        maxBytes: options?.maxBytes,
    };
    const shouldSanitizeToolCallIds = options?.sanitizeToolCallIds === true;
    // We sanitize historical session messages because Anthropic can reject a request
    // if the transcript contains oversized base64 images (default max side 1200px).
    const sanitizedIds = shouldSanitizeToolCallIds
        ? sanitizeToolCallIdsForCloudCodeAssist(messages, options.toolCallIdMode, {
            preserveNativeAnthropicToolUseIds: options?.preserveNativeAnthropicToolUseIds,
            duplicateToolCallIdStyle: options?.duplicateToolCallIdStyle,
        })
        : messages;
    const out = [];
    for (const msg of sanitizedIds) {
        if (!msg || typeof msg !== "object") {
            out.push(msg);
            continue;
        }
        const role = msg.role;
        if (role === "toolResult") {
            const toolMsg = msg;
            const content = Array.isArray(toolMsg.content) ? toolMsg.content : [];
            const nextContent = await sanitizeContentBlocksImages(content, label, imageSanitization);
            out.push({ ...toolMsg, content: ensureNonEmptyContent(dropEmptyTextBlocks(nextContent)) });
            continue;
        }
        if (role === "user") {
            const userMsg = msg;
            const content = userMsg.content;
            if (Array.isArray(content)) {
                const nextContent = await sanitizeContentBlocksImages(content, label, imageSanitization);
                out.push({ ...userMsg, content: ensureNonEmptyContent(dropEmptyTextBlocks(nextContent)) });
                continue;
            }
        }
        if (role === "assistant") {
            const assistantMsg = msg;
            const content = assistantMsg.content;
            if (Array.isArray(content)) {
                const strippedContent = assistantMsg.stopReason === "error" || options?.preserveSignatures
                    ? content // Keep signatures for Antigravity Claude
                    : stripThoughtSignatures(content, options?.sanitizeThoughtSignatures); // Strip for Gemini
                const finalContent = (await sanitizeContentBlocksImages(dropEmptyTextBlocks(strippedContent), label, imageSanitization));
                if (finalContent.length > 0 || assistantMsg.providerReplay) {
                    out.push(replaceCompactionReplayOwnerContent(assistantMsg, finalContent));
                }
                continue;
            }
        }
        out.push(msg);
    }
    return out;
}
