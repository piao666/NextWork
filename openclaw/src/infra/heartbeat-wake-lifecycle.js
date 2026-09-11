import { AsyncLocalStorage } from "node:async_hooks";
const heartbeatWakeAbortSignals = new AsyncLocalStorage();
/** Propagate lifecycle cancellation into the provider's existing reply abort contract. */
export function getHeartbeatWakeAbortSignal() {
    return heartbeatWakeAbortSignals.getStore();
}
export async function runAbortableHeartbeatWake(active, wake, signal) {
    signal.throwIfAborted();
    let abortListener;
    const aborted = new Promise((_resolve, reject) => {
        abortListener = () => {
            const abortReason = signal.reason;
            reject(abortReason instanceof Error ? abortReason : new Error("Heartbeat handler was replaced"));
        };
        signal.addEventListener("abort", abortListener, { once: true });
    });
    try {
        // Keep provider cancellation in the existing reply AbortSignal contract;
        // racing it also retires a non-cooperative stale handler on replacement.
        const running = heartbeatWakeAbortSignals.run(signal, () => active(wake));
        return await Promise.race([running, aborted]);
    }
    finally {
        if (abortListener) {
            signal.removeEventListener("abort", abortListener);
        }
    }
}
export function abortHeartbeatWakeGeneration(activeTargets, generation) {
    for (const activeTarget of activeTargets) {
        if (activeTarget.generation === generation) {
            activeTarget.abortController.abort();
        }
    }
}
