// Memory Host SDK module implements read file behavior.
import fs from "node:fs/promises";
import path from "node:path";
import { resolveMemoryHostAgentContextLimits, resolveMemoryHostAgentWorkspaceDir, resolveMemoryHostSearchPathConfig, } from "./config-utils.js";
import { isExplicitExtraMarkdownFilePath } from "./explicit-extra-markdown.js";
import { assertNoSymlinkParents, isFileMissingError, isPathInside, isPathInsideWithRealpath, readRegularFile, root, statRegularFile, } from "./fs-utils.js";
import { isMemoryPath, matchesExtraMemoryPathEntry, normalizeExtraMemoryPathEntries, } from "./internal.js";
import { buildMemoryReadResult, DEFAULT_MEMORY_READ_LINES, } from "./read-file-shared.js";
import { retryTransientMemoryRead } from "./read-retry.js";
// Secure markdown memory-file reader for workspace and configured extra paths.
/** Check that an absolute path stays inside an allowed extra directory without symlink escapes. */
async function isAllowedAdditionalDirectoryPath(additionalPath, absPath) {
    if (!isPathInside(additionalPath, absPath)) {
        return false;
    }
    try {
        await assertNoSymlinkParents({ rootDir: additionalPath, targetPath: absPath });
    }
    catch {
        return false;
    }
    if (!isPathInsideWithRealpath(additionalPath, absPath)) {
        try {
            await fs.lstat(absPath);
        }
        catch (err) {
            return isFileMissingError(err);
        }
        return false;
    }
    return true;
}
/** Return true when a file vanished after path validation but before content read. */
function isFileDisappearedDuringReadError(err) {
    return (isFileMissingError(err) ||
        Boolean(err &&
            typeof err === "object" &&
            "code" in err &&
            err.code === "path-mismatch"));
}
/** Read a validated memory markdown file from workspace or configured extra paths. */
export async function readMemoryFile(params) {
    const rawPath = params.relPath.trim();
    if (!rawPath) {
        throw new Error("path required");
    }
    const absPath = path.isAbsolute(rawPath)
        ? path.resolve(rawPath)
        : path.resolve(params.workspaceDir, rawPath);
    const relPath = path.relative(params.workspaceDir, absPath).replace(/\\/g, "/");
    const inWorkspace = relPath.length > 0 && !relPath.startsWith("..") && !path.isAbsolute(relPath);
    const allowedWorkspace = inWorkspace && isMemoryPath(relPath);
    let allowedAdditional = false;
    if (!allowedWorkspace && (params.extraPaths?.length ?? 0) > 0) {
        const additionalPaths = normalizeExtraMemoryPathEntries(params.workspaceDir, params.extraPaths);
        for (const additionalPath of additionalPaths) {
            try {
                const stat = await fs.lstat(additionalPath.path);
                if (stat.isSymbolicLink()) {
                    continue;
                }
                if (stat.isDirectory()) {
                    if (matchesExtraMemoryPathEntry(additionalPath, absPath) &&
                        (await isAllowedAdditionalDirectoryPath(additionalPath.path, absPath))) {
                        const candidateStat = await fs.lstat(absPath).catch(() => null);
                        if (candidateStat?.isSymbolicLink()) {
                            continue;
                        }
                        allowedAdditional = "directory";
                        break;
                    }
                    continue;
                }
                if (stat.isFile() &&
                    absPath === additionalPath.path &&
                    isExplicitExtraMarkdownFilePath(absPath)) {
                    allowedAdditional = "file";
                    break;
                }
            }
            catch { }
        }
    }
    if (!allowedWorkspace && !allowedAdditional) {
        throw new Error("path required");
    }
    if (!absPath.endsWith(".md") && allowedAdditional !== "file") {
        throw new Error("path required");
    }
    if (allowedWorkspace) {
        try {
            // Workspace reads use the safe fs root so symlink escapes are rejected before file IO.
            const workspaceRoot = await root(params.workspaceDir);
            await workspaceRoot.resolve(relPath);
        }
        catch (err) {
            if (isFileMissingError(err)) {
                return { status: "not_found", text: "", path: relPath };
            }
            throw err;
        }
    }
    const statResult = await statRegularFile(absPath);
    if (statResult.missing) {
        return { status: "not_found", text: "", path: relPath };
    }
    let content;
    try {
        content = (await retryTransientMemoryRead(() => readRegularFile({ filePath: absPath }), `read memory file ${absPath}`)).buffer.toString("utf-8");
    }
    catch (err) {
        if (isFileDisappearedDuringReadError(err)) {
            return { status: "not_found", text: "", path: relPath };
        }
        throw err;
    }
    return buildMemoryReadResult({
        content,
        relPath,
        from: params.from,
        lines: params.lines,
        defaultLines: params.defaultLines ?? DEFAULT_MEMORY_READ_LINES,
        maxChars: params.maxChars,
        suggestReadFallback: allowedWorkspace,
    });
}
/** Resolve agent memory config and read one memory file for that agent. */
export async function readAgentMemoryFile(params) {
    const settings = resolveMemoryHostSearchPathConfig(params.cfg, params.agentId);
    if (!settings) {
        throw new Error("memory search disabled");
    }
    const contextLimits = resolveMemoryHostAgentContextLimits(params.cfg, params.agentId);
    return await readMemoryFile({
        workspaceDir: resolveMemoryHostAgentWorkspaceDir(params.cfg, params.agentId),
        extraPaths: settings.extraPaths,
        relPath: params.relPath,
        from: params.from,
        lines: params.lines,
        maxChars: contextLimits?.memoryGetMaxChars,
    });
}
