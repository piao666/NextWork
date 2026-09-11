export class GatewayProtocolRequestError extends Error {
    code;
    gatewayCode;
    details;
    retryable;
    retryAfterMs;
    constructor(error) {
        super(error.message ?? "request failed");
        this.name = "GatewayProtocolRequestError";
        this.code = error.code ?? "UNAVAILABLE";
        this.gatewayCode = this.code;
        this.details = error.details;
        this.retryable = error.retryable === true;
        this.retryAfterMs = error.retryAfterMs;
    }
}
/** Preserve response metadata after custom factories without adding it to error JSON. */
export function retainGatewayResponsePayload(error, payload) {
    Object.defineProperty(error, "responsePayload", {
        value: payload,
        enumerable: false,
        configurable: true,
    });
}
/** A local transport deadline, distinct from a Gateway's authoritative rejection. */
export class GatewayProtocolRequestTimeoutError extends Error {
    code = "CLIENT_TIMEOUT";
    method;
    timeoutMs;
    requestSent;
    constructor(params, message = `gateway request timed out after ${params.timeoutMs}ms: ${params.method}`) {
        super(message);
        this.name = "GatewayProtocolRequestTimeoutError";
        this.method = params.method;
        this.timeoutMs = params.timeoutMs;
        this.requestSent = params.requestSent;
    }
}
