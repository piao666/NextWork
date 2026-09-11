// Public channel registry facade for channel ids, metadata, and setup copy.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { normalizeChatChannelId } from "./ids.js";
import { findRegisteredChannelPluginEntryById, listRegisteredChannelPluginEntries, } from "./registry-lookup.js";
export { findChatChannelMeta } from "./chat-meta.js";
export { CHAT_CHANNEL_ORDER } from "./ids.js";
export { normalizeAnyChannelId } from "./registry-normalize.js";
export { normalizeChatChannelId };
/**
 * Lists registered channel plugin ids without importing their runtime implementations.
 */
export function listRegisteredChannelPluginIds() {
    return listRegisteredChannelPluginEntries().flatMap((entry) => {
        const id = normalizeOptionalString(entry.plugin.id);
        return id ? [id] : [];
    });
}
/**
 * Returns lightweight channel metadata used by message formatting and capability checks.
 */
export function getRegisteredChannelPluginMeta(id) {
    return findRegisteredChannelPluginEntryById(id)?.plugin.meta ?? null;
}
/**
 * Formats a concise channel primer line for setup/status flows.
 */
export function formatChannelPrimerLine(meta) {
    return `${meta.label}: ${meta.blurb}`;
}
/**
 * Formats a docs-aware channel selection line for interactive setup prompts.
 */
export function formatChannelSelectionLine(meta, docsLink) {
    const docsPrefix = meta.selectionDocsPrefix ?? "Docs:";
    const docsLabel = meta.docsLabel ?? meta.id;
    const docs = meta.selectionDocsOmitLabel
        ? docsLink(meta.docsPath)
        : docsLink(meta.docsPath, docsLabel);
    const extras = (meta.selectionExtras ?? []).filter(Boolean).join(" ");
    return `${meta.label} — ${meta.blurb} ${docsPrefix ? `${docsPrefix} ` : ""}${docs}${extras ? ` ${extras}` : ""}`;
}
