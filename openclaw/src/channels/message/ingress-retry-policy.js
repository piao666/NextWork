/**
 * Generic ingress retry backoff and dead-letter decisions.
 *
 * Channel-specific non-retryable classification stays out of core; pass it in.
 */
import { computeBackoff } from "../../infra/backoff.js";
export const DEFAULT_INGRESS_RETRY_MAX_ATTEMPTS = 8;
export const DEFAULT_INGRESS_RETRY_DEAD_LETTER_MIN_AGE_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_INGRESS_RETRY_BASE_MS = 1000;
export const DEFAULT_INGRESS_RETRY_MAX_MS = 3 * 60000;
function resolveConfig(config) {
    return {
        maxAttempts: config?.maxAttempts ?? DEFAULT_INGRESS_RETRY_MAX_ATTEMPTS,
        deadLetterMinAgeMs: config?.deadLetterMinAgeMs ?? DEFAULT_INGRESS_RETRY_DEAD_LETTER_MIN_AGE_MS,
        baseMs: config?.baseMs ?? DEFAULT_INGRESS_RETRY_BASE_MS,
        maxMs: config?.maxMs ?? DEFAULT_INGRESS_RETRY_MAX_MS,
    };
}
/** Next attempt number after a failed dispatch (1-based for the attempt just finished). */
function resolveIngressAttemptNumber(event) {
    return (event.attempts ?? 0) + 1;
}
/** Remaining backoff delay before a released event may be claimed again. */
export function resolveIngressRetryDelayMs(event, config, now = Date.now()) {
    const { baseMs, maxMs } = resolveConfig(config);
    const attempts = event.attempts ?? 0;
    if (!event.lastError || event.lastAttemptAt === undefined || attempts <= 0) {
        return 0;
    }
    const delayMs = computeBackoff({ initialMs: baseMs, maxMs, factor: 2, jitter: 0 }, Math.min(attempts, 9));
    return Math.max(0, event.lastAttemptAt + delayMs - now);
}
/**
 * Dead-letter requires BOTH attempt floor and minimum age.
 * Over-limit events keep retrying at the capped delay until age is met.
 */
export function shouldDeadLetterRetryableIngressEvent(event, attempt, config, now = Date.now()) {
    const { maxAttempts, deadLetterMinAgeMs } = resolveConfig(config);
    return attempt >= maxAttempts && now - event.receivedAt >= deadLetterMinAgeMs;
}
/** Resolve release vs fail for a dispatch error using optional non-retryable hook. */
export function resolveIngressFailureDisposition(params) {
    const now = params.now ?? Date.now();
    const attempt = resolveIngressAttemptNumber(params.event);
    const message = params.formatError(params.err);
    const nonRetryable = params.resolveNonRetryableFailure?.(params.err) ?? null;
    if (nonRetryable) {
        return {
            kind: "fail",
            reason: nonRetryable.reason,
            message: nonRetryable.message,
            attempt,
        };
    }
    if (shouldDeadLetterRetryableIngressEvent(params.event, attempt, params.config, now)) {
        return {
            kind: "fail",
            reason: "retry-limit-exceeded",
            message,
            attempt,
        };
    }
    return { kind: "release", attempt, message };
}
