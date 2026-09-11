/** Shared cron operation invariants used across lifecycle, CRUD, and manual runs. */
import { clearCronJobActive, markCronJobActive } from "../active-jobs.js";
import { resolveCronJobEffectiveAgentId } from "../agent-id.js";
import { cronStreamScheduleKey } from "../stream-schedule.js";
import { recomputeUnownedCronSchedules } from "./run-recovery.js";
import { applyCronRuntimeRowsToState } from "./runtime-store.js";
import { ensureLoaded, runPostPersistCronNotifications } from "./store.js";
import { maybeNotifyIsolatedAgentSetupTimeout } from "./timer-notifications.js";
import { runsDetachedFromMainSession } from "./timer.js";
/** Resolves the effective agent using explicit job identity before configured defaults. */
export function resolveEffectiveJobAgentId(job, defaultAgentId) {
    return resolveCronJobEffectiveAgentId(job, defaultAgentId);
}
export function markManualCronJobActive(state, job) {
    const jobId = job.id;
    state.activeManualRunJobIds.add(jobId);
    return markCronJobActive(jobId, {
        payloadKind: job.payload.kind,
        preserveAcrossGenerationAdvance: !runsDetachedFromMainSession(job),
    });
}
export function clearManualCronJobActive(state, jobId, activeJobMarker) {
    state.activeManualRunJobIds.delete(jobId);
    clearCronJobActive(jobId, activeJobMarker);
    if (state.activeManualRunJobIds.size === 0) {
        state.manualSetupTimeoutNotified = false;
    }
}
export function maybeNotifyManualIsolatedSetupTimeout(state, result) {
    if (!result.isolatedAgentSetupTimeout || state.manualSetupTimeoutNotified) {
        return false;
    }
    const notified = maybeNotifyIsolatedAgentSetupTimeout(state, result);
    state.manualSetupTimeoutNotified ||= notified;
    return notified;
}
export async function ensureLoadedForRead(state) {
    await ensureLoaded(state, { skipRecompute: true });
    if (!state.store) {
        return;
    }
    // Read repair is row-owned and never advances a past-due slot (#16156).
    const maintenance = recomputeUnownedCronSchedules(state);
    runPostPersistCronNotifications(state, maintenance.notifications);
    applyCronRuntimeRowsToState(state, maintenance.jobs);
}
/** Resolves the current configured default agent without caching reloadable state. */
export function resolveCurrentDefaultAgentId(state) {
    return state.deps.resolveDefaultAgentId?.() ?? state.deps.defaultAgentId;
}
/** Returns whether a stream event still belongs to the job's current logical source. */
export function ownsStreamSource(job, streamScheduleKey, streamSourceIdentity) {
    return (job.schedule.kind === "stream" &&
        cronStreamScheduleKey(job.schedule) === streamScheduleKey &&
        job.state.streamSourceIdentity === streamSourceIdentity);
}
