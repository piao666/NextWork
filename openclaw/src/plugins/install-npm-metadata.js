import { createNpmMetadataEnv, resolveNpmSpecMetadata, } from "../infra/install-source-utils.js";
import { compareOpenClawReleaseVersions, isExactSemverVersion, isPrereleaseSemverVersion, } from "../infra/npm-registry-spec.js";
import { compareValidSemver } from "../infra/semver.js";
import { runCommandWithTimeout } from "../process/exec.js";
import { validateOpenClawPackageInstallCompatibility, } from "./install-shared.js";
import { PLUGIN_INSTALL_ERROR_CODE, } from "./install-types.js";
export function isNpmPackageNotFoundMessage(error) {
    const normalized = error.trim();
    if (normalized.startsWith("Package not found on npm:")) {
        return true;
    }
    return /E404|404 not found|not in this registry/i.test(normalized);
}
function compareNpmSemver(a, b) {
    const releaseCmp = compareOpenClawReleaseVersions(a, b);
    if (releaseCmp !== null) {
        return releaseCmp;
    }
    return compareValidSemver(a, b) ?? 0;
}
async function loadNpmPackageVersions(params) {
    const versions = await runCommandWithTimeout(["npm", "view", params.packageName, "versions", "--json"], {
        timeoutMs: Math.max(params.timeoutMs, 60000),
        signal: params.signal,
        killProcessTree: true,
        env: createNpmMetadataEnv(),
    });
    if (versions.code !== 0) {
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
export async function resolveTrustedOfficialPrereleaseResolution(params) {
    if (!params.spec.name.startsWith("@openclaw/")) {
        return null;
    }
    const semverVersions = await loadNpmPackageVersions({
        packageName: params.spec.name,
        timeoutMs: params.timeoutMs,
        signal: params.signal,
    });
    if (!semverVersions) {
        return null;
    }
    const stableVersion = semverVersions
        .filter((value) => !isPrereleaseSemverVersion(value))
        .toSorted(compareNpmSemver)
        .at(-1);
    if (!stableVersion) {
        const prereleaseVersion = semverVersions
            .filter(isPrereleaseSemverVersion)
            .toSorted(compareNpmSemver)
            .at(-1);
        if (prereleaseVersion && semverVersions.every(isPrereleaseSemverVersion)) {
            if (prereleaseVersion !== params.resolvedPrereleaseVersion) {
                const prereleaseSpec = `${params.spec.name}@${prereleaseVersion}`;
                const metadataResult = await resolveNpmSpecMetadata({
                    spec: prereleaseSpec,
                    timeoutMs: params.timeoutMs,
                    signal: params.signal,
                });
                if (!metadataResult.ok) {
                    return null;
                }
                params.logger.warn?.(`Resolved ${params.spec.raw} to prerelease version ${params.resolvedPrereleaseVersion}; using newest prerelease ${prereleaseSpec} because this trusted official OpenClaw package has no stable npm versions yet.`);
                return { kind: "prerelease-only", resolution: metadataResult.metadata };
            }
            params.logger.warn?.(`Resolved ${params.spec.raw} to prerelease version ${params.resolvedPrereleaseVersion}; allowing it because this trusted official OpenClaw package has no stable npm versions yet.`);
            return { kind: "allow-prerelease-only" };
        }
        return null;
    }
    const stableSpec = `${params.spec.name}@${stableVersion}`;
    const metadataResult = await resolveNpmSpecMetadata({
        spec: stableSpec,
        timeoutMs: params.timeoutMs,
        signal: params.signal,
    });
    if (!metadataResult.ok) {
        return null;
    }
    params.logger.warn?.(`Resolved ${params.spec.raw} to prerelease version ${params.resolvedPrereleaseVersion}; falling back to stable ${stableSpec} for this trusted official OpenClaw install.`);
    return { kind: "stable", resolution: metadataResult.metadata };
}
function shouldResolveLatestCompatibleNpmVersion(spec) {
    return (spec.selectorKind === "none" ||
        (spec.selectorKind === "tag" && (spec.selector ?? "").toLowerCase() === "latest"));
}
function shouldResolveCompatiblePrereleaseNpmVersion(params) {
    if (!isPrereleaseSemverVersion(params.currentVersion)) {
        return false;
    }
    if (params.spec.selectorKind === "none") {
        return true;
    }
    return (params.spec.selectorKind === "tag" && (params.spec.selector ?? "").toLowerCase() !== "latest");
}
function resolvePrereleaseChannel(version) {
    if (!isPrereleaseSemverVersion(version)) {
        return null;
    }
    const match = /^\s*v?\d+\.\d+\.\d+-([0-9A-Za-z]+)(?:[.-]|$)/.exec(version);
    return match?.[1]?.toLowerCase() ?? null;
}
export function canResolveAroundCompatibilityError(error) {
    return (error.code === PLUGIN_INSTALL_ERROR_CODE.INCOMPATIBLE_HOST_VERSION ||
        error.code === PLUGIN_INSTALL_ERROR_CODE.INCOMPATIBLE_PLUGIN_API);
}
export function validateNpmResolutionCompatibility(params) {
    return validateOpenClawPackageInstallCompatibility({
        runtime: params.runtime,
        pluginId: params.expectedPluginId ?? params.resolution.name ?? params.parsedSpec.name,
        packageMetadata: params.resolution.packageOpenClaw,
    });
}
export async function resolveLatestCompatibleNpmResolution(params) {
    if (!params.currentResolution.version) {
        return null;
    }
    const currentVersion = params.currentResolution.version;
    const allowPrereleaseCandidates = shouldResolveCompatiblePrereleaseNpmVersion({
        spec: params.parsedSpec,
        currentVersion,
    });
    const prereleaseChannel = allowPrereleaseCandidates
        ? resolvePrereleaseChannel(currentVersion)
        : null;
    if (!shouldResolveLatestCompatibleNpmVersion(params.parsedSpec) && !allowPrereleaseCandidates) {
        return null;
    }
    const versions = await loadNpmPackageVersions({
        packageName: params.parsedSpec.name,
        timeoutMs: params.timeoutMs,
        signal: params.signal,
    });
    if (!versions) {
        return null;
    }
    const candidates = versions
        .filter((version) => allowPrereleaseCandidates
        ? resolvePrereleaseChannel(version) === prereleaseChannel
        : !isPrereleaseSemverVersion(version))
        .filter((version) => compareNpmSemver(version, currentVersion) < 0)
        .toSorted(compareNpmSemver)
        .toReversed();
    for (const version of candidates) {
        const spec = `${params.parsedSpec.name}@${version}`;
        const metadataResult = await resolveNpmSpecMetadata({
            spec,
            timeoutMs: params.timeoutMs,
            signal: params.signal,
        });
        if (!metadataResult.ok) {
            params.logger.warn?.(`Could not inspect ${spec} while looking for a compatible plugin version: ${metadataResult.error}`);
            continue;
        }
        const compatibilityError = validateNpmResolutionCompatibility({
            runtime: params.runtime,
            parsedSpec: params.parsedSpec,
            expectedPluginId: params.expectedPluginId,
            resolution: metadataResult.metadata,
        });
        if (!compatibilityError) {
            params.logger.warn?.(`Resolved ${params.parsedSpec.raw} to ${params.currentResolution.resolvedSpec ?? currentVersion}, but that version is incompatible with this OpenClaw runtime; using newest compatible ${metadataResult.metadata.resolvedSpec ?? spec}.`);
            return metadataResult.metadata;
        }
    }
    return null;
}
