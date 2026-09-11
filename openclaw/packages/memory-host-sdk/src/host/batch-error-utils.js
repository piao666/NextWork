// Memory Host SDK helper module supports batch error utils behavior.
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { formatErrorMessage } from "./error-utils.js";
// Extracts provider batch error text from output and unavailable error files.
const BATCH_ERROR_DETAIL_MAX_CHARS = 500;
const BATCH_ERROR_DETAIL_TRUNCATED_SUFFIX = "... [truncated]";
const EMBEDDING_BATCH_UNAVAILABLE_CODE = "embedding_batch_unavailable";
/** Signals that a provider cannot run the configured embedding batch operation. */
export class EmbeddingBatchUnavailableError extends Error {
    code = EMBEDDING_BATCH_UNAVAILABLE_CODE;
    constructor(message, options) {
        super(message, options);
        this.name = "EmbeddingBatchUnavailableError";
    }
}
export function isEmbeddingBatchUnavailableError(error) {
    if (!error || typeof error !== "object") {
        return false;
    }
    try {
        return error.code === EMBEDDING_BATCH_UNAVAILABLE_CODE;
    }
    catch {
        return false;
    }
}
/** Pull a nested response error message without assuming a fixed provider body shape. */
function getResponseErrorMessage(line) {
    const body = line?.response?.body;
    if (typeof body === "string") {
        return body || line?.response?.message || undefined;
    }
    if (!body || typeof body !== "object") {
        return line?.response?.message || undefined;
    }
    return body.error?.message || line?.response?.message || undefined;
}
/** Return the first useful error message from batch output lines. */
export function extractBatchErrorMessage(lines) {
    const first = lines.find((line) => line.error?.message || getResponseErrorMessage(line));
    return first?.error?.message || getResponseErrorMessage(first);
}
/** Redact and bound provider-controlled batch diagnostics before logging them. */
export function formatBatchErrorDetail(detail) {
    if (!detail) {
        return undefined;
    }
    const formatted = formatErrorMessage(detail);
    if (formatted.length <= BATCH_ERROR_DETAIL_MAX_CHARS) {
        return formatted;
    }
    const prefixLength = BATCH_ERROR_DETAIL_MAX_CHARS - BATCH_ERROR_DETAIL_TRUNCATED_SUFFIX.length;
    return `${truncateUtf16Safe(formatted, prefixLength)}${BATCH_ERROR_DETAIL_TRUNCATED_SUFFIX}`;
}
/** Format a failed error-file read without hiding the underlying read problem. */
export function formatUnavailableBatchError(err) {
    const message = formatBatchErrorDetail(formatErrorMessage(err));
    return message ? `error file unavailable: ${message}` : undefined;
}
