/** Post-upgrade validation probes for persisted plugin index and package extension entries. */
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { formatConsoleDiagnosticLine } from "../logging/json-console-line.js";
import { readPersistedInstalledPluginIndex } from "../plugins/installed-plugin-index-store.js";
import { resolvePackageExtensionEntries } from "../plugins/manifest.js";
import { validatePackageExtensionEntriesForInstall } from "../plugins/package-entry-resolution.js";
import { POST_UPGRADE_PROBE_CODES, } from "./doctor-post-upgrade.types.js";
function buildReport(findings) {
    return { probesRun: [...POST_UPGRADE_PROBE_CODES], findings };
}
function isInstallsJson(value) {
    return (typeof value === "object" &&
        value !== null &&
        Array.isArray(value.plugins) &&
        value.plugins.every(isInstalledPluginRecord));
}
function isOptionalString(value) {
    return value === undefined || typeof value === "string";
}
function isPackageJsonRef(value) {
    return (value === undefined ||
        (typeof value === "object" &&
            value !== null &&
            typeof value.path === "string"));
}
function isSourceCheckoutPluginRecord(record) {
    if (record.origin === "workspace" || record.origin === "config") {
        return true;
    }
    return record.origin === "bundled" && isBundledSourceCheckoutPluginRoot(record.rootDir);
}
function isBundledSourceCheckoutPluginRoot(pluginRootDir) {
    let current = path.resolve(pluginRootDir);
    while (true) {
        const extensionsDir = path.dirname(current);
        if (path.basename(extensionsDir) === "extensions") {
            const packageRoot = path.dirname(extensionsDir);
            return (fsSync.existsSync(path.join(packageRoot, ".git")) &&
                fsSync.existsSync(path.join(packageRoot, "pnpm-workspace.yaml")) &&
                fsSync.existsSync(path.join(packageRoot, "src")));
        }
        const next = path.dirname(current);
        if (next === current) {
            return false;
        }
        current = next;
    }
}
function isInstalledPluginRecord(value) {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const record = value;
    return (typeof record.pluginId === "string" &&
        typeof record.rootDir === "string" &&
        typeof record.enabled === "boolean" &&
        isOptionalString(record.origin) &&
        isPackageJsonRef(record.packageJson) &&
        isOptionalString(record.manifestPath) &&
        isOptionalString(record.manifestHash));
}
async function readInstallsJson(installsPath) {
    try {
        const installsRaw = await fs.readFile(installsPath, "utf-8");
        const installs = JSON.parse(installsRaw);
        return isInstallsJson(installs) ? installs : null;
    }
    catch {
        return null;
    }
}
async function readInstalledPluginIndex(params) {
    if (params.installsPath) {
        return await readInstallsJson(params.installsPath);
    }
    const index = await readPersistedInstalledPluginIndex(params.stateDir ? { stateDir: params.stateDir } : {});
    return index && isInstallsJson(index) ? { plugins: [...index.plugins] } : null;
}
async function readInstalledPackageJson(rootDir, packageJsonRelPath) {
    const absPath = path.join(rootDir, packageJsonRelPath);
    const raw = await fs.readFile(absPath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) {
        throw new Error("package.json must contain a JSON object");
    }
    return parsed;
}
async function resolvePackageJsonRelPath(record) {
    if (record.packageJson) {
        return record.packageJson.path;
    }
    try {
        await fs.access(path.join(record.rootDir, "package.json"));
        return "package.json";
    }
    catch {
        return undefined;
    }
}
async function sha256OfFile(absPath) {
    try {
        const raw = await fs.readFile(absPath);
        return crypto.createHash("sha256").update(raw).digest("hex");
    }
    catch {
        return null;
    }
}
/** Runs post-upgrade plugin probes and returns structured findings for the caller to render. */
export async function runPostUpgradeProbes(params) {
    const findings = [];
    const installs = await readInstalledPluginIndex(params);
    if (!installs) {
        findings.push({
            level: "error",
            code: "plugin.index_unavailable",
            message: "Installed plugin index is missing, unreadable, or malformed. Run `openclaw plugins registry --refresh` to rebuild it before post-upgrade validation.",
        });
        return buildReport(findings);
    }
    for (const record of installs.plugins) {
        if (!record.enabled) {
            continue;
        }
        const pkgRelPath = await resolvePackageJsonRelPath(record);
        if (pkgRelPath) {
            let pkg;
            try {
                pkg = await readInstalledPackageJson(record.rootDir, pkgRelPath);
            }
            catch (err) {
                const reason = err instanceof Error ? err.message : String(err);
                const message = `[doctor-post-upgrade] could not read package.json for ${record.pluginId} at ${record.rootDir}: ${reason}`;
                process.stderr.write(`${formatConsoleDiagnosticLine({ level: "warn", message })}\n`);
                // A declared package is required to validate its runtime entry; logging
                // alone otherwise makes a broken enabled plugin exit as healthy.
                findings.push({
                    level: "error",
                    code: "plugin.entry_unresolved",
                    message: `Plugin ${record.pluginId}: could not read package.json (${pkgRelPath}): ${reason}. Reinstall the plugin or run \`openclaw plugins registry --refresh\`.`,
                    plugin: record.pluginId,
                    entry: pkgRelPath,
                });
                continue;
            }
            const resolvedEntries = resolvePackageExtensionEntries(pkg);
            if (resolvedEntries.status === "invalid") {
                findings.push({
                    level: "error",
                    code: "plugin.entry_unresolved",
                    message: `Plugin ${record.pluginId}: ${resolvedEntries.error}. Reinstall the plugin or run \`openclaw plugins registry --refresh\`.`,
                    plugin: record.pluginId,
                    entry: pkgRelPath,
                });
            }
            else if (resolvedEntries.status === "ok") {
                const entries = resolvedEntries.entries;
                // Delegate to the install-time resolver so the probe enforces the same
                // contract as plugin install/discovery: runtimeExtensions shape, plugin-root
                // boundary, and inferred-built-output / TypeScript-source-only handling.
                const validation = await validatePackageExtensionEntriesForInstall({
                    packageDir: record.rootDir,
                    extensions: [...entries],
                    manifest: pkg,
                    allowSourceTypeScriptEntries: isSourceCheckoutPluginRecord(record),
                });
                if (!validation.ok) {
                    const offendingEntry = entries.find((entry) => validation.error.includes(entry));
                    findings.push({
                        level: "error",
                        code: "plugin.entry_unresolved",
                        message: `Plugin ${record.pluginId}: ${validation.error}`,
                        plugin: record.pluginId,
                        ...(offendingEntry ? { entry: offendingEntry } : {}),
                    });
                }
            }
        }
        if (record.manifestPath && record.manifestHash) {
            const currentHash = await sha256OfFile(record.manifestPath);
            if (currentHash && currentHash !== record.manifestHash) {
                findings.push({
                    level: "warn",
                    code: "plugin.manifest_drift",
                    message: `Plugin ${record.pluginId} manifest hash drifted from installs.json snapshot. Run \`openclaw plugins registry --refresh\` to re-sync.`,
                    plugin: record.pluginId,
                });
            }
        }
    }
    return buildReport(findings);
}
