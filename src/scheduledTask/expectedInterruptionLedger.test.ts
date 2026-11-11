import BetterSqlite3 from 'better-sqlite3';
import { describe, expect, test } from 'vitest';

import {
  EXPECTED_INTERRUPTION_MATCH_WINDOW_MS,
  type ExpectedInterruptionEntry,
  readExpectedInterruption,
  recordExpectedInterruption,
  shouldLogExpectedInterruptionHit,
} from './expectedInterruptionLedger';

function makeDb(): BetterSqlite3.Database {
  const db = new BetterSqlite3(':memory:');
  db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)');
  return db;
}

const entry = (overrides: Partial<ExpectedInterruptionEntry> = {}): ExpectedInterruptionEntry => ({
  atMs: 1_700_000_000_000,
  cause: 'app-cleanup',
  trigger: 'before-quit:quit-confirmed',
  gatewaySpawnedAtMs: 1_699_999_000_000,
  ...overrides,
});

/** [W1-3 预期中断取证]（1111 现场 15:04/15:10 两次静默退出不可归因）：单槽 kv，
 *  写点先于任何 await，读点 fail-open —— 无记录/坏记录时行为与现状逐字节一致。 */
describe('expectedInterruptionLedger (2026-11-11)', () => {
  test('write and read round-trip, single slot last-write-wins', () => {
    const db = makeDb();
    recordExpectedInterruption(db, entry());
    recordExpectedInterruption(db, entry({ cause: 'config-sync-restart', trigger: 'ensureRunning:mcpConfig' }));

    const read = readExpectedInterruption(db);
    expect(read).not.toBeNull();
    expect(read!.cause).toBe('config-sync-restart');
    expect(read!.trigger).toBe('ensureRunning:mcpConfig');
    expect(read!.gatewaySpawnedAtMs).toBe(1_699_999_000_000);
  });

  test('no record reads as null (fail-open)', () => {
    const db = makeDb();
    expect(readExpectedInterruption(db)).toBeNull();
  });

  test('corrupted row reads as null, never throws', () => {
    const db = makeDb();
    db.prepare(
      `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)`,
    ).run('scheduled_task:expected_interruption:latest', '{not-json', Date.now());
    expect(readExpectedInterruption(db)).toBeNull();
  });

  test('row missing required fields reads as null', () => {
    const db = makeDb();
    db.prepare(
      `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)`,
    ).run(
      'scheduled_task:expected_interruption:latest',
      JSON.stringify({ atMs: 'not-a-number' }),
      Date.now(),
    );
    expect(readExpectedInterruption(db)).toBeNull();
  });

  test('gatewaySpawnedAtMs nullable survives the round-trip', () => {
    const db = makeDb();
    recordExpectedInterruption(db, entry({ gatewaySpawnedAtMs: null }));
    expect(readExpectedInterruption(db)?.gatewaySpawnedAtMs).toBeNull();
  });
});

describe('shouldLogExpectedInterruptionHit (reconcile 高频轮询的单次日志去重)', () => {
  // 模块级 memo 在同文件内跨用例共享，各用例用独立 atMs 避免串扰。
  test('hit within the window logs exactly once for the same entry', () => {
    const e = entry({ atMs: 1_700_000_000_000 });
    const now = e.atMs + 60_000;
    expect(shouldLogExpectedInterruptionHit(e, now)).toBe(true);
    expect(shouldLogExpectedInterruptionHit(e, now + 1_000)).toBe(false);
    expect(shouldLogExpectedInterruptionHit(e, now + 2_000)).toBe(false);
  });

  test('new entry (different atMs) hits again', () => {
    const first = entry({ atMs: 1_700_100_000_000 });
    expect(shouldLogExpectedInterruptionHit(first, first.atMs + 60_000)).toBe(true);
    const second = entry({ atMs: 1_700_200_000_000 });
    expect(shouldLogExpectedInterruptionHit(second, second.atMs + 60_000)).toBe(true);
  });

  test('outside the window (stale entry) never hits — 旧世代标记不参与匹配', () => {
    const e = entry({ atMs: 1_700_300_000_000 });
    expect(shouldLogExpectedInterruptionHit(e, e.atMs + EXPECTED_INTERRUPTION_MATCH_WINDOW_MS + 1)).toBe(false);
  });

  test('future timestamp (clock skew) never hits', () => {
    const e = entry({ atMs: 1_700_400_000_000 });
    expect(shouldLogExpectedInterruptionHit(e, e.atMs - 1)).toBe(false);
  });

  test('null entry never hits', () => {
    expect(shouldLogExpectedInterruptionHit(null, Date.now())).toBe(false);
  });
});
