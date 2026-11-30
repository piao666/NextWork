import Database from 'better-sqlite3';
import { describe, expect, test } from 'vitest';

import { clearMainAgentWorkingDirectory } from './mainAgentWorkingDirectoryMigration';

function makeDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      working_directory TEXT NOT NULL DEFAULT ''
    );
  `);
  return db;
}

const workingDirectoryOf = (db: Database.Database, id: string): string => (
  db.prepare('SELECT working_directory AS value FROM agents WHERE id = ?').get(id) as { value: string }
).value;

describe('clearMainAgentWorkingDirectory', () => {
  test('clears the stale value left by the pre-11-19 home screen', () => {
    const db = makeDb();
    db.prepare('INSERT INTO agents (id, name, working_directory) VALUES (?, ?, ?)').run('main', 'Main', 'D:\\app');

    expect(clearMainAgentWorkingDirectory({ db })).toEqual({ cleared: 1 });
    expect(workingDirectoryOf(db, 'main')).toBe('');
  });

  test('is idempotent: a second run changes nothing', () => {
    const db = makeDb();
    db.prepare('INSERT INTO agents (id, name, working_directory) VALUES (?, ?, ?)').run('main', 'Main', 'D:\\app');
    clearMainAgentWorkingDirectory({ db });

    expect(clearMainAgentWorkingDirectory({ db })).toEqual({ cleared: 0 });
  });

  test('leaves every other agent alone', () => {
    const db = makeDb();
    db.prepare('INSERT INTO agents (id, name, working_directory) VALUES (?, ?, ?)').run('main', 'Main', 'D:\\app');
    db.prepare('INSERT INTO agents (id, name, working_directory) VALUES (?, ?, ?)').run('employee', 'Employee', '/tmp/employee-project');

    clearMainAgentWorkingDirectory({ db });

    expect(workingDirectoryOf(db, 'main')).toBe('');
    // 数字员工的预设目录是另一回事，不能被这里顺手清掉。
    expect(workingDirectoryOf(db, 'employee')).toBe('/tmp/employee-project');
  });

  test('treats a whitespace-only value as empty', () => {
    const db = makeDb();
    db.prepare('INSERT INTO agents (id, name, working_directory) VALUES (?, ?, ?)').run('main', 'Main', '   ');

    expect(clearMainAgentWorkingDirectory({ db })).toEqual({ cleared: 0 });
    expect(workingDirectoryOf(db, 'main')).toBe('   ');
  });

  test('is a no-op without the agents table or column', () => {
    const emptyDb = new Database(':memory:');
    expect(clearMainAgentWorkingDirectory({ db: emptyDb })).toEqual({ cleared: 0 });

    const noColumnDb = new Database(':memory:');
    noColumnDb.exec('CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT NOT NULL);');
    expect(clearMainAgentWorkingDirectory({ db: noColumnDb })).toEqual({ cleared: 0 });
  });

  test('is a no-op when the main agent row does not exist', () => {
    const db = makeDb();
    expect(clearMainAgentWorkingDirectory({ db })).toEqual({ cleared: 0 });
  });
});
