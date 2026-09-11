/** Process-local active-turn registry for ACP maintenance and recovery decisions. */
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
import { normalizeActorKey } from "./manager.utils.js";
const ACP_ACTIVE_TURN_STATE_KEY = Symbol.for("openclaw.acp.activeTurns");
function getAcpActiveTurnState() {
    return resolveGlobalSingleton(ACP_ACTIVE_TURN_STATE_KEY, () => ({
        activeTurnKeys: new Set(),
    }));
}
/** Marks a session as currently running an ACP turn. */
export function markAcpTurnActive(sessionKey) {
    if (!sessionKey) {
        return;
    }
    getAcpActiveTurnState().activeTurnKeys.add(normalizeActorKey(sessionKey));
}
/** Clears the active-turn marker for a session. */
export function clearAcpTurnActive(sessionKey) {
    if (!sessionKey) {
        return;
    }
    getAcpActiveTurnState().activeTurnKeys.delete(normalizeActorKey(sessionKey));
}
/** Returns whether the process currently owns an in-flight ACP turn for a session. */
export function isAcpTurnActive(sessionKey) {
    if (!sessionKey) {
        return false;
    }
    return getAcpActiveTurnState().activeTurnKeys.has(normalizeActorKey(sessionKey));
}
