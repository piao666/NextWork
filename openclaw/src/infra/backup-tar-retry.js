import { sleep } from "../utils/sleep.js";
const BACKUP_TAR_MAX_ATTEMPTS = 3;
const BACKUP_TAR_BACKOFF_MS = [10000, 20000];
function isTarEofRaceError(err) {
    if (!err || typeof err !== "object") {
        return false;
    }
    const code = err.code;
    if (code === "EOF") {
        return true;
    }
    // Match only node-tar's grow/shrink race errors and truncated archive code.
    // Broad EOF matching also catches unrelated TLS failures and causes pointless retries.
    const message = err.message ?? "";
    return /(did not encounter expected|encountered unexpected) EOF|TAR_BAD_ARCHIVE/i.test(message);
}
function resolveBackupTarAttemptTempPath(tempArchivePath, attempt) {
    return attempt === 1 ? tempArchivePath : `${tempArchivePath}.retry-${attempt}`;
}
export async function writeTarArchiveWithRetry(params) {
    const sleepFn = params.sleepMs ?? sleep;
    let lastErr;
    let attempts = 0;
    for (let attempt = 1; attempt <= BACKUP_TAR_MAX_ATTEMPTS; attempt += 1) {
        attempts = attempt;
        const attemptTempArchivePath = resolveBackupTarAttemptTempPath(params.tempArchivePath, attempt);
        try {
            return await params.runTar(attemptTempArchivePath);
        }
        catch (err) {
            lastErr = err;
            if (!isTarEofRaceError(err) || attempt === BACKUP_TAR_MAX_ATTEMPTS) {
                break;
            }
            // The writer owns checked cleanup inside the private staging directory.
            // A fresh path keeps retries independent when a changed entry is preserved.
            const backoff = BACKUP_TAR_BACKOFF_MS[attempt - 1] ?? 0;
            const offendingPath = err.path;
            params.log?.(`Backup archiver hit a live-write race${offendingPath ? ` on ${offendingPath}` : ""} (attempt ${attempt}/${BACKUP_TAR_MAX_ATTEMPTS}); retrying in ${Math.round(backoff / 1000)}s.`);
            await sleepFn(backoff);
        }
    }
    const final = lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    const offendingPath = lastErr?.path;
    const attemptSuffix = `after ${attempts} attempt${attempts === 1 ? "" : "s"}`;
    const suffix = offendingPath
        ? ` (last offending path: ${offendingPath}, ${attemptSuffix})`
        : ` (${attemptSuffix})`;
    throw new Error(`Backup archive write failed: ${final.message}${suffix}`, { cause: final });
}
