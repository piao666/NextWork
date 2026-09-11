import { ErrorCodes, WORKER_HEARTBEAT_INTERVAL_MS, WORKER_PROTOCOL_MAX_PAYLOAD_BYTES, } from "../../../../packages/gateway-protocol/src/index.js";
import { WORKER_INFERENCE_PROTOCOL_FEATURE, WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES, } from "../../../../packages/gateway-protocol/src/schema/worker-inference.js";
export function workerProtocolError(reason, options = {}) {
    return {
        code: options.code ?? ErrorCodes.INVALID_REQUEST,
        message: options.message ?? "worker protocol request rejected",
        details: { reason },
        ...(options.retryable === undefined ? {} : { retryable: options.retryable }),
        ...(options.retryAfterMs === undefined ? {} : { retryAfterMs: options.retryAfterMs }),
    };
}
export function workerMaxPayload(identity) {
    return identity.protocolFeatures.includes(WORKER_INFERENCE_PROTOCOL_FEATURE)
        ? WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES
        : WORKER_PROTOCOL_MAX_PAYLOAD_BYTES;
}
export function buildWorkerHello(identity) {
    return {
        type: "worker-hello-ok",
        environmentId: identity.environmentId,
        sessionId: identity.sessionId,
        ownerEpoch: identity.ownerEpoch,
        rpcSetVersion: identity.rpcSetVersion,
        protocolFeatures: [...identity.protocolFeatures],
        credentialExpiresAtMs: identity.credentialExpiresAtMs,
        policy: {
            heartbeatIntervalMs: WORKER_HEARTBEAT_INTERVAL_MS,
            maxPayload: workerMaxPayload(identity),
        },
    };
}
export function workerTranscriptCommitError(reason) {
    return {
        code: ErrorCodes.INVALID_REQUEST,
        message: "worker transcript commit rejected",
        details: { reason },
    };
}
export function workerLiveEventError(details) {
    return {
        code: ErrorCodes.INVALID_REQUEST,
        message: "worker live event rejected",
        details,
    };
}
export function workerInferenceError(reason) {
    return {
        code: reason === "provider-error" ? ErrorCodes.UNAVAILABLE : ErrorCodes.INVALID_REQUEST,
        message: "worker inference request rejected",
        details: { reason },
    };
}
