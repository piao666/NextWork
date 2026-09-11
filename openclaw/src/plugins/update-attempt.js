import { isPackageVersionDowngrade } from "../infra/package-update-utils.js";
import { CLAWHUB_INSTALL_ERROR_CODE } from "./clawhub-error-codes.js";
import { installPluginFromClawHub } from "./clawhub.js";
import { installPluginFromGitSpec } from "./git-install.js";
import { copyPluginInstallTransactionRequest } from "./install-transaction.js";
import { PLUGIN_INSTALL_ERROR_CODE, } from "./install-types.js";
import { installPluginFromNpmSpec } from "./install.js";
import { installPluginFromMarketplace } from "./marketplace.js";
import { shouldFallbackClawHubBridgeToNpm } from "./update-config.js";
import { describeBetaNpmFallback, describeNpmChannelFallback, formatBetaChannelFallbackOutcomeSuffix, resolveExactNpmSpecVersion, resolveNewerExactPinnedNpmDefaultLine, resolveNpmResultVersion, shouldFallbackBetaClawHubUpdate, } from "./update-source.js";
export function formatNewerExactPinnedNpmDefaultLineMessage(params) {
    return (`${params.pluginId} is pinned to ${params.effectiveSpec} (installed ${params.currentVersion}); ` +
        `registry ${params.newer.registryLine} resolves to ${params.newer.version}. ` +
        `Pass \`openclaw plugins update ${params.newer.packageName}@${params.newer.registryLine}\` to follow that registry line.`);
}
export function formatNpmInstallFailure(params) {
    if (params.result.code === PLUGIN_INSTALL_ERROR_CODE.NPM_PACKAGE_NOT_FOUND) {
        return `Failed to ${params.phase} ${params.pluginId}: npm package not found for ${params.spec}.`;
    }
    return `Failed to ${params.phase} ${params.pluginId}: ${params.result.error}`;
}
export function formatMarketplaceInstallFailure(params) {
    return (`Failed to ${params.phase} ${params.pluginId}: ` +
        `${params.error} (marketplace plugin ${params.marketplacePlugin} from ${params.marketplaceSource}).`);
}
export function formatClawHubInstallFailure(params) {
    return `Failed to ${params.phase} ${params.pluginId}: ${params.error} (ClawHub ${params.spec}).`;
}
function isClawHubDownloadBlocked(result) {
    return result.code === CLAWHUB_INSTALL_ERROR_CODE.CLAWHUB_DOWNLOAD_BLOCKED;
}
function isClawHubSecurityUnavailable(result) {
    return result.code === CLAWHUB_INSTALL_ERROR_CODE.CLAWHUB_SECURITY_UNAVAILABLE;
}
export function readClawHubTrustErrorCode(result) {
    if (result.code === CLAWHUB_INSTALL_ERROR_CODE.CLAWHUB_DOWNLOAD_BLOCKED ||
        result.code === CLAWHUB_INSTALL_ERROR_CODE.CLAWHUB_SECURITY_UNAVAILABLE) {
        return result.code;
    }
    return undefined;
}
export function shouldSkipClawHubTrustFailureForExistingInstall(params) {
    if (isClawHubSecurityUnavailable(params.result)) {
        return Boolean(params.currentVersion);
    }
    if (!isClawHubDownloadBlocked(params.result)) {
        return false;
    }
    return Boolean(params.result.version &&
        params.currentVersion &&
        params.result.version !== params.currentVersion);
}
export function buildClawHubTrustSkippedOutcome(params) {
    return {
        pluginId: params.pluginId,
        status: "skipped",
        ...(params.code ? { code: params.code } : {}),
        ...(params.currentVersion ? { currentVersion: params.currentVersion } : {}),
        ...(params.warning ? { warning: params.warning } : {}),
        message: `Skipped ${params.pluginId} ClawHub ${params.phase}: ${params.error} Existing installed plugin left unchanged.`,
    };
}
export function isClawHubTrustSkippedOutcome(outcome) {
    return (outcome.status === "skipped" &&
        (outcome.code === CLAWHUB_INSTALL_ERROR_CODE.CLAWHUB_DOWNLOAD_BLOCKED ||
            outcome.code === CLAWHUB_INSTALL_ERROR_CODE.CLAWHUB_SECURITY_UNAVAILABLE));
}
export function formatGitInstallFailure(params) {
    return `Failed to ${params.phase} ${params.pluginId}: ${params.error} (git ${params.spec}).`;
}
function createPluginUpdateIntegrityDriftHandler(params) {
    return async (drift) => {
        const payload = {
            pluginId: params.pluginId,
            spec: drift.spec,
            expectedIntegrity: drift.expectedIntegrity,
            actualIntegrity: drift.actualIntegrity,
            resolvedSpec: drift.resolution.resolvedSpec,
            resolvedVersion: drift.resolution.version,
            dryRun: params.dryRun,
        };
        if (params.onIntegrityDrift) {
            return await params.onIntegrityDrift(payload);
        }
        params.logger.warn?.(`Integrity drift for "${params.pluginId}" (${payload.resolvedSpec ?? payload.spec}): expected ${payload.expectedIntegrity}, got ${payload.actualIntegrity}`);
        return false;
    };
}
function isPluginUpdateUnchanged(params) {
    const { record, result, currentVersion, nextVersion } = params;
    const nextCommit = record.source === "git" && "git" in result ? result.git.commit : undefined;
    return record.gitCommit && nextCommit
        ? record.gitCommit === nextCommit
        : Boolean(currentVersion && nextVersion && currentVersion === nextVersion);
}
export function buildPluginUpdateVersionOutcome(params) {
    const currentLabel = params.currentVersion ?? "unknown";
    const unchanged = isPluginUpdateUnchanged(params);
    const verb = isPackageVersionDowngrade(params.currentVersion, params.nextVersion)
        ? "Downgraded"
        : "Updated";
    return {
        pluginId: params.pluginId,
        status: unchanged ? "unchanged" : "updated",
        currentVersion: params.currentVersion,
        nextVersion: params.nextVersion,
        message: unchanged
            ? `${params.pluginId} already at ${currentLabel}.${params.channelFallbackSuffix}`
            : `${verb} ${params.pluginId}: ${currentLabel} -> ${params.nextVersion ?? "unknown"}.${params.channelFallbackSuffix}`,
        ...(params.channelFallback ? { channelFallback: params.channelFallback } : {}),
    };
}
export async function buildDryRunPluginUpdateOutcome(params) {
    const probeSpec = params.usedNpmFallback
        ? (params.fallbackSpec ?? params.officialNpmFallbackInstallSpec)
        : params.effectiveSpec;
    const npmProbeVersion = params.record.source === "npm" || params.usedOfficialNpmFallback
        ? resolveNpmResultVersion(params.result)
        : undefined;
    const resolvedProbeVersion = params.result.version ??
        npmProbeVersion ??
        (params.record.source === "npm" || params.usedOfficialNpmFallback
            ? resolveExactNpmSpecVersion(probeSpec)
            : undefined);
    const nextVersion = resolvedProbeVersion ?? "unknown";
    const currentLabel = params.currentVersion ?? "unknown";
    const unchanged = isPluginUpdateUnchanged({ ...params, nextVersion: resolvedProbeVersion });
    const newerExactPinnedDefaultLine = unchanged &&
        params.record.source === "npm" &&
        !params.hasSpecOverride &&
        !params.hasOfficialNpmSpec
        ? await resolveNewerExactPinnedNpmDefaultLine({
            currentVersion: params.currentVersion,
            effectiveSpec: params.effectiveSpec,
            probeNpmVersion: npmProbeVersion,
            updateChannel: params.updateChannel,
            timeoutMs: params.timeoutMs,
        })
        : undefined;
    if (unchanged) {
        const message = newerExactPinnedDefaultLine && params.effectiveSpec
            ? formatNewerExactPinnedNpmDefaultLineMessage({
                pluginId: params.pluginId,
                effectiveSpec: params.effectiveSpec,
                currentVersion: currentLabel,
                newer: newerExactPinnedDefaultLine,
            }) + params.channelFallbackSuffix
            : `${params.pluginId} is up to date (${currentLabel}).${params.channelFallbackSuffix}`;
        return {
            pluginId: params.pluginId,
            status: "unchanged",
            currentVersion: params.currentVersion,
            nextVersion: newerExactPinnedDefaultLine?.version ?? resolvedProbeVersion,
            message,
            ...(params.npmChannelFallback ? { channelFallback: params.npmChannelFallback } : {}),
        };
    }
    const verb = isPackageVersionDowngrade(params.currentVersion, resolvedProbeVersion)
        ? "Would downgrade"
        : "Would update";
    return {
        pluginId: params.pluginId,
        status: "updated",
        currentVersion: params.currentVersion,
        nextVersion: resolvedProbeVersion,
        message: `${verb} ${params.pluginId}: ${currentLabel} -> ${nextVersion}.${params.channelFallbackSuffix}`,
        ...(params.npmChannelFallback ? { channelFallback: params.npmChannelFallback } : {}),
    };
}
export async function runPluginUpdateAttempt(params) {
    const dryRunOption = params.dryRun ? { dryRun: true } : {};
    const phase = params.dryRun ? "check" : "update";
    const installNpmSpec = params.dryRun ? installPluginFromNpmSpec : params.installNpmSpecForUpdate;
    const installParams = (value) => copyPluginInstallTransactionRequest(params, value);
    let result;
    try {
        result =
            params.record.source === "npm"
                ? await installNpmSpec(installParams({
                    spec: params.effectiveSpec,
                    config: params.config,
                    mode: "update",
                    extensionsDir: params.extensionsDir,
                    timeoutMs: params.timeoutMs,
                    ...dryRunOption,
                    dangerouslyForceUnsafeInstall: params.dangerouslyForceUnsafeInstall,
                    onInstallPolicyWarning: params.onInstallPolicyWarning,
                    onBeforePluginArtifactCommit: params.onBeforePluginArtifactCommit,
                    trustedSourceLinkedOfficialInstall: params.trustedSourceLinkedOfficialInstall,
                    expectedPluginId: params.pluginId,
                    expectedReplacementPluginId: params.expectedReplacementPluginId,
                    expectedIntegrity: params.expectedIntegrity,
                    onIntegrityDrift: createPluginUpdateIntegrityDriftHandler({
                        pluginId: params.pluginId,
                        dryRun: params.dryRun,
                        logger: params.logger,
                        onIntegrityDrift: params.onIntegrityDrift,
                    }),
                    logger: params.logger,
                }))
                : params.record.source === "clawhub"
                    ? await installPluginFromClawHub(installParams({
                        spec: params.effectiveSpec ?? `clawhub:${params.record.clawhubPackage}`,
                        config: params.config,
                        baseUrl: params.record.clawhubUrl,
                        mode: "update",
                        extensionsDir: params.extensionsDir,
                        timeoutMs: params.timeoutMs,
                        ...dryRunOption,
                        dangerouslyForceUnsafeInstall: params.dangerouslyForceUnsafeInstall,
                        onInstallPolicyWarning: params.onInstallPolicyWarning,
                        onBeforePluginArtifactCommit: params.onBeforePluginArtifactCommit,
                        expectedPluginId: params.pluginId,
                        logger: params.logger,
                    }))
                    : params.record.source === "git"
                        ? await installPluginFromGitSpec(installParams({
                            spec: params.effectiveSpec,
                            config: params.config,
                            mode: "update",
                            extensionsDir: params.extensionsDir,
                            timeoutMs: params.timeoutMs,
                            ...dryRunOption,
                            dangerouslyForceUnsafeInstall: params.dangerouslyForceUnsafeInstall,
                            onInstallPolicyWarning: params.onInstallPolicyWarning,
                            onBeforePluginArtifactCommit: params.onBeforePluginArtifactCommit,
                            expectedPluginId: params.pluginId,
                            logger: params.logger,
                        }))
                        : await installPluginFromMarketplace(installParams({
                            marketplace: params.record.marketplaceSource,
                            plugin: params.record.marketplacePlugin,
                            config: params.config,
                            mode: "update",
                            extensionsDir: params.extensionsDir,
                            timeoutMs: params.timeoutMs,
                            ...dryRunOption,
                            dangerouslyForceUnsafeInstall: params.dangerouslyForceUnsafeInstall,
                            onInstallPolicyWarning: params.onInstallPolicyWarning,
                            onBeforePluginArtifactCommit: params.onBeforePluginArtifactCommit,
                            expectedPluginId: params.pluginId,
                            logger: params.logger,
                        }));
    }
    catch (error) {
        return {
            kind: "exception",
            message: `Failed to ${phase} ${params.pluginId}: ${String(error)}`,
            error,
        };
    }
    let activeClawHubInstallSpec = params.effectiveSpec;
    let officialNpmFallbackInstallSpec = params.officialNpmFallbackSpecs?.installSpec;
    let officialNpmFallbackRecordSpec = params.officialNpmFallbackSpecs?.recordSpec;
    let usedNpmFallback = false;
    let usedOfficialNpmFallback = false;
    let channelFallbackSuffix = "";
    let npmChannelFallback;
    let resultSource = params.record.source;
    if (!result.ok &&
        params.record.source === "npm" &&
        params.npmSpecs?.fallbackSpec &&
        result.code !== PLUGIN_INSTALL_ERROR_CODE.SECURITY_SCAN_BLOCKED &&
        result.code !== PLUGIN_INSTALL_ERROR_CODE.SECURITY_SCAN_FAILED) {
        params.logger.warn?.(describeBetaNpmFallback({
            pluginId: params.pluginId,
            betaSpec: params.npmSpecs.fallbackLabel ?? params.effectiveSpec,
            fallbackSpec: params.npmSpecs.fallbackSpec,
            result,
        }));
        usedNpmFallback = true;
        npmChannelFallback = describeNpmChannelFallback({
            pluginId: params.pluginId,
            requestedSpec: params.npmSpecs.fallbackLabel ?? params.effectiveSpec,
            usedSpec: params.npmSpecs.fallbackSpec,
            result,
            verb: params.dryRun ? "would use" : "used",
        });
        channelFallbackSuffix = formatBetaChannelFallbackOutcomeSuffix({
            fallbackLabel: params.npmSpecs.fallbackLabel ?? params.effectiveSpec,
            fallbackSpec: params.npmSpecs.fallbackSpec,
            verb: params.dryRun ? "would use" : "used",
        });
        result = await installNpmSpec(installParams({
            spec: params.npmSpecs.fallbackSpec,
            config: params.config,
            mode: "update",
            extensionsDir: params.extensionsDir,
            timeoutMs: params.timeoutMs,
            ...dryRunOption,
            dangerouslyForceUnsafeInstall: params.dangerouslyForceUnsafeInstall,
            onInstallPolicyWarning: params.onInstallPolicyWarning,
            onBeforePluginArtifactCommit: params.onBeforePluginArtifactCommit,
            trustedSourceLinkedOfficialInstall: params.trustedSourceLinkedOfficialInstall,
            expectedPluginId: params.pluginId,
            expectedReplacementPluginId: params.expectedReplacementPluginId,
            expectedIntegrity: await params.getFallbackExpectedIntegrity(),
            onIntegrityDrift: createPluginUpdateIntegrityDriftHandler({
                pluginId: params.pluginId,
                dryRun: params.dryRun,
                logger: params.logger,
                onIntegrityDrift: params.onIntegrityDrift,
            }),
            logger: params.logger,
        }));
    }
    if (!result.ok &&
        params.record.source === "clawhub" &&
        params.clawhubSpecs?.fallbackSpec &&
        shouldFallbackBetaClawHubUpdate(result)) {
        channelFallbackSuffix = formatBetaChannelFallbackOutcomeSuffix({
            fallbackLabel: params.clawhubSpecs.fallbackLabel ?? params.effectiveSpec,
            fallbackSpec: params.clawhubSpecs.fallbackSpec,
            verb: params.dryRun ? "would use" : "used",
        });
        params.logger.warn?.(`Plugin "${params.pluginId}" has no beta ClawHub release for ${params.clawhubSpecs.fallbackLabel ?? params.effectiveSpec}; using ${params.clawhubSpecs.fallbackSpec} instead. Core update can still complete.`);
        result = await installPluginFromClawHub(installParams({
            spec: params.clawhubSpecs.fallbackSpec,
            config: params.config,
            baseUrl: params.record.clawhubUrl,
            mode: "update",
            extensionsDir: params.extensionsDir,
            timeoutMs: params.timeoutMs,
            ...dryRunOption,
            dangerouslyForceUnsafeInstall: params.dangerouslyForceUnsafeInstall,
            onInstallPolicyWarning: params.onInstallPolicyWarning,
            onBeforePluginArtifactCommit: params.onBeforePluginArtifactCommit,
            expectedPluginId: params.pluginId,
            logger: params.logger,
        }));
        activeClawHubInstallSpec = params.clawhubSpecs.fallbackSpec;
        if (params.officialNpmFallbackSpecs?.fallbackSpec) {
            officialNpmFallbackInstallSpec = params.officialNpmFallbackSpecs.fallbackSpec;
            officialNpmFallbackRecordSpec = params.officialNpmFallbackSpecs.fallbackSpec;
        }
    }
    if (!result.ok &&
        params.record.source === "clawhub" &&
        officialNpmFallbackInstallSpec &&
        shouldFallbackClawHubBridgeToNpm({
            result,
            npmSpec: officialNpmFallbackInstallSpec,
        })) {
        params.logger.warn?.(`Plugin "${params.pluginId}" could not download official ClawHub artifact for ${activeClawHubInstallSpec ?? `clawhub:${params.record.clawhubPackage}`}; using npm ${officialNpmFallbackInstallSpec} instead. Core update can still complete.`);
        usedNpmFallback = true;
        usedOfficialNpmFallback = true;
        resultSource = "npm";
        channelFallbackSuffix = params.dryRun
            ? ` (warning: official ClawHub artifact fallback would use ${officialNpmFallbackInstallSpec}).`
            : ` (warning: official ClawHub artifact fallback used ${officialNpmFallbackInstallSpec}).`;
        result = await installNpmSpec(installParams({
            spec: officialNpmFallbackInstallSpec,
            config: params.config,
            mode: "update",
            extensionsDir: params.extensionsDir,
            timeoutMs: params.timeoutMs,
            ...dryRunOption,
            dangerouslyForceUnsafeInstall: params.dangerouslyForceUnsafeInstall,
            onInstallPolicyWarning: params.onInstallPolicyWarning,
            onBeforePluginArtifactCommit: params.onBeforePluginArtifactCommit,
            trustedSourceLinkedOfficialInstall: true,
            expectedPluginId: params.pluginId,
            expectedReplacementPluginId: params.expectedReplacementPluginId,
            logger: params.logger,
        }));
    }
    return {
        kind: "result",
        result,
        activeClawHubInstallSpec,
        channelFallbackSuffix,
        npmChannelFallback,
        officialNpmFallbackInstallSpec,
        officialNpmFallbackRecordSpec,
        resultSource,
        usedNpmFallback,
        usedOfficialNpmFallback,
    };
}
