import { asFiniteNumber } from "@openclaw/normalization-core/number-coercion";
export const normalizeTranscriptTimestamp = asFiniteNumber;
export function isWithinTranscriptWindow(timestamp, options) {
    return ((options.beforeTimestampMs === undefined ||
        timestamp === undefined ||
        timestamp < options.beforeTimestampMs) &&
        (options.minTimestampMs === undefined ||
            timestamp === undefined ||
            timestamp >= options.minTimestampMs));
}
export function normalizeRecentTranscriptLimit(limit) {
    return Math.max(1, Math.floor(limit ?? 10));
}
export function readPreferredUpstreamUserText(message) {
    const meta = message["__openclaw"] && typeof message["__openclaw"] === "object"
        ? message["__openclaw"]
        : undefined;
    if (typeof meta?.upstreamUserText === "string") {
        return meta.upstreamUserText.trim();
    }
    return meta?.mirrorOrigin ? null : undefined;
}
