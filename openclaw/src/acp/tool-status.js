import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
const ACP_TOOL_TERMINAL_OUTCOMES = {
    completed: "completed",
    done: "completed",
    failed: "failed",
    error: "failed",
    cancelled: "cancelled",
};
export function resolveAcpToolTerminalOutcome(status) {
    const normalized = normalizeOptionalLowercaseString(status);
    if (!normalized || !Object.hasOwn(ACP_TOOL_TERMINAL_OUTCOMES, normalized)) {
        return undefined;
    }
    return ACP_TOOL_TERMINAL_OUTCOMES[normalized];
}
