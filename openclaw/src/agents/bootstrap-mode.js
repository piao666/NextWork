export function isHeartbeatLifecycleRunKind(runKind) {
    return runKind === "heartbeat";
}
/** Resolve the bootstrap mode for one agent run. */
export function resolveBootstrapMode(params) {
    if (!params.bootstrapPending) {
        return "none";
    }
    if (isHeartbeatLifecycleRunKind(params.runKind) || params.runKind === "cron") {
        // Background maintenance turns should not consume or mutate bootstrap state.
        return "none";
    }
    if (!params.isPrimaryRun || !params.isInteractiveUserFacing) {
        return "none";
    }
    if (!params.hasBootstrapFileAccess) {
        return "limited";
    }
    return params.isCanonicalWorkspace ? "full" : "limited";
}
