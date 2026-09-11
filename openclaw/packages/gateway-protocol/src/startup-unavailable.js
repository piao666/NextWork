/** Structured error reason used while gateway startup sidecars are still initializing. */
export const GATEWAY_STARTUP_UNAVAILABLE_REASON = "startup-sidecars";
/** Internal close cause that distinguishes startup retry closes from generic disconnects. */
export const GATEWAY_STARTUP_PENDING_CLOSE_CAUSE = "startup-sidecars-pending";
/** WebSocket close code for temporary gateway unavailability. */
export const GATEWAY_STARTUP_CLOSE_CODE = 1013;
/** Human-readable WebSocket close reason for temporary gateway startup unavailability. */
export const GATEWAY_STARTUP_CLOSE_REASON = "gateway starting";
/** Default retry-after hint sent with startup-unavailable handshake errors. */
export const GATEWAY_STARTUP_RETRY_AFTER_MS = 500;
const GATEWAY_STARTUP_RETRY_MIN_MS = 100;
const GATEWAY_STARTUP_RETRY_MAX_MS = 2000;
/** Builds the canonical startup-unavailable details payload. */
export function gatewayStartupUnavailableDetails() {
    return { reason: GATEWAY_STARTUP_UNAVAILABLE_REASON };
}
function isGatewayStartupUnavailableDetails(details) {
    return (typeof details === "object" &&
        details !== null &&
        details.reason === GATEWAY_STARTUP_UNAVAILABLE_REASON);
}
/** Detects the structured retryable error emitted while startup sidecars are pending. */
export function isRetryableGatewayStartupUnavailableError(error) {
    if (!error || typeof error !== "object") {
        return false;
    }
    const shaped = error;
    const code = shaped.gatewayCode ?? shaped.code;
    return (code === "UNAVAILABLE" &&
        shaped.retryable === true &&
        isGatewayStartupUnavailableDetails(shaped.details));
}
/** Resolves a bounded retry-after delay from a startup-unavailable error. */
export function resolveGatewayStartupRetryAfterMs(error) {
    if (!isRetryableGatewayStartupUnavailableError(error)) {
        return null;
    }
    const retryAfterMs = error.retryAfterMs;
    const raw = typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs)
        ? retryAfterMs
        : GATEWAY_STARTUP_RETRY_AFTER_MS;
    return Math.min(Math.max(Math.floor(raw), GATEWAY_STARTUP_RETRY_MIN_MS), GATEWAY_STARTUP_RETRY_MAX_MS);
}
