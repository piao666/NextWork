import { isPlainObject } from "../utils.js";
export function isKnownPollToolCall(toolName, params) {
    if (toolName === "command_status") {
        return true;
    }
    if (toolName !== "process" || !isPlainObject(params)) {
        return false;
    }
    const action = params.action;
    return action === "poll" || action === "log";
}
