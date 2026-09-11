// Memory Host SDK module implements read retry behavior.
import { retryAsync } from "@openclaw/retry";
// Retry helper for transient filesystem reads observed on memory stores.
const TRANSIENT_MEMORY_READ_ERRNO = -11;
const TRANSIENT_MEMORY_READ_CODES = new Set(["EAGAIN", "EWOULDBLOCK", "EDEADLK"]);
const TRANSIENT_MEMORY_READ_MESSAGE = /Unknown system error -11\b/i;
/** Extract errno from Node filesystem-style errors. */
function getErrno(error) {
    return typeof error?.errno === "number"
        ? error.errno
        : undefined;
}
/** Extract code from Node filesystem-style errors. */
function getCode(error) {
    return typeof error?.code === "string"
        ? error.code
        : undefined;
}
/** Return true for transient memory read failures that should be retried. */
export function isTransientMemoryReadError(error) {
    const code = getCode(error);
    if (code && TRANSIENT_MEMORY_READ_CODES.has(code)) {
        return true;
    }
    const errno = getErrno(error);
    if (errno === TRANSIENT_MEMORY_READ_ERRNO) {
        return true;
    }
    return error instanceof Error && TRANSIENT_MEMORY_READ_MESSAGE.test(error.message);
}
/** Retry a memory read with the narrow transient error predicate. */
export async function retryTransientMemoryRead(read, label = "memory read") {
    return await retryAsync(read, {
        attempts: 3,
        minDelayMs: 25,
        maxDelayMs: 50,
        label,
        shouldRetry: (error) => isTransientMemoryReadError(error),
    });
}
