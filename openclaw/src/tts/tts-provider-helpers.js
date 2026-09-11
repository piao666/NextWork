// TTS provider helpers manage provider temp files and output cleanup.
import { rmSync } from "node:fs";
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
const TEMP_FILE_CLEANUP_DELAY_MS = 5 * 60 * 1000; // 5 minutes
/** Resolve the first non-blank API key in provider-defined precedence order. */
export function resolveSpeechProviderApiKey(...candidates) {
    for (const candidate of candidates) {
        const apiKey = normalizeOptionalString(candidate);
        if (apiKey) {
            return apiKey;
        }
    }
    return undefined;
}
export function requireInRange(value, min, max, label) {
    if (!Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${label} must be between ${min} and ${max}`);
    }
}
export function normalizeLanguageCode(code) {
    const normalized = normalizeOptionalLowercaseString(code);
    if (!normalized) {
        return undefined;
    }
    if (!/^[a-z]{2}$/.test(normalized)) {
        throw new Error("languageCode must be a 2-letter ISO 639-1 code (e.g. en, de, fr)");
    }
    return normalized;
}
export function normalizeApplyTextNormalization(mode) {
    const normalized = normalizeOptionalLowercaseString(mode);
    if (!normalized) {
        return undefined;
    }
    if (normalized === "auto" || normalized === "on" || normalized === "off") {
        return normalized;
    }
    throw new Error("applyTextNormalization must be one of: auto, on, off");
}
export function normalizeSeed(seed) {
    if (seed == null) {
        return undefined;
    }
    const next = Math.floor(seed);
    if (!Number.isFinite(next) || next < 0 || next > 4294967295) {
        throw new Error("seed must be between 0 and 4294967295");
    }
    return next;
}
export function scheduleCleanup(tempDir, delayMs = TEMP_FILE_CLEANUP_DELAY_MS) {
    const timer = setTimeout(() => {
        try {
            rmSync(tempDir, { recursive: true, force: true });
        }
        catch {
            // ignore cleanup errors
        }
    }, delayMs);
    timer.unref();
}
