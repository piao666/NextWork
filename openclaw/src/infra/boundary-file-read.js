// Exposes root-scoped file open helpers with fs-safe defaults.
import "./fs-safe-defaults.js";
import path from "node:path";
import { canonicalPathFromExistingAncestor, matchRootFileOpenFailure as matchRootFileOpenFailureFsSafe, openRootFile, readFileDescriptorBounded as readFileDescriptorBoundedFsSafe, readFileDescriptorBoundedSync as readFileDescriptorBoundedSyncFsSafe, } from "@openclaw/fs-safe/advanced";
import { FsSafeError } from "@openclaw/fs-safe/errors";
// Root-scoped file open helpers. Use these for user paths that must stay under
// an already trusted boundary.
export { canUseRootFileOpen, matchRootFileOpenFailure, openRootFile, openRootFileSync, } from "@openclaw/fs-safe/advanced";
/**
 * Opens a root-scoped file after canonicalizing symlink parents. fs-safe
 * rejects every symlink path component by default; the workspace contract
 * follows contained parent symlinks (directory aliases) while final-symlink
 * targets and out-of-root escapes stay rejected by openRootFile itself.
 */
export async function openRootFileFollowingParents(params) {
    let absolutePath = path.resolve(params.absolutePath);
    try {
        const canonicalParent = await canonicalPathFromExistingAncestor(path.dirname(absolutePath));
        absolutePath = path.join(canonicalParent, path.basename(absolutePath));
    }
    catch {
        // Keep the lexical path; openRootFile reports the boundary or IO failure.
    }
    return await openRootFile({ ...params, absolutePath });
}
// fs-safe folds ENOENT, ENOTDIR, and ELOOP into its `path` reason. Only the
// first two mean the artifact is absent; a symlink loop is an unreadable path.
const MISSING_PATH_ERROR_CODES = new Set(["ENOENT", "ENOTDIR"]);
function readFailureErrorCode(error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    return typeof code === "string" && code ? code : undefined;
}
export function isRootFileMissingFailure(failure) {
    return (failure.reason === "path" &&
        MISSING_PATH_ERROR_CODES.has(readFailureErrorCode(failure.error) ?? ""));
}
/**
 * Describes a root-scoped open failure without collapsing every cause into a
 * containment violation. Only `validation` means the path failed the boundary or
 * alias check; a missing artifact or an unreadable descriptor is an ordinary
 * operational state, and reporting those as escapes sends operators hunting a
 * security incident that never happened.
 */
export function describeRootFileOpenFailure(params) {
    const unreadable = (code) => `${params.subject} could not be read${code ? ` (${code})` : ""}: ${params.filePath}`;
    return matchRootFileOpenFailureFsSafe(params.failure, {
        path: (failure) => {
            const code = readFailureErrorCode(failure.error);
            return isRootFileMissingFailure(failure)
                ? `${params.subject} not found: ${params.filePath}`
                : unreadable(code);
        },
        validation: () => `${params.subject} escapes ${params.boundaryLabel} or fails alias checks: ${params.filePath}`,
        fallback: (failure) => unreadable(readFailureErrorCode(failure.error)),
    });
}
function preserveOpenClawOverflowError(error, maxBytes) {
    if (error instanceof FsSafeError && error.code === "too-large") {
        throw new RangeError(`File exceeds ${maxBytes} bytes`, { cause: error });
    }
    throw error;
}
/** Read a pinned descriptor without changing OpenClaw's user-facing overflow error. */
export async function readFileDescriptorBounded(fd, maxBytes) {
    try {
        return await readFileDescriptorBoundedFsSafe(fd, maxBytes);
    }
    catch (error) {
        return preserveOpenClawOverflowError(error, maxBytes);
    }
}
/** Synchronous variant for callers that own a pinned descriptor. */
export function readFileDescriptorBoundedSync(fd, maxBytes) {
    try {
        return readFileDescriptorBoundedSyncFsSafe(fd, maxBytes);
    }
    catch (error) {
        return preserveOpenClawOverflowError(error, maxBytes);
    }
}
