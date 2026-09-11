/** Return true for the normalized liveness state that means a run is blocked. */
export function isBlockedLivenessState(livenessState) {
    return typeof livenessState === "string" && livenessState.trim().toLowerCase() === "blocked";
}
/** Return true for the normalized liveness state that means a run ended incomplete. */
export function isAbandonedLivenessState(livenessState) {
    return typeof livenessState === "string" && livenessState.trim().toLowerCase() === "abandoned";
}
/** Convert a blocked-run error payload into a user-facing wait/status message. */
export function formatBlockedLivenessError(error) {
    const message = typeof error === "string" ? error.trim() : "";
    return message || "Agent run blocked before producing a usable result.";
}
/** Convert an abandoned-run error payload into a user-facing wait/status message. */
export function formatAbandonedLivenessError(error) {
    const message = typeof error === "string" ? error.trim() : "";
    return message || "Agent run ended before producing a complete result.";
}
/** Coerce any blocked liveness state into an error status while preserving other statuses. */
export function normalizeBlockedLivenessWaitStatus(params) {
    const error = typeof params.error === "string" ? params.error : undefined;
    if (!isBlockedLivenessState(params.livenessState)) {
        return { status: params.status, error };
    }
    return {
        status: "error",
        error: formatBlockedLivenessError(error),
    };
}
