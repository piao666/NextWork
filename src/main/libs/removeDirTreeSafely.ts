/**
 * Directory removal that never follows a symlink/junction out of the tree.
 *
 * Why this exists (2026-09-26): third-party extension and plugin directories
 * under `vendor/openclaw-runtime/<target>/third-party-extensions/<id>` carry a
 * `node_modules/openclaw` junction that points back at the runtime root itself
 * (created per start by ensureThirdPartyPluginPeerLinks, so the plugin can
 * resolve the openclaw SDK). A plain `fs.rmSync(dir, { recursive: true })` — or
 * `fs.promises.rm(dir, { recursive: true })` — walks INTO that junction, so
 * "delete this plugin directory" becomes "delete the whole engine":
 * gateway-bundle.mjs / dist / node_modules / package.json all vanish.
 *
 * Symptoms of that, both seen in the field:
 *   1. Dev launch hangs ~20s with the window unresponsive while the main thread
 *      deletes ~200k files, then reports 引擎入口文件缺失.
 *   2. On a user's machine the same thing happens on plugin uninstall or on any
 *      re-copy of an extension, and the engine can never boot again until the
 *      runtime is rebuilt — the user has no way to repair it.
 * It fired twice in one afternoon locally (14:27 and 18:23), triggered by
 * nothing more than editing an extension's index.ts (its mtime becoming newer
 * than the installed copy forces a re-copy).
 *
 * Traversal here uses lstat only: a link is unlinked, never entered, so the
 * deletion cannot escape `dir` whatever the tree contains. Peer links are
 * re-created per start by ensureThirdPartyPluginPeerLinks, so removing one is
 * harmless.
 */
import fs from 'fs';
import path from 'path';

/** Remove `dir` recursively, unlinking links instead of following them. */
export const removeDirTreeSafely = (dir: string): void => {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    let stat: fs.Stats;
    try {
      // lstat (not stat) so a junction/symlink reports as a link instead of
      // the directory it points at.
      stat = fs.lstatSync(entryPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      try {
        fs.unlinkSync(entryPath);
      } catch {
        // Best effort: an unremovable link stays put, and is never entered.
      }
      continue;
    }
    if (stat.isDirectory()) {
      removeDirTreeSafely(entryPath);
      continue;
    }
    try {
      fs.unlinkSync(entryPath);
    } catch {
      // Best effort.
    }
  }
  try {
    fs.rmdirSync(dir);
  } catch {
    // Leftover entries (locked files) are left for the caller's copy to overwrite.
  }
};

/** Async twin of removeDirTreeSafely, for callers already on the promise path. */
export const removeDirTreeSafelyAsync = async (dir: string): Promise<void> => {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(entryPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      try {
        await fs.promises.unlink(entryPath);
      } catch {
        // Best effort: an unremovable link stays put, and is never entered.
      }
      continue;
    }
    if (stat.isDirectory()) {
      await removeDirTreeSafelyAsync(entryPath);
      continue;
    }
    try {
      await fs.promises.unlink(entryPath);
    } catch {
      // Best effort.
    }
  }
  try {
    await fs.promises.rmdir(dir);
  } catch {
    // Leftover entries (locked files) are left for the caller's copy to overwrite.
  }
};