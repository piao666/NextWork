import fs from "node:fs/promises";
import { publishFileExclusive, syncDirectory, } from "@openclaw/fs-safe/durability";
import { sameFileIdentity } from "./fs-safe-advanced.js";
import { FsSafeError } from "./fs-safe.js";
export { ensureDurableDirectory, isHardlinkFallbackError, pinDirectory, publishFileExclusive, sha256File, syncDirectory, syncDirectoryBestEffortSync, } from "@openclaw/fs-safe/durability";
function isUnsupportedDirectorySyncError(error) {
    const code = error.code;
    return (code === "EINVAL" ||
        code === "ENOTSUP" ||
        code === "ENOSYS" ||
        (process.platform === "win32" && (code === "EISDIR" || code === "EPERM" || code === "EACCES")));
}
/** Require a real directory sync at product commit boundaries. */
export function requireDirectorySync(outcome, label) {
    if (outcome.status !== "unsupported" || process.platform === "win32") {
        return;
    }
    const code = outcome.code ? ` (${outcome.code})` : "";
    throw new Error(`${label} does not support crash-durable directory synchronization${code}.`);
}
export function getPublishFileExclusiveFailureDetails(error) {
    if (!(error instanceof FsSafeError)) {
        return undefined;
    }
    const details = error.details;
    if (!details ||
        typeof details.targetCreated !== "boolean" ||
        (details.cleanup !== "removed" &&
            details.cleanup !== "preserved" &&
            details.cleanup !== "unknown")) {
        return undefined;
    }
    return details;
}
function postPublicationFailure(params) {
    const cause = params.error instanceof Error ? params.error : new Error(String(params.error));
    return new FsSafeError(params.error instanceof FsSafeError ? params.error.code : "helper-failed", `File publication failed after target creation: ${cause.message}`, {
        cause,
        details: {
            phase: params.phase,
            targetCreated: true,
            targetIdentity: {
                dev: params.published.identity.dev,
                ino: params.published.identity.ino,
            },
            // After publication succeeds, pathname cleanup cannot atomically prove
            // it still owns the target. Callers use this receipt with their pinned guards.
            cleanup: "preserved",
        },
    });
}
/** Publish one file without replacement under OpenClaw's durability policy. */
export async function publishFileNoClobber(sourcePath, targetPath, options) {
    const sourceIdentity = await fs.lstat(sourcePath);
    const published = await publishFileExclusive({
        sourcePath,
        targetPath,
        expectedSourceIdentity: sourceIdentity,
        strategy: options.strategy,
    });
    const degraded = published.directorySync.status === "unsupported";
    if (options.durability === "fail-closed") {
        try {
            requireDirectorySync(published.directorySync, "File publication directory");
        }
        catch (error) {
            throw postPublicationFailure({
                error,
                phase: "directory-sync",
                published,
            });
        }
    }
    if (options.moveSource) {
        try {
            const currentSource = await fs.lstat(sourcePath);
            if (!currentSource.isFile() || !sameFileIdentity(currentSource, sourceIdentity)) {
                throw new Error(`File publication source changed before removal: ${sourcePath}`);
            }
            await fs.unlink(sourcePath);
        }
        catch (error) {
            throw postPublicationFailure({
                error,
                phase: published.method === "hardlink" ? "hardlink-verify" : "copy-verify",
                published,
            });
        }
    }
    return { ...published, durability: degraded ? "degraded" : "durable" };
}
/** Compatibility adapter for former best-effort call sites. */
export async function syncDirectoryIfSupported(directoryPath) {
    try {
        return await syncDirectory(directoryPath);
    }
    catch (error) {
        if (!isUnsupportedDirectorySyncError(error)) {
            throw error;
        }
        const code = error.code;
        return code ? { status: "unsupported", code } : { status: "unsupported" };
    }
}
