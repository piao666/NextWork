import { AGENT_RUN_TERMINAL_RETRY_GRACE_MS } from "../../agent-run-terminal-outcome.js";
import { SUBAGENT_ENDED_REASON_COMPLETE, SUBAGENT_ENDED_REASON_ERROR, SUBAGENT_ENDED_REASON_KILLED, } from "./subagent-lifecycle-events.js";
const PENDING_LIFECYCLE_TERMINAL_TTL_MS = 5 * 60000;
export function createPendingLifecycleScheduler(params) {
    const pendingByRunId = new Map();
    function clearKind(runId, kind) {
        const pending = pendingByRunId.get(runId);
        if (!pending || (kind && pending.kind !== kind)) {
            return;
        }
        clearTimeout(pending.timer);
        pendingByRunId.delete(runId);
    }
    function clearAll() {
        pendingByRunId.forEach(({ timer }) => clearTimeout(timer));
        pendingByRunId.clear();
    }
    function schedule(kind, scheduleParams) {
        clearKind(scheduleParams.runId);
        const timer = setTimeout(() => {
            const pending = pendingByRunId.get(scheduleParams.runId);
            if (!pending || pending.timer !== timer) {
                return;
            }
            pendingByRunId.delete(scheduleParams.runId);
            const entry = params.runs.get(scheduleParams.runId);
            if (!entry) {
                return;
            }
            if (kind === "error"
                ? entry.endedReason === SUBAGENT_ENDED_REASON_COMPLETE ||
                    entry.execution.outcome?.status === "ok"
                : entry.execution.outcome?.status === "ok" || entry.pauseReason === "sessions_yield") {
                return;
            }
            params.completeInBackground({
                runId: scheduleParams.runId,
                endedAt: pending.endedAt,
                outcome: kind === "timeout"
                    ? { status: "timeout" }
                    : {
                        status: "error",
                        error: pending.cancellation ? "subagent run terminated" : pending.error,
                    },
                reason: pending.cancellation
                    ? SUBAGENT_ENDED_REASON_KILLED
                    : kind === "error"
                        ? SUBAGENT_ENDED_REASON_ERROR
                        : SUBAGENT_ENDED_REASON_COMPLETE,
                sendFarewell: true,
                accountId: entry.requesterOrigin?.accountId,
                triggerCleanup: true,
                startedAt: pending.startedAt,
                terminalReply: pending.terminalReply,
            }, pending.cancellation ? "lifecycle-cancellation-grace" : `lifecycle-${kind}-grace`);
        }, AGENT_RUN_TERMINAL_RETRY_GRACE_MS);
        timer.unref?.();
        pendingByRunId.set(scheduleParams.runId, { ...scheduleParams, kind, timer });
    }
    return {
        clear: clearKind,
        clearError: (runId) => clearKind(runId, "error"),
        clearTimeout: (runId) => clearKind(runId, "timeout"),
        clearAll,
        scheduleCancellation: (scheduleParams) => schedule("error", { ...scheduleParams, cancellation: true }),
        scheduleError: (scheduleParams) => schedule("error", scheduleParams),
        scheduleTimeout: (scheduleParams) => schedule("timeout", scheduleParams),
        sweepExpired(now) {
            for (const [runId, pending] of pendingByRunId) {
                if (now - pending.endedAt > PENDING_LIFECYCLE_TERMINAL_TTL_MS) {
                    clearKind(runId, pending.kind);
                }
            }
        },
    };
}
