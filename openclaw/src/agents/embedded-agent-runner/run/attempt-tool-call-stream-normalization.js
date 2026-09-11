/** Normalizes live streamed tool-call names, ids, and unknown-tool loops. */
import { randomUUID } from "node:crypto";
import { stripCompactionReplayCheckpointInPlace } from "@openclaw/ai/transports";
import { visitObjectContentBlocks } from "../../../shared/message-content-blocks.js";
import { normalizeToolPolicyName } from "../../tool-policy.js";
import { isRunnerToolCallBlockType } from "./attempt-tool-call-block-type.js";
import { resolveToolCallName } from "./attempt-tool-call-name-resolution.js";
import { wrapStreamObjectEvents } from "./stream-wrapper.js";
const BLANK_TOOL_CALL_NAME_DESCRIPTION = "blank tool name";
function createStandaloneTextToolCallId() {
    return `call_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
}
function normalizeToolCallIdsInMessage(message, fallbackIdByContentIndex) {
    if (!message || typeof message !== "object") {
        return;
    }
    const content = message.content;
    if (!Array.isArray(content)) {
        return;
    }
    const usedIds = new Set();
    for (const block of content) {
        if (!block || typeof block !== "object") {
            continue;
        }
        const typedBlock = block;
        if (!isRunnerToolCallBlockType(typedBlock.type) || typeof typedBlock.id !== "string") {
            continue;
        }
        const trimmedId = typedBlock.id.trim();
        if (!trimmedId) {
            continue;
        }
        usedIds.add(trimmedId);
    }
    const assignedIds = new Set();
    for (const [contentIndex, block] of content.entries()) {
        if (!block || typeof block !== "object") {
            continue;
        }
        const typedBlock = block;
        if (!isRunnerToolCallBlockType(typedBlock.type)) {
            continue;
        }
        if (typeof typedBlock.id === "string") {
            const trimmedId = typedBlock.id.trim();
            if (trimmedId) {
                if (!assignedIds.has(trimmedId)) {
                    if (typedBlock.id !== trimmedId) {
                        typedBlock.id = trimmedId;
                    }
                    assignedIds.add(trimmedId);
                    continue;
                }
            }
        }
        let fallbackId = fallbackIdByContentIndex[contentIndex];
        while (!fallbackId || usedIds.has(fallbackId) || assignedIds.has(fallbackId)) {
            fallbackId = createStandaloneTextToolCallId();
        }
        fallbackIdByContentIndex[contentIndex] = fallbackId;
        typedBlock.id = fallbackId;
        usedIds.add(fallbackId);
        assignedIds.add(fallbackId);
    }
}
function trimWhitespaceFromToolCallNamesInMessage(message, allowedToolNames, fallbackIdByContentIndex) {
    visitObjectContentBlocks(message, (block) => {
        const typedBlock = block;
        if (!isRunnerToolCallBlockType(typedBlock.type)) {
            return;
        }
        const rawId = typeof typedBlock.id === "string" ? typedBlock.id : undefined;
        if (typeof typedBlock.name === "string") {
            const normalized = resolveToolCallName(typedBlock.name, allowedToolNames, rawId);
            if (normalized !== null && normalized !== typedBlock.name) {
                typedBlock.name = normalized;
            }
            return;
        }
        const inferred = resolveToolCallName("", allowedToolNames, rawId);
        if (inferred) {
            typedBlock.name = inferred;
        }
    });
    normalizeToolCallIdsInMessage(message, fallbackIdByContentIndex);
}
function classifyToolCallMessage(message, allowedToolNames) {
    if (!message || typeof message !== "object") {
        return { kind: "none" };
    }
    const content = message.content;
    if (!Array.isArray(content)) {
        return { kind: "none" };
    }
    let unknownToolName;
    let sawToolCall = false;
    let sawAllowedToolCall = false;
    let sawIncompleteToolCall = false;
    let sawBlankStringToolCall = false;
    const hasAllowedToolNames = Boolean(allowedToolNames && allowedToolNames.size > 0);
    for (const block of content) {
        if (!block || typeof block !== "object") {
            continue;
        }
        const typedBlock = block;
        if (!isRunnerToolCallBlockType(typedBlock.type)) {
            continue;
        }
        sawToolCall = true;
        const rawBlockName = typedBlock.name;
        const hasStringName = typeof rawBlockName === "string";
        const rawName = hasStringName ? rawBlockName.trim() : "";
        if (!rawName) {
            if (hasStringName) {
                sawBlankStringToolCall = true;
            }
            else {
                sawIncompleteToolCall = true;
            }
            continue;
        }
        if (!hasAllowedToolNames) {
            continue;
        }
        if (resolveToolCallName(rawName, allowedToolNames, undefined, true)) {
            sawAllowedToolCall = true;
            continue;
        }
        const normalizedUnknownToolName = normalizeToolPolicyName(rawName);
        if (!unknownToolName) {
            unknownToolName = normalizedUnknownToolName;
            continue;
        }
        if (unknownToolName !== normalizedUnknownToolName) {
            sawIncompleteToolCall = true;
        }
    }
    if (!sawToolCall) {
        return { kind: "none" };
    }
    if (!hasAllowedToolNames) {
        return sawBlankStringToolCall
            ? { kind: "malformed", toolName: BLANK_TOOL_CALL_NAME_DESCRIPTION }
            : { kind: "none" };
    }
    if (sawAllowedToolCall) {
        return { kind: "allowed" };
    }
    if (sawBlankStringToolCall && !sawIncompleteToolCall && unknownToolName === undefined) {
        return { kind: "malformed", toolName: BLANK_TOOL_CALL_NAME_DESCRIPTION };
    }
    if (sawIncompleteToolCall) {
        return { kind: "incomplete" };
    }
    return unknownToolName ? { kind: "unknown", toolName: unknownToolName } : { kind: "incomplete" };
}
function rewriteUnknownToolLoopMessage(message, toolName) {
    if (!message || typeof message !== "object") {
        return;
    }
    message.content = [
        {
            type: "text",
            text: `I can't use the tool "${toolName}" here because it isn't available. I need to stop retrying it and answer without that tool.`,
        },
    ];
    stripCompactionReplayCheckpointInPlace(message);
}
function guardUnknownToolLoopInMessage(message, state, params) {
    const toolCallState = classifyToolCallMessage(message, params.allowedToolNames);
    if (toolCallState.kind === "allowed") {
        if (params.resetOnAllowedTool === true) {
            state.lastUnknownToolName = undefined;
            state.count = 0;
        }
        return false;
    }
    if (toolCallState.kind === "malformed") {
        if (params.rewriteMalformedBlankToolName === true) {
            rewriteUnknownToolLoopMessage(message, toolCallState.toolName);
            return true;
        }
        if (params.countAttempt && params.resetOnMissingUnknownTool !== false) {
            state.lastUnknownToolName = undefined;
            state.count = 0;
        }
        return false;
    }
    const threshold = params.threshold;
    if (threshold === undefined || threshold <= 0) {
        return false;
    }
    if (toolCallState.kind !== "unknown") {
        if (params.countAttempt && params.resetOnMissingUnknownTool !== false) {
            state.lastUnknownToolName = undefined;
            state.count = 0;
        }
        return false;
    }
    const unknownToolName = toolCallState.toolName;
    if (!params.countAttempt) {
        // Partial stream events can rewrite after the threshold, but only final
        // messages advance the loop counter.
        if (state.lastUnknownToolName === unknownToolName && state.count > threshold) {
            rewriteUnknownToolLoopMessage(message, unknownToolName);
        }
        return false;
    }
    if (message && typeof message === "object") {
        if (state.countedMessages.has(message)) {
            if (state.lastUnknownToolName === unknownToolName && state.count > threshold) {
                rewriteUnknownToolLoopMessage(message, unknownToolName);
            }
            return true;
        }
        state.countedMessages.add(message);
    }
    if (state.lastUnknownToolName === unknownToolName) {
        state.count += 1;
    }
    else {
        state.lastUnknownToolName = unknownToolName;
        state.count = 1;
    }
    if (state.count > threshold) {
        rewriteUnknownToolLoopMessage(message, unknownToolName);
    }
    return true;
}
function wrapStreamTrimToolCallNames(stream, allowedToolNames, options) {
    const unknownToolGuardState = options?.state ?? {
        count: 0,
        countedMessages: new WeakSet(),
    };
    // Provider-omitted ids are only message-local. Reuse one generated id per
    // content position across this response's partial/final projections, while a
    // later assistant response gets a fresh namespace and cannot alias it.
    const fallbackIdByContentIndex = [];
    let streamAttemptAlreadyCounted = false;
    const originalResult = stream.result.bind(stream);
    stream.result = async () => {
        const message = await originalResult();
        trimWhitespaceFromToolCallNamesInMessage(message, allowedToolNames, fallbackIdByContentIndex);
        guardUnknownToolLoopInMessage(message, unknownToolGuardState, {
            allowedToolNames,
            threshold: options?.unknownToolThreshold,
            countAttempt: !streamAttemptAlreadyCounted,
            resetOnAllowedTool: true,
            rewriteMalformedBlankToolName: true,
        });
        return message;
    };
    wrapStreamObjectEvents(stream, (event) => {
        trimWhitespaceFromToolCallNamesInMessage(event.partial, allowedToolNames, fallbackIdByContentIndex);
        trimWhitespaceFromToolCallNamesInMessage(event.message, allowedToolNames, fallbackIdByContentIndex);
        if (event.message && typeof event.message === "object") {
            const countedStreamAttempt = guardUnknownToolLoopInMessage(event.message, unknownToolGuardState, {
                allowedToolNames,
                threshold: options?.unknownToolThreshold,
                countAttempt: !streamAttemptAlreadyCounted,
                resetOnAllowedTool: true,
                resetOnMissingUnknownTool: false,
            });
            streamAttemptAlreadyCounted ||= countedStreamAttempt;
        }
        guardUnknownToolLoopInMessage(event.partial, unknownToolGuardState, {
            allowedToolNames,
            threshold: options?.unknownToolThreshold,
            countAttempt: false,
        });
    });
    return stream;
}
/** Normalizes streamed tool-call names and guards repeated unknown-tool loops. */
export function wrapStreamFnTrimToolCallNames(baseFn, allowedToolNames, guardOptions) {
    const unknownToolGuardState = {
        count: 0,
        countedMessages: new WeakSet(),
    };
    return (model, context, streamOptions) => {
        const maybeStream = baseFn(model, context, streamOptions);
        if (maybeStream && typeof maybeStream === "object" && "then" in maybeStream) {
            return Promise.resolve(maybeStream).then((stream) => wrapStreamTrimToolCallNames(stream, allowedToolNames, {
                unknownToolThreshold: guardOptions?.unknownToolThreshold,
                state: unknownToolGuardState,
            }));
        }
        return wrapStreamTrimToolCallNames(maybeStream, allowedToolNames, {
            unknownToolThreshold: guardOptions?.unknownToolThreshold,
            state: unknownToolGuardState,
        });
    };
}
