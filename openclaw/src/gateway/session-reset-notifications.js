import { resolveGlobalSet } from "../shared/global-singleton.js";
const listeners = resolveGlobalSet(Symbol.for("openclaw.gatewaySessionResetListeners"), "close-and-restart");
/** Subscribes process-local lifecycle services to committed session resets. */
export function onGatewaySessionReset(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
/** Notifies lifecycle-owned in-memory services after the session reset commits. */
export function notifyGatewaySessionReset(sessionKey, agentId) {
    for (const listener of listeners) {
        try {
            listener(sessionKey, agentId);
        }
        catch {
            // A process-local cleanup listener must not turn a committed reset into
            // an apparent failure or prevent the remaining lifecycle owners running.
        }
    }
}
