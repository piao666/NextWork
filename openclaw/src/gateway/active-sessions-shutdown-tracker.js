import { resolveGlobalMap } from "../shared/global-singleton.js";
const trackedSessions = resolveGlobalMap(Symbol.for("openclaw.activeSessionsForShutdown"), "close-and-restart");
export function noteActiveSessionForShutdown(entry) {
    if (!entry.sessionId) {
        return;
    }
    trackedSessions.set(entry.sessionId, entry);
}
export function forgetActiveSessionForShutdown(sessionId) {
    if (!sessionId) {
        return;
    }
    trackedSessions.delete(sessionId);
}
export function listActiveSessionsForShutdown() {
    // Return a snapshot, not the backing map, so shutdown drains can iterate while
    // lifecycle hooks concurrently forget finalized sessions.
    return Array.from(trackedSessions.values());
}
