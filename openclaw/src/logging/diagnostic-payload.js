import { parseStrictNonNegativeInteger } from "@openclaw/normalization-core/number-coercion";
// Diagnostic payload helpers emit structured diagnostic events with normalized fields.
import { emitInternalDiagnosticEvent as emitDiagnosticEvent } from "../infra/diagnostic-events.js";
/** Emits a normalized diagnostic event for rejected, truncated, or chunked payloads. */
export function logLargePayload(params) {
    emitDiagnosticEvent({
        type: "payload.large",
        ...params,
    });
}
/** Convenience wrapper for payloads rejected before downstream processing. */
export function logRejectedLargePayload(params) {
    logLargePayload({
        action: "rejected",
        ...params,
    });
}
/** Parses an HTTP Content-Length header without accepting malformed numeric input. */
export function parseContentLengthHeader(raw) {
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== "string") {
        return undefined;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || !/^\d+$/.test(trimmed)) {
        return undefined;
    }
    return parseStrictNonNegativeInteger(trimmed);
}
