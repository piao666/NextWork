// Centralizes fetch access, timeout relay, and response parsing helpers.
import { bindAbortRelay } from "../utils/fetch-timeout.js";
import { normalizeRequestInitHeadersForFetch } from "./fetch-headers.js";
// Mark wrapped fetch functions so repeated resolver calls preserve identity and
// avoid stacking abort relays around the same implementation.
const wrapFetchWithAbortSignalMarker = Symbol.for("openclaw.fetch.abort-signal-wrapped");
function withDuplex(init, input) {
    const hasInitBody = init?.body != null;
    const hasRequestBody = !hasInitBody &&
        typeof Request !== "undefined" &&
        input instanceof Request &&
        input.body != null;
    if (!hasInitBody && !hasRequestBody) {
        return init;
    }
    if (init && "duplex" in init) {
        return init;
    }
    // Node requires `duplex: "half"` for streaming request bodies; browsers ignore it.
    return init
        ? { ...init, duplex: "half" }
        : { duplex: "half" };
}
/**
 * Wraps fetch so Node-compatible duplex bodies, normalized headers, and foreign
 * AbortSignal implementations work against runtimes expecting native signals.
 */
export function wrapFetchWithAbortSignal(fetchImpl) {
    if (fetchImpl[wrapFetchWithAbortSignalMarker]) {
        return fetchImpl;
    }
    const wrapped = ((input, init) => {
        const patchedInit = normalizeRequestInitHeadersForFetch(withDuplex(init, input));
        const signal = patchedInit?.signal;
        if (!signal) {
            return fetchImpl(input, patchedInit);
        }
        if (typeof AbortSignal !== "undefined" && signal instanceof AbortSignal) {
            return fetchImpl(input, patchedInit);
        }
        if (typeof AbortController === "undefined") {
            return fetchImpl(input, patchedInit);
        }
        if (typeof signal.addEventListener !== "function") {
            return fetchImpl(input, patchedInit);
        }
        const controller = new AbortController();
        const onAbort = bindAbortRelay(controller);
        let listenerAttached = false;
        if (signal.aborted) {
            controller.abort();
        }
        else {
            signal.addEventListener("abort", onAbort, { once: true });
            listenerAttached = true;
        }
        const cleanup = () => {
            if (!listenerAttached || typeof signal.removeEventListener !== "function") {
                return;
            }
            listenerAttached = false;
            try {
                signal.removeEventListener("abort", onAbort);
            }
            catch {
                // Foreign/custom AbortSignal implementations may throw here.
                // Never let cleanup mask the original fetch result/error.
            }
        };
        try {
            const response = fetchImpl(input, { ...patchedInit, signal: controller.signal });
            return response.finally(cleanup);
        }
        catch (error) {
            cleanup();
            throw error;
        }
    });
    const wrappedFetch = Object.assign(wrapped, fetchImpl);
    const fetchWithPreconnect = fetchImpl;
    wrappedFetch.preconnect =
        typeof fetchWithPreconnect.preconnect === "function"
            ? fetchWithPreconnect.preconnect.bind(fetchWithPreconnect)
            : () => { };
    Object.defineProperty(wrappedFetch, wrapFetchWithAbortSignalMarker, {
        value: true,
        enumerable: false,
        configurable: false,
        writable: false,
    });
    return wrappedFetch;
}
/** Resolves an optional fetch implementation, wrapping it when fetch is available. */
export function resolveFetch(fetchImpl) {
    const resolved = fetchImpl ?? globalThis.fetch;
    if (!resolved) {
        return undefined;
    }
    return wrapFetchWithAbortSignal(resolved);
}
