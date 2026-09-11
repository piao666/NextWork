import path from "node:path";
import { requestDeferredPackageDirInstall, resolvePackageDirInstallTransaction, } from "../infra/install-package-dir.js";
import { createLazyImportLoader } from "../shared/lazy-promise.js";
import { resolveUserPath } from "../utils.js";
import { resolveDefaultPluginExtensionsDir } from "./install-paths.js";
import { attachPluginInstallTransaction, isPluginInstallCommitDeferred, } from "./install-transaction.js";
import { PLUGIN_INSTALL_ERROR_CODE, } from "./install-types.js";
import { resolvePackageExtensionEntries } from "./manifest.js";
import { satisfiesPluginApiRange, resolvePackagePluginApiRange } from "./package-compat.js";
import { emitPluginAuditSecurityEvent, emitPluginInstallSecurityEvent, pluginAuditOutcomeForReason, } from "./security-events.js";
const pluginInstallRuntimeLoader = createLazyImportLoader(() => import("./install.runtime.js"));
export async function loadPluginInstallRuntime() {
    return await pluginInstallRuntimeLoader.load();
}
export const defaultLogger = {};
export function formatUnresolvedOpenClawPeerLinkError(packageName) {
    return `Installed plugin ${packageName} declares an openclaw dependency, but OpenClaw could not create a plugin-local node_modules/openclaw link. Run from a packaged OpenClaw install or reinstall OpenClaw, then retry.`;
}
const MISSING_EXTENSIONS_ERROR = 'package.json missing openclaw.extensions; update the plugin package to include openclaw.extensions (for example ["./dist/index.js"]). See https://docs.openclaw.ai/help/troubleshooting#plugin-install-fails-with-missing-openclaw-extensions';
function validateOpenClawPackageCompatibility(params) {
    const pluginApiRangeCheck = resolvePackagePluginApiRange(params.packageMetadata);
    if (!pluginApiRangeCheck.ok) {
        return {
            ok: false,
            error: `invalid package.json openclaw.compat.pluginApi: ${pluginApiRangeCheck.error}`,
            code: PLUGIN_INSTALL_ERROR_CODE.INVALID_PLUGIN_API,
        };
    }
    const pluginApiRange = pluginApiRangeCheck.range;
    if (pluginApiRange && !satisfiesPluginApiRange(params.currentHostVersion, pluginApiRange)) {
        return {
            ok: false,
            error: `plugin "${params.pluginId}" requires plugin API ${pluginApiRange}, but this OpenClaw runtime exposes ${params.currentHostVersion}. Upgrade OpenClaw or install a compatible plugin version and retry.`,
            code: PLUGIN_INSTALL_ERROR_CODE.INCOMPATIBLE_PLUGIN_API,
        };
    }
    return null;
}
export function validateOpenClawPackageInstallCompatibility(params) {
    const currentHostVersion = params.runtime.resolveCompatibilityHostVersion();
    const minHostVersionCheck = params.runtime.checkMinHostVersion({
        currentVersion: currentHostVersion,
        minHostVersion: params.packageMetadata?.install?.minHostVersion,
    });
    if (!minHostVersionCheck.ok) {
        if (minHostVersionCheck.kind === "invalid") {
            return {
                ok: false,
                error: `invalid package.json openclaw.install.minHostVersion: ${minHostVersionCheck.error}`,
                code: PLUGIN_INSTALL_ERROR_CODE.INVALID_MIN_HOST_VERSION,
            };
        }
        if (minHostVersionCheck.kind === "unknown_host_version") {
            return {
                ok: false,
                error: `plugin "${params.pluginId}" requires OpenClaw >=${minHostVersionCheck.requirement.minimumLabel}, but this host version could not be determined. Re-run from a released build or set OPENCLAW_VERSION and retry.`,
                code: PLUGIN_INSTALL_ERROR_CODE.UNKNOWN_HOST_VERSION,
            };
        }
        return {
            ok: false,
            error: `plugin "${params.pluginId}" requires OpenClaw >=${minHostVersionCheck.requirement.minimumLabel}, but this host is ${minHostVersionCheck.currentVersion}. Upgrade OpenClaw and retry.`,
            code: PLUGIN_INSTALL_ERROR_CODE.INCOMPATIBLE_HOST_VERSION,
        };
    }
    return validateOpenClawPackageCompatibility({
        pluginId: params.pluginId,
        currentHostVersion,
        packageMetadata: params.packageMetadata,
    });
}
export async function readOptionalPackageManifest(params) {
    const manifestPath = path.join(params.packageDir, "package.json");
    if (!(await params.runtime.fileExists(manifestPath))) {
        return { ok: true };
    }
    try {
        return {
            ok: true,
            manifest: await params.runtime.readJsonFile(manifestPath),
        };
    }
    catch (err) {
        return { ok: false, error: `invalid package.json: ${String(err)}` };
    }
}
export function ensureOpenClawExtensions(params) {
    const resolved = resolvePackageExtensionEntries(params.manifest);
    if (resolved.status === "missing") {
        return {
            ok: false,
            error: MISSING_EXTENSIONS_ERROR,
            code: PLUGIN_INSTALL_ERROR_CODE.MISSING_OPENCLAW_EXTENSIONS,
        };
    }
    if (resolved.status === "empty") {
        return {
            ok: false,
            error: "package.json openclaw.extensions is empty",
            code: PLUGIN_INSTALL_ERROR_CODE.EMPTY_OPENCLAW_EXTENSIONS,
        };
    }
    if (resolved.status === "invalid") {
        return {
            ok: false,
            error: resolved.error,
            code: PLUGIN_INSTALL_ERROR_CODE.INVALID_OPENCLAW_EXTENSIONS,
        };
    }
    return {
        ok: true,
        entries: resolved.entries,
    };
}
export function buildDirectoryInstallResult(params) {
    return {
        ok: true,
        pluginId: params.pluginId,
        targetDir: params.targetDir,
        manifestName: params.manifestName,
        version: params.version,
        extensions: params.extensions,
        ...(params.setup ? { setup: params.setup } : {}),
    };
}
export function emitSuccessfulPluginInstallSecurityEvent(result, params) {
    if (params.dryRun || !result.ok) {
        return;
    }
    emitPluginInstallSecurityEvent({
        pluginId: result.pluginId,
        mode: params.mode,
        sourceFamily: params.sourceFamily,
        extensionCount: result.extensions.length,
        hasVersion: Boolean(result.version),
        trustedSourceLinkedOfficialInstall: params.trustedSourceLinkedOfficialInstall,
    });
}
export function hasPackageRuntimeDependencies(manifest) {
    return (Object.keys(manifest.dependencies ?? {}).length > 0 ||
        Object.keys(manifest.optionalDependencies ?? {}).length > 0);
}
function buildBlockedInstallResult(params) {
    return {
        ok: false,
        error: params.blocked.reason,
        ...(params.blocked.installPolicyWarning
            ? { installPolicyWarning: params.blocked.installPolicyWarning }
            : {}),
        ...(params.blocked.code === "security_scan_failed"
            ? { code: PLUGIN_INSTALL_ERROR_CODE.SECURITY_SCAN_FAILED }
            : params.blocked.code === "security_scan_blocked"
                ? { code: PLUGIN_INSTALL_ERROR_CODE.SECURITY_SCAN_BLOCKED }
                : {}),
    };
}
export function sourceFamilyForInstallPolicyKind(kind, fallback) {
    switch (kind) {
        case "plugin-archive":
            return "archive";
        case "plugin-dir":
            return "directory";
        case "plugin-git":
            return "git";
        case "plugin-npm":
            return "npm";
        case undefined:
            return fallback;
    }
    return fallback;
}
export function sourceFamilyForInstallPolicySource(source, fallback) {
    switch (source?.kind) {
        case "archive":
            return "archive";
        case "file":
            return "file";
        case "git":
            return "git";
        case "npm":
            return "npm";
        case "bundled":
        case "clawhub":
        case "local-path":
        case "managed":
        case "upload":
        case "workspace":
        case undefined:
            return fallback;
    }
    return fallback;
}
export async function ensureInstallTargetAvailableForMode(params) {
    return await params.runtime.ensureInstallTargetAvailable({
        mode: params.mode,
        targetDir: params.targetPath,
        alreadyExistsError: `plugin already exists: ${params.targetPath} (delete it first)`,
    });
}
export async function resolvePreparedDirectoryInstallTarget(params) {
    const targetDirResult = await resolvePluginInstallTarget({
        runtime: params.runtime,
        pluginId: params.pluginId,
        extensionsDir: params.extensionsDir,
        nameEncoder: params.nameEncoder,
    });
    if (!targetDirResult.ok) {
        return targetDirResult;
    }
    return {
        ok: true,
        target: {
            targetPath: targetDirResult.targetDir,
            effectiveMode: await resolveEffectiveInstallMode({
                runtime: params.runtime,
                requestedMode: params.requestedMode,
                targetPath: targetDirResult.targetDir,
            }),
        },
    };
}
export async function runInstallSourceScan(params) {
    try {
        const scanResult = await params.scan();
        if (scanResult?.blocked) {
            const reason = scanResult.blocked.code === "security_scan_failed"
                ? "security_scan_failed"
                : "security_scan_blocked";
            emitPluginAuditSecurityEvent({
                outcome: pluginAuditOutcomeForReason(reason),
                reason,
                pluginId: params.pluginId,
                mode: params.mode,
                sourceFamily: params.sourceFamily,
            });
            return buildBlockedInstallResult({ blocked: scanResult.blocked });
        }
        return null;
    }
    catch (err) {
        emitPluginAuditSecurityEvent({
            outcome: "error",
            reason: "security_scan_failed",
            pluginId: params.pluginId,
            mode: params.mode,
            sourceFamily: params.sourceFamily,
        });
        return {
            ok: false,
            error: `${params.subject} installation blocked: code safety scan failed (${String(err)}). Run "openclaw security audit --deep" for details.`,
            code: PLUGIN_INSTALL_ERROR_CODE.SECURITY_SCAN_FAILED,
        };
    }
}
export async function installPluginDirectoryIntoExtensions(params) {
    const runtime = await loadPluginInstallRuntime();
    let targetDir = params.targetDir;
    if (!targetDir) {
        const targetDirResult = await resolvePluginInstallTarget({
            runtime,
            pluginId: params.pluginId,
            extensionsDir: params.extensionsDir,
            nameEncoder: params.nameEncoder,
        });
        if (!targetDirResult.ok) {
            return { ok: false, error: targetDirResult.error };
        }
        targetDir = targetDirResult.targetDir;
    }
    const availability = await ensureInstallTargetAvailableForMode({
        runtime,
        targetPath: targetDir,
        mode: params.mode,
    });
    if (!availability.ok) {
        return availability;
    }
    if (params.dryRun) {
        return buildDirectoryInstallResult({
            pluginId: params.pluginId,
            targetDir,
            manifestName: params.manifestName,
            version: params.version,
            extensions: params.extensions,
            setup: params.setup,
        });
    }
    let artifactConsentFailure;
    const packageInstallParams = {
        sourceDir: params.sourceDir,
        targetDir,
        mode: params.mode,
        timeoutMs: params.timeoutMs,
        logger: params.logger,
        copyErrorPrefix: params.copyErrorPrefix,
        hasDeps: params.hasDeps,
        sourceHardlinks: params.sourceHardlinks ?? "reject",
        depsLogMessage: params.depsLogMessage,
        afterCopy: params.afterCopy,
        afterInstall: async (installedDir) => {
            const postInstallResult = await params.afterInstall?.(installedDir);
            if (postInstallResult) {
                return postInstallResult;
            }
            try {
                // Consent must bind to the final staged bytes, never their mutable source tree.
                await params.onBeforePluginArtifactCommit?.({
                    pluginId: params.pluginId,
                    ...(params.mode === "update" ? { currentArtifactDir: targetDir } : {}),
                    stagedArtifactDir: installedDir,
                    mode: params.mode,
                });
            }
            catch (error) {
                // installPackageDir converts hook failures into results; retain the typed rejection.
                artifactConsentFailure = { error };
                throw error;
            }
            return { ok: true };
        },
    };
    const installRes = await runtime.installPackageDir(isPluginInstallCommitDeferred(params)
        ? requestDeferredPackageDirInstall(packageInstallParams)
        : packageInstallParams);
    if (!installRes.ok) {
        if (artifactConsentFailure) {
            throw artifactConsentFailure.error;
        }
        return installRes;
    }
    const result = {
        ...buildDirectoryInstallResult({
            pluginId: params.pluginId,
            targetDir,
            manifestName: params.manifestName,
            version: params.version,
            extensions: params.extensions,
            setup: params.setup,
        }),
    };
    const transaction = resolvePackageDirInstallTransaction(installRes);
    return transaction ? attachPluginInstallTransaction(result, transaction) : result;
}
async function resolvePluginInstallTarget(params) {
    const extensionsDir = params.extensionsDir
        ? resolveUserPath(params.extensionsDir)
        : resolveDefaultPluginExtensionsDir();
    return await params.runtime.resolveCanonicalInstallTarget({
        baseDir: extensionsDir,
        id: params.pluginId,
        invalidNameMessage: "invalid plugin name: path traversal detected",
        boundaryLabel: "extensions directory",
        nameEncoder: params.nameEncoder,
    });
}
export async function resolveEffectiveInstallMode(params) {
    if (params.requestedMode !== "update") {
        return "install";
    }
    return (await params.runtime.fileExists(params.targetPath)) ? "update" : "install";
}
