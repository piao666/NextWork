export function resolveStuckSessionRecoveryRef(params) {
    // In-flight recovery gates must key by logical session only; generation is
    // stale-state evidence, not concurrency identity.
    return params.sessionKey?.trim() || params.sessionId?.trim() || undefined;
}
export function recoveryOutcomeClearsQueuedSessionState(outcome) {
    return ((outcome.status === "released" || (outcome.status === "aborted" && outcome.released > 0)) &&
        (outcome.queuedCount ?? 0) === 0);
}
export function formatRecoveryOutcome(outcome) {
    const fields = [
        `status=${outcome.status}`,
        `action=${outcome.action}`,
        `sessionId=${outcome.sessionId ?? outcome.activeSessionId ?? "unknown"}`,
        `sessionKey=${outcome.sessionKey ?? "unknown"}`,
    ];
    if (outcome.activeSessionId) {
        fields.push(`activeSessionId=${outcome.activeSessionId}`);
    }
    if (outcome.activeWorkKind) {
        fields.push(`activeWorkKind=${outcome.activeWorkKind}`);
    }
    if (outcome.lane) {
        fields.push(`lane=${outcome.lane}`);
    }
    if ("reason" in outcome) {
        fields.push(`reason=${outcome.reason}`);
    }
    if ("aborted" in outcome) {
        fields.push(`aborted=${outcome.aborted}`, `drained=${outcome.drained}`, `forceCleared=${outcome.forceCleared}`);
    }
    if ("released" in outcome) {
        fields.push(`released=${outcome.released}`);
    }
    if ((outcome.status === "aborted" || outcome.status === "released") &&
        outcome.queuedCount !== undefined) {
        fields.push(`queuedCount=${outcome.queuedCount}`);
    }
    if ("activeCount" in outcome && outcome.activeCount !== undefined) {
        fields.push(`laneActive=${outcome.activeCount}`);
    }
    if (outcome.status === "skipped" && outcome.queuedCount !== undefined) {
        fields.push(`laneQueued=${outcome.queuedCount}`);
    }
    if ("error" in outcome) {
        fields.push(`error=${outcome.error}`);
    }
    return fields.join(" ");
}
