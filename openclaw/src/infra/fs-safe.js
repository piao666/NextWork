// Re-exports fs-safe helpers with OpenClaw defaults and wrappers.
import "./fs-safe-defaults.js";
import fs from "node:fs/promises";
import path from "node:path";
import { ensureDirectoryWithinRoot, findExistingAncestor } from "@openclaw/fs-safe/advanced";
import { writeExternalFileWithinRoot as writeExternalFileWithinRootBase } from "@openclaw/fs-safe/output";
import { root as fsSafeRoot, } from "@openclaw/fs-safe/root";
export { FsSafeError } from "@openclaw/fs-safe/errors";
export { assertAbsolutePathInput, canonicalPathFromExistingAncestor, findExistingAncestor, resolveAbsolutePathForRead, resolveAbsolutePathForWrite, } from "@openclaw/fs-safe/advanced";
export { isPathInside } from "@openclaw/fs-safe/path";
export { pathExists, pathExistsSync } from "@openclaw/fs-safe/advanced";
export { movePathToTrash } from "@openclaw/fs-safe/advanced";
export { readLocalFileFromRoots, resolveLocalPathFromRootsSync } from "@openclaw/fs-safe/advanced";
export { appendRegularFile, appendRegularFileSync, readRegularFile, readRegularFileSync, resolveRegularFileAppendFlags, statRegularFile, statRegularFileSync, } from "@openclaw/fs-safe/advanced";
export { openLocalFileSafely, readLocalFileSafely, resolveOpenedFileRealPathForHandle, } from "@openclaw/fs-safe/root";
export { sanitizeUntrustedFileName } from "./fs-safe-advanced.js";
export { readSecureFile, } from "@openclaw/fs-safe/secure-file";
export { walkDirectory, walkDirectorySync, } from "@openclaw/fs-safe/walk";
export { withTimeout } from "@openclaw/fs-safe/advanced";
export async function root(rootDir, defaults) {
    return await fsSafeRoot(rootDir, defaults);
}
export async function ensureAbsoluteDirectory(dirPath, options) {
    const absolutePath = path.resolve(dirPath);
    const scopeLabel = options?.scopeLabel ?? "directory";
    const existingAncestor = await findExistingAncestor(absolutePath);
    if (!existingAncestor) {
        return { ok: false, error: new Error(`Invalid path: must stay within ${scopeLabel}`) };
    }
    if (existingAncestor === absolutePath) {
        try {
            const stat = await fs.lstat(absolutePath);
            if (!stat.isSymbolicLink() && stat.isDirectory()) {
                return { ok: true, path: absolutePath };
            }
        }
        catch {
            // Fall through to the uniform invalid-path result below.
        }
        return { ok: false, error: new Error(`Invalid path: must stay within ${scopeLabel}`) };
    }
    const result = await ensureDirectoryWithinRoot({
        rootDir: existingAncestor,
        requestedPath: path.relative(existingAncestor, absolutePath),
        scopeLabel,
        mode: options?.mode,
    });
    if (result.ok) {
        return result;
    }
    return { ok: false, error: new Error(result.error) };
}
export async function writeExternalFileWithinRoot(options) {
    const requestedPath = path.resolve(options.rootDir, options.path);
    const result = await writeExternalFileWithinRootBase({
        rootDir: options.rootDir,
        path: options.path,
        write: options.write,
        staging: "sibling",
        fallbackFileName: options.fallbackFileName ?? options.tempPrefix,
    });
    // Preserve the caller-facing path spelling while carrying forward any
    // portable basename selected by fs-safe (for example, /var vs /private/var).
    return { path: path.join(path.dirname(requestedPath), path.basename(result.path)) };
}
/** @deprecated Use root(rootDir).read(relativePath, options). */
export async function readFileWithinRoot(params) {
    const fsRoot = await fsSafeRoot(params.rootDir);
    return await fsRoot.read(params.relativePath, {
        hardlinks: params.rejectHardlinks === false ? "allow" : "reject",
        maxBytes: params.maxBytes,
        nonBlockingRead: params.nonBlockingRead,
        symlinks: params.allowSymlinkTargetWithinRoot === true ? "follow-within-root" : "reject",
    });
}
/** @deprecated Use root(rootDir).write(relativePath, data, options). */
export async function writeFileWithinRoot(params) {
    const fsRoot = await fsSafeRoot(params.rootDir);
    await fsRoot.write(params.relativePath, params.data, {
        encoding: params.encoding,
        mkdir: params.mkdir,
    });
}
