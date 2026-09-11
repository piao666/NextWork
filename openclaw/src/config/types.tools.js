// Defines tool availability and allowlist configuration types.
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
export const TOOLS_BY_SENDER_KEY_TYPES = ["channel", "id", "e164", "username", "name"];
export function parseToolsBySenderTypedKey(rawKey) {
    const trimmed = rawKey.trim();
    if (!trimmed) {
        return undefined;
    }
    const lowered = normalizeLowercaseStringOrEmpty(trimmed);
    for (const type of TOOLS_BY_SENDER_KEY_TYPES) {
        const prefix = `${type}:`;
        if (!lowered.startsWith(prefix)) {
            continue;
        }
        // Preserve the original value casing after the typed prefix; usernames and
        // display names can be case-sensitive in channel-specific matching code.
        return {
            type,
            value: trimmed.slice(prefix.length),
        };
    }
    return undefined;
}
