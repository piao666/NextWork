// Coordinates process-wide root work admission with reversible host suspension.
import { AsyncLocalStorage } from "node:async_hooks";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
export class GatewayDrainingError extends Error {
    constructor(message = "Gateway is draining; new tasks are not accepted") {
        super(message);
        this.name = "GatewayDrainingError";
    }
}
const admissionLog = createSubsystemLogger("gateway/admission");
const GATEWAY_WORK_ADMISSION_STATE = resolveGlobalSingleton(Symbol.for("openclaw.gatewayWorkAdmissionState"), () => ({
    restartDraining: false,
    restartDrainController: new AbortController(),
    restartSignalPending: false,
    restartSignalGeneration: 0,
    suspendPhase: "accepting",
    suspendGeneration: 0,
    activeRootWork: new Set(),
    currentRootWork: new AsyncLocalStorage(),
    suspendOpenWaiters: new Set(),
}));
function logAdmissionClosed(reason) {
    admissionLog.info(`admission closed: ${reason}`);
}
function logAdmissionReopened(reason) {
    admissionLog.info(`admission reopened: ${reason}`);
}
function createGatewayRootWorkAdmission() {
    const admission = { references: 1, released: false };
    GATEWAY_WORK_ADMISSION_STATE.activeRootWork.add(admission);
    const release = createGatewayRootWorkRelease(admission);
    return {
        ownsRoot: true,
        release,
        run: async (run) => await GATEWAY_WORK_ADMISSION_STATE.currentRootWork.run(admission, run),
    };
}
function createGatewayRootWorkRelease(admission) {
    let leaseReleased = false;
    return () => {
        if (leaseReleased || admission.released) {
            return;
        }
        leaseReleased = true;
        admission.references -= 1;
        if (admission.references > 0) {
            return;
        }
        admission.released = true;
        GATEWAY_WORK_ADMISSION_STATE.activeRootWork.delete(admission);
    };
}
function invalidateSuspendAdmission() {
    const callback = GATEWAY_WORK_ADMISSION_STATE.suspendInvalidated;
    const wasClosed = GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== "accepting";
    GATEWAY_WORK_ADMISSION_STATE.suspendInvalidated = undefined;
    GATEWAY_WORK_ADMISSION_STATE.suspendPhase = "accepting";
    GATEWAY_WORK_ADMISSION_STATE.suspendGeneration += 1;
    resolveSuspendOpenWaiters();
    // Restart drain supersedes suspension without reopening process admission.
    if (wasClosed && !GATEWAY_WORK_ADMISSION_STATE.restartDraining) {
        logAdmissionReopened("suspend phase");
    }
    callback?.();
}
function clearRestartSignalFence() {
    if (GATEWAY_WORK_ADMISSION_STATE.restartDraining ||
        !GATEWAY_WORK_ADMISSION_STATE.restartSignalPending) {
        return false;
    }
    GATEWAY_WORK_ADMISSION_STATE.restartSignalPending = false;
    GATEWAY_WORK_ADMISSION_STATE.restartSignalGeneration += 1;
    resolveSuspendOpenWaiters();
    if (GATEWAY_WORK_ADMISSION_STATE.suspendPhase === "accepting") {
        logAdmissionReopened("restart-signal fence");
    }
    else {
        admissionLog.info("restart-signal fence cleared; suspension remains closed");
    }
    return true;
}
function resolveSuspendOpenWaiters() {
    const waiters = Array.from(GATEWAY_WORK_ADMISSION_STATE.suspendOpenWaiters);
    GATEWAY_WORK_ADMISSION_STATE.suspendOpenWaiters.clear();
    for (const resolve of waiters) {
        resolve();
    }
}
/** True while restart signal/drain or host suspension rejects new process work. */
export function isGatewayWorkAdmissionClosed() {
    return (GATEWAY_WORK_ADMISSION_STATE.restartDraining ||
        GATEWAY_WORK_ADMISSION_STATE.restartSignalPending ||
        GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== "accepting");
}
/** Existing admitted roots may finish spawning subordinate command/session work.
 * New async chains still see the global fence, preserving refuse-only suspension. */
export function isGatewaySubordinateWorkAdmissionClosed() {
    if (GATEWAY_WORK_ADMISSION_STATE.restartDraining ||
        GATEWAY_WORK_ADMISSION_STATE.restartSignalPending) {
        return true;
    }
    const current = GATEWAY_WORK_ADMISSION_STATE.currentRootWork.getStore();
    if (current) {
        // Reset/release retires inherited ALS descendants. They must explicitly
        // re-enter admission instead of spawning untracked subordinate work.
        return current.released;
    }
    return GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== "accepting";
}
export function getGatewaySuspendAdmissionPhase() {
    return GATEWAY_WORK_ADMISSION_STATE.suspendPhase;
}
export function isGatewayRestartDraining() {
    return (GATEWAY_WORK_ADMISSION_STATE.restartDraining ||
        GATEWAY_WORK_ADMISSION_STATE.restartSignalPending);
}
export function getGatewayRestartDrainSignal() {
    return GATEWAY_WORK_ADMISSION_STATE.restartDrainController.signal;
}
export function isGatewayRestartDrainError(error) {
    return error instanceof GatewayDrainingError && isGatewayRestartDraining();
}
/** Restart drain is one-way until the in-process restart resets runtime state. */
export function markGatewayRestartDraining() {
    if (GATEWAY_WORK_ADMISSION_STATE.restartDraining) {
        return;
    }
    // Drain supersedes the reversible signal fence; do not reopen before the
    // one-way close, or waiters could briefly admit work into a dying process.
    GATEWAY_WORK_ADMISSION_STATE.restartSignalPending = false;
    GATEWAY_WORK_ADMISSION_STATE.restartSignalGeneration += 1;
    GATEWAY_WORK_ADMISSION_STATE.restartDraining = true;
    GATEWAY_WORK_ADMISSION_STATE.restartDrainController.abort(new GatewayDrainingError("gateway is draining for restart"));
    resolveSuspendOpenWaiters();
    logAdmissionClosed("restart drain");
    if (GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== "accepting") {
        // A restart supersedes a reversible suspension. The coordinator callback
        // drops its timer/token without reopening the scheduler being shut down.
        invalidateSuspendAdmission();
    }
}
/**
 * Blocks suspension across signal emission until the run loop starts restart drain.
 * Returns null when another owner already holds the fence or one-way drain is active.
 * Callers must not invent a stand-in lease: a dead rollback handle is how the fence
 * can stay closed after the real owner is lost.
 */
export function beginGatewayRestartSignalAdmission() {
    if (GATEWAY_WORK_ADMISSION_STATE.restartDraining ||
        GATEWAY_WORK_ADMISSION_STATE.restartSignalPending) {
        return null;
    }
    GATEWAY_WORK_ADMISSION_STATE.restartSignalPending = true;
    const generation = ++GATEWAY_WORK_ADMISSION_STATE.restartSignalGeneration;
    logAdmissionClosed("restart-signal fence");
    return {
        rollback: () => {
            if (!GATEWAY_WORK_ADMISSION_STATE.restartSignalPending ||
                GATEWAY_WORK_ADMISSION_STATE.restartSignalGeneration !== generation) {
                return false;
            }
            return clearRestartSignalFence();
        },
    };
}
/**
 * Reopens a reversible restart-signal fence that no longer has a live lease.
 * No-op while one-way restart drain owns admission.
 */
export function rollbackGatewayRestartSignalFence() {
    return clearRestartSignalFence();
}
/** Root RPC/timer admission. Nested work in the same async chain counts once. */
export function tryBeginGatewayRootWorkAdmission() {
    const current = GATEWAY_WORK_ADMISSION_STATE.currentRootWork.getStore();
    if (current && !current.released) {
        return {
            ownsRoot: false,
            release: () => { },
            run: async (run) => await run(),
        };
    }
    // Existing request chains use the ALS path above; new roots stop for either
    // restart drain or host suspension.
    if (GATEWAY_WORK_ADMISSION_STATE.restartDraining ||
        GATEWAY_WORK_ADMISSION_STATE.restartSignalPending ||
        GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== "accepting") {
        return null;
    }
    return createGatewayRootWorkAdmission();
}
/**
 * Tracks a host-selected restart-startup recovery handshake without reopening admission.
 * The caller still owns frame/auth validation; this lease grants no method authority.
 */
export function tryBeginGatewayRestartStartupRootWorkAdmission() {
    if ((!GATEWAY_WORK_ADMISSION_STATE.restartDraining &&
        !GATEWAY_WORK_ADMISSION_STATE.restartSignalPending) ||
        GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== "accepting") {
        return null;
    }
    return createGatewayRootWorkAdmission();
}
/**
 * Admits only the exact predecessor-bound restart selected by the RPC router.
 * The held root preserves signal-to-drain ordering without reopening suspension.
 */
export function tryBeginGatewayPreparedRestartRootWorkAdmission() {
    if (GATEWAY_WORK_ADMISSION_STATE.restartDraining ||
        GATEWAY_WORK_ADMISSION_STATE.restartSignalPending ||
        GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== "prepared" ||
        GATEWAY_WORK_ADMISSION_STATE.activeRootWork.size > 0) {
        return null;
    }
    return createGatewayRootWorkAdmission();
}
/** Independent detached work counts separately even when launched by an admitted parent. */
function tryBeginGatewayIndependentRootWorkAdmission() {
    if (GATEWAY_WORK_ADMISSION_STATE.restartDraining ||
        GATEWAY_WORK_ADMISSION_STATE.restartSignalPending ||
        GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== "accepting") {
        return null;
    }
    return createGatewayRootWorkAdmission();
}
/** Waits through a prepared lease, then joins the root-work set atomically. */
export async function beginGatewayRootWorkAdmissionWhenOpen() {
    while (true) {
        if (GATEWAY_WORK_ADMISSION_STATE.restartDraining) {
            throw new GatewayDrainingError();
        }
        const admission = tryBeginGatewayRootWorkAdmission();
        if (admission) {
            return admission;
        }
        await new Promise((resolve) => {
            GATEWAY_WORK_ADMISSION_STATE.suspendOpenWaiters.add(resolve);
        });
    }
}
export async function runWithGatewayIndependentRootWorkAdmission(run) {
    while (true) {
        if (GATEWAY_WORK_ADMISSION_STATE.restartDraining) {
            throw new GatewayDrainingError("gateway is draining for restart");
        }
        const admission = tryBeginGatewayIndependentRootWorkAdmission();
        if (admission) {
            try {
                return await admission.run(run);
            }
            finally {
                admission.release();
            }
        }
        await new Promise((resolve) => {
            GATEWAY_WORK_ADMISSION_STATE.suspendOpenWaiters.add(resolve);
        });
    }
}
/** Re-admits preserved work whose inherited root was retired before it could run. */
export const runWithGatewayRootWorkReadmission = (run) => GATEWAY_WORK_ADMISSION_STATE.currentRootWork.getStore()?.retiredByReset
    ? runWithGatewayIndependentRootWorkAdmission(run)
    : run();
/**
 * Detaches required follow-up from the current admitted transaction.
 * A live parent synchronously reserves a tracked root even after restart or
 * suspension closes admission; callers without a live parent use the normal
 * independent-root fence.
 */
export function runWithGatewayIndependentRootWorkContinuation(run) {
    const parent = GATEWAY_WORK_ADMISSION_STATE.currentRootWork.getStore();
    if (!parent || parent.released) {
        return runWithGatewayIndependentRootWorkAdmission(run);
    }
    const admission = createGatewayRootWorkAdmission();
    return admission.run(run).finally(admission.release);
}
function createGatewayRootWorkAdmissionContinuationScope(retainRoot) {
    const current = GATEWAY_WORK_ADMISSION_STATE.currentRootWork.getStore();
    if (!current || current.released || !GATEWAY_WORK_ADMISSION_STATE.activeRootWork.has(current)) {
        return null;
    }
    if (retainRoot) {
        current.references += 1;
    }
    const releaseAdmission = retainRoot ? createGatewayRootWorkRelease(current) : undefined;
    let released = false;
    return {
        release: () => {
            if (released) {
                return;
            }
            released = true;
            releaseAdmission?.();
        },
        run: async (run) => {
            if (released ||
                current.released ||
                !GATEWAY_WORK_ADMISSION_STATE.activeRootWork.has(current)) {
                throw new GatewayDrainingError("gateway root work continuation is no longer active");
            }
            // Completion owners can settle and release their retained handle inside
            // this callback; keep the root live until that entire callback finishes.
            current.references += 1;
            const releaseRun = createGatewayRootWorkRelease(current);
            try {
                return await GATEWAY_WORK_ADMISSION_STATE.currentRootWork.run(current, run);
            }
            finally {
                releaseRun();
            }
        },
    };
}
/** Borrows exact root ownership without extending the creating request's lifetime. */
export function captureGatewayRootWorkAdmissionContinuationScope() {
    return createGatewayRootWorkAdmissionContinuationScope(false);
}
/** Retains exact root ownership for work that intentionally outlives its handler. */
export function retainGatewayRootWorkAdmissionContinuationScope() {
    return createGatewayRootWorkAdmissionContinuationScope(true);
}
/** Transfers an admitted request root to work that intentionally outlives its handler. */
export function retainGatewayRootWorkAdmissionContinuation() {
    return retainGatewayRootWorkAdmissionContinuationScope()?.release ?? null;
}
/** Starts process-lifetime work without inheriting the request root that created it. */
export function runOutsideGatewayRootWorkAdmission(run) {
    return GATEWAY_WORK_ADMISSION_STATE.currentRootWork.exit(run);
}
/** Active root requests/ticks, optionally excluding the caller running prepare. */
export function getActiveGatewayRootWorkCount(opts) {
    let count = GATEWAY_WORK_ADMISSION_STATE.activeRootWork.size;
    const current = GATEWAY_WORK_ADMISSION_STATE.currentRootWork.getStore();
    if (opts?.excludeCurrent === true &&
        current &&
        !current.released &&
        GATEWAY_WORK_ADMISSION_STATE.activeRootWork.has(current)) {
        count -= 1;
    }
    return Math.max(0, count);
}
/** Atomically closes new suspension admission before synchronous inspection. */
export function tryBeginGatewaySuspendAdmission(onInvalidated) {
    if (GATEWAY_WORK_ADMISSION_STATE.restartDraining ||
        GATEWAY_WORK_ADMISSION_STATE.restartSignalPending ||
        GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== "accepting") {
        return null;
    }
    GATEWAY_WORK_ADMISSION_STATE.suspendPhase = "preparing";
    const generation = ++GATEWAY_WORK_ADMISSION_STATE.suspendGeneration;
    GATEWAY_WORK_ADMISSION_STATE.suspendInvalidated = onInvalidated;
    logAdmissionClosed("suspend phase");
    const transition = (expected, next) => {
        if (GATEWAY_WORK_ADMISSION_STATE.suspendGeneration !== generation ||
            GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== expected) {
            return false;
        }
        GATEWAY_WORK_ADMISSION_STATE.suspendPhase = next;
        if (next === "accepting") {
            GATEWAY_WORK_ADMISSION_STATE.suspendInvalidated = undefined;
            resolveSuspendOpenWaiters();
            logAdmissionReopened("suspend phase");
        }
        return true;
    };
    return {
        drain: () => transition("preparing", "draining"),
        commit: () => transition("preparing", "prepared") || transition("draining", "prepared"),
        rollback: () => transition("preparing", "accepting"),
        release: () => transition("draining", "accepting") || transition("prepared", "accepting"),
    };
}
/** Clears restart/suspend admission during SIGUSR1 and isolated tests. */
export function resetGatewayWorkAdmission() {
    // SIGUSR1 can abandon old async chains before their finally blocks run.
    // Retire their ALS records so surviving chains must re-enter admission.
    for (const admission of GATEWAY_WORK_ADMISSION_STATE.activeRootWork) {
        admission.references = 0;
        admission.retiredByReset = true;
        admission.released = true;
    }
    GATEWAY_WORK_ADMISSION_STATE.activeRootWork.clear();
    GATEWAY_WORK_ADMISSION_STATE.restartDraining = false;
    GATEWAY_WORK_ADMISSION_STATE.restartDrainController = new AbortController();
    GATEWAY_WORK_ADMISSION_STATE.restartSignalPending = false;
    GATEWAY_WORK_ADMISSION_STATE.restartSignalGeneration += 1;
    if (GATEWAY_WORK_ADMISSION_STATE.suspendPhase !== "accepting") {
        invalidateSuspendAdmission();
    }
    else {
        GATEWAY_WORK_ADMISSION_STATE.suspendGeneration += 1;
        GATEWAY_WORK_ADMISSION_STATE.suspendInvalidated = undefined;
    }
    resolveSuspendOpenWaiters();
}
