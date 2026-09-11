import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "./global-singleton.js";
// Queue maps are often global singletons shared by separately bundled runtime
// chunks. Their reentrancy context must cross the same module boundary.
const activeStoreWriters = resolveGlobalSingleton(Symbol.for("openclaw.activeStoreWriters"), () => new AsyncLocalStorage());
function isActiveStoreWriter(queues, storePath) {
    let active = activeStoreWriters.getStore();
    while (active) {
        if (active.active && active.queues === queues && active.storePath === storePath) {
            return true;
        }
        active = active.parent;
    }
    return false;
}
async function runActiveStoreWriter(queues, storePath, fn) {
    const writer = { active: true, parent: activeStoreWriters.getStore(), queues, storePath };
    try {
        return await activeStoreWriters.run(writer, fn);
    }
    finally {
        writer.active = false;
    }
}
function getOrCreateStoreWriterQueue(queues, storePath) {
    const existing = queues.get(storePath);
    if (existing) {
        return existing;
    }
    const created = { pending: [], drainPromise: null };
    queues.set(storePath, created);
    return created;
}
async function drainStoreWriterQueue(queues, storePath) {
    const queue = queues.get(storePath);
    if (!queue) {
        return;
    }
    if (queue.drainPromise) {
        await queue.drainPromise;
        return;
    }
    queue.drainPromise = (async () => {
        try {
            while (queue.pending.length > 0) {
                const task = queue.pending.shift();
                if (!task) {
                    continue;
                }
                let result;
                let failed;
                let hasFailure = false;
                try {
                    result = await task.fn();
                }
                catch (err) {
                    hasFailure = true;
                    failed = err;
                }
                if (hasFailure) {
                    task.reject(failed);
                    continue;
                }
                task.resolve(result);
            }
        }
        finally {
            queue.drainPromise = null;
            if (queue.pending.length === 0) {
                queues.delete(storePath);
            }
            else {
                // Late enqueues after the loop drained run in a fresh microtask so this
                // drainPromise can settle before the next writer batch starts.
                queueMicrotask(() => {
                    void drainStoreWriterQueue(queues, storePath);
                });
            }
        }
    })();
    await queue.drainPromise;
}
/** Runs one store write after prior writes for the same store path have finished. */
export async function runQueuedStoreWrite(params) {
    if (!params.storePath || typeof params.storePath !== "string") {
        throw new Error(`${params.label}: storePath must be a non-empty string, got ${JSON.stringify(params.storePath)}`);
    }
    // Explicit reentrancy keeps one logical read/decide/write section on the
    // active lane; ordinary async children must queue behind the current writer.
    if (params.reentrant === true && isActiveStoreWriter(params.queues, params.storePath)) {
        return await params.fn();
    }
    // A queued writer retains its caller's authority, never the preceding writer's
    // async context. The active-writer scope still belongs to actual execution.
    const runInAsyncContext = AsyncLocalStorage.snapshot();
    const queue = getOrCreateStoreWriterQueue(params.queues, params.storePath);
    return await new Promise((resolve, reject) => {
        const task = {
            fn: async () => await runInAsyncContext(runActiveStoreWriter, params.queues, params.storePath, params.fn),
            resolve: (value) => resolve(value),
            reject,
        };
        queue.pending.push(task);
        void drainStoreWriterQueue(params.queues, params.storePath);
    });
}
/** Rejects pending queued writes and clears queue state for test cleanup. */
export function clearStoreWriterQueuesForTest(queues, message) {
    for (const queue of queues.values()) {
        for (const task of queue.pending) {
            task.reject(new Error(message));
        }
    }
    queues.clear();
}
/** Waits for active drains to settle while rejecting still-pending test writes. */
export async function drainStoreWriterQueuesForTest(queues, message) {
    while (queues.size > 0) {
        const activeQueues = [...queues.values()];
        for (const queue of activeQueues) {
            for (const task of queue.pending) {
                task.reject(new Error(message));
            }
            queue.pending.length = 0;
        }
        const activeDrains = activeQueues.flatMap((queue) => queue.drainPromise ? [queue.drainPromise] : []);
        if (activeDrains.length === 0) {
            queues.clear();
            return;
        }
        await Promise.allSettled(activeDrains);
    }
}
