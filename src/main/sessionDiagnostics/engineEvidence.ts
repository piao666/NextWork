import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

import { parseManagedSessionKey, resolveEngineSessionKey } from '../libs/openclawChannelSessionSync';
import type {
  CoworkSessionDiagnosticsArtifactEntry,
  CoworkSessionDiagnosticsEvidenceCollection,
  CoworkSessionDiagnosticsEvidenceSection,
} from './types';

/**
 * Raw engine-side evidence for one cowork session.
 *
 * The package's `messages.jsonl` is the app database's user-facing projection of
 * the conversation. It is not what the model actually received: tool call
 * arguments, tool results, thinking blocks and model snapshots live only in the
 * engine's `transcript_events` (and its per-run trajectory events), while the
 * machine logs carry no payloads at all — both model transports record metadata
 * only. Without this module every real investigation needs a second round trip
 * to the user's machine.
 *
 * Hard rules:
 * - Read-only. Never write to an engine database.
 * - Every section fails independently and reports why; one unreadable table must
 *   not fail the export or hide the sections that did succeed.
 */

const AGENT_DB_FILENAME = 'openclaw-agent.sqlite';
const STATE_DB_FILENAME = 'openclaw.sqlite';
/** Per-artifact cap; exceeded rows are dropped and the section marked truncated. */
const MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;

export interface EngineEvidenceInput {
  /** `<baseDir>/state`, from OpenClawEngineManager.getStateDir(). */
  stateDir: string;
  agentId: string;
  coworkSessionId: string;
  /**
   * `cowork_sessions.claude_session_id` when the row has one. Usually null in
   * practice, which is why the key is rebuilt from scratch below.
   *
   * 少数早期会话有值，但一律是**裸 uuid**（无 agent 命名空间）—— 那种形态引擎
   * 在多 agent 机器上根本路由不了，拿它去查 transcript 只会得到空证据（2026-10-19
   * 客户反馈包 `engine.transcript-events: empty` 正是这么来的）。形态判定统一走
   * resolveEngineSessionKey。
   */
  persistedSessionKey?: string | null;
}

export interface EngineSessionWindowRow {
  session_id: string;
  session_key: string;
  [column: string]: unknown;
}

export function buildEngineSessionKey(
  coworkSessionId: string,
  agentId: string,
  persistedSessionKey?: string | null,
): string {
  return resolveEngineSessionKey(coworkSessionId, agentId, persistedSessionKey);
}

/**
 * One cowork session owns several engine session keys over its life: scheduled
 * runs append `:run:<uuid>` (a fresh session id each run) and heartbeats append
 * `:heartbeat`. All of them are the same conversation as far as a report is
 * concerned, so the base key matches everything derived from it.
 */
export function isDerivedSessionKey(baseKey: string, candidate: string): boolean {
  return candidate === baseKey || candidate.startsWith(`${baseKey}:`);
}

function openReadOnly(dbPath: string): Database.Database | null {
  try {
    if (!fs.existsSync(dbPath)) return null;
    return new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    return null;
  }
}

function quotePlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

interface JsonlBuildResult {
  content: string;
  rows: number;
  bytes: number;
  truncated: boolean;
}

/**
 * Serialize rows to JSONL under a byte cap. Returns `truncated` rather than
 * throwing so the caller can ship a partial artifact and say so in the manifest.
 */
function buildJsonl(rows: Array<Record<string, unknown>>): JsonlBuildResult {
  const lines: string[] = [];
  let bytes = 0;
  let truncated = false;

  for (const row of rows) {
    let line: string;
    try {
      line = JSON.stringify(row);
    } catch {
      continue;
    }
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
    if (bytes + lineBytes > MAX_ARTIFACT_BYTES) {
      truncated = true;
      break;
    }
    lines.push(line);
    bytes += lineBytes;
  }

  return {
    content: lines.length > 0 ? `${lines.join('\n')}\n` : '',
    rows: lines.length,
    bytes,
    truncated,
  };
}

function parseEventJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/** Sections are appended in a fixed order so the manifest stays diffable. */
class EvidenceBuilder {
  private readonly entries: CoworkSessionDiagnosticsArtifactEntry[] = [];
  private readonly sections: CoworkSessionDiagnosticsEvidenceSection[] = [];

  addJsonl(name: string, archiveName: string, rows: Array<Record<string, unknown>>): void {
    const built = buildJsonl(rows);
    if (built.rows > 0) this.entries.push({ archiveName, content: built.content });
    this.sections.push({
      name,
      status: built.truncated ? 'truncated' : built.rows > 0 ? 'ok' : 'empty',
      ...(built.truncated ? { reason: `capped at ${MAX_ARTIFACT_BYTES} bytes` } : {}),
      rows: built.rows,
      bytes: built.bytes,
    });
  }

  addJson(name: string, archiveName: string, value: unknown): void {
    const content = `${JSON.stringify(value, null, 2)}\n`;
    this.entries.push({ archiveName, content });
    this.sections.push({ name, status: 'ok', bytes: Buffer.byteLength(content, 'utf8') });
  }

  addFile(name: string, archiveName: string, filePath: string, bytes: number): void {
    this.entries.push({ archiveName, filePath });
    this.sections.push({ name, status: 'ok', bytes });
  }

  failed(name: string, reason: string): void {
    this.sections.push({ name, status: 'failed', reason });
  }

  empty(name: string, reason?: string): void {
    this.sections.push({ name, status: 'empty', ...(reason ? { reason } : {}) });
  }

  build(): CoworkSessionDiagnosticsEvidenceCollection {
    return { entries: this.entries, sections: this.sections };
  }
}

interface EngineSessionResolution {
  baseKey: string;
  sessionIds: string[];
  sessionKeys: string[];
}

/**
 * Resolve which engine session ids belong to this cowork session. Returns an
 * empty id list when the session never reached the engine — a legitimate state
 * for a conversation that was never sent, not an error.
 */
function resolveEngineSessions(
  agentDb: Database.Database,
  baseKey: string,
): EngineSessionResolution {
  const rows = agentDb
    .prepare('SELECT session_id, session_key FROM session_windows')
    .all() as EngineSessionWindowRow[];
  const matched = rows.filter(
    (row) => typeof row.session_key === 'string' && isDerivedSessionKey(baseKey, row.session_key),
  );

  const sessionIds: string[] = [];
  const sessionKeys: string[] = [];
  for (const row of matched) {
    if (typeof row.session_id === 'string' && row.session_id) sessionIds.push(row.session_id);
    if (typeof row.session_key === 'string' && row.session_key) sessionKeys.push(row.session_key);
  }
  return { baseKey, sessionIds, sessionKeys };
}

function collectAgentDbEvidence(
  stateDir: string,
  agentId: string,
  baseKey: string,
  builder: EvidenceBuilder,
): EngineSessionResolution | null {
  const agentDbPath = path.join(stateDir, 'agents', agentId, 'agent', AGENT_DB_FILENAME);
  const agentDb = openReadOnly(agentDbPath);
  if (!agentDb) {
    builder.failed('engine.agent-db', `unreadable or missing: ${agentDbPath}`);
    return null;
  }

  try {
    let resolution: EngineSessionResolution;
    try {
      resolution = resolveEngineSessions(agentDb, baseKey);
    } catch (error) {
      builder.failed('engine.session-windows', error instanceof Error ? error.message : 'query failed');
      return null;
    }

    builder.addJson('engine.session-keys', 'engine/session-keys.json', {
      coworkSessionId: parseManagedSessionKey(baseKey)?.sessionId ?? null,
      baseKey,
      sessionKeys: resolution.sessionKeys,
      sessionIds: resolution.sessionIds,
    });

    if (resolution.sessionIds.length === 0) {
      builder.empty(
        'engine.transcript-events',
        'no engine session matches this conversation (it may never have been sent)',
      );
      return resolution;
    }

    try {
      const windows = agentDb
        .prepare(`SELECT * FROM session_windows WHERE session_id IN (${quotePlaceholders(resolution.sessionIds.length)})`)
        .all(...resolution.sessionIds) as Array<Record<string, unknown>>;
      builder.addJsonl('engine.session-windows', 'engine/session-windows.jsonl', windows);
    } catch (error) {
      builder.failed('engine.session-windows', error instanceof Error ? error.message : 'query failed');
    }

    try {
      const nodes = agentDb
        .prepare(`SELECT * FROM session_nodes WHERE session_key IN (${quotePlaceholders(resolution.sessionKeys.length)})`)
        .all(...resolution.sessionKeys) as Array<Record<string, unknown>>;
      builder.addJsonl('engine.session-nodes', 'engine/session-nodes.jsonl', nodes);
    } catch (error) {
      builder.failed('engine.session-nodes', error instanceof Error ? error.message : 'query failed');
    }

    try {
      const events = agentDb
        .prepare(`SELECT session_id, seq, created_at, event_json FROM transcript_events WHERE session_id IN (${quotePlaceholders(resolution.sessionIds.length)}) ORDER BY session_id ASC, seq ASC`)
        .all(...resolution.sessionIds) as Array<Record<string, unknown>>;
      builder.addJsonl(
        'engine.transcript-events',
        'engine/transcript-events.jsonl',
        events.map((row) => ({
          session_id: row.session_id,
          seq: row.seq,
          created_at: row.created_at,
          event: parseEventJson(row.event_json),
        })),
      );
    } catch (error) {
      builder.failed('engine.transcript-events', error instanceof Error ? error.message : 'query failed');
    }

    try {
      const trajectory = agentDb
        .prepare(`SELECT session_id, seq, run_id, created_at, event_json FROM trajectory_runtime_events WHERE session_id IN (${quotePlaceholders(resolution.sessionIds.length)}) ORDER BY session_id ASC, seq ASC`)
        .all(...resolution.sessionIds) as Array<Record<string, unknown>>;
      builder.addJsonl(
        'engine.trajectory-events',
        'engine/trajectory-events.jsonl',
        trajectory.map((row) => ({
          session_id: row.session_id,
          seq: row.seq,
          run_id: row.run_id,
          created_at: row.created_at,
          event: parseEventJson(row.event_json),
        })),
      );
    } catch (error) {
      builder.failed('engine.trajectory-events', error instanceof Error ? error.message : 'query failed');
    }

    return resolution;
  } finally {
    try { agentDb.close(); } catch { /* already closed */ }
  }
}

function collectStateDbEvidence(
  stateDir: string,
  baseKey: string,
  resolution: EngineSessionResolution | null,
  builder: EvidenceBuilder,
): void {
  const stateDbPath = path.join(stateDir, 'state', STATE_DB_FILENAME);
  const stateDb = openReadOnly(stateDbPath);
  if (!stateDb) {
    builder.failed('engine.state-db', `unreadable or missing: ${stateDbPath}`);
    return;
  }

  try {
    const sessionIds = resolution?.sessionIds ?? [];
    const sessionKeys = resolution?.sessionKeys ?? [baseKey];

    if (sessionIds.length > 0) {
      try {
        const stateEvents = stateDb
          .prepare(`SELECT * FROM session_state_events WHERE session_id IN (${quotePlaceholders(sessionIds.length)}) ORDER BY sequence ASC`)
          .all(...sessionIds) as Array<Record<string, unknown>>;
        builder.addJsonl('engine.state-events', 'engine/state-events.jsonl', stateEvents);
      } catch (error) {
        builder.failed('engine.state-events', error instanceof Error ? error.message : 'query failed');
      }

      try {
        const auditEvents = stateDb
          .prepare(`SELECT * FROM audit_events WHERE session_id IN (${quotePlaceholders(sessionIds.length)}) ORDER BY sequence ASC`)
          .all(...sessionIds) as Array<Record<string, unknown>>;
        builder.addJsonl('engine.audit-events', 'engine/audit-events.jsonl', auditEvents);
      } catch (error) {
        builder.failed('engine.audit-events', error instanceof Error ? error.message : 'query failed');
      }
    }

    try {
      const keys = [...sessionKeys, baseKey];
      const placeholders = quotePlaceholders(keys.length);
      const taskRuns = stateDb
        .prepare(`SELECT * FROM task_runs WHERE requester_session_key IN (${placeholders}) OR child_session_key IN (${placeholders}) ORDER BY created_at ASC`)
        .all(...keys, ...keys) as Array<Record<string, unknown>>;
      builder.addJsonl('engine.task-runs', 'engine/task-runs.jsonl', taskRuns);
    } catch (error) {
      builder.failed('engine.task-runs', error instanceof Error ? error.message : 'query failed');
    }
  } finally {
    try { stateDb.close(); } catch { /* already closed */ }
  }
}

/**
 * Copy the engine's own transcript files for this session. Newer builds keep the
 * live transcript in the agent database and only leave a `.zst` archive here
 * once the session is deleted, so both forms are collected.
 */
function collectTranscriptFiles(
  stateDir: string,
  agentId: string,
  sessionIds: string[],
  builder: EvidenceBuilder,
): void {
  if (sessionIds.length === 0) {
    builder.empty('engine.transcript-files', 'no engine session to look up');
    return;
  }

  const sessionsDir = path.join(stateDir, 'agents', agentId, 'sessions');
  let fileNames: string[];
  try {
    fileNames = fs.readdirSync(sessionsDir);
  } catch {
    builder.empty('engine.transcript-files', `no transcript directory: ${sessionsDir}`);
    return;
  }

  let copied = 0;
  for (const sessionId of sessionIds) {
    const matches = fileNames.filter(
      (name) => name === `${sessionId}.jsonl` || name.startsWith(`${sessionId}.jsonl.`),
    );
    for (const name of matches) {
      const filePath = path.join(sessionsDir, name);
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) continue;
        builder.addFile('engine.transcript-files', `engine/transcripts/${name}`, filePath, stat.size);
        copied += 1;
      } catch {
        // File vanished between listing and copy — skip it.
      }
    }
  }

  if (copied === 0) {
    builder.empty('engine.transcript-files', 'no transcript file on disk for this session');
  }
}

export function collectEngineEvidence(
  input: EngineEvidenceInput,
): CoworkSessionDiagnosticsEvidenceCollection {
  const builder = new EvidenceBuilder();
  const agentId = input.agentId?.trim() || 'main';
  const baseKey = buildEngineSessionKey(input.coworkSessionId, agentId, input.persistedSessionKey);

  let resolution: EngineSessionResolution | null = null;
  try {
    resolution = collectAgentDbEvidence(input.stateDir, agentId, baseKey, builder);
  } catch (error) {
    builder.failed('engine.agent-db', error instanceof Error ? error.message : 'collection failed');
  }

  try {
    collectStateDbEvidence(input.stateDir, baseKey, resolution, builder);
  } catch (error) {
    builder.failed('engine.state-db', error instanceof Error ? error.message : 'collection failed');
  }

  try {
    collectTranscriptFiles(input.stateDir, agentId, resolution?.sessionIds ?? [], builder);
  } catch (error) {
    builder.failed('engine.transcript-files', error instanceof Error ? error.message : 'collection failed');
  }

  return builder.build();
}