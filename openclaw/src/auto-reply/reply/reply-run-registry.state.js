import { resolveTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveActiveEmbeddedRunRecoveryBlocker } from "../../agents/embedded-agent-runner/run-state.js";
import { createAbortError } from "../../infra/abort-signal.js";
import { getDiagnosticSessionActivitySnapshot, markDiagnosticRunProgress, resolveRunStaleThresholdMs, } from "../../logging/diagnostic-run-activity.js";
import { createDeferredCore } from "../../shared/deferred.js";
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
import { REPLY_RUN_IDLE_SETTLE_TIMEOUT_MS, } from "./reply-run-registry.contracts.js";
const REPLY_RUN_STATE_KEY = Symbol.for("openclaw.replyRunRegistry");
export const replyRunState = resolveGlobalSingleton(REPLY_RUN_STATE_KEY, () => ({
    activeRunsByKey: new Map(),
    activeSessionIdsByKey: new Map(),
    activeKeysBySessionId: new Map(),
    waitKeysBySessionId: new Map(),
    waitersByKey: new Map(),
    followupAdmissionBarriersByKey: new Map(),
    successorAdmissionBarriersByKey: new Map(),
    evictOperationByOperation: new WeakMap(),
    executionStartedOperations: new WeakSet(),
}));
replyRunState.followupAdmissionBarriersByKey ??= new Map();
replyRunState.successorAdmissionBarriersByKey ??= new Map();
export const evictReplyOperationByOperation = replyRunState.evictOperationByOperation ??
    (replyRunState.evictOperationByOperation = new WeakMap());
export function createUserAbortError() {
    return createAbortError("Reply operation aborted by user");
}
export function registerWaitSessionId(sessionKey, sessionId) {
    replyRunState.waitKeysBySessionId.set(sessionId, sessionKey);
}
function clearWaitSessionIds(sessionKey) {
    for (const [sessionId, mappedKey] of replyRunState.waitKeysBySessionId) {
        if (mappedKey === sessionKey) {
            replyRunState.waitKeysBySessionId.delete(sessionId);
        }
    }
}
export function notifyReplyRunEnded(sessionKey) {
    const waiters = replyRunState.waitersByKey.get(sessionKey);
    if (!waiters || waiters.size === 0) {
        return;
    }
    replyRunState.waitersByKey.delete(sessionKey);
    for (const waiter of waiters) {
        waiter.finish(true);
    }
}
export function resolveReplyRunForCurrentSessionId(sessionId) {
    const normalizedSessionId = normalizeOptionalString(sessionId);
    if (!normalizedSessionId) {
        return undefined;
    }
    const sessionKey = replyRunState.activeKeysBySessionId.get(normalizedSessionId);
    if (!sessionKey) {
        return undefined;
    }
    return replyRunState.activeRunsByKey.get(sessionKey);
}
export function resolveReplyRunWaitKey(sessionId) {
    const normalizedSessionId = normalizeOptionalString(sessionId);
    if (!normalizedSessionId) {
        return undefined;
    }
    return (replyRunState.activeKeysBySessionId.get(normalizedSessionId) ??
        replyRunState.waitKeysBySessionId.get(normalizedSessionId));
}
export function isReplyRunCompacting(operation) {
    if (operation.phase === "preflight_compacting" || operation.phase === "memory_flushing") {
        return true;
    }
    if (operation.phase !== "running") {
        return false;
    }
    const backend = getAttachedBackend(operation);
    return backend?.isCompacting?.() ?? false;
}
export function isReplyOperationPreBackendPhase(phase) {
    return (phase === "queued" ||
        phase === "waiting_for_deferred_maintenance" ||
        phase === "waiting_for_global_lane");
}
export const attachedBackendByOperation = new WeakMap();
const executionStartedOperations = replyRunState.executionStartedOperations ??
    (replyRunState.executionStartedOperations = new WeakSet());
export function markReplyOperationExecutionStarted(operation) {
    executionStartedOperations.add(operation);
}
export function hasReplyOperationExecutionStarted(operation) {
    return executionStartedOperations.has(operation);
}
export const abortFrozenOperations = new WeakSet();
export const operationsByUpstreamAbortSignal = new WeakMap();
export const retainStateUntilCompleteOperations = new WeakSet();
const afterClearCallbacksByOperation = new WeakMap();
const successorBarrierStartsByOperation = new WeakMap();
// Alias-keyed fences registered for one lane rotate together. Rekeyed command
// operations retain prior-lane identities so source successors do not adopt
// the target session.
const successorBarrierGroupsByOperation = new WeakMap();
export const expireReplyOperationByOperation = new WeakMap();
export function getAttachedBackend(operation) {
    return attachedBackendByOperation.get(operation);
}
export function isReplyOperationAbortable(operation) {
    if (operation.result || abortFrozenOperations.has(operation)) {
        return false;
    }
    const backend = getAttachedBackend(operation);
    if (!backend?.isAbortable) {
        return true;
    }
    try {
        return backend.isAbortable();
    }
    catch {
        return false;
    }
}
export function isReplyRunAbortableForSignal(signal) {
    const operation = operationsByUpstreamAbortSignal.get(signal);
    return operation ? isReplyOperationAbortable(operation) : true;
}
/** Keep terminal state registered until the operation owner exits via complete(). */
export function retainReplyOperationUntilComplete(operation) {
    retainStateUntilCompleteOperations.add(operation);
}
/** Queue-first compatibility adapter for shipped Plugin SDK/embedded handles. */
export function runAfterReplyOperationClear(operation, afterClear) {
    if (replyRunState.activeRunsByKey.get(operation.key) !== operation) {
        const barrier = replyRunState.followupAdmissionBarriersByKey.get(operation.key);
        if (barrier) {
            void barrier.settled.then(() => afterClear(barrier.sessionId));
            return;
        }
        afterClear(operation.sessionId);
        return;
    }
    const callbacks = afterClearCallbacksByOperation.get(operation) ?? new Set();
    callbacks.add(afterClear);
    afterClearCallbacksByOperation.set(operation, callbacks);
}
function registerSuccessorAdmissionBarrier(sessionKey, sessionId, barrier) {
    const barriersByKey = replyRunState.successorAdmissionBarriersByKey;
    const previous = barriersByKey.get(sessionKey)?.settled;
    const settled = previous ? Promise.all([previous, barrier]).then(() => undefined) : barrier;
    const entry = { settled, sessionId };
    barriersByKey.set(sessionKey, entry);
    void settled.then(() => {
        if (barriersByKey.get(sessionKey) === entry) {
            barriersByKey.delete(sessionKey);
        }
    });
    return entry;
}
/** Fence successor admission until owner handoff started at slot clear settles. */
export function registerReplyOperationSuccessorBarrier(params) {
    const settlement = createDeferredCore();
    const barriers = new Set();
    for (const sessionKey of new Set(params.sessionKeys.map(normalizeOptionalString))) {
        if (sessionKey) {
            barriers.add(registerSuccessorAdmissionBarrier(sessionKey, params.sessionId, settlement.promise));
        }
    }
    let started = false;
    const start = () => {
        if (started) {
            return;
        }
        started = true;
        try {
            void Promise.resolve(params.start()).then(() => settlement.resolve(undefined), () => { });
        }
        catch {
            // A failed handoff leaves the fence closed. Visible callers stay
            // abortably blocked; bounded queued callers cannot observe a partial release.
        }
    };
    if (replyRunState.activeRunsByKey.get(params.operation.key) !== params.operation) {
        start();
        return;
    }
    const groups = successorBarrierGroupsByOperation.get(params.operation) ??
        new Set();
    groups.add({ registrationKey: params.operation.key, barriers });
    successorBarrierGroupsByOperation.set(params.operation, groups);
    const starts = successorBarrierStartsByOperation.get(params.operation) ?? new Set();
    starts.add(start);
    successorBarrierStartsByOperation.set(params.operation, starts);
}
export function startReplyOperationSuccessorBarriers(operation) {
    const starts = successorBarrierStartsByOperation.get(operation);
    // These maps are operation-owned lifecycle metadata, not identity indexes.
    // Clear drops both before handoff starts so adoption cannot retain stale groups.
    successorBarrierStartsByOperation.delete(operation);
    successorBarrierGroupsByOperation.delete(operation);
    if (!starts) {
        return;
    }
    for (const start of starts) {
        start();
    }
}
export function updateSuccessorAdmissionSessionId(operation, sessionId) {
    for (const group of successorBarrierGroupsByOperation.get(operation) ?? []) {
        if (group.registrationKey !== operation.key) {
            continue;
        }
        for (const barrier of group.barriers) {
            barrier.sessionId = sessionId;
        }
    }
}
export function isReplyRunSuccessorAdmissionBlocked(sessionKey) {
    const normalizedSessionKey = normalizeOptionalString(sessionKey);
    return Boolean(normalizedSessionKey &&
        !replyRunState.activeRunsByKey.has(normalizedSessionKey) &&
        replyRunState.successorAdmissionBarriersByKey.has(normalizedSessionKey));
}
export function flushReplyOperationAfterClear(operation, sessionId) {
    const callbacks = afterClearCallbacksByOperation.get(operation);
    if (!callbacks) {
        return;
    }
    afterClearCallbacksByOperation.delete(operation);
    for (const callback of callbacks) {
        callback(sessionId);
    }
}
export function waitForReplyBarrierSettlement(barrier, timeout = REPLY_RUN_IDLE_SETTLE_TIMEOUT_MS) {
    // Owners may extend this for bounded retry envelopes; all barriers retain a failsafe.
    return new Promise((resolve) => {
        let settled = false;
        let timer;
        const finish = () => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            resolve();
        };
        const schedule = (delayMs, callback) => {
            timer = setTimeout(callback, delayMs);
            timer.unref?.();
        };
        if (typeof timeout === "number") {
            schedule(resolveTimerTimeoutMs(timeout, REPLY_RUN_IDLE_SETTLE_TIMEOUT_MS), finish);
        }
        else {
            const startedAt = Date.now();
            const maxTimeoutMs = resolveTimerTimeoutMs(timeout.maxTimeoutMs, REPLY_RUN_IDLE_SETTLE_TIMEOUT_MS);
            const checkOwnerActivity = () => {
                const remainingMs = maxTimeoutMs - (Date.now() - startedAt);
                if (remainingMs <= 0) {
                    finish();
                    return;
                }
                let shouldExtend;
                try {
                    shouldExtend = timeout.shouldExtend();
                }
                catch {
                    finish();
                    return;
                }
                if (!shouldExtend) {
                    finish();
                    return;
                }
                schedule(Math.min(REPLY_RUN_IDLE_SETTLE_TIMEOUT_MS, remainingMs), checkOwnerActivity);
            };
            schedule(Math.min(REPLY_RUN_IDLE_SETTLE_TIMEOUT_MS, maxTimeoutMs), checkOwnerActivity);
        }
        void Promise.resolve(barrier).then(finish, finish);
    });
}
export function registerFollowupAdmissionBarrier(sessionKey, sessionId, barrier, timeout = REPLY_RUN_IDLE_SETTLE_TIMEOUT_MS) {
    const barriersByKey = replyRunState.followupAdmissionBarriersByKey;
    const previous = barriersByKey.get(sessionKey)?.settled;
    const current = waitForReplyBarrierSettlement(barrier, timeout);
    const settled = previous ? Promise.all([previous, current]).then(() => undefined) : current;
    const entry = { settled, sessionId };
    barriersByKey.set(sessionKey, entry);
    void settled.then(() => {
        if (barriersByKey.get(sessionKey) === entry) {
            barriersByKey.delete(sessionKey);
        }
    });
    return entry;
}
export function updateFollowupAdmissionSessionId(sessionKey, sessionId) {
    const barrier = replyRunState.followupAdmissionBarriersByKey.get(sessionKey);
    if (barrier) {
        barrier.sessionId = sessionId;
    }
}
export function clearReplyRunState(params) {
    if (replyRunState.activeRunsByKey.get(params.sessionKey) !== params.operation) {
        if (replyRunState.activeKeysBySessionId.get(params.sessionId) === params.sessionKey &&
            replyRunState.activeSessionIdsByKey.get(params.sessionKey) !== params.sessionId) {
            replyRunState.activeKeysBySessionId.delete(params.sessionId);
        }
        return;
    }
    replyRunState.activeRunsByKey.delete(params.sessionKey);
    replyRunState.activeSessionIdsByKey.delete(params.sessionKey);
    if (replyRunState.activeKeysBySessionId.get(params.sessionId) === params.sessionKey) {
        replyRunState.activeKeysBySessionId.delete(params.sessionId);
    }
    clearWaitSessionIds(params.sessionKey);
    notifyReplyRunEnded(params.sessionKey);
}
export function markReplyRunDiagnosticProgress(params) {
    markDiagnosticRunProgress({
        sessionId: params.sessionId,
        sessionKey: params.sessionKey,
        reason: params.reason,
    });
}
export function isReplyRunWaitingForHumanInput(operation) {
    const backend = getAttachedBackend(operation);
    return (Boolean(backend) &&
        resolveActiveEmbeddedRunRecoveryBlocker(operation.sessionId, backend) === "human_input_wait");
}
export function isReplyRunEvidenceStale(operation) {
    // Reading the wait may expire it and record the owner's resumed activity.
    const waitingForHumanInput = isReplyRunWaitingForHumanInput(operation);
    const activity = getDiagnosticSessionActivitySnapshot({
        sessionId: operation.sessionId,
        sessionKey: operation.key,
    });
    return (!operation.result &&
        operation.phase !== "waiting_for_global_lane" &&
        Date.now() - operation.lastActivityAtMs >
            resolveRunStaleThresholdMs(activity, Date.now() - operation.lastActivityAtMs) &&
        !waitingForHumanInput);
}
