import { parseStrictPositiveInteger } from "@openclaw/normalization-core/number-coercion";
/**
 * Finalizes post-turn state, abort resources, and terminal trajectory artifacts.
 * It may assume stream execution and transcript writes are settled.
 */
import { readActiveTranscriptEntryAnchor } from "../../../config/sessions/session-accessor.js";
import { OPENCLAW_EMBEDDED_CONTEXT_ENGINE_HOST } from "../../../context-engine/host-compat.js";
import { freezeDiagnosticTraceContext } from "../../../infra/diagnostic-trace-context.js";
import { isFastTestRuntimeEnv } from "../../../infra/env.js";
import { formatErrorMessage } from "../../../infra/errors.js";
import { projectNestedToolActivityForHooks, } from "../../../sessions/nested-tool-activity.js";
import { buildTrajectoryArtifacts } from "../../../trajectory/metadata.js";
import { projectAgentRunAttemptTerminal } from "../../agent-run-terminal-outcome.js";
import { FULL_BOOTSTRAP_COMPLETED_CUSTOM_TYPE } from "../../bootstrap-files.js";
import { isHeartbeatLifecycleRunKind } from "../../bootstrap-mode.js";
import { countActiveToolExecutions } from "../../embedded-agent-subscribe.handlers.tools.js";
import { isSignalTimeoutReason } from "../../failover-error.js";
import { runAgentEndSideEffects } from "../../harness/agent-end-side-effects.js";
import { finalizeHarnessContextEngineTurn } from "../../harness/context-engine-lifecycle.js";
import { runContextEngineMaintenance } from "../context-engine-maintenance.js";
import { log } from "../logger.js";
import { markActiveEmbeddedRunAbandoned } from "../runs.js";
import { buildEmbeddedAgentEndContext } from "./agent-end-context.js";
import { buildAfterTurnRuntimeContextFromUsage } from "./attempt-prompt-helpers.js";
import { shouldPersistCompletedBootstrapTurn } from "./attempt-thread-helpers.js";
import { resolveAttemptTrajectoryTerminal, resolveTerminalAssistantTexts, } from "./attempt-trajectory-status.js";
import { shouldFlagCompactionTimeout } from "./compaction-timeout.js";
import { resolveFinalAssistantVisibleText } from "./helpers.js";
import { isEmbeddedRunTerminalInterrupted, resolveEmbeddedRunAttemptTerminalOutcome, } from "./terminal-outcome.js";
/** Classifies the completed attempt and records its terminal trajectory artifacts. */
export function finalizeEmbeddedAttempt(params) {
    const { result, trajectoryRecorder } = params;
    if (!trajectoryRecorder) {
        return result;
    }
    const terminalState = projectAgentRunAttemptTerminal(result.terminal);
    // Yield ends before message_end, so its lastAssistant—not an earlier cycle—owns visible text.
    const assistant = terminalState.cleanupYieldAborted
        ? result.lastAssistant
        : (result.currentAttemptCompletedAssistant ?? result.currentAttemptAssistant);
    const completionOutcome = resolveEmbeddedRunAttemptTerminalOutcome({
        attempt: result,
        assistant: terminalState.cleanupYieldAborted ? undefined : assistant,
    });
    const stopReason = terminalState.cleanupYieldAborted && completionOutcome.status === "ok"
        ? "end_turn"
        : completionOutcome.stopReason;
    const terminal = resolveAttemptTrajectoryTerminal({
        failed: completionOutcome.status === "error",
        interrupted: isEmbeddedRunTerminalInterrupted(completionOutcome),
        assistantTexts: resolveTerminalAssistantTexts({
            assistantTexts: result.assistantTexts,
            lastAssistantStopReason: stopReason,
            lastAssistantVisibleText: resolveFinalAssistantVisibleText(assistant),
        }),
        toolMetas: result.toolMetas,
        didSendViaMessagingTool: result.didSendViaMessagingTool,
        didSendDeterministicApprovalPrompt: result.didSendDeterministicApprovalPrompt === true,
        messagingToolSentTexts: result.messagingToolSentTexts,
        messagingToolSentMediaUrls: result.messagingToolSentMediaUrls,
        messagingToolSentTargets: result.messagingToolSentTargets,
        successfulCronAdds: result.successfulCronAdds ?? 0,
        synthesizedPayloadCount: params.synthesizedPayloadCount,
        acceptedSessionSpawns: result.acceptedSessionSpawns,
        heartbeatToolResponse: result.heartbeatToolResponse,
        clientToolCalls: result.clientToolCalls,
        yieldDetected: result.yieldDetected,
        lastToolError: result.lastToolError,
        silentExpected: params.silentExpected,
        emptyAssistantReplyIsSilent: params.emptyAssistantReplyIsSilent,
        lastAssistantStopReason: stopReason,
        hasTerminalOutput: params.hasTerminalOutput,
    });
    const promptError = terminalState.promptError
        ? formatErrorMessage(terminalState.promptError)
        : undefined;
    trajectoryRecorder.recordEvent("model.completed", {
        aborted: terminalState.aborted,
        externalAbort: terminalState.externalAbort,
        timedOut: terminalState.timedOut,
        idleTimedOut: terminalState.idleTimedOut,
        timedOutDuringCompaction: terminalState.timedOutDuringCompaction,
        timedOutDuringToolExecution: terminalState.timedOutDuringToolExecution,
        timedOutByRunBudget: terminalState.timedOutByRunBudget,
        promptError,
        promptErrorSource: terminalState.promptErrorSource,
        terminalError: terminal.terminalError,
        usage: result.attemptUsage,
        promptCache: result.promptCache,
        compactionCount: result.compactionCount,
        assistantTexts: result.assistantTexts,
        stopReason,
        finalPromptText: result.finalPromptText,
        messagesSnapshot: result.messagesSnapshot,
    });
    trajectoryRecorder.recordEvent("trace.artifacts", buildTrajectoryArtifacts({
        status: terminal.status,
        aborted: terminalState.aborted,
        externalAbort: terminalState.externalAbort,
        timedOut: terminalState.timedOut,
        idleTimedOut: terminalState.idleTimedOut,
        timedOutDuringCompaction: terminalState.timedOutDuringCompaction,
        timedOutDuringToolExecution: terminalState.timedOutDuringToolExecution,
        timedOutByRunBudget: terminalState.timedOutByRunBudget,
        promptError,
        promptErrorSource: terminalState.promptErrorSource,
        terminalError: terminal.terminalError,
        usage: result.attemptUsage,
        promptCache: result.promptCache,
        compactionCount: result.compactionCount ?? 0,
        assistantTexts: result.assistantTexts,
        stopReason,
        finalPromptText: result.finalPromptText,
        itemLifecycle: result.itemLifecycle,
        toolMetas: result.toolMetas,
        didSendViaMessagingTool: result.didSendViaMessagingTool,
        successfulCronAdds: result.successfulCronAdds ?? 0,
        messagingToolSentTexts: result.messagingToolSentTexts,
        messagingToolSentMediaUrls: result.messagingToolSentMediaUrls,
        messagingToolSentTargets: result.messagingToolSentTargets,
        lastToolError: result.lastToolError,
    }));
    const sessionEndData = {
        status: terminal.status,
        aborted: terminalState.aborted,
        externalAbort: terminalState.externalAbort,
        timedOut: terminalState.timedOut,
        idleTimedOut: terminalState.idleTimedOut,
        timedOutDuringCompaction: terminalState.timedOutDuringCompaction,
        timedOutDuringToolExecution: terminalState.timedOutDuringToolExecution,
        timedOutByRunBudget: terminalState.timedOutByRunBudget,
        promptError,
        terminalError: terminal.terminalError,
        stopReason,
    };
    if (params.deferredLifecycleOwner) {
        params.deferredLifecycleOwner.recordSessionEnd(sessionEndData);
    }
    else {
        trajectoryRecorder.recordEvent("session.ended", sessionEndData);
    }
    return result;
}
export async function completeEmbeddedAttemptAfterTurn(input) {
    const { attempt, activeContextEngine, sessionManager, state, runtime } = input;
    const { sessionIdUsed, sessionFileUsed } = state;
    // Context-engine hooks may call runtime LLM capabilities. Only the transcript
    // rewrite callback reacquires the synchronous session write boundary.
    if (activeContextEngine && !state.beforeAgentFinalizeRevisionReason) {
        const lifecycleState = input.readLifecycleState();
        const afterTurnRuntimeContext = buildAfterTurnRuntimeContextFromUsage({
            attempt,
            workspaceDir: runtime.effectiveWorkspace,
            agentDir: runtime.agentDir,
            tokenBudget: attempt.contextTokenBudget,
            lastCallUsage: state.lastCallUsage,
            promptCache: state.promptCache,
            activeAgentId: runtime.sessionAgentId,
            contextEnginePluginId: runtime.resolveActiveContextEnginePluginId(),
        });
        const finalizeTurn = async (transcript) => {
            await finalizeHarnessContextEngineTurn({
                contextEngine: activeContextEngine,
                promptError: Boolean(state.promptError),
                aborted: lifecycleState.aborted,
                yieldAborted: state.yieldAborted,
                sessionIdUsed,
                sessionKey: attempt.sessionKey,
                sessionTarget: attempt.sessionTarget,
                sessionFile: attempt.sessionFile,
                messagesSnapshot: transcript.messagesSnapshot,
                prePromptMessageCount: transcript.prePromptMessageCount,
                tokenBudget: attempt.contextTokenBudget,
                runtimeContext: afterTurnRuntimeContext,
                contextEngineHostSupport: OPENCLAW_EMBEDDED_CONTEXT_ENGINE_HOST,
                providerId: attempt.provider,
                requestedModelId: attempt.requestedModelId,
                modelId: attempt.modelId,
                fallbackReason: attempt.fallbackReason,
                degradedReason: attempt.degradedReason,
                runMaintenance: async (contextParams) => await runContextEngineMaintenance({
                    ...contextParams,
                    contextEngine: contextParams.contextEngine,
                    sessionManager: contextParams.sessionManager,
                    withSessionManagerRewriteLock: transcript.withSessionManagerRewriteLock,
                    config: attempt.config,
                    agentId: runtime.sessionAgentId,
                    contextEngineAgentId: attempt.contextEngineAgentId,
                }),
                sessionManager: transcript.sessionManager,
                config: attempt.config,
                warn: (message) => log.warn(message),
                isHeartbeat: isHeartbeatLifecycleRunKind(attempt.bootstrapContextRunKind),
            });
        };
        if (attempt.onContextEngineTurnCandidate) {
            const admission = attempt.userTurnTranscriptRecorder?.getAdmissionReceipt();
            const terminalEntryId = sessionManager.getLeafId() ?? undefined;
            const terminal = admission && terminalEntryId
                ? readActiveTranscriptEntryAnchor({
                    agentId: admission.agentId,
                    sessionId: admission.sessionId,
                    sessionKey: admission.sessionKey,
                    storePath: admission.storePath,
                    entryId: terminalEntryId,
                })
                : undefined;
            if (admission && terminal) {
                attempt.onContextEngineTurnCandidate({
                    boundary: { admission, terminal },
                    sessionIdUsed,
                    sessionKey: attempt.sessionKey,
                    sessionTarget: attempt.sessionTarget,
                    sessionFile: attempt.sessionFile,
                    promptError: Boolean(state.promptError),
                    aborted: lifecycleState.aborted,
                    yieldAborted: state.yieldAborted,
                    tokenBudget: attempt.contextTokenBudget,
                    runtimeContext: afterTurnRuntimeContext,
                    contextEngineHostSupport: OPENCLAW_EMBEDDED_CONTEXT_ENGINE_HOST,
                    providerId: attempt.provider,
                    requestedModelId: attempt.requestedModelId,
                    modelId: attempt.modelId,
                    fallbackReason: attempt.fallbackReason,
                    degradedReason: attempt.degradedReason,
                    config: attempt.config,
                    isHeartbeat: isHeartbeatLifecycleRunKind(attempt.bootstrapContextRunKind),
                });
            }
        }
        else {
            await finalizeTurn({
                messagesSnapshot: state.messagesSnapshot,
                prePromptMessageCount: state.contextEngineAfterTurnCheckpoint ?? state.prePromptMessageCount,
                sessionManager,
                withSessionManagerRewriteLock: input.withOwnedTranscriptWrite,
            });
        }
    }
    if (!state.beforeAgentFinalizeRevisionReason) {
        await input.withOwnedTranscriptWrite(async () => {
            const lifecycleState = input.readLifecycleState();
            if (shouldPersistCompletedBootstrapTurn({
                shouldRecordCompletedBootstrapTurn: runtime.shouldRecordCompletedBootstrapTurn,
                promptError: state.promptError,
                aborted: lifecycleState.aborted,
                timedOutDuringCompaction: lifecycleState.timedOutDuringCompaction,
                compactionOccurredThisAttempt: state.compactionOccurredThisAttempt,
            })) {
                try {
                    sessionManager.appendCustomEntry(FULL_BOOTSTRAP_COMPLETED_CUSTOM_TYPE, {
                        timestamp: Date.now(),
                        runId: attempt.runId,
                        sessionId: attempt.sessionId,
                    });
                }
                catch (entryErr) {
                    log.warn(`failed to persist bootstrap completion entry: ${String(entryErr)}`);
                }
            }
        });
    }
    const lifecycleAfterTurn = input.readLifecycleState();
    runtime.cacheTrace?.recordStage("session:after", {
        messages: state.messagesSnapshot,
        note: lifecycleAfterTurn.timedOutDuringCompaction
            ? "compaction timeout"
            : state.promptError
                ? "prompt error"
                : undefined,
    });
    runtime.anthropicPayloadLogger?.recordUsage(state.messagesSnapshot, state.promptError);
    // A detached run (such as skill experience review) writes no transcript or session record.
    // Firing agent_end would expose maintenance as a normal turn and schedule successor work.
    if (attempt.operation !== "settled-tool-finalization" &&
        attempt.sessionPersistence !== "detached" &&
        !state.beforeAgentFinalizeRevisionReason) {
        const lifecycleForAgentEnd = input.readLifecycleState();
        // Abort outranks failure in terminal-outcome precedence: teardown races can
        // stamp an AbortError into promptError, and surfacing it as `error` would
        // make agent_end consumers treat a user abort as an errored completion.
        const agentEndError = state.promptError && !lifecycleForAgentEnd.aborted
            ? formatErrorMessage(state.promptError)
            : undefined;
        runAgentEndSideEffects({
            event: {
                messages: projectNestedToolActivityForHooks(state.messagesSnapshot, state.nestedToolActivities ?? []),
                success: !lifecycleForAgentEnd.aborted && !state.promptError,
                error: agentEndError,
                durationMs: Date.now() - runtime.promptStartedAt,
            },
            ctx: buildEmbeddedAgentEndContext({
                run: attempt,
                agentId: runtime.hookAgentId,
                agentDir: runtime.agentDir,
                trace: freezeDiagnosticTraceContext(runtime.diagnosticTrace),
                skillWorkshopAvailable: runtime.skillWorkshopAvailable,
                compacted: state.compactionOccurredThisAttempt,
            }),
            hookRunner: runtime.hookRunner,
        });
    }
    return { sessionIdUsed, sessionFileUsed };
}
function createAttemptAbortError(signal) {
    if (signal.reason instanceof Error) {
        return signal.reason;
    }
    const error = new Error("request aborted", { cause: signal.reason });
    error.name = "AbortError";
    return error;
}
function getAbortReason(signal) {
    return "reason" in signal ? signal.reason : undefined;
}
function createTimeoutAbortReason() {
    const error = new Error("request timed out");
    error.name = "TimeoutError";
    return error;
}
/** Owns the external AbortSignal listener and its handoff to the live session. */
export function createEmbeddedAttemptExternalAbortController(input) {
    let abortActiveSession;
    let abortRun;
    let isCompactionPendingOrRetrying;
    let isCompactionInFlight;
    let removeListener;
    const onAbort = () => {
        const signal = input.abortSignal;
        if (!signal) {
            return;
        }
        input.state.markExternalAbort();
        const reason = getAbortReason(signal);
        const isTimeout = reason ? isSignalTimeoutReason(reason) : false;
        if (shouldFlagCompactionTimeout({
            isTimeout,
            isCompactionPendingOrRetrying: isCompactionPendingOrRetrying?.() ?? false,
            isCompactionInFlight: isCompactionInFlight?.() ?? false,
        })) {
            input.state.markTimedOutDuringCompaction();
        }
        if (abortRun) {
            abortRun(isTimeout, reason);
            return;
        }
        input.state.markAborted();
        if (isTimeout) {
            input.state.markTimedOut();
            if (!input.state.readTimedOutDuringCompaction() &&
                countActiveToolExecutions(input.runId) > 0) {
                input.state.markTimedOutDuringToolExecution();
            }
        }
        input.state.setPromptError(createAttemptAbortError(signal));
        if (!input.runAbortController.signal.aborted) {
            input.runAbortController.abort(isTimeout ? (reason ?? createTimeoutAbortReason()) : reason);
        }
        void abortActiveSession?.(input.runAbortController.signal.reason);
    };
    return {
        arm: () => {
            const signal = input.abortSignal;
            if (!signal || removeListener) {
                return;
            }
            if (signal.aborted) {
                onAbort();
                return;
            }
            signal.addEventListener("abort", onAbort, { once: true });
            removeListener = () => {
                signal.removeEventListener("abort", onAbort);
                removeListener = undefined;
            };
        },
        dispose: () => {
            removeListener?.();
        },
        setActiveSessionAbort: (abort) => {
            abortActiveSession = abort;
        },
        setCompactionState: (state) => {
            isCompactionPendingOrRetrying = state.isPendingOrRetrying;
            isCompactionInFlight = state.isInFlight;
        },
        setRunAbort: (abort) => {
            abortRun = abort;
        },
        throwIfFiredAfterPrepCleanup: async () => {
            const signal = input.abortSignal;
            if (!signal?.aborted) {
                return;
            }
            const abortError = createAttemptAbortError(signal);
            input.state.markAborted();
            input.state.markExternalAbort();
            input.state.setPromptError(abortError);
            await input.cleanupAfterEarlyAbort();
            throw abortError;
        },
    };
}
/** Builds the live-session abort handler shared by timeouts and explicit cancellation. */
export function createEmbeddedAttemptRunAbort(input) {
    let abortAccepted = false;
    const abortCompaction = () => {
        if (!input.activeSession.isCompacting) {
            return;
        }
        try {
            input.activeSession.abortCompaction();
        }
        catch (error) {
            if (!input.isProbeSession) {
                input.log.warn(`embedded run abortCompaction failed: runId=${input.attempt.runId} sessionId=${input.attempt.sessionId} err=${String(error)}`);
            }
        }
    };
    return (isTimeout = false, reason) => {
        // Reply-operation cancellation can synchronously re-enter through its abort signal.
        // The attempt owner accepts the first reason so session and lock cleanup run once.
        if (abortAccepted) {
            return;
        }
        abortAccepted = true;
        input.state.markAborted();
        if (isTimeout) {
            input.state.markTimedOut();
            if (!input.state.readTimedOutDuringCompaction() &&
                countActiveToolExecutions(input.attempt.runId) > 0) {
                input.state.markTimedOutDuringToolExecution();
            }
            const timeoutReason = reason instanceof Error ? reason : createTimeoutAbortReason();
            input.attempt.onAttemptTimeout?.(timeoutReason);
            input.runAbortController.abort(timeoutReason);
        }
        else {
            input.runAbortController.abort(reason);
        }
        abortCompaction();
        void input.abortActiveSession(input.runAbortController.signal.reason);
        const queueHandle = input.getQueueHandle();
        if (isTimeout && queueHandle) {
            markActiveEmbeddedRunAbandoned({
                sessionId: input.attempt.sessionId,
                handle: queueHandle,
                sessionKey: input.attempt.sessionKey,
                sessionFile: input.attempt.sessionFile,
                reason: "timeout",
            });
        }
    };
}
/**
 * Resolves how long embedded-run cleanup waits for abort side effects to settle.
 * The explicit env override is strict decimal milliseconds; invalid values fall
 * back to the normal/test defaults instead of silently widening cleanup waits.
 */
export function resolveEmbeddedAbortSettleTimeoutMs(env = process.env) {
    const override = parseStrictPositiveInteger(env.OPENCLAW_EMBEDDED_ABORT_SETTLE_TIMEOUT_MS);
    if (override !== undefined) {
        return override;
    }
    return isFastTestRuntimeEnv(env) ? 250 : 2000;
}
