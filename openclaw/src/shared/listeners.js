/** Notifies every registered listener while isolating individual listener failures. */
export function notifyListeners(listeners, event, onError) {
    for (const listener of listeners) {
        try {
            listener(event);
        }
        catch (error) {
            onError?.(error);
        }
    }
}
/** Registers a listener in a Set and returns an idempotent unsubscribe handle. */
export function registerListener(listeners, listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
