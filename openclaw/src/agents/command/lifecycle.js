import { emitAgentEvent } from "../../infra/agent-events.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { normalizeAgentRunTerminalDeliverySnapshot } from "../agent-run-terminal-delivery.js";
import { normalizeAgentRunTerminalReceipt } from "../agent-run-terminal-receipt.js";
import { AGENT_RUN_SUPERSEDED_STOP_REASON, resolveAgentRunAbortLifecycleFields, resolveAgentRunErrorLifecycleFields, } from "../run-termination.js";
const log = createSubsystemLogger("agents/agent-command");
function resolveTerminalLogLevel(outcome) {
    if (!outcome.stopReason || outcome.stopReason === "end_turn") {
        return undefined;
    }
    if (outcome.reason === "completed") {
        return "info";
    }
    return outcome.status === "timeout" ? "warn" : "error";
}
export function applyAgentRunAbortMetadata(result, signal) {
    const abortFields = resolveAgentRunAbortLifecycleFields(signal);
    if (abortFields.aborted !== true) {
        return result;
    }
    return {
        ...result,
        meta: {
            ...result.meta,
            ...abortFields,
        },
    };
}
export function createAgentCommandLifecycle(params) {
    let lifecycleFinishingEmitted = false;
    const resolveResultError = (runResult, includeErrorPayload) => params.state.lifecycleError ??
        (includeErrorPayload
            ? runResult.payloads?.find((payload) => payload.isError === true && typeof payload.text === "string")?.text
            : undefined) ??
        (runResult.meta.error ? "Agent run failed" : undefined);
    const emitTerminalPhase = (phase, terminal, error, fallbackExhausted) => {
        const { aborted, yielded, replayInvalid, terminalReply } = terminal.metadata;
        const terminalDelivery = normalizeAgentRunTerminalDeliverySnapshot(terminal.metadata.terminalDelivery);
        const terminalReceipt = normalizeAgentRunTerminalReceipt(terminal.metadata.terminalReceipt);
        const { stopReason, livenessState, timeoutPhase, providerStarted } = terminal.outcome;
        const abortFields = resolveAgentRunAbortLifecycleFields(params.abortSignal);
        emitAgentEvent({
            runId: params.runId,
            lifecycleGeneration: params.lifecycleGeneration(),
            stream: "lifecycle",
            data: {
                phase,
                startedAt: params.startedAt,
                endedAt: Date.now(),
                aborted: typeof aborted === "boolean" ? aborted : false,
                stopReason,
                ...(yielded === true ? { yielded } : {}),
                ...(replayInvalid === true ? { replayInvalid } : {}),
                ...(livenessState ? { livenessState } : {}),
                ...(timeoutPhase ? { timeoutPhase } : {}),
                ...(providerStarted !== undefined ? { providerStarted } : {}),
                ...(error ? { error: formatErrorMessage(error) } : {}),
                ...(fallbackExhausted ? { fallbackExhaustedFailure: true } : {}),
                ...(terminalDelivery ? { terminalDelivery } : {}),
                ...(terminalReceipt ? { terminalReceipt } : {}),
                ...(terminalReply ? { terminalReply } : {}),
                ...(stopReason === AGENT_RUN_SUPERSEDED_STOP_REASON
                    ? { aborted: true, stopReason }
                    : abortFields),
            },
        });
    };
    return {
        emitBasicError(error, extraData) {
            if (params.state.lifecycleEnded) {
                return;
            }
            params.state.lifecycleEnded = true;
            emitAgentEvent({
                runId: params.runId,
                lifecycleGeneration: params.lifecycleGeneration(),
                stream: "lifecycle",
                data: {
                    phase: "error",
                    startedAt: params.startedAt,
                    endedAt: Date.now(),
                    error: formatErrorMessage(error),
                    ...extraData,
                },
            });
        },
        emitFinishing(terminal) {
            if (params.state.lifecycleEnded ||
                params.state.lifecycleFinishing ||
                lifecycleFinishingEmitted) {
                return;
            }
            lifecycleFinishingEmitted = true;
            params.state.lifecycleFinishing = true;
            emitTerminalPhase("finishing", terminal);
        },
        emitEnd(terminal) {
            if (params.state.lifecycleEnded) {
                return;
            }
            params.state.lifecycleEnded = true;
            const stopReason = terminal.outcome.stopReason;
            const logLevel = resolveTerminalLogLevel(terminal.outcome);
            if (logLevel) {
                log[logLevel](`[agent] run ${params.runId} ended with stopReason=${stopReason}`);
            }
            emitTerminalPhase("end", terminal);
        },
        resolveResultError,
        emitResultError(runResult, fallbackExhausted, terminal) {
            if (params.state.lifecycleEnded) {
                return;
            }
            params.state.lifecycleEnded = true;
            const error = resolveResultError(runResult, fallbackExhausted) ??
                (fallbackExhausted ? "All model fallback candidates failed" : "Agent run failed");
            emitTerminalPhase("error", terminal, error, fallbackExhausted);
        },
        emitPostTurnError(error, terminal) {
            if (params.state.lifecycleEnded) {
                return;
            }
            params.state.lifecycleEnded = true;
            const terminalDelivery = normalizeAgentRunTerminalDeliverySnapshot(terminal.metadata.terminalDelivery);
            emitAgentEvent({
                runId: params.runId,
                lifecycleGeneration: params.lifecycleGeneration(),
                stream: "lifecycle",
                data: {
                    phase: "error",
                    startedAt: params.startedAt,
                    endedAt: Date.now(),
                    error: formatErrorMessage(error),
                    ...(terminalDelivery ? { terminalDelivery } : {}),
                    ...resolveAgentRunErrorLifecycleFields(error, params.abortSignal),
                },
            });
        },
    };
}
