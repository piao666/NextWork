// Runtime bridge for plugin-provided CLI backends.
import { getActiveRuntimePluginRegistry } from "./active-runtime-registry.js";
/** Resolves CLI backends from the active runtime plugin registry. */
export function resolveRuntimeCliBackends() {
    return (getActiveRuntimePluginRegistry()?.cliBackends ?? []).map((entry) => Object.assign({}, entry.backend, {
        pluginId: entry.pluginId,
        builtWithOpenClawVersion: entry.builtWithOpenClawVersion,
    }));
}
