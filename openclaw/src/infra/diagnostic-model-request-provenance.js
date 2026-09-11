export const CORE_MODEL_REQUEST_LIFECYCLE_METADATA_KEY = "coreModelRequestLifecycle";
const coreModelRequestLifecycleEvents = new WeakMap();
// Exact event and generation identity are core-only authority; payload fields cannot forge either.
export function markCoreModelRequestLifecycleDiagnosticEvent(event, provenance) {
    coreModelRequestLifecycleEvents.set(event, provenance);
    return event;
}
export function consumeCoreModelRequestLifecycleDiagnosticEvent(event) {
    const provenance = coreModelRequestLifecycleEvents.get(event);
    coreModelRequestLifecycleEvents.delete(event);
    return provenance;
}
