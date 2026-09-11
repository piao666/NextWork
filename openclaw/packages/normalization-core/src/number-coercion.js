/** Returns a number only when the input is already finite. */
export function asFiniteNumber(value) {
    return Number.isFinite(value) ? value : undefined;
}
/** Returns a finite number only when it is greater than zero. */
export function asPositiveFiniteNumber(value) {
    const number = asFiniteNumber(value);
    return number && number > 0 ? number : undefined;
}
/** Returns a finite number only when it is zero or greater. */
export function asNonNegativeFiniteNumber(value) {
    const number = asFiniteNumber(value);
    return number && number < 0 ? undefined : number;
}
/** Returns a finite number only when it satisfies the supplied inclusive/exclusive bounds. */
export function asFiniteNumberInRange(value, range) {
    const number = asFiniteNumber(value);
    if (number === undefined) {
        return undefined;
    }
    if (range.min !== undefined) {
        if (range.minExclusive ? number <= range.min : number < range.min) {
            return undefined;
        }
    }
    if (range.max !== undefined) {
        if (range.maxExclusive ? number >= range.max : number > range.max) {
            return undefined;
        }
    }
    return number;
}
/** Returns a safe integer only when it satisfies the supplied inclusive bounds. */
export function asSafeIntegerInRange(value, range) {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        return undefined;
    }
    if (range.min !== undefined && value < range.min) {
        return undefined;
    }
    if (range.max !== undefined && value > range.max) {
        return undefined;
    }
    return value;
}
function normalizeNumericString(value) {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
}
/** Parses finite numbers from number values or strict numeric string tokens. */
export function parseFiniteNumber(value) {
    if (typeof value === "number") {
        return Number.isFinite(value) ? value : undefined;
    }
    return parseStrictFiniteNumber(value);
}
/** Parses only safe integer numbers or base-10 integer strings. */
export function parseStrictInteger(value) {
    if (typeof value === "number") {
        return Number.isSafeInteger(value) ? value : undefined;
    }
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = normalizeNumericString(value);
    if (!normalized || !/^[+-]?\d+$/.test(normalized)) {
        return undefined;
    }
    const parsed = Number(normalized);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
}
/** Parses only finite decimal/scientific string tokens, rejecting partial numbers. */
export function parseStrictFiniteNumber(value) {
    if (typeof value === "number") {
        return Number.isFinite(value) ? value : undefined;
    }
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = normalizeNumericString(value);
    if (!normalized || !/^[+-]?(?:(?:\d+\.?\d*)|(?:\.\d+))(?:e[+-]?\d+)?$/i.test(normalized)) {
        return undefined;
    }
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : undefined;
}
/** Returns positive safe integers without string coercion. */
export function asPositiveSafeInteger(value) {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
/** Conservative upper bound for Node timer delays. */
export const MAX_TIMER_TIMEOUT_MS = 2147000000;
/** Timer bound expressed in whole seconds for env/config inputs. */
export const MAX_TIMER_TIMEOUT_SECONDS = Math.floor(MAX_TIMER_TIMEOUT_MS / 1000);
/** Largest timestamp accepted by JavaScript Date. */
export const MAX_DATE_TIMESTAMP_MS = 8640000000000000;
/** Fallback ISO value for invalid timestamp inputs. */
export const UNIX_EPOCH_ISO_STRING = "1970-01-01T00:00:00.000Z";
/** Returns a Date-valid millisecond timestamp. */
export function asDateTimestampMs(value) {
    return asFiniteNumberInRange(value, {
        min: -MAX_DATE_TIMESTAMP_MS,
        max: MAX_DATE_TIMESTAMP_MS,
    });
}
/** Parses Date-valid timestamp strings using JavaScript date-string semantics. */
export function parseDateStringTimestampMs(value) {
    return typeof value === "string" ? asDateTimestampMs(Date.parse(value)) : undefined;
}
/** Reads finite numbers as milliseconds and parses strings using date-string semantics. */
export function parseDateFirstTimestampMs(value) {
    return typeof value === "number" ? asFiniteNumber(value) : parseDateStringTimestampMs(value);
}
/** Checks whether a Date-valid timestamp is after the supplied/current time. */
export function isFutureDateTimestampMs(value, opts = {}) {
    const timestampMs = asDateTimestampMs(value);
    const nowMs = asDateTimestampMs(opts.nowMs ?? Date.now());
    return timestampMs !== undefined && nowMs !== undefined && timestampMs > nowMs;
}
/** Converts Date-valid millisecond timestamps to ISO strings. */
export function timestampMsToIsoString(value) {
    const timestampMs = asDateTimestampMs(value);
    return timestampMs === undefined ? undefined : new Date(timestampMs).toISOString();
}
/** Resolves a Date-valid timestamp with a Date-valid fallback. */
export function resolveDateTimestampMs(value, fallbackValue = Date.now()) {
    return asDateTimestampMs(value) ?? asDateTimestampMs(fallbackValue) ?? 0;
}
/** Resolves a Date-valid timestamp to ISO, falling back to Unix epoch if needed. */
export function resolveTimestampMsToIsoString(value, fallbackValue = Date.now()) {
    return (timestampMsToIsoString(value) ?? timestampMsToIsoString(fallbackValue) ?? UNIX_EPOCH_ISO_STRING);
}
/** Formats Date-valid timestamps for filenames by replacing colon separators. */
export function timestampMsToIsoFileStamp(value, fallbackValue = Date.now()) {
    return resolveTimestampMsToIsoString(value, fallbackValue).replaceAll(":", "-");
}
/** Clamps finite millisecond values into the Node-safe timer range. */
export function clampTimerTimeoutMs(valueMs, minMs = 1) {
    const value = asFiniteNumber(valueMs);
    if (value === undefined) {
        return undefined;
    }
    const min = Math.max(1, Math.floor(minMs));
    return Math.min(Math.max(Math.floor(value), min), MAX_TIMER_TIMEOUT_MS);
}
/** Clamps positive finite millisecond values into the Node-safe timer range. */
export function clampPositiveTimerTimeoutMs(valueMs) {
    const value = asFiniteNumber(valueMs);
    if (value === undefined || value <= 0) {
        return undefined;
    }
    return clampTimerTimeoutMs(value);
}
/** Resolves a positive timer timeout or falls back through safe timer clamping. */
export function resolvePositiveTimerTimeoutMs(valueMs, fallbackMs) {
    return clampPositiveTimerTimeoutMs(valueMs) ?? resolveTimerTimeoutMs(fallbackMs, 1);
}
/** Resolves arbitrary timeout input with fallback and minimum timer bounds. */
export function resolveTimerTimeoutMs(valueMs, fallbackMs, minMs = 1) {
    const value = asFiniteNumber(valueMs) ?? asFiniteNumber(fallbackMs);
    const min = Math.max(0, Math.floor(minMs));
    if (value === undefined) {
        return min;
    }
    return Math.min(Math.max(Math.floor(value), min), MAX_TIMER_TIMEOUT_MS);
}
/** Adds grace time to a finite timeout and clamps the result to Node-safe bounds. */
export function addTimerTimeoutGraceMs(timeoutMs, graceMs = 5000) {
    const timeout = asFiniteNumber(timeoutMs);
    const grace = asFiniteNumber(graceMs);
    if (timeout === undefined || grace === undefined) {
        return undefined;
    }
    const withGrace = timeout + grace;
    return Number.isFinite(withGrace) ? clampTimerTimeoutMs(withGrace) : MAX_TIMER_TIMEOUT_MS;
}
/** Converts finite positive seconds to Node-safe milliseconds. */
export function finiteSecondsToTimerSafeMilliseconds(value, opts = {}) {
    const seconds = asFiniteNumber(value);
    if (seconds === undefined || seconds <= 0) {
        return undefined;
    }
    const boundedSeconds = opts.floorSeconds ? Math.floor(seconds) : seconds;
    if (boundedSeconds >= MAX_TIMER_TIMEOUT_SECONDS) {
        return MAX_TIMER_TIMEOUT_MS;
    }
    const milliseconds = Math.floor(boundedSeconds * 1000);
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
        return undefined;
    }
    return Math.min(milliseconds, MAX_TIMER_TIMEOUT_MS);
}
/** Resolves an integer option from finite numeric input or fallback, then clamps bounds. */
export function resolveIntegerOption(value, fallback, range = {}) {
    const candidate = typeof value === "number" && Number.isFinite(value) ? value : fallback;
    const floored = Math.floor(candidate);
    const minBounded = range.min === undefined ? floored : Math.max(range.min, floored);
    return range.max === undefined ? minBounded : Math.min(range.max, minBounded);
}
/** Resolves an optional integer option, returning undefined for non-finite input. */
export function resolveOptionalIntegerOption(value, range = {}) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        return undefined;
    }
    return resolveIntegerOption(value, value, range);
}
/** Resolves an integer option with a non-negative lower bound. */
export function resolveNonNegativeIntegerOption(value, fallback) {
    return resolveIntegerOption(value, fallback, { min: 0 });
}
/** Parses strict positive integer values from numbers or strings. */
export function parseStrictPositiveInteger(value) {
    const parsed = parseStrictInteger(value);
    return parsed !== undefined && parsed > 0 ? parsed : undefined;
}
/** Parses strict non-negative integer values from numbers or strings. */
export function parseStrictNonNegativeInteger(value) {
    const parsed = parseStrictInteger(value);
    return parsed !== undefined && parsed >= 0 ? parsed : undefined;
}
function safeMillisecondsFromSeconds(seconds) {
    const milliseconds = seconds === undefined ? undefined : seconds * 1000;
    return Number.isSafeInteger(milliseconds) ? milliseconds : undefined;
}
/** Converts strict positive seconds to safe millisecond counts. */
export function positiveSecondsToSafeMilliseconds(value) {
    return safeMillisecondsFromSeconds(parseStrictPositiveInteger(value));
}
/** Converts strict non-negative seconds to safe millisecond counts. */
export function nonNegativeSecondsToSafeMilliseconds(value) {
    return safeMillisecondsFromSeconds(parseStrictNonNegativeInteger(value));
}
/** Resolves an absolute expiration timestamp from a positive duration in milliseconds. */
export function resolveExpiresAtMsFromDurationMs(value, opts = {}) {
    const durationMs = asPositiveSafeInteger(value);
    if (durationMs === undefined) {
        return undefined;
    }
    const nowMs = asDateTimestampMs(opts.nowMs ?? Date.now());
    const bufferMs = asFiniteNumber(opts.bufferMs ?? 0);
    if (nowMs === undefined || bufferMs === undefined) {
        return undefined;
    }
    const expiresAt = nowMs + durationMs - bufferMs;
    if (!Number.isSafeInteger(expiresAt) || timestampMsToIsoString(expiresAt) === undefined) {
        return undefined;
    }
    const minRemainingMs = opts.minRemainingMs;
    if (minRemainingMs === undefined) {
        return expiresAt;
    }
    const minExpiresAt = nowMs + minRemainingMs;
    if (!Number.isSafeInteger(minExpiresAt) || timestampMsToIsoString(minExpiresAt) === undefined) {
        return expiresAt;
    }
    return Math.max(expiresAt, minExpiresAt);
}
/** Resolves an absolute expiration timestamp from a positive duration in seconds. */
export function resolveExpiresAtMsFromDurationSeconds(value, opts = {}) {
    const durationMs = positiveSecondsToSafeMilliseconds(value);
    return durationMs === undefined ? undefined : resolveExpiresAtMsFromDurationMs(durationMs, opts);
}
/** Resolves an absolute expiration timestamp from Unix epoch seconds. */
export function resolveExpiresAtMsFromEpochSeconds(value, opts = {}) {
    const epochMs = typeof value === "number" && Number.isFinite(value) && value > 0
        ? Math.trunc(value) * 1000
        : positiveSecondsToSafeMilliseconds(value);
    if (epochMs === undefined) {
        return undefined;
    }
    const expiresAt = epochMs - (opts.bufferMs ?? 0);
    if (!Number.isSafeInteger(expiresAt)) {
        return undefined;
    }
    if (timestampMsToIsoString(expiresAt) === undefined) {
        return undefined;
    }
    const maxMs = opts.maxMs;
    return maxMs === undefined || expiresAt <= maxMs ? expiresAt : undefined;
}
/** Resolves expiration input that may be relative seconds, epoch seconds, or epoch milliseconds. */
export function resolveExpiresAtMsFromDurationOrEpoch(value, opts = {}) {
    const parsed = parseStrictPositiveInteger(value);
    if (parsed === undefined) {
        return undefined;
    }
    const relativeSecondsThreshold = opts.relativeSecondsThreshold ?? 1000000000;
    if (parsed < relativeSecondsThreshold) {
        return resolveExpiresAtMsFromDurationSeconds(parsed, { nowMs: opts.nowMs });
    }
    const absoluteMillisecondsThreshold = opts.absoluteMillisecondsThreshold ?? 1000000000000;
    if (parsed < absoluteMillisecondsThreshold) {
        return resolveExpiresAtMsFromEpochSeconds(parsed);
    }
    return asDateTimestampMs(parsed);
}
