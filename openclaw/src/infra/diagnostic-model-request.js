import { emitTrustedDiagnosticEventWithPrivateData, } from "./diagnostic-events.js";
import { CORE_MODEL_REQUEST_LIFECYCLE_METADATA_KEY, markCoreModelRequestLifecycleDiagnosticEvent, } from "./diagnostic-model-request-provenance.js";
/** Emits a request attempt from the core boundary that owns provider streaming. */
export function emitCoreModelRequestStartedDiagnosticEvent(event, generation, requestTimeoutMs, privateData) {
    const startedEvent = {
        ...event,
        type: "model.call.started",
        observationUnit: "request",
    };
    emitTrustedDiagnosticEventWithPrivateData(generation
        ? markCoreModelRequestLifecycleDiagnosticEvent(startedEvent, {
            generation,
            phase: "started",
            ...(requestTimeoutMs !== undefined ? { requestTimeoutMs } : {}),
        })
        : startedEvent, privateData);
}
/** Emits a terminal owned by the same core model-request generation as its start. */
export function emitCoreModelRequestEndedDiagnosticEvent(event, generation, privateData) {
    emitTrustedDiagnosticEventWithPrivateData(generation
        ? markCoreModelRequestLifecycleDiagnosticEvent(event, { generation, phase: "ended" })
        : event, privateData);
}
/** Returns exact core lifecycle provenance assigned by the dispatcher. */
export function resolveCoreModelRequestLifecycleDiagnosticMetadata(metadata) {
    return metadata[CORE_MODEL_REQUEST_LIFECYCLE_METADATA_KEY];
}
