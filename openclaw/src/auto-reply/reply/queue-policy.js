/** Resolves whether an active session should run, queue, or drop a new inbound turn. */
export function resolveActiveRunQueueAction(params) {
    if (!params.isActive && (!params.queueAdmissionState || params.queueAdmissionState === "empty")) {
        return "run-now";
    }
    if (params.isHeartbeat) {
        return "drop";
    }
    if (params.resetTriggered) {
        return "run-now";
    }
    if (params.queueAdmissionState && params.queueAdmissionState !== "empty") {
        return "enqueue-followup";
    }
    // Follow-up queueing is only meaningful for non-heartbeat user turns.
    if (params.shouldFollowup) {
        return "enqueue-followup";
    }
    return "run-now";
}
