/**
 * Shared web tool cache, timeout, and response helpers.
 *
 * Keeps web_fetch and web_search providers aligned on bounded IO and cache semantics.
 */
import { decodeTextPrefix } from "@openclaw/normalization-core";
import { asDateTimestampMs, MAX_TIMER_TIMEOUT_SECONDS, resolveExpiresAtMsFromDurationMs, } from "@openclaw/normalization-core/number-coercion";
import { pruneMapToMaxSize } from "../../infra/map-size.js";
export const DEFAULT_TIMEOUT_SECONDS = 30;
export const DEFAULT_CACHE_TTL_MINUTES = 15;
const DEFAULT_CACHE_MAX_ENTRIES = 100;
export function resolveTimeoutSeconds(value, fallback) {
    const parsed = typeof value === "number" && Number.isFinite(value) ? value : fallback;
    return Math.min(MAX_TIMER_TIMEOUT_SECONDS, Math.max(1, Math.floor(parsed)));
}
export function resolvePositiveTimeoutSeconds(value, fallback) {
    const parsed = typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
    return Math.min(MAX_TIMER_TIMEOUT_SECONDS, Math.max(1, Math.floor(parsed)));
}
export function resolveCacheTtlMs(value, fallbackMinutes) {
    const minutes = typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : fallbackMinutes;
    return Math.round(minutes * 60000);
}
export function normalizeCacheKey(value) {
    // Request paths and query values can be case-sensitive; only surrounding
    // whitespace is non-semantic when callers compose cache keys.
    return value.trim();
}
export function readCache(cache, key, ttlMs = Infinity) {
    const entry = cache.get(key);
    if (!entry || ttlMs <= 0) {
        return null;
    }
    const now = asDateTimestampMs(Date.now());
    if (now === undefined || now >= entry.expiresAt) {
        cache.delete(key);
        return null;
    }
    // A caller can shorten reuse without evicting an entry still valid for others.
    return now - entry.insertedAt < ttlMs ? { value: entry.value, cached: true } : null;
}
export function writeCache(cache, key, value, ttlMs) {
    if (ttlMs <= 0) {
        return;
    }
    const now = Date.now();
    const expiresAt = resolveExpiresAtMsFromDurationMs(ttlMs, { nowMs: now });
    if (expiresAt === undefined) {
        return;
    }
    pruneMapToMaxSize(cache, DEFAULT_CACHE_MAX_ENTRIES - 1);
    cache.set(key, {
        value,
        expiresAt,
        insertedAt: now,
    });
}
const RESPONSE_CHARSET_SCAN_BYTES = 4096;
const latin1Decoder = new TextDecoder("latin1");
function normalizeCharset(value) {
    const normalized = value?.trim().replace(/^["']|["']$/g, "") ?? "";
    return normalized && normalized.length <= 64 && /^[A-Za-z0-9._:-]+$/.test(normalized)
        ? normalized
        : undefined;
}
function readCharsetParam(value) {
    const match = /(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(value ?? "");
    return normalizeCharset(match?.[1] ?? match?.[2] ?? match?.[3]);
}
function readAttribute(tag, name) {
    const target = name.toLowerCase();
    for (const match of tag.matchAll(/([A-Za-z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
        if (match[1]?.toLowerCase() === target) {
            return match[2] ?? match[3] ?? match[4] ?? "";
        }
    }
    return undefined;
}
function shouldSniffDocumentCharset(contentType) {
    const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    if (!mediaType) {
        return true;
    }
    return (mediaType === "text/html" ||
        mediaType === "application/xhtml+xml" ||
        mediaType === "text/xml" ||
        mediaType === "application/xml" ||
        mediaType.endsWith("+xml"));
}
function sniffCharset(contentType, bytes) {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return "utf-8";
    }
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
        return "utf-16le";
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
        return "utf-16be";
    }
    const declaredCharset = readCharsetParam(contentType);
    if (declaredCharset || !shouldSniffDocumentCharset(contentType)) {
        return declaredCharset;
    }
    const head = latin1Decoder.decode(bytes.subarray(0, Math.min(bytes.byteLength, RESPONSE_CHARSET_SCAN_BYTES)));
    const xmlEncoding = /<\?xml\s+[^>]*\bencoding\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(head);
    if (xmlEncoding) {
        return normalizeCharset(xmlEncoding[1] ?? xmlEncoding[2]);
    }
    for (const match of head.matchAll(/<meta\b[^>]*>/gi)) {
        const tag = match[0];
        const charset = normalizeCharset(readAttribute(tag, "charset"));
        if (charset) {
            return charset;
        }
        if (/^content-type$/i.test(readAttribute(tag, "http-equiv") ?? "")) {
            const contentCharset = readCharsetParam(readAttribute(tag, "content"));
            if (contentCharset) {
                return contentCharset;
            }
        }
    }
    return undefined;
}
function concatBytes(parts, totalBytes) {
    if (parts.length === 1 && parts[0]?.byteLength === totalBytes) {
        return parts[0];
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const part of parts) {
        bytes.set(part, offset);
        offset += part.byteLength;
    }
    return bytes;
}
function responseContentType(res) {
    const headers = res.headers;
    return typeof headers?.get === "function" ? headers.get("content-type") : null;
}
function decodeResponseBytes(res, bytes, truncated = false) {
    const contentType = responseContentType(res);
    const charset = sniffCharset(contentType, bytes);
    try {
        return decodeTextPrefix(bytes, { encoding: charset ?? "utf-8", truncated });
    }
    catch {
        return decodeTextPrefix(bytes, { encoding: "utf-8", truncated });
    }
}
export async function readResponseText(res, options) {
    const maxBytesRaw = options?.maxBytes;
    const maxBytes = typeof maxBytesRaw === "number" && Number.isFinite(maxBytesRaw) && maxBytesRaw > 0
        ? Math.floor(maxBytesRaw)
        : undefined;
    const body = res.body;
    if (maxBytes &&
        body &&
        typeof body === "object" &&
        "getReader" in body &&
        typeof body.getReader === "function") {
        const reader = body.getReader();
        let bytesRead = 0;
        let truncated = false;
        const parts = [];
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) {
                    break;
                }
                if (!value || value.byteLength === 0) {
                    continue;
                }
                let chunk = value;
                if (bytesRead + chunk.byteLength > maxBytes) {
                    const remaining = Math.max(0, maxBytes - bytesRead);
                    if (remaining <= 0) {
                        truncated = true;
                        break;
                    }
                    chunk = chunk.subarray(0, remaining);
                    truncated = true;
                }
                bytesRead += chunk.byteLength;
                parts.push(chunk);
                if (truncated) {
                    break;
                }
                if (bytesRead >= maxBytes) {
                    // Reached the byte cap. A body that is exactly maxBytes bytes is
                    // complete only once EOF confirms it. Keep the conservative result
                    // if that confirming read fails or the body continues.
                    truncated = true;
                    while (true) {
                        const { done: atEnd, value: extra } = await reader.read();
                        if (atEnd) {
                            truncated = false;
                            break;
                        }
                        if (extra && extra.byteLength > 0) {
                            truncated = true;
                            break;
                        }
                    }
                    break;
                }
            }
        }
        catch {
            // Stream errors mean the accumulated bytes are only a partial body.
            truncated = true;
        }
        finally {
            if (truncated) {
                // Some mocked or non-compliant streams never settle cancel(); do not
                // let cleanup turn a bounded read into a hung fetch.
                void reader.cancel().catch(() => undefined);
            }
            try {
                reader.releaseLock();
            }
            catch {
                // The read/cancel path already produced the best-effort body result;
                // lock-release failures must not replace that outcome.
            }
        }
        const bytes = concatBytes(parts, bytesRead);
        return { text: decodeResponseBytes(res, bytes, truncated), truncated, bytesRead };
    }
    if (maxBytes) {
        if (res instanceof Response && res.body === null) {
            return { text: "", truncated: false, bytesRead: 0 };
        }
        // Whole-body fallbacks allocate before returning, so they cannot honor a byte cap.
        // Fail closed instead of making maxBytes a returned-text limit only.
        return { text: "", truncated: true, bytesRead: 0 };
    }
    const readBytes = res.arrayBuffer;
    if (typeof readBytes === "function") {
        try {
            const bytes = new Uint8Array(await readBytes.call(res));
            return {
                text: decodeResponseBytes(res, bytes),
                truncated: false,
                bytesRead: bytes.byteLength,
            };
        }
        catch {
            // Fall back to text() for lightweight Response-like mocks that do not expose bytes.
        }
    }
    try {
        const text = await res.text();
        const bytes = new TextEncoder().encode(text);
        return { text, truncated: false, bytesRead: bytes.byteLength };
    }
    catch {
        return { text: "", truncated: false, bytesRead: 0 };
    }
}
