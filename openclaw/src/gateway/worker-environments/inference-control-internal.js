// Session lifecycle needs a stronger control without widening the inferred public service shape.
// The weak registration follows the concrete service instance's lifetime.
const sessionDrainByService = new WeakMap();
export function registerWorkerInferenceSessionDrain(service, beginDrain) {
    sessionDrainByService.set(service, beginDrain);
}
export function beginWorkerInferenceSessionDrain(service, sessionId) {
    if (typeof service !== "object" || service === null) {
        return undefined;
    }
    return sessionDrainByService.get(service)?.(sessionId);
}
