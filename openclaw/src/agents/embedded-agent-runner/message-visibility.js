import { hasNonEmptyString } from "@openclaw/normalization-core/string-coerce";
import { isReplyPayloadTerminalContent, } from "../../auto-reply/reply-payload.js";
import { isSilentReplyPayloadText, isSilentReplyText, SILENT_REPLY_TOKEN, } from "../../auto-reply/tokens.js";
import { resolveAssistantMessagePhase } from "../../shared/chat-message-content.js";
function hasNonEmptyStringArray(value) {
    return Array.isArray(value) && value.some(hasNonEmptyString);
}
function collectStringValues(value, output) {
    if (typeof value === "string" && value.trim()) {
        output.add(value.trim());
        return;
    }
    if (!Array.isArray(value)) {
        return;
    }
    for (const entry of value) {
        if (typeof entry === "string" && entry.trim()) {
            output.add(entry.trim());
        }
    }
}
export function collectMediaUrlsFromRecord(record, output, 
// Payloads arrive as in-process `unknown` objects, so a malformed
// self-referential `attachments` chain must not recurse indefinitely.
seen = new WeakSet()) {
    if (seen.has(record)) {
        return;
    }
    seen.add(record);
    collectStringValues(record.mediaUrl, output);
    collectStringValues(record.mediaUrls, output);
    collectStringValues(record.path, output);
    collectStringValues(record.url, output);
    collectStringValues(record.filePath, output);
    if (Array.isArray(record.attachments)) {
        for (const attachment of record.attachments) {
            if (attachment && typeof attachment === "object" && !Array.isArray(attachment)) {
                collectMediaUrlsFromRecord(attachment, output, seen);
            }
        }
    }
}
function hasVisibleAttachmentReference(value) {
    if (!Array.isArray(value)) {
        return false;
    }
    const urls = new Set();
    for (const attachment of value) {
        if (attachment && typeof attachment === "object" && !Array.isArray(attachment)) {
            collectMediaUrlsFromRecord(attachment, urls);
        }
    }
    return urls.size > 0;
}
/** Applies the shared exact or payload-aware silent-reply contract. */
export function isSilentAgentReplyText(value, mode = "exact") {
    if (typeof value !== "string") {
        return false;
    }
    return mode === "payload"
        ? isSilentReplyPayloadText(value, SILENT_REPLY_TOKEN)
        : isSilentReplyText(value, SILENT_REPLY_TOKEN);
}
/** Returns whether payload metadata contains user-visible content. */
export function hasVisibleAgentPayload(result, options = {}) {
    return (Array.isArray(result.payloads) &&
        result.payloads.some((payload) => {
            if (!payload || typeof payload !== "object") {
                return false;
            }
            const record = payload;
            if (options.requireTerminalContent &&
                (record.visible === false || !isReplyPayloadTerminalContent(record))) {
                return false;
            }
            if (options.includeErrorPayloads === false && record.isError === true) {
                return false;
            }
            if (options.includeReasoningPayloads === false && record.isReasoning === true) {
                return false;
            }
            const visibleText = hasNonEmptyString(record.text) &&
                (options.includeSilentReplyPayloads !== false ||
                    !isSilentAgentReplyText(record.text, "payload"));
            return Boolean(visibleText ||
                hasNonEmptyString(record.mediaUrl) ||
                hasNonEmptyStringArray(record.mediaUrls) ||
                hasVisibleAttachmentReference(record.attachments) ||
                record.visible === true ||
                record.presentation ||
                record.interactive ||
                record.channelData);
        }));
}
/** Honors recorded visibility before deriving it from the payload's visible content. */
export function hasExplicitlyVisibleAgentPayload(payload) {
    if (payload && typeof payload === "object" && !Array.isArray(payload) && "visible" in payload) {
        if (typeof payload.visible === "boolean") {
            return payload.visible;
        }
    }
    return hasVisibleAgentPayload({ payloads: [payload] }, { includeErrorPayloads: false, includeReasoningPayloads: false });
}
/** Returns whether a payload intentionally contains only the silent-reply marker. */
export function hasIntentionalSilentAgentPayload(result) {
    const payloads = Array.isArray(result.payloads) ? result.payloads : [];
    return payloads.some((payload) => {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
            return false;
        }
        const record = payload;
        return (isSilentAgentReplyText(record.text, "payload") &&
            !hasVisibleAgentPayload({ payloads: [{ ...record, text: undefined }] }));
    });
}
/** Reads a transcript message role without trusting its boundary shape. */
export function getTranscriptMessageRole(message) {
    if (!message || typeof message !== "object") {
        return undefined;
    }
    const role = message.role;
    return typeof role === "string" ? role : undefined;
}
/** Reads a committed final source-reply mirror from a transcript message. */
export function readTerminalSourceReplyDeliveryMirror(message) {
    if (!message || typeof message !== "object") {
        return undefined;
    }
    const marker = message.openclawDeliveryMirror;
    if (!marker || typeof marker !== "object") {
        return undefined;
    }
    const delivery = marker;
    const sourceTurnId = typeof delivery.sourceTurnId === "string" ? delivery.sourceTurnId.trim() : "";
    if (delivery.kind !== "message-tool-source-reply" || delivery.final !== true || !sourceTurnId) {
        return undefined;
    }
    const toolCallId = typeof delivery.toolCallId === "string" ? delivery.toolCallId.trim() : "";
    return { sourceTurnId, ...(toolCallId ? { toolCallId } : {}) };
}
/** System and malformed records do not constitute a resumable transcript tail. */
export function isMeaningfulTranscriptMessage(message) {
    const role = getTranscriptMessageRole(message);
    return Boolean(role && role !== "system");
}
/** Recognizes persisted progress without mistaking an ordinary assistant answer for completion. */
export function isIntermediateAssistantTranscriptMessage(message) {
    if (!message ||
        typeof message !== "object" ||
        getTranscriptMessageRole(message) !== "assistant") {
        return false;
    }
    const record = message;
    if (record.stopReason !== undefined && record.stopReason !== "stop") {
        return false;
    }
    const asyncDelivery = record.openclawAsyncDelivery;
    if (asyncDelivery && typeof asyncDelivery === "object" && !Array.isArray(asyncDelivery)) {
        // SAFETY: the object/non-array guard permits reading an optional itemId as unknown.
        const itemId = asyncDelivery.itemId;
        if (typeof itemId === "string" && itemId.trim().length > 0) {
            return true;
        }
    }
    const phase = resolveAssistantMessagePhase(message);
    if (phase !== undefined) {
        return phase === "commentary";
    }
    const fallback = record.openclawStreamFallback;
    if (!fallback || typeof fallback !== "object" || Array.isArray(fallback)) {
        return false;
    }
    const { itemId, source } = fallback;
    // Keyed segments are durable progress items; unkeyed/current fallbacks can
    // become the final answer and must never bypass restart completion checks.
    return source === "segment" && typeof itemId === "string" && itemId.trim().length > 0;
}
/** Returns whether a stopped assistant turn contains only reasoning and a silent marker. */
export function isTerminalSilentAssistantMessage(message) {
    if (!message ||
        typeof message !== "object" ||
        getTranscriptMessageRole(message) !== "assistant" ||
        typeof message.stopReason !== "string" ||
        message.stopReason.trim() !== "stop") {
        return false;
    }
    const content = message.content;
    if (!Array.isArray(content) || content.length === 0) {
        return false;
    }
    const textParts = [];
    for (const block of content) {
        if (!block || typeof block !== "object") {
            return false;
        }
        const record = block;
        const type = typeof record.type === "string" ? record.type.trim() : undefined;
        if (type === "thinking") {
            continue;
        }
        if (type !== "text") {
            return false;
        }
        if (typeof record.text === "string" && record.text.trim()) {
            textParts.push(record.text.trim());
        }
    }
    return isSilentAgentReplyText(textParts.join("\n"), "payload");
}
