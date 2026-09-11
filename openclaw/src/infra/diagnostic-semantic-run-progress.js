import { emitTrustedDiagnosticEvent, } from "./diagnostic-events.js";
import { CORE_SEMANTIC_RUN_PROGRESS_METADATA_KEY, markCoreSemanticRunProgressDiagnosticEvent, } from "./diagnostic-semantic-run-progress-provenance.js";
/** Emits semantic run progress from the core boundary that validated the model result. */
export function emitCoreSemanticRunProgressDiagnosticEvent(event) {
    emitTrustedDiagnosticEvent(markCoreSemanticRunProgressDiagnosticEvent({
        ...event,
        type: "run.progress",
    }));
}
/** Returns whether core validated the semantic model result that produced this progress event. */
export function isCoreSemanticRunProgressDiagnosticMetadata(metadata) {
    return (metadata[CORE_SEMANTIC_RUN_PROGRESS_METADATA_KEY] === true);
}
