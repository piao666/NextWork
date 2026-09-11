import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { normalizeUniqueStringEntries } from "@openclaw/normalization-core/string-normalization";
import { DEFAULT_ACCOUNT_ID } from "../routing/session-key.js";
function describePairingKeyInput(value) {
    if (value === null) {
        return "null";
    }
    if (Array.isArray(value)) {
        return "array";
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed ? `string length ${trimmed.length}` : "empty string";
    }
    if (typeof value === "number" && !Number.isFinite(value)) {
        return "non-finite number";
    }
    return typeof value;
}
function invalidPairingKeyError(kind, reason, value) {
    return new Error(`invalid pairing ${kind}: ${reason}; got ${describePairingKeyInput(value)}`);
}
function normalizePairingKey(value, kind) {
    if (typeof value !== "string") {
        throw invalidPairingKeyError(kind, "expected non-empty string", value);
    }
    const raw = normalizeLowercaseStringOrEmpty(value);
    if (!raw) {
        throw invalidPairingKeyError(kind, "expected non-empty string", value);
    }
    const safe = raw.replace(/[\\/:*?"<>|]/g, "_").replace(/\.\./g, "_");
    if (!safe || safe === "_") {
        throw invalidPairingKeyError(kind, "sanitized key is empty", value);
    }
    return safe;
}
export function safeChannelKey(channel) {
    return normalizePairingKey(channel, "channel");
}
export function safeAccountKey(accountId) {
    return normalizePairingKey(accountId, "account id");
}
export function dedupePreserveOrder(entries) {
    return normalizeUniqueStringEntries(entries);
}
export function resolveAllowFromAccountId(accountId) {
    if (accountId != null && typeof accountId !== "string") {
        throw invalidPairingKeyError("account id", "expected non-empty string", accountId);
    }
    return normalizeLowercaseStringOrEmpty(accountId) || DEFAULT_ACCOUNT_ID;
}
