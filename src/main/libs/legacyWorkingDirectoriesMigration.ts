import type Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

import { extractLegacyOpenClawWorkspaceTail } from './openclawWorkspacePathMigration';

/**
 * App-side counterpart of the engine-home adoption.
 *
 * `openclawLegacyHomeAdoption` moves the ENGINE's home from
 * `<userData>/openclaw` to `<userData>/openclaw-8.1` and rewrites the absolute
 * paths it finds *inside the engine's own database* (`state/state/openclaw.sqlite`).
 * It has no access to the app's `nextclaw.sqlite`, so four app-owned columns
 * kept naming the pre-8.1 home after an upgrade:
 *
 *   - `cowork_config.workingDirectory`  — the global default working directory
 *   - `agents.working_directory`        — per-agent default, backfilled verbatim
 *                                         from the value above
 *   - `cowork_sessions.cwd`             — each session's cwd, frozen at creation
 *   - `cowork_sessions.fork_workspace_path` — the same thing for branch sessions
 *
 * The default matters because since 8.1 the app no longer sends a top-level
 * `cwd` to the engine (the 8.1 SDK rejects `unexpected property 'cwd'`). It
 * embeds `session.cwd` in the system prompt as `[Session working directory]`
 * instead, and the model writes files there. A stale value therefore pins a
 * session to the old home forever:
 *
 *   - sessions that carry a user-picked directory are unaffected, because the
 *     pick overrides the default;
 *   - cron / IM sessions have no pick, so they always take the default — and
 *     the per-turn correction in `OpenClawChannelSessionSync` re-applies that
 *     same stale default, which is why this never healed itself.
 *
 * Observed 2026-10-09: the daily-log cron kept appending to
 * `openclaw/state/workspace-main/memory/`, while the weekly-report cron read
 * `openclaw-8.1/...`, so every report said the week had no logs. The log files
 * were all there — the two crons simply disagreed about which home was "the"
 * workspace.
 *
 * **Why the session rows are rewritten here too, rather than left to that
 * per-turn correction.** The correction only runs on the channel/session sync
 * path — i.e. when a cron or IM conversation continues. Plain cowork sessions
 * never pass through it, so a value left behind would keep pinning those rows
 * to the old home for good, which is the very failure this module exists to
 * end. Rewriting them is one UPDATE over a small table and makes every session
 * correct from its first message; the correction stays a safety net, not the
 * mechanism.
 *
 * This runs once per boot and is idempotent: a value that already resolves to
 * the active state dir is left alone.
 */

export interface LegacyWorkingDirectoryMigrationResult {
  /** Values rewritten under `cowork_config` (the global default cwd). */
  config: number;
  /** Values rewritten under `agents` (per-agent defaults). */
  agents: number;
  /**
   * Values rewritten under `cowork_sessions`, counting each column separately —
   * a session can have both a `cwd` and a `fork_workspace_path`.
   */
  sessions: number;
}

/**
 * Rewrites a single stored working-directory value, or returns null when it
 * should be left as it is.
 *
 * Two guards keep this from touching anything it should not:
 *
 *   1. The value must parse as an app-owned engine workspace path. A user
 *      project directory never matches, however it is shaped.
 *   2. The mapped directory must exist. The adoption copied the workspaces into
 *      the new home, so a live target is positive proof the mapping is right.
 *      A missing one means the value names something else (an old profile, a
 *      workspace that was never adopted) and rewriting it would point the user
 *      at a directory that is not there.
 */
export function resolveLegacyWorkingDirectory(
  value: string | null | undefined,
  stateDir: string,
): string | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;

  const tail = extractLegacyOpenClawWorkspaceTail(raw);
  if (!tail) return null;

  const target = path.join(stateDir, ...tail.split('/'));
  if (path.resolve(target) === path.resolve(raw)) return null;
  if (!fs.existsSync(target)) return null;

  return target;
}

function listTables(db: Database.Database): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ name: string }>;
  return new Set(rows.map(row => row.name));
}

function listColumns(db: Database.Database, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map(row => row.name));
}

/**
 * Rewrites one `(id, value)`-shaped table column and returns how many rows
 * changed. Rows are collected first so the transaction only opens when there is
 * something to write — startup must not pay for a write transaction on the
 * overwhelmingly common "nothing to migrate" path.
 *
 * Missing table or column is not an error: the app database is built up by
 * incremental `ALTER TABLE`s, so a column added by a later version may not be
 * there yet, and a test fixture will not have it at all.
 */
function migrateColumn(params: {
  db: Database.Database;
  table: string;
  idColumn: string;
  valueColumn: string;
  stateDir: string;
}): number {
  const { db, table, idColumn, valueColumn, stateDir } = params;

  const columns = listColumns(db, table);
  if (!columns.has(idColumn) || !columns.has(valueColumn)) return 0;

  const rows = db
    .prepare(
      `SELECT ${idColumn} AS id, ${valueColumn} AS value FROM ${table}
       WHERE TRIM(COALESCE(${valueColumn}, '')) <> ''`,
    )
    .all() as Array<{ id: string; value: string | null }>;
  if (rows.length === 0) return 0;

  const updates: Array<{ id: string; next: string }> = [];
  for (const row of rows) {
    const next = resolveLegacyWorkingDirectory(row.value, stateDir);
    if (next) updates.push({ id: row.id, next });
  }
  if (updates.length === 0) return 0;

  const update = db.prepare(`UPDATE ${table} SET ${valueColumn} = ? WHERE ${idColumn} = ?`);
  const apply = db.transaction((entries: Array<{ id: string; next: string }>) => {
    for (const entry of entries) update.run(entry.next, entry.id);
  });
  apply(updates);

  return updates.length;
}

/**
 * Normalizes every app-owned working-directory path that still names a previous
 * engine home. Safe to call on every boot; a second call is a no-op because the
 * rewritten values no longer resolve (`path.resolve(target) === path.resolve(raw)`).
 */
export function migrateLegacyWorkingDirectories(params: {
  db: Database.Database;
  stateDir: string;
}): LegacyWorkingDirectoryMigrationResult {
  const { db, stateDir } = params;
  const tables = listTables(db);
  const result: LegacyWorkingDirectoryMigrationResult = { config: 0, agents: 0, sessions: 0 };

  if (tables.has('cowork_config')) {
    result.config = migrateColumn({
      db,
      table: 'cowork_config',
      idColumn: 'key',
      valueColumn: 'value',
      stateDir,
    });
  }

  if (tables.has('agents')) {
    result.agents = migrateColumn({
      db,
      table: 'agents',
      idColumn: 'id',
      valueColumn: 'working_directory',
      stateDir,
    });
  }

  if (tables.has('cowork_sessions')) {
    result.sessions = migrateColumn({
      db,
      table: 'cowork_sessions',
      idColumn: 'id',
      valueColumn: 'cwd',
      stateDir,
    });
    // Branch sessions pin a second absolute directory. It is the same kind of
    // frozen path and only ever set by a fork, so it is cheap to carry along.
    result.sessions += migrateColumn({
      db,
      table: 'cowork_sessions',
      idColumn: 'id',
      valueColumn: 'fork_workspace_path',
      stateDir,
    });
  }

  return result;
}