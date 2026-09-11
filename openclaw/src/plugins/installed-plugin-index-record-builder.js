/** Builds installed-index records from normalized plugin manifest registry entries. */
import path from "node:path";
import { normalizeOptionalString as normalizeStringField } from "@openclaw/normalization-core/string-coerce";
import { normalizeSortedUniqueStringEntries } from "@openclaw/normalization-core/string-normalization";
import { getPluginInstallRecordMapEntry } from "../config/plugin-install-record-map.js";
import { isPluginCandidateInstallOwnerAmbiguous, resolvePluginCandidateInstallOwner, } from "./candidate-install-owner.js";
import { normalizePluginsConfig, resolveEffectiveEnableState } from "./config-state.js";
import { isPluginEnabledByDefaultForPlatform } from "./default-enablement.js";
import { resolvePluginDoctorContractArtifactPath } from "./doctor-contract-artifact.js";
import { shouldRejectHardlinkedPluginFiles } from "./hardlink-policy.js";
import { describePluginInstallSource } from "./install-source-info.js";
import { hashJson } from "./installed-plugin-index-hash.js";
import { recordInstalledPluginIndexInstallOwner } from "./installed-plugin-index-install-owner.js";
import { hasOptionalMissingPluginManifestFile } from "./installed-plugin-index-manifest.js";
import { resolvePluginManifestInstallOwner } from "./manifest-install-owner.js";
import { isPathInside } from "./path-safety.js";
import { pluginCacheRealpathSync, readPluginCacheFile } from "./plugin-cache-files.js";
import { hasKind } from "./slots.js";
function buildStartupInfo(record) {
    return {
        sidecar: record.activation?.onStartup === true,
        memory: hasKind(record.kind, "memory"),
        agentHarnesses: normalizeSortedUniqueStringEntries([
            ...(record.activation?.onAgentHarnesses ?? []),
            ...(record.cliBackends ?? []),
        ]),
        configPaths: normalizeSortedUniqueStringEntries(record.activation?.onConfigPaths),
    };
}
function buildContributionInfo(record) {
    const contracts = Object.fromEntries(Object.entries(record.contracts ?? {}).map(([key, values]) => [
        key,
        normalizeSortedUniqueStringEntries(values),
    ]));
    return {
        channels: normalizeSortedUniqueStringEntries(record.channels),
        channelConfigs: normalizeSortedUniqueStringEntries(Object.keys(record.channelConfigs ?? {})),
        providers: normalizeSortedUniqueStringEntries(record.providers),
        modelCatalogProviders: normalizeSortedUniqueStringEntries([
            ...Object.keys(record.modelCatalog?.providers ?? {}),
            ...Object.keys(record.modelCatalog?.aliases ?? {}),
            ...(record.modelCatalog?.suppressions ?? []).map((entry) => entry.provider),
        ]),
        modelSupportPrefixes: normalizeSortedUniqueStringEntries(record.modelSupport?.modelPrefixes),
        modelSupportPatterns: normalizeSortedUniqueStringEntries(record.modelSupport?.modelPatterns),
        autoEnableProviderIds: normalizeSortedUniqueStringEntries(record.autoEnableWhenConfiguredProviders),
        commandAliases: normalizeSortedUniqueStringEntries(record.commandAliases?.map((alias) => alias.name)),
        contracts,
    };
}
/** Collects compatibility codes implied by a manifest's legacy or activation surfaces. */
export function collectPluginManifestCompatCodes(record) {
    const codes = [];
    if (record.activation?.onProviders?.length) {
        codes.push("activation-provider-hint");
    }
    if (record.activation?.onAgentHarnesses?.length) {
        codes.push("activation-agent-harness-hint");
    }
    if (record.activation?.onChannels?.length) {
        codes.push("activation-channel-hint");
    }
    if (record.activation?.onCommands?.length) {
        codes.push("activation-command-hint");
    }
    if (record.activation?.onRoutes?.length) {
        codes.push("activation-route-hint");
    }
    if (record.activation?.onConfigPaths?.length) {
        codes.push("activation-config-path-hint");
    }
    if (record.activation?.onCapabilities?.length) {
        codes.push("activation-capability-hint");
    }
    return normalizeSortedUniqueStringEntries(codes);
}
function resolvePackageJsonPath(candidate) {
    if (!candidate?.packageDir) {
        return undefined;
    }
    const packageDir = pluginCacheRealpathSync(candidate.packageDir) ?? path.resolve(candidate.packageDir);
    const packageJsonPath = path.join(packageDir, "package.json");
    const rootDir = candidate.rootDir === candidate.packageDir
        ? packageDir
        : (pluginCacheRealpathSync(candidate.rootDir) ?? path.resolve(candidate.rootDir));
    const packageJsonRealPath = pluginCacheRealpathSync(packageJsonPath);
    return packageJsonRealPath && isPathInside(rootDir, packageJsonRealPath)
        ? packageJsonPath
        : undefined;
}
function resolvePackageJsonRelativePath(rootDir, packageJsonPath) {
    const resolvedRootDir = rootDir === path.dirname(packageJsonPath)
        ? path.dirname(packageJsonPath)
        : (pluginCacheRealpathSync(rootDir) ?? path.resolve(rootDir));
    const relativePath = path.relative(resolvedRootDir, packageJsonPath) || "package.json";
    return relativePath.split(path.sep).join("/");
}
function resolvePackageJsonRecord(params) {
    if (!params.candidate?.packageDir || !params.packageJsonPath) {
        return undefined;
    }
    const file = readPluginCacheFile({
        rootDir: params.candidate.packageDir,
        relativePath: "package.json",
        rejectHardlinks: params.rejectHardlinks,
    });
    if (!file.ok) {
        return undefined;
    }
    return {
        path: resolvePackageJsonRelativePath(params.candidate.rootDir, params.packageJsonPath),
        hash: file.hash,
        fileSignature: file.signature,
    };
}
function describePackageInstallSource(candidate) {
    const install = candidate?.packageManifest?.install;
    if (!install) {
        return undefined;
    }
    return describePluginInstallSource(install, {
        expectedPackageName: candidate?.packageName,
    });
}
function normalizePackageChannel(channel) {
    const id = normalizeStringField(channel?.id);
    if (!id) {
        return undefined;
    }
    return {
        ...structuredClone(channel),
        id,
    };
}
function hashManifestlessBundleRecord(record) {
    return hashJson({
        id: record.id,
        name: record.name,
        description: record.description,
        version: record.version,
        format: record.format,
        bundleFormat: record.bundleFormat,
        bundleCapabilities: record.bundleCapabilities ?? [],
        skills: record.skills ?? [],
        settingsFiles: record.settingsFiles ?? [],
        hooks: record.hooks ?? [],
    });
}
function readRecordFile(params) {
    const file = readPluginCacheFile({
        rootDir: params.record.rootDir,
        relativePath: path.relative(params.record.rootDir, params.filePath),
        rejectHardlinks: params.rejectHardlinks,
        ...(params.required && path.extname(params.filePath) === ".json"
            ? { maxBytes: 256 * 1024 }
            : {}),
    });
    if (file.ok) {
        return file;
    }
    if (params.required) {
        params.diagnostics.push({
            level: "warn",
            pluginId: params.record.id,
            source: params.filePath,
            message: `installed plugin index could not hash ${params.filePath}: ${file.failure.reason}`,
        });
    }
    return undefined;
}
function buildCandidateLookup(candidates) {
    const bySource = new Map();
    for (const candidate of candidates) {
        bySource.set(candidate.source, candidate);
    }
    return bySource;
}
export function buildInstalledPluginIndexRecords(params) {
    const candidateBySource = buildCandidateLookup(params.candidates);
    const normalizedConfig = normalizePluginsConfig(params.config?.plugins);
    return params.registry.plugins.map((record) => {
        const candidate = candidateBySource.get(record.source);
        const packageJsonPath = resolvePackageJsonPath(candidate);
        const rejectHardlinks = shouldRejectHardlinkedPluginFiles({
            origin: record.origin,
            rootDir: record.rootDir,
            env: params.env,
        });
        const installOwner = candidate && isPluginCandidateInstallOwnerAmbiguous(candidate)
            ? undefined
            : (resolvePluginManifestInstallOwner(record) ??
                (candidate ? resolvePluginCandidateInstallOwner(candidate) : undefined));
        const installRecord = installOwner
            ? getPluginInstallRecordMapEntry(params.installRecords, installOwner)
            : undefined;
        const packageInstall = describePackageInstallSource(candidate);
        const packageChannel = normalizePackageChannel(record.packageChannel ?? candidate?.packageManifest?.channel);
        const manifestless = hasOptionalMissingPluginManifestFile(record);
        const manifestFile = manifestless
            ? undefined
            : readRecordFile({
                record,
                filePath: record.manifestPath,
                rejectHardlinks,
                required: true,
                diagnostics: params.diagnostics,
            });
        const manifestHash = manifestless
            ? hashManifestlessBundleRecord(record)
            : (manifestFile?.hash ?? "");
        const doctorContractPath = resolvePluginDoctorContractArtifactPath(record.rootDir);
        const doctorContractFile = doctorContractPath
            ? readRecordFile({
                record,
                filePath: doctorContractPath,
                rejectHardlinks,
                diagnostics: params.diagnostics,
                required: false,
            })
            : undefined;
        const packageJson = resolvePackageJsonRecord({
            candidate,
            packageJsonPath,
            rejectHardlinks,
        });
        const enabled = resolveEffectiveEnableState({
            id: record.id,
            origin: record.origin,
            config: normalizedConfig,
            rootConfig: params.config,
            enabledByDefault: isPluginEnabledByDefaultForPlatform(record),
        }).enabled;
        const indexRecord = {
            pluginId: record.id,
            manifestPath: record.manifestPath,
            manifestHash,
            ...(doctorContractFile
                ? {
                    doctorContractHash: doctorContractFile.hash,
                    doctorContractFile: doctorContractFile.signature,
                }
                : {}),
            ...(manifestFile ? { manifestFile: manifestFile.signature } : {}),
            source: record.source,
            rootDir: record.rootDir,
            origin: record.origin,
            enabled,
            startup: buildStartupInfo(record),
            contributions: buildContributionInfo(record),
            compat: collectPluginManifestCompatCodes(record),
        };
        if (record.format && record.format !== "openclaw") {
            indexRecord.format = record.format;
        }
        if (record.bundleFormat) {
            indexRecord.bundleFormat = record.bundleFormat;
        }
        if (record.enabledByDefault === true) {
            indexRecord.enabledByDefault = true;
        }
        if (record.enabledByDefaultOnPlatforms?.length) {
            indexRecord.enabledByDefaultOnPlatforms = [...record.enabledByDefaultOnPlatforms];
        }
        if (record.syntheticAuthRefs?.length) {
            indexRecord.syntheticAuthRefs = [...record.syntheticAuthRefs];
        }
        if (record.setupSource) {
            indexRecord.setupSource = record.setupSource;
        }
        if (candidate?.packageName) {
            indexRecord.packageName = candidate.packageName;
        }
        if (candidate?.packageVersion) {
            indexRecord.packageVersion = candidate.packageVersion;
        }
        if (installRecord) {
            indexRecord.installRecordHash = hashJson(installRecord);
        }
        if (packageInstall) {
            indexRecord.packageInstall = packageInstall;
        }
        if (packageChannel) {
            indexRecord.packageChannel = packageChannel;
        }
        if (candidate?.packageManifest?.build) {
            indexRecord.packageBuild = structuredClone(candidate.packageManifest.build);
        }
        if (packageJson) {
            indexRecord.packageJson = packageJson;
        }
        return recordInstalledPluginIndexInstallOwner(indexRecord, installOwner, candidate ? isPluginCandidateInstallOwnerAmbiguous(candidate) : false);
    });
}
