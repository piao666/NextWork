export function createAbortError(message, options) {
    const error = new Error(message, options);
    error.name = "AbortError";
    return error;
}
export function isAbortError(error) {
    if (!error || typeof error !== "object") {
        return false;
    }
    const name = "name" in error ? String(error.name) : "";
    if (name === "AbortError") {
        return true;
    }
    const message = "message" in error && typeof error.message === "string" ? error.message : "";
    return message === "This operation was aborted";
}
export function racePromiseWithAbortSignal(promise, signal) {
    if (!signal) {
        return promise;
    }
    const abortError = () => createAbortError("Operation aborted", { cause: signal.reason });
    if (signal.aborted) {
        return Promise.reject(abortError());
    }
    let onAbort;
    const aborted = new Promise((_, reject) => {
        onAbort = () => reject(abortError());
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) {
            onAbort();
        }
    });
    return Promise.race([promise, aborted]).finally(() => {
        signal.removeEventListener("abort", onAbort);
    });
}
/** Resolves when the signal aborts, or immediately when no wait is needed. */
export async function waitForAbortSignal(signal) {
    if (!signal || signal.aborted) {
        return;
    }
    await new Promise((resolve) => {
        const onAbort = () => {
            // Remove explicitly even with `{ once: true }`; tests use foreign
            // AbortSignal-like objects, and cleanup must stay deterministic there.
            signal.removeEventListener("abort", onAbort);
            resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
    });
}
