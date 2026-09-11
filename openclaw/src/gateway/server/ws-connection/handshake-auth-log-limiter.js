// Rate limiter for noisy websocket handshake auth logs.
import { resolveIntegerOption } from "@openclaw/normalization-core/number-coercion";
import { pruneMapToMaxSize } from "../../../infra/map-size.js";
/** Per-key log limiter that reports suppressed auth attempts on the next emitted log. */
export class HandshakeAuthLogLimiter {
    intervalMs;
    maxEntries;
    entries = new Map();
    constructor(options) {
        this.intervalMs = resolveIntegerOption(options?.intervalMs, 30000, { min: 1 });
        this.maxEntries = resolveIntegerOption(options?.maxEntries, 256, { min: 1 });
    }
    /** Register one auth event key and decide whether it should be logged now. */
    register(key, nowMs = Date.now()) {
        const entry = this.entries.get(key);
        if (!entry) {
            pruneMapToMaxSize(this.entries, this.maxEntries - 1);
            this.entries.set(key, {
                lastLoggedAtMs: nowMs,
                suppressedSinceLastLog: 0,
            });
            return { shouldLog: true, suppressedSinceLastLog: 0 };
        }
        if (nowMs - entry.lastLoggedAtMs < this.intervalMs) {
            entry.suppressedSinceLastLog += 1;
            return { shouldLog: false, suppressedSinceLastLog: 0 };
        }
        const suppressedSinceLastLog = entry.suppressedSinceLastLog;
        entry.lastLoggedAtMs = nowMs;
        entry.suppressedSinceLastLog = 0;
        return { shouldLog: true, suppressedSinceLastLog };
    }
}
/** Build the limiter key from auth failure context. */
export function buildHandshakeAuthLogKey(params) {
    return [
        params.reason ?? "unknown",
        params.remoteAddr ?? "?",
        params.client ?? "?",
        params.mode ?? "?",
        params.authProvided ?? "?",
    ].join("|");
}
/** Return whether a missing-credential failure should use log rate limiting. */
export function shouldLimitMissingCredentialAuthLog(params) {
    // Only no-credential retries are startup/config churn. Credential mismatches
    // and auth rate limits are security audit events and must log per attempt.
    return (params.authProvided === "none" &&
        (params.reason === "token_missing" || params.reason === "password_missing"));
}
