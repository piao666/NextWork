import { PLUGIN_REGISTRY_STATE } from "./runtime-state-key.js";
// Stores plugin runtime registry state for the current process lifecycle.
import { getActivePluginRegistryWorkspaceDirFromStateCore } from "./runtime-workspace-state.js";
export { PLUGIN_REGISTRY_STATE };
export function getPluginRegistryState() {
    return globalThis[PLUGIN_REGISTRY_STATE];
}
export function getActivePluginRegistryWorkspaceDirFromState() {
    return getActivePluginRegistryWorkspaceDirFromStateCore();
}
