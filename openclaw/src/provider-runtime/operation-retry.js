// Provider operation retry helpers run retryable provider operations with backoff.
import { sleepWithAbort } from "../infra/backoff.js";
import { formatErrorMessage } from "../infra/errors.js";
import { hasRetryableConnectionErrorCode } from "../infra/retryable-network-errors.js";
const DEFAULT_TRANSIENT_PROVIDER_RETRY_OPTIONS = {
    attempts: 2,
    baseDelayMs: 250,
    maxDelayMs: 1000,
};
export function resolveTransientProviderRetryOptions(options) {
    if (!options) {
        return undefined;
    }
    if (options === true) {
        return DEFAULT_TRANSIENT_PROVIDER_RETRY_OPTIONS;
    }
    return options;
}
function defaultTransientProviderRetryForStage(stage) {
    return stage === "create" ? undefined : true;
}
export function providerOperationRetryConfig(stage, options) {
    return options ?? defaultTransientProviderRetryForStage(stage);
}
function readErrorName(error) {
    if (typeof error !== "object" || error === null) {
        return undefined;
    }
    const name = error.name;
    return typeof name === "string" ? name : undefined;
}
function isTimeoutNamedError(error) {
    const name = readErrorName(error);
    return name === "TimeoutError" || name === "RequestTimeoutError";
}
function readErrorStatus(error) {
    if (typeof error !== "object" || error === null) {
        return undefined;
    }
    const record = error;
    for (const value of [record.status, record.statusCode, record.code]) {
        if (typeof value === "number" && Number.isInteger(value)) {
            return value;
        }
        if (typeof value === "string" && /^\d{3}$/.test(value.trim())) {
            return Number(value.trim());
        }
    }
    return undefined;
}
function readErrorCode(error) {
    if (typeof error !== "object" || error === null) {
        return undefined;
    }
    const code = error.code;
    return typeof code === "string" ? code : undefined;
}
function readErrorCause(error) {
    if (typeof error !== "object" || error === null) {
        return undefined;
    }
    return error.cause;
}
// Provider reads get one bounded retry for negative DNS responses. Gateway
// waits exclude ENOTFOUND because their configured gateway address needs repair.
const PROVIDER_RETRYABLE_DNS_ERROR_CODE_RE = /\bENOTFOUND\b/i;
function hasProviderRetryableNetworkCode(value) {
    return hasRetryableConnectionErrorCode(value) || PROVIDER_RETRYABLE_DNS_ERROR_CODE_RE.test(value);
}
function hasTransientNetworkSignal(error, message) {
    if (hasProviderRetryableNetworkCode(message)) {
        return true;
    }
    const code = readErrorCode(error);
    if (code && hasProviderRetryableNetworkCode(code)) {
        return true;
    }
    const cause = readErrorCause(error);
    if (!cause || cause === error) {
        return false;
    }
    const causeCode = readErrorCode(cause);
    if (causeCode && hasProviderRetryableNetworkCode(causeCode)) {
        return true;
    }
    const causeMessage = formatErrorMessage(cause);
    return hasProviderRetryableNetworkCode(causeMessage);
}
function hasTimeoutSignal(error, message) {
    if (isTimeoutNamedError(error)) {
        return true;
    }
    if (/\b(?:request timeout|provider timeout|timed out|timeout)\b/i.test(message)) {
        return true;
    }
    const cause = readErrorCause(error);
    if (!cause || cause === error) {
        return false;
    }
    if (isTimeoutNamedError(cause)) {
        return true;
    }
    return /\b(?:request timeout|provider timeout|timed out|timeout)\b/i.test(formatErrorMessage(cause));
}
/**
 * Canonical transient HTTP status predicate for provider operations.
 * Shared by structured-error classification and the guarded POST gate so
 * these paths cannot drift.
 */
export function isTransientProviderHttpStatus(status) {
    return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}
function isTransientProviderOperationError(error, message) {
    const status = readErrorStatus(error);
    if (status !== undefined) {
        return isTransientProviderHttpStatus(status);
    }
    if (/\b(?:HTTP\s*)?(?:400|401|403|404)\b/i.test(message) ||
        /\b(?:invalid api key|permission denied|model not found|validation|unsupported model)\b/i.test(message)) {
        return false;
    }
    if (/\b(?:HTTP\s*)?(?:429|500|502|503|504)\b/i.test(message)) {
        return true;
    }
    if (hasTransientNetworkSignal(error, message)) {
        return true;
    }
    if (hasTimeoutSignal(error, message)) {
        return true;
    }
    if (/\bfetch failed\b/i.test(message)) {
        return hasTransientNetworkSignal(error, message);
    }
    return false;
}
export function resolveTransientProviderAttempts(options) {
    if (!options) {
        return 1;
    }
    if (!Number.isSafeInteger(options.attempts)) {
        return 1;
    }
    return Math.max(1, options.attempts);
}
export function resolveTransientProviderDelayMs(options, attemptNumber) {
    const rawBaseDelayMs = options.baseDelayMs ?? 250;
    const baseDelayMs = Math.max(0, Math.round(Number.isFinite(rawBaseDelayMs) ? rawBaseDelayMs : 250));
    const rawMaxDelayMs = options.maxDelayMs ?? 1000;
    const maxDelayMs = Math.max(baseDelayMs, Math.round(Number.isFinite(rawMaxDelayMs) ? rawMaxDelayMs : 1000));
    return Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(attemptNumber - 1, 0));
}
export function shouldRetrySameKeyProviderOperation(params) {
    if (params.attemptNumber >= params.maxAttempts) {
        return false;
    }
    if (params.options.signal?.aborted) {
        return false;
    }
    const retryParams = {
        error: params.error,
        message: params.message,
        provider: params.provider,
        apiKeyIndex: params.apiKeyIndex,
        attemptNumber: params.attemptNumber,
        ...(params.stage ? { stage: params.stage } : {}),
    };
    return params.options.shouldRetry
        ? params.options.shouldRetry(retryParams)
        : isTransientProviderOperationError(params.error, params.message);
}
export async function executeProviderOperationWithRetry(params) {
    const retryConfig = providerOperationRetryConfig(params.stage, params.retry);
    const resolvedRetryOptions = resolveTransientProviderRetryOptions(retryConfig);
    const retrySignal = params.signal && resolvedRetryOptions?.signal
        ? AbortSignal.any([params.signal, resolvedRetryOptions.signal])
        : (params.signal ?? resolvedRetryOptions?.signal);
    const retryOptions = resolvedRetryOptions
        ? { ...resolvedRetryOptions, ...(retrySignal ? { signal: retrySignal } : {}) }
        : undefined;
    const maxAttempts = resolveTransientProviderAttempts(retryOptions);
    let lastError;
    for (let attemptNumber = 1; attemptNumber <= maxAttempts; attemptNumber += 1) {
        retrySignal?.throwIfAborted();
        try {
            return await params.operation();
        }
        catch (error) {
            retrySignal?.throwIfAborted();
            lastError = error;
            const message = formatErrorMessage(error);
            if (!retryOptions ||
                !shouldRetrySameKeyProviderOperation({
                    options: retryOptions,
                    error,
                    message,
                    provider: params.provider,
                    apiKeyIndex: 0,
                    attemptNumber,
                    maxAttempts,
                    stage: params.stage,
                })) {
                throw error;
            }
            const delayMs = resolveTransientProviderDelayMs(retryOptions, attemptNumber);
            const sleep = retryOptions.sleep ?? sleepWithAbort;
            await sleep(delayMs, retryOptions.signal);
        }
    }
    throw lastError;
}
