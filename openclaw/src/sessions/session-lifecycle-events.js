/** Session lifecycle event broadcast to observers when a session is created or linked. */
import { resolveGlobalSet, resolveGlobalSingleton } from "../shared/global-singleton.js";
import { notifyListeners, registerListener } from "../shared/listeners.js";
const SESSION_LIFECYCLE_LISTENERS = resolveGlobalSet(Symbol.for("openclaw.sessionLifecycleEventListeners"), "close-and-restart");
const SESSION_IDENTITY_MUTATION_LISTENERS = resolveGlobalSet(Symbol.for("openclaw.sessionIdentityMutationListeners"), "close-and-restart");
const SESSION_IDENTITY_MUTATION_STATE = resolveGlobalSingleton(Symbol.for("openclaw.sessionIdentityMutationState"), () => ({ version: 0 }));
const SESSION_LIFECYCLE_STATE = resolveGlobalSingleton(Symbol.for("openclaw.sessionLifecycleState"), () => ({ version: 0 }));
export function readSessionLifecycleVersion() {
    return SESSION_LIFECYCLE_STATE.version;
}
/** Registers a session lifecycle listener. */
export function onSessionLifecycleEvent(listener) {
    return registerListener(SESSION_LIFECYCLE_LISTENERS, listener);
}
/** Emits a best-effort session lifecycle event to all listeners. */
export function emitSessionLifecycleEvent(event) {
    SESSION_LIFECYCLE_STATE.version += 1;
    notifyListeners(SESSION_LIFECYCLE_LISTENERS, event);
}
export function onSessionIdentityMutation(listener) {
    return registerListener(SESSION_IDENTITY_MUTATION_LISTENERS, listener);
}
/** Monotonic fence for projections that consume session identities across owner boundaries. */
export function readSessionIdentityMutationVersion() {
    return SESSION_IDENTITY_MUTATION_STATE.version;
}
export function emitSessionIdentityMutation(mutation) {
    SESSION_IDENTITY_MUTATION_STATE.version += 1;
    notifyListeners(SESSION_IDENTITY_MUTATION_LISTENERS, mutation);
}
