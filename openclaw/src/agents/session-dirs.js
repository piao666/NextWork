/**
 * Agent session directory discovery helpers.
 * Lists per-agent `sessions` directories under state roots in sorted order for
 * callers that scan persisted session stores.
 */
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
function mapAgentSessionDirs(agentsDir, entries, includeDirName) {
    return entries
        .filter((entry) => entry.isDirectory() && (includeDirName?.(entry.name) ?? true))
        .map((entry) => path.join(agentsDir, entry.name, "sessions"))
        .toSorted((a, b) => a.localeCompare(b));
}
/** Synchronous variant of per-agent session directory discovery. */
export function resolveAgentSessionDirsFromAgentsDirSync(agentsDir, includeDirName) {
    let entries;
    try {
        entries = fsSync.readdirSync(agentsDir, { withFileTypes: true });
    }
    catch (err) {
        const code = err.code;
        if (code === "ENOENT") {
            return [];
        }
        throw err;
    }
    return mapAgentSessionDirs(agentsDir, entries, includeDirName);
}
/** Lists per-agent session directories under a state directory. */
export async function resolveAgentSessionDirs(stateDir) {
    const agentsDir = path.join(stateDir, "agents");
    let entries;
    try {
        entries = await fs.readdir(agentsDir, { withFileTypes: true });
    }
    catch (err) {
        const code = err.code;
        if (code === "ENOENT") {
            return [];
        }
        throw err;
    }
    return mapAgentSessionDirs(agentsDir, entries);
}
