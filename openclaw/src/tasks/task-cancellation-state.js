// Defines task states that still participate in flow cancellation.
import { SUBAGENT_KILL_TASK_ERROR } from "./detached-task-runtime-contract.js";
export function isProvisionalSubagentKillTask(task) {
    return (task.runtime === "subagent" &&
        task.status === "cancelled" &&
        task.error === SUBAGENT_KILL_TASK_ERROR);
}
export function isTaskFlowCancellationPending(task) {
    return (task.status === "queued" || task.status === "running" || isProvisionalSubagentKillTask(task));
}
