import pLimit from "p-limit";
/** Runs async tasks with bounded concurrency while preserving result indexes. */
export async function runTasksWithConcurrency(params) {
    const { tasks, limit, onTaskError, throwOnError = false } = params;
    const errorMode = params.errorMode ?? "continue";
    if (tasks.length === 0) {
        return { results: [], firstError: undefined, hasError: false };
    }
    const resolvedLimit = Number.isFinite(limit)
        ? Math.max(1, Math.min(Math.floor(limit), tasks.length))
        : tasks.length;
    const results = Array.from({ length: tasks.length });
    let firstError = undefined;
    let hasError = false;
    const limiter = pLimit(resolvedLimit);
    const runs = tasks.map((task, index) => limiter(async () => {
        if (errorMode === "stop" && hasError) {
            return;
        }
        try {
            results[index] = await task();
        }
        catch (error) {
            if (!hasError) {
                firstError = error;
                hasError = true;
            }
            onTaskError?.(error, index);
            if (throwOnError) {
                throw error;
            }
        }
    }));
    if (throwOnError) {
        await Promise.all(runs);
    }
    else {
        await Promise.allSettled(runs);
    }
    return { results, firstError, hasError };
}
