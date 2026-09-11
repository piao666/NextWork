// Coordinates atomic host suspension preparation and terminal-policy-aware drain leases.
import { randomUUID } from "node:crypto";
import { tryBeginGatewaySuspendAdmission } from "../process/gateway-work-admission.js";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import { createGatewayActiveWorkSnapshot, } from "./gateway-active-work.js";
const GATEWAY_SUSPEND_TTL_MS = 2 * 60000;
const GATEWAY_SUSPEND_RETRY_AFTER_MS = 20000;
const GATEWAY_SCHEDULER_RECOVERY_RETRY_MS = 1000;
const COORDINATOR_STATE = resolveGlobalSingleton(Symbol.for("openclaw.gatewaySuspendCoordinatorState"), () => ({
    current: null,
    retiredForLifecycleReset: null,
}));
function schedulerRecoveryResult() {
    return {
        status: "recovering",
        reason: "scheduler-resume-failed",
        retryAfterMs: GATEWAY_SCHEDULER_RECOVERY_RETRY_MS,
    };
}
function clearEntryTimer(entry) {
    entry.timerGeneration = (entry.timerGeneration ?? 0) + 1;
    if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
    }
}
function scheduleEntry(entry, delayMs, callback) {
    clearEntryTimer(entry);
    const generation = entry.timerGeneration;
    entry.timer = setTimeout(() => {
        if (entry.timerGeneration === generation) {
            callback();
        }
    }, delayMs);
    entry.timer.unref?.();
}
function resumeAndReopen(entry) {
    try {
        entry.resumeScheduling();
    }
    catch (err) {
        entry.warn?.(`gateway scheduler recovery failed: ${String(err)}`);
        enterSchedulerRecovery(entry);
        return false;
    }
    if (COORDINATOR_STATE.current !== entry) {
        return true;
    }
    if (!entry.reopenAdmission()) {
        entry.warn?.("gateway scheduler recovery could not reopen admission");
        enterSchedulerRecovery(entry);
        return false;
    }
    clearEntryTimer(entry);
    COORDINATOR_STATE.current = null;
    return true;
}
function enterSchedulerRecovery(entry) {
    if (COORDINATOR_STATE.current !== entry) {
        return;
    }
    if (entry.kind === "recovering") {
        scheduleRecoveryRetry(entry);
        return;
    }
    clearEntryTimer(entry);
    const recovery = {
        kind: "recovering",
        owner: entry.owner,
        resumeScheduling: entry.resumeScheduling,
        reopenAdmission: entry.reopenAdmission,
        warn: entry.warn,
    };
    COORDINATOR_STATE.current = recovery;
    scheduleRecoveryRetry(recovery);
}
function scheduleRecoveryRetry(entry) {
    scheduleEntry(entry, GATEWAY_SCHEDULER_RECOVERY_RETRY_MS, () => {
        if (COORDINATOR_STATE.current === entry) {
            resumeAndReopen(entry);
        }
    });
}
function normalizeExpiredHeldSuspension(held) {
    if (held.nowMs() < held.expiresAtMs) {
        return held;
    }
    resumeAndReopen(held);
    return COORDINATOR_STATE.current;
}
function armSchedulerRecovery(recovery) {
    const entry = { kind: "recovering", ...recovery };
    scheduleRecoveryRetry(entry);
    return entry;
}
// Rollback stays fail-closed: scheduler recovery must finish before admission
// reopens, otherwise an old retry can resume scheduling under a newer lease.
function resumeSchedulingBeforeReopen(params) {
    if (params.isInvalidated()) {
        return true;
    }
    try {
        params.resumeScheduling();
    }
    catch (err) {
        params.warn?.(`gateway scheduler resume failed during suspension rollback: ${String(err)}`);
        COORDINATOR_STATE.current = armSchedulerRecovery({
            owner: params.owner,
            resumeScheduling: params.resumeScheduling,
            reopenAdmission: params.reopenAdmission,
            warn: params.warn,
        });
        return false;
    }
    if (!params.isInvalidated()) {
        params.reopenAdmission();
    }
    return true;
}
function armExpiry(held) {
    const entry = { kind: "held", ...held };
    scheduleEntry(entry, GATEWAY_SUSPEND_TTL_MS, () => {
        if (COORDINATOR_STATE.current === entry) {
            resumeAndReopen(entry);
        }
    });
    return entry;
}
function renewHeldSuspension(held, nowMs) {
    held.expiresAtMs = nowMs + GATEWAY_SUSPEND_TTL_MS;
    scheduleEntry(held, GATEWAY_SUSPEND_TTL_MS, () => {
        if (COORDINATOR_STATE.current === held) {
            resumeAndReopen(held);
        }
    });
}
function refreshHeldSuspension(held) {
    if (held.phase.status === "ready") {
        return held.phase;
    }
    // Polls and renewals must retain the update's terminal policy until the lease is ready.
    const snapshot = createGatewayActiveWorkSnapshot(held.phase.inspect, {
        ignoreTerminalSessions: held.terminalPolicy === "terminate",
    });
    if (!snapshot.idle) {
        held.phase.snapshot = snapshot;
        return held.phase;
    }
    if (!held.phase.commitAdmission()) {
        throw new Error("gateway suspension admission changed during drain completion");
    }
    held.phase = { status: "ready", snapshot };
    return held.phase;
}
function heldPrepareResult(held, phase = refreshHeldSuspension(held)) {
    const result = {
        suspensionId: held.suspensionId,
        expiresAtMs: held.expiresAtMs,
        activeCount: phase.snapshot.counts.totalActive,
        blockers: phase.snapshot.blockers,
    };
    return phase.status === "draining"
        ? { status: "draining", ...result, retryAfterMs: GATEWAY_SUSPEND_RETRY_AFTER_MS }
        : { status: "ready", ...result };
}
/** Acquire an idle lease, or optionally preserve existing work behind a drain fence. */
export function prepareGatewaySuspend(params) {
    const terminalPolicy = params.terminalPolicy ?? "preserve";
    const drain = params.drain === true;
    const activeWorkOptions = {
        ignoreTerminalSessions: terminalPolicy === "terminate",
    };
    const nowMs = (params.nowMs ?? Date.now)();
    const current = COORDINATOR_STATE.current;
    if (current?.kind === "recovering") {
        return schedulerRecoveryResult();
    }
    const existing = current ? normalizeExpiredHeldSuspension(current) : null;
    if (existing?.kind === "recovering") {
        return schedulerRecoveryResult();
    }
    if (existing) {
        if (existing.requestId !== params.requestId ||
            existing.terminalPolicy !== terminalPolicy ||
            existing.drain !== drain) {
            return { status: "conflict", expiresAtMs: existing.expiresAtMs };
        }
        existing.nowMs = params.nowMs ?? Date.now;
        renewHeldSuspension(existing, nowMs);
        return heldPrepareResult(existing);
    }
    const owner = {};
    let suspensionInvalidated = false;
    const admission = tryBeginGatewaySuspendAdmission(() => {
        suspensionInvalidated = true;
        const activeEntry = COORDINATOR_STATE.current;
        if (activeEntry?.owner !== owner) {
            return;
        }
        clearEntryTimer(activeEntry);
        COORDINATOR_STATE.current = null;
        // Restart drain must not resume the old scheduler while shutdown is in
        // flight. Keep its cleanup until the next in-process lifecycle begins.
        COORDINATOR_STATE.retiredForLifecycleReset = activeEntry;
    });
    if (!admission) {
        const snapshot = createGatewayActiveWorkSnapshot(params.inspect, activeWorkOptions);
        return {
            status: "busy",
            reason: "gateway-draining",
            retryAfterMs: GATEWAY_SUSPEND_RETRY_AFTER_MS,
            activeCount: snapshot.counts.totalActive,
            blockers: snapshot.blockers,
        };
    }
    let schedulingPaused = false;
    let admissionHeld = false;
    try {
        params.pauseScheduling();
        schedulingPaused = true;
        const snapshot = createGatewayActiveWorkSnapshot(params.inspect, activeWorkOptions);
        if (!snapshot.idle && !drain) {
            const resumed = resumeSchedulingBeforeReopen({
                owner,
                resumeScheduling: params.resumeScheduling,
                reopenAdmission: admission.rollback,
                isInvalidated: () => suspensionInvalidated,
                warn: params.warn,
            });
            schedulingPaused = false;
            if (!resumed) {
                return schedulerRecoveryResult();
            }
            return {
                status: "busy",
                reason: "active-work",
                retryAfterMs: GATEWAY_SUSPEND_RETRY_AFTER_MS,
                activeCount: snapshot.counts.totalActive,
                blockers: snapshot.blockers,
            };
        }
        const admissionTransition = snapshot.idle ? admission.commit : admission.drain;
        if (!admissionTransition()) {
            throw new Error("gateway suspension admission changed during preparation");
        }
        admissionHeld = true;
        const suspensionId = (params.createSuspensionId ?? randomUUID)();
        const expiresAtMs = nowMs + GATEWAY_SUSPEND_TTL_MS;
        const held = armExpiry({
            owner,
            requestId: params.requestId,
            terminalPolicy,
            drain,
            suspensionId,
            expiresAtMs,
            phase: snapshot.idle
                ? { status: "ready", snapshot }
                : {
                    status: "draining",
                    snapshot,
                    inspect: params.inspect,
                    commitAdmission: admission.commit,
                },
            reopenAdmission: admission.release,
            resumeScheduling: params.resumeScheduling,
            nowMs: params.nowMs ?? Date.now,
            warn: params.warn,
        });
        COORDINATOR_STATE.current = held;
        return heldPrepareResult(held, held.phase);
    }
    catch (err) {
        if (schedulingPaused) {
            const resumed = resumeSchedulingBeforeReopen({
                owner,
                resumeScheduling: params.resumeScheduling,
                reopenAdmission: admissionHeld ? admission.release : admission.rollback,
                isInvalidated: () => suspensionInvalidated,
                warn: params.warn,
            });
            if (!resumed) {
                return schedulerRecoveryResult();
            }
        }
        else if (admissionHeld) {
            admission.release();
        }
        else {
            admission.rollback();
        }
        throw err;
    }
}
export function getGatewaySuspendStatus(suspensionId) {
    const current = COORDINATOR_STATE.current;
    if (current?.kind === "recovering") {
        return schedulerRecoveryResult();
    }
    const held = current ? normalizeExpiredHeldSuspension(current) : null;
    if (held?.kind === "recovering") {
        return schedulerRecoveryResult();
    }
    if (!held) {
        return { status: "running" };
    }
    if (held.suspensionId !== suspensionId) {
        return { status: "conflict", expiresAtMs: held.expiresAtMs };
    }
    const phase = refreshHeldSuspension(held);
    if (phase.status === "draining") {
        return {
            status: "draining",
            expiresAtMs: held.expiresAtMs,
            activeCount: phase.snapshot.counts.totalActive,
            blockers: phase.snapshot.blockers,
            retryAfterMs: GATEWAY_SUSPEND_RETRY_AFTER_MS,
        };
    }
    return { status: "ready", expiresAtMs: held.expiresAtMs };
}
export function resumeGatewaySuspend(suspensionId) {
    const current = COORDINATOR_STATE.current;
    if (current?.kind === "recovering") {
        return {
            ok: false,
            reason: "scheduler-resume-failed",
            retryAfterMs: GATEWAY_SCHEDULER_RECOVERY_RETRY_MS,
        };
    }
    const held = current ? normalizeExpiredHeldSuspension(current) : null;
    if (held?.kind === "recovering") {
        return {
            ok: false,
            reason: "scheduler-resume-failed",
            retryAfterMs: GATEWAY_SCHEDULER_RECOVERY_RETRY_MS,
        };
    }
    if (!held) {
        return {
            ok: true,
            status: "running",
            resumed: false,
        };
    }
    if (held.suspensionId !== suspensionId) {
        return { ok: false, reason: "suspension-mismatch" };
    }
    if (!resumeAndReopen(held)) {
        return {
            ok: false,
            reason: "scheduler-resume-failed",
            retryAfterMs: GATEWAY_SCHEDULER_RECOVERY_RETRY_MS,
        };
    }
    return {
        ok: true,
        status: "running",
        resumed: true,
    };
}
function resetGatewaySuspendCoordinator() {
    const current = COORDINATOR_STATE.current;
    const retired = COORDINATOR_STATE.retiredForLifecycleReset;
    COORDINATOR_STATE.current = null;
    COORDINATOR_STATE.retiredForLifecycleReset = null;
    const entries = current && current !== retired ? [current, retired] : [current ?? retired];
    for (const entry of entries) {
        if (!entry) {
            continue;
        }
        clearEntryTimer(entry);
        try {
            entry.resumeScheduling();
        }
        catch (err) {
            entry.warn?.(`gateway scheduler resume failed during lifecycle reset: ${String(err)}`);
        }
        entry.reopenAdmission();
    }
}
// An in-process restart rebuilds scheduler and admission ownership. Resume and
// discard the old suspension first so paused work cannot leak across lifecycles.
export function resetGatewaySuspendCoordinatorForLifecycleRestart() {
    resetGatewaySuspendCoordinator();
}
