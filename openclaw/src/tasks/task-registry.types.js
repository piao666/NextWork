/** Runtime families that own task run lifecycles. */
export const TASK_RUNTIMES = ["subagent", "acp", "cron", "cli"];
const TASK_STATUSES = [
    "queued",
    "running",
    "succeeded",
    "failed",
    "timed_out",
    "cancelled",
    "lost",
];
export const TASK_STATUS_FILTERS = [...TASK_STATUSES, "blocked"];
export function matchesTaskStatusFilter(task, filter) {
    // Blocked delivery is projected over a persisted success, so succeeded filters must keep matching.
    return (task.status === filter ||
        (filter === "blocked" && task.status === "succeeded" && task.terminalOutcome === "blocked"));
}
const TASK_RUNTIME_SET = new Set(TASK_RUNTIMES);
const TASK_STATUS_SET = new Set(TASK_STATUSES);
const TASK_DELIVERY_STATUSES = new Set([
    "pending",
    "delivered",
    "session_queued",
    "failed",
    "dismissed",
    "parent_missing",
    "not_applicable",
]);
const TASK_NOTIFY_POLICIES = new Set(["done_only", "state_changes", "silent"]);
const TASK_TERMINAL_OUTCOMES = new Set(["succeeded", "blocked"]);
const TASK_SCOPE_KINDS = new Set(["session", "system"]);
function parsePersistedTaskValue(value, values, label) {
    if (typeof value === "string" && values.has(value)) {
        return value;
    }
    throw new Error(`Invalid persisted task ${label}: ${JSON.stringify(value)}`);
}
export function parseTaskRuntime(value) {
    return parsePersistedTaskValue(value, TASK_RUNTIME_SET, "runtime");
}
export function parseTaskStatus(value) {
    return parsePersistedTaskValue(value, TASK_STATUS_SET, "status");
}
export function parseTaskDeliveryStatus(value) {
    return parsePersistedTaskValue(value, TASK_DELIVERY_STATUSES, "delivery status");
}
export function parseTaskNotifyPolicy(value) {
    return parsePersistedTaskValue(value, TASK_NOTIFY_POLICIES, "notify policy");
}
export function parseTaskScopeKind(value) {
    return parsePersistedTaskValue(value, TASK_SCOPE_KINDS, "scope kind");
}
export function parseOptionalTaskTerminalOutcome(value) {
    if (value == null || value === "") {
        return undefined;
    }
    return parsePersistedTaskValue(value, TASK_TERMINAL_OUTCOMES, "terminal outcome");
}
