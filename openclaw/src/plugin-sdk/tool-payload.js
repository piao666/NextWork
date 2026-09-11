// Tool payload helpers normalize provider tool-call schemas and compatibility payloads.
import { parseStandalonePlainTextToolCallBlocks as parseStandaloneRepairToolCallBlocks, stripPlainTextToolCallBlocks as stripRepairToolCallBlocks, } from "../../packages/tool-call-repair/src/index.js";
/** Parses a message made only of standalone plain-text tool call blocks. */
export function parseStandalonePlainTextToolCallBlocks(text, options) {
    return parseStandaloneRepairToolCallBlocks(text, options);
}
/** Removes full-line standalone plain-text tool call blocks from visible text. */
export function stripPlainTextToolCallBlocks(text, options) {
    return stripRepairToolCallBlocks(text, options);
}
function isToolPayloadTextBlock(block) {
    return (Boolean(block) &&
        typeof block === "object" &&
        block.type === "text" &&
        typeof block.text === "string");
}
/**
 * Extract the most useful payload from tool result-like objects shared across
 * outbound core flows and bundled plugin helpers.
 */
export function extractToolPayload(result) {
    if (!result) {
        return undefined;
    }
    // Structured details are authoritative; content text is only a compatibility fallback.
    if (result.details !== undefined) {
        return result.details;
    }
    const textBlock = Array.isArray(result.content)
        ? result.content.find(isToolPayloadTextBlock)
        : undefined;
    const text = textBlock?.text;
    if (!text) {
        return result.content ?? result;
    }
    try {
        return JSON.parse(text);
    }
    catch {
        return text;
    }
}
