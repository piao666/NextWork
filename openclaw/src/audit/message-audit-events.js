import { resolveGlobalSet } from "../shared/global-singleton.js";
/** Trusted in-process message lifecycle stream for durable audit projection. */
import { notifyListeners, registerListener } from "../shared/listeners.js";
const listeners = resolveGlobalSet(Symbol.for("openclaw.messageAuditListeners"), "close-and-restart");
/** Emit only closed metadata. This stream is intentionally not part of the plugin SDK. */
export function emitTrustedMessageAuditEvent(event) {
    if (listeners.size === 0) {
        return;
    }
    notifyListeners(listeners, event);
}
export function onTrustedMessageAuditEvent(listener) {
    return registerListener(listeners, listener);
}
/** Lets hot producers skip attribution work while message audit is disabled. */
export function hasTrustedMessageAuditListeners() {
    return listeners.size > 0;
}
