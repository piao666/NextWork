// Control UI static-response policy: MIME types, caching, encoding, and pinned-file reads.
import fs from "node:fs";
import path from "node:path";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { getOrCreatePromise } from "../shared/lazy-promise.js";
import { respondPlainText } from "./control-ui-http-utils.js";
const CONTROL_UI_IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const CONTROL_UI_HTML_COMPRESSION_CACHE_MAX_ENTRIES = 4;
const CONTROL_UI_COMPRESSIBLE_EXTENSIONS = new Set([
    ".css",
    ".html",
    ".js",
    ".json",
    ".svg",
    ".txt",
    ".wasm",
    ".webmanifest",
]);
const CONTROL_UI_PRECOMPRESSED_ASSET_EXTENSIONS = new Set([".br", ".gz"]);
/**
 * Missing files with these extensions return 404 instead of the SPA index.
 * `.html` stays excluded because client-side routes may use that suffix.
 */
const CONTROL_UI_STATIC_ASSET_EXTENSIONS = new Set([
    ".js",
    ".css",
    ".json",
    ".map",
    ".svg",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".ico",
    ".txt",
    ".wasm",
    ".webmanifest",
    ".woff2",
]);
export function isControlUiStaticAssetExtension(extension) {
    return CONTROL_UI_STATIC_ASSET_EXTENSIONS.has(extension);
}
function isControlUiCompressibleExtension(extension) {
    return CONTROL_UI_COMPRESSIBLE_EXTENSIONS.has(extension);
}
export function isControlUiPrecompressedAssetExtension(extension) {
    return CONTROL_UI_PRECOMPRESSED_ASSET_EXTENSIONS.has(extension);
}
const CONTROL_UI_DYNAMIC_ENCODINGS = new Set(["br", "gzip"]);
const CONTROL_UI_QVALUE_PATTERN = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;
const controlUiHtmlCompressionCache = new Map();
function contentTypeForExtension(ext) {
    switch (ext) {
        case ".html":
            return "text/html; charset=utf-8";
        case ".js":
            return "application/javascript; charset=utf-8";
        case ".css":
            return "text/css; charset=utf-8";
        case ".json":
        case ".map":
            return "application/json; charset=utf-8";
        case ".svg":
            return "image/svg+xml";
        case ".png":
            return "image/png";
        case ".jpg":
        case ".jpeg":
            return "image/jpeg";
        case ".gif":
            return "image/gif";
        case ".webp":
            return "image/webp";
        case ".ico":
            return "image/x-icon";
        case ".txt":
            return "text/plain; charset=utf-8";
        case ".wasm":
            return "application/wasm";
        case ".webmanifest":
            return "application/manifest+json; charset=utf-8";
        case ".woff2":
            return "font/woff2";
        default:
            return "application/octet-stream";
    }
}
function normalizedAcceptEncoding(req) {
    const value = req.headers?.["accept-encoding"];
    return Array.isArray(value) ? value.join(",") : (value ?? "");
}
function resolveControlUiContentEncoding(req, availableEncodings) {
    const qualities = new Map();
    for (const entry of normalizedAcceptEncoding(req).split(",")) {
        const [rawName, ...rawParams] = entry.split(";");
        const name = rawName?.trim().toLowerCase();
        if (!name) {
            continue;
        }
        const qualityParam = rawParams.find((param) => param.trim().toLowerCase().startsWith("q="));
        const qualityText = qualityParam?.trim().slice(2);
        const parsedQuality = qualityText === undefined
            ? 1
            : CONTROL_UI_QVALUE_PATTERN.test(qualityText)
                ? Number(qualityText)
                : Number.NaN;
        const quality = Number.isFinite(parsedQuality) && parsedQuality >= 0 && parsedQuality <= 1
            ? parsedQuality
            : 0;
        qualities.set(name, Math.max(qualities.get(name) ?? 0, quality));
    }
    const hasAcceptEncoding = normalizedAcceptEncoding(req).trim().length > 0;
    if (!hasAcceptEncoding) {
        return "identity";
    }
    const wildcardQuality = qualities.get("*");
    const qualityFor = (name) => qualities.has(name) ? (qualities.get(name) ?? 0) : (wildcardQuality ?? 0);
    // RFC 9110 keeps identity acceptable unless identity or a rejecting wildcard
    // explicitly disables it. This distinction is required to return 406 rather
    // than silently violate identity;q=0.
    const identityQuality = qualities.has("identity")
        ? (qualities.get("identity") ?? 0)
        : wildcardQuality === 0
            ? 0
            : 1;
    const candidates = [{ encoding: "identity", quality: identityQuality, rank: 0 }];
    if (availableEncodings.has("gzip")) {
        candidates.push({ encoding: "gzip", quality: qualityFor("gzip"), rank: 1 });
    }
    if (availableEncodings.has("br")) {
        candidates.push({ encoding: "br", quality: qualityFor("br"), rank: 2 });
    }
    const selected = candidates
        .filter((candidate) => candidate.quality > 0)
        .toSorted((left, right) => right.quality - left.quality || right.rank - left.rank)[0];
    return selected?.encoding ?? "not-acceptable";
}
export function resolveControlUiHtmlEncoding(req) {
    return resolveControlUiContentEncoding(req, CONTROL_UI_DYNAMIC_ENCODINGS);
}
export function resolveOpenedControlUiRepresentation(params) {
    const { req, sourceFile, precompressed, openPrecompressedFile } = params;
    const extension = path.extname(sourceFile.path).toLowerCase();
    const availableEncodings = precompressed && isControlUiCompressibleExtension(extension)
        ? new Set(CONTROL_UI_DYNAMIC_ENCODINGS)
        : new Set();
    for (;;) {
        const selected = resolveControlUiContentEncoding(req, availableEncodings);
        if (selected === "not-acceptable") {
            fs.closeSync(sourceFile.fd);
            return null;
        }
        if (selected === "identity") {
            return { bodyFile: sourceFile, contentPath: sourceFile.path };
        }
        const suffix = selected === "br" ? ".br" : ".gz";
        let compressedFile;
        try {
            compressedFile = openPrecompressedFile(`${sourceFile.path}${suffix}`);
        }
        catch (error) {
            fs.closeSync(sourceFile.fd);
            throw error;
        }
        if (compressedFile) {
            fs.closeSync(sourceFile.fd);
            return { bodyFile: compressedFile, contentPath: sourceFile.path, encoding: selected };
        }
        // Generated builds have both variants, but a stale or partial local build
        // can miss one. Retry the remaining representation before identity/406.
        availableEncodings.delete(selected);
    }
}
function setControlUiEncodingHeaders(res, extension, encoding) {
    res.setHeader("Vary", "Accept-Encoding");
    if (!CONTROL_UI_COMPRESSIBLE_EXTENSIONS.has(extension)) {
        return;
    }
    if (encoding !== "identity") {
        res.setHeader("Content-Encoding", encoding);
    }
}
function setControlUiFileHeaders(res, filePath, options) {
    const extension = path.extname(filePath).toLowerCase();
    res.setHeader("Content-Type", contentTypeForExtension(extension));
    res.setHeader("Cache-Control", options?.immutable ? CONTROL_UI_IMMUTABLE_CACHE_CONTROL : "no-cache");
    if (options?.lastModifiedMs !== undefined) {
        res.setHeader("Last-Modified", new Date(options.lastModifiedMs).toUTCString());
    }
    setControlUiEncodingHeaders(res, extension, options?.encoding ?? "identity");
}
/**
 * `no-cache` responses without a validator force a full re-download on every
 * revisit; fonts and theme CSS are the heavy unhashed assets that hit this.
 * HTTP-dates carry whole-second precision, so compare on floored seconds.
 */
export function isControlUiFileUnmodified(req, lastModifiedMs) {
    if (req.method !== "GET" && req.method !== "HEAD") {
        return false;
    }
    const header = req.headers?.["if-modified-since"];
    const since = typeof header === "string" ? Date.parse(header) : Number.NaN;
    return Number.isFinite(since) && Math.floor(lastModifiedMs / 1000) * 1000 <= since;
}
export function respondControlUiNotModified(res, options) {
    res.statusCode = 304;
    // A 304 repeats the caching headers of the 200 it stands in for so caches
    // refresh their freshness metadata alongside the validator.
    res.setHeader("Cache-Control", options.immutable ? CONTROL_UI_IMMUTABLE_CACHE_CONTROL : "no-cache");
    res.setHeader("Last-Modified", new Date(options.lastModifiedMs).toUTCString());
    res.setHeader("Vary", "Accept-Encoding");
    res.end();
}
export function respondHeadForControlUiFile(res, filePath, options) {
    res.statusCode = 200;
    setControlUiFileHeaders(res, filePath, options);
    if (options?.contentLength !== undefined) {
        res.setHeader("Content-Length", String(options.contentLength));
    }
    res.end();
}
function compressControlUiBody(body, encoding) {
    return new Promise((resolve, reject) => {
        const callback = (error, compressed) => {
            if (error) {
                reject(error);
                return;
            }
            resolve(compressed);
        };
        if (encoding === "br") {
            brotliCompress(body, {
                params: {
                    [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
                },
            }, callback);
            return;
        }
        gzip(body, { level: 6 }, callback);
    });
}
export async function serveControlUiAsset(res, filePath, body, options) {
    setControlUiFileHeaders(res, filePath, options);
    res.end(body);
}
function cachedCompressedControlUiHtml(body, encoding) {
    const key = `${encoding}\0${body}`;
    const cached = controlUiHtmlCompressionCache.get(key);
    if (cached) {
        controlUiHtmlCompressionCache.delete(key);
        controlUiHtmlCompressionCache.set(key, cached);
        return cached;
    }
    // Index HTML is process-stable for a configured root. Keep its few rewritten
    // variants single-flight and bounded so unauthenticated requests cannot fan
    // out zlib work; large hashed assets use build-time sidecars instead.
    const compression = getOrCreatePromise(controlUiHtmlCompressionCache, key, () => compressControlUiBody(Buffer.from(body), encoding), { cacheRejections: false });
    pruneMapToMaxSize(controlUiHtmlCompressionCache, CONTROL_UI_HTML_COMPRESSION_CACHE_MAX_ENTRIES);
    return compression;
}
export function respondControlUiNotAcceptable(res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Vary", "Accept-Encoding");
    respondPlainText(res, 406, "Not Acceptable");
}
export async function sendControlUiHtmlBody(req, res, body) {
    const encoding = resolveControlUiHtmlEncoding(req);
    if (encoding === "not-acceptable") {
        respondControlUiNotAcceptable(res);
        return;
    }
    setControlUiEncodingHeaders(res, ".html", encoding);
    res.end(encoding === "identity" ? body : await cachedCompressedControlUiHtml(body, encoding));
}
function readOpenedFile(fd) {
    return new Promise((resolve, reject) => {
        fs.readFile(fd, (error, data) => {
            if (error) {
                reject(error);
                return;
            }
            resolve(data);
        });
    });
}
// Compression can wait in zlib's worker queue, so release the pinned file as
// soon as its bytes are loaded instead of retaining descriptors per request.
export async function readAndCloseControlUiFile(fd) {
    try {
        return await readOpenedFile(fd);
    }
    finally {
        fs.closeSync(fd);
    }
}
export async function readAndCloseControlUiFileText(fd) {
    return (await readAndCloseControlUiFile(fd)).toString("utf8");
}
