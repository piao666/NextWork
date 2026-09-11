import { asPositiveFiniteNumber } from "@openclaw/normalization-core/number-coercion";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { createReasoningTagTextPartitioner, scanReasoningTags, } from "../../packages/markdown-core/src/reasoning-tags.js";
import { isClaudeSubagentRecord, isGeminiStreamJsonDialect, supportsCliJsonlToolEvents, } from "./cli-output-records.js";
export function createToolUseTracker() {
    return {
        pendingByIndex: new Map(),
        nameById: new Map(),
        startedIds: new Set(),
        resultDeliveredIds: new Set(),
    };
}
function emitToolStartOnce(tracker, toolCallId, name, kind, args, onToolUseStart) {
    // Streaming and final assistant records may both describe the same tool call.
    if (tracker.startedIds.has(toolCallId)) {
        return;
    }
    tracker.startedIds.add(toolCallId);
    tracker.nameById.set(toolCallId, name);
    onToolUseStart?.({ toolCallId, name, kind, args });
}
function emitToolResultOnce(tracker, toolCallId, isError, result, onToolResult) {
    // Tool results can arrive as assistant result blocks or echoed user tool_result blocks.
    if (tracker.resultDeliveredIds.has(toolCallId)) {
        return;
    }
    tracker.resultDeliveredIds.add(toolCallId);
    onToolResult?.({
        toolCallId,
        name: tracker.nameById.get(toolCallId) ?? "",
        isError,
        result,
    });
}
export function projectCliBackendEvent(params) {
    const { event, state } = params;
    if (state.output?.errorText && event.kind !== "sessionId" && event.kind !== "result") {
        return;
    }
    state.sawCustomJsonlEvent = true;
    if (event.kind === "sessionId") {
        const sessionId = event.sessionId.trim();
        if (sessionId && sessionId !== state.sessionId) {
            state.sessionId = sessionId;
            params.onSessionId?.(sessionId);
        }
        if (state.output) {
            state.output = { ...state.output, sessionId: state.sessionId };
        }
        return;
    }
    if (event.kind === "text") {
        if (!event.text) {
            return;
        }
        state.assistantText += event.text;
        params.onAssistantDelta({
            text: state.assistantText,
            delta: event.text,
            sessionId: state.sessionId,
            usage: state.usage,
        });
        return;
    }
    if (event.kind === "thinking") {
        if (!event.text || !params.onThinkingDelta) {
            return;
        }
        state.customThinkingText += event.text;
        params.onThinkingDelta({
            text: state.customThinkingText,
            delta: event.text,
            isReasoningSnapshot: true,
        });
        return;
    }
    if (event.kind === "toolStart") {
        emitToolStartOnce(params.toolTracker, event.toolCallId, event.name, "tool_use", event.args ?? {}, params.onDisplayToolUseStart ?? params.onToolUseStart);
        return;
    }
    if (event.kind === "toolResult") {
        if (event.name) {
            params.toolTracker.nameById.set(event.toolCallId, event.name);
        }
        emitToolResultOnce(params.toolTracker, event.toolCallId, event.isError === true, event.result, params.onDisplayToolResult ?? params.onToolResult);
        return;
    }
    const normalizedSessionId = event.sessionId?.trim();
    if (normalizedSessionId && normalizedSessionId !== state.sessionId) {
        state.sessionId = normalizedSessionId;
        params.onSessionId?.(normalizedSessionId);
    }
    if (event.usage) {
        state.usage = event.usage;
        params.onUsage?.(event.usage, true);
    }
    const existingErrorText = state.output?.errorText;
    const eventText = event.text?.trim() ?? "";
    const existingText = state.output?.text.trim() ?? "";
    const streamedText = state.assistantText.trim();
    const delegatedText = params.texts.join("\n").trim();
    const resultText = existingErrorText
        ? existingText || delegatedText || streamedText
        : eventText || existingText || delegatedText || streamedText;
    const errorText = existingErrorText || event.errorText;
    state.output = {
        ...state.output,
        text: resultText,
        sessionId: state.sessionId,
        usage: state.usage,
        ...(errorText ? { errorText } : {}),
    };
}
export function projectCliTaggedReasoning(params) {
    let text = params.currentText;
    for (const delta of params.deltas) {
        if (delta.kind === "text") {
            params.onVisibleText(delta.text);
            continue;
        }
        text += delta.text;
        if (!params.hasNativeThinking) {
            params.onThinkingDelta?.({
                text,
                delta: delta.text,
                isReasoningSnapshot: true,
            });
        }
    }
    return text;
}
export function isClaudeToolUseBlockType(type) {
    return type === "tool_use" || type === "server_tool_use" || type === "mcp_tool_use";
}
function isClaudeAssistantToolResultBlockType(type) {
    return typeof type === "string" && type.endsWith("_tool_result") && type !== "tool_result";
}
function isClaudeToolResultError(content) {
    return isRecord(content) && typeof content.type === "string" && content.type.endsWith("_error");
}
function parseToolInputJson(parts) {
    if (parts.length === 0) {
        return {};
    }
    try {
        const parsed = JSON.parse(parts.join(""));
        return isRecord(parsed) ? parsed : {};
    }
    catch {
        return {};
    }
}
export function dispatchClaudeCliStreamingToolEvent(params) {
    if (!supportsCliJsonlToolEvents(params) || isClaudeSubagentRecord(params.parsed)) {
        return;
    }
    const tracker = params.tracker;
    if (params.parsed.type === "stream_event" && isRecord(params.parsed.event)) {
        const event = params.parsed.event;
        if (event.type === "content_block_start" &&
            typeof event.index === "number" &&
            isRecord(event.content_block)) {
            const block = event.content_block;
            if (isClaudeToolUseBlockType(block.type)) {
                const toolCallId = typeof block.id === "string" ? block.id.trim() : "";
                const name = typeof block.name === "string" ? block.name.trim() : "";
                if (toolCallId && name) {
                    tracker.pendingByIndex.set(event.index, {
                        toolCallId,
                        name,
                        kind: block.type,
                        inputJsonParts: [],
                        ...(isRecord(block.input) ? { blockInput: block.input } : {}),
                    });
                }
            }
            else if (isClaudeAssistantToolResultBlockType(block.type)) {
                const toolCallId = typeof block.tool_use_id === "string" ? block.tool_use_id.trim() : "";
                if (toolCallId) {
                    emitToolResultOnce(tracker, toolCallId, block.is_error === true || isClaudeToolResultError(block.content), block.content, params.onToolResult);
                }
            }
            return;
        }
        if (event.type === "content_block_delta" &&
            typeof event.index === "number" &&
            isRecord(event.delta)) {
            if (event.delta.type === "input_json_delta" && typeof event.delta.partial_json === "string") {
                tracker.pendingByIndex.get(event.index)?.inputJsonParts.push(event.delta.partial_json);
            }
            return;
        }
        if (event.type === "content_block_stop" && typeof event.index === "number") {
            const pending = tracker.pendingByIndex.get(event.index);
            tracker.pendingByIndex.delete(event.index);
            if (pending) {
                // Delta presence, not key count, decides the winner: a no-argument call
                // arrives as an explicit `{}` delta, so keying on key count would let the
                // start snapshot overwrite it.
                const args = pending.inputJsonParts.length > 0
                    ? parseToolInputJson(pending.inputJsonParts)
                    : (pending.blockInput ?? {});
                emitToolStartOnce(tracker, pending.toolCallId, pending.name, pending.kind, args, params.onToolUseStart);
            }
            return;
        }
        return;
    }
    if (params.parsed.type === "assistant" && isRecord(params.parsed.message)) {
        const message = params.parsed.message;
        const content = Array.isArray(message.content) ? message.content : [];
        for (const block of content) {
            if (!isRecord(block)) {
                continue;
            }
            if (isClaudeToolUseBlockType(block.type)) {
                const toolCallId = typeof block.id === "string" ? block.id.trim() : "";
                const name = typeof block.name === "string" ? block.name.trim() : "";
                if (!toolCallId || !name) {
                    continue;
                }
                const args = isRecord(block.input) ? block.input : {};
                emitToolStartOnce(tracker, toolCallId, name, block.type, args, params.onToolUseStart);
            }
            else if (isClaudeAssistantToolResultBlockType(block.type)) {
                const toolCallId = typeof block.tool_use_id === "string" ? block.tool_use_id.trim() : "";
                if (!toolCallId) {
                    continue;
                }
                emitToolResultOnce(tracker, toolCallId, block.is_error === true || isClaudeToolResultError(block.content), block.content, params.onToolResult);
            }
        }
        return;
    }
    if (params.parsed.type === "user" && isRecord(params.parsed.message)) {
        const message = params.parsed.message;
        const content = Array.isArray(message.content) ? message.content : [];
        for (const block of content) {
            if (!isRecord(block) || block.type !== "tool_result") {
                continue;
            }
            const toolCallId = typeof block.tool_use_id === "string" ? block.tool_use_id.trim() : "";
            if (!toolCallId) {
                continue;
            }
            emitToolResultOnce(tracker, toolCallId, block.is_error === true, block.content, params.onToolResult);
        }
    }
}
export function createThinkingTracker() {
    return {
        streamedByIndex: new Map(),
        emittedText: "",
        nextSyntheticBlockIndex: 0,
        progressTokens: 0,
    };
}
function resetThinkingBlockState(tracker) {
    tracker.streamedByIndex.clear();
    tracker.emittedText = "";
    tracker.currentSyntheticBlockIndex = undefined;
    tracker.nextSyntheticBlockIndex = 0;
    tracker.progressTokens = 0;
}
function resetThinkingTrackerForMessage(tracker, messageId) {
    if (messageId && messageId === tracker.currentMessageId) {
        return;
    }
    if (messageId && tracker.currentMessageId === undefined) {
        tracker.currentMessageId = messageId;
        return;
    }
    // Anthropic content-block indexes restart at 0 for each message, so a prior
    // tool-round message's per-index thinking must not bleed into the next one.
    resetThinkingBlockState(tracker);
    tracker.currentMessageId = messageId;
}
function beginClaudeContentBlock(tracker, index) {
    if (typeof index === "number") {
        tracker.currentSyntheticBlockIndex = index;
        tracker.nextSyntheticBlockIndex = Math.max(tracker.nextSyntheticBlockIndex, index + 1);
        return;
    }
    if (index !== undefined) {
        tracker.currentSyntheticBlockIndex = undefined;
        return;
    }
    tracker.currentSyntheticBlockIndex = tracker.nextSyntheticBlockIndex;
    tracker.nextSyntheticBlockIndex += 1;
}
function stopClaudeContentBlock(tracker) {
    tracker.currentSyntheticBlockIndex = undefined;
}
function resolveClaudeContentBlockIndex(tracker, index) {
    if (typeof index === "number") {
        tracker.nextSyntheticBlockIndex = Math.max(tracker.nextSyntheticBlockIndex, index + 1);
        return index;
    }
    if (index !== undefined) {
        return null;
    }
    return tracker.currentSyntheticBlockIndex ?? null;
}
function assembleThinkingTextByIndex(streamedByIndex) {
    return [...streamedByIndex.entries()]
        .toSorted(([left], [right]) => left - right)
        .map(([, text]) => text)
        .join("");
}
function emitClaudeThinking(tracker, index, streamed, delta, onThinkingDelta) {
    tracker.streamedByIndex.set(index, `${streamed}${delta}`);
    tracker.emittedText = assembleThinkingTextByIndex(tracker.streamedByIndex);
    onThinkingDelta({ text: tracker.emittedText, delta, isReasoningSnapshot: true });
}
function readThinkingProgressTokens(delta) {
    if (delta.type !== "thinking_delta" || delta.thinking !== "") {
        return undefined;
    }
    return asPositiveFiniteNumber(delta.estimated_tokens);
}
function emitClaudeThinkingProgress(tracker, progressTokensDelta, onThinkingProgress) {
    tracker.progressTokens += progressTokensDelta;
    onThinkingProgress({ progressTokens: tracker.progressTokens });
}
export function dispatchClaudeCliThinking(params) {
    if (!supportsCliJsonlToolEvents(params) || isClaudeSubagentRecord(params.parsed)) {
        return;
    }
    const tracker = params.tracker;
    if (params.parsed.type === "stream_event" && isRecord(params.parsed.event)) {
        const event = params.parsed.event;
        if (event.type === "message_start") {
            const message = isRecord(event.message) ? event.message : undefined;
            resetThinkingTrackerForMessage(tracker, typeof message?.id === "string" ? message.id : undefined);
            return;
        }
        if (event.type === "content_block_start") {
            beginClaudeContentBlock(tracker, event.index);
            return;
        }
        if (event.type === "content_block_stop") {
            stopClaudeContentBlock(tracker);
            return;
        }
        if (event.type !== "content_block_delta" || !isRecord(event.delta)) {
            return;
        }
        // Thinking state is per content-block; when the CLI omits indexes, the
        // surrounding block start/stop stream supplies the ordering slot.
        const blockIndex = resolveClaudeContentBlockIndex(tracker, event.index);
        if (blockIndex === null) {
            return;
        }
        const progressTokensDelta = readThinkingProgressTokens(event.delta);
        if (progressTokensDelta !== undefined && params.onThinkingProgress) {
            emitClaudeThinkingProgress(tracker, progressTokensDelta, params.onThinkingProgress);
            return;
        }
        // signature_delta carries opaque continuation material; the Claude CLI owns
        // its own session transcript, so it never enters the thinking text lane.
        if (event.delta.type !== "thinking_delta" || typeof event.delta.thinking !== "string") {
            return;
        }
        if (!event.delta.thinking) {
            return;
        }
        if (!params.onThinkingDelta) {
            return;
        }
        const streamed = tracker.streamedByIndex.get(blockIndex) ?? "";
        emitClaudeThinking(tracker, blockIndex, streamed, event.delta.thinking, params.onThinkingDelta);
        return;
    }
    if (params.parsed.type === "assistant" && isRecord(params.parsed.message)) {
        resetThinkingTrackerForMessage(tracker, typeof params.parsed.message.id === "string" ? params.parsed.message.id : undefined);
        const content = Array.isArray(params.parsed.message.content)
            ? params.parsed.message.content
            : [];
        for (const [index, block] of content.entries()) {
            // redacted_thinking blocks are opaque provider material with no text lane.
            if (!isRecord(block) || block.type !== "thinking" || typeof block.thinking !== "string") {
                continue;
            }
            if (!params.onThinkingDelta) {
                continue;
            }
            tracker.streamedByIndex.set(index, block.thinking);
            const text = assembleThinkingTextByIndex(tracker.streamedByIndex);
            if (text === tracker.emittedText) {
                continue;
            }
            tracker.emittedText = text;
            params.onThinkingDelta({ text, delta: block.thinking, isReasoningSnapshot: true });
        }
    }
}
export function dispatchGeminiCliStreamingToolEvent(params) {
    if (!isGeminiStreamJsonDialect(params)) {
        return;
    }
    if (params.parsed.type === "tool_use") {
        const toolCallId = typeof params.parsed.tool_id === "string" ? params.parsed.tool_id.trim() : "";
        const name = typeof params.parsed.tool_name === "string" ? params.parsed.tool_name.trim() : "";
        if (!toolCallId || !name) {
            return;
        }
        const args = isRecord(params.parsed.parameters) ? params.parsed.parameters : {};
        emitToolStartOnce(params.tracker, toolCallId, name, "tool_use", args, params.onToolUseStart);
        return;
    }
    if (params.parsed.type === "tool_result") {
        const toolCallId = typeof params.parsed.tool_id === "string" ? params.parsed.tool_id.trim() : "";
        if (!toolCallId) {
            return;
        }
        const result = params.parsed.status === "error" && isRecord(params.parsed.error)
            ? params.parsed.error
            : params.parsed.output;
        emitToolResultOnce(params.tracker, toolCallId, params.parsed.status === "error", result, params.onToolResult);
    }
}
export function partitionLeadingTaggedReasoning(text, final) {
    const first = text.search(/\S/u);
    if (first === -1) {
        return final ? { pending: false, reasoningText: "", visibleText: text } : { pending: true };
    }
    if (text.charAt(first) !== "<") {
        return { pending: false, reasoningText: "", visibleText: text };
    }
    const scan = scanReasoningTags(text, final);
    let depth = 0;
    let end = -1;
    for (const tag of scan.tags) {
        if (depth === 0) {
            const expectedStart = end === -1 ? first : end;
            if (text.slice(expectedStart, tag.index).trim() || tag.isClose || tag.isSelfClosing) {
                break;
            }
        }
        depth += tag.isClose ? -1 : tag.isSelfClosing ? 0 : 1;
        if (depth === 0 && tag.isClose) {
            end = tag.index + tag.text.length;
        }
    }
    const pendingTagAfterBlock = end !== -1 && scan.pendingStart !== undefined && !text.slice(end, scan.pendingStart).trim();
    if (end === -1) {
        const pendingLeadingTag = scan.pendingStart !== undefined && !text.slice(first, scan.pendingStart).trim();
        return !final && (depth > 0 || pendingLeadingTag)
            ? { pending: true }
            : { pending: false, reasoningText: "", visibleText: text };
    }
    if (!final && (depth > 0 || pendingTagAfterBlock || !text.slice(end).trim())) {
        return { pending: true };
    }
    const partitioner = createReasoningTagTextPartitioner();
    const deltas = [...partitioner.pushVisible(text.slice(0, end)), ...partitioner.flush()];
    const reasoningText = deltas
        .filter((delta) => delta.kind === "thinking")
        .map((delta) => delta.text)
        .join("");
    return reasoningText
        ? { pending: false, reasoningText, visibleText: text.slice(end) }
        : { pending: false, reasoningText: "", visibleText: text };
}
export function createLeadingTaggedReasoningRouter() {
    let pending = "";
    let settled = false;
    const consume = (chunk, final) => {
        if (settled) {
            return chunk ? [{ kind: "text", text: chunk }] : [];
        }
        pending += chunk;
        const result = partitionLeadingTaggedReasoning(pending, final);
        if (result.pending) {
            return [];
        }
        settled = true;
        pending = "";
        return [
            ...(result.reasoningText
                ? [{ kind: "thinking", text: result.reasoningText }]
                : []),
            ...(result.visibleText ? [{ kind: "text", text: result.visibleText }] : []),
        ];
    };
    return {
        push: (chunk) => consume(chunk, false),
        finish: () => consume("", true),
    };
}
/** Creates a stateful parser for streaming JSONL CLI backend output. */
