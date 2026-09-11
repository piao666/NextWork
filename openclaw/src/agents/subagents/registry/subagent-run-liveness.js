import { resolveSubagentRunDurationMs } from "./subagent-run-timeout.js";
import { getSubagentSessionStartedAt } from "./subagent-session-metrics.js";
const STALE_UNENDED_SUBAGENT_RUN_MS = 2 * 60 * 60 * 1000;
export const RECENT_ENDED_SUBAGENT_CHILD_SESSION_MS = 30 * 60 * 1000;
const EXPLICIT_TIMEOUT_STALE_GRACE_MS = 60000;
const MIN_REALISTIC_RUN_TIMESTAMP_MS = Date.UTC(2020, 0, 1);
/** Return whether a subagent run has a finite execution end timestamp. */
export function hasSubagentRunEnded(entry) {
    return typeof entry.execution.endedAt === "number" && Number.isFinite(entry.execution.endedAt);
}
function resolveStaleCutoffMs(entry) {
    const durationMs = resolveSubagentRunDurationMs(entry.runTimeoutSeconds);
    if (durationMs !== undefined) {
        return Math.max(STALE_UNENDED_SUBAGENT_RUN_MS, durationMs + EXPLICIT_TIMEOUT_STALE_GRACE_MS);
    }
    return STALE_UNENDED_SUBAGENT_RUN_MS;
}
/** Return whether an unended subagent run is stale enough to hide as inactive. */
export function isStaleUnendedSubagentRun(entry, now = Date.now()) {
    if (hasSubagentRunEnded(entry)) {
        return false;
    }
    const startedAt = getSubagentSessionStartedAt(entry);
    if (typeof startedAt !== "number" ||
        !Number.isFinite(startedAt) ||
        startedAt < MIN_REALISTIC_RUN_TIMESTAMP_MS) {
        return false;
    }
    return now - startedAt > resolveStaleCutoffMs(entry);
}
/** Return whether a subagent run is still live and unended. */
export function isLiveUnendedSubagentRun(entry, now = Date.now()) {
    return !hasSubagentRunEnded(entry) && !isStaleUnendedSubagentRun(entry, now);
}
function isRecentlyEndedSubagentRun(entry, now = Date.now(), recentMs = RECENT_ENDED_SUBAGENT_CHILD_SESSION_MS) {
    if (!hasSubagentRunEnded(entry)) {
        return false;
    }
    return now - entry.execution.endedAt <= recentMs;
}
/** Return whether a child-session link should still appear in subagent listings. */
export function shouldKeepSubagentRunChildLink(entry, options) {
    const now = options?.now ?? Date.now();
    return (isLiveUnendedSubagentRun(entry, now) ||
        (options?.activeDescendants ?? 0) > 0 ||
        isRecentlyEndedSubagentRun(entry, now));
}
