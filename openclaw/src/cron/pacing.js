import { asDateTimestampMs } from "@openclaw/normalization-core/number-coercion";
import { parseDurationMs } from "../cli/parse-duration.js";
function parsePositivePacingDuration(value, field) {
    try {
        const durationMs = parseDurationMs(value);
        if (durationMs > 0) {
            return durationMs;
        }
    }
    catch {
        // Normalize parser details into the cron configuration contract below.
    }
    throw new Error(`cron pacing ${field} must be a positive duration`);
}
/** Validates pacing strings and returns their millisecond bounds. */
export function parseCronPacingBounds(pacing) {
    if (pacing.min === undefined && pacing.max === undefined) {
        throw new Error("cron pacing requires at least one of min or max");
    }
    const minMs = pacing.min === undefined ? undefined : parsePositivePacingDuration(pacing.min, "min");
    const maxMs = pacing.max === undefined ? undefined : parsePositivePacingDuration(pacing.max, "max");
    if (minMs !== undefined && maxMs !== undefined && minMs > maxMs) {
        throw new Error("cron pacing min must not exceed max");
    }
    return { minMs, maxMs };
}
/** Clamps one successful run's proposal against its job-local pacing bounds. */
export function resolvePacedNextRunAtMs(params) {
    const { minMs, maxMs } = parseCronPacingBounds(params.pacing);
    const proposedAtMs = params.nowMs + params.delayMs;
    return asDateTimestampMs(Math.min(params.nowMs + (maxMs ?? Number.POSITIVE_INFINITY), Math.max(params.nowMs + (minMs ?? 0), proposedAtMs)));
}
