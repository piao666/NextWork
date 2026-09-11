/** Cron service dependency, event, state, and public result types. */
import { LEGACY_IMPLICIT_AGENT_ID } from "../../routing/session-key.js";
import { toPublicCronJob } from "../public-job.js";
/** Builds event context only when a closed notification fact exists. */
export function cronFailureNotificationEventContext(failureNotificationDetail) {
    return failureNotificationDetail ? { failureNotificationDetail } : undefined;
}
/** Creates mutable cron service state with a concrete clock dependency. */
export function createCronServiceState(deps) {
    // The public CronService constructor shipped before roster-aware callers.
    // Preserve its implicit owner unless a static or dynamic configured default exists.
    const defaultAgentId = deps.defaultAgentId ?? (deps.resolveDefaultAgentId ? undefined : LEGACY_IMPLICIT_AGENT_ID);
    return {
        deps: { ...deps, defaultAgentId, nowMs: deps.nowMs ?? (() => Date.now()) },
        store: null,
        durableNextRunAtMsByJobId: new Map(),
        timer: null,
        running: false,
        activeTimerTicks: 0,
        stopped: false,
        lifecycleGeneration: 0,
        schedulingPaused: false,
        schedulerStarted: false,
        activeManualRunJobIds: new Set(),
        manualSetupTimeoutNotified: false,
        runAdmission: { active: 0, waiters: [], capacityListener: null },
        queuedRunReservationsByJobId: new Map(),
        op: Promise.resolve(),
        warnedDisabled: false,
        warnedInvalidPersistedJobKeys: new Set(),
        reportedUnavailableReaperAgentIds: new Set(),
        pendingQuarantineConfigJobs: [],
        lastQuarantineFailureWarnKey: null,
        storeLoadedAtMs: null,
    };
}
/** Dispatches a cron event without letting subscriber errors escape scheduler work. */
export function emit(state, evt, context) {
    try {
        const publicEvent = evt.job ? { ...evt, job: toPublicCronJob(evt.job) } : evt;
        if (context) {
            state.deps.onEvent?.(publicEvent, context);
        }
        else {
            state.deps.onEvent?.(publicEvent);
        }
    }
    catch {
        /* ignore */
    }
}
export function isImmediateCronRunMode(mode) {
    return mode === "force" || mode === "if-enabled";
}
