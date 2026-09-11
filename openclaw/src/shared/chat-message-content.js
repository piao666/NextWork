// Chat message content helpers extract user-visible text from mixed message parts.
import { readStringValue } from "@openclaw/normalization-core/string-coerce";
/** Returns inline string content or the first array text block without scanning later blocks. */
export function extractFirstTextBlock(message) {
    if (!message || typeof message !== "object") {
        return undefined;
    }
    const content = message.content;
    const inline = readStringValue(content);
    if (inline !== undefined) {
        return inline;
    }
    if (!Array.isArray(content) || content.length === 0) {
        return undefined;
    }
    const first = content[0];
    if (!first || typeof first !== "object") {
        return undefined;
    }
    return readStringValue(first.text);
}
// Provider partials mutate blocks in place. Pair the stable block identity with
// its current signature text so a replacement can never reuse a stale parse.
const assistantTextSignatureCache = new WeakMap();
function isAssistantTextContentBlockType(value) {
    return value === "text" || value === "input_text" || value === "output_text";
}
/** Narrows unknown phase metadata to assistant text phases that affect visibility. */
export function normalizeAssistantPhase(value) {
    return value === "commentary" || value === "final_answer" ? value : undefined;
}
/** Parses assistant text block signatures, preserving legacy raw ids when not JSON encoded. */
export function parseAssistantTextSignature(block) {
    const value = block.textSignature;
    const cached = assistantTextSignatureCache.get(block);
    if (cached && cached.text === value) {
        return cached.result;
    }
    let result;
    if (typeof value !== "string" || value.trim().length === 0) {
        result = null;
    }
    else if (!value.startsWith("{")) {
        result = { id: value };
    }
    else {
        try {
            const parsed = JSON.parse(value);
            result =
                parsed.v === 1
                    ? {
                        ...(typeof parsed.id === "string" ? { id: parsed.id } : {}),
                        ...(normalizeAssistantPhase(parsed.phase)
                            ? { phase: normalizeAssistantPhase(parsed.phase) }
                            : {}),
                    }
                    : null;
        }
        catch {
            result = null;
        }
    }
    assistantTextSignatureCache.set(block, { text: value, result });
    return result;
}
/** Resolves a message phase only when the top-level phase or all explicit blocks agree. */
export function resolveAssistantMessagePhase(message) {
    if (!message || typeof message !== "object") {
        return undefined;
    }
    const entry = message;
    const directPhase = normalizeAssistantPhase(entry.phase);
    if (directPhase) {
        return directPhase;
    }
    if (!Array.isArray(entry.content)) {
        return undefined;
    }
    let explicitPhase;
    for (const block of entry.content) {
        if (!block || typeof block !== "object") {
            continue;
        }
        const record = block;
        if (!isAssistantTextContentBlockType(record.type)) {
            continue;
        }
        const phase = parseAssistantTextSignature(record)?.phase;
        if (phase) {
            if (explicitPhase && explicitPhase !== phase) {
                return undefined;
            }
            explicitPhase = phase;
        }
    }
    return explicitPhase;
}
/** Finds assistant phase metadata on event payloads that may wrap message-like records. */
export function resolveAssistantEventPhase(data) {
    if (!data || typeof data !== "object") {
        return undefined;
    }
    const record = data;
    return (normalizeAssistantPhase(record.phase) ??
        resolveAssistantMessagePhase(record.message) ??
        resolveAssistantMessagePhase(record.partial) ??
        resolveAssistantMessagePhase(record.item) ??
        resolveAssistantMessagePhase(record));
}
/** Extracts assistant text for a requested phase without mixing legacy and explicitly phased text. */
export function extractAssistantTextForPhase(message, options) {
    if (!message || typeof message !== "object") {
        return undefined;
    }
    const entry = message;
    const messagePhase = normalizeAssistantPhase(entry.phase);
    const phase = options?.phase;
    const shouldIncludeContent = (resolvedPhase) => {
        if (phase) {
            return resolvedPhase === phase;
        }
        return resolvedPhase === undefined;
    };
    const sanitizeText = options?.sanitizeText;
    const joinWith = options?.joinWith ?? "\n";
    const sanitizeBlockText = (text) => (sanitizeText ? sanitizeText(text) : text);
    const normalizeJoinedText = (text) => {
        const normalized = text.trim();
        return normalized || undefined;
    };
    if (typeof entry.text === "string") {
        if (!shouldIncludeContent(messagePhase)) {
            return undefined;
        }
        return normalizeJoinedText(sanitizeBlockText(entry.text));
    }
    if (typeof entry.content === "string") {
        if (!shouldIncludeContent(messagePhase)) {
            return undefined;
        }
        return normalizeJoinedText(sanitizeBlockText(entry.content));
    }
    if (!Array.isArray(entry.content)) {
        return undefined;
    }
    const hasExplicitPhasedTextBlocks = entry.content.some((block) => {
        if (!block || typeof block !== "object") {
            return false;
        }
        const record = block;
        if (!isAssistantTextContentBlockType(record.type)) {
            return false;
        }
        return Boolean(parseAssistantTextSignature(record)?.phase);
    });
    // Once explicit phased blocks exist, unphased extraction should not revive legacy text.
    if (!phase && hasExplicitPhasedTextBlocks) {
        return undefined;
    }
    const parts = entry.content
        .map((block) => {
        if (!block || typeof block !== "object") {
            return null;
        }
        const record = block;
        if (!isAssistantTextContentBlockType(record.type) || typeof record.text !== "string") {
            return null;
        }
        const signature = parseAssistantTextSignature(record);
        const resolvedPhase = signature?.phase ?? (hasExplicitPhasedTextBlocks ? undefined : messagePhase);
        if (!shouldIncludeContent(resolvedPhase)) {
            return null;
        }
        const sanitized = sanitizeBlockText(record.text);
        return sanitized.trim() ? sanitized : null;
    })
        .filter((value) => typeof value === "string");
    if (parts.length === 0) {
        return undefined;
    }
    return normalizeJoinedText(parts.join(joinWith));
}
/** Returns user-visible assistant text, preferring final answers over legacy unphased text. */
export function extractAssistantPhaseText(message) {
    const finalAnswerText = extractAssistantTextForPhase(message, { phase: "final_answer" });
    if (finalAnswerText) {
        return finalAnswerText;
    }
    return extractAssistantTextForPhase(message);
}
