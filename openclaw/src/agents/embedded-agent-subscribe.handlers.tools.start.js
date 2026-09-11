import { isPromiseLike } from "@openclaw/normalization-core/promise-like";
import { normalizeOptionalLowercaseString, readStringValue, } from "@openclaw/normalization-core/string-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { resolveControlUiSessionLinkBase } from "../config/control-ui-link-base.js";
import { emitAgentActivityEvent } from "../infra/agent-activity-events.js";
import { emitAgentEvent } from "../infra/agent-events.js";
import { isDeliverableMessageChannel } from "../utils/message-channel-normalize.js";
import { REQUIRED_PARAM_GROUPS } from "./agent-tools.params.js";
import { sanitizeForConsole } from "./console-sanitize.js";
import { extractMessagingToolSend } from "./embedded-agent-messaging-extraction.js";
import { isMessagingTool, isMessagingToolSendAction, isMessagingToolTargetEvidenceAction, } from "./embedded-agent-messaging.js";
import { runBestEffortCallback } from "./embedded-agent-subscribe.callback.js";
import { applyCurrentMessageProvider, readMessagingText, } from "./embedded-agent-subscribe.handlers.tools.results.js";
import { collectMessagingMediaUrlsFromRecord } from "./embedded-agent-tool-media.js";
import { sanitizeToolArgs } from "./embedded-agent-tool-results.js";
import { buildAgentHarnessQuestionPromptPayload } from "./harness/user-input-bridge.js";
import { inferToolMetaFromArgsCore, isCommandBearingToolCall } from "./tool-display.js";
import { resolveFileMutationToolName } from "./tool-mutation-names.js";
import { buildToolMutationState } from "./tool-mutation.js";
import { normalizeToolPolicyName } from "./tool-policy.js";
import { cancelAskUserPromptDelivery, normalizeAskUserParams, reserveAskUserPromptDelivery, settleAskUserPromptDelivery, waitForAskUserPromptReady, } from "./tools/ask-user-tool.js";
import { normalizeSecretsRequestParams } from "./tools/secrets-tool.js";
const TRACE_REQUIRED_PARAM_GROUPS = {
    read: [{ keys: ["path", "file_path"], label: "path" }],
    write: REQUIRED_PARAM_GROUPS.write,
    edit: REQUIRED_PARAM_GROUPS.edit,
};
function reserveQuestionPromptDelivery(toolName, toolCallId, sessionKey, runId, agentId, args) {
    try {
        const { questions, timeoutSeconds } = toolName === "secrets" ? normalizeSecretsRequestParams(args) : normalizeAskUserParams(args);
        const reservation = reserveAskUserPromptDelivery({
            toolCallId,
            sessionKey,
            runId,
            agentId,
            questions,
            timeoutSeconds,
        });
        if (!reservation) {
            return undefined;
        }
        return reservation;
    }
    catch {
        // Argument validation owns malformed calls; do not deliver an unusable prompt first.
        return undefined;
    }
}
function getRequiredParamGroupsForTool(toolName) {
    return TRACE_REQUIRED_PARAM_GROUPS[toolName];
}
function collectMissingRequiredParamLabels(toolName, args) {
    const groups = getRequiredParamGroupsForTool(toolName);
    if (!groups?.length) {
        return [];
    }
    const record = args && typeof args === "object" ? args : undefined;
    if (!record) {
        return groups.map((group) => group.label ?? group.keys.join(" or "));
    }
    return groups
        .filter((group) => {
        const satisfied = group.validator?.(record) ??
            group.keys.some((key) => {
                const value = record[key];
                return typeof value === "string" && (group.allowEmpty || value.trim().length > 0);
            });
        return !satisfied;
    })
        .map((group) => group.label ?? group.keys.join(" or "));
}
function buildToolExecutionStartTraceMeta(params) {
    const args = params.args;
    const argsType = Array.isArray(args) ? "array" : typeof args;
    const argsKeys = args && typeof args === "object" && !Array.isArray(args)
        ? Object.keys(args).toSorted()
        : undefined;
    const requiredParamsMissing = collectMissingRequiredParamLabels(params.toolName, args);
    return {
        event: "embedded_tool_execution_start",
        tags: ["tool_start", "embedded", "trace"],
        runId: params.ctx.params.runId,
        toolName: params.toolName,
        toolCallId: params.toolCallId,
        argsType,
        ...(argsKeys?.length ? { argsKeys } : {}),
        ...(params.ctx.params.sessionKey ? { sessionKey: params.ctx.params.sessionKey } : {}),
        ...(params.ctx.params.sessionId ? { sessionId: params.ctx.params.sessionId } : {}),
        ...(params.ctx.params.agentId ? { agentId: params.ctx.params.agentId } : {}),
        ...(requiredParamsMissing.length ? { requiredParamsMissing } : {}),
    };
}
function traceToolExecutionStart(params) {
    if (!params.ctx.log.trace || params.ctx.log.isEnabled?.("trace") !== true) {
        return;
    }
    params.ctx.log.trace("embedded run tool start", buildToolExecutionStartTraceMeta({
        ctx: params.ctx,
        toolName: params.toolName,
        toolCallId: params.toolCallId,
        args: params.args,
    }));
}
const TOOL_START_WARNING_PREVIEW_MAX_CHARS = 200;
function buildToolStartWarningArgsPreview(rawArgsPreview) {
    if (rawArgsPreview == null) {
        return undefined;
    }
    // Bound before regex normalization so malformed tool args cannot make warning work unbounded.
    const wasTruncated = rawArgsPreview.length > TOOL_START_WARNING_PREVIEW_MAX_CHARS;
    const bounded = truncateUtf16Safe(rawArgsPreview, TOOL_START_WARNING_PREVIEW_MAX_CHARS);
    const preview = sanitizeForConsole(bounded, TOOL_START_WARNING_PREVIEW_MAX_CHARS);
    return wasTruncated && preview ? `${preview}…` : preview;
}
/** Track tool execution start data for after_tool_call hook. */
export const toolStartData = new Map();
export function buildToolStartKey(runId, toolCallId) {
    return `${runId}:${toolCallId}`;
}
/** Returns the number of active tool executions tracked for one embedded run. */
export function countActiveToolExecutions(runId) {
    const prefix = `${runId}:`;
    let count = 0;
    for (const key of toolStartData.keys()) {
        if (key.startsWith(prefix)) {
            count += 1;
        }
    }
    return count;
}
/** Cleans up tool start data for a run that has been unsubscribed or aborted. */
export function cleanupRunToolStartData(runId) {
    const prefix = `${runId}:`;
    for (const key of toolStartData.keys()) {
        if (key.startsWith(prefix)) {
            toolStartData.delete(key);
        }
    }
}
export function buildToolCallSummary(toolName, args, meta, instanceReplaySafe, ownerKey, structuredReplaySafe) {
    const mutation = buildToolMutationState(toolName, args, ownerKey ? { ownerKey } : undefined);
    return {
        meta,
        commandBearing: isCommandBearingToolCall(toolName, args),
        instanceReplaySafe,
        mutatingAction: mutation.mutatingAction,
        ...(ownerKey ? { ownerKey } : {}),
        replaySafe: (instanceReplaySafe && !mutation.mutatingAction) ||
            (structuredReplaySafe && mutation.replaySafe),
    };
}
export function buildToolItemId(toolCallId) {
    return `tool:${toolCallId}`;
}
export function buildToolItemTitle(toolName, meta) {
    return meta ? `${toolName} ${meta}` : toolName;
}
export function isExecToolName(toolName) {
    return toolName === "exec" || toolName === "bash";
}
export function buildCommandItemId(toolCallId) {
    return `command:${toolCallId}`;
}
export function buildPatchItemId(toolCallId) {
    return `patch:${toolCallId}`;
}
export function buildCommandItemTitle(toolName, meta) {
    return meta ? `command ${meta}` : `${toolName} command`;
}
export function buildPatchItemTitle(meta) {
    return meta ? `patch ${meta}` : "apply patch";
}
export function emitTrackedItemEvent(ctx, itemData) {
    if (itemData.phase === "start") {
        ctx.state.itemActiveIds.add(itemData.itemId);
        ctx.state.itemStartedCount += 1;
    }
    else if (itemData.phase === "end") {
        ctx.state.itemActiveIds.delete(itemData.itemId);
        ctx.state.itemCompletedCount += 1;
    }
    emitAgentActivityEvent({
        runId: ctx.params.runId,
        ...(ctx.params.sessionKey ? { sessionKey: ctx.params.sessionKey } : {}),
        stream: "item",
        data: itemData,
    });
    emitAgentEventCallbackBestEffort(ctx, {
        stream: "item",
        data: itemData,
    });
}
function emitExecutionPhaseBestEffort(ctx, info) {
    runBestEffortCallback({
        label: "tool execution phase",
        log: ctx.log,
        callback: () => ctx.params.onExecutionPhase?.(info),
    });
}
export function emitAgentEventCallbackBestEffort(ctx, event) {
    runBestEffortCallback({
        label: "tool agent event",
        log: ctx.log,
        callback: () => ctx.params.onAgentEvent?.(event),
    });
}
function extendExecMeta(toolName, args, meta) {
    const normalized = normalizeOptionalLowercaseString(toolName);
    if (normalized !== "exec" && normalized !== "bash") {
        return meta;
    }
    if (!args || typeof args !== "object") {
        return meta;
    }
    const record = args;
    const flags = [];
    if (record.pty === true) {
        flags.push("pty");
    }
    if (record.elevated === true) {
        flags.push("elevated");
    }
    if (flags.length === 0) {
        return meta;
    }
    const suffix = flags.join(" · ");
    return meta ? `${meta} · ${suffix}` : suffix;
}
/** Handles a tool-execution start event and emits UI/telemetry start state. */
export function handleToolExecutionStart(ctx, evt) {
    const startToolName = normalizeToolPolicyName(evt.toolName);
    ctx.state.liveEditDiffStateById.delete(evt.toolCallId);
    const isQuestionTool = startToolName === "ask_user" ||
        (startToolName === "secrets" &&
            evt.args !== null &&
            typeof evt.args === "object" &&
            "action" in evt.args &&
            evt.args.action === "request");
    const questionPromptReservation = isQuestionTool &&
        ctx.params.onToolResult &&
        // Native credential cards arrive through question.requested, not a public link.
        (startToolName === "ask_user" || isDeliverableMessageChannel(ctx.params.messageChannel ?? ""))
        ? reserveQuestionPromptDelivery(startToolName === "ask_user" ? "ask_user" : "secrets", evt.toolCallId, ctx.params.sessionKey, ctx.params.runId, ctx.params.agentId, evt.args)
        : undefined;
    const cancelQuestionPromptReservation = () => {
        if (questionPromptReservation) {
            cancelAskUserPromptDelivery(evt.toolCallId, ctx.params.sessionKey, ctx.params.runId, ctx.params.agentId);
        }
    };
    const continueAfterBlockReplyFlush = () => {
        let onBlockReplyFlushResult;
        try {
            onBlockReplyFlushResult = ctx.params.onBlockReplyFlush?.({
                reason: "tool_start",
                assistantMessageIndex: ctx.state.assistantMessageIndex,
            });
        }
        catch (error) {
            cancelQuestionPromptReservation();
            throw error;
        }
        if (isPromiseLike(onBlockReplyFlushResult)) {
            return onBlockReplyFlushResult.then(() => continueToolExecutionStart(), (error) => {
                cancelQuestionPromptReservation();
                throw error;
            });
        }
        return continueToolExecutionStart();
    };
    const continueToolExecutionStart = () => {
        const rawToolName = evt.toolName;
        const toolName = normalizeToolPolicyName(rawToolName);
        const hideFromChannelProgress = evt.hideFromChannelProgress === true;
        const toolCallId = evt.toolCallId;
        const args = evt.args;
        const runId = ctx.params.runId;
        ctx.state.toolExecutionSinceLastBlockReply = true;
        emitExecutionPhaseBestEffort(ctx, {
            phase: "tool_execution_started",
            tool: toolName,
            toolCallId,
            source: "embedded-agent",
        });
        const startedAt = Date.now();
        toolStartData.set(buildToolStartKey(runId, toolCallId), {
            startTime: startedAt,
            args,
            ...(ctx.params.hasRepliedRef
                ? { hasRepliedRef: { value: ctx.params.hasRepliedRef.value } }
                : {}),
        });
        traceToolExecutionStart({ ctx, toolName, toolCallId, args });
        if (toolName === "read") {
            const record = args && typeof args === "object" ? args : {};
            const filePathValue = typeof record.path === "string"
                ? record.path
                : typeof record.file_path === "string"
                    ? record.file_path
                    : "";
            const filePath = filePathValue.trim();
            if (!filePath) {
                const argsType = typeof args;
                const rawArgsPreview = readStringValue(args);
                const argsPreview = buildToolStartWarningArgsPreview(rawArgsPreview);
                const safeRunId = sanitizeForConsole(runId) ?? "-";
                const safeSessionKey = sanitizeForConsole(ctx.params.sessionKey);
                const safeSessionId = sanitizeForConsole(ctx.params.sessionId);
                const safeAgentId = sanitizeForConsole(ctx.params.agentId);
                const consoleMessageParts = [
                    "read tool called without path:",
                    `runId=${safeRunId}`,
                    `toolCallId=${sanitizeForConsole(toolCallId) ?? "tool-call"}`,
                    `argsType=${argsType}`,
                ];
                if (safeSessionKey) {
                    consoleMessageParts.push(`sessionKey=${safeSessionKey}`);
                }
                if (safeSessionId) {
                    consoleMessageParts.push(`sessionId=${safeSessionId}`);
                }
                if (safeAgentId) {
                    consoleMessageParts.push(`agentId=${safeAgentId}`);
                }
                if (argsPreview) {
                    consoleMessageParts.push(`argsPreview=${argsPreview}`);
                }
                const consoleMessage = consoleMessageParts.join(" ");
                const message = `read tool called without path: toolCallId=${toolCallId} argsType=${argsType}${argsPreview ? ` argsPreview=${argsPreview}` : ""}`;
                ctx.log.warn(message, {
                    event: "embedded_read_tool_start_warning",
                    tags: ["tool_start", "read", "embedded", "validation"],
                    runId: ctx.params.runId,
                    toolCallId,
                    argsType,
                    ...(safeSessionKey ? { sessionKey: ctx.params.sessionKey } : {}),
                    ...(safeSessionId ? { sessionId: ctx.params.sessionId } : {}),
                    ...(safeAgentId ? { agentId: ctx.params.agentId } : {}),
                    ...(argsPreview ? { argsPreview } : {}),
                    consoleMessage,
                });
            }
        }
        const meta = extendExecMeta(toolName, args, inferToolMetaFromArgsCore(toolName, args, {
            detailMode: ctx.params.toolProgressDetail ?? "explain",
        }));
        const instanceReplaySafe = evt.replaySafe === true ||
            ctx.params.replaySafeToolNames?.has(rawToolName) === true ||
            ctx.params.replaySafeToolNames?.has(toolName) === true;
        const callSummary = buildToolCallSummary(toolName, args, meta, instanceReplaySafe, ctx.params.sideEffectToolOwners?.get(toolName), false);
        ctx.state.toolMetaById.set(toolCallId, callSummary);
        ctx.log.debug(`embedded run tool start: runId=${ctx.params.runId} tool=${toolName} toolCallId=${toolCallId}`);
        const shouldEmitToolEvents = ctx.shouldEmitToolResult();
        emitAgentEvent({
            runId: ctx.params.runId,
            stream: "tool",
            data: {
                phase: "start",
                name: toolName,
                toolCallId,
                args: sanitizeToolArgs(args),
                ...(hideFromChannelProgress ? { hideFromChannelProgress: true } : {}),
            },
        });
        const itemData = {
            itemId: buildToolItemId(toolCallId),
            phase: "start",
            kind: "tool",
            title: buildToolItemTitle(toolName, meta),
            status: "running",
            name: toolName,
            meta,
            commandBearing: callSummary.commandBearing,
            toolCallId,
            startedAt,
            ...(hideFromChannelProgress ? { hideFromChannelProgress: true } : {}),
            ...(callSummary.commandBearing && !isExecToolName(toolName)
                ? { suppressChannelProgress: true }
                : {}),
        };
        emitTrackedItemEvent(ctx, itemData);
        // Best-effort typing signal; do not block tool summaries on slow emitters.
        emitAgentEventCallbackBestEffort(ctx, {
            stream: "tool",
            data: {
                phase: "start",
                name: toolName,
                toolCallId,
                args: sanitizeToolArgs(args),
                ...(hideFromChannelProgress ? { hideFromChannelProgress: true } : {}),
            },
        });
        if (isExecToolName(toolName)) {
            emitTrackedItemEvent(ctx, {
                itemId: buildCommandItemId(toolCallId),
                phase: "start",
                kind: "command",
                title: buildCommandItemTitle(toolName, meta),
                status: "running",
                name: toolName,
                meta,
                toolCallId,
                startedAt,
            });
        }
        else if (resolveFileMutationToolName(toolName) === "apply_patch") {
            emitTrackedItemEvent(ctx, {
                itemId: buildPatchItemId(toolCallId),
                phase: "start",
                kind: "patch",
                title: buildPatchItemTitle(meta),
                status: "running",
                name: toolName,
                meta,
                toolCallId,
                startedAt,
            });
        }
        if (ctx.params.onToolResult &&
            shouldEmitToolEvents &&
            !ctx.state.toolSummaryById.has(toolCallId)) {
            ctx.state.toolSummaryById.add(toolCallId);
            ctx.emitToolSummary(toolName, meta, callSummary.commandBearing);
        }
        // Track messaging tool sends (pending until confirmed in tool_execution_end).
        if (isMessagingTool(toolName)) {
            const argsRecord = args && typeof args === "object" ? args : {};
            const isMessagingSend = isMessagingToolSendAction(toolName, argsRecord);
            if (isMessagingToolTargetEvidenceAction(toolName, argsRecord)) {
                const telemetryArgs = applyCurrentMessageProvider(toolName, argsRecord, ctx.params.messageChannel);
                const sendTarget = extractMessagingToolSend(toolName, telemetryArgs, {
                    config: ctx.params.config,
                    currentChannelId: ctx.params.currentChannelId,
                    currentMessagingTarget: ctx.params.currentMessagingTarget,
                    currentThreadId: ctx.params.currentThreadId,
                    currentMessageId: ctx.params.currentMessageId,
                    replyToMode: ctx.params.replyToMode,
                    hasRepliedRef: ctx.params.hasRepliedRef,
                });
                if (sendTarget) {
                    ctx.state.pendingMessagingTargets.set(toolCallId, sendTarget);
                }
            }
            if (isMessagingSend) {
                const text = readMessagingText(argsRecord);
                if (text) {
                    ctx.state.pendingMessagingTexts.set(toolCallId, text);
                    ctx.log.debug(`Tracking pending messaging text: tool=${toolName} len=${text.length}`);
                }
                // Track media URLs from messaging tool args (pending until tool_execution_end).
                const mediaUrls = collectMessagingMediaUrlsFromRecord(argsRecord);
                if (mediaUrls.length > 0) {
                    ctx.state.pendingMessagingMediaUrls.set(toolCallId, mediaUrls);
                }
            }
        }
        if (questionPromptReservation) {
            const questionId = questionPromptReservation.questionId;
            void waitForAskUserPromptReady(questionId)
                .then(async (questions) => {
                if (!questions) {
                    return;
                }
                if (toolName === "secrets") {
                    const binding = questions[0]?.secretStore;
                    if (!binding) {
                        return;
                    }
                    const controlUiBase = resolveControlUiSessionLinkBase(ctx.params.config);
                    const text = controlUiBase
                        ? `🔑 Agent requests credential ${binding.name} (${binding.kind}). Reply is disabled for secrets — open to provide it: ${controlUiBase}/ask/${encodeURIComponent(questionId)}`
                        : "Credential request unavailable here: no reachable Control UI link. Open a trusted Control UI or native app and retry, or ask the operator to enable Control UI and configure gateway.publicOrigin. Never send credentials in chat.";
                    // Correlation keeps this durable without adding answer controls or a plaintext claim.
                    await ctx.params.onToolResult?.({ text, channelData: { askUser: { questionId } } });
                    if (!controlUiBase) {
                        // A visible blocker is not a delivered entry form; cancel the pending wait.
                        throw new Error(text);
                    }
                    return;
                }
                return ctx.params.onToolResult?.(buildAgentHarnessQuestionPromptPayload({
                    questionId,
                    questions: questions.map(({ questionId: id, ...question }) => ({
                        ...question,
                        id,
                    })),
                    options: { intro: "Question for you:" },
                }));
            })
                .then(() => settleAskUserPromptDelivery(questionId), (error) => {
                settleAskUserPromptDelivery(questionId, error);
                ctx.log.warn(`failed to deliver ${toolName} prompt: ${String(error)}`);
            });
        }
    };
    // Only the outer provider tool owns the block-reply presentation boundary.
    if (evt.lifecycleProvenance === "nested") {
        return continueToolExecutionStart();
    }
    let flushBlockReplyBufferResult;
    try {
        flushBlockReplyBufferResult = ctx.flushBlockReplyBuffer();
    }
    catch (error) {
        cancelQuestionPromptReservation();
        throw error;
    }
    if (isPromiseLike(flushBlockReplyBufferResult)) {
        return flushBlockReplyBufferResult.then(() => continueAfterBlockReplyFlush(), (error) => {
            cancelQuestionPromptReservation();
            throw error;
        });
    }
    return continueAfterBlockReplyFlush();
}
