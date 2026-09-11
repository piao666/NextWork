import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES } from "../../packages/gateway-protocol/src/schema/worker-inference.js";
import { WORKER_PROTOCOL_MAX_IDENTIFIER_LENGTH } from "../../packages/gateway-protocol/src/schema/worker-protocol-primitives.js";
import { parseWorkerLaunchDescriptor, } from "./launch-descriptor.js";
import { hasExactOwnKeys } from "./protocol-record.js";
import { parseWorkerAdmissionDeadlineResult } from "./worker-connection-contract.js";
import { WORKER_CONNECTION_ENDPOINT_MAX_JSON_BYTES } from "./worker-connection-endpoint.js";
export function buildWorkerProcessTurn(descriptor) {
    return { type: "turn", turnId: descriptor.assignment.turnId, descriptor };
}
export function measureWorkerProcessTurnBytes(plan) {
    // The node supplies the endpoint privately. Replace only its JSON null placeholder
    // with the parser-owned bound; the managed envelope is the sender's exact shape.
    return (Buffer.byteLength(JSON.stringify(buildWorkerProcessTurn({ ...plan, connectionEndpoint: null }))) -
        "null".length +
        WORKER_CONNECTION_ENDPOINT_MAX_JSON_BYTES);
}
export function serializeWorkerProcessInput(message) {
    const json = JSON.stringify(message);
    if (Buffer.byteLength(json, "utf8") > WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES) {
        throw new Error("managed worker request exceeds the protocol payload limit");
    }
    return `${json}\n`;
}
export function parseWorkerProcessRequest(value) {
    if (!isRecord(value) ||
        typeof value.turnId !== "string" ||
        !value.turnId.trim() ||
        value.turnId.length > WORKER_PROTOCOL_MAX_IDENTIFIER_LENGTH) {
        throw new Error("invalid managed worker request");
    }
    if (value.type === "cancel" && hasExactOwnKeys(value, ["type", "turnId"])) {
        return { type: "cancel", turnId: value.turnId };
    }
    if (value.type === "turn" && hasExactOwnKeys(value, ["type", "turnId", "descriptor"])) {
        const descriptor = parseWorkerLaunchDescriptor(value.descriptor);
        if (descriptor.assignment.turnId !== value.turnId) {
            throw new Error("managed worker request disagrees with its assigned turn");
        }
        return { type: "turn", turnId: value.turnId, descriptor };
    }
    throw new Error("invalid managed worker request");
}
export function parseWorkerRuntimeResult(value) {
    const admissionFailure = parseWorkerAdmissionDeadlineResult(value);
    if (admissionFailure) {
        return admissionFailure;
    }
    if (!isRecord(value)) {
        return null;
    }
    if (value.status === "fenced" &&
        (value.reason === "credential-replaced" || value.reason === "owner-epoch-mismatch") &&
        hasExactOwnKeys(value, ["status", "reason"])) {
        return { status: value.status, reason: value.reason };
    }
    if ((value.transcriptLeafId === null || typeof value.transcriptLeafId === "string") &&
        typeof value.transcriptNextSeq === "number" &&
        Number.isSafeInteger(value.transcriptNextSeq) &&
        value.transcriptNextSeq >= 1) {
        const transcript = {
            transcriptLeafId: value.transcriptLeafId,
            transcriptNextSeq: value.transcriptNextSeq,
        };
        if (value.status === "completed" &&
            hasExactOwnKeys(value, ["status", "transcriptLeafId", "transcriptNextSeq"])) {
            return { status: value.status, ...transcript };
        }
        if (value.status === "failed" &&
            value.reason === "turn-failed" &&
            hasExactOwnKeys(value, ["status", "reason", "transcriptLeafId", "transcriptNextSeq"])) {
            return { status: value.status, reason: value.reason, ...transcript };
        }
    }
    return null;
}
export function parseWorkerProcessResult(value) {
    if (!isRecord(value) ||
        !hasExactOwnKeys(value, ["type", "turnId", "result", "retainWorker"]) ||
        value.type !== "result" ||
        typeof value.turnId !== "string" ||
        !value.turnId.trim() ||
        value.turnId.length > WORKER_PROTOCOL_MAX_IDENTIFIER_LENGTH ||
        typeof value.retainWorker !== "boolean") {
        return null;
    }
    const result = parseWorkerRuntimeResult(value.result);
    if (!result ||
        (value.retainWorker && result.status !== "completed" && result.status !== "failed")) {
        return null;
    }
    return { type: "result", turnId: value.turnId, result, retainWorker: value.retainWorker };
}
