// Gateway Talk relay session lifecycle helpers.
// Enforces TTL and connection ownership for process-local relay sessions.
import { asDateTimestampMs } from "@openclaw/normalization-core/number-coercion";
function isExpiredTalkRelaySession(session, validNowMs) {
    const expiresAtMs = asDateTimestampMs(session.expiresAtMs);
    return expiresAtMs === undefined || validNowMs > expiresAtMs;
}
/** Closes every expired relay session in the provided process-local map. */
export function closeExpiredTalkRelaySessions(params) {
    const validNowMs = asDateTimestampMs(params.nowMs ?? Date.now());
    if (validNowMs === undefined) {
        return;
    }
    for (const session of params.sessions) {
        if (isExpiredTalkRelaySession(session, validNowMs)) {
            params.closeSession(session);
        }
    }
}
/** Closes every relay session owned by a disconnected gateway connection. */
export function closeTalkRelaySessionsForConnection(params) {
    for (const session of params.sessions) {
        if (session.connId !== params.connId) {
            continue;
        }
        try {
            params.closeSession(session);
        }
        catch (error) {
            params.onCloseError(error, session);
        }
    }
}
/** Returns the active session only when it belongs to the current connection. */
export function requireActiveTalkRelaySession(params) {
    const session = params.sessions.get(params.sessionId);
    const nowMs = asDateTimestampMs(Date.now());
    if (!session ||
        session.connId !== params.connId ||
        nowMs === undefined ||
        isExpiredTalkRelaySession(session, nowMs)) {
        // A stale or cross-connection id is closed before throwing so callers do
        // not leave provider sessions alive after ownership checks fail.
        if (session) {
            params.closeSession(session);
        }
        throw new Error(params.unknownSessionMessage);
    }
    return session;
}
