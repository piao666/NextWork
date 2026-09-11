/** Serialize async work per key while allowing unrelated keys to run concurrently. */
export function enqueueKeyedTask(params) {
    params.hooks?.onEnqueue?.();
    const previous = params.tails.get(params.key) ?? Promise.resolve();
    const current = previous
        .catch(() => undefined)
        .then(params.task)
        .finally(() => {
        params.hooks?.onSettle?.();
    });
    const tail = current.then(() => undefined, () => undefined);
    params.tails.set(params.key, tail);
    const cleanup = () => {
        if (params.tails.get(params.key) === tail) {
            params.tails.delete(params.key);
        }
    };
    tail.then(cleanup, cleanup);
    return current;
}
/** Small per-key async queue wrapper for plugin runtimes that need serialized work. */
export class KeyedAsyncQueue {
    tails = new Map();
    /**
     * @deprecated Retained for shipped Plugin SDK compatibility. New callers must
     * not depend on queue storage; remove in a declared Plugin SDK breaking window.
     */
    getTailMapForTesting() {
        return this.tails;
    }
    enqueue(key, task, hooks) {
        return enqueueKeyedTask({
            tails: this.tails,
            key,
            task,
            ...(hooks ? { hooks } : {}),
        });
    }
}
