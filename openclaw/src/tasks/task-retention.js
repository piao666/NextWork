/** Default retention for terminal task records before maintenance prunes them. */
const DEFAULT_TASK_RETENTION_MS = 7 * 24 * 60 * 60000;
const LOST_TASK_RETENTION_MS = 24 * 60 * 60000;
function resolveTaskRetentionMs(status) {
    return status === "lost" ? LOST_TASK_RETENTION_MS : DEFAULT_TASK_RETENTION_MS;
}
export function resolveTaskCleanupAfter(task) {
    const terminalAt = task.endedAt ?? task.lastEventAt ?? task.createdAt;
    return terminalAt + resolveTaskRetentionMs(task.status);
}
export function resolveEffectiveTaskCleanupAfter(task) {
    const statusCleanupAfter = resolveTaskCleanupAfter(task);
    if (typeof task.cleanupAfter !== "number") {
        return statusCleanupAfter;
    }
    return task.status === "lost"
        ? Math.min(task.cleanupAfter, statusCleanupAfter)
        : task.cleanupAfter;
}
