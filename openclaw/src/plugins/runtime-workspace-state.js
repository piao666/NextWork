// Shares plugin runtime workspace state across module reloads.
import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import { PLUGIN_REGISTRY_STATE } from "./runtime-state-key.js";
const PINNED_PLUGIN_REGISTRY_WORKSPACE_KEY = Symbol.for("openclaw.pinnedPluginRegistryWorkspaceDir");
const pinnedWorkspaceDirStorage = resolveGlobalSingleton(PINNED_PLUGIN_REGISTRY_WORKSPACE_KEY, () => new AsyncLocalStorage());
/** Reads the active plugin registry workspace directory from global runtime state,
 *  respecting any pinned workspace from the current async context. */
export function getActivePluginRegistryWorkspaceDirFromStateCore() {
    const pinned = pinnedWorkspaceDirStorage.getStore();
    if (pinned) {
        return pinned.workspaceDir;
    }
    return (globalThis[PLUGIN_REGISTRY_STATE]?.workspaceDir ?? undefined);
}
/**
 * Pin the active plugin-registry workspace dir for the duration of `fn`.
 * While pinned, calls to `getActivePluginRegistryWorkspaceDirFromStateCore()` return
 * the snapshot taken at pin time, ignoring concurrent mutations from other
 * agent turns or crons. This prevents per-row memo-busting in operations that
 * iterate over many rows (e.g. sessions.list).
 */
export function withPinnedActivePluginRegistryWorkspaceDir(fn) {
    if (pinnedWorkspaceDirStorage.getStore()) {
        // Already pinned in an outer scope — reuse it.
        return fn();
    }
    const workspaceDir = globalThis[PLUGIN_REGISTRY_STATE]?.workspaceDir ?? undefined;
    return pinnedWorkspaceDirStorage.run({ workspaceDir }, fn);
}
