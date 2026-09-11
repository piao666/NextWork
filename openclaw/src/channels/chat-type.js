/**
 * Channel conversation kind normalization.
 *
 * Maps channel-specific direct/group/channel labels into OpenClaw chat types.
 */
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
/**
 * Normalizes channel-specific chat type labels into OpenClaw conversation kinds.
 */
export function normalizeChatType(raw) {
    const value = normalizeOptionalLowercaseString(raw);
    if (!value) {
        return undefined;
    }
    if (value === "direct" || value === "dm") {
        return "direct";
    }
    if (value === "group") {
        return "group";
    }
    if (value === "channel") {
        return "channel";
    }
    return undefined;
}
