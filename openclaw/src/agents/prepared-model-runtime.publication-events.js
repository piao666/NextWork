import { createSubsystemLogger } from "../logging/subsystem.js";
const log = createSubsystemLogger("agents/prepared-model-runtime");
const publicationListeners = new Set();
/** Observes committed prepared model/auth generations without starting discovery. */
export function registerPreparedModelRuntimePublicationListener(listener) {
    publicationListeners.add(listener);
    return () => publicationListeners.delete(listener);
}
export function notifyPreparedModelRuntimePublication(event) {
    for (const listener of publicationListeners) {
        try {
            listener(event);
        }
        catch (error) {
            log.warn(`prepared model runtime publication listener failed: ${String(error)}`);
        }
    }
}
export function resetPreparedModelRuntimePublicationListenersForTest() {
    publicationListeners.clear();
}
