/** Registry-owned message-tool metadata prepared once per channel registry generation. */
import { listLoadedChannelPluginsForRegistry } from "../channels/plugins/registry-loaded.js";
import { getActivePluginChannelRegistrySnapshotFromState, } from "./runtime-channel-state.js";
const catalogsByRegistry = new WeakMap();
const latestCatalogByRegistry = new WeakMap();
function selectedRegistry(snapshot) {
    return snapshot.registry ?? undefined;
}
/** Settles the catalog after the process-root registry changes. */
export function settlePreparedMessageToolCatalog(preparedRegistry, preparedVersion) {
    const snapshot = preparedRegistry && preparedVersion !== undefined
        ? undefined
        : getActivePluginChannelRegistrySnapshotFromState();
    const registry = preparedRegistry ?? (snapshot ? selectedRegistry(snapshot) : undefined);
    if (!registry) {
        return undefined;
    }
    const version = preparedVersion ?? snapshot?.version ?? 0;
    let catalogs = catalogsByRegistry.get(registry);
    const existing = catalogs?.get(version);
    if (existing) {
        return existing;
    }
    const channels = Object.freeze(listLoadedChannelPluginsForRegistry(registry).map((plugin) => Object.freeze({
        id: plugin.id,
        ...(plugin.actions ? { actions: plugin.actions } : {}),
        reconcilesUnknownSend: plugin.message?.durableFinal?.capabilities?.reconcileUnknownSend === true &&
            typeof plugin.message.durableFinal.reconcileUnknownSend === "function",
    })));
    const byId = new Map(channels.map((entry) => [entry.id, entry]));
    const catalog = Object.freeze({
        version,
        channels,
        getChannel: (id) => byId.get(id),
    });
    if (!catalogs) {
        catalogs = new Map();
        catalogsByRegistry.set(registry, catalogs);
    }
    catalogs.set(version, catalog);
    latestCatalogByRegistry.set(registry, catalog);
    return catalog;
}
/** Returns the catalog for the active channel generation without rebuilding it. */
export function getPreparedMessageToolCatalog() {
    const snapshot = getActivePluginChannelRegistrySnapshotFromState();
    const registry = selectedRegistry(snapshot);
    if (!registry) {
        return undefined;
    }
    return catalogsByRegistry.get(registry)?.get(snapshot.version);
}
/** Returns the catalog settled for one exact runtime registry generation. */
export function getPreparedMessageToolCatalogForRegistry(registry) {
    return latestCatalogByRegistry.get(registry);
}
