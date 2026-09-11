// Shared identity for background exec rows in the durable task ledger.
export const BACKGROUND_EXEC_TASK_KIND = "exec";
export function isBackgroundExecTask(task) {
    return task.runtime === "cli" && task.taskKind === BACKGROUND_EXEC_TASK_KIND;
}
