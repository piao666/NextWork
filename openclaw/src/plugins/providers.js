// Registers provider plugins into the provider registry.
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { sortUniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { splitTrailingAuthProfile } from "../agents/model-ref-profile.js";
import { compileSafeRegex } from "../security/safe-regex.js";
import { resolveEffectivePluginActivationState } from "./config-state.js";
import { getCurrentPluginMetadataSnapshot } from "./current-plugin-metadata-snapshot.js";
import { isPluginEnabledByDefaultForPlatform } from "./default-enablement.js";
import { isActivatedManifestOwner, passesManifestOwnerBasePolicy, } from "./manifest-owner-policy.js";
import { loadPluginManifestRegistryForInstalledIndex } from "./manifest-registry-installed.js";
import { loadPluginRegistrySnapshot, normalizePluginsConfigWithRegistry, } from "./plugin-registry.js";
import { createPluginIdScopeSet } from "./plugin-scope.js";
function loadProviderRegistrySnapshot(params) {
    if (params.registry) {
        return params.registry;
    }
    return loadPluginRegistrySnapshot({
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env,
    });
}
function loadScopedProviderRegistry(params) {
    return {
        registry: loadProviderRegistrySnapshot(params),
        onlyPluginIdSet: createPluginIdScopeSet(params.onlyPluginIds),
    };
}
function listRegistryPluginIds(registry, predicate) {
    return registry.plugins
        .filter(predicate)
        .map((plugin) => plugin.pluginId)
        .toSorted((left, right) => left.localeCompare(right));
}
function resolveProviderSurfacePluginIdSet(params) {
    return new Set(resolveManifestRegistry({
        ...params,
        includeDisabled: true,
    }).plugins.flatMap((plugin) => (plugin.providers.length > 0 ? [plugin.id] : [])));
}
function pluginOwnsProviderRef(plugin, normalizedProvider) {
    if (plugin.providers.some((providerId) => normalizeProviderId(providerId) === normalizedProvider)) {
        return true;
    }
    for (const [rawAlias, target] of Object.entries(plugin.providerAuthAliases ?? {})) {
        const alias = normalizeProviderId(rawAlias);
        const targetProvider = normalizeProviderId(target);
        if (alias === normalizedProvider &&
            targetProvider &&
            plugin.providers.some((providerId) => normalizeProviderId(providerId) === targetProvider)) {
            return true;
        }
    }
    for (const [rawAlias, target] of Object.entries(plugin.modelCatalog?.aliases ?? {})) {
        const alias = normalizeProviderId(rawAlias);
        const targetProvider = normalizeProviderId(target.provider);
        if (alias === normalizedProvider &&
            targetProvider &&
            plugin.providers.some((providerId) => normalizeProviderId(providerId) === targetProvider)) {
            return true;
        }
    }
    return false;
}
function resolvesRuntimeModelCatalogAugment(plugin) {
    return (plugin.modelCatalog?.runtimeAugment === true ||
        (plugin.origin !== "bundled" && plugin.providers.length > 0));
}
function resolveProviderOwnerPluginIds(params) {
    if (params.pluginIds.length === 0) {
        return [];
    }
    const pluginIdSet = new Set(params.pluginIds);
    const registry = loadProviderRegistrySnapshot(params);
    const normalizedConfig = normalizePluginsConfigWithRegistry(params.config?.plugins, registry, {
        manifestRegistry: params.manifestRegistry,
    });
    return listRegistryPluginIds(registry, (plugin) => pluginIdSet.has(plugin.pluginId) && params.isEligible(plugin, normalizedConfig));
}
function resolveEffectiveRegistryPluginActivation(params) {
    return resolveEffectivePluginActivationState({
        id: params.plugin.pluginId,
        origin: params.plugin.origin,
        config: params.normalizedConfig,
        rootConfig: params.rootConfig,
        enabledByDefault: isPluginEnabledByDefaultForPlatform(params.plugin),
    });
}
function toManifestOwnerRecord(plugin) {
    return {
        id: plugin.pluginId,
        origin: plugin.origin,
        enabledByDefault: isPluginEnabledByDefaultForPlatform(plugin),
    };
}
export function resolveBundledProviderCompatPluginIds(params) {
    if (params.manifestRegistry) {
        const onlyPluginIdSet = createPluginIdScopeSet(params.onlyPluginIds);
        return params.manifestRegistry.plugins
            .filter((plugin) => plugin.origin === "bundled" &&
            plugin.providers.length > 0 &&
            (!onlyPluginIdSet || onlyPluginIdSet.has(plugin.id)))
            .map((plugin) => plugin.id)
            .toSorted((left, right) => left.localeCompare(right));
    }
    const { registry, onlyPluginIdSet } = loadScopedProviderRegistry(params);
    const providerSurfacePluginIds = resolveProviderSurfacePluginIdSet({ ...params, registry });
    return listRegistryPluginIds(registry, (plugin) => plugin.origin === "bundled" &&
        providerSurfacePluginIds.has(plugin.pluginId) &&
        (!onlyPluginIdSet || onlyPluginIdSet.has(plugin.pluginId)));
}
export function resolveEnabledProviderPluginIds(params) {
    const { registry, onlyPluginIdSet } = loadScopedProviderRegistry(params);
    const providerSurfacePluginIds = resolveProviderSurfacePluginIdSet({ ...params, registry });
    const normalizedConfig = normalizePluginsConfigWithRegistry(params.config?.plugins, registry, {
        manifestRegistry: params.manifestRegistry,
    });
    return listRegistryPluginIds(registry, (plugin) => providerSurfacePluginIds.has(plugin.pluginId) &&
        (!onlyPluginIdSet || onlyPluginIdSet.has(plugin.pluginId)) &&
        resolveEffectiveRegistryPluginActivation({
            plugin,
            normalizedConfig,
            rootConfig: params.config,
        }).activated);
}
export function resolveExternalAuthProfileProviderPluginIds(params) {
    return resolveRegistryManifestContractPluginIds({
        ...params,
        contract: "externalAuthProviders",
    });
}
function resolveRegistryManifestContractPluginIds(params) {
    const { registry, onlyPluginIdSet } = loadScopedProviderRegistry(params);
    return resolveManifestRegistry({
        ...params,
        registry,
        includeDisabled: true,
    })
        .plugins.filter((plugin) => {
        if (params.origin && plugin.origin !== params.origin) {
            return false;
        }
        if (onlyPluginIdSet && !onlyPluginIdSet.has(plugin.id)) {
            return false;
        }
        return ((plugin.contracts?.[params.contract] ?? [])
            .length > 0);
    })
        .map((plugin) => plugin.id)
        .toSorted((left, right) => left.localeCompare(right));
}
export function resolveDiscoveredProviderPluginIds(params) {
    const { registry, onlyPluginIdSet } = loadScopedProviderRegistry(params);
    const providerSurfacePluginIds = resolveProviderSurfacePluginIdSet({ ...params, registry });
    const shouldFilterUntrustedWorkspacePlugins = params.includeUntrustedWorkspacePlugins !== true;
    const normalizedConfig = normalizePluginsConfigWithRegistry(params.config?.plugins, registry, {
        manifestRegistry: params.manifestRegistry,
    });
    return listRegistryPluginIds(registry, (plugin) => {
        if (!(providerSurfacePluginIds.has(plugin.pluginId) &&
            (!onlyPluginIdSet || onlyPluginIdSet.has(plugin.pluginId)))) {
            return false;
        }
        return isProviderPluginEligibleForSetupDiscovery({
            plugin,
            shouldFilterUntrustedWorkspacePlugins,
            normalizedConfig,
            rootConfig: params.config,
        });
    });
}
function isProviderPluginEligibleForSetupDiscovery(params) {
    if (params.plugin.origin === "workspace") {
        if (!params.shouldFilterUntrustedWorkspacePlugins) {
            return true;
        }
    }
    if (!passesManifestOwnerBasePolicy({
        plugin: toManifestOwnerRecord(params.plugin),
        normalizedConfig: params.normalizedConfig,
    })) {
        return false;
    }
    if (params.plugin.origin === "bundled") {
        return true;
    }
    return isActivatedManifestOwner({
        plugin: toManifestOwnerRecord(params.plugin),
        normalizedConfig: params.normalizedConfig,
        rootConfig: params.rootConfig,
    });
}
export function resolveDiscoverableProviderOwnerPluginIds(params) {
    const shouldFilterUntrustedWorkspacePlugins = params.includeUntrustedWorkspacePlugins !== true;
    return resolveProviderOwnerPluginIds({
        ...params,
        isEligible: (plugin, normalizedConfig) => isProviderPluginEligibleForSetupDiscovery({
            plugin,
            shouldFilterUntrustedWorkspacePlugins,
            normalizedConfig,
            rootConfig: params.config,
        }),
    });
}
function isProviderPluginEligibleForRuntimeOwnerActivation(params) {
    if (!passesManifestOwnerBasePolicy({
        plugin: toManifestOwnerRecord(params.plugin),
        normalizedConfig: params.normalizedConfig,
    })) {
        return false;
    }
    if (params.plugin.origin !== "workspace") {
        return true;
    }
    return isActivatedManifestOwner({
        plugin: toManifestOwnerRecord(params.plugin),
        normalizedConfig: params.normalizedConfig,
        rootConfig: params.rootConfig,
    });
}
export function resolveActivatableProviderOwnerPluginIds(params) {
    return resolveProviderOwnerPluginIds({
        ...params,
        isEligible: (plugin, normalizedConfig) => isProviderPluginEligibleForRuntimeOwnerActivation({
            plugin,
            normalizedConfig,
            rootConfig: params.config,
        }),
    });
}
function resolveManifestRegistry(params) {
    if (params.manifestRegistry) {
        return params.manifestRegistry;
    }
    if (params.metadataSnapshot) {
        return params.metadataSnapshot.manifestRegistry;
    }
    if (!params.registry) {
        const currentSnapshot = getCurrentPluginMetadataSnapshot({
            config: params.config,
            env: params.env,
            ...(params.workspaceDir !== undefined ? { workspaceDir: params.workspaceDir } : {}),
            allowWorkspaceScopedSnapshot: true,
        });
        if (currentSnapshot) {
            return currentSnapshot.manifestRegistry;
        }
    }
    const registry = params.registry ?? loadProviderRegistrySnapshot(params);
    return loadPluginManifestRegistryForInstalledIndex({
        index: registry,
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env,
        includeDisabled: params.includeDisabled,
    });
}
function stripModelProfileSuffix(value) {
    return splitTrailingAuthProfile(value).model;
}
function splitExplicitModelRef(rawModel) {
    const trimmed = rawModel.trim();
    if (!trimmed) {
        return null;
    }
    const slash = trimmed.indexOf("/");
    if (slash === -1) {
        const modelId = stripModelProfileSuffix(trimmed);
        return modelId ? { modelId } : null;
    }
    const provider = normalizeProviderId(trimmed.slice(0, slash));
    const modelId = stripModelProfileSuffix(trimmed.slice(slash + 1));
    if (!provider || !modelId) {
        return null;
    }
    return { provider, modelId };
}
function resolveModelSupportMatchKind(plugin, modelId) {
    const patterns = plugin.modelSupport?.modelPatterns ?? [];
    for (const patternSource of patterns) {
        // compileSafeRegex rejects patterns with nested repetition (ReDoS risk)
        // and returns null. Rejected patterns are silently skipped: the plugin
        // will not match via that pattern but other patterns/prefixes still apply.
        const regex = compileSafeRegex(patternSource, "u");
        if (regex?.test(modelId)) {
            return "pattern";
        }
    }
    const prefixes = plugin.modelSupport?.modelPrefixes ?? [];
    for (const prefix of prefixes) {
        if (modelId.startsWith(prefix)) {
            return "prefix";
        }
    }
    return undefined;
}
function classifyProviderRefOwnership(pluginIds) {
    if (!pluginIds || pluginIds.length === 0) {
        return { status: "unowned" };
    }
    if (pluginIds.length === 1) {
        return { status: "owned", pluginIds };
    }
    return { status: "ambiguous", pluginIds };
}
function listNormalizedOwnerMapPluginIds(owners, normalizedId) {
    const matched = [];
    for (const [ownedId, pluginIds] of owners) {
        if (normalizeProviderId(ownedId) === normalizedId) {
            matched.push(...pluginIds);
        }
    }
    return sortUniqueStrings(matched);
}
function resolveOwningPluginIdsForProviderFromSnapshot(snapshot, normalizedProvider) {
    const directOwners = listNormalizedOwnerMapPluginIds(snapshot.owners.providers, normalizedProvider);
    const aliasOwners = listNormalizedOwnerMapPluginIds(snapshot.owners.modelCatalogProviders, normalizedProvider).filter((pluginId) => {
        const plugin = snapshot.byPluginId.get(pluginId);
        return plugin ? pluginOwnsProviderRef(plugin, normalizedProvider) : false;
    });
    const pluginIds = sortUniqueStrings([...directOwners, ...aliasOwners]);
    return pluginIds.length > 0 ? pluginIds : undefined;
}
function resolvePreferredManifestPluginIds(registry, matchedPluginIds) {
    if (matchedPluginIds.length === 0) {
        return undefined;
    }
    const uniquePluginIds = sortUniqueStrings(matchedPluginIds);
    if (uniquePluginIds.length <= 1) {
        return uniquePluginIds;
    }
    const nonBundledPluginIds = uniquePluginIds.filter((pluginId) => {
        const plugin = registry.plugins.find((entry) => entry.id === pluginId);
        return plugin?.origin !== "bundled";
    });
    if (nonBundledPluginIds.length === 1) {
        return nonBundledPluginIds;
    }
    if (nonBundledPluginIds.length > 1) {
        return undefined;
    }
    return undefined;
}
function resolveProviderOwnershipContext(params) {
    // Provider and CLI-backend ownership are one fallback decision. Prepare their
    // process-stable metadata once so a miss cannot rebuild discovery for each branch.
    const metadataSnapshot = params.metadataSnapshot ??
        (params.manifestRegistry
            ? undefined
            : getCurrentPluginMetadataSnapshot({
                config: params.config,
                env: params.env,
                ...(params.workspaceDir !== undefined ? { workspaceDir: params.workspaceDir } : {}),
                allowWorkspaceScopedSnapshot: true,
            }));
    const config = params.config ?? {};
    const env = params.env ?? process.env;
    const manifestRegistry = params.manifestRegistry ??
        metadataSnapshot?.manifestRegistry ??
        resolveManifestRegistry({
            config,
            workspaceDir: params.workspaceDir,
            env,
            registry: loadProviderRegistrySnapshot({
                config,
                workspaceDir: params.workspaceDir,
                env,
            }),
            includeDisabled: true,
        });
    return {
        manifestRegistry,
        ...(metadataSnapshot ? { metadataSnapshot } : {}),
    };
}
function resolveOwningPluginIdsForProviderFromContext(normalizedProvider, context) {
    const metadataSnapshot = context.metadataSnapshot;
    if (metadataSnapshot) {
        const ownerIds = resolveOwningPluginIdsForProviderFromSnapshot(metadataSnapshot, normalizedProvider);
        if (ownerIds) {
            return ownerIds;
        }
    }
    const pluginIds = context.manifestRegistry.plugins
        .filter((plugin) => pluginOwnsProviderRef(plugin, normalizedProvider))
        .map((plugin) => plugin.id);
    return pluginIds.length > 0 ? pluginIds : undefined;
}
export function resolveOwningPluginIdsForProvider(params) {
    const normalizedProvider = normalizeProviderId(params.provider);
    if (!normalizedProvider) {
        return undefined;
    }
    return resolveOwningPluginIdsForProviderFromContext(normalizedProvider, resolveProviderOwnershipContext(params));
}
function resolveOwningPluginIdsForCliBackendFromContext(normalizedBackend, context) {
    const metadataSnapshot = context.metadataSnapshot;
    if (metadataSnapshot) {
        const ownerIds = listNormalizedOwnerMapPluginIds(metadataSnapshot.owners.cliBackends, normalizedBackend);
        if (ownerIds.length > 0) {
            return ownerIds;
        }
    }
    const pluginIds = context.manifestRegistry.plugins
        .filter((plugin) => plugin.cliBackends.some((backendId) => normalizeProviderId(backendId) === normalizedBackend) ||
        (plugin.setup?.cliBackends ?? []).some((backendId) => normalizeProviderId(backendId) === normalizedBackend))
        .map((plugin) => plugin.id);
    const deduped = sortUniqueStrings(pluginIds);
    return deduped.length > 0 ? deduped : undefined;
}
export function resolveOwningPluginIdsForProviderRef(params) {
    const normalizedProvider = normalizeProviderId(params.provider);
    if (!normalizedProvider) {
        return undefined;
    }
    const context = resolveProviderOwnershipContext(params);
    return (resolveOwningPluginIdsForProviderFromContext(normalizedProvider, context) ??
        resolveOwningPluginIdsForCliBackendFromContext(normalizedProvider, context));
}
export function resolveProviderRefOwnership(params) {
    return classifyProviderRefOwnership(resolveOwningPluginIdsForProviderRef(params));
}
export function resolveOwningPluginIdsForModelRef(params) {
    const parsed = splitExplicitModelRef(params.model);
    if (!parsed) {
        return undefined;
    }
    if (parsed.provider) {
        return resolveOwningPluginIdsForProviderRef({
            provider: parsed.provider,
            config: params.config,
            workspaceDir: params.workspaceDir,
            env: params.env,
            manifestRegistry: params.manifestRegistry,
        });
    }
    const manifestRegistry = resolveManifestRegistry({
        ...params,
        includeDisabled: true,
    });
    const matchedByPattern = manifestRegistry.plugins
        .filter((plugin) => resolveModelSupportMatchKind(plugin, parsed.modelId) === "pattern")
        .map((plugin) => plugin.id);
    const preferredPatternPluginIds = resolvePreferredManifestPluginIds(manifestRegistry, matchedByPattern);
    if (preferredPatternPluginIds) {
        return preferredPatternPluginIds;
    }
    const matchedByPrefix = manifestRegistry.plugins
        .filter((plugin) => resolveModelSupportMatchKind(plugin, parsed.modelId) === "prefix")
        .map((plugin) => plugin.id);
    return resolvePreferredManifestPluginIds(manifestRegistry, matchedByPrefix);
}
export function resolveOwningPluginIdsForModelRefs(params) {
    const manifestRegistry = params.manifestRegistry ??
        resolveManifestRegistry({
            ...params,
            registry: loadProviderRegistrySnapshot(params),
            includeDisabled: true,
        });
    return sortUniqueStrings(params.models.flatMap((model) => resolveOwningPluginIdsForModelRef({
        model,
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env,
        manifestRegistry,
    }) ?? []));
}
export function resolveCatalogHookProviderPluginIds(params) {
    const registry = loadProviderRegistrySnapshot(params);
    const manifestRegistry = resolveManifestRegistry({
        ...params,
        registry,
        includeDisabled: true,
    });
    const providerSurfacePluginIds = new Set(manifestRegistry.plugins.flatMap((plugin) => (plugin.providers.length > 0 ? [plugin.id] : [])));
    const runtimeAugmentPluginIds = new Set(manifestRegistry.plugins.flatMap((plugin) => resolvesRuntimeModelCatalogAugment(plugin) ? [plugin.id] : []));
    const normalizedConfig = normalizePluginsConfigWithRegistry(params.config?.plugins, registry);
    const enabledProviderPluginIds = listRegistryPluginIds(registry, (plugin) => providerSurfacePluginIds.has(plugin.pluginId) &&
        runtimeAugmentPluginIds.has(plugin.pluginId) &&
        resolveEffectiveRegistryPluginActivation({
            plugin,
            normalizedConfig,
            rootConfig: params.config,
        }).activated);
    const bundledCompatPluginIds = resolveBundledProviderCompatPluginIds({
        ...params,
        manifestRegistry,
    }).filter((pluginId) => runtimeAugmentPluginIds.has(pluginId));
    return sortUniqueStrings([...enabledProviderPluginIds, ...bundledCompatPluginIds]);
}
export function resolveUsageHookProviderPluginContracts(params) {
    const registry = loadProviderRegistrySnapshot(params);
    const manifestRegistry = resolveManifestRegistry({
        ...params,
        registry,
        includeDisabled: true,
    });
    const usagePluginIds = new Set(manifestRegistry.plugins.flatMap((plugin) => plugin.contracts?.usageProviders?.length ? [plugin.id] : []));
    const normalizedConfig = normalizePluginsConfigWithRegistry(params.config?.plugins, registry);
    const enabledPluginIds = listRegistryPluginIds(registry, (plugin) => usagePluginIds.has(plugin.pluginId) &&
        resolveEffectiveRegistryPluginActivation({
            plugin,
            normalizedConfig,
            rootConfig: params.config,
        }).activated);
    const bundledCompatPluginIds = resolveBundledProviderCompatPluginIds({
        ...params,
        manifestRegistry,
    }).filter((pluginId) => usagePluginIds.has(pluginId));
    const pluginIds = sortUniqueStrings([...enabledPluginIds, ...bundledCompatPluginIds]);
    const manifestsById = new Map(manifestRegistry.plugins.map((plugin) => [plugin.id, plugin]));
    return pluginIds.flatMap((pluginId) => {
        const providerIds = sortUniqueStrings((manifestsById.get(pluginId)?.contracts?.usageProviders ?? [])
            .map(normalizeProviderId)
            .filter(Boolean));
        return providerIds.length > 0 ? [{ pluginId, providerIds }] : [];
    });
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
