import { applyPluginAutoEnable } from "../config/plugin-auto-enable.js";
import { adoptRuntimeContextEngineRegistrations } from "../context-engine/registry.js";
import { listLoadedRuntimePluginIds, listRuntimePluginIdsFromRegistry, registryContainsRuntimePluginIds, } from "../plugins/active-runtime-registry.js";
import { normalizePluginsConfig } from "../plugins/config-state.js";
import { extractPluginInstallRecordsFromInstalledPluginIndex } from "../plugins/installed-plugin-index-install-records.js";
import { loadPluginRegistryHandle } from "../plugins/loader.js";
import { adoptRuntimeMemoryRegistrations } from "../plugins/memory-state.js";
import { loadPluginMetadataSnapshot } from "../plugins/plugin-metadata-snapshot.js";
import { getActivePluginRegistry, getActivePluginRegistryWorkspaceDir, } from "../plugins/runtime.js";
import { getPluginRuntimeGatewayRequestScope, withPluginRuntimeRegistryScope, } from "../plugins/runtime/gateway-request-scope.js";
import { adoptRuntimeWidgetPresenterRegistrations } from "../plugins/widget-presenters.js";
import { resolveUserPath } from "../utils.js";
import { resolveAgentRuntimePluginLoadPlan, resolveAgentRuntimePluginSelections, } from "./harness/runtime-plugin-load-plan.js";
function resolveAgentRuntimePluginRegistryLoad(params) {
    const requestedWorkspaceDir = typeof params.workspaceDir === "string" && params.workspaceDir.trim()
        ? resolveUserPath(params.workspaceDir)
        : undefined;
    if (params.config && !normalizePluginsConfig(params.config.plugins).enabled) {
        return {
            loadOptions: {
                config: params.config,
                activationSourceConfig: params.config,
                ...(params.env ? { env: params.env } : {}),
                workspaceDir: requestedWorkspaceDir,
                onlyPluginIds: [],
                runtimeOptions: params.allowGatewaySubagentBinding
                    ? { allowGatewaySubagentBinding: true }
                    : undefined,
            },
        };
    }
    const metadataSnapshot = params.metadataSnapshot ??
        loadPluginMetadataSnapshot({
            config: params.config ?? {},
            env: params.env ?? process.env,
            ...(requestedWorkspaceDir ? { workspaceDir: requestedWorkspaceDir } : {}),
        });
    const workspaceDir = metadataSnapshot.workspaceDir ?? requestedWorkspaceDir;
    const metadataLoadOptions = {
        ...(metadataSnapshot.discovery ? { discovery: metadataSnapshot.discovery } : {}),
        installRecords: extractPluginInstallRecordsFromInstalledPluginIndex(metadataSnapshot.index),
        manifestRegistry: metadataSnapshot.manifestRegistry,
        ...(params.preferBuiltPluginArtifacts ? { preferBuiltPluginArtifacts: true } : {}),
        ...(workspaceDir ? { workspaceDir } : {}),
    };
    const requestPluginRegistry = getPluginRuntimeGatewayRequestScope()?.pluginRegistry;
    // Gateway-hosted fall-through must not cold-load every plugin (30-45s event-loop convoy);
    // startup runtime plugin ids plus selected run owners bound the registry scope.
    const activePluginIds = listLoadedRuntimePluginIds();
    const startupPluginIds = params.basePluginIds !== undefined
        ? [...params.basePluginIds]
        : requestPluginRegistry
            ? listRuntimePluginIdsFromRegistry(requestPluginRegistry)
            : metadataSnapshot.pluginIds
                ? [...metadataSnapshot.pluginIds]
                : activePluginIds.length > 0
                    ? activePluginIds
                    : undefined;
    const planParams = {
        config: params.config,
        workspaceDir: workspaceDir ?? process.cwd(),
        ...(startupPluginIds === undefined ? {} : { basePluginIds: startupPluginIds }),
        selections: resolveAgentRuntimePluginSelections(params.config, params.selections ?? []),
        metadataSnapshot,
    };
    const plan = resolveAgentRuntimePluginLoadPlan(planParams);
    return {
        loadOptions: {
            config: plan.config,
            ...(plan.config ? { activationSourceConfig: plan.config } : {}),
            ...(params.env ? { env: params.env } : {}),
            ...metadataLoadOptions,
            ...(startupPluginIds === undefined || plan.pluginIds === undefined
                ? {}
                : { onlyPluginIds: plan.pluginIds }),
            ...(startupPluginIds === undefined ? {} : { channelPluginLoadIntent: "full" }),
            runtimeOptions: params.allowGatewaySubagentBinding
                ? { allowGatewaySubagentBinding: true }
                : undefined,
        },
    };
}
/** Loads the registry handle owned by an agent prepared-runtime generation. */
export function loadAgentRuntimePluginRegistryHandle(params) {
    const load = resolveAgentRuntimePluginRegistryLoad(params);
    if (params.reusableRegistry &&
        load.loadOptions.onlyPluginIds !== undefined &&
        registryContainsRuntimePluginIds(params.reusableRegistry, load.loadOptions.onlyPluginIds)) {
        return params.reusableRegistry;
    }
    // Discovery-only load: full mode can replace process-global sandbox backends.
    // Adopt full-only runtime capabilities from the matching composition-root owners.
    const pluginRegistry = loadPluginRegistryHandle({ ...load.loadOptions, activate: false });
    const activeRegistry = getActivePluginRegistry();
    if (!activeRegistry) {
        return pluginRegistry;
    }
    return adoptRuntimeWidgetPresenterRegistrations(adoptRuntimeContextEngineRegistrations(pluginRegistry, activeRegistry), activeRegistry);
}
/** Binds a scoped plugin generation when a direct host has no Gateway owner. */
export async function withAgentPluginRegistry(params) {
    if (getPluginRuntimeGatewayRequestScope()?.pluginRegistry) {
        return await params.run();
    }
    const metadataSnapshot = normalizePluginsConfig(params.config.plugins).enabled
        ? loadPluginMetadataSnapshot({
            config: params.config,
            env: process.env,
            workspaceDir: params.workspaceDir,
        })
        : undefined;
    const pluginRegistry = loadAgentRuntimePluginRegistryHandle({
        basePluginIds: [],
        config: params.config,
        ...(metadataSnapshot ? { metadataSnapshot } : {}),
        workspaceDir: params.workspaceDir,
    });
    const activeRegistry = getActivePluginRegistry();
    const scopedRegistry = activeRegistry &&
        metadataSnapshot &&
        getActivePluginRegistryWorkspaceDir() === resolveUserPath(params.workspaceDir)
        ? adoptRuntimeMemoryRegistrations(pluginRegistry, activeRegistry, applyPluginAutoEnable({
            config: params.config,
            env: process.env,
            discovery: metadataSnapshot.discovery,
            manifestRegistry: metadataSnapshot.manifestRegistry,
        }).config)
        : pluginRegistry;
    return await withPluginRuntimeRegistryScope(scopedRegistry, params.run);
}
