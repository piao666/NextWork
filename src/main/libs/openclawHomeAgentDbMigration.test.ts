import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';

import {
  migrateOpenClaw6xAgentDatabasesTo81Home,
  OpenClawHomeAgentDbMigrationStatus,
} from './openclawHomeAgentDbMigration';

const AGENT_DB = 'openclaw-agent.sqlite';
const MARKER = '.migrated-from-6.1.json';

let tempRoot = '';

function createAgentDb(dbPath: string, events: number, schemaVersion = 19): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.exec('CREATE TABLE transcript_events (id INTEGER PRIMARY KEY)');
  db.exec(
    "CREATE TABLE schema_meta (meta_key TEXT PRIMARY KEY, schema_version INTEGER)",
  );
  db.prepare('INSERT INTO schema_meta (meta_key, schema_version) VALUES (?, ?)').run(
    'primary',
    schemaVersion,
  );
  const insert = db.prepare('INSERT INTO transcript_events (id) VALUES (?)');
  for (let i = 1; i <= events; i += 1) {
    insert.run(i);
  }
  db.close();
}

function countEvents(dbPath: string): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (db.prepare('SELECT COUNT(*) AS n FROM transcript_events').get() as { n: number }).n;
  } finally {
    db.close();
  }
}

function buildHome(homeDir: string, agents: Array<{ id: string; events: number }>): void {
  for (const agent of agents) {
    createAgentDb(path.join(homeDir, 'state', 'agents', agent.id, 'agent', AGENT_DB), agent.events);
  }
}

function sha(pathname: string): string {
  return fs.readFileSync(pathname).toString('base64').slice(0, 512);
}

describe('migrateOpenClaw6xAgentDatabasesTo81Home', () => {
  beforeAll(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-home-db-migration-'));
  });

  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('copies richer old-home agent databases into the 8.1 home and writes a marker', () => {
    const userData = path.join(tempRoot, 'copy-case');
    buildHome(path.join(userData, 'openclaw'), [
      { id: 'main', events: 20 },
      { id: 'employee-1', events: 5 },
    ]);
    buildHome(path.join(userData, 'openclaw-8.1'), [
      { id: 'main', events: 2 },
      { id: 'employee-1', events: 0 },
    ]);
    const oldMainHash = sha(path.join(userData, 'openclaw', 'state', 'agents', 'main', 'agent', AGENT_DB));

    const result = migrateOpenClaw6xAgentDatabasesTo81Home({
      userDataPath: userData,
      newHomeDir: path.join(userData, 'openclaw-8.1'),
    });

    expect(result.status).toBe(OpenClawHomeAgentDbMigrationStatus.Migrated);
    expect(result.status === 'migrated' && result.agents).toHaveLength(2);
    expect(countEvents(path.join(userData, 'openclaw-8.1', 'state', 'agents', 'main', 'agent', AGENT_DB))).toBe(20);
    expect(countEvents(path.join(userData, 'openclaw-8.1', 'state', 'agents', 'employee-1', 'agent', AGENT_DB))).toBe(5);
    // Old home stays untouched.
    expect(sha(path.join(userData, 'openclaw', 'state', 'agents', 'main', 'agent', AGENT_DB))).toBe(oldMainHash);
    // Marker makes the migration idempotent.
    expect(fs.existsSync(path.join(userData, 'openclaw-8.1', MARKER))).toBe(true);
    const second = migrateOpenClaw6xAgentDatabasesTo81Home({
      userDataPath: userData,
      newHomeDir: path.join(userData, 'openclaw-8.1'),
    });
    expect(second.status).toBe(OpenClawHomeAgentDbMigrationStatus.NotNeeded);
  });

  it('leaves the replaced new-home database (and its wal) behind as a backup', () => {
    const userData = path.join(tempRoot, 'backup-case');
    buildHome(path.join(userData, 'openclaw'), [{ id: 'main', events: 9 }]);
    const newAgentDir = path.join(userData, 'openclaw-8.1', 'state', 'agents', 'main', 'agent');
    createAgentDb(path.join(newAgentDir, AGENT_DB), 1);
    fs.writeFileSync(path.join(newAgentDir, `${AGENT_DB}-wal`), 'stale-wal');

    const result = migrateOpenClaw6xAgentDatabasesTo81Home({
      userDataPath: userData,
      newHomeDir: path.join(userData, 'openclaw-8.1'),
    });

    expect(result.status).toBe(OpenClawHomeAgentDbMigrationStatus.Migrated);
    expect(countEvents(path.join(newAgentDir, AGENT_DB))).toBe(9);
    // The stale wal must not survive next to the copied database.
    expect(fs.existsSync(path.join(newAgentDir, `${AGENT_DB}-wal`))).toBe(false);
    // All three sidecars are backed away: db, wal, plus the -shm that the
    // event-count readonly open materializes for WAL databases.
    const leftovers = fs.readdirSync(newAgentDir).filter(name => name.includes('pre-migration'));
    expect(leftovers).toHaveLength(3);
  });

  it('carries uncheckpointed wal events from the old home (killed engine)', () => {
    const userData = path.join(tempRoot, 'wal-case');
    // Build an old-home db whose latest rows only exist in the wal, by
    // snapshotting main+wal while a write connection is still open.
    const stagingDb = path.join(tempRoot, 'wal-staging', AGENT_DB);
    createAgentDb(stagingDb, 5);
    const guard = new Database(stagingDb);
    guard.pragma('journal_mode = WAL');
    guard.exec('INSERT INTO transcript_events (id) VALUES (100), (101), (102)');
    const oldDb = path.join(userData, 'openclaw', 'state', 'agents', 'main', 'agent', AGENT_DB);
    fs.mkdirSync(path.dirname(oldDb), { recursive: true });
    fs.copyFileSync(stagingDb, oldDb);
    fs.copyFileSync(`${stagingDb}-wal`, `${oldDb}-wal`);
    guard.close();
    buildHome(path.join(userData, 'openclaw-8.1'), [{ id: 'main', events: 0 }]);

    const result = migrateOpenClaw6xAgentDatabasesTo81Home({
      userDataPath: userData,
      newHomeDir: path.join(userData, 'openclaw-8.1'),
    });

    expect(result.status).toBe(OpenClawHomeAgentDbMigrationStatus.Migrated);
    // 5 committed rows + 3 wal rows must all arrive.
    expect(countEvents(path.join(userData, 'openclaw-8.1', 'state', 'agents', 'main', 'agent', AGENT_DB))).toBe(8);
  });

  it('keeps the new home when it already holds more history than the old home', () => {
    const userData = path.join(tempRoot, 'keep-new-case');
    buildHome(path.join(userData, 'openclaw'), [{ id: 'main', events: 3 }]);
    buildHome(path.join(userData, 'openclaw-8.1'), [{ id: 'main', events: 30 }]);
    const newDb = path.join(userData, 'openclaw-8.1', 'state', 'agents', 'main', 'agent', AGENT_DB);
    const newHash = sha(newDb);

    const result = migrateOpenClaw6xAgentDatabasesTo81Home({
      userDataPath: userData,
      newHomeDir: path.join(userData, 'openclaw-8.1'),
    });

    expect(result.status).toBe(OpenClawHomeAgentDbMigrationStatus.NotNeeded);
    expect(sha(newDb)).toBe(newHash);
    expect(countEvents(newDb)).toBe(30);
  });

  it('is a no-op for fresh installs without a 6.1 home', () => {
    const userData = path.join(tempRoot, 'fresh-case');
    buildHome(path.join(userData, 'openclaw-8.1'), [{ id: 'main', events: 1 }]);

    const result = migrateOpenClaw6xAgentDatabasesTo81Home({
      userDataPath: userData,
      newHomeDir: path.join(userData, 'openclaw-8.1'),
    });

    expect(result.status).toBe(OpenClawHomeAgentDbMigrationStatus.NotNeeded);
    expect(fs.existsSync(path.join(userData, 'openclaw-8.1', MARKER))).toBe(true);
  });

  it('does not migrate into a non-default base dir override', () => {
    const userData = path.join(tempRoot, 'override-case');
    buildHome(path.join(userData, 'openclaw'), [{ id: 'main', events: 50 }]);
    const customHome = path.join(userData, 'custom-home');
    buildHome(customHome, [{ id: 'main', events: 0 }]);

    const result = migrateOpenClaw6xAgentDatabasesTo81Home({
      userDataPath: userData,
      newHomeDir: customHome,
    });

    expect(result.status).toBe(OpenClawHomeAgentDbMigrationStatus.NotNeeded);
    expect(fs.existsSync(path.join(customHome, MARKER))).toBe(false);
    expect(countEvents(path.join(customHome, 'state', 'agents', 'main', 'agent', AGENT_DB))).toBe(0);
  });

  it('reports a failure and writes no marker when the new database is locked', () => {
    const userData = path.join(tempRoot, 'locked-case');
    buildHome(path.join(userData, 'openclaw'), [{ id: 'main', events: 40 }]);
    const newDb = path.join(userData, 'openclaw-8.1', 'state', 'agents', 'main', 'agent', AGENT_DB);
    createAgentDb(newDb, 1);
    // Simulate a running engine holding the file: an open connection makes
    // the backup rename fail on Windows (EPERM), exactly like a live gateway.
    const guard = new Database(newDb);

    try {
      const result = migrateOpenClaw6xAgentDatabasesTo81Home({
        userDataPath: userData,
        newHomeDir: path.join(userData, 'openclaw-8.1'),
      });

      expect(result.status).toBe(OpenClawHomeAgentDbMigrationStatus.Failed);
      expect(fs.existsSync(path.join(userData, 'openclaw-8.1', MARKER))).toBe(false);
      // The locked database itself must not have been destroyed.
      expect(countEvents(newDb)).toBe(1);
    } finally {
      guard.close();
    }
  });
});
