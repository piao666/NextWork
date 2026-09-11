import { isGatewayRestartDraining, runWithGatewayIndependentRootWorkContinuation, } from "../../../process/gateway-work-admission.js";
import { SUBAGENT_ENDED_REASON_ERROR } from "./subagent-lifecycle-events.js";
import { createPendingLifecycleScheduler } from "./subagent-registry-pending-lifecycle.js";
const GATEWAY_ADMISSION_RETRY_DELAY_MS = 1000;
export function createSubagentRegistryCompletionRuntime(config) {
    const { runs, resumed, retryTimers, completeSubagentRun, scheduleSweep, resumeRun, warn } = config;
    async function completeSubagentRunWithRecoveryAttempt(params, source) {
        try {
            await completeSubagentRun(params);
            return;
        }
        catch (error) {
            const current = runs.get(params.runId);
            warn("failed to complete subagent run; retrying completion", {
                source,
                runId: params.runId,
                childSessionKey: current?.childSessionKey,
                error,
            });
        }
        const current = runs.get(params.runId);
        if (!current) {
            return;
        }
        try {
            await completeSubagentRun(params);
            return;
        }
        catch (retryError) {
            warn("failed to complete subagent run after retry; retrying ended cleanup", {
                source,
                runId: params.runId,
                childSessionKey: current.childSessionKey,
                error: retryError,
            });
        }
        const latest = runs.get(params.runId);
        if (latest && typeof latest.execution.endedAt !== "number") {
            // The durable write rolled the in-memory entry back. Preserve the original
            // completion through the normal persisted-session recovery path.
            scheduleSweep({ delayMs: 1000 });
            return;
        }
        if (!latest ||
            typeof latest.execution.endedAt !== "number" ||
            typeof latest.cleanupCompletedAt === "number" ||
            latest.pauseReason === "sessions_yield") {
            return;
        }
        latest.cleanupHandled = false;
        resumed.delete(params.runId);
        resumeRun(params.runId);
    }
    function scheduleSubagentCompletionRetryAfterRestart(params, source, expectedEntry) {
        const expectedGeneration = expectedEntry.generation;
        const timer = setTimeout(() => {
            retryTimers.delete(timer);
            const current = runs.get(params.runId);
            if (current !== expectedEntry || current.generation !== expectedGeneration) {
                return;
            }
            void completeSubagentRunWithRecovery(params, source).catch((error) => {
                warn("failed to retry subagent completion after gateway restart", {
                    source,
                    runId: params.runId,
                    error,
                });
            });
        }, GATEWAY_ADMISSION_RETRY_DELAY_MS);
        timer.unref?.();
        retryTimers.add(timer);
    }
    async function completeSubagentRunWithRecovery(params, source) {
        // Each controller attempt owns its terminal transition, while this outer
        // lease closes the gap between failed attempts and fallback cleanup.
        try {
            await runWithGatewayIndependentRootWorkContinuation(async () => {
                await completeSubagentRunWithRecoveryAttempt(params, source);
            });
        }
        catch (error) {
            if (!isGatewayRestartDraining()) {
                throw error;
            }
            warn("subagent completion deferred during gateway restart", {
                source,
                runId: params.runId,
            });
            const current = runs.get(params.runId);
            if (current) {
                scheduleSubagentCompletionRetryAfterRestart(params, source, current);
            }
        }
    }
    function completeSubagentRunInBackground(params, source) {
        void completeSubagentRunWithRecovery(params, source);
    }
    const pendingLifecycle = createPendingLifecycleScheduler({
        runs,
        completeInBackground: completeSubagentRunInBackground,
    });
    function hasCompleteSubagentTerminalState(entry) {
        return (entry !== undefined &&
            typeof entry.execution.endedAt === "number" &&
            Number.isFinite(entry.execution.endedAt) &&
            entry.execution.outcome !== undefined &&
            entry.endedReason !== undefined &&
            entry.execution.status === "terminal");
    }
    async function finalizeInterruptedSubagentRun(params) {
        const runId = params.runId.trim();
        if (!runId) {
            return 0;
        }
        const endedAt = typeof params.endedAt === "number" && Number.isFinite(params.endedAt)
            ? params.endedAt
            : Date.now();
        const entry = runs.get(runId);
        if (!entry || (params.expectedEntry && entry !== params.expectedEntry)) {
            return 0;
        }
        pendingLifecycle.clear(runId);
        if (typeof entry.cleanupCompletedAt === "number" &&
            entry.terminalOwner !== "interrupted-recovery") {
            return hasCompleteSubagentTerminalState(entry) ? 1 : 0;
        }
        const completionParams = {
            runId,
            expectedEntry: entry,
            endedAt,
            outcome: {
                status: "error",
                error: params.error,
            },
            reason: SUBAGENT_ENDED_REASON_ERROR,
            sendFarewell: true,
            accountId: entry.requesterOrigin?.accountId,
            triggerCleanup: true,
            recoverInterrupted: true,
            suppressSessionEffects: params.suppressSessionEffects,
        };
        try {
            await completeSubagentRun(completionParams);
            // A successfully finalized stale generation can be retired once a newer
            // generation owns the session; the captured exact row still has its result.
            const finalized = runs.get(runId) ?? entry;
            // Recovery preserves partial terminal evidence instead of overwriting it.
            // Keep scheduler retries alive until the exact row is fully terminal.
            return hasCompleteSubagentTerminalState(finalized) ? 1 : 0;
        }
        catch (error) {
            if (isGatewayRestartDraining() && runs.get(runId) === entry) {
                warn("subagent completion deferred during gateway restart", {
                    source: "explicit-failed-mark",
                    runId,
                });
                scheduleSubagentCompletionRetryAfterRestart(completionParams, "explicit-failed-mark", entry);
                return 1;
            }
            warn("failed to durably finalize interrupted subagent run", {
                runId,
                childSessionKey: entry.childSessionKey,
                error,
            });
            return 0;
        }
    }
    return {
        pendingLifecycle,
        completeSubagentRunWithRecovery,
        finalizeInterruptedSubagentRun,
        scheduleSubagentCompletionRetryAfterRestart,
    };
}
