import { loadPluginManifestRegistryForInstalledIndex } from "./manifest-registry-installed.js";
function normalizePluginRegistryAlias(value) {
    return value.trim();
}
function normalizePluginRegistryAliasKey(value) {
    return normalizePluginRegistryAlias(value).toLowerCase();
}
function collectObjectKeys(value) {
    return value ? Object.keys(value) : [];
}
function listPluginRegistryNormalizerAliases(plugin) {
    return [
        plugin.id,
        ...(plugin.providers ?? []),
        ...(plugin.channels ?? []),
        ...(plugin.setup?.providers?.map((provider) => provider.id) ?? []),
        ...(plugin.cliBackends ?? []),
        ...(plugin.setup?.cliBackends ?? []),
        ...collectObjectKeys(plugin.modelCatalog?.providers),
        ...collectObjectKeys(plugin.modelCatalog?.aliases),
        ...collectObjectKeys(plugin.providerAuthAliases),
        ...(plugin.legacyPluginIds ?? []),
    ];
}
/** Creates a normalizer that maps provider/channel/catalog aliases back to plugin ids. */
export function createPluginRegistryIdNormalizer(index, options = {}) {
    const aliases = new Map();
    for (const plugin of index.plugins) {
        if (!plugin.pluginId) {
            continue;
        }
        const pluginId = normalizePluginRegistryAlias(plugin.pluginId);
        if (pluginId) {
            aliases.set(normalizePluginRegistryAliasKey(pluginId), plugin.pluginId);
        }
    }
    const registry = options.lookUpTable?.manifestRegistry ??
        options.manifestRegistry ??
        loadPluginManifestRegistryForInstalledIndex({
            index,
            includeDisabled: true,
        });
    for (const plugin of [...registry.plugins].toSorted((left, right) => left.id.localeCompare(right.id))) {
        const pluginId = normalizePluginRegistryAlias(plugin.id);
        if (!pluginId) {
            continue;
        }
        aliases.set(normalizePluginRegistryAliasKey(pluginId), plugin.id);
        for (const alias of listPluginRegistryNormalizerAliases(plugin)) {
            const normalizedAlias = normalizePluginRegistryAlias(alias);
            const normalizedAliasKey = normalizePluginRegistryAliasKey(alias);
            if (normalizedAlias && !aliases.has(normalizedAliasKey)) {
                aliases.set(normalizedAliasKey, pluginId);
            }
        }
    }
    return (pluginId) => {
        const trimmed = normalizePluginRegistryAlias(pluginId);
        return aliases.get(normalizePluginRegistryAliasKey(trimmed)) ?? trimmed;
    };
}
