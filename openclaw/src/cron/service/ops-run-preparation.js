import { resolveCronCompletionStatus } from "../completion-status.js";
import { resolveCronJobConfigRevision } from "../config-revision.js";
import { createCronRunDiagnosticsFromError } from "../run-diagnostics.js";
import { finishCronRunReceiptInDatabase, releaseLocalCronRunReceiptOwnership, } from "../store/run-receipt-store.js";
import { normalizeCronRunErrorText } from "./execution-errors.js";
import { failureNotificationDeliveryFromJobState } from "./failure-alerts.js";
import { findJobOrThrow, hasActiveCronRun, isJobDue, isJobEnabled } from "./jobs-scheduling.js";
import { assertSupportedJobSpec } from "./jobs-validation.js";
import { locked } from "./locked.js";
import { markManualCronJobActive, ownsStreamSource } from "./ops-shared.js";
import { activateQueuedCronRun, cleanupQueuedCronRunReservations, isQueuedCronRunReservationCurrent, persistQueuedCronRunReservations, releaseQueuedCronRun, reserveQueuedCronRun, } from "./run-admission.js";
import { recomputeUnownedCronSchedules } from "./run-recovery.js";
import { applyCronRuntimeRowsToState, commitCronRuntimeRows } from "./runtime-store.js";
import { cronFailureNotificationEventContext, emit, isImmediateCronRunMode } from "./state.js";
import { ensureLoaded, runPostPersistCronNotifications, warnIfDisabled } from "./store.js";
import { tryCreateCronTaskRunHandle, tryFinishCronTaskRun } from "./task-runs.js";
import { applyJobResult, armTimer } from "./timer.js";
export function emitCronRunFinished(state, evt, tracker, taskRunId, details) {
    const event = {
        ...evt,
        completionStatus: evt.completionStatus ??
            resolveCronCompletionStatus({ status: evt.status, deliveryStatus: evt.deliveryStatus }),
    };
    tryFinishCronTaskRun(state, {
        taskRunId,
        job: evt.job,
        event,
        errorClassification: details?.errorClassification,
        ...(details?.scriptResult ? { scriptResult: details.scriptResult } : {}),
        ...(details?.triggerEval ? { triggerEval: details.triggerEval } : {}),
    });
    emit(state, event, cronFailureNotificationEventContext(details?.failureNotificationDetail));
    if (tracker) {
        tracker.emitted = true;
    }
}
function admitsStreamSourceRun(job, streamScheduleKey, streamSourceIdentity) {
    if (streamScheduleKey === undefined && streamSourceIdentity === undefined) {
        return true;
    }
    return (streamScheduleKey !== undefined &&
        streamSourceIdentity !== undefined &&
        isJobEnabled(job) &&
        ownsStreamSource(job, streamScheduleKey, streamSourceIdentity));
}
async function skipInvalidPersistedManualRun(params) {
    const postPersistNotifications = [];
    const endedAt = params.state.deps.nowMs();
    const errorText = normalizeCronRunErrorText(params.error);
    const diagnostics = createCronRunDiagnosticsFromError("cron-preflight", errorText, {
        severity: "warn",
        nowMs: params.state.deps.nowMs,
    });
    applyJobResult(params.state, params.job, {
        status: "skipped",
        completionStatus: "failed",
        error: errorText,
        diagnostics,
        startedAt: endedAt,
        endedAt,
    }, {
        scheduleMode: isImmediateCronRunMode(params.mode) ? "preserve" : "advance",
        deferredNotifications: postPersistNotifications,
    });
    emitCronRunFinished(params.state, {
        jobId: params.job.id,
        action: "finished",
        job: params.job,
        status: "skipped",
        error: errorText,
        diagnostics,
        runId: params.runId,
        runAtMs: endedAt,
        durationMs: params.job.state.lastDurationMs,
        nextRunAtMs: params.job.state.nextRunAtMs,
        deliveryStatus: params.job.state.lastDeliveryStatus,
        deliveryError: params.job.state.lastDeliveryError,
        failureNotificationDelivery: failureNotificationDeliveryFromJobState(params.job),
    }, params.terminalTracker);
    const committedJob = commitCronRuntimeRows({
        state: params.state,
        jobIds: [params.job.id],
        operationLabel: "cron.invalid-manual-run",
        mutate: ({ jobs }) => {
            const current = jobs.get(params.job.id);
            if (!current ||
                resolveCronJobConfigRevision(current) !== resolveCronJobConfigRevision(params.job)) {
                return { value: undefined };
            }
            current.enabled = params.job.enabled;
            current.updatedAtMs = params.job.updatedAtMs;
            current.state = structuredClone(params.job.state);
            return { upsertJobIds: [current.id], value: current };
        },
    });
    if (!committedJob) {
        armTimer(params.state);
        return;
    }
    runPostPersistCronNotifications(params.state, postPersistNotifications);
    applyCronRuntimeRowsToState(params.state, [committedJob]);
    armTimer(params.state);
}
function recomputeManualRunPreflight(state, id, mode) {
    const maintenance = recomputeUnownedCronSchedules(state, {
        ...(isImmediateCronRunMode(mode) ? { preserveExpiredPacedNextRunJobId: id } : {}),
        skipScheduleErrorHandling: true,
    });
    runPostPersistCronNotifications(state, maintenance.notifications);
    applyCronRuntimeRowsToState(state, maintenance.jobs);
}
async function inspectManualRunPreflight(state, id, mode, runId, terminalTracker, streamScheduleKey, streamSourceIdentity) {
    return await locked(state, async () => {
        warnIfDisabled(state, "run");
        await ensureLoaded(state, { skipRecompute: true });
        if (state.stopped) {
            return { ok: true, ran: false, reason: "stopped" };
        }
        // Normalize job tick state (clears stale runningAtMs markers) before
        // checking if already running, so a stale marker from a crashed Phase-1
        // persist does not block manual triggers for up to STUCK_RUN_MS (#17554).
        recomputeManualRunPreflight(state, id, mode);
        const job = findJobOrThrow(state, id);
        if (mode === "if-enabled" && (!isJobEnabled(job) || job.state.autoDisabled)) {
            return { ok: true, ran: false, reason: "disabled" };
        }
        if (!admitsStreamSourceRun(job, streamScheduleKey, streamSourceIdentity)) {
            return { ok: true, ran: false, reason: "not-due" };
        }
        try {
            assertSupportedJobSpec(job);
        }
        catch (error) {
            await skipInvalidPersistedManualRun({ state, job, mode, runId, terminalTracker, error });
            return { ok: true, ran: false, reason: "invalid-spec" };
        }
        if (hasActiveCronRun(job)) {
            return { ok: true, ran: false, reason: "already-running" };
        }
        const now = state.deps.nowMs();
        const due = isJobDue(job, now, { forced: isImmediateCronRunMode(mode) });
        if (!due) {
            return { ok: true, ran: false, reason: "not-due" };
        }
        return { ok: true, runnable: true, job, now };
    });
}
export async function inspectManualRunDisposition(state, id, mode) {
    // Queue callers need a cheap eligibility check before entering the command
    // lane; the real reservation happens later under lock in prepareManualRun.
    const result = await inspectManualRunPreflight(state, id, mode);
    if (!result.ok) {
        return result;
    }
    if ("reason" in result) {
        return result;
    }
    return { ok: true, runnable: true };
}
export async function prepareManualRun(state, id, mode, opts) {
    const preflight = await inspectManualRunPreflight(state, id, mode, opts?.runId, opts?.terminalTracker, opts?.streamScheduleKey, opts?.streamSourceIdentity);
    if (!preflight.ok) {
        return preflight;
    }
    if ("reason" in preflight) {
        return {
            ok: true,
            ran: false,
            reason: preflight.reason,
        };
    }
    return await locked(state, async () => {
        // Reserve this run under lock, then execute outside lock so read ops
        // (`list`, `status`) stay responsive while the run is in progress.
        if (state.stopped) {
            return { ok: true, ran: false, reason: "stopped" };
        }
        // The initial preflight is advisory. A command-lane wait or another cron
        // run can change this job before its reservation is persisted.
        await ensureLoaded(state, { skipRecompute: true });
        recomputeManualRunPreflight(state, id, mode);
        const job = findJobOrThrow(state, id);
        if (mode === "if-enabled" && (!isJobEnabled(job) || job.state.autoDisabled)) {
            return { ok: true, ran: false, reason: "disabled" };
        }
        if (!admitsStreamSourceRun(job, opts?.streamScheduleKey, opts?.streamSourceIdentity)) {
            return { ok: true, ran: false, reason: "not-due" };
        }
        try {
            assertSupportedJobSpec(job);
        }
        catch (error) {
            await skipInvalidPersistedManualRun({
                state,
                job,
                mode,
                runId: opts?.runId,
                terminalTracker: opts?.terminalTracker,
                error,
            });
            return { ok: true, ran: false, reason: "invalid-spec" };
        }
        if (hasActiveCronRun(job)) {
            return { ok: true, ran: false, reason: "already-running" };
        }
        opts?.commitGuard?.();
        const reservationAt = state.deps.nowMs();
        if (!isJobDue(job, reservationAt, { forced: isImmediateCronRunMode(mode) })) {
            return { ok: true, ran: false, reason: "not-due" };
        }
        // Persist the queued marker before releasing lock so timer ticks that
        // force-reload from disk cannot start the same job concurrently.
        const [reserved] = await persistQueuedCronRunReservations({
            state,
            candidates: [job],
            ...(isImmediateCronRunMode(mode) ? { immediateJobIds: new Set([job.id]) } : {}),
            reservedAtMs: reservationAt,
        });
        if (!reserved) {
            return { ok: true, ran: false, reason: "already-running" };
        }
        const reservedJob = reserved.job;
        const reservationIdentity = reserveQueuedCronRun(state, reservedJob.id, reservationAt, {
            runReceipt: reserved.runReceipt,
            preserveWhenDisabled: mode === "force" && !isJobEnabled(job),
        });
        if (state.stopped) {
            try {
                await releasePreparedManualReservationWithRetry(state, {
                    jobId: reservedJob.id,
                    reservationIdentity,
                });
            }
            catch (error) {
                releaseQueuedCronRun(state, job.id, reservationIdentity);
                throw error;
            }
            return { ok: true, ran: false, reason: "stopped" };
        }
        return {
            ok: true,
            ran: true,
            jobId: reservedJob.id,
            runId: opts?.runId,
            terminalTracker: opts?.terminalTracker,
            owningCronLaneTaskMarker: opts?.owningCronLaneTaskMarker,
            reservationAt,
            scheduleOwnershipAtMs: opts?.scheduleOwnershipAtMs ?? reservationAt,
            reservationIdentity,
            wasEnabled: isJobEnabled(job),
            ...(opts?.payload ? { payload: structuredClone(opts.payload) } : {}),
            ...(opts?.evaluateTrigger ? { evaluateTrigger: true } : {}),
            ...(opts?.streamBatch !== undefined ? { streamBatch: opts.streamBatch } : {}),
            ...(opts?.streamScheduleKey !== undefined
                ? { streamScheduleKey: opts.streamScheduleKey }
                : {}),
            ...(opts?.streamSourceIdentity !== undefined
                ? { streamSourceIdentity: opts.streamSourceIdentity }
                : {}),
            ...(opts?.onTriggerDisposition ? { onTriggerDisposition: opts.onTriggerDisposition } : {}),
        };
    });
}
export async function activatePreparedManualRun(state, prepared, mode) {
    return await locked(state, async () => {
        // Reservations can wait behind another cron run. Reload under the service
        // lock so disabling, rescheduling, or removing the job wins that wait.
        await ensureLoaded(state, { forceReload: true, skipRecompute: true });
        if (state.stopped) {
            await releasePreparedManualReservationWithRetry(state, prepared);
            return { ok: true, ran: false, reason: "stopped" };
        }
        const job = state.store?.jobs.find((entry) => entry.id === prepared.jobId);
        if (!job) {
            await releasePreparedManualReservationWithRetry(state, prepared);
            return { ok: true, ran: false, reason: "not-due" };
        }
        if (!isQueuedCronRunReservationCurrent(state, prepared.jobId, prepared.reservationIdentity) ||
            job.state.queuedAtMs !== prepared.reservationAt) {
            await releasePreparedManualReservationWithRetry(state, prepared);
            return { ok: true, ran: false, reason: "not-due" };
        }
        if (mode === "if-enabled" && (!isJobEnabled(job) || job.state.autoDisabled)) {
            await releasePreparedManualReservationWithRetry(state, prepared);
            return { ok: true, ran: false, reason: "disabled" };
        }
        if (!admitsStreamSourceRun(job, prepared.streamScheduleKey, prepared.streamSourceIdentity)) {
            // This is reservation identity, not watcher ownership: a force run can
            // wait behind cron admission after its owner has stopped for replacement.
            // The logical source identity rejects retired batches even when the
            // schedule key is unchanged (disable→re-enable, A→B→A).
            await releasePreparedManualReservationWithRetry(state, prepared);
            return { ok: true, ran: false, reason: "not-due" };
        }
        const dueProbe = structuredClone(job);
        delete dueProbe.state.queuedAtMs;
        if ((prepared.wasEnabled && !isJobEnabled(job)) ||
            !isJobDue(dueProbe, state.deps.nowMs(), { forced: isImmediateCronRunMode(mode) })) {
            await releasePreparedManualReservationWithRetry(state, prepared);
            return { ok: true, ran: false, reason: "not-due" };
        }
        try {
            assertSupportedJobSpec(job);
        }
        catch (error) {
            await skipInvalidPersistedManualRun({
                state,
                job,
                mode,
                runId: prepared.runId,
                terminalTracker: prepared.terminalTracker,
                error,
            });
            releaseQueuedCronRun(state, prepared.jobId, prepared.reservationIdentity);
            return { ok: true, ran: false, reason: "invalid-spec" };
        }
        const activation = await activateQueuedCronRun({
            state,
            job,
            reservationIdentity: prepared.reservationIdentity,
            onUnavailableRollbackError: async () => {
                await releasePreparedManualReservationWithRetry(state, prepared);
            },
        });
        if (activation.kind === "unavailable") {
            return { ok: true, ran: false, reason: activation.reason };
        }
        if (activation.kind === "fenced") {
            await releasePreparedManualReservationWithRetry(state, prepared);
            return { ok: true, ran: false, reason: "already-running" };
        }
        const { job: activatedJob, startedAt } = activation;
        emit(state, {
            jobId: activatedJob.id,
            action: "started",
            job: activatedJob,
            runAtMs: startedAt,
        });
        const taskRun = tryCreateCronTaskRunHandle({
            state,
            job: activatedJob,
            startedAt,
            runReceipt: activation.runReceipt,
            publicRunId: prepared.runId,
        });
        const taskRunId = taskRun?.runId;
        const activeJobMarker = markManualCronJobActive(state, job);
        // Execute against a snapshot so later reload/merge can preserve delivery
        // target writeback from disk without mutating the running object.
        const admittedJob = structuredClone(activatedJob);
        const executionJob = structuredClone(activatedJob);
        if (isImmediateCronRunMode(mode) && executionJob.trigger && !prepared.evaluateTrigger) {
            // Immediate modes run the payload now; strip the gate only from this snapshot
            // so persisted trigger state and future due evaluations stay intact.
            delete executionJob.trigger;
        }
        if (prepared.payload) {
            executionJob.payload = structuredClone(prepared.payload);
        }
        return {
            ...prepared,
            startedAt,
            runId: prepared.runId ?? taskRunId,
            taskRunId,
            taskId: taskRun?.taskId,
            flowId: taskRun?.flowId,
            activeJobMarker,
            admittedJob,
            executionJob,
            runReceipt: activation.runReceipt,
        };
    });
}
async function releasePreparedManualReservation(state, prepared) {
    if (state.queuedRunReservationsByJobId.get(prepared.jobId)?.identity !==
        prepared.reservationIdentity) {
        return;
    }
    const committedJob = commitCronRuntimeRows({
        state,
        jobIds: [prepared.jobId],
        operationLabel: "cron.manual-reservation-cleanup",
        mutate: ({ database, jobs }) => {
            const job = jobs.get(prepared.jobId);
            const ownership = state.queuedRunReservationsByJobId.get(prepared.jobId);
            if (ownership?.identity !== prepared.reservationIdentity) {
                return { value: undefined };
            }
            finishCronRunReceiptInDatabase({
                database,
                handle: ownership.runReceipt,
                status: "skipped",
                finishedAtMs: state.deps.nowMs(),
                error: "cron manual reservation abandoned before completion",
            });
            if (!job) {
                return { value: undefined };
            }
            const queuedMatches = ownership.markerAtMs === job.state.queuedAtMs;
            const runningMatches = ownership.markerAtMs === job.state.runningAtMs;
            if (!queuedMatches && !runningMatches) {
                return { value: undefined };
            }
            if (ownership.activationPreviousLastError) {
                job.state.lastError = ownership.activationPreviousLastError.value;
            }
            if (queuedMatches) {
                delete job.state.queuedAtMs;
            }
            if (runningMatches) {
                delete job.state.runningAtMs;
            }
            return { upsertJobIds: [job.id], value: job };
        },
    });
    if (committedJob) {
        applyCronRuntimeRowsToState(state, [committedJob]);
    }
    const ownership = state.queuedRunReservationsByJobId.get(prepared.jobId);
    if (ownership?.identity === prepared.reservationIdentity) {
        releaseLocalCronRunReceiptOwnership(ownership.runReceipt);
    }
    releaseQueuedCronRun(state, prepared.jobId, prepared.reservationIdentity);
}
export async function releasePreparedManualReservationWithRetry(state, prepared) {
    try {
        await releasePreparedManualReservation(state, prepared);
    }
    catch {
        try {
            await releasePreparedManualReservation(state, prepared);
        }
        catch (error) {
            // No caller owns another retry. Let stale-marker recovery see the
            // durable marker instead of retaining a process-only queued claim.
            const ownership = state.queuedRunReservationsByJobId.get(prepared.jobId);
            if (ownership?.identity === prepared.reservationIdentity) {
                releaseLocalCronRunReceiptOwnership(ownership.runReceipt);
            }
            releaseQueuedCronRun(state, prepared.jobId, prepared.reservationIdentity);
            throw error;
        }
    }
}
export async function releasePreparedManualReservationAfterReloadWithRetry(state, prepared) {
    await cleanupQueuedCronRunReservations({
        state,
        reservations: [prepared],
        restoreLastError: false,
    });
}
