import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
export function buildNodeInvokeRequest(params) {
    return {
        id: params.id,
        nodeId: params.nodeId,
        command: params.command,
        paramsJSON: params.params === undefined ? null : JSON.stringify(params.params),
        timeoutMs: params.timeoutMs,
        idempotencyKey: params.idempotencyKey,
        sessionKey: normalizeOptionalString(params.sessionKey),
    };
}
/** Measure the same outer encoding sent to nodes, including paramsJSON escaping. */
export function serializeNodeEvent(event, payload) {
    return JSON.stringify({ type: "event", event, payload });
}
