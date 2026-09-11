/**
 * Built-in chat channel ids and aliases.
 *
 * Derives canonical ids from generated bundled channel metadata with runtime catalog fallback.
 */
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { GENERATED_BUNDLED_CHANNEL_CONFIG_METADATA } from "../config/bundled-channel-config-metadata.generated.js";
import { listBundledChannelCatalogEntries } from "./bundled-channel-catalog-read.js";
function listBundledChatChannelEntries() {
    return GENERATED_BUNDLED_CHANNEL_CONFIG_METADATA.filter((entry) => entry.configurable !== false)
        .map((entry) => ({
        id: normalizeOptionalLowercaseString(entry.channelId) ?? entry.channelId,
        aliases: entry.aliases ?? [],
        label: entry.label?.trim() || undefined,
        order: entry.order ?? Number.MAX_SAFE_INTEGER,
    }))
        .toSorted((left, right) => left.order - right.order || left.id.localeCompare(right.id, "en", { sensitivity: "base" }));
}
const BUNDLED_CHAT_CHANNEL_ENTRIES = Object.freeze(listBundledChatChannelEntries());
const CHAT_CHANNEL_ID_SET = new Set(BUNDLED_CHAT_CHANNEL_ENTRIES.map((entry) => entry.id));
/**
 * Stable built-in channel order derived from generated bundled channel metadata.
 */
export const CHAT_CHANNEL_ORDER = Object.freeze(BUNDLED_CHAT_CHANNEL_ENTRIES.map((entry) => entry.id));
/**
 * Alias retained for callers that still refer to chat channel ordering as channel ids.
 */
export const CHANNEL_IDS = CHAT_CHANNEL_ORDER;
/**
 * Maps configured built-in channel aliases to canonical chat channel ids.
 */
const CHAT_CHANNEL_ALIASES = Object.freeze(Object.fromEntries(BUNDLED_CHAT_CHANNEL_ENTRIES.flatMap((entry) => entry.aliases.map((alias) => [alias, entry.id]))));
/** Finds the generated operator-facing label for a built-in channel id or alias. */
export function findChatChannelLabel(raw) {
    const normalized = normalizeOptionalLowercaseString(raw);
    if (!normalized) {
        return undefined;
    }
    const resolved = CHAT_CHANNEL_ALIASES[normalized] ?? normalized;
    return BUNDLED_CHAT_CHANNEL_ENTRIES.find((entry) => entry.id === resolved)?.label;
}
function normalizeRuntimeBundledChatChannelId(normalized) {
    for (const entry of listBundledChannelCatalogEntries()) {
        if (entry.id === normalized || entry.aliases.includes(normalized)) {
            return entry.id;
        }
    }
    return null;
}
/**
 * Normalizes a raw chat channel id or alias to a known canonical built-in channel id.
 */
export function normalizeChatChannelId(raw) {
    const normalized = normalizeOptionalLowercaseString(raw);
    if (!normalized) {
        return null;
    }
    const resolved = CHAT_CHANNEL_ALIASES[normalized] ?? normalized;
    return CHAT_CHANNEL_ID_SET.has(resolved)
        ? resolved
        : normalizeRuntimeBundledChatChannelId(normalized);
}
