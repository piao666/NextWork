// Shares web-provider plugin resolution helpers without eager runtime imports.
import { resolveBundledCompatActivationInputs } from "./activation-context.js";
import { getCurrentPluginMetadataSnapshot } from "./current-plugin-metadata-snapshot.js";
import { loadManifestMetadataSnapshot } from "./manifest-contract-eligibility.js";
import { createPluginIdScopeSet, normalizePluginIdScope } from "./plugin-scope.js";
function pluginManifestDeclaresProviderConfig(record, configKey, contract) {
    if ((record.contracts?.[contract]?.length ?? 0) > 0) {
        return true;
    }
    const configUiHintKeys = Object.keys(record.configUiHints ?? {});
    if (configUiHintKeys.some((key) => key === configKey || key.startsWith(`${configKey}.`))) {
        return true;
    }
    const properties = record.configSchema?.properties;
    return typeof properties === "object" && properties !== null && configKey in properties;
}
function loadInstalledWebProviderManifestRecords(params) {
    const records = params.manifestRecords ??
        loadManifestMetadataSnapshot({
            config: params.config,
            workspaceDir: params.workspaceDir,
            env: params.env ?? process.env,
        }).plugins;
    const pluginIdSet = createPluginIdScopeSet(params.pluginIds);
    return pluginIdSet ? records.filter((plugin) => pluginIdSet.has(plugin.id)) : records;
}
/** Returns only plugin ids for manifest-declared web provider candidates. */
export function resolveManifestDeclaredWebProviderCandidatePluginIds(params) {
    return resolveManifestDeclaredWebProviderCandidates(params).pluginIds;
}
/** Resolves manifest-declared web provider candidates without importing plugin runtime code. */
export function resolveManifestDeclaredWebProviderCandidates(params) {
    const scopedPluginIds = normalizePluginIdScope(params.onlyPluginIds);
    if (scopedPluginIds?.length === 0) {
        return { pluginIds: [] };
    }
    const onlyPluginIdSet = createPluginIdScopeSet(scopedPluginIds);
    const manifestRecords = params.manifestRecords ??
        loadInstalledWebProviderManifestRecords({
            config: params.config,
            workspaceDir: params.workspaceDir,
            env: params.env,
            pluginIds: scopedPluginIds,
        });
    const ids = manifestRecords
        .filter((plugin) => (!params.origin || plugin.origin === params.origin) &&
        // Sandboxed web tools may run bundled providers or a verified official install,
        // never an arbitrary workspace or external plugin with the same contract.
        (!params.sandboxed ||
            plugin.origin === "bundled" ||
            plugin.trustedOfficialInstall === true) &&
        (!onlyPluginIdSet || onlyPluginIdSet.has(plugin.id)) &&
        pluginManifestDeclaresProviderConfig(plugin, params.configKey, params.contract))
        .map((plugin) => plugin.id)
        .toSorted((left, right) => left.localeCompare(right));
    if (ids.length > 0) {
        return { pluginIds: ids, manifestRecords };
    }
    // Unscoped resolution falls back to runtime registry loading; scoped/origin-filtered
    // calls must return an explicit empty candidate set instead.
    if (params.origin || params.sandboxed || scopedPluginIds !== undefined) {
        return { pluginIds: [], manifestRecords };
    }
    return { pluginIds: undefined, manifestRecords };
}
function resolveBundledWebProviderCompatPluginIds(params) {
    return loadInstalledWebProviderManifestRecords(params)
        .filter((plugin) => plugin.origin === "bundled" && (plugin.contracts?.[params.contract]?.length ?? 0) > 0)
        .map((plugin) => plugin.id)
        .toSorted((left, right) => left.localeCompare(right));
}
/** Builds bundled-plugin activation config for provider families with legacy enablement defaults. */
export function resolveBundledWebProviderResolutionConfig(params) {
    const currentSnapshot = getCurrentPluginMetadataSnapshot({
        config: params.config,
        env: params.env,
        workspaceDir: params.workspaceDir,
        allowWorkspaceScopedSnapshot: true,
    });
    let manifestRecords = params.manifestRecords ?? currentSnapshot?.plugins;
    const activation = resolveBundledCompatActivationInputs({
        rawConfig: params.config,
        env: params.env,
        workspaceDir: params.workspaceDir,
        applyAutoEnable: true,
        ...(manifestRecords
            ? { manifestRegistry: { plugins: [...manifestRecords], diagnostics: [] } }
            : {}),
        ...(currentSnapshot?.discovery ? { discovery: currentSnapshot.discovery } : {}),
        resolveBundledPluginIds: (compatParams) => {
            manifestRecords ??= loadInstalledWebProviderManifestRecords({
                config: params.config,
                workspaceDir: params.workspaceDir,
                env: params.env,
            });
            return resolveBundledWebProviderCompatPluginIds({
                contract: params.contract,
                ...compatParams,
                manifestRecords,
            });
        },
    });
    return {
        config: activation.config,
        activationSourceConfig: activation.activationSourceConfig,
        autoEnabledReasons: activation.autoEnabledReasons,
        manifestRecords,
    };
}
/** Adds plugin ids to registry provider records, applies an optional plugin scope, then sorts. */
export function mapRegistryProviders(params) {
    const onlyPluginIdSet = createPluginIdScopeSet(normalizePluginIdScope(params.onlyPluginIds));
    return params.sortProviders(params.entries
        .filter((entry) => !onlyPluginIdSet || onlyPluginIdSet.has(entry.pluginId))
        .map((entry) => Object.assign({}, entry.provider, { pluginId: entry.pluginId })));
}
