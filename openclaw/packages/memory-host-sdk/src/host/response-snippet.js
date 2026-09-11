// Memory Host SDK module implements response snippet behavior.
import { decodeTextPrefix } from "@openclaw/normalization-core";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
const DEFAULT_ERROR_BODY_MAX_BYTES = 8 * 1024;
const DEFAULT_ERROR_BODY_MAX_CHARS = 1000;
const DEFAULT_JSON_BODY_MAX_BYTES = 64 * 1024 * 1024;
const TRUNCATED_SUFFIX = "... [truncated]";
/** Read a small collapsed text snippet from a response body. */
export async function readMemoryHostResponseTextSnippet(res, options = {}) {
    const maxBytes = options.maxBytes ?? DEFAULT_ERROR_BODY_MAX_BYTES;
    const maxChars = options.maxChars ?? DEFAULT_ERROR_BODY_MAX_CHARS;
    const prefix = await readResponsePrefix(res, maxBytes, options.signal);
    if (prefix.length === 0) {
        return "";
    }
    const text = decodeTextPrefix(joinChunks(prefix.bytes, prefix.length), {
        truncated: prefix.truncated,
    });
    const collapsed = text.replace(/\s+/g, " ").trim();
    if (!collapsed) {
        return "";
    }
    if (prefix.truncated || collapsed.length > maxChars) {
        return `${truncateUtf16Safe(collapsed, maxChars)}${TRUNCATED_SUFFIX}`;
    }
    return collapsed;
}
/** Read and parse JSON while enforcing a hard byte limit. */
export async function readResponseJsonWithLimit(res, options) {
    const maxBytes = options.maxBytes ?? DEFAULT_JSON_BODY_MAX_BYTES;
    const contentLength = parseContentLength(res.headers.get("content-length"), options.errorPrefix);
    if (typeof contentLength === "number" && contentLength > maxBytes) {
        await cancelResponseBody(res);
        throw responseTooLarge(options.errorPrefix, contentLength, maxBytes);
    }
    const text = await readResponseTextWithLimit(res, maxBytes, options.errorPrefix, options.signal);
    try {
        return JSON.parse(text);
    }
    catch (cause) {
        throw new Error(`${options.errorPrefix}: malformed JSON response`, { cause });
    }
}
function toAbortError(signal, fallbackMessage) {
    return signal.reason instanceof Error ? signal.reason : new Error(fallbackMessage);
}
async function readChunkWithAbort(reader, signal, fallbackMessage) {
    if (!signal) {
        return await reader.read();
    }
    if (signal.aborted) {
        void reader.cancel().catch(() => undefined);
        throw toAbortError(signal, fallbackMessage);
    }
    let removeAbortListener;
    const abortPromise = new Promise((_resolve, reject) => {
        const onAbort = () => {
            void reader.cancel().catch(() => undefined);
            reject(toAbortError(signal, fallbackMessage));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        removeAbortListener = () => signal.removeEventListener("abort", onAbort);
    });
    try {
        return await Promise.race([reader.read(), abortPromise]);
    }
    finally {
        removeAbortListener?.();
    }
}
async function readResponsePrefix(res, maxBytes, signal) {
    const body = res.body;
    if (!body || typeof body.getReader !== "function") {
        return { bytes: [], length: 0, truncated: false };
    }
    const reader = body.getReader();
    const chunks = [];
    let length = 0;
    let truncated = false;
    try {
        while (true) {
            const { done, value } = await readChunkWithAbort(reader, signal, "Response snippet body read aborted");
            if (done) {
                break;
            }
            if (!value?.length) {
                continue;
            }
            const remaining = maxBytes - length;
            if (value.length >= remaining) {
                // Keep only the configured prefix and cancel the body so callers do not
                // accidentally buffer large provider error responses.
                if (remaining > 0) {
                    chunks.push(value.subarray(0, remaining));
                    length += remaining;
                }
                truncated = true;
                // A capture tee can retain cancellation until the request owner releases.
                void reader.cancel().catch(() => undefined);
                break;
            }
            chunks.push(value);
            length += value.length;
        }
    }
    finally {
        try {
            reader.releaseLock();
        }
        catch { }
    }
    return { bytes: chunks, length, truncated };
}
async function readResponseTextWithLimit(res, maxBytes, errorPrefix, signal) {
    const body = res.body;
    if (!body || typeof body.getReader !== "function") {
        return "";
    }
    const reader = body.getReader();
    const chunks = [];
    let length = 0;
    try {
        while (true) {
            const { done, value } = await readChunkWithAbort(reader, signal, `${errorPrefix}: response body read aborted`);
            if (done) {
                break;
            }
            if (!value?.length) {
                continue;
            }
            const nextLength = length + value.length;
            if (nextLength > maxBytes) {
                void reader.cancel().catch(() => undefined);
                throw responseTooLarge(errorPrefix, nextLength, maxBytes);
            }
            chunks.push(value);
            length = nextLength;
        }
    }
    finally {
        try {
            reader.releaseLock();
        }
        catch { }
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(joinChunks(chunks, length));
}
async function cancelResponseBody(res) {
    const body = res.body;
    if (!body || typeof body.cancel !== "function") {
        return;
    }
    void body.cancel().catch(() => undefined);
}
function parseContentLength(raw, errorPrefix) {
    const trimmed = raw?.trim();
    if (!trimmed) {
        return undefined;
    }
    if (!/^\d+$/.test(trimmed)) {
        throw new Error(`${errorPrefix}: invalid content-length header: ${raw}`);
    }
    const value = Number(trimmed);
    if (!Number.isSafeInteger(value)) {
        throw new Error(`${errorPrefix}: invalid content-length header: ${raw}`);
    }
    return value;
}
function responseTooLarge(errorPrefix, size, maxBytes) {
    return new Error(responseTooLargeMessage(errorPrefix, size, maxBytes));
}
function responseTooLargeMessage(errorPrefix, size, maxBytes) {
    return `${errorPrefix}: response body too large: ${size} bytes (limit: ${maxBytes} bytes)`;
}
function joinChunks(chunks, length) {
    if (chunks.length === 1 && chunks[0]?.length === length) {
        return chunks[0];
    }
    const joined = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.length;
    }
    return joined;
}
