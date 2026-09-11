import { toStructuredErrorObject } from "@openclaw/normalization-core/error-coercion";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { redactSensitiveText } from "../logging/redact.js";
import { hasExactOwnKeys } from "./protocol-record.js";
const FENCED_CLOSE_REASONS = new Set([
    "credential-replaced",
    "owner-epoch-mismatch",
]);
export function isFencedCloseReason(reason) {
    return FENCED_CLOSE_REASONS.has(reason);
}
export class WorkerConnectionInterruptedError extends Error {
    constructor(message = "worker connection interrupted") {
        super(message);
        this.name = "WorkerConnectionInterruptedError";
    }
}
export class WorkerConnectionStoppedError extends Error {
    constructor(message = "worker connection stopped") {
        super(message);
        this.name = "WorkerConnectionStoppedError";
    }
}
export class WorkerAdmissionError extends Error {
    reason;
    retryable;
    constructor(reason, retryable) {
        super(`worker admission rejected: ${reason}`);
        this.reason = reason;
        this.retryable = retryable;
        this.name = "WorkerAdmissionError";
    }
}
// One worker admission window; the launch adapter also uses it to cap re-arms
// within the minted credential's lifetime.
export const WORKER_ADMISSION_DEADLINE_MS = 120000;
export class WorkerAdmissionDeadlineExceededError extends Error {
    constructor(diagnosis) {
        super(diagnosis);
        this.name = "WorkerAdmissionDeadlineExceededError";
    }
}
export function parseWorkerAdmissionDeadlineResult(value) {
    if (isRecord(value) &&
        hasExactOwnKeys(value, ["status", "reason", "errorText"]) &&
        value.status === "not-started" &&
        value.reason === "admission-deadline" &&
        typeof value.errorText === "string" &&
        value.errorText.length > 0 &&
        Buffer.byteLength(value.errorText, "utf8") <= 4096 &&
        !/[\r\n\0]/u.test(value.errorText)) {
        return { status: value.status, reason: value.reason, errorText: value.errorText };
    }
    return undefined;
}
export class WorkerFencedError extends Error {
    reason;
    constructor(reason) {
        super(`worker fenced: ${reason}`);
        this.reason = reason;
        this.name = "WorkerFencedError";
    }
}
export function resolvePositiveTimeout(value, fallback) {
    if (value === undefined) {
        return fallback;
    }
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error("worker connection timeout must be a positive safe integer");
    }
    return value;
}
export function toWorkerConnectionError(error) {
    return toStructuredErrorObject(error);
}
export function formatWorkerConnectionFailure(options, error, attempts) {
    const endpoint = options.endpoint;
    let address;
    if (endpoint.kind === "websocket") {
        const url = new URL(endpoint.url);
        address = `${url.hostname}:${url.port || (url.protocol === "wss:" ? "443" : "80")}`;
    }
    else {
        address = endpoint.socketPath;
    }
    const target = truncateUtf16Safe(address, 128);
    let detail = toWorkerConnectionError(error).message;
    const access = endpoint.kind === "websocket" ? endpoint.cloudflareAccess : undefined;
    const credentials = [
        options.connectParams.admission.credential,
        ...(access ? [access.clientId, access.clientSecret] : []),
    ];
    // Scrub before truncating so a cut credential cannot escape into stderr or IPC.
    for (const credential of credentials) {
        for (const value of [
            credential,
            encodeURIComponent(credential),
            JSON.stringify(credential).slice(1, -1),
        ]) {
            if (value) {
                detail = detail.replaceAll(value, "[REDACTED]");
            }
        }
    }
    if (endpoint.kind === "websocket") {
        detail = detail.replaceAll(endpoint.url, target);
    }
    const cause = truncateUtf16Safe(redactSensitiveText(detail, { mode: "tools" }).replace(/\s+/gu, " ").trim(), 160) || "connection failed";
    if (attempts !== undefined) {
        return `worker admission deadline exceeded after ${attempts} attempts to ${target}: ${cause}`;
    }
    const hint = endpoint.kind === "websocket"
        ? "check TLS pin/publicUrl configuration"
        : "check the local gateway socket";
    return `worker could not reach gateway ${target}: ${cause}; ${hint}`;
}
