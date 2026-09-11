export function isAgentLifecycleYieldedWaiting(event) {
    return (event.phase === "end" &&
        event.yielded === true &&
        event.livenessState === "paused" &&
        event.stopReason === "end_turn" &&
        event.aborted !== true &&
        event.status !== "cancelled" &&
        event.status !== "timed_out" &&
        event.timeoutPhase == null &&
        event.error == null);
}
