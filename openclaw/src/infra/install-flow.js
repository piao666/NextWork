import fs from "node:fs/promises";
import path from "node:path";
import { resolveUserPath } from "../utils.js";
import { extractArchive, resolvePackedRootDir } from "./archive.js";
import { pathExists } from "./fs-safe.js";
import { withInstallWorkspace } from "./install-source-utils.js";
/** Resolve and stat a user-provided install path. */
export async function resolveExistingInstallPath(inputPath) {
    const resolvedPath = resolveUserPath(inputPath);
    if (!(await pathExists(resolvedPath))) {
        return { ok: false, error: `path not found: ${resolvedPath}` };
    }
    const stat = await fs.stat(resolvedPath);
    return { ok: true, resolvedPath, stat };
}
/** Extract an archive to a temp dir and run work against the detected package root. */
export async function withExtractedArchiveRoot(params) {
    return await withInstallWorkspace(params.tempDirPrefix, async (tmpDir) => {
        const extractDir = path.join(tmpDir, "extract");
        await fs.mkdir(extractDir, { recursive: true });
        params.logger?.info?.(`Extracting ${params.archivePath}…`);
        try {
            await extractArchive({
                archivePath: params.archivePath,
                destDir: extractDir,
                timeoutMs: params.timeoutMs,
                logger: params.logger,
            });
        }
        catch (err) {
            return { ok: false, error: `failed to extract archive: ${String(err)}` };
        }
        let rootDir;
        try {
            rootDir = await resolvePackedRootDir(extractDir, {
                rootMarkers: params.rootMarkers ? [...params.rootMarkers] : undefined,
            });
        }
        catch (err) {
            return { ok: false, error: String(err) };
        }
        return await params.onExtracted(rootDir);
    });
}
