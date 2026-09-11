// Safe recursive removal helpers for focused plugin file-access surfaces.
import "./fs-safe-defaults.js";
import path from "node:path";
import { FsSafeError } from "@openclaw/fs-safe/errors";
import { root as fsSafeRoot } from "@openclaw/fs-safe/root";
import { isMissingPathError } from "./errors.js";
async function listDirectoryEntries(root, relativePath) {
    return await root.list(relativePath, { withFileTypes: true });
}
function compareDirectoryEntryNames(left, right) {
    if (left.name === right.name) {
        return 0;
    }
    return left.name < right.name ? -1 : 1;
}
function isNotFoundError(error) {
    return isMissingPathError(error) || isMissingPathError(findPathAliasFilesystemCause(error));
}
function findPathAliasFilesystemCause(error) {
    if (error?.code !== "path-alias") {
        return undefined;
    }
    const cause = error.cause;
    const causeCode = cause?.code;
    return typeof causeCode === "string" && /^E[A-Z0-9_]+$/u.test(causeCode)
        ? cause
        : undefined;
}
function relativeParentPath(relativePath) {
    const parentPath = path.dirname(relativePath);
    return parentPath === "." ? "" : parentPath;
}
function joinRootRelativePath(parentRelativePath, childName) {
    return parentRelativePath.length === 0 ? childName : path.join(parentRelativePath, childName);
}
async function findDirectoryEntry(root, relativePath) {
    const targetName = path.basename(relativePath);
    if (targetName.length === 0 || targetName === ".") {
        return undefined;
    }
    const entries = await listDirectoryEntries(root, relativeParentPath(relativePath));
    return entries.find((entry) => entry.name === targetName);
}
async function removeRootRelativePath(root, relativePath, suppressNotFound) {
    try {
        await root.remove(relativePath);
    }
    catch (error) {
        if (isNotFoundError(error)) {
            if (suppressNotFound) {
                return;
            }
            throw new FsSafeError("not-found", "file not found", {
                cause: error instanceof Error ? error : undefined,
            });
        }
        const filesystemCause = findPathAliasFilesystemCause(error);
        if (filesystemCause) {
            throw filesystemCause;
        }
        throw error;
    }
}
function assertNotSymbolicLink(relativePath, entry) {
    if (!entry.isSymbolicLink) {
        return;
    }
    throw new FsSafeError("symlink", `symlink not allowed: ${relativePath}`);
}
async function removeDirectoryEntry(root, relativePath, suppressNotFound) {
    const entry = await findDirectoryEntry(root, relativePath).catch((error) => {
        if (suppressNotFound && isNotFoundError(error)) {
            return undefined;
        }
        throw error;
    });
    if (!entry) {
        await removeRootRelativePath(root, relativePath, suppressNotFound);
        return;
    }
    assertNotSymbolicLink(relativePath, entry);
    if (entry.isDirectory) {
        const children = (await listDirectoryEntries(root, relativePath).catch((error) => {
            if (suppressNotFound && isNotFoundError(error)) {
                return undefined;
            }
            throw error;
        }))?.toSorted(compareDirectoryEntryNames);
        if (!children) {
            await removeRootRelativePath(root, relativePath, suppressNotFound);
            return;
        }
        for (const child of children) {
            await removeDirectoryEntry(root, joinRootRelativePath(relativePath, child.name), suppressNotFound);
        }
    }
    await removeRootRelativePath(root, relativePath, suppressNotFound);
}
export async function removePathWithinRoot(params) {
    const root = await fsSafeRoot(params.rootDir);
    const suppressNotFound = params.force !== false;
    const recursive = params.recursive === true;
    const entry = await findDirectoryEntry(root, params.relativePath).catch((error) => {
        if (suppressNotFound && isNotFoundError(error)) {
            return undefined;
        }
        throw error;
    });
    if (!entry) {
        await removeRootRelativePath(root, params.relativePath, suppressNotFound);
        return;
    }
    if (!recursive || !entry.isDirectory) {
        assertNotSymbolicLink(params.relativePath, entry);
        await removeRootRelativePath(root, params.relativePath, suppressNotFound);
        return;
    }
    await removeDirectoryEntry(root, params.relativePath, suppressNotFound);
}
