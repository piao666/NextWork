/**
 * Logger module using electron-log
 * Intercepts console.* methods and writes to file + console simultaneously.
 *
 * Log file locations:
 *   macOS:   ~/Library/Logs/LobsterAI/main-YYYY-MM-DD.log
 *   Windows: %USERPROFILE%\AppData\Roaming\LobsterAI\logs\main-YYYY-MM-DD.log
 *   Linux:   ~/.config/LobsterAI/logs/main-YYYY-MM-DD.log
 *
 * Rotation policy:
 *   - Daily log files (one file per calendar day)
 *   - Max 80 MB per file; on overflow electron-log rotates to .old.log
 *   - Files older than 7 days are pruned on startup
 */

import log from 'electron-log/main';
import fs from 'fs';
import path from 'path';

import { PRODUCT_NAME } from './appConstants';
import { sanitizeLogArguments } from './libs/sanitizeForLog';

const LOG_RETENTION_DAYS = 7;
const LOG_MAX_SIZE = 80 * 1024 * 1024; // 80 MB

/**
 * Daily main logs plus their rotated archives, in one place so pruning and
 * export agree on what counts as a log file. Accepts the legacy `.old.log`
 * name because installs upgraded from older builds already have those on disk.
 */
export const LOG_FILE_RE = /^main-\d{4}-\d{2}-\d{2}(?:\.old|\.\d+)?\.log$/;

/**
 * Rotate the active log to the next free archive name instead of letting
 * electron-log do it.
 *
 * electron-log's default (transports/file/index.js archiveLogFn) renames to a
 * fixed `main-<date>.old.log` and, when that rename throws — the usual case on
 * a user's machine, where AV or a sync client holds the file open — falls back
 * to `file.crop(256 KB)`. Since this logger rotates on size *and* reuses one
 * file name per calendar day, a machine writing >80 MB/day hits it repeatedly:
 * the second rotation of the day overwrites the first archive, and any failed
 * rename truncates 80 MB of diagnostics down to 256 KB — the "my logs were
 * wiped" report. 2026-09-26: a user machine showed exactly that, and it cost us
 * the evidence for two engine incidents on the same box.
 *
 * So: pick the first unused `main-<date>.<n>.log`, and if the rename fails,
 * leave the file alone and keep appending. An oversized log is recoverable;
 * a cropped one is not.
 */
function rotateLogWithoutDataLoss(file: { toString(): string }): void {
  try {
    const activePath = String(file);
    const parsed = path.parse(activePath);
    for (let index = 1; index < 1000; index += 1) {
      const archivePath = path.join(parsed.dir, `${parsed.name}.${index}${parsed.ext}`);
      try {
        if (fs.existsSync(archivePath)) continue;
        fs.renameSync(activePath, archivePath);
      } catch {
        // Deliberately no crop fallback: keep writing to the active file rather
        // than discard what is already in it.
      }
      return;
    }
  } catch {
    // Never throw: electron-log calls this synchronously from its write path,
    // where escaping here would take logging down entirely.
  }
}

/** Captured on first resolvePathFn call; used for pruning and export. */
let _logDir: string | undefined;

function todayStr(): string {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

function logDir(): string {
  return _logDir ?? path.dirname(log.transports.file.getFile().path);
}

/**
 * Initialize logging system.
 * Must be called early in main process, before any console output.
 */
export function initLogger(): void {
  // Daily rotation: one file per calendar day
  log.transports.file.resolvePathFn = (vars) => {
    _logDir = vars.libraryDefaultDir;
    return path.join(vars.libraryDefaultDir, `main-${todayStr()}.log`);
  };

  // File transport config
  log.transports.file.level = 'debug';
  log.transports.file.maxSize = LOG_MAX_SIZE;
  log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}';
  // Take over rotation: never overwrite an archive, never crop on failure
  // (see rotateLogWithoutDataLoss for the 2026-09-26 wiped-logs incident).
  log.transports.file.archiveLogFn = (file) => rotateLogWithoutDataLoss(file);

  // Console transport config
  log.transports.console.level = 'debug';
  log.transports.console.format = '{text}';

  // Intercept console.* methods so all existing console.log/error/warn
  // across 25+ files are automatically captured without any code changes.
  // electron-log correctly serializes Error objects (with stack traces),
  // unlike JSON.stringify which outputs '{}' for Error instances.
  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalInfo = console.info;
  const originalDebug = console.debug;

  console.log = (...args: any[]) => {
    const safeArgs = sanitizeLogArguments(args);
    originalLog.apply(console, safeArgs);
    log.info(...safeArgs);
  };
  console.error = (...args: any[]) => {
    const safeArgs = sanitizeLogArguments(args);
    originalError.apply(console, safeArgs);
    log.error(...safeArgs);
  };
  console.warn = (...args: any[]) => {
    const safeArgs = sanitizeLogArguments(args);
    originalWarn.apply(console, safeArgs);
    log.warn(...safeArgs);
  };
  console.info = (...args: any[]) => {
    const safeArgs = sanitizeLogArguments(args);
    originalInfo.apply(console, safeArgs);
    log.info(...safeArgs);
  };
  console.debug = (...args: any[]) => {
    const safeArgs = sanitizeLogArguments(args);
    originalDebug.apply(console, safeArgs);
    log.debug(...safeArgs);
  };

  // Disable electron-log's own console transport to avoid double printing
  // (we already call originalLog above, so electron-log only needs to write to file)
  log.transports.console.level = false;

  // Remove log files older than retention window
  pruneOldLogs();

  // Log startup marker
  log.info('='.repeat(60));
  log.info(`${PRODUCT_NAME} started (${process.platform} ${process.arch})`);
  log.info('='.repeat(60));
}

/** Delete daily main-*.log files whose mtime exceeds the retention window. */
function pruneOldLogs(): void {
  const dir = logDir();
  if (!fs.existsSync(dir)) return;

  const cutoffMs = Date.now() - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;

  for (const file of fs.readdirSync(dir)) {
    if (!LOG_FILE_RE.test(file)) continue;
    const filePath = path.join(dir, file);
    try {
      if (fs.statSync(filePath).mtimeMs < cutoffMs) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // ignore individual failures
    }
  }
}

/**
 * Get today's log file path (for display / open-in-folder).
 */
export function getLogFilePath(): string {
  return log.transports.file.getFile().path;
}

/**
 * Return archive entries for all daily main log files within the last 7 days.
 * Suitable for passing directly to exportLogsZip.
 */
export function getRecentMainLogEntries(): Array<{ archiveName: string; filePath: string }> {
  const dir = logDir();
  if (!fs.existsSync(dir)) return [];

  const cutoffMs = Date.now() - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;

  return fs.readdirSync(dir)
    .filter((f) => LOG_FILE_RE.test(f))
    .map((f) => ({ archiveName: f, filePath: path.join(dir, f) }))
    .filter(({ filePath }) => {
      try {
        return fs.statSync(filePath).mtimeMs >= cutoffMs;
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.archiveName.localeCompare(b.archiveName));
}

/**
 * Log instance for direct usage if needed
 */
export { log };
