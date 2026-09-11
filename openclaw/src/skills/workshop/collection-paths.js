import fs from "node:fs/promises";
import path from "node:path";
import { canonicalizePath } from "../../agents/utils/paths.js";
import { resolveStateDir } from "../../config/paths.js";
import { sha256Hex } from "../../infra/crypto-digest.js";
import { removePathWithinRoot } from "../../infra/fs-safe-remove.js";
import { logWarn } from "../../logger.js";
const BACKUP_REL_DIR = path.join("skill-workshop", "collection-backups");
export function canonicalSkillCollectionWorkspace(workspaceDir) {
    return canonicalizePath(path.resolve(workspaceDir));
}
export function resolveSkillCollectionBackupRoot(workspaceDir, env) {
    return path.join(resolveStateDir(env), BACKUP_REL_DIR, sha256Hex(canonicalSkillCollectionWorkspace(workspaceDir)).slice(0, 16));
}
export async function pruneOlderSkillCollectionBackups(backupRoot, keepId) {
    try {
        for (const entry of await fs.readdir(backupRoot, { withFileTypes: true })) {
            if (entry.isDirectory() && entry.name !== keepId) {
                await removePathWithinRoot({
                    rootDir: backupRoot,
                    relativePath: entry.name,
                    recursive: true,
                    force: true,
                });
            }
        }
    }
    catch (error) {
        logWarn(`skill-workshop: failed to prune older collection backups: ${String(error)}`);
    }
}
