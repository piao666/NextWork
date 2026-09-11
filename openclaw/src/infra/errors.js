// Normalizes error objects for codes, names, messages, and redacted logs.
import { formatErrorMessage as formatSharedErrorMessage } from "@openclaw/normalization-core/error-coercion";
import { redactSensitiveText } from "../logging/redact.js";
export { hasErrnoCode, isErrno, isMissingPathError } from "./errno.js";
export function extractErrorCode(err) {
    if (!err || typeof err !== "object") {
        return undefined;
    }
    const code = err.code;
    if (typeof code === "string") {
        return code;
    }
    if (typeof code === "number") {
        return String(code);
    }
    return undefined;
}
export function readErrorName(err) {
    if (!err || typeof err !== "object") {
        return "";
    }
    const name = err.name;
    return typeof name === "string" ? name : "";
}
export function collectErrorGraphCandidates(err, resolveNested) {
    const queue = [err];
    const seen = new Set();
    const candidates = [];
    while (queue.length > 0) {
        const current = queue.shift();
        if (current == null || seen.has(current)) {
            continue;
        }
        seen.add(current);
        candidates.push(current);
        if (!current || typeof current !== "object" || !resolveNested) {
            continue;
        }
        for (const nested of resolveNested(current)) {
            if (nested != null && !seen.has(nested)) {
                queue.push(nested);
            }
        }
    }
    return candidates;
}
export function formatErrorMessage(err) {
    return formatSharedErrorMessage(err, { redact: redactSensitiveText });
}
export function formatErrorMessageWithCode(err) {
    return formatSharedErrorMessage(err, { includeCode: true, redact: redactSensitiveText });
}
export { stringifyNonErrorCause, toErrorObject } from "@openclaw/normalization-core/error-coercion";
export function formatUncaughtError(err) {
    if (extractErrorCode(err) === "INVALID_CONFIG") {
        return formatErrorMessage(err);
    }
    if (err instanceof Error) {
        const stack = err.stack ?? err.message ?? err.name;
        return redactSensitiveText(stack);
    }
    return formatErrorMessage(err);
}
