import { asOptionalObjectRecord as asRecord } from "@openclaw/normalization-core/record-coerce";
// Tool Call Repair module implements promote behavior.
import { parseStandalonePlainTextToolCallBlocks } from "./payload.js";
/** Builds the shared assistant-message shape for a repaired text tool call. */
export function createPromotedPlainTextToolCallBlock(block, name) {
    return {
        type: "toolCall",
        id: `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`,
        name,
        arguments: block.arguments,
        partialArgs: JSON.stringify(block.arguments),
    };
}
/** Emits the complete provider-neutral lifecycle for promoted tool-call blocks. */
export function createPromotedPlainTextToolCallEvents(message) {
    const content = Array.isArray(message.content) ? message.content : [];
    return content.flatMap((block, contentIndex) => {
        const toolCall = asRecord(block);
        if (toolCall?.type !== "toolCall") {
            return [];
        }
        return [
            { type: "toolcall_start", contentIndex, partial: message },
            {
                type: "toolcall_delta",
                contentIndex,
                delta: typeof toolCall.partialArgs === "string" ? toolCall.partialArgs : "{}",
                partial: message,
            },
            { type: "toolcall_end", contentIndex, toolCall, partial: message },
        ];
    });
}
function resolveExactToolName(rawName, allowedToolNames) {
    return allowedToolNames.has(rawName) ? rawName : null;
}
function createPromotedToolCallBlocks(text, options, lineBreakOffsets) {
    const parsedBlocks = parseStandalonePlainTextToolCallBlocks(text, undefined, lineBreakOffsets ? { lineBreakOffsets } : undefined);
    if (!parsedBlocks) {
        return undefined;
    }
    const protectedRanges = options.resolveProtectedRanges?.(text) ?? [];
    if (parsedBlocks.some((block) => protectedRanges.some((range) => block.start >= range.start && block.start < range.end))) {
        return undefined;
    }
    const resolveToolName = options.resolveToolName ?? resolveExactToolName;
    const toolCalls = [];
    for (const block of parsedBlocks) {
        const resolvedName = resolveToolName(block.name, options.allowedToolNames);
        if (!resolvedName) {
            return undefined;
        }
        toolCalls.push(options.createToolCallBlock(block, resolvedName));
    }
    return toolCalls;
}
function createPromotedToolCallBlocksFromTextParts(textParts, options) {
    const text = textParts.join("");
    if (!text.trim()) {
        return [];
    }
    let offset = 0;
    const lineBreakOffsets = new Set(textParts.slice(0, -1).map((part) => {
        offset += part.length;
        return offset;
    }));
    if (lineBreakOffsets.has(text.length)) {
        lineBreakOffsets.delete(text.length);
    }
    return createPromotedToolCallBlocks(text, options, lineBreakOffsets);
}
/** Promotes text calls and maps source blocks retained in the projected message. */
export function projectStandalonePlainTextToolCallMessage(options) {
    const messageRecord = asRecord(options.message);
    if (!messageRecord ||
        options.allowedToolNames.size === 0 ||
        (options.requireAssistantRole && messageRecord.role !== "assistant") ||
        (options.allowedStopReasons && !options.allowedStopReasons.has(messageRecord.stopReason))) {
        return undefined;
    }
    const originalContent = messageRecord.content;
    if (typeof originalContent === "string") {
        const toolCalls = createPromotedToolCallBlocks(originalContent, options);
        if (!toolCalls) {
            return undefined;
        }
        return {
            message: {
                ...messageRecord,
                content: toolCalls,
                stopReason: "toolUse",
            },
            sourceToProjectedContentIndex: new Map(),
        };
    }
    if (!Array.isArray(originalContent)) {
        return undefined;
    }
    const content = [];
    const sourceToProjectedContentIndex = new Map();
    let promotedTextBlock = false;
    let textParts = [];
    const flushTextParts = () => {
        const toolCalls = createPromotedToolCallBlocksFromTextParts(textParts, options);
        textParts = [];
        if (!toolCalls) {
            return false;
        }
        content.push(...toolCalls);
        promotedTextBlock ||= toolCalls.length > 0;
        return true;
    };
    for (const [sourceIndex, block] of originalContent.entries()) {
        const blockRecord = asRecord(block);
        if (!blockRecord) {
            return undefined;
        }
        if (blockRecord.type === "text") {
            if (typeof blockRecord.text !== "string") {
                return undefined;
            }
            textParts.push(blockRecord.text);
            continue;
        }
        if (!flushTextParts()) {
            return undefined;
        }
        if (options.isRetainableNonTextBlock?.(blockRecord)) {
            sourceToProjectedContentIndex.set(sourceIndex, content.length);
            content.push(blockRecord);
            continue;
        }
        return undefined;
    }
    if (!flushTextParts()) {
        return undefined;
    }
    if (!promotedTextBlock) {
        return undefined;
    }
    return {
        message: {
            ...messageRecord,
            content,
            stopReason: "toolUse",
        },
        sourceToProjectedContentIndex,
    };
}
