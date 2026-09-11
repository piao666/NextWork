import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
import { withPluginMetadataSnapshotScope } from "../current-plugin-metadata-snapshot.js";
import { createEmptyPluginRegistry } from "../registry-empty.js";
import { withPluginRuntimeRegistryScope } from "./gateway-request-scope.js";
const PLUGIN_RUNTIME_GENERATION_REGISTRY_SCOPE_KEY = Symbol.for("openclaw.pluginRuntimeGenerationRegistryScope");
const pluginRuntimeGenerationRegistryScope = resolveGlobalSingleton(PLUGIN_RUNTIME_GENERATION_REGISTRY_SCOPE_KEY, () => new AsyncLocalStorage());
/** Carries one prepared plugin generation through all nested runtime lookups. */
export function withPluginRuntimeGenerationScope(generation, run) {
    const pluginRegistry = generation.pluginRegistry ?? createEmptyPluginRegistry();
    return withPluginMetadataSnapshotScope(generation.metadataSnapshot, () => pluginRuntimeGenerationRegistryScope.run(pluginRegistry, () => withPluginRuntimeRegistryScope(pluginRegistry, run)), {
        config: generation.config,
        trustConfigIdentity: true,
        ...(generation.metadataSnapshot.workspaceDir
            ? { workspaceDir: generation.metadataSnapshot.workspaceDir }
            : {}),
    });
}
/** Exact registry owned by the prepared generation, when one is active. */
export function getPluginRuntimeGenerationRegistry() {
    return pluginRuntimeGenerationRegistryScope.getStore();
}
