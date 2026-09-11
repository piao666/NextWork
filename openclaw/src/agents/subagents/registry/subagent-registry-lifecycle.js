import { runWithGatewayIndependentRootWorkContinuation } from "../../../process/gateway-work-admission.js";
import { ensureCompletionState, ensureDeliveryState, getDeliveryLastError, } from "./subagent-delivery-state.js";
import { finalizeResumedAnnounceGiveUp, retryDeferredCompletedAnnounces, startSubagentAnnounceCleanupFlow, } from "./subagent-registry-lifecycle-announce-cleanup.js";
import { completeSubagentRunAttempt } from "./subagent-registry-lifecycle-completion.js";
import { refreshFrozenResultFromSession } from "./subagent-registry-lifecycle-delivery.js";
import { completeCleanupBookkeeping, scheduleRequesterSettleWake, } from "./subagent-registry-lifecycle-wake.js";
import { settleRequesterTurnAfterSessionSpawns } from "./subagent-registry-requester-yield.js";
import { compareSubagentRunGeneration } from "./subagent-run-generation.js";
export class SubagentLifecycleController {
    options;
    scheduledResumeTimers = new Set();
    pendingRequesterSettleWakeRearms = new Set();
    scheduledRequesterSettleWakeRuns = new Set();
    scheduledRequesterSettleWakeTimers = new Map();
    terminalCompletionLocks = new Map();
    terminalGenerations = new WeakMap();
    cleanupGenerations = new WeakMap();
    progressEndedEntries = new WeakSet();
    cleanupFailureCounts = new WeakMap();
    constructor(options) {
        this.options = options;
    }
    newerGenerationOwnsSession(entry) {
        return (entry.killReconciliation?.supersededAt !== undefined ||
            Array.from(this.options.runs.values()).some((candidate) => candidate.runId !== entry.runId &&
                candidate.childSessionKey === entry.childSessionKey &&
                compareSubagentRunGeneration(candidate, entry) > 0));
    }
    async acquireTerminalCompletionLock(runId) {
        const previous = this.terminalCompletionLocks.get(runId) ?? Promise.resolve();
        let releaseLock = () => { };
        const current = new Promise((resolve) => {
            releaseLock = resolve;
        });
        this.terminalCompletionLocks.set(runId, current);
        await previous;
        return () => {
            releaseLock();
            if (this.terminalCompletionLocks.get(runId) === current) {
                this.terminalCompletionLocks.delete(runId);
            }
        };
    }
    clearScheduledResumeTimers = () => {
        for (const timer of this.scheduledResumeTimers) {
            clearTimeout(timer);
        }
        this.scheduledResumeTimers.clear();
        for (const scheduled of this.scheduledRequesterSettleWakeTimers.values()) {
            clearTimeout(scheduled.timer);
        }
        this.scheduledRequesterSettleWakeTimers.clear();
        this.pendingRequesterSettleWakeRearms.clear();
    };
    addScheduledResumeTimer = (timer) => void this.scheduledResumeTimers.add(timer);
    deleteScheduledResumeTimer = (timer) => void this.scheduledResumeTimers.delete(timer);
    bumpCleanupGeneration(entry) {
        const generation = (this.cleanupGenerations.get(entry) ?? 0) + 1;
        this.cleanupGenerations.set(entry, generation);
        return generation;
    }
    isCleanupGeneration = (entry, generation) => this.cleanupGenerations.get(entry) === generation;
    isCleanupGenerationCurrent = (runId, entry, generation) => this.options.runs.get(runId) === entry &&
        entry.pauseReason !== "sessions_yield" &&
        this.isCleanupGeneration(entry, generation) &&
        !this.newerGenerationOwnsSession(entry);
    isCleanupAttemptCurrent = (runId, entry, generation) => entry.cleanupHandled === true && this.isCleanupGenerationCurrent(runId, entry, generation);
    isEndedHookOwnerCurrent = (runId, entry) => {
        const current = this.options.runs.get(runId);
        return (current === undefined || current === entry) && !this.newerGenerationOwnsSession(entry);
    };
    bumpTerminalGeneration(entry) {
        const generation = (this.terminalGenerations.get(entry) ?? 0) + 1;
        this.terminalGenerations.set(entry, generation);
        return generation;
    }
    isTerminalCallbackCurrent = (runId, entry, generation) => this.options.runs.get(runId) === entry &&
        entry.pauseReason !== "sessions_yield" &&
        this.terminalGenerations.get(entry) === generation;
    hasProgressEnded = (entry) => this.progressEndedEntries.has(entry);
    markProgressEnded = (entry) => void this.progressEndedEntries.add(entry);
    clearCleanupFailureCount = (entry) => void this.cleanupFailureCounts.delete(entry);
    incrementCleanupFailureCount(entry) {
        const count = (this.cleanupFailureCounts.get(entry) ?? 0) + 1;
        this.cleanupFailureCounts.set(entry, count);
        return count;
    }
    getRequesterSettleWakeTimer = (runId) => this.scheduledRequesterSettleWakeTimers.get(runId);
    setRequesterSettleWakeTimer = (runId, value) => void this.scheduledRequesterSettleWakeTimers.set(runId, value);
    deleteRequesterSettleWakeTimer = (runId) => void this.scheduledRequesterSettleWakeTimers.delete(runId);
    hasScheduledRequesterSettleWakeRun = (runId) => this.scheduledRequesterSettleWakeRuns.has(runId);
    markRequesterSettleWakeRunScheduled = (runId) => void this.scheduledRequesterSettleWakeRuns.add(runId);
    unmarkRequesterSettleWakeRunScheduled = (runId) => void this.scheduledRequesterSettleWakeRuns.delete(runId);
    markRequesterSettleWakeRearm = (runId) => void this.pendingRequesterSettleWakeRearms.add(runId);
    takeRequesterSettleWakeRearm = (runId) => this.pendingRequesterSettleWakeRearms.delete(runId);
    completeSubagentRun = async (completeParams) => {
        // Task finalization can make the run disappear from suspension blockers
        // before browser/MCP retirement and cleanup delivery hand off. Own this
        // entire transition as an independent root so that boundary stays atomic.
        // Callers can detach while retaining parent ALS, so nesting is intentional.
        await runWithGatewayIndependentRootWorkContinuation(async () => {
            await completeSubagentRunAttempt(this, completeParams);
        });
    };
    completeCleanupBookkeeping = (params) => {
        completeCleanupBookkeeping(this, params, (excludeRunId) => retryDeferredCompletedAnnounces(this, excludeRunId));
    };
    static discardTerminalDelivery(entry, completedAt, reason = "dismissed") {
        const delivery = ensureDeliveryState(entry);
        const payload = delivery.payload;
        if (reason === "dismissed") {
            delivery.disposition = "intentional_non_delivery";
            delivery.dismissedAt = completedAt;
        }
        else {
            delivery.discardedAt = completedAt;
            delivery.discardReason = "expired";
            delivery.discardedPayloadSummary = {
                requesterSessionKey: payload?.requesterSessionKey ?? entry.requesterSessionKey,
                childSessionKey: payload?.childSessionKey ?? entry.childSessionKey,
                childRunId: payload?.childRunId ?? entry.runId,
                endedAt: payload?.endedAt ?? entry.execution.endedAt,
                status: payload?.outcome?.status ?? entry.execution.outcome?.status,
                lastError: getDeliveryLastError(entry) ?? null,
            };
        }
        Object.assign(delivery, { status: "discarded", queueId: undefined, nextAttemptAt: undefined });
        delivery.payload = undefined;
        Object.assign(delivery, { createdAt: undefined, lastAttemptAt: undefined });
        Object.assign(delivery, {
            attemptCount: undefined,
            lastError: undefined,
            announcedAt: undefined,
        });
        Object.assign(delivery, { suspendedAt: undefined, suspendedReason: undefined });
        Object.assign(entry, { wakeOnDescendantSettle: undefined, cleanupHandled: true });
        const completion = ensureCompletionState(entry);
        Object.assign(completion, { fallbackResultText: undefined, fallbackCapturedAt: undefined });
        entry.cleanupCompletedAt = completedAt;
    }
    finalizeResumedAnnounceGiveUp = (params) => finalizeResumedAnnounceGiveUp(this, params);
    refreshFrozenResultFromSession = (sessionKey) => refreshFrozenResultFromSession(this, sessionKey);
    resumeRequesterSettleWake = (runId, entry) => scheduleRequesterSettleWake(this, runId, entry);
    settleRequesterTurnAfterSessionSpawns = (args) => settleRequesterTurnAfterSessionSpawns({
        ...args,
        runs: this.options.runs,
        persistOrThrow: (...runIds) => this.options.persistOrThrow(...runIds),
        schedule: (runId, entry) => {
            if (this.hasScheduledRequesterSettleWakeRun(runId)) {
                this.markRequesterSettleWakeRearm(runId);
                return;
            }
            scheduleRequesterSettleWake(this, runId, entry);
        },
    });
    startSubagentAnnounceCleanupFlow = (runId, entry) => startSubagentAnnounceCleanupFlow(this, runId, entry);
}
