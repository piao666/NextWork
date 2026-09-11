import { createHash } from "node:crypto";
import { buildTtsSupplementMediaPayload, getReplyPayloadTtsSupplement, isReplyPayloadTtsSupplement, } from "openclaw/plugin-sdk/reply-payload";
import { projectChatDisplayMessage } from "../chat-display-projection.js";
import { extractAssistantDisplayTextFromContent, } from "./chat-assistant-content.js";
export function stripVisibleTextFromTtsSupplement(payload) {
    return isReplyPayloadTtsSupplement(payload) ? buildTtsSupplementMediaPayload(payload) : payload;
}
function resolveTtsSupplementMarkerText(text) {
    const trimmed = text.trim();
    const projected = projectChatDisplayMessage({
        role: "assistant",
        content: [{ type: "text", text: trimmed }],
    }, { maxChars: Number.MAX_SAFE_INTEGER });
    const projectedContent = Array.isArray(projected?.content)
        ? projected.content
        : undefined;
    return (extractAssistantDisplayTextFromContent(projectedContent) ??
        (typeof projected?.text === "string" ? projected.text.trim() : undefined) ??
        trimmed);
}
export function buildTtsSupplementTranscriptMarker(payload) {
    const supplement = getReplyPayloadTtsSupplement(payload);
    if (!supplement) {
        return undefined;
    }
    const visibleText = resolveTtsSupplementMarkerText(payload.text?.trim() || supplement.spokenText.trim());
    return {
        textSha256: createHash("sha256").update(visibleText).digest("hex"),
    };
}
export function buildMediaOnlyTtsSupplementTranscriptMarker(payload) {
    if (payload.text?.trim()) {
        return undefined;
    }
    return buildTtsSupplementTranscriptMarker(payload);
}
