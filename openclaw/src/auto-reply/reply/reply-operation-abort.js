import { isFallbackSummaryError } from "../../agents/model-fallback-attempt.js";
import { AGENT_RUN_RESTART_ABORT_STOP_REASON, isAgentRunRestartAbortReason, isAgentRunSupersededAbortReason, resolveAgentRunErrorLifecycleFields, } from "../../agents/run-termination.js";
import { CommandLaneClearedError, GatewayDrainingError } from "../../process/command-queue.js";
export function buildRestartLifecycleReplyText() {
    return "⚠️ Gateway is restarting. Please wait a few seconds and try again.";
}
function isReplyOperationUserAbort(replyOperation) {
    if (replyOperation?.result?.kind === "aborted" &&
        replyOperation.result.code === "aborted_by_user") {
        return true;
    }
    const abortSignal = replyOperation?.abortSignal;
    return (abortSignal?.aborted === true &&
        !isAgentRunRestartAbortReason(abortSignal.reason) &&
        !isAgentRunSupersededAbortReason(abortSignal.reason));
}
function isReplyOperationRestartAbort(replyOperation) {
    if (replyOperation?.result?.kind === "aborted" &&
        replyOperation.result.code === "aborted_for_restart") {
        return true;
    }
    const abortSignal = replyOperation?.abortSignal;
    return abortSignal?.aborted === true && isAgentRunRestartAbortReason(abortSignal.reason);
}
export function resolveReplyOperationTerminationFields(error, signal, replyOperation) {
    return {
        ...resolveAgentRunErrorLifecycleFields(error, signal),
        ...(isReplyOperationRestartAbort(replyOperation)
            ? { aborted: true, stopReason: AGENT_RUN_RESTART_ABORT_STOP_REASON }
            : {}),
    };
}
export function isReplyOperationSuperseded(replyOperation) {
    if (replyOperation?.result?.kind === "aborted" &&
        replyOperation.result.code === "aborted_for_supersession") {
        return true;
    }
    const abortSignal = replyOperation?.abortSignal;
    return abortSignal?.aborted === true && isAgentRunSupersededAbortReason(abortSignal.reason);
}
export function resolveReplyOperationAbortReason(replyOperation) {
    return isReplyOperationRestartAbort(replyOperation)
        ? "restart"
        : isReplyOperationSuperseded(replyOperation)
            ? "superseded"
            : isReplyOperationUserAbort(replyOperation)
                ? "user"
                : undefined;
}
export function resolveRestartLifecycleError(error) {
    const pending = [error];
    const seen = new Set();
    for (const candidate of pending) {
        if (!candidate || seen.has(candidate)) {
            continue;
        }
        seen.add(candidate);
        if (candidate instanceof GatewayDrainingError || candidate instanceof CommandLaneClearedError) {
            return candidate;
        }
        if (isFallbackSummaryError(candidate)) {
            pending.push(...candidate.attempts.map((attempt) => attempt.error));
        }
        if (candidate instanceof Error && "cause" in candidate) {
            pending.push(candidate.cause);
        }
    }
    return undefined;
}
