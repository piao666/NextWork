import { isNonEmptyProtocolString, isProtocolRecord } from "./protocol-value-normalization.js";
function isNonNegativeInteger(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
function isGatewayErrorShape(value) {
    if (!isProtocolRecord(value)) {
        return false;
    }
    if (!isNonEmptyProtocolString(value.code) || !isNonEmptyProtocolString(value.message)) {
        return false;
    }
    if (value.retryable !== undefined && typeof value.retryable !== "boolean") {
        return false;
    }
    return value.retryAfterMs === undefined || isNonNegativeInteger(value.retryAfterMs);
}
// These lightweight guards validate dispatch-critical envelope fields without
// compiling the full schemas or rejecting additive payload fields.
export function isGatewayEventFrame(value) {
    if (!isProtocolRecord(value) ||
        value.type !== "event" ||
        !isNonEmptyProtocolString(value.event)) {
        return false;
    }
    return value.seq === undefined || isNonNegativeInteger(value.seq);
}
export function isGatewayResponseFrame(value) {
    if (!isProtocolRecord(value) ||
        value.type !== "res" ||
        !isNonEmptyProtocolString(value.id) ||
        typeof value.ok !== "boolean") {
        return false;
    }
    return value.error === undefined || isGatewayErrorShape(value.error);
}
