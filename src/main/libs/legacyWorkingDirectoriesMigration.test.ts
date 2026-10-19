import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import {
  migrateLegacyWorkingDirectories,
  resolveLegacyWorkingDirectory,
} from './legacyWorkingDirectoriesMigration';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * A realistic install: the legacy home and the 8.1 home side by side under one
 * profile's app-data directory. The app-data prefix is not decoration — the
 * matcher requires it, precisely so user project directories can never qualify.
 */
function makeInstall(): { stateDir: string; legacyWorkspace: string } {
  const profileDir = path.join(
    makeTempDir('openclaw-appdata-'),
    'Library',
    'Application Support',
    'NextWorkTest',
  );
  const stateDir = path.join(profileDir, 'openclaw-8.1', 'state');
  // Adopted: the engine home migration copied the workspaces over, so the
  // target exists.
  fs.mkdirSync(path.join(stateDir, 'workspace-main'), { recursive: true });
  return { stateDir, legacyWorkspace: path.join(profileDir, 'openclaw', 'state', 'workspace-main') };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveLegacyWorkingDirectory', () => {
  test('re-points a pre-8.1 workspace at the current state dir', () => {
    const { stateDir, legacyWorkspace } = makeInstall();
    expect(resolveLegacyWorkingDirectory(legacyWorkspace, stateDir))
      .toBe(path.join(stateDir, 'workspace-main'));
  });

  test('leaves an already-current value alone', () => {
    const { stateDir } = makeInstall();
    expect(resolveLegacyWorkingDirectory(path.join(stateDir, 'workspace-main'), stateDir)).toBeNull();
  });

  test('leaves a user project directory alone', () => {
    const { stateDir } = makeInstall();
    expect(resolveLegacyWorkingDirectory('/Users/tester/projects/acme', stateDir)).toBeNull();
  });

  test('leaves the value alone when the mapped workspace does not exist', () => {
    // Same legacy shape, but nothing was adopted under this state dir — the
    // rewrite must not point the user at a directory that is not there.
    const profileDir = path.join(makeTempDir('openclaw-appdata-'), 'NextWorkTest');
    const stateDir = path.join(profileDir, 'openclaw-8.1', 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    const legacyWorkspace = path.join(profileDir, 'openclaw', 'state', 'workspace-main');
    expect(resolveLegacyWorkingDirectory(legacyWorkspace, stateDir)).toBeNull();
  });

  test('ignores empty and missing values', () => {
    const { stateDir } = makeInstall();
    expect(resolveLegacyWorkingDirectory('', stateDir)).toBeNull();
    expect(resolveLegacyWorkingDirectory('   ', stateDir)).toBeNull();
    expect(resolveLegacyWorkingDirectory(null, stateDir)).toBeNull();
    expect(resolveLegacyWorkingDirectory(undefined, stateDir)).toBeNull();
  });
});

describe('migrateLegacyWorkingDirectories', () => {
  function makeDb(): Database.Database {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE cowork_config (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE agents (id TEXT PRIMARY KEY, working_directory TEXT);
      CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, cwd TEXT, fork_workspace_path TEXT);
    `);
    return db;
  }

  test('rewrites all three app-owned columns', () => {
    const { stateDir, legacyWorkspace } = makeInstall();
    const db = makeDb();
    db.prepare('INSERT INTO cowork_config (key, value) VALUES (?, ?)').run('workingDirectory', legacyWorkspace);
    db.prepare('INSERT INTO cowork_config (key, value) VALUES (?, ?)').run('executionMode', 'local');
    db.prepare('INSERT INTO agents (id, working_directory) VALUES (?, ?)').run('main', legacyWorkspace);
    db.prepare('INSERT INTO agents (id, working_directory) VALUES (?, ?)').run('other', '/Users/tester/projects/acme');
    db.prepare('INSERT INTO cowork_sessions (id, cwd) VALUES (?, ?)').run('s1', legacyWorkspace);
    db.prepare('INSERT INTO cowork_sessions (id, cwd) VALUES (?, ?)').run('s2', '/Users/tester/projects/acme');

    const result = migrateLegacyWorkingDirectories({ db, stateDir });
    expect(result).toEqual({ config: 1, agents: 1, sessions: 1 });

    const expected = path.join(stateDir, 'workspace-main');
    expect(db.prepare("SELECT value FROM cowork_config WHERE key = 'workingDirectory'").get())
      .toEqual({ value: expected });
    expect(db.prepare("SELECT value FROM cowork_config WHERE key = 'executionMode'").get())
      .toEqual({ value: 'local' });
    expect(db.prepare("SELECT working_directory FROM agents WHERE id = 'main'").get())
      .toEqual({ working_directory: expected });
    expect(db.prepare("SELECT working_directory FROM agents WHERE id = 'other'").get())
      .toEqual({ working_directory: '/Users/tester/projects/acme' });
    expect(db.prepare("SELECT cwd FROM cowork_sessions WHERE id = 's1'").get())
      .toEqual({ cwd: expected });
    expect(db.prepare("SELECT cwd FROM cowork_sessions WHERE id = 's2'").get())
      .toEqual({ cwd: '/Users/tester/projects/acme' });

    db.close();
  });

  test('rewrites a branch session fork workspace path too', () => {
    const { stateDir, legacyWorkspace } = makeInstall();
    const db = makeDb();
    db.prepare('INSERT INTO cowork_sessions (id, cwd, fork_workspace_path) VALUES (?, ?, ?)')
      .run('s1', '/Users/tester/projects/acme', legacyWorkspace);

    expect(migrateLegacyWorkingDirectories({ db, stateDir }).sessions).toBe(1);
    expect(db.prepare("SELECT fork_workspace_path FROM cowork_sessions WHERE id = 's1'").get())
      .toEqual({ fork_workspace_path: path.join(stateDir, 'workspace-main') });

    db.close();
  });

  test('is a no-op on a second run', () => {
    const { stateDir, legacyWorkspace } = makeInstall();
    const db = makeDb();
    db.prepare('INSERT INTO cowork_config (key, value) VALUES (?, ?)')
      .run('workingDirectory', legacyWorkspace);

    expect(migrateLegacyWorkingDirectories({ db, stateDir }).config).toBe(1);
    expect(migrateLegacyWorkingDirectories({ db, stateDir })).toEqual({
      config: 0,
      agents: 0,
      sessions: 0,
    });

    db.close();
  });

  test('tolerates a database that lacks the tables', () => {
    const db = new Database(':memory:');
    expect(migrateLegacyWorkingDirectories({ db, stateDir: makeInstall().stateDir })).toEqual({
      config: 0,
      agents: 0,
      sessions: 0,
    });
    db.close();
  });

  test('tolerates a column that a later schema version added', () => {
    // The app database is built by incremental ALTERs, so an older build's
    // table can be missing a column this migration knows about.
    const db = new Database(':memory:');
    db.exec('CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, cwd TEXT)');
    expect(migrateLegacyWorkingDirectories({ db, stateDir: makeInstall().stateDir })).toEqual({
      config: 0,
      agents: 0,
      sessions: 0,
    });
    db.close();
  });
});