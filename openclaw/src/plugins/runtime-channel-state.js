import { PLUGIN_REGISTRY_STATE } from "./runtime-state-key.js";
let activePluginChannelRegistrySnapshot;
/** Returns a snapshot of the process-root plugin registry. */
export function getActivePluginChannelRegistrySnapshotFromState() {
    const state = globalThis[PLUGIN_REGISTRY_STATE];
    const registry = state?.activeRegistry ?? null;
    const version = state?.activeVersion ?? 0;
    const cached = activePluginChannelRegistrySnapshot;
    if (cached && cached.registry === registry && cached.version === version) {
        return cached;
    }
    const snapshot = { registry, version };
    activePluginChannelRegistrySnapshot = snapshot;
    return snapshot;
}
/** Returns the active plugin channel registry from global runtime state. */
export function getActivePluginChannelRegistryFromState() {
    return getActivePluginChannelRegistrySnapshotFromState().registry;
}
/** Returns the active plugin channel registry version from global runtime state. */
export function getActivePluginChannelRegistryVersionFromState() {
    return getActivePluginChannelRegistrySnapshotFromState().version;
}
