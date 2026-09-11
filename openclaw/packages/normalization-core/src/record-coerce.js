/** Type guard for non-array object records at browser-safe boundaries. */
export function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** Coerces object-like values to records, falling back to an empty record. */
export function asRecord(value) {
    return typeof value === "object" && value !== null ? value : {};
}
/** Reads a field only when it exists as a string. */
export function readStringField(record, key) {
    const value = record?.[key];
    return typeof value === "string" ? value : undefined;
}
/** Returns a non-array record or undefined. */
export function asOptionalRecord(value) {
    return isRecord(value) ? value : undefined;
}
/** Returns a non-array record or a fresh ordinary empty record. */
export function asNonArrayRecord(value) {
    return asOptionalRecord(value) ?? {};
}
/** Returns a non-array record or null. */
export function asNullableRecord(value) {
    return isRecord(value) ? value : null;
}
/** Returns any object-backed record, including arrays, or undefined. */
export function asOptionalObjectRecord(value) {
    return value && typeof value === "object" ? value : undefined;
}
/** Returns any object-backed record, including arrays, or null. */
export function asNullableObjectRecord(value) {
    return value && typeof value === "object" ? value : null;
}
/** Checks that every enumerable own value in a non-array record is a string. */
export function isStringRecord(value) {
    return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}
/** Retains string-valued own enumerable entries from a non-array record. */
export function filterStringRecord(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const entries = Object.entries(value).filter((entry) => typeof entry[1] === "string");
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
