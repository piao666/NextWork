import path from "node:path";
import { readStableSqliteFileGeneration, sameSqliteFileGeneration, } from "./sqlite-file-generation.js";
function generationMatchesPath(pathname, expected) {
    try {
        return sameSqliteFileGeneration(expected, readStableSqliteFileGeneration(pathname));
    }
    catch {
        return false;
    }
}
/**
 * Per-path latch for terminal database-open failures (newer schema, proven
 * corruption). Recording quarantines the path: any live handle is closed and
 * every later open fails fast until doctor repairs the file and clears it.
 */
export function createSqliteTerminalOpenLatch(options) {
    const failures = new Map();
    return {
        get: (pathname) => {
            const resolvedPath = path.resolve(pathname);
            const failure = failures.get(resolvedPath);
            if (!failure) {
                return undefined;
            }
            if (failure.generation && !generationMatchesPath(resolvedPath, failure.generation)) {
                failures.delete(resolvedPath);
                return undefined;
            }
            return failure.error;
        },
        record: (pathname, error, generation) => {
            const resolvedPath = path.resolve(pathname);
            if (generation && !generationMatchesPath(resolvedPath, generation)) {
                return false;
            }
            failures.set(resolvedPath, { error, ...(generation ? { generation } : {}) });
            // Latch first. Close hooks may reenter.
            options.closeByPath(resolvedPath);
            if (generation && !generationMatchesPath(resolvedPath, generation)) {
                failures.delete(resolvedPath);
                return false;
            }
            return true;
        },
        clear: (pathname) => {
            failures.delete(path.resolve(pathname));
        },
        clearAll: () => {
            failures.clear();
        },
    };
}
