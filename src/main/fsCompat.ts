/**
 * Safe recursive copy that bypasses fs.cpSync, which can crash (native-level)
 * when source paths contain non-ASCII characters (e.g. Chinese) on Windows
 * with certain Node.js/Electron versions.
 *
 * Uses fs.readdirSync + fs.copyFileSync as building blocks, which are proven
 * to handle non-ASCII paths correctly via libuv's wide-char API wrappers.
 */
import fs from 'fs';
import path from 'path';

export function cpRecursiveSync(
  src: string,
  dest: string,
  opts: { dereference?: boolean; force?: boolean; errorOnExist?: boolean } = {}
): void {
  const { dereference = false, force = false } = opts;
  const stat = dereference ? fs.statSync(src) : fs.lstatSync(src);

  if (stat.isDirectory()) {
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    for (const entry of fs.readdirSync(src)) {
      cpRecursiveSync(path.join(src, entry), path.join(dest, entry), opts);
    }
  } else if (stat.isFile()) {
    if (fs.existsSync(dest) && !force) {
      return;
    }
    const destDir = path.dirname(dest);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }
    fs.copyFileSync(src, dest);
  } else if (stat.isSymbolicLink()) {
    if (fs.existsSync(dest)) {
      if (!force) return;
      fs.unlinkSync(dest);
    }
    // Windows junctions/mount points store the link target in namespaced form
    // (\??\ or \\?\ prefixed substitute name). If readlinkSync hands that raw
    // form back (behavior varies across Node/Electron builds — 2026-09-16
    // incident: a prefixed + mojibake'd target was used verbatim and every
    // later fs call on the copied tree failed with ERROR_INVALID_NAME
    // "系统无法识别文件名"), strip the prefix so the copy stays a plain
    // drive-letter path. Recreate directory links as junctions: 'file'
    // symlinks need admin on Windows, junctions don't.
    let target = fs.readlinkSync(src);
    if (process.platform === 'win32') {
      const rawTarget = target;
      target = target.replace(/^(?:\\\\\?\\|\\\?\?\\)/, '');
      if (rawTarget !== target) {
        console.warn(
          `[fsCompat] cpRecursiveSync stripped a namespaced link target: ${JSON.stringify(rawTarget)} -> ${JSON.stringify(target)}`,
        );
      }
    }
    const looksLikeDir = /[\\/]$/.test(target) || fs.existsSync(target);
    fs.symlinkSync(target, dest, looksLikeDir && !path.extname(dest) ? 'junction' : 'file');
  }
}

/**
 * Async counterpart of cpRecursiveSync.
 *
 * Uses fs.promises (readdir + copyFile + stat/lstat) so each file copy is
 * dispatched to the libuv thread pool and the main-thread event loop can keep
 * servicing IPC / UI input between awaits. This is the critical difference
 * from the sync version: bulk copies no longer block the main process, which
 * previously froze the renderer (window drawn but clicks unresponsive for
 * 30s+) during startup skill sync.
 *
 * Mirrors the same trusted building blocks as cpRecursiveSync (libuv wide-char
 * wrappers), avoiding fs.promises.cp which shares the native crash path that
 * fs.cpSync has on non-ASCII paths on some Node/Electron versions.
 */
export async function cpRecursiveAsync(
  src: string,
  dest: string,
  opts: { dereference?: boolean; force?: boolean; errorOnExist?: boolean } = {}
): Promise<void> {
  const { dereference = false, force = false } = opts;
  const stat = await (dereference ? fs.promises.stat(src) : fs.promises.lstat(src));

  if (stat.isDirectory()) {
    await fs.promises.mkdir(dest, { recursive: true });
    for (const entry of await fs.promises.readdir(src)) {
      await cpRecursiveAsync(path.join(src, entry), path.join(dest, entry), opts);
    }
  } else if (stat.isFile()) {
    if (!force && fs.existsSync(dest)) {
      return;
    }
    const destDir = path.dirname(dest);
    if (!fs.existsSync(destDir)) {
      await fs.promises.mkdir(destDir, { recursive: true });
    }
    await fs.promises.copyFile(src, dest);
  } else if (stat.isSymbolicLink()) {
    if (fs.existsSync(dest)) {
      if (!force) return;
      await fs.promises.unlink(dest);
    }
    let target = await fs.promises.readlink(src);
    if (process.platform === 'win32') {
      target = target.replace(/^(?:\\\\\?\\|\\\?\?\\)/, '');
    }
    const looksLikeDir = /[\\/]$/.test(target) || fs.existsSync(target);
    await fs.promises.symlink(target, dest, looksLikeDir && !path.extname(dest) ? 'junction' : 'file');
  }
}
