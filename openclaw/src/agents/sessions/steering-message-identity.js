const STEERING_MESSAGE_IDENTITY = Symbol.for("openclaw.steeringMessageIdentity");
const steeringMessagePersistenceFailureListeners = new Map();
export function setSteeringMessageIdentity(message, identity) {
    if (identity) {
        Object.defineProperty(message, STEERING_MESSAGE_IDENTITY, {
            configurable: true,
            value: identity,
        });
    }
}
export function getSteeringMessageIdentity(message) {
    return message && typeof message === "object"
        ? message[STEERING_MESSAGE_IDENTITY]
        : undefined;
}
/** Keeps persistence failures private to the exact in-flight steering identity. */
export function subscribeSteeringMessagePersistenceFailure(identity, listener) {
    const listeners = steeringMessagePersistenceFailureListeners.get(identity) ?? new Set();
    listeners.add(listener);
    steeringMessagePersistenceFailureListeners.set(identity, listeners);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0 &&
            steeringMessagePersistenceFailureListeners.get(identity) === listeners) {
            steeringMessagePersistenceFailureListeners.delete(identity);
        }
    };
}
/** Rejects a queued receipt before a failed append can strand or acknowledge its source. */
export function reportSteeringMessagePersistenceFailure(message, error) {
    const identity = getSteeringMessageIdentity(message);
    if (identity) {
        steeringMessagePersistenceFailureListeners
            .get(identity)
            ?.forEach((listener) => listener(error));
    }
}
