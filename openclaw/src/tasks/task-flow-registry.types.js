/** Lifecycle statuses for multi-step task flows. */
export const TASK_FLOW_STATUSES = [
    "queued",
    "running",
    "waiting",
    "blocked",
    "succeeded",
    "failed",
    "cancelled",
    "lost",
];
const TASK_FLOW_SYNC_MODES = new Set(["task_mirrored", "managed"]);
const TASK_FLOW_STATUS_SET = new Set(TASK_FLOW_STATUSES);
function parsePersistedFlowValue(value, values, label) {
    if (typeof value === "string" && values.has(value)) {
        return value;
    }
    throw new Error(`Invalid persisted task flow ${label}: ${JSON.stringify(value)}`);
}
export function parseOptionalTaskFlowSyncMode(value) {
    if (value == null || value === "") {
        return undefined;
    }
    return parsePersistedFlowValue(value, TASK_FLOW_SYNC_MODES, "sync mode");
}
export function parseTaskFlowStatus(value) {
    return parsePersistedFlowValue(value, TASK_FLOW_STATUS_SET, "status");
}
// Managed `blocked` flows remain resumable until endedAt is set; mirrored
// `blocked` flows carry endedAt because they project a terminal task outcome.
export function isTerminalTaskFlow(flow) {
    return (flow.status === "succeeded" ||
        (flow.status === "blocked" && flow.endedAt != null) ||
        flow.status === "failed" ||
        flow.status === "cancelled" ||
        flow.status === "lost");
}
