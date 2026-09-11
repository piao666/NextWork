export const WORKER_REQUIRED_LOCAL_TOOL_NAMES = [
    "read",
    "write",
    "edit",
    "apply_patch",
    "exec",
    "process",
];
const WORKER_OPTIONAL_LOCAL_TOOL_NAMES = ["browser", "computer"];
export const WORKER_LOCAL_TOOL_NAMES = [
    ...WORKER_REQUIRED_LOCAL_TOOL_NAMES,
    ...WORKER_OPTIONAL_LOCAL_TOOL_NAMES,
];
/** Gateway-proxied tools exposed through the closed worker protocol. */
export const WORKER_SESSION_TOOL_NAMES = [
    "sessions_spawn",
    "sessions_send",
    "github_publish",
    "portal",
];
export const WORKER_TOOL_NAMES = [
    ...WORKER_LOCAL_TOOL_NAMES,
    ...WORKER_SESSION_TOOL_NAMES,
];
const WORKER_TOOL_NAME_SET = new Set(WORKER_TOOL_NAMES);
export function isWorkerToolName(value) {
    return typeof value === "string" && WORKER_TOOL_NAME_SET.has(value);
}
