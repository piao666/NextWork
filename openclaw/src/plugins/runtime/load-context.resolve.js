// Resolves config and metadata before publishing prepared plugin runtime load facts.
import { getRuntimeConfig } from "../../config/config.js";
import { resolveConfigWidePluginMetadataSnapshot } from "../../config/io.plugin-metadata.js";
import { applyPluginAutoEnable } from "../../config/plugin-auto-enable.js";
import { resolvePluginActivationSourceConfig } from "../activation-source-config.js";
import { resolvePluginControlPlaneWorkspace } from "../control-plane-workspace.js";
import { extractPluginInstallRecordsFromInstalledPluginIndex } from "../installed-plugin-index-install-records.js";
import { projectPluginMetadataSnapshot, resolvePluginMetadataSnapshot, } from "../plugin-metadata-snapshot.js";
import { createPluginRuntimeLoaderLogger } from "./load-context.js";
/** Resolves config, manifests, install records, and auto-enable state for runtime loads. */
export function resolvePluginRuntimeLoadContext(options) {
    const env = options?.env ?? process.env;
    const rawConfig = options?.config ?? getRuntimeConfig();
    const rawWorkspaceDir = resolvePluginControlPlaneWorkspace({
        config: rawConfig,
        env,
        workspaceDir: options?.workspaceDir,
    }).workspaceDir;
    const resolveMetadataSnapshot = (params) => {
        if (options?.workspaceDir === undefined) {
            return projectPluginMetadataSnapshot(resolveConfigWidePluginMetadataSnapshot({ config: params.config, env }), options?.onlyPluginIds);
        }
        const snapshot = resolvePluginMetadataSnapshot({
            config: params.config,
            env,
            workspaceDir: rawWorkspaceDir,
            allowWorkspaceScopedCurrent: true,
            ...(params.index ? { index: params.index } : {}),
            ...(options?.onlyPluginIds !== undefined ? { pluginIds: options.onlyPluginIds } : {}),
        });
        return snapshot;
    };
    const initialMetadataSnapshot = options?.metadataSnapshot ??
        (options?.manifestRegistry === undefined
            ? resolveMetadataSnapshot({ config: rawConfig })
            : undefined);
    const manifestRegistry = options?.manifestRegistry ?? initialMetadataSnapshot?.manifestRegistry;
    const activationSourceConfig = resolvePluginActivationSourceConfig({
        config: rawConfig,
        activationSourceConfig: options?.activationSourceConfig,
    });
    const autoEnabled = applyPluginAutoEnable({
        config: rawConfig,
        env,
        manifestRegistry,
        discovery: initialMetadataSnapshot?.discovery,
    });
    const config = autoEnabled.config;
    const workspaceDir = resolvePluginControlPlaneWorkspace({
        config,
        env,
        workspaceDir: options?.workspaceDir,
    }).workspaceDir;
    const metadataSnapshot = initialMetadataSnapshot;
    const finalManifestRegistry = options?.manifestRegistry ?? metadataSnapshot?.manifestRegistry;
    const installRecords = metadataSnapshot
        ? extractPluginInstallRecordsFromInstalledPluginIndex(metadataSnapshot.index)
        : undefined;
    return {
        rawConfig,
        config,
        activationSourceConfig,
        autoEnabledReasons: autoEnabled.autoEnabledReasons,
        workspaceDir,
        env,
        logger: options?.logger ?? createPluginRuntimeLoaderLogger(),
        ...(finalManifestRegistry ? { manifestRegistry: finalManifestRegistry } : {}),
        ...(metadataSnapshot ? { metadataSnapshot } : {}),
        installRecords,
        preferBuiltPluginArtifacts: options?.preferBuiltPluginArtifacts === true,
    };
}
