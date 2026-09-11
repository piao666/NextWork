/** Waits for asynchronous tool tasks before final reply delivery. */
const DEFAULT_PENDING_TOOL_DRAIN_IDLE_TIMEOUT_MS = 30000;
function createIdleTimeoutPromise(timeoutMs) {
    let timeoutId;
    const promise = new Promise((resolve) => {
        timeoutId = setTimeout(() => resolve("timeout"), timeoutMs);
        timeoutId.unref?.();
    });
    return {
        promise,
        clear: () => {
            if (timeoutId) {
                clearTimeout(timeoutId);
            }
        },
    };
}
/** Waits for pending tool tasks to settle or times out to avoid session deadlock. */
export async function drainPendingToolTasks({ tasks, idleTimeoutMs = DEFAULT_PENDING_TOOL_DRAIN_IDLE_TIMEOUT_MS, onTimeout, }) {
    if (tasks.size === 0) {
        return { kind: "settled" };
    }
    if (idleTimeoutMs <= 0) {
        return { kind: "timeout", remaining: tasks.size };
    }
    while (tasks.size > 0) {
        // Snapshot current tasks; newly added tasks are handled in later loop passes.
        const snapshot = [...tasks];
        const timeout = createIdleTimeoutPromise(idleTimeoutMs);
        const outcome = await Promise.race([
            timeout.promise,
            ...snapshot.map((task) => task.then(() => ({ kind: "settled", task }), () => ({ kind: "settled", task }))),
        ]);
        timeout.clear();
        if (outcome === "timeout") {
            const remaining = tasks.size;
            onTimeout?.(`pending tool tasks made no progress within ${idleTimeoutMs}ms; proceeding with ${remaining} task(s) still pending to avoid session deadlock`);
            return { kind: "timeout", remaining };
        }
        tasks.delete(outcome.task);
    }
    return { kind: "settled" };
}
