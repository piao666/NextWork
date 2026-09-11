/**
 * Loaded channel plugin registry view.
 *
 * Normalizes and sorts active plugin runtime state for channel registry callers.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { getActivePluginChannelRegistrySnapshotFromState, } from "../../plugins/runtime-channel-state.js";
import { CHAT_CHANNEL_ORDER } from "../registry.js";
let cachedChannelPluginView;
function coerceLoadedChannelPlugin(plugin) {
    const id = normalizeOptionalString(plugin?.id) ?? "";
    if (!plugin || !id) {
        return null;
    }
    if (!plugin.meta || typeof plugin.meta !== "object") {
        // Loaded plugin metadata is optional at the runtime-state boundary, but
        // channel sorting expects an object so normalize it once at read time.
        plugin.meta = {};
    }
    return plugin;
}
function resolveChannelPlugins(registry) {
    const snapshot = getActivePluginChannelRegistrySnapshotFromState();
    const currentRegistry = registry === undefined || registry === snapshot.registry;
    if (currentRegistry && cachedChannelPluginView?.snapshot === snapshot) {
        return cachedChannelPluginView;
    }
    const selectedRegistry = registry ?? snapshot.registry;
    const seen = new Set();
    const byId = new Map();
    const entriesById = new Map();
    if (selectedRegistry && Array.isArray(selectedRegistry.channels)) {
        for (const entry of selectedRegistry.channels) {
            const plugin = coerceLoadedChannelPlugin(entry?.plugin);
            if (!plugin) {
                continue;
            }
            const id = normalizeOptionalString(plugin.id) ?? "";
            if (!id || seen.has(id)) {
                continue;
            }
            // Channel registration is first-wins. Keep its implementation and
            // provenance together so a colliding plugin cannot borrow its authority.
            seen.add(id);
            byId.set(plugin.id, plugin);
            entriesById.set(plugin.id, { ...entry, plugin });
        }
    }
    const sorted = [...byId.values()].toSorted((a, b) => {
        const indexA = CHAT_CHANNEL_ORDER.indexOf(a.id);
        const indexB = CHAT_CHANNEL_ORDER.indexOf(b.id);
        // Explicit plugin order wins; known built-ins keep their product order;
        // unknown extension channels sort after them by id for deterministic lists.
        const orderA = a.meta.order ?? (indexA === -1 ? 999 : indexA);
        const orderB = b.meta.order ?? (indexB === -1 ? 999 : indexB);
        if (orderA !== orderB) {
            return orderA - orderB;
        }
        return a.id.localeCompare(b.id);
    });
    const view = {
        snapshot: currentRegistry ? snapshot : { registry: selectedRegistry, version: 0 },
        sorted,
        byId,
        entriesById,
    };
    if (currentRegistry) {
        // Runtime snapshots invalidate the single process-root registry view.
        cachedChannelPluginView = view;
    }
    return view;
}
/**
 * Lists loaded channel plugins in deterministic display/runtime order.
 */
export function listLoadedChannelPlugins() {
    return resolveChannelPlugins().sorted.slice();
}
/** Lists one exact registry without substituting a pinned or active registry. */
export function listLoadedChannelPluginsForRegistry(registry) {
    return resolveChannelPlugins(registry).sorted.slice();
}
/**
 * Returns a loaded channel plugin by normalized id.
 */
export function getLoadedChannelPluginById(id) {
    const resolvedId = normalizeOptionalString(id) ?? "";
    if (!resolvedId) {
        return undefined;
    }
    return resolveChannelPlugins().byId.get(resolvedId);
}
/** Returns one loaded channel plugin without triggering bundled discovery. */
export function getLoadedChannelPluginForRead(id) {
    return getLoadedChannelPluginById(id);
}
/**
 * Returns the loaded channel registry entry by normalized plugin id.
 */
export function getLoadedChannelPluginEntryById(id) {
    const resolvedId = normalizeOptionalString(id) ?? "";
    if (!resolvedId) {
        return undefined;
    }
    return resolveChannelPlugins().entriesById.get(resolvedId);
}
