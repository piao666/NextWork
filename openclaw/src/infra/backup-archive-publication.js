import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { removePreparedBackupArchive, } from "./backup-create-stream.js";
import { getPublishFileExclusiveFailureDetails, isHardlinkFallbackError, publishFileExclusive, requireDirectorySync, syncDirectoryIfSupported, } from "./directory-durability.js";
import { sameFileIdentity } from "./fs-safe-advanced.js";
function pathsEqual(left, right) {
    const resolvedLeft = path.resolve(left);
    const resolvedRight = path.resolve(right);
    return process.platform === "win32"
        ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
        : resolvedLeft === resolvedRight;
}
async function assertTargetAbsent(targetPath) {
    try {
        await fs.lstat(targetPath);
    }
    catch (error) {
        if (error.code === "ENOENT") {
            return;
        }
        throw error;
    }
    throw new Error(`Refusing to overwrite existing backup archive: ${targetPath}`);
}
async function removeDirectoryIfOwned(directoryPath, expectedIdentity) {
    // This is a cooperative same-user fence, not hostile local-user isolation;
    // SECURITY.md treats co-equal host mutation as inside the operator boundary.
    const currentIdentity = await fs.lstat(directoryPath).catch(() => undefined);
    if (!currentIdentity ||
        !currentIdentity.isDirectory() ||
        !sameFileIdentity(expectedIdentity, currentIdentity)) {
        return false;
    }
    try {
        await fs.rmdir(directoryPath);
        return true;
    }
    catch {
        return false;
    }
}
async function removeStagingDirectoryIfOwned(plan) {
    return await removeDirectoryIfOwned(plan.stagingDir, plan.stagingIdentity);
}
export async function createBackupArchivePublication(outputPath) {
    const requestedOutputPath = path.resolve(outputPath);
    const requestedParentPath = path.dirname(requestedOutputPath);
    const canonicalParentPath = await fs.realpath(requestedParentPath);
    const parentIdentity = await fs.lstat(canonicalParentPath);
    if (!parentIdentity.isDirectory()) {
        throw new Error(`Backup output parent is not a directory: ${requestedParentPath}`);
    }
    const canonicalOutputPath = path.join(canonicalParentPath, path.basename(requestedOutputPath));
    await assertTargetAbsent(canonicalOutputPath);
    const stagingDir = await fs.mkdtemp(path.join(canonicalParentPath, `.openclaw-backup-publish-${randomUUID()}-`));
    let stagingIdentity;
    try {
        stagingIdentity = await fs.lstat(stagingDir);
        await fs.chmod(stagingDir, 0o700);
        return {
            canonicalOutputPath,
            canonicalParentPath,
            parentReceipt: {
                path: canonicalParentPath,
                realPath: canonicalParentPath,
                identity: parentIdentity,
            },
            pendingCleanupArchives: [],
            requestedOutputPath,
            requestedParentPath,
            stagingDir,
            stagingIdentity,
            tempArchivePath: path.join(stagingDir, "archive.tar.gz.tmp"),
        };
    }
    catch (error) {
        if (stagingIdentity) {
            await removeDirectoryIfOwned(stagingDir, stagingIdentity);
        }
        throw error;
    }
}
function retainArchiveForCleanup(plan, receipt) {
    for (const [index, candidate] of plan.pendingCleanupArchives.entries()) {
        if (!pathsEqual(candidate.archivePath, receipt.archivePath)) {
            continue;
        }
        if (!candidate.identity || !receipt.identity) {
            if (!candidate.identity && receipt.identity) {
                plan.pendingCleanupArchives[index] = receipt;
            }
            return;
        }
        if (sameFileIdentity(candidate.identity, receipt.identity)) {
            return;
        }
    }
    plan.pendingCleanupArchives.push(receipt);
}
async function removePendingBackupArchive(plan, receipt) {
    if (!pathsEqual(path.dirname(receipt.archivePath), plan.stagingDir)) {
        return false;
    }
    if (receipt.identity) {
        return removePreparedBackupArchive(receipt);
    }
    let currentIdentity;
    try {
        currentIdentity = await fs.lstat(receipt.archivePath);
    }
    catch (error) {
        return error.code === "ENOENT";
    }
    if (!currentIdentity.isFile()) {
        return false;
    }
    return removePreparedBackupArchive({
        archivePath: receipt.archivePath,
        identity: currentIdentity,
    });
}
export async function cleanupBackupArchivePublication(plan, log) {
    const retainedArchives = plan.pendingCleanupArchives.splice(0);
    for (const receipt of retainedArchives) {
        if (!(await removePendingBackupArchive(plan, receipt))) {
            retainArchiveForCleanup(plan, receipt);
        }
    }
    if (await removeStagingDirectoryIfOwned(plan)) {
        await syncDirectoryIfSupported(plan.canonicalParentPath).catch(() => undefined);
        return;
    }
    const currentIdentity = await fs.lstat(plan.stagingDir).catch(() => undefined);
    if (currentIdentity) {
        log?.(`Backup archiver preserved changed or non-empty staging directory ${plan.stagingDir}.`);
    }
}
export async function publishPreparedBackupArchive(params) {
    const { plan, prepared } = params;
    let publicationPreserved = false;
    let committed = false;
    try {
        try {
            const publication = await publishFileExclusive({
                sourcePath: prepared.archivePath,
                targetPath: plan.canonicalOutputPath,
                expectedSourceIdentity: prepared.identity,
                parentReceipt: plan.parentReceipt,
                strategy: "link-required",
                onSyncFailure: "preserve",
            });
            publicationPreserved = true;
            requireDirectorySync(publication.directorySync, "Backup publication directory");
            committed = true;
        }
        catch (error) {
            const details = getPublishFileExclusiveFailureDetails(error);
            publicationPreserved ||= details?.cleanup === "preserved";
            if (error.code === "EEXIST") {
                throw new Error(`Refusing to overwrite existing backup archive: ${plan.requestedOutputPath}`, { cause: error });
            }
            if (isHardlinkFallbackError(error)) {
                throw new Error(`Atomic backup publication requires hard-link support in ${plan.requestedParentPath}.`, { cause: error });
            }
            if (error.code === "path-mismatch") {
                throw new Error(`Backup archive changed during publication: ${plan.requestedOutputPath}`, {
                    cause: error,
                });
            }
            throw error;
        }
        if (!removePreparedBackupArchive(prepared)) {
            retainArchiveForCleanup(plan, prepared);
            params.log?.(`Backup archiver preserved changed staging file ${prepared.archivePath}.`);
        }
        if (!(await removeStagingDirectoryIfOwned(plan))) {
            params.log?.(`Backup archiver preserved changed or non-empty staging directory ${plan.stagingDir}.`);
        }
        await syncDirectoryIfSupported(plan.canonicalParentPath).catch((error) => {
            params.log?.(`Backup archiver could not sync cleanup in ${plan.canonicalParentPath}: ${error.code ?? String(error)}.`);
        });
    }
    catch (error) {
        if (!committed) {
            if (publicationPreserved) {
                params.log?.(`Backup archiver preserved the final archive after publication failed: ${plan.requestedOutputPath}.`);
            }
            if (!removePreparedBackupArchive(prepared)) {
                retainArchiveForCleanup(plan, prepared);
            }
            await removeStagingDirectoryIfOwned(plan);
        }
        throw error;
    }
}
