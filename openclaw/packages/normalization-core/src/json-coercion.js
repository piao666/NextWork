import { asOptionalRecord } from "./record-coerce.js";
/** Parses JSON without throwing, returning undefined for invalid input. */
export function safeParseJson(value) {
    try {
        return JSON.parse(value);
    }
    catch {
        return undefined;
    }
}
/** Parses JSON into a non-array record, returning undefined for every other result. */
export function safeParseJsonRecord(value) {
    return asOptionalRecord(safeParseJson(value));
}
