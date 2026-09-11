/**
 * Shared built-in tool contracts and helpers.
 *
 * Defines erased tool types, parameter readers, JSON results, progress blocks, and media sanitization.
 */
import { detectMime } from "@openclaw/media-core/mime";
import { asPositiveSafeInteger, asSafeIntegerInRange, parseStrictFiniteNumber, } from "@openclaw/normalization-core/number-coercion";
import { asNonArrayRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeStringEntries } from "@openclaw/normalization-core/string-normalization";
import { readLocalFileSafely } from "../../infra/fs-safe.js";
import { readSnakeCaseParamRaw } from "../../param-key.js";
import { ToolAuthorizationError, ToolInputError } from "../tool-input-error.js";
import { textResult } from "./tool-results.js";
export { ToolAuthorizationError, ToolInputError };
export { jsonResult, textResult } from "./tool-results.js";
export function asToolParamsRecord(params) {
    return asNonArrayRecord(params);
}
export function createActionGate(actions) {
    return (key, defaultValue = true) => {
        const value = actions?.[key];
        if (value === undefined) {
            return defaultValue;
        }
        return value !== false;
    };
}
// Models may emit blank defaults for optional numeric fields. Treat them as
// absent while still rejecting nonblank invalid input.
function isBlankParamValue(raw) {
    return typeof raw === "string" && raw.trim() === "";
}
export function readToolStringParam(params, key, options = {}) {
    const { required = false, trim = true, label = key, allowEmpty = false } = options;
    const raw = readSnakeCaseParamRaw(params, key);
    if (typeof raw !== "string") {
        if (required) {
            throw new ToolInputError(`${label} required`);
        }
        return undefined;
    }
    const value = trim ? raw.trim() : raw;
    if (!value && !allowEmpty) {
        if (required) {
            throw new ToolInputError(`${label} required`);
        }
        return undefined;
    }
    return value;
}
/**
 * Normalize tool model override input.
 * - empty/whitespace => undefined
 * - "default" (case-insensitive) => undefined (sentinel: reset/fallback)
 * - otherwise returns trimmed explicit model string
 */
export function normalizeToolModelOverride(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === "default") {
        return undefined;
    }
    return trimmed;
}
export function readStringOrNumberParam(params, key, options = {}) {
    const { required = false, label = key } = options;
    const raw = readSnakeCaseParamRaw(params, key);
    if (typeof raw === "number" && Number.isFinite(raw)) {
        return String(raw);
    }
    if (typeof raw === "string") {
        const value = raw.trim();
        if (value) {
            return value;
        }
    }
    if (required) {
        throw new ToolInputError(`${label} required`);
    }
    return undefined;
}
export function readNumberParam(params, key, options = {}) {
    const { required = false, label = key, integer = false, strict = false, positiveInteger = false, nonNegativeInteger = false, } = options;
    const raw = readSnakeCaseParamRaw(params, key);
    let value;
    if (typeof raw === "number" && Number.isFinite(raw)) {
        value = raw;
    }
    else if (typeof raw === "string") {
        const trimmed = raw.trim();
        if (trimmed) {
            const parsed = strict ? parseStrictFiniteNumber(trimmed) : Number.parseFloat(trimmed);
            if (parsed !== undefined && Number.isFinite(parsed)) {
                value = parsed;
            }
        }
    }
    if (value === undefined) {
        if (required) {
            throw new ToolInputError(`${label} required`);
        }
        return undefined;
    }
    if (positiveInteger) {
        return asPositiveSafeInteger(value);
    }
    if (nonNegativeInteger) {
        return asSafeIntegerInRange(value, { min: 0 });
    }
    return integer ? Math.trunc(value) : value;
}
export function readPositiveIntegerParam(params, key, options = {}) {
    const value = readNumberParam(params, key, {
        positiveInteger: true,
        strict: true,
    });
    if (value === undefined) {
        const raw = readSnakeCaseParamRaw(params, key);
        if (raw != null && !isBlankParamValue(raw)) {
            throw new ToolInputError(options.message ?? `${key} must be a positive integer`);
        }
    }
    if (value !== undefined && options.max !== undefined && value > options.max) {
        throw new ToolInputError(options.message ?? `${key} must be a positive integer`);
    }
    return value;
}
export function readNonNegativeIntegerParam(params, key, options = {}) {
    const value = readNumberParam(params, key, {
        nonNegativeInteger: true,
        strict: true,
    });
    if (value === undefined) {
        const raw = readSnakeCaseParamRaw(params, key);
        if (raw != null && !isBlankParamValue(raw)) {
            throw new ToolInputError(options.message ?? `${key} must be a non-negative integer`);
        }
    }
    if (value !== undefined && options.max !== undefined && value > options.max) {
        throw new ToolInputError(options.message ?? `${key} must be a non-negative integer`);
    }
    return value;
}
export function readFiniteNumberParam(params, key, options = {}) {
    const value = readNumberParam(params, key, {
        strict: true,
    });
    if (value === undefined) {
        const raw = readSnakeCaseParamRaw(params, key);
        if (raw != null && !isBlankParamValue(raw)) {
            throw new ToolInputError(options.message ?? `${key} must be a finite number`);
        }
        return undefined;
    }
    if (options.min !== undefined) {
        const below = options.minExclusive ? value <= options.min : value < options.min;
        if (below) {
            throw new ToolInputError(options.message ?? `${key} must be a finite number`);
        }
    }
    if (options.max !== undefined) {
        const above = options.maxExclusive ? value >= options.max : value > options.max;
        if (above) {
            throw new ToolInputError(options.message ?? `${key} must be a finite number`);
        }
    }
    return value;
}
export function readStringArrayParam(params, key, options = {}) {
    const { required = false, label = key } = options;
    const raw = readSnakeCaseParamRaw(params, key);
    if (Array.isArray(raw)) {
        const values = normalizeStringEntries(raw.filter((entry) => typeof entry === "string"));
        if (values.length === 0) {
            if (required) {
                throw new ToolInputError(`${label} required`);
            }
            return undefined;
        }
        return values;
    }
    if (typeof raw === "string") {
        const value = raw.trim();
        if (!value) {
            if (required) {
                throw new ToolInputError(`${label} required`);
            }
            return undefined;
        }
        return [value];
    }
    if (required) {
        throw new ToolInputError(`${label} required`);
    }
    return undefined;
}
export function readReactionParams(params, options) {
    const emojiKey = options.emojiKey ?? "emoji";
    const removeKey = options.removeKey ?? "remove";
    const remove = typeof params[removeKey] === "boolean" ? params[removeKey] : false;
    const emoji = readToolStringParam(params, emojiKey, {
        required: true,
        allowEmpty: true,
    });
    if (remove && !emoji) {
        throw new ToolInputError(options.removeErrorMessage);
    }
    return { emoji, remove, isEmpty: !emoji };
}
function stringifyToolPayload(payload) {
    if (typeof payload === "string") {
        return payload;
    }
    try {
        const encoded = JSON.stringify(payload, null, 2);
        if (typeof encoded === "string") {
            return encoded;
        }
    }
    catch {
        // Fall through to String(payload) for non-serializable values.
    }
    return String(payload);
}
export function failedTextResult(text, details) {
    return textResult(text, details);
}
export function payloadTextResult(payload) {
    return textResult(stringifyToolPayload(payload), payload);
}
function toolProgressResult(progress) {
    return {
        content: [],
        details: undefined,
        progress: {
            text: progress.text,
            visibility: "channel",
            privacy: "public",
            ...(progress.id ? { id: progress.id } : {}),
        },
    };
}
// Tool progress is a UI side channel. The model-facing tool result remains in
// `content`; progress text must already be safe to show in channel previews.
function emitToolProgress(onUpdate, progress) {
    const text = progress.text.trim();
    if (!onUpdate || !text) {
        return;
    }
    try {
        onUpdate(toolProgressResult({ ...progress, text }));
    }
    catch {
        // Progress is best-effort UI state; tool execution must not depend on subscribers.
    }
}
// Long-running tools can arm delayed progress and cancel it on completion or
// abort. This avoids stale "still working" lines after a fast or canceled call.
export function scheduleToolProgress(onUpdate, progress, delayMs, options = {}) {
    if (!onUpdate || options.signal?.aborted) {
        return () => { };
    }
    let cleared = false;
    const clear = () => {
        if (cleared) {
            return;
        }
        cleared = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", clear);
    };
    const timer = setTimeout(() => {
        clear();
        emitToolProgress(onUpdate, progress);
    }, delayMs);
    options.signal?.addEventListener("abort", clear, { once: true });
    return clear;
}
async function imageResult(params) {
    const content = [
        ...(params.extraText ? [{ type: "text", text: params.extraText }] : []),
        {
            type: "image",
            data: params.base64,
            mimeType: params.mimeType,
        },
    ];
    const detailsMedia = params.details?.media &&
        typeof params.details.media === "object" &&
        !Array.isArray(params.details.media)
        ? params.details.media
        : undefined;
    const result = {
        content,
        details: {
            path: params.path,
            ...params.details,
            media: {
                ...detailsMedia,
                mediaUrl: params.path,
            },
        },
    };
    const { sanitizeToolResultImages } = await import("../tool-images.runtime.js");
    return await sanitizeToolResultImages(result, params.label, params.imageSanitization);
}
export async function imageResultFromFile(params) {
    const buf = (await readLocalFileSafely({ filePath: params.path })).buffer;
    const mimeType = (await detectMime({ buffer: buf.slice(0, 256) })) ?? "image/png";
    return await imageResult({
        label: params.label,
        path: params.path,
        base64: buf.toString("base64"),
        mimeType,
        extraText: params.extraText,
        details: params.details,
        imageSanitization: params.imageSanitization,
    });
}
/**
 * Validate and parse an `availableTags` parameter from untrusted input.
 * Returns `undefined` when the value is missing or not an array.
 * Entries that lack a string `name` are silently dropped.
 */
export function parseAvailableTags(raw) {
    if (raw === undefined || raw === null) {
        return undefined;
    }
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const result = raw
        .filter((t) => typeof t === "object" && t !== null && typeof t.name === "string")
        .map((t) => Object.assign({}, t.id !== undefined && typeof t.id === `string` ? { id: t.id } : {}, { name: t.name }, typeof t.moderated === `boolean` ? { moderated: t.moderated } : {}, t.emoji_id === null || typeof t.emoji_id === `string` ? { emoji_id: t.emoji_id } : {}, t.emoji_name === null || typeof t.emoji_name === `string`
        ? { emoji_name: t.emoji_name }
        : {}));
    // Return undefined instead of empty array to avoid accidentally clearing all tags
    return result.length ? result : undefined;
}
