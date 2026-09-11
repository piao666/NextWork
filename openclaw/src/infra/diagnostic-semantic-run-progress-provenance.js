export const CORE_SEMANTIC_RUN_PROGRESS_METADATA_KEY = "coreSemanticRunProgress";
const coreSemanticRunProgressEvents = new WeakSet();
// Exact object identity is the core-only authority; payload fields cannot forge it.
export function markCoreSemanticRunProgressDiagnosticEvent(event) {
    coreSemanticRunProgressEvents.add(event);
    return event;
}
export function consumeCoreSemanticRunProgressDiagnosticEvent(event) {
    const marked = coreSemanticRunProgressEvents.has(event);
    coreSemanticRunProgressEvents.delete(event);
    return marked;
}
