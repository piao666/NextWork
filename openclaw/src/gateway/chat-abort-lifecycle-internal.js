const terminalPersistenceErrorByEntry = new WeakMap();
const removalWaitersByEntry = new WeakMap();
export function markChatAbortTerminalPersistenceError(entry, error) {
    if (error === undefined) {
        terminalPersistenceErrorByEntry.delete(entry);
        return;
    }
    terminalPersistenceErrorByEntry.set(entry, error);
}
export function notifyChatAbortControllerRemoved(entry) {
    const waiters = removalWaitersByEntry.get(entry);
    removalWaitersByEntry.delete(entry);
    for (const resolve of waiters ?? []) {
        resolve();
    }
}
/** Waits for captured run registrations and their terminal persistence owner to leave. */
export async function waitForChatAbortControllerRemoval(params) {
    const registeredWaiters = [];
    const removals = params.targets.flatMap(({ runId, entry }) => {
        if (params.entries.get(runId) !== entry) {
            return [];
        }
        return [
            new Promise((resolve) => {
                const waiters = removalWaitersByEntry.get(entry) ?? new Set();
                waiters.add(resolve);
                removalWaitersByEntry.set(entry, waiters);
                registeredWaiters.push({ entry, resolve });
            }),
        ];
    });
    if (removals.length === 0) {
        return true;
    }
    let timer;
    try {
        const removed = await Promise.race([
            Promise.all(removals).then(() => true),
            new Promise((resolve) => {
                timer = setTimeout(() => resolve(false), Math.max(0, params.timeoutMs));
                timer.unref?.();
            }),
        ]);
        return (removed && params.targets.every(({ entry }) => !terminalPersistenceErrorByEntry.has(entry)));
    }
    finally {
        if (timer) {
            clearTimeout(timer);
        }
        for (const { entry, resolve } of registeredWaiters) {
            const waiters = removalWaitersByEntry.get(entry);
            waiters?.delete(resolve);
            if (waiters?.size === 0) {
                removalWaitersByEntry.delete(entry);
            }
        }
    }
}
