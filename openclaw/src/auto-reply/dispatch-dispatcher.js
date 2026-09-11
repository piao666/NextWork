const settledTasksByDispatcher = new WeakMap();
/** Register post-delivery work owned by the dispatcher's settle lifecycle. */
export function registerReplyDispatcherSettledTask(dispatcher, task) {
    const tasks = settledTasksByDispatcher.get(dispatcher) ?? new Set();
    tasks.add(task);
    settledTasksByDispatcher.set(dispatcher, tasks);
}
async function runReplyDispatcherSettledTasks(dispatcher) {
    const tasks = settledTasksByDispatcher.get(dispatcher);
    if (!tasks) {
        return;
    }
    settledTasksByDispatcher.delete(dispatcher);
    for (const task of tasks) {
        await task();
    }
}
/** Mark a dispatcher complete, wait for pending work, then run optional cleanup. */
export async function settleReplyDispatcher(params) {
    params.dispatcher.markComplete();
    try {
        const receipt = await params.dispatcher.waitForIdle();
        await runReplyDispatcherSettledTasks(params.dispatcher);
        return receipt || undefined;
    }
    finally {
        settledTasksByDispatcher.delete(params.dispatcher);
        await params.onSettled?.();
    }
}
/** Run work with a dispatcher and always drain it before returning or throwing. */
export async function withReplyDispatcher(params) {
    try {
        return await params.run();
    }
    finally {
        const receipt = await settleReplyDispatcher(params);
        params.onSettledReceipt?.(receipt);
    }
}
