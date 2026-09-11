import path from "node:path";
import { normalizeAgentId } from "@openclaw/normalization-core/agent-id";
import { isArchivePathWithin, normalizeArchivePath, normalizeArchiveRoot, } from "../infra/backup-archive-path-policy.js";
import { normalizeWindowsPathForComparison } from "../infra/path-guards.js";
import { isRecord } from "../utils.js";
function parseBackupManifestSourcePath(value, label) {
    if (typeof value !== "string" || value.includes("\0")) {
        throw new Error(`Backup manifest ${label} has an invalid sourcePath.`);
    }
    const windowsPath = /^[A-Za-z]:[\\/]/u.test(value);
    const normalized = windowsPath ? path.win32.normalize(value) : path.posix.normalize(value);
    if ((!windowsPath && !value.startsWith("/")) || normalized !== value) {
        throw new Error(`Backup manifest ${label} sourcePath must be absolute and normalized.`);
    }
    return value;
}
function parseBackupManifestAgentRoots(value) {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value)) {
        throw new Error("Backup manifest agentRoots must be an array.");
    }
    const agentRoots = [];
    const seenAgentIds = new Set();
    const seenSourcePaths = new Set();
    for (const agentRoot of value) {
        if (!isRecord(agentRoot) ||
            Object.keys(agentRoot).length !== 2 ||
            !Object.hasOwn(agentRoot, "agentId") ||
            !Object.hasOwn(agentRoot, "sourcePath")) {
            throw new Error("Backup manifest agent root must contain only agentId and sourcePath.");
        }
        const { agentId, sourcePath } = agentRoot;
        if (typeof agentId !== "string" || !agentId || normalizeAgentId(agentId) !== agentId) {
            throw new Error("Backup manifest agent root has an invalid or noncanonical agentId.");
        }
        const normalizedSourcePath = parseBackupManifestSourcePath(sourcePath, "agent root");
        const windowsPath = /^[A-Za-z]:[\\/]/u.test(normalizedSourcePath);
        const sourcePathKey = windowsPath
            ? normalizeWindowsPathForComparison(normalizedSourcePath)
            : normalizedSourcePath;
        if (seenAgentIds.has(agentId) || seenSourcePaths.has(sourcePathKey)) {
            throw new Error("Backup manifest contains duplicate agent root ownership.");
        }
        seenAgentIds.add(agentId);
        seenSourcePaths.add(sourcePathKey);
        agentRoots.push({ agentId, sourcePath: normalizedSourcePath });
    }
    return agentRoots;
}
export function parseBackupManifest(raw) {
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (err) {
        throw new Error("Backup manifest is not valid JSON.", { cause: err });
    }
    if (!isRecord(parsed)) {
        throw new Error("Backup manifest must be an object.");
    }
    if (parsed.schemaVersion !== 1) {
        throw new Error(`Unsupported backup manifest schemaVersion: ${String(parsed.schemaVersion)}`);
    }
    if (typeof parsed.archiveRoot !== "string" || !parsed.archiveRoot.trim()) {
        throw new Error("Backup manifest is missing archiveRoot.");
    }
    if (typeof parsed.createdAt !== "string" || !parsed.createdAt.trim()) {
        throw new Error("Backup manifest is missing createdAt.");
    }
    if (!Array.isArray(parsed.assets)) {
        throw new Error("Backup manifest is missing assets.");
    }
    const assets = [];
    for (const asset of parsed.assets) {
        if (!isRecord(asset)) {
            throw new Error("Backup manifest contains a non-object asset.");
        }
        if (typeof asset.kind !== "string" || !asset.kind.trim()) {
            throw new Error("Backup manifest asset is missing kind.");
        }
        if (typeof asset.sourcePath !== "string" || !asset.sourcePath.trim()) {
            throw new Error("Backup manifest asset is missing sourcePath.");
        }
        if (typeof asset.archivePath !== "string" || !asset.archivePath.trim()) {
            throw new Error("Backup manifest asset is missing archivePath.");
        }
        assets.push({
            kind: asset.kind,
            sourcePath: asset.sourcePath,
            archivePath: asset.archivePath,
        });
    }
    return {
        schemaVersion: 1,
        archiveRoot: parsed.archiveRoot,
        createdAt: parsed.createdAt,
        runtimeVersion: typeof parsed.runtimeVersion === "string" && parsed.runtimeVersion.trim()
            ? parsed.runtimeVersion
            : "unknown",
        platform: typeof parsed.platform === "string" ? parsed.platform : "unknown",
        nodeVersion: typeof parsed.nodeVersion === "string" ? parsed.nodeVersion : "unknown",
        paths: isRecord(parsed.paths)
            ? {
                ...(parsed.paths.stateDir === undefined
                    ? {}
                    : {
                        stateDir: parseBackupManifestSourcePath(parsed.paths.stateDir, "state directory"),
                    }),
                agentRoots: parseBackupManifestAgentRoots(parsed.paths.agentRoots),
            }
            : undefined,
        assets,
    };
}
export function isRootBackupManifestEntry(entryPath) {
    const parts = entryPath.split("/");
    return parts.length === 2 && parts[0] !== "" && parts[1] === "manifest.json";
}
export function verifyBackupManifestEntries(manifest, entries) {
    const archiveRoot = normalizeArchiveRoot(manifest.archiveRoot);
    const manifestEntryPath = path.posix.join(archiveRoot, "manifest.json");
    const normalizedEntries = [...entries];
    const normalizedEntrySet = new Set(normalizedEntries);
    if (!normalizedEntrySet.has(manifestEntryPath)) {
        throw new Error(`Archive is missing manifest entry: ${manifestEntryPath}`);
    }
    for (const entry of normalizedEntries) {
        if (!isArchivePathWithin(entry, archiveRoot)) {
            throw new Error(`Archive entry is outside the declared archive root: ${entry}`);
        }
    }
    const payloadRoot = path.posix.join(archiveRoot, "payload");
    for (const asset of manifest.assets) {
        const assetArchivePath = normalizeArchivePath(asset.archivePath, "Backup manifest asset path");
        if (!isArchivePathWithin(assetArchivePath, payloadRoot)) {
            throw new Error(`Manifest asset path is outside payload root: ${asset.archivePath}`);
        }
        const exact = normalizedEntrySet.has(assetArchivePath);
        const nested = normalizedEntries.some((entry) => entry !== assetArchivePath && isArchivePathWithin(entry, assetArchivePath));
        if (!exact && !nested) {
            throw new Error(`Archive is missing payload for manifest asset: ${assetArchivePath}`);
        }
    }
}
