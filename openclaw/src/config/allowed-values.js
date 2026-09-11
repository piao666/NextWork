// Defines allowed-value metadata for config validation and docs.
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
const MAX_ALLOWED_VALUES_HINT = 12;
const MAX_ALLOWED_VALUE_CHARS = 160;
function truncateHintText(text, limit) {
    if (text.length <= limit) {
        return text;
    }
    const truncated = truncateUtf16Safe(text, limit);
    return `${truncated}... (+${text.length - truncated.length} chars)`;
}
function safeStringify(value) {
    if (value === undefined) {
        return "";
    }
    try {
        const serialized = JSON.stringify(value);
        if (serialized !== undefined) {
            return serialized;
        }
    }
    catch {
        // Fall back to string coercion when value is not JSON-serializable.
    }
    // This is the deliberate last-resort renderer; the assertion opts into
    // String() semantics for non-JSON values without changing runtime behavior.
    return String(value);
}
function toAllowedValueLabel(value) {
    if (typeof value === "string") {
        return JSON.stringify(truncateHintText(value, MAX_ALLOWED_VALUE_CHARS));
    }
    return truncateHintText(safeStringify(value), MAX_ALLOWED_VALUE_CHARS);
}
function toAllowedValueValue(value) {
    return typeof value === "string" ? value : safeStringify(value);
}
function toAllowedValueDedupKey(value) {
    const kind = value === null ? "null" : typeof value;
    // Preserve schema distinctions such as numeric 1 vs string "1" even when labels match.
    return `${kind}:${toAllowedValueValue(value)}`;
}
/** Summarizes enum/allowed-value candidates for compact validation error hints. */
export function summarizeAllowedValues(values) {
    if (values.length === 0) {
        return null;
    }
    const deduped = [];
    const seenValues = new Set();
    for (const item of values) {
        const dedupeKey = toAllowedValueDedupKey(item);
        if (seenValues.has(dedupeKey)) {
            continue;
        }
        seenValues.add(dedupeKey);
        deduped.push({
            value: toAllowedValueValue(item),
            label: toAllowedValueLabel(item),
        });
    }
    const shown = deduped.slice(0, MAX_ALLOWED_VALUES_HINT);
    const hiddenCount = deduped.length - shown.length;
    const formattedCore = shown.map((entry) => entry.label).join(", ");
    const formatted = hiddenCount > 0 ? `${formattedCore}, ... (+${hiddenCount} more)` : formattedCore;
    return {
        values: shown.map((entry) => entry.value),
        hiddenCount,
        formatted,
    };
}
/** Appends an allowed-values hint unless the validation message already includes one. */
export function appendAllowedValuesHint(message, summary) {
    const lower = normalizeLowercaseStringOrEmpty(message);
    if (lower.includes("(allowed:") || lower.includes("expected one of")) {
        return message;
    }
    return `${message} (allowed: ${summary.formatted})`;
}
