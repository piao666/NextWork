// Shared bounded JSONL metadata parsing for gateway transcript readers.
import { readNonBlankString } from "@openclaw/normalization-core/string-coerce";
import { escapeRegExp } from "../shared/regexp.js";
/** Reads a nonblank transcript field while preserving its original whitespace. */
export function readNonBlankStringPreservingWhitespace(value) {
    return readNonBlankString(value);
}
// Transcript readers repeatedly extract a fixed set of metadata fields from
// oversized JSONL prefixes. Keep the compiled regexes process-local instead of
// rebuilding them for every field on every oversized record.
const TRANSCRIPT_FIELD_REGEX_CACHE = new Map();
function getTranscriptFieldRegexes(field) {
    let cached = TRANSCRIPT_FIELD_REGEX_CACHE.get(field);
    if (!cached) {
        const escapedField = escapeRegExp(field);
        cached = {
            stringRe: new RegExp(`"${escapedField}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`),
            nullRe: new RegExp(`"${escapedField}"\\s*:\\s*null`),
            numberRe: new RegExp(`"${escapedField}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)`),
        };
        TRANSCRIPT_FIELD_REGEX_CACHE.set(field, cached);
    }
    return cached;
}
export function extractJsonStringFieldPrefix(prefix, field) {
    const match = getTranscriptFieldRegexes(field).stringRe.exec(prefix);
    if (!match) {
        return undefined;
    }
    try {
        const decoded = JSON.parse(`"${match[1]}"`);
        return readNonBlankStringPreservingWhitespace(decoded);
    }
    catch {
        return undefined;
    }
}
export function extractJsonNullableStringFieldPrefix(prefix, field) {
    if (getTranscriptFieldRegexes(field).nullRe.test(prefix)) {
        return null;
    }
    return extractJsonStringFieldPrefix(prefix, field);
}
export function extractJsonNumberFieldPrefix(prefix, field) {
    const match = getTranscriptFieldRegexes(field).numberRe.exec(prefix);
    if (!match) {
        return undefined;
    }
    const decoded = Number(match[1]);
    return Number.isFinite(decoded) ? decoded : undefined;
}
