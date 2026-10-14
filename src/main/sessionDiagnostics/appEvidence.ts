import type Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

import type {
  CoworkSessionDiagnosticsArtifactEntry,
  CoworkSessionDiagnosticsEvidenceCollection,
  CoworkSessionDiagnosticsEvidenceSection,
} from './types';

/**
 * App-database evidence that the package did not carry before.
 *
 * `cowork_messages` alone cannot explain a failure that happened outside the
 * conversation rail: a subagent's own messages, the channel mapping that decided
 * which conversation a message went to, the artifacts a session produced, and
 * which memory documents fed the turn all live in sibling tables.
 *
 * Like engineEvidence every section fails independently and reports why.
 */

const ROUTING_LEDGER_DIR_NAME = 'routing-ledger';
const MAX_LEDGER_BYTES_PER_SLICE = 32 * 1024 * 1024;

export interface AppEvidenceInput {
  db: Database.Database;
  /** Electron userData path — routing-ledger lives directly under it. */
  userDataPath: string;
  sessionId: string;
}

class EvidenceBuilder {
  private readonly entries: CoworkSessionDiagnosticsArtifactEntry[] = [];
  private readonly sections: CoworkSessionDiagnosticsEvidenceSection[] = [];

  addJsonl(name: string, archiveName: string, rows: Array<Record<string, unknown>>): void {
    if (rows.length === 0) {
      this.sections.push({ name, status: 'empty', rows: 0, bytes: 0 });
      return;
    }
    const lines = rows.map((row) => JSON.stringify(row));
    const content = `${lines.join('\n')}\n`;
    const bytes = Buffer.byteLength(content, 'utf8');
    this.entries.push({ archiveName, content });
    this.sections.push({ name, status: 'ok', rows: rows.length, bytes });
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

/**
 * Match a row against the session through any of the given columns. Tables key
 * sessions differently (some by cowork id, some by the engine session key), so
 * the caller passes every column that could hold either.
 *
 * Table and column names are interpolated because SQLite cannot bind
 * identifiers; every call site passes literals, never external input.
 */
function selectBySessionColumns(
  db: Database.Database,
  table: string,
  columns: string[],
  sessionId: string,
): Array<Record<string, unknown>> {
  const where = columns.map((column) => `${column} = ?`).join(' OR ');
  return db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(
    ...columns.map(() => sessionId),
  ) as Array<Record<string, unknown>>;
}

function collectSubagents(
  db: Database.Database,
  sessionId: string,
  builder: EvidenceBuilder,
): void {
  let runs: Array<Record<string, unknown>>;
  try {
    runs = selectBySessionColumns(
      db,
      'subagent_runs',
      ['parent_session_id', 'child_cowork_session_id'],
      sessionId,
    );
  } catch (error) {
    builder.failed('app.subagent-runs', error instanceof Error ? error.message : 'query failed');
    return;
  }

  builder.addJsonl('app.subagent-runs', 'app/subagent-runs.jsonl', runs);
  if (runs.length === 0) {
    // Record the section even though there is nothing to add. Returning here
    // without it left `app.subagent-messages` absent from the manifest
    // entirely, which reads identically to "this session has no subagents" and
    // to "we never looked" — the one distinction the manifest exists to make.
    builder.empty('app.subagent-messages', 'no subagent run recorded for this session');
    return;
  }

  const runIds = runs
    // `subagent_runs` keys the run by `id`; there is no `run_id` column. The
    // messages table's `run_id` points at this same value.
    .map((row) => row.id)
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  if (runIds.length === 0) return;

  try {
    const placeholders = runIds.map(() => '?').join(', ');
    const messages = db
      .prepare(`SELECT * FROM subagent_messages WHERE run_id IN (${placeholders}) ORDER BY ROWID ASC`)
      .all(...runIds) as Array<Record<string, unknown>>;
    builder.addJsonl('app.subagent-messages', 'app/subagent-messages.jsonl', messages);
  } catch (error) {
    builder.failed('app.subagent-messages', error instanceof Error ? error.message : 'query failed');
  }
}

function collectSimpleTable(
  db: Database.Database,
  builder: EvidenceBuilder,
  name: string,
  archiveName: string,
  table: string,
  columns: string[],
  sessionId: string,
): void {
  try {
    const rows = selectBySessionColumns(db, table, columns, sessionId);
    builder.addJsonl(name, archiveName, rows);
  } catch (error) {
    builder.failed(name, error instanceof Error ? error.message : 'query failed');
  }
}

/**
 * Routing-ledger entries for this session. The existing
 * `readRecentRoutingLedgerBySession` only walks the newest records, which is not
 * enough for a package meant to be a complete record, so the slices are scanned
 * in full here.
 */
function collectRoutingLedger(
  userDataPath: string,
  sessionId: string,
  builder: EvidenceBuilder,
): void {
  const ledgerDir = path.join(userDataPath, ROUTING_LEDGER_DIR_NAME);
  let fileNames: string[];
  try {
    fileNames = fs
      .readdirSync(ledgerDir)
      .filter((name) => name.startsWith('ledger-') && name.endsWith('.jsonl'))
      .sort();
  } catch {
    builder.failed('app.routing-ledger', `no routing ledger directory: ${ledgerDir}`);
    return;
  }

  const matched: Array<Record<string, unknown>> = [];
  for (const fileName of fileNames) {
    const filePath = path.join(ledgerDir, fileName);
    let raw: string;
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > MAX_LEDGER_BYTES_PER_SLICE) continue;
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (parsed?.sessionId === sessionId) matched.push(parsed);
      } catch {
        // A partially written final line is expected while the app is running.
      }
    }
  }

  builder.addJsonl('app.routing-ledger', 'app/routing-ledger.jsonl', matched);
}

export function collectAppEvidence(
  input: AppEvidenceInput,
): CoworkSessionDiagnosticsEvidenceCollection {
  const builder = new EvidenceBuilder();
  const { db, sessionId } = input;

  try {
    collectSubagents(db, sessionId, builder);
  } catch (error) {
    builder.failed('app.subagent-runs', error instanceof Error ? error.message : 'collection failed');
  }

  collectSimpleTable(
    db, builder, 'app.im-mappings', 'app/im-mappings.jsonl',
    'im_session_mappings', ['cowork_session_id'], sessionId,
  );
  collectSimpleTable(
    db, builder, 'app.artifacts', 'app/artifacts.jsonl',
    'library_artifact_sessions', ['session_id'], sessionId,
  );
  collectSimpleTable(
    db, builder, 'app.memory-sources', 'app/memory-sources.jsonl',
    'user_memory_sources', ['session_id'], sessionId,
  );

  try {
    collectRoutingLedger(input.userDataPath, sessionId, builder);
  } catch (error) {
    builder.failed('app.routing-ledger', error instanceof Error ? error.message : 'collection failed');
  }

  return builder.build();
}