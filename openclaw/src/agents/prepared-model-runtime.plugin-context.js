import { extractPluginInstallRecordsFromInstalledPluginIndex } from "../plugins/installed-plugin-index-install-records.js";
import { resolvePluginMetadataSnapshot } from "../plugins/plugin-metadata-snapshot.js";
import { setPluginRuntimeLoadContext } from "../plugins/runtime/load-context.js";
import { resolvePluginRuntimeLoadContext } from "../plugins/runtime/load-context.resolve.js";
import { createAgentRuntimeMetadataPluginIdScope } from "./harness/runtime-plugin-load-plan.js";
const emptyPluginDiscovery = { candidates: [], diagnostics: [] };
/** Resolves and attaches the plugin facts owned by one prepared workspace generation. */
export function prepareOwnedPluginLoadContext(input, env, registry, preparedMetadataSnapshot, preferBuiltPluginArtifacts = false) {
    const metadataSnapshot = preparedMetadataSnapshot ??
        resolvePluginMetadataSnapshot({
            config: input.config,
            env,
            ...(input.workspaceDir
                ? { workspaceDir: input.workspaceDir, allowWorkspaceScopedCurrent: true }
                : {}),
            ...(input.loadRuntimePlugins && input.runtimePluginSelections && input.workspaceDir
                ? {
                    pluginIdScope: createAgentRuntimeMetadataPluginIdScope({
                        config: input.config,
                        workspaceDir: input.workspaceDir,
                        selections: input.runtimePluginSelections,
                    }),
                }
                : {}),
        });
    if (!registry) {
        return metadataSnapshot;
    }
    const { config } = input;
    const workspaceDir = metadataSnapshot.workspaceDir ?? input.workspaceDir;
    // The prepared owner already selected the exact metadata generation for this runtime.
    // Missing discovery facts stay empty here instead of reopening cold plugin discovery.
    const discoverySnapshot = metadataSnapshot.discovery
        ? metadataSnapshot
        : { ...metadataSnapshot, discovery: emptyPluginDiscovery };
    const context = {
        ...resolvePluginRuntimeLoadContext({
            config,
            env,
            workspaceDir,
            metadataSnapshot: discoverySnapshot,
            manifestRegistry: metadataSnapshot.manifestRegistry,
            preferBuiltPluginArtifacts,
        }),
        metadataSnapshot,
        installRecords: extractPluginInstallRecordsFromInstalledPluginIndex(metadataSnapshot.index),
    };
    // The prepared registry is the lifecycle-owned carrier; standalone callers keep the cold path.
    setPluginRuntimeLoadContext(registry, context);
    return metadataSnapshot;
}
