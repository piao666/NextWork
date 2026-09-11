// Defines config regexes used by security validation.
import { compileSafeRegexDetailed, } from "./safe-regex.js";
function normalizeRejectReason(result) {
    if (result.reason === null || result.reason === "empty") {
        return null;
    }
    return result.reason;
}
/**
 * Compile a single user-configured regex with the shared safe-regex guardrails.
 * Returns null for blank patterns so optional config entries can be skipped silently.
 */
export function compileConfigRegex(pattern, flags = "") {
    const result = compileSafeRegexDetailed(pattern, flags);
    // Blank config entries are absence, not rejection diagnostics.
    if (result.reason === "empty") {
        return null;
    }
    return {
        regex: result.regex,
        pattern: result.source,
        flags: result.flags,
        reason: normalizeRejectReason(result),
    };
}
/**
 * Compile a list of user-configured regex patterns, separating usable regexes from diagnostics.
 * Callers can keep operating with safe entries while reporting rejected unsafe patterns once.
 */
export function compileConfigRegexes(patterns, flags = "") {
    const regexes = [];
    const rejected = [];
    for (const pattern of patterns) {
        const compiled = compileConfigRegex(pattern, flags);
        if (!compiled) {
            continue;
        }
        if (compiled.regex) {
            regexes.push(compiled.regex);
            continue;
        }
        rejected.push({
            pattern: compiled.pattern,
            flags: compiled.flags,
            reason: compiled.reason,
        });
    }
    return { regexes, rejected };
}
