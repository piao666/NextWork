import { asOptionalObjectRecord, asOptionalRecord as readRecordField, } from "@openclaw/normalization-core/record-coerce";
import { readStringValue } from "@openclaw/normalization-core/string-coerce";
import { emitAgentActivityEvent, } from "../infra/agent-activity-events.js";
import { emitAgentEvent } from "../infra/agent-events.js";
import { extractLiveExecOutput } from "./embedded-agent-subscribe.handlers.tools.results.js";
import { buildCommandItemId, buildCommandItemTitle, buildToolItemId, buildToolItemTitle, emitAgentEventCallbackBestEffort, emitTrackedItemEvent, isExecToolName, } from "./embedded-agent-subscribe.handlers.tools.start.js";
import { capLiveExecResult, sanitizeToolResult, truncateLiveExecOutput, } from "./embedded-agent-tool-results.js";
import { normalizeToolPolicyName } from "./tool-policy.js";
const LIVE_EXEC_UPDATE_MIN_INTERVAL_MS = 250;
function readChannelToolProgress(result) {
    const progress = readRecordField(asOptionalObjectRecord(result)?.progress);
    // Only typed progress crosses into UI; tool output/details may contain private data.
    if (progress?.visibility !== "channel" || progress.privacy !== "public") {
        return undefined;
    }
    const text = readStringValue(progress.text)?.trim();
    if (!text) {
        return undefined;
    }
    return { text: truncateLiveExecOutput(text) };
}
function shouldEmitLiveExecUpdate(ctx, toolCallId) {
    const now = Date.now();
    const state = ctx.state.execLiveUpdateStateById ?? new Map();
    ctx.state.execLiveUpdateStateById = state;
    const previous = state.get(toolCallId);
    if (previous && now - previous.lastEmittedAtMs < LIVE_EXEC_UPDATE_MIN_INTERVAL_MS) {
        return false;
    }
    state.set(toolCallId, { lastEmittedAtMs: now });
    return true;
}
/** Handles partial tool output and emits throttled live UI updates. */
export function handleToolExecutionUpdate(ctx, evt) {
    const toolName = normalizeToolPolicyName(evt.toolName);
    const toolCallId = evt.toolCallId;
    const hideFromChannelProgress = evt.hideFromChannelProgress === true;
    const partial = evt.partialResult;
    const sanitized = sanitizeToolResult(partial);
    const isExecTool = isExecToolName(toolName);
    const liveResult = isExecTool ? capLiveExecResult(sanitized) : sanitized;
    const toolProgress = isExecTool ? undefined : readChannelToolProgress(liveResult);
    // Typed progress already has a sanitized path; suppress duplicate raw previews.
    const emitDetailedLiveUpdate = !toolProgress && (!isExecTool || shouldEmitLiveExecUpdate(ctx, toolCallId));
    if (emitDetailedLiveUpdate) {
        emitAgentEvent({
            runId: ctx.params.runId,
            stream: "tool",
            data: {
                phase: "update",
                name: toolName,
                toolCallId,
                partialResult: liveResult,
                ...(hideFromChannelProgress ? { hideFromChannelProgress: true } : {}),
            },
        });
    }
    const itemData = {
        itemId: buildToolItemId(toolCallId),
        phase: "update",
        kind: "tool",
        title: buildToolItemTitle(toolName, ctx.state.toolMetaById.get(toolCallId)?.meta),
        status: "running",
        name: toolName,
        toolCallId,
        commandBearing: ctx.state.toolMetaById.get(toolCallId)?.commandBearing,
        ...(hideFromChannelProgress ? { hideFromChannelProgress: true } : {}),
        ...(ctx.state.toolMetaById.get(toolCallId)?.commandBearing && !isExecTool
            ? { suppressChannelProgress: true }
            : {}),
        ...(toolProgress
            ? { progressText: toolProgress.text }
            : { meta: ctx.state.toolMetaById.get(toolCallId)?.meta }),
    };
    emitTrackedItemEvent(ctx, itemData);
    if (!toolProgress) {
        emitAgentEventCallbackBestEffort(ctx, {
            stream: "tool",
            data: {
                phase: "update",
                name: toolName,
                toolCallId,
                ...(hideFromChannelProgress ? { hideFromChannelProgress: true } : {}),
            },
        });
    }
    if (isExecTool) {
        const output = extractLiveExecOutput(liveResult);
        const commandData = {
            itemId: buildCommandItemId(toolCallId),
            phase: "update",
            kind: "command",
            title: buildCommandItemTitle(toolName, ctx.state.toolMetaById.get(toolCallId)?.meta),
            status: "running",
            name: toolName,
            meta: ctx.state.toolMetaById.get(toolCallId)?.meta,
            toolCallId,
            ...(emitDetailedLiveUpdate && output ? { progressText: output } : {}),
        };
        emitTrackedItemEvent(ctx, commandData);
        if (emitDetailedLiveUpdate && output) {
            const outputData = {
                itemId: commandData.itemId,
                phase: "delta",
                title: commandData.title,
                toolCallId,
                name: toolName,
                output,
                status: "running",
            };
            emitAgentActivityEvent({
                runId: ctx.params.runId,
                ...(ctx.params.sessionKey ? { sessionKey: ctx.params.sessionKey } : {}),
                stream: "command_output",
                data: outputData,
            });
            emitAgentEventCallbackBestEffort(ctx, {
                stream: "command_output",
                data: outputData,
            });
        }
    }
}
