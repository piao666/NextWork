import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { hasSessionAutoModelFallbackProvenance } from "../../agents/agent-scope.js";
import { hasVisibleCommittedMessagingToolDeliveryEvidence } from "../../agents/embedded-agent-runner/delivery-evidence.js";
import { resolveSessionPluginStatusLines, resolveSessionPluginTraceLines, } from "../../config/sessions.js";
import { loadSessionEntryReadOnly } from "../../config/sessions/session-accessor.js";
import { logVerbose } from "../../globals.js";
import { CommandLaneClearedError, GatewayDrainingError } from "../../process/command-queue.js";
import { resolveSendPolicy } from "../../sessions/send-policy.js";
import { sessionDeliveryChannel, normalizeDeliveryContext, } from "../../utils/delivery-context.shared.js";
import { isReplyPayloadTerminalContent, markReplyPayloadForSourceSuppressionDelivery, setReplyPayloadMetadata, } from "../reply-payload.js";
import { SILENT_REPLY_TOKEN } from "../tokens.js";
import { buildKnownAgentRunFailureReplyPayload, buildTerminalAgentRunFailureReplyPayload, } from "./agent-runner-failure-reply.js";
import { resolveEffectiveReplyRoute } from "./effective-reply-route.js";
import { normalizeReplyPayload } from "./normalize-reply.js";
import { sanitizePendingFinalDeliveryText } from "./pending-final-delivery.js";
import { scheduleFollowupDrain } from "./queue.js";
import { normalizeReplyPayloadDirectives } from "./reply-delivery.js";
import { isReplyOperationSuperseded } from "./reply-operation-abort.js";
import { runAfterReplyOperationClear } from "./reply-run-registry.js";
import { resolveRoutedDeliveryThreadId } from "./routed-delivery-thread.js";
import { resolveSourceReplyVisibilityPolicy } from "./source-reply-delivery-mode.js";
export const BLOCK_REPLY_SEND_TIMEOUT_MS = 15000;
const RESTART_LIFECYCLE_REPLY_TEXT = "⚠️ Gateway is restarting. Please wait a few seconds and try again.";
export function scheduleFollowupDrainAfterReplyOperationClear(params) {
    runAfterReplyOperationClear(params.operation, (admissionSessionId) => {
        const completedSessionId = params.operation.sessionId;
        const runFollowupAfterClear = admissionSessionId === completedSessionId
            ? params.runFollowup
            : (queued) => params.runFollowup(queued.run.sessionId === completedSessionId
                ? { ...queued, admissionSessionId }
                : queued);
        scheduleFollowupDrain(params.queueKey, runFollowupAfterClear);
    });
}
export function markBeforeAgentRunBlockedPayloads(payloads) {
    return payloads.map((payload) => setReplyPayloadMetadata(payload, { beforeAgentRunBlocked: true }));
}
export function buildSilentFallbackFailurePayload(params) {
    if (params.isHeartbeat ||
        params.allowEmptyAssistantReplyAsSilent === true ||
        params.silentExpected === true ||
        params.hasSuccessfulTerminalDelivery ||
        !params.fallbackTransition.fallbackActive ||
        !params.fallbackFailureKnown) {
        return undefined;
    }
    return markReplyPayloadForSourceSuppressionDelivery({
        text: `⚠️ I couldn't reach the configured model backend ${params.fallbackTransition.selectedModelRef}. ` +
            `Fallback used ${params.fallbackTransition.activeModelRef}, but it produced no visible reply.`,
        isError: true,
    });
}
export function resolveSourceReplyPolicy(params) {
    const sendPolicy = resolveSendPolicy({
        cfg: params.cfg,
        entry: params.sessionEntry,
        sessionKey: params.runtimePolicySessionKey ?? params.sessionKey,
        channel: params.sessionCtx.OriginatingChannel ??
            params.sessionCtx.Surface ??
            params.sessionCtx.Provider ??
            sessionDeliveryChannel(params.sessionEntry),
        chatType: params.sessionEntry?.chatType,
    });
    return resolveSourceReplyVisibilityPolicy({
        cfg: params.cfg,
        ctx: params.sessionCtx,
        requested: params.opts?.sourceReplyDeliveryMode,
        sendPolicy,
    });
}
export function resolveReplyRunDeliveryContext(params) {
    const sourceReplyPolicy = resolveSourceReplyPolicy(params);
    if (params.sessionCtx.InboundEventKind === "room_event" ||
        sourceReplyPolicy.sendPolicyDenied ||
        (sourceReplyPolicy.suppressDelivery &&
            sourceReplyPolicy.sourceReplyDeliveryMode !== "message_tool_only")) {
        return undefined;
    }
    return normalizeDeliveryContext({
        ...resolveEffectiveReplyRoute({
            ctx: params.sessionCtx,
            entry: params.sessionEntry,
        }),
        threadId: resolveRoutedDeliveryThreadId({
            ctx: params.sessionCtx,
            sessionKey: params.sessionCtx.SessionKey ?? params.sessionKey,
        }),
    });
}
export function hasSuccessfulSourceReplyDelivery(params) {
    return ((params.blockReplyPipeline?.didStream() && !params.blockReplyPipeline.isAborted()) ||
        (params.directlySentBlockKeys?.size ?? 0) > 0 ||
        hasVisibleCommittedMessagingToolDeliveryEvidence(params));
}
export function hasSuccessfulTerminalSourceReplyDelivery(params) {
    const sentTerminalBlock = params.directlySentBlockPayloads?.some((payload) => isReplyPayloadTerminalContent(payload) &&
        normalizeReplyPayload(payload, { applyChannelTransforms: false }) !== null);
    return ((params.blockReplyPipeline?.didStreamTerminalReply?.() === true &&
        !params.blockReplyPipeline.isAborted()) ||
        sentTerminalBlock === true);
}
export function resolveFallbackOriginModel(params) {
    const entry = params.fallbackStateEntry;
    const isAutoFallbackOverride = entry?.modelOverrideSource === "auto" ||
        (entry !== undefined &&
            entry.modelOverrideSource === undefined &&
            hasSessionAutoModelFallbackProvenance(entry));
    if (isAutoFallbackOverride && entry !== undefined) {
        const originProvider = normalizeOptionalString(entry.modelOverrideFallbackOriginProvider);
        const originModel = normalizeOptionalString(entry.modelOverrideFallbackOriginModel);
        if (originProvider && originModel) {
            return { provider: originProvider, model: originModel, persistedAutoFallback: true };
        }
    }
    return {
        provider: params.run.provider,
        model: params.run.model,
        persistedAutoFallback: false,
    };
}
export function buildInlinePluginStatusPayload(params) {
    const statusLines = params.entry?.verboseLevel && params.entry.verboseLevel !== "off"
        ? resolveSessionPluginStatusLines(params.entry)
        : [];
    const traceLines = params.includeTraceLines &&
        (params.entry?.traceLevel === "on" || params.entry?.traceLevel === "raw")
        ? resolveSessionPluginTraceLines(params.entry)
        : [];
    const lines = [...statusLines, ...traceLines];
    if (lines.length === 0) {
        return undefined;
    }
    return { text: lines.join("\n") };
}
export function normalizeAssistantFinalDeliveryText(text) {
    const parsed = normalizeReplyPayloadDirectives({
        payload: { text },
        trimLeadingWhitespace: true,
        parseMode: "auto",
    });
    return sanitizePendingFinalDeliveryText(parsed.payload.text ?? "");
}
export function refreshSessionEntryFromStore(params) {
    const { storePath, sessionKey, fallbackEntry, activeSessionStore } = params;
    if (!storePath || !sessionKey) {
        return fallbackEntry;
    }
    try {
        const latestEntry = loadSessionEntryReadOnly({
            storePath,
            sessionKey,
        });
        if (!latestEntry) {
            return fallbackEntry;
        }
        if (activeSessionStore) {
            activeSessionStore[sessionKey] = latestEntry;
        }
        return latestEntry;
    }
    catch {
        return fallbackEntry;
    }
}
export function resolveAdmittedRunSessionFile(params) {
    if (params.sessionKey?.trim()) {
        return params.sessionKey.trim();
    }
    return params.sessionFile;
}
export async function handleReplyAgentRunError(error, context) {
    const { cfg, resolveVisibleReplyDelivery, isHeartbeat, isRestartRecoveryArmed, replyOperation, resolvedVerboseLevel, returnWithQueuedFollowupDrain, sessionCtx, } = context;
    if (isReplyOperationSuperseded(replyOperation)) {
        return { text: SILENT_REPLY_TOKEN };
    }
    if (replyOperation.result?.kind === "aborted" &&
        replyOperation.result.code === "aborted_by_user") {
        return returnWithQueuedFollowupDrain({ text: SILENT_REPLY_TOKEN });
    }
    if (replyOperation.result?.kind === "aborted" &&
        replyOperation.result.code === "aborted_for_restart") {
        if (isRestartRecoveryArmed()) {
            return returnWithQueuedFollowupDrain({ text: SILENT_REPLY_TOKEN });
        }
        return returnWithQueuedFollowupDrain(markReplyPayloadForSourceSuppressionDelivery({
            text: RESTART_LIFECYCLE_REPLY_TEXT,
        }));
    }
    if (error instanceof GatewayDrainingError) {
        replyOperation.fail("gateway_draining", error);
        return returnWithQueuedFollowupDrain(markReplyPayloadForSourceSuppressionDelivery({
            text: RESTART_LIFECYCLE_REPLY_TEXT,
        }));
    }
    if (error instanceof CommandLaneClearedError) {
        replyOperation.fail("command_lane_cleared", error);
        return returnWithQueuedFollowupDrain(markReplyPayloadForSourceSuppressionDelivery({
            text: RESTART_LIFECYCLE_REPLY_TEXT,
        }));
    }
    const knownFailurePayload = buildKnownAgentRunFailureReplyPayload({
        err: error,
        sessionCtx,
        resolvedVerboseLevel,
        cfg,
    });
    if (knownFailurePayload) {
        replyOperation.fail("run_failed", error);
        return returnWithQueuedFollowupDrain(knownFailurePayload);
    }
    const visibleReplyDelivered = await resolveVisibleReplyDelivery();
    if (!isHeartbeat && visibleReplyDelivered && !replyOperation.abortSignal.aborted) {
        replyOperation.fail("run_failed", error);
        return returnWithQueuedFollowupDrain(buildTerminalAgentRunFailureReplyPayload({
            visibleReplyDelivered: true,
            sessionCtx,
            cfg,
        }));
    }
    replyOperation.fail("run_failed", error);
    // Keep the followup queue moving even when an unexpected exception escapes
    // the run path; the caller still receives the original error.
    returnWithQueuedFollowupDrain(undefined);
    throw error;
}
export async function cleanupReplyAgentRun(context) {
    const { blockReplyPipeline, clearRestartRecoveryDeliveryClaim, providedReplyOperation, queueKey, replyOperation, runFollowupTurn, sessionKey, shouldDrainQueuedFollowupsAfterClear, typing, } = context;
    try {
        await clearRestartRecoveryDeliveryClaim();
    }
    catch (error) {
        logVerbose(`failed to clear restart recovery delivery context for ${sessionKey ?? "unknown"}: ${String(error)}`);
    }
    if (shouldDrainQueuedFollowupsAfterClear) {
        scheduleFollowupDrainAfterReplyOperationClear({
            operation: replyOperation,
            queueKey,
            runFollowup: runFollowupTurn,
        });
        if (!providedReplyOperation) {
            replyOperation.complete();
        }
    }
    else if (!providedReplyOperation) {
        replyOperation.complete();
    }
    blockReplyPipeline?.stop();
    typing.markRunComplete();
    // Safety net: the dispatcher's onIdle callback normally fires
    // markDispatchIdle(), but if the dispatcher exits early, errors,
    // or the reply path doesn't go through it cleanly, the second
    // signal never fires and the typing keepalive loop runs forever.
    // Calling this twice is harmless — cleanup() is guarded by the
    // `active` flag.  Same pattern as the followup runner fix (#26881).
    typing.markDispatchIdle();
}
