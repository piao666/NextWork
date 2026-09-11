/** Flags only run-timeout events that overlap pending, retrying, or active compaction work. */
export function shouldFlagCompactionTimeout(signal) {
    if (!signal.isTimeout) {
        return false;
    }
    return signal.isCompactionPendingOrRetrying || signal.isCompactionInFlight;
}
/**
 * Grants a single timeout grace window when compaction is still responsible for
 * the delay. A second timeout, or a timeout unrelated to compaction, aborts the
 * run instead of extending indefinitely.
 */
export function resolveRunTimeoutDuringCompaction(params) {
    if (!params.isCompactionPendingOrRetrying && !params.isCompactionInFlight) {
        return "abort";
    }
    return params.graceAlreadyUsed ? "abort" : "extend";
}
export function canContinueFromMessage(message) {
    if (!message || ("excludeFromContext" in message && message.excludeFromContext === true)) {
        return false;
    }
    switch (message.role) {
        case "user":
        case "toolResult":
        case "branchSummary":
        case "compactionSummary":
        case "custom":
        case "bashExecution":
            return true;
        default:
            return false;
    }
}
// Drop trailing assistant/tool-call-only fragments before retrying. Those tails
// are not safe continuation points because replay could resume after an
// incomplete action instead of a user, tool-result, or summary boundary.
export function trimToContinuableTail(messages) {
    let end = messages.length;
    while (end > 0 && !canContinueFromMessage(messages[end - 1])) {
        end -= 1;
    }
    return end > 0 ? messages.slice(0, end) : null;
}
/**
 * Selects the transcript snapshot used after a compaction timeout. Prefer the
 * pre-compaction view when it can be continued cleanly; otherwise fall back to a
 * trimmed current snapshot so retry does not replay past an unsafe tail.
 */
export function selectCompactionTimeoutSnapshot(params) {
    if (!params.timedOutDuringCompaction) {
        return {
            messagesSnapshot: params.currentSnapshot,
            sessionIdUsed: params.currentSessionId,
            source: "current",
        };
    }
    if (params.preCompactionSnapshot) {
        const continuablePreCompactionSnapshot = trimToContinuableTail(params.preCompactionSnapshot);
        if (continuablePreCompactionSnapshot) {
            return {
                messagesSnapshot: continuablePreCompactionSnapshot,
                sessionIdUsed: params.preCompactionSessionId,
                source: "pre-compaction",
            };
        }
    }
    const continuableCurrentSnapshot = trimToContinuableTail(params.currentSnapshot);
    if (continuableCurrentSnapshot) {
        return {
            messagesSnapshot: continuableCurrentSnapshot,
            sessionIdUsed: params.currentSessionId,
            source: "current",
        };
    }
    return {
        messagesSnapshot: [],
        sessionIdUsed: params.currentSessionId,
        source: "current",
    };
}
