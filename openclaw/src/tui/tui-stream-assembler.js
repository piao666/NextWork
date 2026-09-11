// Assembles streamed backend events into TUI-visible messages.
import { composeThinkingAndContent, extractContentFromMessage, extractThinkingFromMessage, resolveFinalAssistantText, } from "./tui-formatters.js";
const MAX_TRACKED_STREAM_RUNS = 200;
// Pull text blocks out of provider-style content arrays while remembering non-text blocks.
function extractTextBlocksAndSignals(message) {
    if (!message || typeof message !== "object") {
        return { textBlocks: [], sawNonTextContentBlocks: false };
    }
    const record = message;
    const content = record.content;
    if (typeof content === "string") {
        const text = content.trim();
        return {
            textBlocks: text ? [text] : [],
            sawNonTextContentBlocks: false,
        };
    }
    if (!Array.isArray(content)) {
        return { textBlocks: [], sawNonTextContentBlocks: false };
    }
    const textBlocks = [];
    let sawNonTextContentBlocks = false;
    for (const block of content) {
        if (!block || typeof block !== "object") {
            continue;
        }
        const rec = block;
        if (rec.type === "text" && typeof rec.text === "string") {
            const text = rec.text.trim();
            if (text) {
                textBlocks.push(text);
            }
            continue;
        }
        if (typeof rec.type === "string" && rec.type !== "thinking") {
            sawNonTextContentBlocks = true;
        }
    }
    return { textBlocks, sawNonTextContentBlocks };
}
// Detects final messages that dropped streamed boundary text around a non-text block.
function isDroppedBoundaryTextBlockSubset(params) {
    const { streamedTextBlocks, finalTextBlocks } = params;
    if (finalTextBlocks.length === 0 || finalTextBlocks.length >= streamedTextBlocks.length) {
        return false;
    }
    const prefixMatches = finalTextBlocks.every((block, index) => streamedTextBlocks[index] === block);
    if (prefixMatches) {
        return true;
    }
    const suffixStart = streamedTextBlocks.length - finalTextBlocks.length;
    return finalTextBlocks.every((block, index) => streamedTextBlocks[suffixStart + index] === block);
}
// Some providers omit text adjacent to images/files in the final message; preserve streamed text.
function shouldPreserveBoundaryDroppedText(params) {
    if (params.boundaryDropMode === "off") {
        return false;
    }
    const sawEligibleNonTextContent = params.boundaryDropMode === "streamed-or-incoming"
        ? params.streamedSawNonTextContentBlocks || params.incomingSawNonTextContentBlocks
        : params.streamedSawNonTextContentBlocks;
    if (!sawEligibleNonTextContent) {
        return false;
    }
    return isDroppedBoundaryTextBlockSubset({
        streamedTextBlocks: params.streamedTextBlocks,
        finalTextBlocks: params.nextContentBlocks,
    });
}
/** Assembles assistant stream deltas and final messages into stable TUI display text. */
export class TuiStreamAssembler {
    isProtectedRun;
    runs = new Map();
    constructor(isProtectedRun) {
        this.isProtectedRun = isProtectedRun;
    }
    createRunState() {
        return {
            thinkingText: "",
            contentText: "",
            contentBlocks: [],
            sawNonTextContentBlocks: false,
            displayText: "",
        };
    }
    getTrackedRun(runId) {
        const existing = this.runs.get(runId);
        if (existing) {
            // Keep a still-streaming older run ahead of abandoned runs in eviction order.
            this.runs.delete(runId);
            this.runs.set(runId, existing);
            return existing;
        }
        const state = this.createRunState();
        this.runs.set(runId, state);
        if (this.runs.size > MAX_TRACKED_STREAM_RUNS) {
            // A run can pause while a tool executes; unrelated deltas must not evict
            // the partial reply that its eventual empty final still needs to render.
            for (const trackedRunId of this.runs.keys()) {
                if (this.runs.size <= MAX_TRACKED_STREAM_RUNS) {
                    break;
                }
                if (!this.isProtectedRun?.(trackedRunId)) {
                    this.runs.delete(trackedRunId);
                }
            }
        }
        return state;
    }
    updateRunState(state, message, showThinking, opts) {
        const thinkingText = extractThinkingFromMessage(message);
        const contentText = extractContentFromMessage(message);
        const { textBlocks, sawNonTextContentBlocks } = extractTextBlocksAndSignals(message);
        if (thinkingText) {
            state.thinkingText = thinkingText;
        }
        if (contentText) {
            const nextContentBlocks = textBlocks.length > 0 ? textBlocks : [contentText];
            const boundaryDropMode = opts?.boundaryDropMode ?? "off";
            const shouldKeepStreamedBoundaryText = shouldPreserveBoundaryDroppedText({
                boundaryDropMode,
                streamedSawNonTextContentBlocks: state.sawNonTextContentBlocks,
                incomingSawNonTextContentBlocks: sawNonTextContentBlocks,
                streamedTextBlocks: state.contentBlocks,
                nextContentBlocks,
            });
            if (!shouldKeepStreamedBoundaryText) {
                state.contentText = contentText;
                state.contentBlocks = nextContentBlocks;
            }
        }
        if (sawNonTextContentBlocks) {
            state.sawNonTextContentBlocks = true;
        }
        const displayText = composeThinkingAndContent({
            thinkingText: state.thinkingText,
            contentText: state.contentText,
            showThinking,
        });
        state.displayText = displayText;
    }
    /** Ingests a streaming delta and returns updated display text only when it changed. */
    ingestDelta(runId, message, showThinking) {
        const state = this.getTrackedRun(runId);
        const previousDisplayText = state.displayText;
        this.updateRunState(state, message, showThinking, {
            boundaryDropMode: "streamed-or-incoming",
        });
        if (!state.displayText || state.displayText === previousDisplayText) {
            return null;
        }
        return state.displayText;
    }
    /** Reports whether a run already has real displayable streamed content. */
    hasDisplayText(runId) {
        return Boolean(this.runs.get(runId)?.displayText);
    }
    /** Finalizes a run, combines any error text, and drops stored stream state. */
    finalize(runId, message, showThinking, errorMessage) {
        // Late finals must not insert an evicted run and displace a live stream.
        const state = this.runs.get(runId) ?? this.createRunState();
        const streamedContentText = state.contentText;
        const streamedTextBlocks = [...state.contentBlocks];
        const streamedSawNonTextContentBlocks = state.sawNonTextContentBlocks;
        this.updateRunState(state, message, showThinking, {
            boundaryDropMode: "streamed-only",
        });
        const shouldKeepStreamedText = streamedSawNonTextContentBlocks &&
            isDroppedBoundaryTextBlockSubset({
                streamedTextBlocks,
                finalTextBlocks: state.contentBlocks,
            });
        const responseText = resolveFinalAssistantText({
            finalText: shouldKeepStreamedText ? streamedContentText : state.contentText,
            streamedText: streamedContentText,
            errorMessage,
            message,
        });
        // Thinking is optional presentation around the selected response content;
        // it must not hide errors or attachments when the final has no text.
        const omitEmptyPlaceholder = responseText === "(no output)" && Boolean(state.thinkingText);
        const finalText = composeThinkingAndContent({
            thinkingText: state.thinkingText,
            contentText: omitEmptyPlaceholder ? "" : responseText,
            showThinking,
        });
        this.runs.delete(runId);
        return finalText || "(no output)";
    }
    /** Drops stored stream state for an aborted or discarded run. */
    drop(runId) {
        this.runs.delete(runId);
    }
    /** Clears stream fragments when the selected conversation changes. */
    clear() {
        this.runs.clear();
    }
}
