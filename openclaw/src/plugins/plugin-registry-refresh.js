/** Refreshes the persisted plugin registry for mutation and doctor flows. */
import { refreshPersistedInstalledPluginIndex } from "./installed-plugin-index-store-write.js";
import { resolveControlPlaneRegistryParams, } from "./plugin-registry-snapshot.js";
export function refreshPluginRegistry(params) {
    if (!params.config) {
        return refreshPersistedInstalledPluginIndex(params);
    }
    return refreshPersistedInstalledPluginIndex(resolveControlPlaneRegistryParams(params));
}
