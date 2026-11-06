import BetterSqlite3 from 'better-sqlite3';
import { describe, expect, test } from 'vitest';

import {
  clearModelSwitch,
  modelSwitchKey,
  readModelSwitch,
  writeModelSwitch,
} from './modelSwitchLedger';

function makeDb(): BetterSqlite3.Database {
  const db = new BetterSqlite3(':memory:');
  db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)');
  return db;
}

describe('modelSwitchLedger (S2b/P-04)', () => {
  test('write and read round-trip', () => {
    const db = makeDb();
    writeModelSwitch(db, 'job-1', { from: 'qwen3.5-plus', to: 'glm-5.3', at: 1700000000000 });
    const entry = readModelSwitch(db, 'job-1');
    expect(entry).toEqual({ from: 'qwen3.5-plus', to: 'glm-5.3', at: 1700000000000 });
    db.close();
  });

  test('read returns null for missing job', () => {
    const db = makeDb();
    expect(readModelSwitch(db, 'nonexistent')).toBeNull();
    db.close();
  });

  test('read returns null for malformed value', () => {
    const db = makeDb();
    db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)').run(
      modelSwitchKey('bad-job'),
      'not json',
      0,
    );
    expect(readModelSwitch(db, 'bad-job')).toBeNull();
    db.close();
  });

  test('read returns null for wrong shape (from is number)', () => {
    const db = makeDb();
    db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)').run(
      modelSwitchKey('shape-job'),
      JSON.stringify({ from: 42, to: 'glm', at: 0 }),
      0,
    );
    expect(readModelSwitch(db, 'shape-job')).toBeNull();
    db.close();
  });

  test('clear removes the entry', () => {
    const db = makeDb();
    writeModelSwitch(db, 'job-2', { from: 'a', to: 'b', at: 1 });
    clearModelSwitch(db, 'job-2');
    expect(readModelSwitch(db, 'job-2')).toBeNull();
    db.close();
  });

  test('overwrite updates the entry (latest switch wins)', () => {
    const db = makeDb();
    writeModelSwitch(db, 'job-3', { from: 'old', to: 'mid', at: 1 });
    writeModelSwitch(db, 'job-3', { from: 'mid', to: 'new', at: 2 });
    expect(readModelSwitch(db, 'job-3')).toEqual({ from: 'mid', to: 'new', at: 2 });
    db.close();
  });

  test('key format is stable', () => {
    expect(modelSwitchKey('job-abc')).toBe('scheduled_task:model_switch:job-abc');
  });
});
