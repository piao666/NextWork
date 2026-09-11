import { createGatewayStartupMetadataPluginIdScope, resolveGatewayStartupPluginPlanFromRegistry, } from "./channel-plugin-ids.js";
import { resolvePluginMetadataSnapshot, } from "./plugin-metadata-snapshot.js";
import { normalizeWorkerProviderIds } from "./worker-provider-id.js";
export function loadPluginLookUpTable(params) {
    const requestedSnapshotConfig = params.activationSourceConfig ?? params.config;
    const workerProviderIds = normalizeWorkerProviderIds(params.workerProviderIds ?? []);
    const metadataSnapshot = 
    // A caller-prepared inventory is authoritative. Startup activation selects
    // from it; policy changes never authorize discovering a replacement graph.
    params.metadataSnapshot ??
        resolvePluginMetadataSnapshot({
            config: requestedSnapshotConfig,
            workspaceDir: params.workspaceDir,
            env: params.env,
            allowWorkspaceScopedCurrent: params.workspaceDir === undefined,
            ...(params.index ? { index: params.index } : {}),
            pluginIdScope: createGatewayStartupMetadataPluginIdScope({
                config: params.config,
                ...(params.activationSourceConfig !== undefined
                    ? { activationSourceConfig: params.activationSourceConfig }
                    : {}),
                env: params.env,
                workerProviderIds,
                ambientEnvTriggers: params.ambientEnvTriggers,
            }),
        });
    const { index, manifestRegistry } = metadataSnapshot;
    const startupPlanStartedAt = performance.now();
    const startup = resolveGatewayStartupPluginPlanFromRegistry({
        config: params.config,
        ...(params.activationSourceConfig !== undefined
            ? { activationSourceConfig: params.activationSourceConfig }
            : {}),
        env: params.env,
        index,
        manifestRegistry,
        discovery: metadataSnapshot.discovery,
        workerProviderIds,
        ambientEnvTriggers: params.ambientEnvTriggers,
    });
    const startupPlanMs = performance.now() - startupPlanStartedAt;
    return {
        ...metadataSnapshot,
        startup,
        workerProviderIds,
        metrics: {
            ...metadataSnapshot.metrics,
            startupPlanMs,
            totalMs: metadataSnapshot.metrics.totalMs + startupPlanMs,
            startupPluginCount: startup.pluginIds.length,
        },
    };
}
