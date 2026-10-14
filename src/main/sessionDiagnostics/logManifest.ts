import fs from 'fs';
import path from 'path';

/**
 * Whole-machine log manifest for the session diagnostics package.
 *
 * The package used to cherry-pick logs with per-source date regexes and mtime
 * windows, which silently dropped evidence: `gateway-connection-diagnostics.log`
 * never matched the `gateway-YYYY-MM-DD.log` pattern, `cowork.log.old` was never
 * listed, and the gateway log's 3-day pruner deleted the scene before a report
 * arrived on day 4. Retention is already enforced by each source's own pruner,
 * so export enumerates what is on disk instead of re-filtering it.
 */

export interface LogArchiveEntry {
  /** Full path inside the zip, e.g. `logs/app/main-2026-10-13.log`. */
  archiveName: string;
  filePath: string;
}

export interface LogSourceReport {
  source: string;
  /** Directories are reported by path; explicit files are reported empty. */
  dir: string;
  status: 'ok' | 'empty' | 'missing';
  files: string[];
}

export interface LogCollectionResult {
  entries: LogArchiveEntry[];
  sources: LogSourceReport[];
}

export type LogSourceSpec =
  | { kind: 'dir'; source: string; dir: string }
  | { kind: 'file'; source: string; archiveName: string; filePath: string };

/** `*.log`, `*.log.old`, `*.log.1` — every naming scheme the sources use. */
const LOG_FILE_NAME_RE = /\.log(\.(old|\d+))*$/i;

/**
 * Names that must never ride along. The scanned directories do not hold
 * credential material today — `provider-keys.log` lives in the userData root,
 * which is deliberately not a source — but the package is a whole-machine
 * artifact that leaves the user's control, so the guard is by name rather than
 * by directory.
 */
const EXCLUDED_NAME_RE = /(credential|identity|token|secret|password|api[-_]?key|provider[-_]?keys)/i;

export function isCollectableLogFileName(fileName: string): boolean {
  if (EXCLUDED_NAME_RE.test(fileName)) return false;
  return LOG_FILE_NAME_RE.test(fileName);
}

export function listLogFilesInDir(dir: string): string[] {
  try {
    if (!fs.statSync(dir).isDirectory()) return [];
  } catch {
    return [];
  }
  try {
    return fs.readdirSync(dir).filter(isCollectableLogFileName).sort();
  } catch {
    return [];
  }
}

/**
 * Expand the source specs into archive entries. A missing directory or file is
 * reported rather than skipped silently — `sources` rides into the package
 * manifest so a later reader can tell "there was nothing" from "we never looked".
 */
export function collectMachineLogEntries(specs: LogSourceSpec[]): LogCollectionResult {
  const entries: LogArchiveEntry[] = [];
  const sources: LogSourceReport[] = [];

  for (const spec of specs) {
    if (spec.kind === 'file') {
      let exists = false;
      try {
        exists = fs.statSync(spec.filePath).isFile();
      } catch {
        exists = false;
      }
      if (exists) entries.push({ archiveName: spec.archiveName, filePath: spec.filePath });
      sources.push({
        source: spec.source,
        dir: path.dirname(spec.filePath),
        status: exists ? 'ok' : 'missing',
        files: exists ? [path.basename(spec.filePath)] : [],
      });
      continue;
    }

    const files = listLogFilesInDir(spec.dir);
    let dirExists = false;
    try {
      dirExists = fs.statSync(spec.dir).isDirectory();
    } catch {
      dirExists = false;
    }

    for (const fileName of files) {
      entries.push({
        archiveName: `logs/${spec.source}/${fileName}`,
        filePath: path.join(spec.dir, fileName),
      });
    }

    sources.push({
      source: spec.source,
      dir: spec.dir,
      status: !dirExists ? 'missing' : files.length > 0 ? 'ok' : 'empty',
      files,
    });
  }

  return { entries, sources };
}