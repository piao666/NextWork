/** Shared bounded pagination for MCP list operations. */
import { clampPositiveTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
import { boundedJsonUtf8Bytes } from "../infra/json-utf8-bytes.js";
function positiveInteger(value, label) {
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`${label} must be a positive safe integer`);
    }
    return value;
}
function abortError(signal, label) {
    return signal.reason instanceof Error ? signal.reason : new Error(`${label} aborted`);
}
export async function collectMcpPaginatedItems(params) {
    const timeoutMs = clampPositiveTimerTimeoutMs(params.timeoutMs);
    if (timeoutMs === undefined) {
        throw new Error(`${params.label} requires a positive timeout`);
    }
    const maxPages = positiveInteger(params.maxPages, `${params.label} maxPages`);
    const maxItems = positiveInteger(params.maxItems, `${params.label} maxItems`);
    const maxBytes = positiveInteger(params.maxBytes, `${params.label} maxBytes`);
    const deadlineController = new AbortController();
    const signal = params.signal
        ? AbortSignal.any([params.signal, deadlineController.signal])
        : deadlineController.signal;
    if (signal.aborted) {
        throw abortError(signal, params.label);
    }
    const deadlineAtMs = Date.now() + timeoutMs;
    const timeoutError = new Error(`${params.label} timed out after ${timeoutMs}ms`);
    const deadlineTimer = setTimeout(() => deadlineController.abort(timeoutError), timeoutMs);
    deadlineTimer.unref?.();
    const assertActive = () => {
        if (signal.aborted) {
            throw abortError(signal, params.label);
        }
        if (Date.now() >= deadlineAtMs) {
            deadlineController.abort(timeoutError);
            throw timeoutError;
        }
    };
    let onAbort;
    const aborted = new Promise((_resolve, reject) => {
        onAbort = () => reject(abortError(signal, params.label));
        signal.addEventListener("abort", onAbort, { once: true });
    });
    const items = [];
    const seenCursors = new Set();
    let collectedBytes = 0;
    let cursor;
    try {
        for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
            assertActive();
            const page = await Promise.race([
                params.loadPage({ cursor, requestTimeoutMs: timeoutMs, signal }),
                aborted,
            ]);
            assertActive();
            const measured = boundedJsonUtf8Bytes(page.serializedValue ?? { items: page.items, nextCursor: page.nextCursor }, maxBytes - collectedBytes);
            if (!measured.complete || collectedBytes + measured.bytes > maxBytes) {
                throw new Error(`${params.label} exceeded ${maxBytes} bytes`);
            }
            collectedBytes += measured.bytes;
            for (const item of page.items) {
                const mapped = params.mapItem ? params.mapItem(item) : item;
                if (mapped === undefined) {
                    continue;
                }
                if (items.length >= maxItems) {
                    throw new Error(`${params.label} exceeded ${maxItems} ${params.itemLabel}`);
                }
                items.push(mapped);
            }
            // Synchronous page projection can consume the deadline or abort its caller.
            // Never accept either a terminal page or its continuation after ownership ends.
            const nextCursor = page.nextCursor;
            assertActive();
            if (nextCursor === undefined) {
                return items;
            }
            if (seenCursors.has(nextCursor)) {
                throw new Error(`${params.label} returned a repeated pagination cursor`);
            }
            seenCursors.add(nextCursor);
            cursor = nextCursor;
        }
        throw new Error(`${params.label} exceeded ${maxPages} pages`);
    }
    finally {
        clearTimeout(deadlineTimer);
        if (onAbort) {
            signal.removeEventListener("abort", onAbort);
        }
    }
}
