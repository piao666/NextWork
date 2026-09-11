import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { listRawChannelPluginCatalogEntries } from "../../../channels/plugins/catalog.js";
import { compareOpenClawReleaseVersions } from "../../../infra/npm-registry-spec.js";
import { normalizeUpdateChannel, resolveRegistryUpdateChannel, } from "../../../infra/update-channels.js";
import { resolveDefaultPluginExtensionsDir, resolvePluginInstallDir, } from "../../../plugins/install-paths.js";
import { loadInstalledPluginIndexInstallRecords } from "../../../plugins/installed-plugin-index-records.js";
import { loadInstalledPluginIndex } from "../../../plugins/installed-plugin-index.js";
import { readLegacyNpmPluginDeclaration } from "../../../plugins/legacy-npm-declaration.js";
import { loadManifestMetadataSnapshot } from "../../../plugins/manifest-contract-eligibility.js";
import { listOfficialExternalPluginCatalogEntries, resolveOfficialExternalPluginId, resolveOfficialExternalPluginInstall, resolveOfficialExternalPluginLabel, } from "../../../plugins/official-external-plugin-catalog.js";
import { resolveProviderInstallCatalogEntries } from "../../../plugins/provider-install-catalog.js";
import { resolveUserPath } from "../../../utils.js";
import { VERSION } from "../../../version.js";
import { CONFIGURED_RUNTIME_PLUGIN_INSTALL_CANDIDATES, VERSION_BOUND_RUNTIME_PLUGIN_IDS, } from "./configured-runtime-plugin-installs.js";
import { collectConfiguredChannelIds, collectConfiguredPluginIds, collectEffectiveConfiguredChannelOwnerPluginIds, } from "./missing-configured-plugin-install.ids.js";
/** Keep doctor diagnostics and actual package repair on the same discovery snapshot. */
export async function resolveConfiguredPluginInstallContext(params) {
    const snapshot = loadManifestMetadataSnapshot({ config: params.cfg, env: params.env });
    const currentBundledPlugins = loadInstalledPluginIndex({
        config: params.cfg,
        env: params.env,
        installRecords: {},
    }).plugins.filter((plugin) => plugin.origin === "bundled");
    const knownIds = new Set([
        ...snapshot.plugins.filter((plugin) => plugin.origin !== "bundled").map((plugin) => plugin.id),
        ...currentBundledPlugins.map((plugin) => plugin.pluginId),
    ]);
    const configuredChannelOwnerPluginIds = collectEffectiveConfiguredChannelOwnerPluginIds({
        cfg: params.cfg,
        env: params.env,
        snapshot,
        configuredChannelIds: params.configuredChannelIds,
    });
    const bundledPluginsById = new Map(currentBundledPlugins.map((plugin) => [plugin.pluginId, { packageName: plugin.packageName }]));
    const configuredPluginIdsWithStaleDescriptors = collectConfiguredPluginIdsWithMissingChannelConfigDescriptors({
        snapshot,
        configuredPluginIds: params.configuredPluginIds,
        configuredChannelIds: params.configuredChannelIds,
    });
    const records = params.baselineRecords ?? (await loadInstalledPluginIndexInstallRecords({ env: params.env }));
    const updateChannel = resolveRegistryUpdateChannel({
        configChannel: normalizeUpdateChannel(params.cfg.update?.channel),
        currentVersion: VERSION,
    });
    const installedPluginIdsWithRepairablePackageDiagnostics = collectInstalledPluginIdsWithRepairablePackageDiagnostics({
        snapshot,
        installRecords: records,
    });
    const installedPluginIdsWithStaleVersionBoundRuntimePackages = collectInstalledPluginIdsWithStaleVersionBoundRuntimePackages({
        snapshot,
        installRecords: records,
        configuredPluginIds: params.configuredPluginIds,
        updateChannel,
    });
    const installedPluginIdsWithRepairablePackages = new Set([
        ...installedPluginIdsWithRepairablePackageDiagnostics,
        ...installedPluginIdsWithStaleVersionBoundRuntimePackages,
    ]);
    const officialReplacementPluginIds = new Set(collectOfficialReplacementInstallCandidates({
        cfg: params.cfg,
        env: params.env,
        repairablePluginIds: installedPluginIdsWithRepairablePackages,
        configuredPluginIds: params.configuredPluginIds,
        configuredChannelIds: params.configuredChannelIds,
        configuredChannelOwnerPluginIds,
        blockedPluginIds: params.blockedPluginIds,
    }).keys());
    return {
        knownIds,
        configuredChannelOwnerPluginIds,
        bundledPluginsById,
        configuredPluginIdsWithStaleDescriptors,
        records,
        updateChannel,
        installedPluginIdsWithRepairablePackageDiagnostics,
        installedPluginIdsWithStaleVersionBoundRuntimePackages,
        installedPluginIdsWithRepairablePackages,
        officialReplacementPluginIds,
    };
}
const MISSING_CHANNEL_CONFIG_DESCRIPTOR_DIAGNOSTIC = "without channelConfigs metadata";
const REPAIRABLE_PACKAGE_ENTRY_DIAGNOSTIC_MARKERS = [
    "extension entry escapes package directory",
    "extension entry unreadable",
    "requires compiled runtime output",
];
const OPENCLAW_BETA_COMPANION_VERSION_RE = /^(\d{4}\.[1-9]\d?\.[1-9]\d?)-beta\.[1-9]\d*$/;
const OPENCLAW_STABLE_OR_BETA_COMPANION_VERSION_RE = /^(\d{4}\.[1-9]\d?\.[1-9]\d?)(?:-beta\.[1-9]\d*)?$/;
function resolveCandidateClawHubSpec(install) {
    const explicit = install.clawhubSpec?.trim();
    if (explicit) {
        return explicit;
    }
    return undefined;
}
function setDownloadableInstallCandidate(params) {
    const npmSpec = params.install.npmSpec?.trim();
    const clawhubSpec = resolveCandidateClawHubSpec(params.install);
    if (!npmSpec && !clawhubSpec) {
        return;
    }
    params.candidates.set(params.pluginId, {
        pluginId: params.pluginId,
        label: params.label,
        ...(npmSpec ? { npmSpec } : {}),
        ...(clawhubSpec ? { clawhubSpec } : {}),
        ...(params.install.expectedIntegrity
            ? { expectedIntegrity: params.install.expectedIntegrity }
            : {}),
        ...(params.trustedSourceLinkedOfficialInstall
            ? { trustedSourceLinkedOfficialInstall: true }
            : {}),
        ...(params.install.defaultChoice ? { defaultChoice: params.install.defaultChoice } : {}),
    });
}
export function collectDownloadableInstallCandidates(params) {
    const configuredPluginIds = params.configuredPluginIds ?? collectConfiguredPluginIds(params.cfg);
    const configuredChannelIds = params.configuredChannelIds ?? collectConfiguredChannelIds(params.cfg, params.env);
    const candidates = new Map();
    for (const entry of listRawChannelPluginCatalogEntries({
        env: params.env,
        excludeWorkspace: true,
    })) {
        if (entry.origin === "bundled") {
            continue;
        }
        const pluginId = entry.pluginId ?? entry.id;
        const channelId = normalizeOptionalLowercaseString(entry.id);
        if (params.blockedPluginIds?.has(pluginId)) {
            continue;
        }
        const selectedOnlyByChannel = !params.missingPluginIds.has(pluginId) &&
            !configuredPluginIds.has(pluginId) &&
            (channelId ? configuredChannelIds.has(channelId) : configuredChannelIds.has(entry.id));
        const configuredChannelOwnerPluginIds = channelId
            ? params.configuredChannelOwnerPluginIds?.get(channelId)
            : undefined;
        if (selectedOnlyByChannel &&
            configuredChannelOwnerPluginIds &&
            configuredChannelOwnerPluginIds.size > 0 &&
            !configuredChannelOwnerPluginIds.has(pluginId)) {
            continue;
        }
        if (!params.missingPluginIds.has(pluginId) &&
            !configuredPluginIds.has(pluginId) &&
            !configuredChannelIds.has(entry.id)) {
            continue;
        }
        setDownloadableInstallCandidate({
            candidates,
            pluginId,
            label: entry.meta.label,
            install: entry.install,
            trustedSourceLinkedOfficialInstall: entry.trustedSourceLinkedOfficialInstall,
        });
    }
    for (const entry of resolveProviderInstallCatalogEntries({
        config: params.cfg,
        env: params.env,
        includeUntrustedWorkspacePlugins: false,
    })) {
        if (!configuredPluginIds.has(entry.pluginId) && !params.missingPluginIds.has(entry.pluginId)) {
            continue;
        }
        if (params.blockedPluginIds?.has(entry.pluginId)) {
            continue;
        }
        setDownloadableInstallCandidate({
            candidates,
            pluginId: entry.pluginId,
            label: entry.label,
            install: entry.install,
            trustedSourceLinkedOfficialInstall: entry.origin === "bundled",
        });
    }
    for (const entry of listOfficialExternalPluginCatalogEntries()) {
        const pluginId = resolveOfficialExternalPluginId(entry);
        if (!pluginId || candidates.has(pluginId) || params.blockedPluginIds?.has(pluginId)) {
            continue;
        }
        if (!configuredPluginIds.has(pluginId) && !params.missingPluginIds.has(pluginId)) {
            continue;
        }
        const install = resolveOfficialExternalPluginInstall(entry);
        if (!install) {
            continue;
        }
        setDownloadableInstallCandidate({
            candidates,
            pluginId,
            label: resolveOfficialExternalPluginLabel(entry),
            install,
            trustedSourceLinkedOfficialInstall: true,
        });
    }
    for (const entry of CONFIGURED_RUNTIME_PLUGIN_INSTALL_CANDIDATES) {
        if (!configuredPluginIds.has(entry.pluginId) && !params.missingPluginIds.has(entry.pluginId)) {
            continue;
        }
        if (params.blockedPluginIds?.has(entry.pluginId)) {
            continue;
        }
        const existing = candidates.get(entry.pluginId);
        if (existing && entry.versionBoundToOpenClaw) {
            candidates.set(entry.pluginId, { ...existing, versionBoundToOpenClaw: true });
        }
        else if (!existing) {
            candidates.set(entry.pluginId, entry);
        }
    }
    for (const candidate of collectLegacyNpmDeclarationInstallCandidates({
        cfg: params.cfg,
        env: params.env,
        configuredPluginIds,
        missingPluginIds: params.missingPluginIds,
        blockedPluginIds: params.blockedPluginIds,
    })) {
        if (!candidates.has(candidate.pluginId)) {
            candidates.set(candidate.pluginId, candidate);
        }
    }
    return [...candidates.values()].toSorted((left, right) => left.pluginId.localeCompare(right.pluginId));
}
function addLegacyNpmDeclarationInstallCandidate(params) {
    const declaration = readLegacyNpmPluginDeclaration(params.pluginDir);
    if (!declaration) {
        return;
    }
    if (params.blockedPluginIds?.has(declaration.pluginId) ||
        (!params.configuredPluginIds.has(declaration.pluginId) &&
            !params.missingPluginIds.has(declaration.pluginId))) {
        return;
    }
    params.candidates.set(declaration.pluginId, {
        pluginId: declaration.pluginId,
        label: declaration.pluginId,
        npmSpec: declaration.npmSpec,
        defaultChoice: "npm",
    });
}
function collectLegacyNpmDeclarationInstallCandidates(params) {
    const candidates = new Map();
    const env = params.env ?? process.env;
    const loadPaths = params.cfg.plugins?.load?.paths;
    if (Array.isArray(loadPaths)) {
        for (const rawPath of loadPaths) {
            if (typeof rawPath !== "string" || !rawPath.trim()) {
                continue;
            }
            addLegacyNpmDeclarationInstallCandidate({
                candidates,
                pluginDir: resolveUserPath(rawPath, env),
                configuredPluginIds: params.configuredPluginIds,
                missingPluginIds: params.missingPluginIds,
                blockedPluginIds: params.blockedPluginIds,
            });
        }
    }
    const extensionsDir = resolveDefaultPluginExtensionsDir(env);
    const configuredOrMissingPluginIds = new Set([
        ...params.configuredPluginIds,
        ...params.missingPluginIds,
    ]);
    for (const pluginId of configuredOrMissingPluginIds) {
        try {
            addLegacyNpmDeclarationInstallCandidate({
                candidates,
                pluginDir: resolvePluginInstallDir(pluginId, extensionsDir),
                configuredPluginIds: params.configuredPluginIds,
                missingPluginIds: params.missingPluginIds,
                blockedPluginIds: params.blockedPluginIds,
            });
        }
        catch {
            continue;
        }
    }
    return [...candidates.values()].toSorted((left, right) => left.pluginId.localeCompare(right.pluginId));
}
export function collectUpdateDeferredPluginIds(params) {
    const pluginIds = new Set(params.configuredPluginIds);
    for (const candidate of collectDownloadableInstallCandidates({
        cfg: params.cfg,
        env: params.env,
        missingPluginIds: new Set(),
        configuredPluginIds: params.configuredPluginIds,
        configuredChannelIds: params.configuredChannelIds,
        configuredChannelOwnerPluginIds: params.configuredChannelOwnerPluginIds,
        blockedPluginIds: params.blockedPluginIds,
    })) {
        pluginIds.add(candidate.pluginId);
    }
    return pluginIds;
}
function collectConfiguredPluginIdsWithMissingChannelConfigDescriptors(params) {
    const stalePluginIds = new Set();
    const pluginsById = new Map(params.snapshot.plugins.map((plugin) => [plugin.id, plugin]));
    for (const diagnostic of params.snapshot.diagnostics) {
        const pluginId = diagnostic.pluginId?.trim();
        if (!pluginId || !diagnostic.message.includes(MISSING_CHANNEL_CONFIG_DESCRIPTOR_DIAGNOSTIC)) {
            continue;
        }
        const plugin = pluginsById.get(pluginId);
        const ownsConfiguredChannel = plugin?.channels.some((channelId) => params.configuredChannelIds.has(channelId));
        if (params.configuredPluginIds.has(pluginId) || ownsConfiguredChannel) {
            stalePluginIds.add(pluginId);
        }
    }
    return stalePluginIds;
}
function collectInstalledPluginIdsWithRepairablePackageDiagnostics(params) {
    const pluginIds = new Set();
    for (const diagnostic of params.snapshot.diagnostics) {
        const pluginId = diagnostic.pluginId?.trim();
        if (!pluginId || !Object.hasOwn(params.installRecords, pluginId)) {
            continue;
        }
        if (REPAIRABLE_PACKAGE_ENTRY_DIAGNOSTIC_MARKERS.some((marker) => diagnostic.message.includes(marker))) {
            pluginIds.add(pluginId);
        }
    }
    return pluginIds;
}
function resolveInstalledRuntimePackageVersion(params) {
    const plugin = params.snapshot.byPluginId?.get(params.pluginId) ??
        params.snapshot.plugins.find((entry) => entry.id === params.pluginId);
    return normalizeOptionalLowercaseString(params.record.resolvedVersion ??
        params.record.version ??
        plugin?.packageVersion ??
        plugin?.version);
}
function installedRuntimePackageVersionIsStale(params) {
    if (!params.installedVersion) {
        return false;
    }
    if (params.updateChannel === "beta" &&
        betaCompanionMatchesCurrentStableVersion({
            installedVersion: params.installedVersion,
            currentVersion: params.currentVersion,
        })) {
        return false;
    }
    const comparison = compareOpenClawReleaseVersions(params.installedVersion, params.currentVersion);
    return comparison === null ? params.installedVersion !== params.currentVersion : comparison < 0;
}
function betaCompanionMatchesCurrentStableVersion(params) {
    const installedBase = OPENCLAW_BETA_COMPANION_VERSION_RE.exec(params.installedVersion)?.[1];
    const currentBase = OPENCLAW_STABLE_OR_BETA_COMPANION_VERSION_RE.exec(params.currentVersion)?.[1];
    return Boolean(installedBase && currentBase && installedBase === currentBase);
}
function collectInstalledPluginIdsWithStaleVersionBoundRuntimePackages(params) {
    const pluginIds = new Set();
    const currentVersion = normalizeOptionalLowercaseString(VERSION);
    if (!currentVersion) {
        return pluginIds;
    }
    for (const candidate of CONFIGURED_RUNTIME_PLUGIN_INSTALL_CANDIDATES) {
        if (!VERSION_BOUND_RUNTIME_PLUGIN_IDS.has(candidate.pluginId) ||
            !params.configuredPluginIds.has(candidate.pluginId)) {
            continue;
        }
        const record = params.installRecords[candidate.pluginId];
        if (!record) {
            continue;
        }
        const installedVersion = resolveInstalledRuntimePackageVersion({
            pluginId: candidate.pluginId,
            snapshot: params.snapshot,
            record,
        });
        if (installedRuntimePackageVersionIsStale({
            installedVersion,
            currentVersion,
            updateChannel: params.updateChannel,
        })) {
            pluginIds.add(candidate.pluginId);
        }
    }
    return pluginIds;
}
function isConfiguredPluginRepairTarget(params) {
    if (params.configuredPluginIds.has(params.pluginId)) {
        return true;
    }
    if (params.configuredChannelIds.has(params.pluginId)) {
        return true;
    }
    for (const ownerIds of params.configuredChannelOwnerPluginIds.values()) {
        if (ownerIds.has(params.pluginId)) {
            return true;
        }
    }
    return false;
}
function collectOfficialReplacementInstallCandidates(params) {
    const repairableConfiguredPluginIds = new Set([...params.repairablePluginIds].filter((pluginId) => isConfiguredPluginRepairTarget({
        pluginId,
        configuredPluginIds: params.configuredPluginIds,
        configuredChannelIds: params.configuredChannelIds,
        configuredChannelOwnerPluginIds: params.configuredChannelOwnerPluginIds,
    })));
    if (repairableConfiguredPluginIds.size === 0) {
        return new Map();
    }
    const candidates = collectDownloadableInstallCandidates({
        cfg: params.cfg,
        env: params.env,
        missingPluginIds: repairableConfiguredPluginIds,
        configuredPluginIds: params.configuredPluginIds,
        configuredChannelIds: params.configuredChannelIds,
        configuredChannelOwnerPluginIds: params.configuredChannelOwnerPluginIds,
        blockedPluginIds: params.blockedPluginIds,
    });
    return new Map(candidates
        .filter((candidate) => repairableConfiguredPluginIds.has(candidate.pluginId) &&
        candidate.trustedSourceLinkedOfficialInstall)
        .map((candidate) => [candidate.pluginId, candidate]));
}
