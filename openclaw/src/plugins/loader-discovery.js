import { discoverOpenClawPlugins, } from "./discovery.js";
import { buildProvenanceIndex, warnWhenAllowlistIsOpen } from "./loader-provenance.js";
import { createPluginCandidatesFromManifestRegistry, pushDiagnostics } from "./loader-shared.js";
import { loadPluginManifestRegistryCore, } from "./manifest-registry.js";
import { pluginLoaderCacheState } from "./registry-lifecycle.js";
export function resolvePluginLoadDiscovery(params) {
    const { options, context } = params;
    // The load context has already verified workspace, environment, config, and
    // plugin scope against the current lifecycle-owned metadata generation.
    const suppliedManifestRegistry = options.manifestRegistry ??
        (options.discovery === undefined ? context.metadataSnapshot?.manifestRegistry : undefined);
    const discovery = suppliedManifestRegistry
        ? {
            candidates: createPluginCandidatesFromManifestRegistry(suppliedManifestRegistry),
            diagnostics: [],
        }
        : (options.discovery ??
            discoverOpenClawPlugins({
                workspaceDir: options.workspaceDir,
                extraPaths: context.normalized.loadPaths,
                env: context.env,
                installRecords: context.installRecords,
            }));
    const manifestRegistry = suppliedManifestRegistry ??
        loadPluginManifestRegistryCore({
            config: context.cfg,
            workspaceDir: options.workspaceDir,
            env: context.env,
            candidates: discovery.candidates,
            diagnostics: discovery.diagnostics,
            installRecords: Object.keys(context.installRecords).length > 0 ? context.installRecords : undefined,
        });
    pushDiagnostics(params.diagnostics, manifestRegistry.diagnostics);
    warnWhenAllowlistIsOpen({
        emitWarning: params.emitWarning,
        logger: params.logger,
        pluginsEnabled: context.normalized.enabled,
        allow: context.normalized.allow,
        warningCacheKey: params.warningCacheKey,
        warningCache: pluginLoaderCacheState,
        explicitlyEnabledPluginIds: new Set(Object.entries(context.normalized.entries)
            .filter(([, entry]) => entry.enabled === true)
            .map(([pluginId]) => pluginId)),
        // Partial snapshots should only warn about plugins intentionally in scope.
        discoverablePlugins: manifestRegistry.plugins
            .filter((plugin) => !params.onlyPluginIdSet || params.onlyPluginIdSet.has(plugin.id))
            .map((plugin) => ({
            id: plugin.id,
            source: plugin.source,
            origin: plugin.origin,
        })),
    });
    const provenance = buildProvenanceIndex({
        normalizedLoadPaths: context.normalized.loadPaths,
        env: context.env,
        installRecords: context.installRecords,
    });
    const manifestBySource = new Map(manifestRegistry.plugins.map((record) => [record.source, record]));
    // Manifest selection owns duplicate precedence; runtime consumes only its winners.
    const orderedCandidates = discovery.candidates.filter((candidate) => manifestBySource.has(candidate.source));
    return { discovery, manifestRegistry, orderedCandidates, manifestBySource, provenance };
}
