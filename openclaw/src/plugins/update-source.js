import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { parseClawHubPluginSpec } from "../infra/clawhub-spec.js";
import { unscopedPackageName } from "../infra/install-safe-path.js";
import { createNpmMetadataEnv, resolveNpmSpecMetadata } from "../infra/install-source-utils.js";
import { isExactSemverVersion, isPrereleaseResolutionAllowed, isPrereleaseSemverVersion, parseRegistryNpmSpec, } from "../infra/npm-registry-spec.js";
import { comparePackageUpdateVersions, expectedIntegrityForUpdate, } from "../infra/package-update-utils.js";
import { runCommandWithTimeout } from "../process/exec.js";
import { resolveCompatibilityHostVersion } from "../version.js";
import { isUnavailableClawHubTarget } from "./clawhub-error-codes.js";
import { getExternalizedBundledPluginClawHubSpec, getExternalizedBundledPluginNpmSpec, getExternalizedBundledPluginPreferredSource, } from "./externalized-bundled-plugins.js";
import { resolveClawHubInstallSpecsForUpdateChannel, resolveNpmInstallSpecsForUpdateChannel, } from "./install-channel-specs.js";
import { isUnavailableNpmTarget } from "./install-types.js";
import { checkMinHostVersion } from "./min-host-version.js";
import * as officialInstallRecords from "./official-external-install-records.js";
import { getOfficialExternalPluginCatalogEntry, resolveOfficialExternalPluginInstall, } from "./official-external-plugin-catalog.js";
import { satisfiesPluginApiRange, resolvePackagePluginApiRange } from "./package-compat.js";
export function isPluginInstallRecordUpdateSource(record) {
    return (record?.source === "npm" ||
        record?.source === "marketplace" ||
        record?.source === "clawhub" ||
        record?.source === "git");
}
/** Return whether update identity compatibility can migrate an unscoped install key. */
export function pluginInstallRecordMayMigrateConfigId(params) {
    if (!isPluginInstallRecordUpdateSource(params.record)) {
        return false;
    }
    if (params.record?.source !== "npm") {
        // Generic package/archive installers can resolve an unscoped tracked key
        // to a scoped package id; the exact package identity is unavailable preflight.
        return !params.pluginId.includes("/");
    }
    const packageName = resolveNpmSpecPackageName(params.specOverride ?? params.record.spec) ??
        params.record.resolvedName ??
        resolveNpmSpecPackageName(params.record.resolvedSpec);
    return ((packageName !== undefined &&
        packageName !== params.pluginId &&
        unscopedPackageName(packageName) === params.pluginId) ||
        officialInstallRecords.hasOfficialNpmIdReplacement(params));
}
export function shouldSkipUnchangedNpmInstall(params) {
    if (!params.currentVersion || !params.metadata.version) {
        return false;
    }
    if (params.currentVersion !== params.metadata.version) {
        return false;
    }
    if (!params.record.resolvedName ||
        !params.record.resolvedSpec ||
        !params.record.resolvedVersion) {
        return false;
    }
    if (!params.metadata.name || !params.metadata.resolvedSpec) {
        return false;
    }
    if (params.metadata.integrity && !params.record.integrity) {
        return false;
    }
    if (params.metadata.shasum && !params.record.shasum) {
        return false;
    }
    return ((!params.metadata.integrity || params.record.integrity === params.metadata.integrity) &&
        (!params.metadata.shasum || params.record.shasum === params.metadata.shasum) &&
        params.record.resolvedName === params.metadata.name &&
        params.record.resolvedSpec === params.metadata.resolvedSpec &&
        params.record.resolvedVersion === params.metadata.version);
}
export function shouldBypassTrustedOfficialUnchangedNpmCheck(params) {
    if (!params.trustedSourceLinkedOfficialInstall || !params.metadata.version) {
        return false;
    }
    const parsedSpec = parseRegistryNpmSpec(params.spec);
    return Boolean(parsedSpec &&
        !isPrereleaseResolutionAllowed({
            spec: parsedSpec,
            resolvedVersion: params.metadata.version,
        }));
}
export function expectedIntegrityForNpmUpdate(params) {
    if (params.record.source !== "npm") {
        return undefined;
    }
    if (params.effectiveSpec === params.record.spec) {
        return expectedIntegrityForUpdate(params.record.spec, params.record.integrity);
    }
    if (!params.trustedSourceLinkedOfficialInstall || !params.metadata) {
        return undefined;
    }
    const metadataName = params.metadata.name ?? resolveNpmSpecPackageName(params.effectiveSpec);
    const recordName = params.record.resolvedName ??
        resolveNpmSpecPackageName(params.record.resolvedSpec) ??
        resolveNpmSpecPackageName(params.record.spec);
    if (!metadataName || metadataName !== recordName) {
        return undefined;
    }
    if (!params.metadata.version || params.metadata.version !== params.record.resolvedVersion) {
        return undefined;
    }
    return expectedIntegrityForUpdate(params.record.resolvedSpec ?? params.record.spec, params.record.integrity);
}
export async function resolveNewerExactPinnedNpmDefaultLine(params) {
    if (!params.currentVersion || !params.probeNpmVersion || !params.effectiveSpec) {
        return undefined;
    }
    const packageName = resolveNpmSpecPackageName(params.effectiveSpec);
    const exactVersion = resolveExactNpmSpecVersion(params.effectiveSpec);
    const probeNpmVersion = normalizeExactNpmVersion(params.probeNpmVersion);
    if (!packageName || !exactVersion || probeNpmVersion !== exactVersion) {
        return undefined;
    }
    const resolveMetadata = async (spec) => await resolveNpmSpecMetadata({ spec, timeoutMs: params.timeoutMs }).catch(() => undefined);
    let registryLine = params.updateChannel === "beta" ? "beta" : "latest";
    let metadataResult = await resolveMetadata(registryLine === "beta" ? `${packageName}@beta` : packageName);
    if (registryLine === "beta" && !metadataResult?.ok) {
        registryLine = "latest";
        metadataResult = await resolveMetadata(packageName);
    }
    if (!metadataResult?.ok ||
        metadataResult.metadata.name !== packageName ||
        !metadataResult.metadata.version) {
        return undefined;
    }
    return comparePackageUpdateVersions(metadataResult.metadata.version, params.currentVersion) > 0
        ? { packageName, registryLine, version: metadataResult.metadata.version }
        : undefined;
}
async function loadNpmPackageVersionsForUpdate(params) {
    const versions = await runCommandWithTimeout(["npm", "view", params.packageName, "versions", "--json"], {
        timeoutMs: Math.max(params.timeoutMs ?? 0, 60000),
        env: createNpmMetadataEnv(),
    });
    if (!versions || versions.code !== 0) {
        return null;
    }
    let parsed;
    try {
        parsed = JSON.parse(versions.stdout.trim());
    }
    catch {
        return null;
    }
    return (Array.isArray(parsed) ? parsed : [parsed]).filter((value) => typeof value === "string" && isExactSemverVersion(value));
}
export async function resolveTrustedOfficialPrereleaseFallbackMetadataForUpdate(params) {
    const parsedSpec = parseRegistryNpmSpec(params.spec);
    if (!parsedSpec ||
        !parsedSpec.name.startsWith("@openclaw/") ||
        !params.metadata.version ||
        isPrereleaseResolutionAllowed({
            spec: parsedSpec,
            resolvedVersion: params.metadata.version,
        })) {
        return undefined;
    }
    const versions = await loadNpmPackageVersionsForUpdate({
        packageName: parsedSpec.name,
        timeoutMs: params.timeoutMs,
    });
    const stableVersion = versions
        ?.filter((value) => !isPrereleaseSemverVersion(value))
        .toSorted(comparePackageUpdateVersions)
        .at(-1);
    if (stableVersion) {
        const stableMetadata = await resolveNpmSpecMetadata({
            spec: `${parsedSpec.name}@${stableVersion}`,
            timeoutMs: params.timeoutMs,
        });
        return stableMetadata.ok ? { kind: "stable", metadata: stableMetadata.metadata } : undefined;
    }
    const prereleaseVersion = versions
        ?.filter(isPrereleaseSemverVersion)
        .toSorted(comparePackageUpdateVersions)
        .at(-1);
    if (!prereleaseVersion || !versions?.every(isPrereleaseSemverVersion)) {
        return undefined;
    }
    if (prereleaseVersion === params.metadata.version) {
        return { kind: "prerelease-only", metadata: params.metadata };
    }
    const prereleaseMetadata = await resolveNpmSpecMetadata({
        spec: `${parsedSpec.name}@${prereleaseVersion}`,
        timeoutMs: params.timeoutMs,
    });
    return prereleaseMetadata.ok
        ? { kind: "prerelease-only", metadata: prereleaseMetadata.metadata }
        : undefined;
}
export async function expectedIntegrityForNpmFallback(params) {
    if (params.record.source !== "npm" || !params.fallbackSpec) {
        return undefined;
    }
    if (params.fallbackSpec === params.record.spec) {
        return expectedIntegrityForUpdate(params.record.spec, params.record.integrity);
    }
    if (!params.trustedSourceLinkedOfficialInstall) {
        return undefined;
    }
    const fallbackMetadata = await resolveNpmSpecMetadata({
        spec: params.fallbackSpec,
        timeoutMs: params.timeoutMs,
    });
    if (!fallbackMetadata.ok) {
        return undefined;
    }
    const trustedPrereleaseFallback = await resolveTrustedOfficialPrereleaseFallbackMetadataForUpdate({
        metadata: fallbackMetadata.metadata,
        spec: params.fallbackSpec,
        timeoutMs: params.timeoutMs,
    });
    const expectedIntegrityMetadata = trustedPrereleaseFallback?.metadata ?? fallbackMetadata.metadata;
    if (!isNpmMetadataCompatibleWithCurrentHost(expectedIntegrityMetadata)) {
        return undefined;
    }
    return expectedIntegrityForNpmUpdate({
        effectiveSpec: params.fallbackSpec,
        metadata: expectedIntegrityMetadata,
        record: params.record,
        trustedSourceLinkedOfficialInstall: true,
    });
}
export function isNpmMetadataCompatibleWithCurrentHost(metadata) {
    const hostVersion = resolveCompatibilityHostVersion();
    const installMetadata = metadata.packageOpenClaw?.install;
    const minHostVersionCheck = checkMinHostVersion({
        currentVersion: hostVersion,
        minHostVersion: isRecord(installMetadata) ? installMetadata.minHostVersion : undefined,
    });
    if (!minHostVersionCheck.ok) {
        return false;
    }
    const pluginApiRangeCheck = resolvePackagePluginApiRange(metadata.packageOpenClaw);
    if (!pluginApiRangeCheck.ok) {
        return false;
    }
    const pluginApiRange = pluginApiRangeCheck.range;
    if (!pluginApiRange) {
        return true;
    }
    return satisfiesPluginApiRange(hostVersion, pluginApiRange);
}
export function isBundledVersionNewer(bundledVersion, installedVersion) {
    return comparePackageUpdateVersions(bundledVersion, installedVersion) > 0;
}
function shouldFallbackClawHubToDefault(result) {
    return isUnavailableClawHubTarget(result);
}
export function shouldFallbackBetaClawHubUpdate(result) {
    return shouldFallbackClawHubToDefault(result);
}
export function describeBetaNpmFallback(params) {
    const betaSpec = params.betaSpec ?? "the beta npm release";
    const missingBeta = isUnavailableNpmTarget(params.result);
    const reason = missingBeta ? "has no beta npm release" : "failed beta npm update";
    return `Plugin "${params.pluginId}" ${reason} for ${betaSpec}; using ${params.fallbackSpec} instead. Core update can still complete.`;
}
function formatNpmSpecSelectorLabel(spec) {
    const parsed = spec ? parseRegistryNpmSpec(spec) : undefined;
    if (!parsed) {
        return spec ?? "unknown";
    }
    if (parsed.selectorKind === "none") {
        return "@latest";
    }
    return `@${parsed.selector}`;
}
export function describeNpmChannelFallback(params) {
    const requestedSpec = params.requestedSpec ?? "unknown";
    const requestedLabel = formatNpmSpecSelectorLabel(params.requestedSpec);
    const usedLabel = formatNpmSpecSelectorLabel(params.usedSpec);
    const reason = isUnavailableNpmTarget(params.result) ? "unavailable" : "failed";
    const message = reason === "unavailable"
        ? `plugin channel fallback: ${params.pluginId} ${params.verb} ${usedLabel} because ${requestedLabel} was unavailable`
        : `plugin channel fallback: ${params.pluginId} ${params.verb} ${usedLabel} after ${requestedLabel} failed`;
    return {
        requestedSpec,
        usedSpec: params.usedSpec,
        requestedLabel,
        usedLabel,
        reason,
        message,
    };
}
export function formatBetaChannelFallbackOutcomeSuffix(params) {
    if (!params.fallbackSpec) {
        return "";
    }
    const betaTarget = params.fallbackLabel ?? "beta target";
    return ` (warning: beta channel fallback ${params.verb} ${params.fallbackSpec} because ${betaTarget} could not be used).`;
}
export function npmUpdateFailureSpec(params) {
    if (params.usedFallback && params.fallbackSpec) {
        return params.fallbackSpec;
    }
    return params.effectiveSpec ?? params.fallbackSpec ?? "unknown";
}
export function resolveNpmSpecPackageName(spec) {
    return spec ? parseRegistryNpmSpec(spec)?.name : undefined;
}
export function resolveExactNpmSpecVersion(spec) {
    const parsed = spec ? parseRegistryNpmSpec(spec) : null;
    return parsed?.selectorKind === "exact-version"
        ? normalizeExactNpmVersion(parsed.selector)
        : undefined;
}
function normalizeExactNpmVersion(value) {
    if (!value) {
        return undefined;
    }
    const trimmed = value.trim();
    if (!isExactSemverVersion(trimmed)) {
        return undefined;
    }
    return trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
}
export function resolveNpmResultVersion(result) {
    return result.npmResolution?.version;
}
function resolveClawHubSpecPackageName(spec) {
    return spec ? parseClawHubPluginSpec(spec)?.name : undefined;
}
function isOfficialClawHubInstallRecord(record) {
    if (record.source !== "clawhub" || record.clawhubChannel !== "official") {
        return false;
    }
    return (record.clawhubUrl ?? "").replace(/\/+$/, "") === "https://clawhub.ai";
}
export function resolveTrustedSourceLinkedOfficialNpmFallbackForClawHubUpdate(params) {
    if (!isOfficialClawHubInstallRecord(params.record)) {
        return null;
    }
    const entry = getOfficialExternalPluginCatalogEntry(params.pluginId);
    if (!entry) {
        return null;
    }
    const officialSpec = resolveOfficialExternalPluginInstall(entry)?.npmSpec;
    const officialPackageName = resolveNpmSpecPackageName(officialSpec);
    if (!officialSpec || !officialPackageName) {
        return null;
    }
    const recordedPackageNames = [
        params.record.clawhubPackage,
        resolveClawHubSpecPackageName(params.record.spec),
        resolveClawHubSpecPackageName(params.effectiveClawHubSpec),
    ].filter((value) => Boolean(value));
    if (!recordedPackageNames.includes(officialPackageName)) {
        return null;
    }
    const effectiveClawHubVersion = params.effectiveClawHubSpec
        ? parseClawHubPluginSpec(params.effectiveClawHubSpec)?.version
        : undefined;
    const recordClawHubVersion = params.recordClawHubSpec
        ? parseClawHubPluginSpec(params.recordClawHubSpec)?.version
        : undefined;
    if (effectiveClawHubVersion && effectiveClawHubVersion.toLowerCase() !== "latest") {
        return {
            installSpec: `${officialPackageName}@${effectiveClawHubVersion}`,
            recordSpec: recordClawHubVersion && recordClawHubVersion.toLowerCase() !== "latest"
                ? `${officialPackageName}@${recordClawHubVersion}`
                : officialSpec,
            ...(params.updateChannel === "beta" && effectiveClawHubVersion.toLowerCase() === "beta"
                ? { fallbackSpec: officialSpec, fallbackLabel: `${officialPackageName}@beta` }
                : {}),
        };
    }
    return resolveNpmInstallSpecsForUpdateChannel({
        spec: officialSpec,
        updateChannel: params.updateChannel,
        officialPackageName,
        coreVersion: params.coreVersion,
    });
}
export function isTrustedSourceLinkedOfficialNpmUpdate(params) {
    const officialSpec = officialInstallRecords.resolveTrustedSourceLinkedOfficialNpmSpec(params);
    const officialPackageName = resolveNpmSpecPackageName(officialSpec);
    const requestedPackageName = resolveNpmSpecPackageName(params.spec);
    return Boolean(officialPackageName && requestedPackageName === officialPackageName);
}
export function isTrustedSourceLinkedOfficialBridgeNpmInstall(params) {
    const entry = getOfficialExternalPluginCatalogEntry(params.targetPluginId);
    if (!entry) {
        return false;
    }
    const officialPackageName = resolveNpmSpecPackageName(resolveOfficialExternalPluginInstall(entry)?.npmSpec);
    const requestedPackageName = resolveNpmSpecPackageName(params.npmSpec);
    return Boolean(officialPackageName && requestedPackageName === officialPackageName);
}
function isBridgeNpmInstall(params) {
    const npmSpec = getExternalizedBundledPluginNpmSpec(params.bridge);
    if (!npmSpec || params.record.source !== "npm") {
        return false;
    }
    const bridgePackageName = resolveNpmSpecPackageName(npmSpec);
    const recordPackageName = params.record.resolvedName ??
        resolveNpmSpecPackageName(params.record.spec) ??
        resolveNpmSpecPackageName(params.record.resolvedSpec);
    return Boolean(bridgePackageName && recordPackageName === bridgePackageName);
}
function isBridgeClawHubInstall(params) {
    if (params.record.source !== "clawhub") {
        return false;
    }
    const clawhubSpec = getExternalizedBundledPluginClawHubSpec(params.bridge);
    const bridgeClawHubPackage = clawhubSpec ? parseClawHubPluginSpec(clawhubSpec)?.name : undefined;
    const recordClawHubPackage = params.record.clawhubPackage ?? parseClawHubPluginSpec(params.record.spec ?? "")?.name;
    return Boolean(bridgeClawHubPackage && recordClawHubPackage === bridgeClawHubPackage);
}
export function resolveNpmUpdateSpecs(params) {
    const recordSpec = params.specOverride ??
        (params.updateChannel === "extended-stable" && params.record.spec
            ? params.record.spec
            : (params.officialSpecOverride ?? params.record.spec));
    if (!recordSpec) {
        return {};
    }
    return resolveNpmInstallSpecsForUpdateChannel({
        spec: recordSpec,
        updateChannel: params.updateChannel,
        officialPackageName: params.officialPackageName,
        coreVersion: params.coreVersion,
    });
}
export function resolveClawHubUpdateSpecs(params) {
    const clawhubPackage = params.record.clawhubPackage ??
        parseClawHubPluginSpec(params.record.spec ?? "")?.name ??
        parseClawHubPluginSpec(params.record.resolvedSpec ?? "")?.name;
    if (!params.officialSpecOverride && !clawhubPackage) {
        return {};
    }
    const recordSpec = params.officialSpecOverride ??
        params.record.spec ??
        params.record.resolvedSpec ??
        `clawhub:${clawhubPackage}`;
    return resolveClawHubInstallSpecsForUpdateChannel({
        spec: recordSpec,
        updateChannel: params.updateChannel,
    });
}
export function isBridgeAlreadyInstalledFromPreferredSource(params) {
    const preferredSource = getExternalizedBundledPluginPreferredSource(params.bridge);
    return preferredSource === "clawhub"
        ? isBridgeClawHubInstall(params)
        : isBridgeNpmInstall(params);
}
export function isBridgeInstalledFromFallbackSource(params) {
    const preferredSource = getExternalizedBundledPluginPreferredSource(params.bridge);
    return preferredSource === "clawhub"
        ? isBridgeNpmInstall(params)
        : isBridgeClawHubInstall(params);
}
