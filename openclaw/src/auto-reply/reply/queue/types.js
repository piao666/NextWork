import { releaseRecentQueueMessageId } from "./recent-message-ids.js";
export class FollowupRunDeferredError extends Error {
    constructor(message = "Follow-up run deferred") {
        super(message);
        this.name = "FollowupRunDeferredError";
    }
}
export function isFollowupRunDeferredError(error) {
    return error instanceof FollowupRunDeferredError;
}
export function isFollowupRunAborted(run) {
    return run.abortSignal?.aborted === true || run.queueAbortSignal?.aborted === true;
}
export function resolveFollowupAbortSignal(run) {
    const signals = [run.abortSignal, run.queueAbortSignal].filter((signal) => signal !== undefined);
    return signals.length > 1 ? AbortSignal.any(signals) : signals[0];
}
const enqueuedTurnAdoptionLifecycles = new WeakSet();
const admittedTurnAdoptionLifecycles = new WeakSet();
const admittingTurnAdoptionLifecycles = new WeakMap();
const retiredTurnAdoptionCancellationLifecycles = new WeakSet();
const completedTurnAdoptionLifecycles = new WeakSet();
const completedTurnAdoptionLifecycleCallbacks = new WeakSet();
export function markFollowupRunEnqueued(run) {
    const lifecycle = run.turnAdoptionLifecycle;
    if (lifecycle && !enqueuedTurnAdoptionLifecycles.has(lifecycle)) {
        if (lifecycle.onDeferred?.() === false) {
            return false;
        }
        enqueuedTurnAdoptionLifecycles.add(lifecycle);
    }
    return true;
}
export function retireFollowupRunCancellation(run) {
    const lifecycle = run.turnAdoptionLifecycle;
    if (!lifecycle || retiredTurnAdoptionCancellationLifecycles.has(lifecycle)) {
        return;
    }
    retiredTurnAdoptionCancellationLifecycles.add(lifecycle);
    lifecycle.onCancellationRetired?.();
}
export async function admitFollowupRunLifecycle(run) {
    const lifecycle = run.turnAdoptionLifecycle;
    if (!lifecycle || admittedTurnAdoptionLifecycles.has(lifecycle)) {
        return;
    }
    const existing = admittingTurnAdoptionLifecycles.get(lifecycle);
    if (existing) {
        await existing;
        return;
    }
    if (completedTurnAdoptionLifecycles.has(lifecycle)) {
        throw new Error("followup run lifecycle completed before admission");
    }
    const admission = Promise.resolve().then(async () => {
        if (!admittedTurnAdoptionLifecycles.has(lifecycle)) {
            await lifecycle.onAdopted();
            admittedTurnAdoptionLifecycles.add(lifecycle);
        }
    });
    admittingTurnAdoptionLifecycles.set(lifecycle, admission);
    try {
        await admission;
    }
    finally {
        admittingTurnAdoptionLifecycles.delete(lifecycle);
    }
}
export function completeFollowupRunLifecycle(run) {
    run.steerPending?.settle(false);
    const lifecycle = run.turnAdoptionLifecycle;
    const finish = () => {
        if (!lifecycle || completedTurnAdoptionLifecycleCallbacks.has(lifecycle)) {
            return;
        }
        completedTurnAdoptionLifecycleCallbacks.add(lifecycle);
        // Async onAbandoned work must contain its own rejections; core guarantees a
        // non-rejecting promise. onSettled must still run after a synchronous throw.
        try {
            if (!admittedTurnAdoptionLifecycles.has(lifecycle)) {
                // The queue is relinquishing an un-admitted message: free its dedupe
                // identity so the abandonment-triggered ingress retry can re-enqueue
                // instead of being rejected as a recent duplicate and falsely completed.
                releaseRecentQueueMessageId(run);
                lifecycle.onAbandoned?.();
            }
        }
        finally {
            lifecycle.onSettled?.();
        }
    };
    if (lifecycle && !completedTurnAdoptionLifecycles.has(lifecycle)) {
        completedTurnAdoptionLifecycles.add(lifecycle);
    }
    const admission = lifecycle ? admittingTurnAdoptionLifecycles.get(lifecycle) : undefined;
    if (!admission) {
        finish();
        return;
    }
    // Completion closes future admission immediately, but the callback waits for
    // the in-flight admission attempt so adoption and abandonment cannot race.
    void admission.then(finish, finish).catch(() => { });
}
