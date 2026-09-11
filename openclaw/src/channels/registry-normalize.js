// Channel id normalization through the active plugin registry.
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { findRegisteredChannelPluginEntry } from "./registry-lookup.js";
/** Normalizes user/config channel identifiers so aliases resolve to canonical channel ids. */
export function normalizeAnyChannelId(raw) {
    const key = normalizeOptionalLowercaseString(raw);
    if (!key) {
        return null;
    }
    return findRegisteredChannelPluginEntry(key)?.plugin.id ?? null;
}
