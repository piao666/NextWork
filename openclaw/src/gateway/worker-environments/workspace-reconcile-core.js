import fs from "node:fs/promises";
import { FsSafeError, root as openFsSafeRoot } from "../../infra/fs-safe.js";
import { hasNodeErrorCode } from "../../infra/path-guards.js";
import { createStagedInputPathMatcher, stagedInputDirectoriesFromEntries, } from "../../media/staged-inputs.js";
import { readActualWorkspaceManifestImpl } from "./workspace-actual-manifest.js";
import { activeWorkspaceHashContext, withWorkspaceHashMemo } from "./workspace-hash-memo.js";
import { MAX_RECONCILIATION_ENTRIES, } from "./workspace-manifest.js";
import { isDerivedWorkspacePath } from "./workspace-path-exclusions.js";
import { reconciliationDirectories, reconciliationEntries, } from "./workspace-reconcile-derived-paths.js";
import { directoryContainsOnlyDerivedWorkspaceEntries, entryMatches, localPath, readWorkspaceFileSnapshot, } from "./workspace-reconcile-fs.js";
export { MAX_RECONCILIATION_ENTRIES, MAX_RECONCILIATION_FILE_BYTES, MAX_RECONCILIATION_TOTAL_BYTES, parseWorkerWorkspaceManifest, parseWorkerWorkspaceReconciliationPlan, serializeWorkerWorkspaceReconciliationPlan, } from "./workspace-manifest.js";
const MAX_RECONCILIATION_PATH_BYTES = 64 * 1024 * 1024;
export class ConcurrentWorkspacePathError extends Error {
}
export async function assertWorkspaceMatchesManifest(params) {
    const root = await fs.realpath(params.root);
    const expectedNodes = params.entries
        ? params.entries
        : [...manifestNodes(params.manifest).values()].filter((entry) => entry !== undefined);
    for (const entry of expectedNodes) {
        const matches = entry.type === "file" || entry.type === "symlink"
            ? await entryMatches(root, entry)
            : sameEntry(await localWorkspaceNode(root, entry.path), entry);
        if (!matches) {
            throw new ConcurrentWorkspacePathError(`Gateway workspace changed after cloud dispatch: ${entry.path}`);
        }
    }
}
function sameEntry(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
}
export function manifestNodes(manifest) {
    const stagedInputDirectories = stagedInputDirectoriesFromEntries(manifest.entries);
    return new Map([
        ...reconciliationDirectories(manifest.directories, stagedInputDirectories).map((entryPath) => [
            entryPath,
            {
                path: entryPath,
                type: "directory",
            },
        ]),
        ...reconciliationEntries(manifest.entries, stagedInputDirectories).map((entry) => [entry.path, entry]),
    ]);
}
function hasPathAncestor(paths, entryPath) {
    const segments = entryPath.split("/");
    for (let index = 1; index < segments.length; index += 1) {
        if (paths.has(segments.slice(0, index).join("/"))) {
            return true;
        }
    }
    return false;
}
export async function localWorkspaceNode(root, entryPath) {
    const absolute = localPath(root, entryPath);
    const stats = await fs.lstat(absolute).catch((error) => {
        if (hasNodeErrorCode(error, "ENOENT") || hasNodeErrorCode(error, "ENOTDIR")) {
            return undefined;
        }
        throw error;
    });
    if (!stats) {
        return undefined;
    }
    if (stats.isDirectory() && !stats.isSymbolicLink()) {
        return { path: entryPath, type: "directory" };
    }
    if (stats.isSymbolicLink()) {
        return { path: entryPath, type: "symlink", mode: 0o777, target: await fs.readlink(absolute) };
    }
    if (!stats.isFile()) {
        return { path: entryPath, type: "unsupported" };
    }
    const snapshot = await readWorkspaceFileSnapshot(root, entryPath);
    if (snapshot.type === "unsupported") {
        return { path: entryPath, type: "unsupported" };
    }
    return {
        path: entryPath,
        type: "file",
        mode: snapshot.mode,
        size: snapshot.size,
        sha256: snapshot.sha256,
    };
}
async function localWorkspaceDescendantPaths(root, entryPaths, isRetainedInput) {
    const paths = [];
    const pending = [...entryPaths];
    let pathBytes = 0;
    let enumeratedEntries = 0;
    while (pending.length > 0) {
        const directory = pending.pop();
        const names = [];
        for await (const entry of await fs.opendir(localPath(root, directory))) {
            names.push(entry.name);
            enumeratedEntries += 1;
            if (enumeratedEntries > MAX_RECONCILIATION_ENTRIES) {
                throw new Error("Gateway workspace manifest has too many entries");
            }
        }
        for (const name of names.toSorted()) {
            const childPath = `${directory}/${name}`;
            pathBytes += Buffer.byteLength(childPath);
            if (pathBytes > MAX_RECONCILIATION_PATH_BYTES) {
                throw new Error("Gateway workspace manifest paths exceed their byte limit");
            }
            if (isDerivedWorkspacePath(childPath, await isRetainedInput(childPath))) {
                continue;
            }
            paths.push(childPath);
            const stats = await fs.lstat(localPath(root, childPath));
            if (stats.isDirectory() && !stats.isSymbolicLink()) {
                pending.push(childPath);
            }
        }
    }
    return paths;
}
export async function readActualWorkspaceManifest(params) {
    return await readActualWorkspaceManifestImpl(params);
}
export async function inspectAcceptedWorkerWorkspace(params) {
    const root = await fs.realpath(params.root);
    const { memo: hashMemo, metrics } = activeWorkspaceHashContext() ?? {};
    const preserveDirectories = new Set(reconciliationDirectories(params.current.directories, stagedInputDirectoriesFromEntries(params.current.entries)));
    const includePaths = params.current.baseCommit
        ? new Set([...manifestNodes(params.base).keys(), ...manifestNodes(params.current).keys()])
        : undefined;
    const actual = await readActualWorkspaceManifest({
        root,
        baseCommit: params.current.baseCommit,
        preserveDirectories,
        includePaths,
    });
    if (actual.manifestRef !== params.expectedManifestRef && !params.allowAdvancedLocalState) {
        return undefined;
    }
    const preflight = await preflightWorkspaceApply({
        root,
        base: params.base,
        current: params.current,
    });
    const conflictPaths = params.allowAdvancedLocalState
        ? retainedConflictPaths(preflight)
        : preflight.conflictPaths;
    const verifyLocalStable = async () => await assertActualWorkspaceManifest({
        root,
        expectedRef: actual.manifestRef,
        baseCommit: actual.manifest.baseCommit,
        preserveDirectories,
        includePaths,
    });
    return {
        ...actual,
        conflictPaths,
        verifyLocalStable: async () => hashMemo
            ? await withWorkspaceHashMemo(hashMemo, verifyLocalStable, metrics)
            : await verifyLocalStable(),
    };
}
export async function assertActualWorkspaceManifest(params) {
    const actual = await readActualWorkspaceManifest(params);
    if (actual.manifestRef !== params.expectedRef) {
        throw new ConcurrentWorkspacePathError("Gateway workspace changed after cloud reconciliation");
    }
}
export function changedPaths(base, current) {
    const baseByPath = manifestNodes(base);
    const currentByPath = manifestNodes(current);
    return new Set([...new Set([...baseByPath.keys(), ...currentByPath.keys()])].filter((entryPath) => !sameEntry(baseByPath.get(entryPath), currentByPath.get(entryPath))));
}
export async function applyWorkspaceDirectoryChanges(params) {
    const workspaceRoot = await openFsSafeRoot(params.root, { mode: 0o700 });
    const baseNodes = manifestNodes(params.base);
    const currentNodes = manifestNodes(params.current);
    const directoryPaths = [...params.applyPaths].filter((entryPath) => baseNodes.get(entryPath)?.type === "directory" ||
        currentNodes.get(entryPath)?.type === "directory");
    for (const entryPath of directoryPaths.toSorted()) {
        const currentDirectory = currentNodes.get(entryPath);
        if (currentDirectory?.type === "directory") {
            await workspaceRoot.mkdir(entryPath);
        }
    }
    const removedDirectoryPaths = directoryPaths.filter((entryPath) => baseNodes.get(entryPath)?.type === "directory" && !currentNodes.has(entryPath));
    for (const entryPath of removedDirectoryPaths.toSorted((left, right) => right.localeCompare(left))) {
        const baseDirectory = baseNodes.get(entryPath);
        let directoryState;
        try {
            directoryState = await workspaceRoot.stat(entryPath);
        }
        catch (error) {
            if (error instanceof FsSafeError && ["not-found", "path-alias"].includes(error.code)) {
                continue;
            }
            throw error;
        }
        if (!directoryState.isDirectory || baseDirectory?.type !== "directory") {
            // A concurrent local replacement or chmod wins and becomes a conflict.
            continue;
        }
        let children;
        try {
            children = await workspaceRoot.list(entryPath);
        }
        catch (error) {
            if (error instanceof FsSafeError && ["not-found", "path-alias"].includes(error.code)) {
                continue;
            }
            throw error;
        }
        if (children.length > 0) {
            // Conflicted descendants deliberately keep their containing directory
            // even when the cloud result removed that directory.
            continue;
        }
        try {
            await workspaceRoot.remove(entryPath);
        }
        catch (error) {
            if (error instanceof FsSafeError && ["not-found", "path-alias"].includes(error.code)) {
                continue;
            }
            const racedChildren = await workspaceRoot.list(entryPath).catch(() => undefined);
            if (racedChildren?.length) {
                continue;
            }
            throw error;
        }
    }
}
export function hasReplacedBaseEntryAncestor(entryPath, baseByPath, currentByPath) {
    const segments = entryPath.split("/");
    for (let index = 1; index < segments.length; index += 1) {
        const ancestor = segments.slice(0, index).join("/");
        const baseEntry = baseByPath.get(ancestor);
        if (baseEntry && !sameEntry(baseEntry, currentByPath.get(ancestor))) {
            return true;
        }
    }
    return false;
}
export async function preflightWorkspaceApply(params) {
    const isRetainedInput = createStagedInputPathMatcher(await openFsSafeRoot(params.root));
    const baseNodes = manifestNodes(params.base);
    const currentNodes = manifestNodes(params.current);
    const manifestPaths = [...new Set([...baseNodes.keys(), ...currentNodes.keys()])];
    const changed = new Set(manifestPaths.filter((entryPath) => !sameEntry(baseNodes.get(entryPath), currentNodes.get(entryPath))));
    const structurallyReplacedDirectories = new Set([...changed].filter((entryPath) => baseNodes.get(entryPath)?.type === "directory" &&
        currentNodes.get(entryPath)?.type !== "directory"));
    const structuralRoots = [...structurallyReplacedDirectories].filter((entryPath) => !hasPathAncestor(structurallyReplacedDirectories, entryPath));
    const localStructuralRoots = [];
    for (const entryPath of structuralRoots) {
        const stats = await fs.lstat(localPath(params.root, entryPath)).catch(() => undefined);
        if (stats?.isDirectory() && !stats.isSymbolicLink()) {
            localStructuralRoots.push(entryPath);
        }
    }
    // Traverse disjoint replacement roots once with one shared budget. A manifest
    // lists every nested directory, so walking from each changed path is quadratic.
    const localStructuralPaths = await localWorkspaceDescendantPaths(params.root, localStructuralRoots, isRetainedInput);
    const paths = [...new Set([...changed, ...localStructuralPaths])].toSorted();
    const applyPaths = new Set();
    const conflicts = new Set();
    const blockingConflicts = new Set();
    // Node snapshots may be shared only inside this pass. Separate preflight
    // calls are concurrency fences and must stat paths again.
    const localNodes = new Map();
    const localNode = (entryPath) => {
        const existing = localNodes.get(entryPath);
        if (existing) {
            return existing;
        }
        const node = localWorkspaceNode(params.root, entryPath);
        localNodes.set(entryPath, node);
        return node;
    };
    for (const entryPath of paths) {
        if (hasPathAncestor(blockingConflicts, entryPath)) {
            continue;
        }
        const currentNode = currentNodes.get(entryPath);
        const deletionAlreadySatisfied = currentNode === undefined &&
            !(await fs.lstat(localPath(params.root, entryPath)).catch((error) => {
                if (hasNodeErrorCode(error, "ENOENT") || hasNodeErrorCode(error, "ENOTDIR")) {
                    return undefined;
                }
                throw error;
            }));
        if (deletionAlreadySatisfied) {
            // A deletion can already be satisfied because local also removed an
            // unchanged ancestor. Do not turn that convergence into a conflict.
            continue;
        }
        const segments = entryPath.split("/");
        let localAncestorConflict = false;
        for (let index = 1; index < segments.length; index += 1) {
            const ancestor = segments.slice(0, index).join("/");
            const baseAncestor = baseNodes.get(ancestor);
            const currentAncestor = currentNodes.get(ancestor);
            if (!baseAncestor && !currentAncestor) {
                const localAncestor = await localNode(ancestor);
                if (localAncestor && localAncestor.type !== "directory") {
                    conflicts.add(ancestor);
                    blockingConflicts.add(ancestor);
                    localAncestorConflict = true;
                    break;
                }
                continue;
            }
            const localAncestor = await localNode(ancestor);
            const localStructurallyMatchesBase = localAncestor?.type === "directory" && baseAncestor?.type === "directory"
                ? true
                : sameEntry(localAncestor, baseAncestor);
            const localStructurallyMatchesCurrent = localAncestor?.type === "directory" && currentAncestor?.type === "directory"
                ? true
                : sameEntry(localAncestor, currentAncestor);
            if (!localStructurallyMatchesBase && !localStructurallyMatchesCurrent) {
                conflicts.add(ancestor);
                blockingConflicts.add(ancestor);
                localAncestorConflict = true;
                break;
            }
        }
        if (localAncestorConflict) {
            continue;
        }
        let local;
        let replacedBaseAncestor = false;
        for (let index = 1; index < segments.length; index += 1) {
            const ancestor = segments.slice(0, index).join("/");
            const baseAncestor = baseNodes.get(ancestor);
            if (baseAncestor &&
                baseAncestor.type !== "directory" &&
                !sameEntry(baseAncestor, currentNodes.get(ancestor)) &&
                sameEntry(await localNode(ancestor), baseAncestor)) {
                replacedBaseAncestor = true;
                break;
            }
        }
        if (replacedBaseAncestor) {
            local = undefined;
        }
        else {
            local = await localNode(entryPath);
            if (local?.type === "directory" &&
                (!baseNodes.has(entryPath) || !currentNodes.has(entryPath)) &&
                currentNodes.get(entryPath)?.type !== "directory" &&
                (await directoryContainsOnlyDerivedWorkspaceEntries(params.root, entryPath, isRetainedInput))) {
                local = undefined;
            }
        }
        if (sameEntry(local, baseNodes.get(entryPath))) {
            if (changed.has(entryPath)) {
                applyPaths.add(entryPath);
            }
        }
        else if (!sameEntry(local, currentNodes.get(entryPath))) {
            conflicts.add(entryPath);
            const current = currentNodes.get(entryPath);
            if ((current?.type === "directory" && local !== undefined && local.type !== "directory") ||
                (current !== undefined && current.type !== "directory" && local?.type === "directory")) {
                blockingConflicts.add(entryPath);
            }
        }
    }
    // Replacing a directory with a file/symlink would erase every descendant in
    // one filesystem operation. Lift a descendant conflict to that replacement.
    const initialConflictPaths = Array.from(conflicts);
    for (const conflictPath of initialConflictPaths) {
        const segments = conflictPath.split("/");
        for (let index = 1; index < segments.length; index += 1) {
            const ancestor = segments.slice(0, index).join("/");
            const workerNode = currentNodes.get(ancestor);
            if (changed.has(ancestor) && workerNode && workerNode.type !== "directory") {
                conflicts.add(ancestor);
                blockingConflicts.add(ancestor);
                break;
            }
        }
    }
    const conflictPaths = [...conflicts]
        .filter((entryPath) => !hasPathAncestor(blockingConflicts, entryPath))
        .toSorted();
    const blockingConflictPaths = [...blockingConflicts]
        .filter((entryPath) => !hasPathAncestor(blockingConflicts, entryPath))
        .toSorted();
    const conflictPathSet = new Set(conflictPaths);
    const blockingConflictPathSet = new Set(blockingConflictPaths);
    for (const entryPath of applyPaths) {
        if (conflictPathSet.has(entryPath) || hasPathAncestor(blockingConflictPathSet, entryPath)) {
            applyPaths.delete(entryPath);
        }
    }
    return { applyPaths, conflictPaths, blockingConflictPaths };
}
export function retainedConflictPaths(preflight, originalApplyPaths) {
    const retainedApplyPaths = [...preflight.applyPaths].filter((entryPath) => !originalApplyPaths?.has(entryPath) ||
        !preflight.conflictPaths.some((conflictPath) => conflictPath.startsWith(`${entryPath}/`)));
    const conflicts = new Set([...preflight.conflictPaths, ...retainedApplyPaths]);
    const blockingConflicts = new Set(preflight.blockingConflictPaths);
    return [...conflicts]
        .filter((entryPath) => !hasPathAncestor(blockingConflicts, entryPath))
        .toSorted();
}
export async function assertWorkspaceResultStable(params) {
    await assertWorkspaceMatchesManifest({ root: params.root, manifest: params.current });
    const preflight = await preflightWorkspaceApply(params);
    const unstablePath = preflight.conflictPaths[0] ?? preflight.applyPaths.values().next().value;
    if (unstablePath) {
        throw new ConcurrentWorkspacePathError(`Gateway workspace changed after cloud dispatch: ${unstablePath}`);
    }
}
