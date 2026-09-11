// Keep attempt history off the thrown object so retryAsync preserves the
// terminal error's identity and shape for existing callers.
const retryAttemptErrors = new WeakMap();
export function recordRetryAttemptErrors(error, attemptErrors) {
    retryAttemptErrors.set(error, [...attemptErrors]);
}
export function getRetryAttemptErrors(err) {
    return err !== null && (typeof err === "object" || typeof err === "function")
        ? retryAttemptErrors.get(err)
        : undefined;
}
