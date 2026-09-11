import path from "node:path";
import { isPathInside } from "../infra/path-guards.js";
import { resolveUserPath } from "../utils.js";
import { isInstalledPluginIndexInstallOwnerAmbiguous, resolveInstalledPluginIndexInstallOwner, } from "./installed-plugin-index-install-owner.js";
import { safeRealpathSync } from "./path-safety.js";
function collectDuplicateInstallRecordOwners(index, env) {
    const ownersByPath = new Map();
    const duplicateOwners = new Set();
    const realpathCache = new Map();
    for (const [installOwner, record] of Object.entries(index.installRecords)) {
        const rawPath = record.installPath?.trim() || record.sourcePath?.trim();
        if (!rawPath) {
            continue;
        }
        const resolved = path.resolve(resolveUserPath(rawPath, env));
        const pathKey = safeRealpathSync(resolved, realpathCache) ?? resolved;
        const existingOwner = ownersByPath.get(pathKey);
        if (existingOwner && existingOwner !== installOwner) {
            duplicateOwners.add(existingOwner);
            duplicateOwners.add(installOwner);
        }
        ownersByPath.set(pathKey, installOwner);
    }
    return duplicateOwners;
}
function ownershipError(pluginId, detail) {
    return {
        ok: false,
        error: `Plugin "${pluginId}" ${detail}. ` +
            "Refresh the plugin registry, then reinstall the package or run openclaw doctor before retrying.",
    };
}
export function resolveInstalledPluginPackageOwnership(index, pluginId, env = process.env) {
    const target = index.plugins.find((entry) => entry.pluginId === pluginId);
    if (target && isInstalledPluginIndexInstallOwnerAmbiguous(target)) {
        return ownershipError(pluginId, "has ambiguous package ownership");
    }
    const ownerFromTarget = target ? resolveInstalledPluginIndexInstallOwner(target) : undefined;
    if (target && !ownerFromTarget) {
        return ownershipError(pluginId, "has no authoritative package-owner metadata");
    }
    const ownerFromRecord = Object.hasOwn(index.installRecords, pluginId) ? pluginId : undefined;
    const installOwner = ownerFromTarget ?? ownerFromRecord;
    if (!installOwner) {
        return ownershipError(pluginId, "is not associated with a tracked package install");
    }
    if (ownerFromTarget && ownerFromRecord && ownerFromTarget !== ownerFromRecord) {
        return ownershipError(pluginId, "matches conflicting package owners");
    }
    const installRecord = index.installRecords[installOwner];
    if (!installRecord) {
        return ownershipError(pluginId, `references missing package owner "${installOwner}"`);
    }
    if (collectDuplicateInstallRecordOwners(index, env).has(installOwner)) {
        return ownershipError(pluginId, `shares package path ownership with "${installOwner}"`);
    }
    const pluginIds = index.plugins
        .filter((entry) => resolveInstalledPluginIndexInstallOwner(entry) === installOwner &&
        !isInstalledPluginIndexInstallOwnerAmbiguous(entry))
        .map((entry) => entry.pluginId)
        .toSorted();
    if (pluginIds.length === 0) {
        return ownershipError(pluginId, `package owner "${installOwner}" has no authoritative runtime child list`);
    }
    if (target && !pluginIds.includes(target.pluginId)) {
        return ownershipError(pluginId, `does not belong to package owner "${installOwner}"`);
    }
    const hasUnsafePackageEntry = index.plugins.some((entry) => installRecordPathMatchesPluginRoot(installRecord, entry.rootDir, env) &&
        (isInstalledPluginIndexInstallOwnerAmbiguous(entry) ||
            resolveInstalledPluginIndexInstallOwner(entry) !== installOwner));
    if (hasUnsafePackageEntry) {
        return ownershipError(pluginId, `package owner "${installOwner}" has conflicting child rows`);
    }
    return { ok: true, value: { installOwner, installRecord, pluginIds } };
}
function installRecordPathMatchesPluginRoot(record, rootDir, env) {
    const realpathCache = new Map();
    const resolvedRoot = safeRealpathSync(path.resolve(rootDir), realpathCache) ?? path.resolve(rootDir);
    return [record.installPath, record.sourcePath].some((candidate) => {
        if (!candidate?.trim()) {
            return false;
        }
        const candidatePath = path.resolve(resolveUserPath(candidate, env));
        const resolvedCandidate = safeRealpathSync(candidatePath, realpathCache) ?? candidatePath;
        return isPathInside(resolvedCandidate, resolvedRoot);
    });
}
export function hasMissingInstalledPluginOwnerMetadata(index, env = process.env) {
    if (collectDuplicateInstallRecordOwners(index, env).size > 0) {
        return true;
    }
    const installRecords = Object.entries(index.installRecords);
    if (index.plugins.some((plugin) => isInstalledPluginIndexInstallOwnerAmbiguous(plugin) ||
        (!resolveInstalledPluginIndexInstallOwner(plugin) &&
            installRecords.some(([, record]) => installRecordPathMatchesPluginRoot(record, plugin.rootDir, env))))) {
        return true;
    }
    // An orphaned owner record (for example, package code removed out of band) is
    // already closed by the lifecycle resolver. It must not make every unrelated
    // config read attempt an impossible registry migration with no discoverable rows.
    return false;
}
