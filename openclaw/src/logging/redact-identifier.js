// Identifier redaction helpers replace sensitive identifiers with stable hashes.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { sha256HexPrefixCore } from "../infra/crypto-digest.js";
/** Returns a stable sha256 hex prefix for non-secret identifier correlation. */
export function sha256HexPrefix(value, len = 12) {
    const safeLen = Number.isFinite(len) ? Math.max(1, Math.floor(len)) : 12;
    return sha256HexPrefixCore(value, safeLen);
}
/** Redacts an identifier to a stable hash label, or "-" for missing values. */
export function redactIdentifier(value, opts) {
    const trimmed = normalizeOptionalString(value);
    if (!trimmed) {
        return "-";
    }
    return `sha256:${sha256HexPrefix(trimmed, opts?.len ?? 12)}`;
}
