/** Resolves plugin config contract metadata for scanners and secret/config policy checks. */
import { normalizeSortedUniqueStringEntries } from "@openclaw/normalization-core/string-normalization";
import { findBundledPluginMetadataById } from "./bundled-plugin-metadata.js";
import { getGatewayPluginMetadataSnapshot } from "./current-plugin-metadata-state.js";
import { discoverOpenClawPlugins } from "./discovery.js";
import { loadPluginManifestRegistryCore, } from "./manifest-registry.js";
import { loadPluginManifestRegistryForPluginRegistry } from "./plugin-registry.js";
export { collectPluginConfigContractMatches } from "./config-contract-matches.js";
/** Resolve config contract metadata for plugin ids through the runtime registry and bundled fallback. */
export function resolvePluginConfigContractsById(params) {
    const matches = new Map();
    const pluginIds = normalizeSortedUniqueStringEntries(params.pluginIds);
    if (pluginIds.length === 0) {
        return matches;
    }
    const fallbackBundledPluginIds = new Set(normalizeSortedUniqueStringEntries(params.fallbackBundledPluginIds));
    const bundledContractFallbacks = new Map();
    const snapshot = params.discovery ? undefined : getGatewayPluginMetadataSnapshot();
    const findBundledConfigContracts = (pluginId) => {
        if (snapshot) {
            return snapshot.bundledManifestRegistry?.plugins.find((plugin) => plugin.id === pluginId)
                ?.configContracts;
        }
        if (bundledContractFallbacks.has(pluginId)) {
            return bundledContractFallbacks.get(pluginId);
        }
        const discovery = params.discovery ??
            discoverOpenClawPlugins({
                workspaceDir: params.workspaceDir,
                env: params.env,
            });
        const registry = loadPluginManifestRegistryCore({
            config: params.config,
            workspaceDir: params.workspaceDir,
            env: params.env,
            candidates: discovery.candidates.filter((candidate) => candidate.origin === "bundled"),
            diagnostics: discovery.diagnostics,
        });
        for (const plugin of registry.plugins) {
            bundledContractFallbacks.set(plugin.id, plugin.configContracts);
        }
        if (bundledContractFallbacks.get(pluginId) === undefined) {
            const bundledMetadata = findBundledPluginMetadataById(pluginId, {
                includeChannelConfigs: false,
                includeSyntheticChannelConfigs: false,
            });
            if (bundledMetadata?.manifest.configContracts) {
                bundledContractFallbacks.set(pluginId, bundledMetadata.manifest.configContracts);
            }
        }
        if (!bundledContractFallbacks.has(pluginId)) {
            bundledContractFallbacks.set(pluginId, undefined);
        }
        return bundledContractFallbacks.get(pluginId);
    };
    const resolvedPluginOrigins = new Map();
    const registry = params.manifestRegistry ??
        snapshot?.manifestRegistry ??
        loadPluginManifestRegistryForPluginRegistry({
            config: params.config,
            workspaceDir: params.workspaceDir,
            env: params.env,
            includeDisabled: true,
        });
    for (const plugin of registry.plugins) {
        if (!pluginIds.includes(plugin.id)) {
            continue;
        }
        resolvedPluginOrigins.set(plugin.id, plugin.origin);
        if (!plugin.configContracts) {
            continue;
        }
        matches.set(plugin.id, {
            origin: plugin.origin,
            configContracts: plugin.configContracts,
        });
    }
    if (params.fallbackToBundledMetadata ?? true) {
        for (const pluginId of pluginIds) {
            const existing = matches.get(pluginId);
            const shouldHydrateBundledMatch = existing &&
                ((params.fallbackToBundledMetadataForResolvedBundled && existing.origin === "bundled") ||
                    (!params.manifestRegistry && fallbackBundledPluginIds.has(pluginId)));
            if (shouldHydrateBundledMatch) {
                const bundledConfigContracts = findBundledConfigContracts(pluginId);
                if (bundledConfigContracts) {
                    // Bundled metadata can carry richer contract declarations than installed registry entries;
                    // installed declarations still win except for bundled secret input coverage.
                    matches.set(pluginId, {
                        origin: fallbackBundledPluginIds.has(pluginId) ? "bundled" : existing.origin,
                        configContracts: {
                            ...bundledConfigContracts,
                            ...existing.configContracts,
                            ...(bundledConfigContracts.secretInputs
                                ? { secretInputs: bundledConfigContracts.secretInputs }
                                : {}),
                        },
                    });
                }
                continue;
            }
            if (matches.has(pluginId)) {
                continue;
            }
            const resolvedOrigin = resolvedPluginOrigins.get(pluginId);
            if (resolvedOrigin &&
                !(params.fallbackToBundledMetadataForResolvedBundled && resolvedOrigin === "bundled") &&
                !fallbackBundledPluginIds.has(pluginId)) {
                continue;
            }
            if (params.manifestRegistry && resolvedOrigin && resolvedOrigin !== "bundled") {
                continue;
            }
            if (params.manifestRegistry && !fallbackBundledPluginIds.has(pluginId)) {
                continue;
            }
            const bundledConfigContracts = findBundledConfigContracts(pluginId);
            if (!bundledConfigContracts) {
                continue;
            }
            matches.set(pluginId, {
                origin: "bundled",
                configContracts: bundledConfigContracts,
            });
        }
    }
    return matches;
}
