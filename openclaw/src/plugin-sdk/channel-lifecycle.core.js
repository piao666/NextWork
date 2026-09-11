import { createRunStateMachine } from "../channels/run-state-machine.js";
import { KeyedAsyncQueue } from "./keyed-async-queue.js";
/** Bind a fixed account id into a status writer so lifecycle code can emit partial snapshots. */
export function createAccountStatusSink(params) {
    return (patch) => {
        params.setStatus({ accountId: params.accountId, ...patch });
    };
}
function createTrackedRunState(params) {
    const runStarts = new Map();
    const oldestRunStart = () => Math.min(...runStarts.values());
    const runState = createRunStateMachine({
        setStatus: (patch) => {
            params.setStatus?.({
                ...patch,
                activeRunStartedAt: runStarts.size > 0 ? oldestRunStart() : null,
            });
        },
        abortSignal: params.abortSignal,
    });
    return {
        isActive: () => runState.isActive(),
        deactivate: runState.deactivate,
        onRunStart() {
            const handle = Symbol("channel-run");
            runStarts.set(handle, Date.now());
            runState.onRunStart();
            return handle;
        },
        onRunEnd(handle) {
            runStarts.delete(handle);
            runState.onRunEnd();
        },
    };
}
/**
 * Serialize channel work per key while keeping lifecycle/busy accounting out of
 * channel-specific message handlers. The queue does not impose run timeouts;
 * callers should rely on session/tool/runtime lifecycle for long-running work.
 */
export function createChannelRunQueue(params) {
    const queue = new KeyedAsyncQueue();
    const runState = createTrackedRunState(params);
    const reportError = (error) => {
        try {
            params.onError?.(error);
        }
        catch {
            // Keep queue error handling best-effort; callers should not create a
            // secondary unhandled rejection from their reporting hook.
        }
    };
    return {
        enqueue(key, task) {
            void queue
                .enqueue(key, async () => {
                if (!runState.isActive()) {
                    return;
                }
                const runHandle = runState.onRunStart();
                try {
                    // Deactivation can happen while this key waited behind older work.
                    if (!runState.isActive()) {
                        return;
                    }
                    await task({ lifecycleSignal: params.abortSignal });
                }
                finally {
                    runState.onRunEnd(runHandle);
                }
            })
                .catch(reportError);
        },
        deactivate: runState.deactivate,
    };
}
/**
 * Return a promise that resolves when the signal is aborted.
 *
 * If no signal is provided, the promise stays pending forever. When provided,
 * `onAbort` runs once before the promise resolves.
 */
export function waitUntilAbort(signal, onAbort) {
    return new Promise((resolve, reject) => {
        const complete = () => {
            Promise.resolve(onAbort?.()).then(() => resolve(), reject);
        };
        if (!signal) {
            return;
        }
        if (signal.aborted) {
            complete();
            return;
        }
        signal.addEventListener("abort", complete, { once: true });
    });
}
/**
 * Keep a passive account task alive until abort, then run optional cleanup.
 */
export async function runPassiveAccountLifecycle(params) {
    const handle = await params.start();
    try {
        await waitUntilAbort(params.abortSignal);
    }
    finally {
        await params.stop?.(handle);
        await params.onStop?.();
    }
}
/**
 * Keep a channel/provider task pending until the HTTP server closes.
 *
 * When an abort signal is provided, `onAbort` is invoked once and should
 * trigger server shutdown. The returned promise resolves only after `close`.
 */
export async function keepHttpServerTaskAlive(params) {
    const { server, abortSignal, onAbort } = params;
    let abortTask = Promise.resolve();
    let abortTriggered = false;
    const triggerAbort = () => {
        if (abortTriggered) {
            return;
        }
        abortTriggered = true;
        abortTask = Promise.resolve(onAbort?.()).then(() => undefined);
    };
    const onAbortSignal = () => {
        triggerAbort();
    };
    if (abortSignal) {
        if (abortSignal.aborted) {
            triggerAbort();
        }
        else {
            abortSignal.addEventListener("abort", onAbortSignal, { once: true });
        }
    }
    await new Promise((resolve) => {
        server.once("close", () => resolve());
    });
    if (abortSignal) {
        abortSignal.removeEventListener("abort", onAbortSignal);
    }
    await abortTask;
}
