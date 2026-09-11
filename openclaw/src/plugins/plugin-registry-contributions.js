/** Loads manifest and installed-index contributions used to build plugin registry snapshots. */
import { normalizeSortedUniqueStringEntries } from "@openclaw/normalization-core/string-normalization";
import { normalizePluginsConfigWithResolverCore, } from "./config-normalization-shared.js";
import { isInstalledPluginEnabled } from "./installed-plugin-index.js";
import { loadPluginManifestRegistryForInstalledIndex } from "./manifest-registry-installed.js";
import { resolvePluginMetadataSnapshot } from "./plugin-metadata-snapshot.js";
import { createPluginRegistryIdNormalizer, } from "./plugin-registry-id-normalizer.js";
import { loadPluginRegistrySnapshot, loadPluginRegistrySnapshotWithMetadata, } from "./plugin-registry-snapshot.js";
export { createPluginRegistryIdNormalizer } from "./plugin-registry-id-normalizer.js";
function normalizeContributionId(value) {
    return value.trim();
}
function collectObjectKeys(value) {
    return value ? Object.keys(value) : [];
}
function collectContractKeys(plugin) {
    const contracts = plugin.contracts;
    if (!contracts) {
        return [];
    }
    return Object.entries(contracts).flatMap(([key, value]) => Array.isArray(value) && value.length > 0 ? [key] : []);
}
function listManifestContractValues(plugin, contract) {
    return plugin.contracts?.[contract] ?? [];
}
function loadManifestContractRecords(params) {
    let records = params.manifestRecords;
    if (!records) {
        const requiresExplicitRegistry = params.index !== undefined ||
            params.preferPersisted === false ||
            params.allowCurrent === false ||
            params.stateDir !== undefined ||
            params.filePath !== undefined ||
            params.pluginIndexFilePath !== undefined ||
            params.installRecords !== undefined ||
            params.candidates !== undefined ||
            params.diagnostics !== undefined ||
            params.discovery !== undefined ||
            params.now !== undefined;
        if (requiresExplicitRegistry) {
            return loadPluginManifestRegistryForPluginRegistry({
                ...params,
                pluginIds: params.onlyPluginIds,
                includeDisabled: true,
            }).plugins;
        }
        records = resolvePluginMetadataSnapshot({
            config: params.config,
            env: params.env,
            ...(params.workspaceDir !== undefined ? { workspaceDir: params.workspaceDir } : {}),
            allowWorkspaceScopedCurrent: params.workspaceDir === undefined,
        }).plugins;
    }
    if (params.onlyPluginIds === undefined) {
        return records;
    }
    const pluginIds = new Set(params.onlyPluginIds);
    return records.filter((record) => pluginIds.has(record.id));
}
function listManifestContributionIds(plugin, contribution) {
    switch (contribution) {
        case "providers":
            return plugin.providers;
        case "channels":
            return plugin.channels;
        case "channelConfigs":
            return collectObjectKeys(plugin.channelConfigs);
        case "setupProviders":
            return plugin.setup?.providers?.map((provider) => provider.id) ?? [];
        case "cliBackends":
            return [...plugin.cliBackends, ...(plugin.setup?.cliBackends ?? [])];
        case "modelCatalogProviders":
            return [
                ...collectObjectKeys(plugin.modelCatalog?.providers),
                ...collectObjectKeys(plugin.modelCatalog?.aliases),
            ];
        case "commandAliases":
            return plugin.commandAliases?.map((alias) => alias.name) ?? [];
        case "contracts":
            return collectContractKeys(plugin);
    }
    return [];
}
function resolveContributionPluginIds(params) {
    if (params.includeDisabled) {
        return params.index.plugins.map((plugin) => plugin.pluginId);
    }
    return params.index.plugins
        .filter((plugin) => isInstalledPluginEnabled(params.index, plugin.pluginId, params.config))
        .map((plugin) => plugin.pluginId);
}
function loadContributionManifestRegistry(params) {
    return loadPluginManifestRegistryForInstalledIndex({
        index: params.index,
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env,
        pluginIds: resolveContributionPluginIds({
            index: params.index,
            includeDisabled: params.includeDisabled,
            config: params.config,
        }),
        includeDisabled: true,
    });
}
function listContributionManifestPlugins(params) {
    const plugins = params.lookUpTable?.plugins;
    if (plugins) {
        const enabledPluginIds = new Set(resolveContributionPluginIds({
            index: params.index,
            includeDisabled: params.includeDisabled,
            config: params.config,
        }));
        return plugins.filter((plugin) => enabledPluginIds.has(plugin.id));
    }
    return loadContributionManifestRegistry({
        ...params,
        index: params.index,
    }).plugins;
}
export function loadPluginManifestRegistryForPluginRegistry(params = {}) {
    const { snapshot: index, manifestRegistry } = loadPluginRegistrySnapshotWithMetadata(params);
    return loadPluginManifestRegistryForInstalledIndex({
        index,
        ...(manifestRegistry ? { manifestRegistry } : {}),
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env,
        pluginIds: params.pluginIds,
        includeDisabled: params.includeDisabled,
        ...(params.bundledChannelConfigCollector
            ? { bundledChannelConfigCollector: params.bundledChannelConfigCollector }
            : {}),
    });
}
export function normalizePluginsConfigWithRegistry(config, index, options = {}) {
    return normalizePluginsConfigWithResolverCore(config, createPluginRegistryIdNormalizer(index, options));
}
export function listPluginContributionIds(params) {
    const index = params.lookUpTable?.index ?? loadPluginRegistrySnapshot(params);
    const plugins = listContributionManifestPlugins({ ...params, index });
    return normalizeSortedUniqueStringEntries(plugins.flatMap((plugin) => listManifestContributionIds(plugin, params.contribution)));
}
export function resolvePluginContributionOwners(params) {
    const index = params.lookUpTable?.index ?? loadPluginRegistrySnapshot(params);
    if (params.lookUpTable && typeof params.matches === "string") {
        const owners = params.lookUpTable.owners[params.contribution].get(params.matches);
        if (!owners) {
            return [];
        }
        const enabledPluginIds = new Set(resolveContributionPluginIds({
            index,
            includeDisabled: params.includeDisabled,
            config: params.config,
        }));
        return normalizeSortedUniqueStringEntries(owners.filter((owner) => enabledPluginIds.has(owner)));
    }
    const matcher = typeof params.matches === "string"
        ? (contributionId) => contributionId === params.matches
        : params.matches;
    const plugins = listContributionManifestPlugins({ ...params, index });
    return normalizeSortedUniqueStringEntries(plugins.flatMap((plugin) => listManifestContributionIds(plugin, params.contribution).some(matcher) ? [plugin.id] : []));
}
export function resolveManifestContractPluginIds(params) {
    return loadManifestContractRecords(params)
        .filter((plugin) => (!params.origin || plugin.origin === params.origin) &&
        listManifestContractValues(plugin, params.contract).length > 0)
        .map((plugin) => plugin.id)
        .toSorted((left, right) => left.localeCompare(right));
}
export function resolveManifestContractOwnerPluginId(params) {
    const normalizedValue = normalizeContributionId(params.value ?? "").toLowerCase();
    if (!normalizedValue) {
        return undefined;
    }
    return loadManifestContractRecords(params).find((plugin) => (!params.origin || plugin.origin === params.origin) &&
        listManifestContractValues(plugin, params.contract).some((candidate) => normalizeContributionId(candidate).toLowerCase() === normalizedValue))?.id;
}
