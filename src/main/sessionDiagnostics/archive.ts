import fs from 'fs';
import { pipeline } from 'stream/promises';
import yazl from 'yazl';

import type { LogSourceReport } from './logManifest';
import type {
  CoworkSessionDiagnosticsArtifactEntry,
  CoworkSessionDiagnosticsData,
  CoworkSessionDiagnosticsEvidenceSection,
  CoworkSessionDiagnosticsLogEntry,
  CoworkSessionDiagnosticsMessageRow,
} from './types';

/**
 * Data-only packages are a few hundred KB. Once the machine logs ride along the
 * zip reaches tens of MB (a busy day of main-*.log alone is ~80 MB) and the
 * engine evidence adds a compressed pass over every log, so the watchdog has to
 * scale with what we actually asked it to write.
 */
const DATA_ONLY_EXPORT_TIMEOUT_MS = 30_000;
const FULL_EXPORT_TIMEOUT_MS = 600_000;
const MAX_TITLE_FILE_NAME_CHARS = 40;
const MAX_SESSION_ID_FILE_NAME_CHARS = 8;
/**
 * Bumped to 2 when `logs/` entries joined the package, to 3 when the logs were
 * regrouped under per-source subdirectories and `engine/` + `app/` evidence
 * joined them. Readers keying off the version must treat 3 as "logs paths are
 * `logs/<source>/<file>` now". `environment.json` (the process identity and the
 * resolved endpoints) rides the same evidence mechanism added in 3, so it needs
 * no bump of its own.
 */
const SESSION_DIAGNOSTICS_SCHEMA_VERSION = 3;

export interface SessionDiagnosticsArchiveInput {
  data: CoworkSessionDiagnosticsData;
  appVersion: string;
  exportedAt: string;
  /**
   * Machine logs to bundle under `logs/`. They are machine-wide (main / cowork /
   * gateway / engine) and therefore carry every session's text, which is a wider
   * blast radius than the session data itself — but they ride along anyway,
   * because logs are pruned and a report that arrives later can no longer prove
   * anything without them.
   */
  logEntries?: CoworkSessionDiagnosticsLogEntry[];
  /** What each log directory contained, so a reader can spot a missing source. */
  logSources?: LogSourceReport[];
  /** Raw engine/app evidence for this session (`engine/`, `app/`). */
  evidenceEntries?: CoworkSessionDiagnosticsArtifactEntry[];
  /** Per-section outcomes, including the ones that produced nothing. */
  evidenceSections?: CoworkSessionDiagnosticsEvidenceSection[];
}

export interface SessionDiagnosticsArchiveEntry {
  archiveName: string;
  content: string;
}

export interface SessionDiagnosticsStats {
  sessionId: string;
  title: string;
  totalMessages: number;
  messagesByType: Record<string, number>;
  visibleRailMessages: number;
  maxContentChars: number;
  maxAssistantContentChars: number;
  maxToolResultContentChars: number;
  totalContentChars: number;
  hasContinuityCapsule: boolean;
}

const padTwoDigits = (value: number): string => value.toString().padStart(2, '0');

const formatTimestampForFileName = (date: Date): string => (
  `${date.getFullYear()}${padTwoDigits(date.getMonth() + 1)}${padTwoDigits(date.getDate())}`
  + `-${padTwoDigits(date.getHours())}${padTwoDigits(date.getMinutes())}${padTwoDigits(date.getSeconds())}`
);

const sanitizeTitleFileNamePart = (value: string): string => {
  const sanitized = value
    .normalize('NFKC')
    .replace(/lobster\s*ai[\s_-]*/gi, '')
    .replace(/[^\p{L}\p{M}\p{N} _()-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return Array.from(sanitized).slice(0, MAX_TITLE_FILE_NAME_CHARS).join('').trim();
};

const sanitizeSessionIdFileNamePart = (value: string): string => {
  return value
    .normalize('NFKC')
    .replace(/[^A-Za-z0-9_-]+/g, '')
    .slice(0, MAX_SESSION_ID_FILE_NAME_CHARS);
};

const parseJsonObject = (value: string | null): Record<string, unknown> | null => {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
};

const isVisibleRailMessage = (row: CoworkSessionDiagnosticsMessageRow): boolean => {
  if (row.type === 'user') return Boolean(row.content.trim());
  if (row.type !== 'assistant' || !row.content.trim()) return false;

  const metadata = parseJsonObject(row.metadata);
  return metadata?.isThinking !== true;
};

export function buildSessionDiagnosticsDefaultFileName(input: {
  title: string;
  sessionId: string;
  now?: Date;
}): string {
  const titlePart = sanitizeTitleFileNamePart(input.title) || 'session';
  const sessionPart = sanitizeSessionIdFileNamePart(input.sessionId) || 'unknown';
  const timestamp = formatTimestampForFileName(input.now ?? new Date());
  return `${titlePart}-${sessionPart}-${timestamp}.zip`;
}

export function buildSessionDiagnosticsStats(
  data: CoworkSessionDiagnosticsData,
): SessionDiagnosticsStats {
  const messagesByType: Record<string, number> = {};
  let visibleRailMessages = 0;
  let maxContentChars = 0;
  let maxAssistantContentChars = 0;
  let maxToolResultContentChars = 0;
  let totalContentChars = 0;

  for (const message of data.messages) {
    messagesByType[message.type] = (messagesByType[message.type] ?? 0) + 1;

    const contentChars = message.content.length;
    totalContentChars += contentChars;
    maxContentChars = Math.max(maxContentChars, contentChars);
    if (message.type === 'assistant') {
      maxAssistantContentChars = Math.max(maxAssistantContentChars, contentChars);
    }
    if (message.type === 'tool_result') {
      maxToolResultContentChars = Math.max(maxToolResultContentChars, contentChars);
    }
    if (isVisibleRailMessage(message)) {
      visibleRailMessages += 1;
    }
  }

  return {
    sessionId: data.session.id,
    title: data.session.title,
    totalMessages: data.messages.length,
    messagesByType,
    visibleRailMessages,
    maxContentChars,
    maxAssistantContentChars,
    maxToolResultContentChars,
    totalContentChars,
    hasContinuityCapsule: data.capsule !== null,
  };
}

/**
 * Machine log directories sit under the user's home (e.g.
 * `%APPDATA%/LobsterAI/logs`); the full path would embed the OS username into
 * a package that leaves the user's control. Keep only the final folder name —
 * the `source` field on the report already identifies what the directory is.
 */
function redactLogSourceDir(dir: string): string {
  const normalized = dir.replaceAll('\\', '/').replace(/\/+$/, '');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  return base.length > 0 ? base : '(root)';
}

export function buildSessionDiagnosticsArchiveEntries(
  input: SessionDiagnosticsArchiveInput,
): SessionDiagnosticsArchiveEntry[] {
  const stats = buildSessionDiagnosticsStats(input.data);
  const manifest = {
    schemaVersion: SESSION_DIAGNOSTICS_SCHEMA_VERSION,
    packageType: 'session-diagnostics',
    exportedAt: input.exportedAt,
    appVersion: input.appVersion,
    sessionId: input.data.session.id,
    title: input.data.session.title,
    files: [
      'session.json',
      'messages.jsonl',
      'capsule.json',
      'agent.json',
      'stats.json',
    ],
    // Full in-zip paths: log entries carry `logs/<source>/<file>` since v3.
    logs: (input.logEntries ?? []).map((entry) => entry.archiveName),
    // Per-directory outcome, including directories that held nothing — the
    // difference between "no logs were there" and "we never collected them".
    // The on-disk directory embeds the OS username and machine layout, and this
    // package leaves the user's control, so only the final folder name rides
    // along; the `source` key already identifies what the directory is.
    logSources: (input.logSources ?? []).map((source) => ({
      ...source,
      dir: redactLogSourceDir(source.dir),
    })),
    // Per-section outcome for the engine/app evidence, same reasoning.
    evidence: input.evidenceSections ?? [],
    evidenceFiles: (input.evidenceEntries ?? []).map((entry) => entry.archiveName),
  };
  const messagesJsonl = input.data.messages.map((message) => JSON.stringify(message)).join('\n');

  return [
    {
      archiveName: 'manifest.json',
      content: `${JSON.stringify(manifest, null, 2)}\n`,
    },
    {
      archiveName: 'session.json',
      content: `${JSON.stringify(input.data.session, null, 2)}\n`,
    },
    {
      archiveName: 'messages.jsonl',
      content: messagesJsonl ? `${messagesJsonl}\n` : '',
    },
    {
      archiveName: 'capsule.json',
      content: `${JSON.stringify(input.data.capsule, null, 2)}\n`,
    },
    {
      archiveName: 'agent.json',
      content: `${JSON.stringify(input.data.agent, null, 2)}\n`,
    },
    {
      archiveName: 'stats.json',
      content: `${JSON.stringify(stats, null, 2)}\n`,
    },
  ];
}

/**
 * Add a file to the zip as a bounded snapshot. yazl stats eagerly but reads
 * lazily, so a log being appended to (today's main-*.log during an active
 * session) would otherwise trip a size-mismatch error that pipeline() cannot
 * catch, leaving a corrupt zip behind.
 *
 * A file that vanished between listing and packaging is skipped rather than
 * failing the whole export; the manifest's per-source report still records that
 * it was expected.
 */
function addFileSnapshot(zipFile: yazl.ZipFile, archiveName: string, filePath: string): void {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return;
    if (stat.size > 0) {
      zipFile.addReadStream(
        fs.createReadStream(filePath, { start: 0, end: stat.size - 1 }),
        archiveName,
      );
    } else {
      zipFile.addBuffer(Buffer.alloc(0), archiveName);
    }
  } catch {
    // Ignore: see doc comment.
  }
}

export async function exportSessionDiagnosticsZip(
  outputPath: string,
  input: SessionDiagnosticsArchiveInput,
): Promise<void> {
  const zipFile = new yazl.ZipFile();

  zipFile.on('error', (err) => {
    (zipFile.outputStream as unknown as { destroy(err: Error): void }).destroy(err as Error);
  });

  for (const entry of buildSessionDiagnosticsArchiveEntries(input)) {
    zipFile.addBuffer(Buffer.from(entry.content, 'utf8'), entry.archiveName);
  }

  for (const artifact of input.evidenceEntries ?? []) {
    if (typeof artifact.content === 'string') {
      zipFile.addBuffer(Buffer.from(artifact.content, 'utf8'), artifact.archiveName);
      continue;
    }
    if (artifact.filePath) {
      addFileSnapshot(zipFile, artifact.archiveName, artifact.filePath);
    }
  }

  for (const logEntry of input.logEntries ?? []) {
    addFileSnapshot(zipFile, logEntry.archiveName, logEntry.filePath);
  }

  const outputStream = fs.createWriteStream(outputPath);
  const pipelinePromise = pipeline(zipFile.outputStream, outputStream);
  zipFile.end();

  const timeoutMs = (input.logEntries?.length ?? 0) > 0 || (input.evidenceEntries?.length ?? 0) > 0
    ? FULL_EXPORT_TIMEOUT_MS
    : DATA_ONLY_EXPORT_TIMEOUT_MS;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Session diagnostics export timed out')), timeoutMs);
  });

  try {
    await Promise.race([pipelinePromise, timeoutPromise]);
  } catch (error) {
    outputStream.destroy();
    pipelinePromise.catch(() => {});
    try { fs.unlinkSync(outputPath); } catch { /* ignore cleanup errors */ }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}