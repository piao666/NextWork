import fs from 'fs';
import path from 'path';

import Database from 'better-sqlite3';

import { safelyReplaceTextFileSync } from './safeFileReplace';

// Cross-home agent database migration (6.1 openclaw/ → 8.1 openclaw-8.1/).
//
// The 8.1 runtime intentionally owns an isolated home dir (see the baseDir
// comment in openclawEngineManager.ts). The in-home doctor migrations that
// already run before gateway startup (session/cron/memory-index) never see
// the 6.1 home, so its agent sqlite databases are never carried over — after
// an upgrade the 8.1 home starts blank even though the old data is intact.
// This module closes that gap with a one-shot, file-level copy:
//
// - Both homes' agent DBs are written by the same 8.1 engine build
//   (schema_version 19 / app 2026.8.1 — verified 2026-09-14), so no format
//   conversion is needed, and the shared state DB registers agents by
//   RELATIVE path, which is identical across homes.
// - Only agents whose old home has MORE transcript events than the new home
//   are replaced: the new home at upgrade time only holds post-install
//   heartbeat noise, while weeks-old real data must never be clobbered.
// - The old home is opened read-only; the new home's replaced files are kept
//   as .pre-migration-* backups so a failed copy can be rolled back.
// - A marker file in the new home makes the scan run at most once per home
//   pair; a hard error (locked files, unreadable DB) leaves no marker so the
//   next app boot retries.

const MIGRATION_MARKER_FILENAME = '.migrated-from-6.1.json';
const AGENT_DB_FILENAME = 'openclaw-agent.sqlite';
const EXPECTED_NEW_HOME_DIRNAME = 'openclaw-8.1';
const BACKUP_SUFFIX = '.pre-migration';

export const OpenClawHomeAgentDbMigrationStatus = {
  NotNeeded: 'not_needed',
  Migrated: 'migrated',
  Failed: 'failed',
} as const;

export type OpenClawHomeAgentDbMigrationStatus =
  typeof OpenClawHomeAgentDbMigrationStatus[keyof typeof OpenClawHomeAgentDbMigrationStatus];

export type OpenClawHomeAgentDbMigrationAgentResult = {
  agentId: string;
  action: 'copied' | 'kept-new' | 'skipped';
  oldEvents?: number;
  newEvents?: number;
  error?: string;
};

export type OpenClawHomeAgentDbMigrationResult =
  | { status: typeof OpenClawHomeAgentDbMigrationStatus.NotNeeded; reason: string }
  | { status: typeof OpenClawHomeAgentDbMigrationStatus.Migrated; agents: OpenClawHomeAgentDbMigrationAgentResult[] }
  | { status: typeof OpenClawHomeAgentDbMigrationStatus.Failed; agents: OpenClawHomeAgentDbMigrationAgentResult[]; error: string };

function agentDbPath(agentsDir: string, agentId: string): string {  return path.join(agentsDir, agentId, 'agent', AGENT_DB_FILENAME);
}

type AgentDbSnapshot = { events: number; schemaVersion: number };

function snapshotAgentDb(dbPath: string): AgentDbSnapshot {
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    const events = db.prepare('SELECT COUNT(*) AS n FROM transcript_events').get() as { n: number };
    const meta = db.prepare(
      "SELECT schema_version FROM schema_meta WHERE meta_key = 'primary'",
    ).get() as { schema_version: number } | undefined;
    return { events: events.n, schemaVersion: meta?.schema_version ?? -1 };
  } finally {
    db?.close();
  }
}

function readEventCountOrNull(dbPath: string): number | null {
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    const events = db.prepare('SELECT COUNT(*) AS n FROM transcript_events').get() as { n: number };
    return events.n;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * Copies richer agent sqlite databases from the 6.1-era shared home
 * (`<userData>/openclaw`) into the isolated 8.1 home. Safe to call on every
 * gateway start: guarded by the marker file, by an in-process flag, and by
 * the per-agent "old must have more events than new" rule. Never throws —
 * failures are logged and reported so the next boot can retry.
 */
export function migrateOpenClaw6xAgentDatabasesTo81Home(params: {
  userDataPath: string;
  newHomeDir: string;
}): OpenClawHomeAgentDbMigrationResult {
  const newHomeDir = path.resolve(params.newHomeDir);
  const expectedNewHomeDir = path.resolve(path.join(params.userDataPath, EXPECTED_NEW_HOME_DIRNAME));
  if (newHomeDir !== expectedNewHomeDir) {
    // NEXTWORK_OPENCLAW_BASE_DIR override pointing somewhere custom must not
    // receive a copy of the default old home's data.
    return { status: OpenClawHomeAgentDbMigrationStatus.NotNeeded, reason: 'non-default-new-home' };
  }

  const markerPath = path.join(newHomeDir, MIGRATION_MARKER_FILENAME);
  if (fs.existsSync(markerPath)) {
    return { status: OpenClawHomeAgentDbMigrationStatus.NotNeeded, reason: 'marker-present' };
  }

  const oldAgentsDir = path.join(params.userDataPath, 'openclaw', 'state', 'agents');
  const newAgentsDir = path.join(newHomeDir, 'state', 'agents');
  if (!fs.existsSync(oldAgentsDir) || !fs.existsSync(newAgentsDir)) {
    // Fresh install (no 6.1 home) or new home not laid out yet — nothing to
    // carry over, but record it so we never rescan.
    writeMarker(markerPath, { finishedAt: new Date().toISOString(), agents: [], note: 'no-old-agents-dir' });
    return { status: OpenClawHomeAgentDbMigrationStatus.NotNeeded, reason: 'no-old-agents-dir' };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const agents: OpenClawHomeAgentDbMigrationAgentResult[] = [];
  const hardErrors: string[] = [];
  let copiedCount = 0;

  let oldAgentIds: fs.Dirent[] = [];
  try {
    oldAgentIds = fs
      .readdirSync(oldAgentsDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .sort((left, right) => left.name.localeCompare(right.name));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[OpenClaw] agent-db 6.1→8.1 migration: cannot list old agents dir: ${message}`);
    return {
      status: OpenClawHomeAgentDbMigrationStatus.Failed,
      agents,
      error: `cannot-list-old-agents-dir: ${message}`,
    };
  }

  for (const entry of oldAgentIds) {
    const agentId = entry.name;
    const oldDbPath = agentDbPath(oldAgentsDir, agentId);
    if (!fs.existsSync(oldDbPath)) {
      continue;
    }
    const newAgentDbPath = agentDbPath(newAgentsDir, agentId);
    if (!fs.existsSync(path.dirname(newAgentDbPath))) {
      // The 8.1 home's state DB registers agents by id; an agent the new
      // home does not know would not be adopted after a copy.
      agents.push({ agentId, action: 'skipped', error: 'agent-not-registered-in-new-home' });
      continue;
    }

    let oldSnapshot: AgentDbSnapshot;
    try {
      oldSnapshot = snapshotAgentDb(oldDbPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      agents.push({ agentId, action: 'skipped', error: `old-db-unreadable: ${message}` });
      hardErrors.push(`${agentId}: old-db-unreadable`);
      console.error(`[OpenClaw] agent-db 6.1→8.1 migration: old db unreadable for ${agentId}: ${message}`);
      continue;
    }

    const newEvents = fs.existsSync(newAgentDbPath) ? readEventCountOrNull(newAgentDbPath) : 0;
    if (newEvents === null) {
      agents.push({ agentId, action: 'skipped', error: 'new-db-unreadable', oldEvents: oldSnapshot.events });
      hardErrors.push(`${agentId}: new-db-unreadable`);
      console.error(`[OpenClaw] agent-db 6.1→8.1 migration: new db unreadable for ${agentId}; retry next boot`);
      continue;
    }

    if (oldSnapshot.events <= newEvents) {
      // The new home already holds at least as much history (e.g. the user
      // ran the 2.0 app for a while) — replacing it would destroy data.
      agents.push({ agentId, action: 'kept-new', oldEvents: oldSnapshot.events, newEvents });
      continue;
    }

    const backups: Array<{ from: string; to: string }> = [];
    try {
      for (const suffix of ['', '-wal', '-shm']) {
        const from = `${newAgentDbPath}${suffix}`;
        if (fs.existsSync(from)) {
          const to = `${from}${BACKUP_SUFFIX}-${stamp}`;
          fs.renameSync(from, to);
          backups.push({ from, to });
        }
      }
      fs.copyFileSync(oldDbPath, newAgentDbPath);
      // The old home can hold uncheckpointed events in its -wal (engine
      // killed without a clean close — verified on a real 6.1 home: the main
      // file had 192 of 221 events, the rest lived in a 3MB wal). Copy the
      // wal too; the -shm is deliberately NOT copied — SQLite rebuilds its
      // index from the wal on open, and validation replays those events.
      const oldWalPath = `${oldDbPath}-wal`;
      if (fs.existsSync(oldWalPath)) {
        fs.copyFileSync(oldWalPath, `${newAgentDbPath}-wal`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Most likely EPERM/EBUSY: the engine still holds the file. Leave the
      // backup in place when the rename partially succeeded, write no marker,
      // and let the next app boot retry.
      agents.push({
        agentId,
        action: 'skipped',
        oldEvents: oldSnapshot.events,
        newEvents,
        error: `copy-failed: ${message}`,
      });
      hardErrors.push(`${agentId}: copy-failed`);
      console.error(`[OpenClaw] agent-db 6.1→8.1 migration: copy failed for ${agentId}: ${message}`);
      continue;
    }

    // Validate the copy before committing: it must open, report the same
    // event count, and carry the same schema version. On mismatch roll back.
    let validation: AgentDbSnapshot;
    let validationError: string | null = null;
    let db: Database.Database | null = null;
    try {
      db = new Database(newAgentDbPath);
      const events = db.prepare('SELECT COUNT(*) AS n FROM transcript_events').get() as { n: number };
      const meta = db.prepare(
        "SELECT schema_version FROM schema_meta WHERE meta_key = 'primary'",
      ).get() as { schema_version: number } | undefined;
      validation = { events: events.n, schemaVersion: meta?.schema_version ?? -1 };
    } catch (error) {
      validationError = error instanceof Error ? error.message : String(error);
      validation = { events: -1, schemaVersion: -1 };
    } finally {
      db?.close();
    }

    if (validationError || validation.events !== oldSnapshot.events
      || validation.schemaVersion !== oldSnapshot.schemaVersion) {
      const detail = `validation-failed for ${agentId}: ${validationError ?? `events ${validation.events} != ${oldSnapshot.events} or schema ${validation.schemaVersion} != ${oldSnapshot.schemaVersion}`}`;
      console.error(`[OpenClaw] agent-db 6.1→8.1 migration: ${detail}`);
      rollbackAgentDbCopy(newAgentDbPath, backups, agentId);
      agents.push({
        agentId,
        action: 'skipped',
        oldEvents: oldSnapshot.events,
        newEvents,
        error: detail,
      });
      hardErrors.push(`${agentId}: ${detail}`);
      continue;
    }

    copiedCount += 1;
    agents.push({
      agentId,
      action: 'copied',
      oldEvents: oldSnapshot.events,
      newEvents: validation.events,
    });
    console.log(
      `[OpenClaw] agent-db 6.1→8.1 migration: copied ${agentId} (${oldSnapshot.events} events, ${backups.length} backup file(s))`,
    );
  }

  if (hardErrors.length > 0) {
    console.error(
      `[OpenClaw] agent-db 6.1→8.1 migration finished with ${hardErrors.length} hard error(s); no marker written, retrying next boot: ${hardErrors.join('; ')}`,
    );
    return {
      status: OpenClawHomeAgentDbMigrationStatus.Failed,
      agents,
      error: hardErrors.join('; '),
    };
  }

  writeMarker(markerPath, { finishedAt: new Date().toISOString(), agents });
  if (copiedCount === 0) {
    console.log('[OpenClaw] agent-db 6.1→8.1 migration: nothing to copy (old home empty or newer data already in place)');
    return { status: OpenClawHomeAgentDbMigrationStatus.NotNeeded, reason: 'nothing-to-copy' };
  }
  console.log(`[OpenClaw] agent-db 6.1→8.1 migration: copied ${copiedCount} agent database(s)`);
  return { status: OpenClawHomeAgentDbMigrationStatus.Migrated, agents };
}

function rollbackAgentDbCopy(
  newAgentDbPath: string,
  backups: Array<{ from: string; to: string }>,
  agentId: string,
): void {
  try {
    for (const suffix of ['', '-wal', '-shm']) {
      const copied = `${newAgentDbPath}${suffix}`;
      if (fs.existsSync(copied)) {
        fs.rmSync(copied, { force: true });
      }
    }
    for (const backup of [...backups].reverse()) {
      if (fs.existsSync(backup.to)) {
        fs.renameSync(backup.to, backup.from);
      }
    }
    console.warn(`[OpenClaw] agent-db 6.1→8.1 migration: rolled back failed copy for ${agentId}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `[OpenClaw] agent-db 6.1→8.1 migration: rollback failed for ${agentId}: ${message}; backups kept at ${BACKUP_SUFFIX}-*`,
    );
  }
}

function writeMarker(markerPath: string, report: unknown): void {
  try {
    safelyReplaceTextFileSync({
      filePath: markerPath,
      content: `${JSON.stringify(report, null, 2)}\n`,
      mode: 0o644,
      tempLabel: 'agent-db-migration',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[OpenClaw] agent-db 6.1→8.1 migration: could not write marker ${markerPath}: ${message}`);
  }
}
