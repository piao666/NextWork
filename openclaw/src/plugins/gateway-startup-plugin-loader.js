import { createGatewayStartupMetadataPluginIdScope } from "./gateway-startup-plugin-metadata.js";
import { resolveGatewayStartupPluginPlanFromRegistry } from "./gateway-startup-plugin-plan.js";
import { resolvePluginMetadataSnapshot, } from "./plugin-metadata-snapshot.js";
export function resolveChannelPluginIds(params) {
    return [...loadGatewayStartupPluginPlan(params).channelPluginIds];
}
export function resolveGatewayStartupPluginIdsFromRegistry(params) {
    return [...resolveGatewayStartupPluginPlanFromRegistry(params).pluginIds];
}
export function loadGatewayStartupPluginPlanWithMetadata(params) {
    const snapshotConfig = params.activationSourceConfig ?? params.config;
    // Activation may change, but a supplied inventory still belongs to its boot.
    const metadataSnapshot = params.metadataSnapshot ??
        resolvePluginMetadataSnapshot({
            config: snapshotConfig,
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
                workerProviderIds: params.workerProviderIds ?? [],
                ...(params.platform !== undefined ? { platform: params.platform } : {}),
                ...(params.ambientEnvTriggers !== undefined
                    ? { ambientEnvTriggers: params.ambientEnvTriggers }
                    : {}),
            }),
        });
    const plan = resolveGatewayStartupPluginPlanFromRegistry({
        config: params.config,
        ...(params.activationSourceConfig !== undefined
            ? { activationSourceConfig: params.activationSourceConfig }
            : {}),
        env: params.env,
        index: metadataSnapshot.index,
        manifestRegistry: metadataSnapshot.manifestRegistry,
        discovery: metadataSnapshot.discovery,
        workerProviderIds: params.workerProviderIds ?? [],
        platform: params.platform,
        ambientEnvTriggers: params.ambientEnvTriggers,
    });
    return { plan, metadataSnapshot };
}
export function loadGatewayStartupPluginPlan(params) {
    return loadGatewayStartupPluginPlanWithMetadata(params).plan;
}
