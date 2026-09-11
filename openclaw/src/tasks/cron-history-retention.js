/** Enforces the task-ledger retention bound for terminal cron history. */
import { cronTaskRecordStoreKey, resolveCronTaskRecordTimestamp } from "../cron/task-run-detail.js";
import { resolveEffectiveTaskCleanupAfter } from "./task-retention.js";
// Replaces configurable cron.runLog.keepLines with one ledger-owned bound.
export const CRON_HISTORY_KEEP_PER_JOB = 2000;
function isTerminalTask(task) {
    return task.status !== "queued" && task.status !== "running";
}
export function collectCronHistoryOverflowTaskIds(tasks) {
    // Cron job ids are unique only within a configured store. Retention must
    // use the same storeKey/sourceId partition as history reads.
    const byStore = new Map();
    for (const task of tasks) {
        if (task.runtime !== "cron" ||
            !task.sourceId ||
            !isTerminalTask(task) ||
            task.status === "lost") {
            continue;
        }
        const storeKey = cronTaskRecordStoreKey(task);
        const bySource = byStore.get(storeKey) ?? new Map();
        const partition = bySource.get(task.sourceId) ?? { history: [], quiet: [] };
        const detail = task.detail;
        const hasHistory = typeof detail === "object" &&
            detail !== null &&
            !Array.isArray(detail) &&
            detail.kind === "cron-run";
        // Quiet watcher ticks have no history entry. Bound them separately so
        // ordinary non-firing evaluations cannot evict actual run history.
        const rows = hasHistory ? partition.history : partition.quiet;
        rows.push(task);
        bySource.set(task.sourceId, partition);
        byStore.set(storeKey, bySource);
    }
    const overflow = new Set();
    for (const bySource of byStore.values()) {
        for (const partition of bySource.values()) {
            for (const rows of [partition.history, partition.quiet]) {
                rows.sort((left, right) => {
                    return (resolveCronTaskRecordTimestamp(right) - resolveCronTaskRecordTimestamp(left) ||
                        right.createdAt - left.createdAt ||
                        right.taskId.localeCompare(left.taskId));
                });
                for (const task of rows.slice(CRON_HISTORY_KEEP_PER_JOB)) {
                    overflow.add(task.taskId);
                }
            }
        }
    }
    return overflow;
}
export function shouldPruneTerminalTask(task, now, cronHistoryOverflowTaskIds) {
    if (!isTerminalTask(task)) {
        return false;
    }
    if (cronHistoryOverflowTaskIds.has(task.taskId)) {
        return true;
    }
    return now >= resolveEffectiveTaskCleanupAfter(task);
}
