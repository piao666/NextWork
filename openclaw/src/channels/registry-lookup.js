// Cached lookup view for active channel plugin registry entries and aliases.
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { getActivePluginChannelRegistrySnapshotFromState } from "../plugins/runtime-channel-state.js";
let registeredChannelPluginLookup;
function setLookupEntry(map, key, entry) {
    if (key && !map.has(key)) {
        map.set(key, entry);
    }
}
function buildRegisteredChannelPluginLookup() {
    const { registry, version } = getActivePluginChannelRegistrySnapshotFromState();
    const channels = Array.isArray(registry?.channels) ? registry.channels : undefined;
    const channelCount = channels?.length ?? 0;
    const cached = registeredChannelPluginLookup;
    if (cached &&
        cached.registry === registry &&
        cached.channels === channels &&
        cached.channelCount === channelCount &&
        cached.version === version) {
        return cached;
    }
    const entries = channelCount > 0 ? channels : [];
    const byKey = new Map();
    const byId = new Map();
    for (const entry of entries) {
        const id = normalizeOptionalLowercaseString(entry.plugin.id ?? "");
        setLookupEntry(byKey, id, entry);
        setLookupEntry(byId, id, entry);
    }
    // Canonical ids are registered first so aliases can never shadow them.
    for (const entry of entries) {
        for (const alias of entry.plugin.meta?.aliases ?? []) {
            setLookupEntry(byKey, normalizeOptionalLowercaseString(alias), entry);
        }
    }
    registeredChannelPluginLookup = {
        registry,
        channels,
        channelCount,
        version,
        entries,
        byKey,
        byId,
    };
    return registeredChannelPluginLookup;
}
/** Lists active channel plugin registrations from the current registry snapshot. */
export function listRegisteredChannelPluginEntries() {
    return buildRegisteredChannelPluginLookup().entries;
}
/** Finds an active channel plugin registration by normalized id or alias. */
export function findRegisteredChannelPluginEntry(normalizedKey) {
    return buildRegisteredChannelPluginLookup().byKey.get(normalizedKey);
}
/** Finds an active channel plugin registration by its canonical plugin id. */
export function findRegisteredChannelPluginEntryById(id) {
    const normalizedId = normalizeOptionalLowercaseString(id);
    if (!normalizedId) {
        return undefined;
    }
    return buildRegisteredChannelPluginLookup().byId.get(normalizedId);
}
