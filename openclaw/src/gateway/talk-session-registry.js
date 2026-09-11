/**
 * Process-local registry that lets Talk protocol methods resolve opaque
 * `sessionId` values to the concrete relay or managed-room backend.
 */
import { resolveGlobalMap } from "../shared/global-singleton.js";
import { formatError } from "./server-utils.js";
const unifiedTalkSessions = resolveGlobalMap(Symbol.for("openclaw.unifiedTalkSessions"), "close-and-restart");
const talkConnectionCleanups = resolveGlobalMap(Symbol.for("openclaw.talkConnectionCleanups"), "close-and-restart");
/**
 * Keeps one owner cleanup per relay kind until the connection closes.
 * Replacing by kind stays bounded while the owner cleanup scans all live sessions.
 */
export function registerTalkConnectionCleanup(connId, kind, cleanup) {
    const cleanups = talkConnectionCleanups.get(connId) ?? new Map();
    cleanups.set(kind, cleanup);
    talkConnectionCleanups.set(connId, cleanups);
}
/** Runs and forgets every Talk cleanup owned by a disconnected gateway connection. */
export function cleanupTalkConnection(connId, log) {
    const cleanups = talkConnectionCleanups.get(connId);
    if (!cleanups) {
        return;
    }
    // Delete first so cleanup failures or re-entrancy cannot retain stale connection owners.
    talkConnectionCleanups.delete(connId);
    for (const [kind, cleanup] of cleanups) {
        try {
            cleanup();
        }
        catch (error) {
            log.warn(`failed to run ${kind} Talk cleanup after connection disconnect: ${formatError(error)}`);
        }
    }
}
/** Associates a public Talk session id with its concrete gateway backend. */
export function rememberUnifiedTalkSession(sessionId, session) {
    unifiedTalkSessions.set(sessionId, session);
}
/** Resolves a Talk session id or throws the protocol-facing unknown-session error. */
export function getUnifiedTalkSession(sessionId) {
    const session = unifiedTalkSessions.get(sessionId);
    if (!session) {
        throw new Error("Unknown Talk session");
    }
    return session;
}
/** Removes a Talk session id after the concrete backend closes. */
export function forgetUnifiedTalkSession(sessionId) {
    unifiedTalkSessions.delete(sessionId);
}
/** Enforces that a relay-backed Talk session is controlled by its owner socket. */
export function requireUnifiedTalkSessionConn(session, connId) {
    if (!connId || session.connId !== connId) {
        throw new Error("Talk session is not owned by this connection");
    }
    return connId;
}
