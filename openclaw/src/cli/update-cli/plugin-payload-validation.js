// Static payload checks for installed plugins after a core update swaps package files.
import fs from "node:fs/promises";
import path from "node:path";
import { detectBundleManifestFormat, loadBundleManifest } from "../../plugins/bundle-manifest.js";
import { resolvePackageExtensionEntries } from "../../plugins/manifest.js";
import { validatePackageExtensionEntriesForInstall } from "../../plugins/package-entry-resolution.js";
import { auditOpenClawPeerDependencyLink, resolveOpenClawHostDependency, } from "../../plugins/plugin-peer-link.js";
import { resolveUserPath } from "../../utils.js";
const TRACKED_SOURCES = new Set(["npm", "clawhub", "git", "marketplace"]);
/**
 * Verify that each tracked plugin install record on disk is structurally
 * loadable: code packages contain a parseable `package.json` and declared
 * package entry files, while bundle packages satisfy their bundle manifest
 * contract.
 *
 * IMPORTANT: this is intentionally a *static* check. We do NOT execute the
 * plugin's code, so post-update side effects (network calls, filesystem
 * writes, registry registration) cannot fire while the gateway is still
 * stopped. The goal is to catch obvious payload corruption — missing files,
 * unparseable manifests — before we hand control back to the restart path.
 */
export async function runPluginPayloadSmokeCheck(params) {
    const checked = [];
    const failures = [];
    for (const [pluginId, record] of Object.entries(params.records).toSorted(([a], [b]) => a.localeCompare(b))) {
        if (!record || typeof record !== "object" || !TRACKED_SOURCES.has(record.source)) {
            continue;
        }
        const rawInstallPath = typeof record.installPath === "string" ? record.installPath.trim() : "";
        if (!rawInstallPath) {
            checked.push(pluginId);
            failures.push({
                pluginId,
                reason: "missing-install-path",
                detail: "Install path is missing from the plugin install record.",
            });
            continue;
        }
        const installPath = resolveUserPath(rawInstallPath, params.env);
        checked.push(pluginId);
        const dirStat = await safeStat(installPath);
        if (!dirStat?.isDirectory()) {
            failures.push({
                pluginId,
                installPath,
                reason: "missing-package-dir",
                detail: `Install dir is missing: ${installPath}`,
            });
            continue;
        }
        const bundlePayload = resolveBundleInstallRecordPayload({ record, installPath });
        const packagePayload = await readPackagePayloadManifest(installPath);
        if (packagePayload.status === "present") {
            const usePackagePayload = !bundlePayload.isBundlePayload || hasNativePackageMetadata(packagePayload.manifest);
            if (usePackagePayload) {
                failures.push(...(await validatePackagePayload({
                    pluginId,
                    installPath,
                    manifest: packagePayload.manifest,
                    installSource: record.source,
                    installSourceIsAuthoritative: params.installSourceProvenance !== "manifest-only",
                })));
                continue;
            }
        }
        else if (!bundlePayload.isBundlePayload) {
            failures.push(formatPackagePayloadReadFailure({ pluginId, installPath, packagePayload }));
            continue;
        }
        const bundleFailure = validateBundleInstallRecordPayload({
            pluginId,
            installPath,
            record,
            bundleFormat: bundlePayload.bundleFormat,
        });
        if (bundleFailure) {
            failures.push(bundleFailure);
        }
    }
    return { checked, failures };
}
/** Verifies the exact manifest records selected for this process. */
export async function runPluginPayloadSmokeCheckForManifestRecords(params) {
    const records = Object.fromEntries(params.plugins.map((plugin) => [
        plugin.id,
        {
            source: plugin.format === "bundle" ? "marketplace" : "npm",
            installPath: plugin.rootDir,
            ...(plugin.format === "bundle" ? { clawhubFamily: "bundle-plugin" } : {}),
        },
    ]));
    // Manifest snapshots do not carry install ownership; their synthetic npm source is not a ledger.
    return await runPluginPayloadSmokeCheck({
        records,
        env: params.env,
        installSourceProvenance: "manifest-only",
    });
}
async function readPackagePayloadManifest(installPath) {
    const packageJsonPath = path.join(installPath, "package.json");
    const packageJsonStat = await safeStat(packageJsonPath);
    if (!packageJsonStat?.isFile()) {
        return { status: "missing" };
    }
    let packageJson;
    try {
        packageJson = await fs.readFile(packageJsonPath, "utf8");
    }
    catch (err) {
        return { status: "unreadable", error: err instanceof Error ? err.message : String(err) };
    }
    try {
        return {
            status: "present",
            manifest: JSON.parse(packageJson),
        };
    }
    catch (err) {
        return { status: "invalid", error: err instanceof Error ? err.message : String(err) };
    }
}
function formatPackagePayloadReadFailure(params) {
    if (params.packagePayload.status === "unreadable") {
        const packageJsonPath = path.join(params.installPath, "package.json");
        return {
            pluginId: params.pluginId,
            installPath: params.installPath,
            reason: "unreadable-package-json",
            detail: `Could not read package.json at ${packageJsonPath}: ${params.packagePayload.error}`,
        };
    }
    if (params.packagePayload.status === "invalid") {
        return {
            pluginId: params.pluginId,
            installPath: params.installPath,
            reason: "invalid-package-json",
            detail: `Could not parse package.json: ${params.packagePayload.error}`,
        };
    }
    return {
        pluginId: params.pluginId,
        installPath: params.installPath,
        reason: "missing-package-json",
        detail: `package.json is missing under ${params.installPath}`,
    };
}
function hasNativePackageMetadata(manifest) {
    return resolvePackageExtensionEntries(manifest).status !== "missing";
}
export async function hasNativePackageInstallPayload(installPath) {
    const packagePayload = await readPackagePayloadManifest(installPath);
    return packagePayload.status === "present" && hasNativePackageMetadata(packagePayload.manifest);
}
async function validatePackagePayload(params) {
    const failures = [];
    const hostDependency = resolveOpenClawHostDependency(params.manifest);
    // Older non-npm installs never guaranteed direct host links; only npm ownership can repair them.
    if (hostDependency &&
        (hostDependency.declaration === "peerDependencies" ||
            (params.installSourceIsAuthoritative && params.installSource === "npm"))) {
        const peerIssue = await auditOpenClawPeerDependencyLink({
            packageDir: params.installPath,
            packageName: params.manifest.name ?? params.pluginId,
        });
        if (peerIssue) {
            failures.push({
                pluginId: params.pluginId,
                installPath: params.installPath,
                reason: "missing-openclaw-peer-link",
                detail: `Plugin declares ${hostDependency.declaration === "peerDependencies" ? "peerDependency" : "dependency"} "openclaw" but ${hostDependency.declaration === "peerDependencies" ? "peer" : "host"} link audit failed: ${peerIssue.reason}.`,
            });
        }
    }
    const extensionResolution = resolvePackageExtensionEntries(params.manifest);
    if (extensionResolution.status === "invalid" || extensionResolution.status === "empty") {
        failures.push({
            pluginId: params.pluginId,
            installPath: params.installPath,
            reason: "missing-extension-entry",
            detail: `Plugin extension entry validation failed: ${extensionResolution.status === "invalid"
                ? extensionResolution.error
                : "package.json openclaw.extensions is empty"}`,
        });
        return failures;
    }
    else if (extensionResolution.status === "ok") {
        const extensionValidation = await validatePackageExtensionEntriesForInstall({
            packageDir: params.installPath,
            extensions: extensionResolution.entries,
            manifest: params.manifest,
        });
        if (!extensionValidation.ok) {
            failures.push({
                pluginId: params.pluginId,
                installPath: params.installPath,
                reason: "missing-extension-entry",
                detail: `Plugin extension entry validation failed: ${extensionValidation.error}`,
            });
        }
        // Native plugin loading follows the declared extensions, not npm's main.
        // Checking both would quarantine a loadable plugin or duplicate its real entry failure.
        return failures;
    }
    // Without native extension metadata, only check an explicitly declared npm
    // main. Conditional exports remain outside this static smoke-check contract.
    if (typeof params.manifest.main !== "string" || !params.manifest.main.trim()) {
        return failures;
    }
    const mainRel = params.manifest.main.trim();
    const mainPath = path.join(params.installPath, mainRel);
    const mainStat = await safeStat(mainPath);
    if (!mainStat?.isFile()) {
        failures.push({
            pluginId: params.pluginId,
            installPath: params.installPath,
            reason: "missing-main-entry",
            detail: `Plugin main entry "${mainRel}" not found at ${mainPath}`,
        });
    }
    return failures;
}
function isBundleInstallRecord(record) {
    return (record.format === "bundle" || record.clawhubFamily === "bundle-plugin");
}
export function resolveBundleInstallRecordPayload(params) {
    const hasBundleRecordMetadata = isBundleInstallRecord(params.record);
    if (!hasBundleRecordMetadata && params.record.source !== "marketplace") {
        return { isBundlePayload: false, bundleFormat: null };
    }
    const bundleFormat = detectBundleManifestFormat(params.installPath);
    return {
        isBundlePayload: hasBundleRecordMetadata || bundleFormat !== null,
        bundleFormat,
    };
}
export function validateBundleInstallRecordPayload(params) {
    const hasBundleRecordMetadata = isBundleInstallRecord(params.record);
    const bundleFormat = params.bundleFormat === undefined
        ? detectBundleManifestFormat(params.installPath)
        : params.bundleFormat;
    if (!hasBundleRecordMetadata && !bundleFormat) {
        return null;
    }
    if (!bundleFormat) {
        return {
            pluginId: params.pluginId,
            installPath: params.installPath,
            reason: "missing-bundle-manifest",
            detail: `No supported bundle manifest or bundle marker found under ${params.installPath}`,
        };
    }
    const bundleManifest = loadBundleManifest({
        rootDir: params.installPath,
        bundleFormat,
    });
    if (bundleManifest.ok) {
        return null;
    }
    return {
        pluginId: params.pluginId,
        installPath: params.installPath,
        reason: bundleManifest.error.startsWith("plugin manifest not found")
            ? "missing-bundle-manifest"
            : "invalid-bundle-manifest",
        detail: `Bundle manifest validation failed: ${bundleManifest.error}`,
    };
}
async function safeStat(target) {
    try {
        return await fs.stat(target);
    }
    catch {
        return null;
    }
}
