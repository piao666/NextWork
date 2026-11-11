import BetterSqlite3 from 'better-sqlite3';
import { describe, expect, test } from 'vitest';

import {
  clearDroppedRun,
  droppedRunKey,
  listAllDroppedRuns,
  listDroppedRuns,
  writeDroppedRun,
} from './droppedRunLedger';

function makeDb(): BetterSqlite3.Database {
  const db = new BetterSqlite3(':memory:');
  db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)');
  return db;
}

const entry = (overrides: Partial<Parameters<typeof writeDroppedRun>[1]> = {}) => ({
  jobId: 'job-1',
  runId: 'run-a',
  sessionId: 'session-1',
  startedAtMs: 1_700_000_000_000,
  errorKey: 'coworkErrorCronRunNoResult',
  errorText: '本次定时任务运行失败：这一轮没有跑完',
  ...overrides,
});

/** 「照杀但补记录」（1106 报障 17:15 那轮 8ae855e6）：被网关重启硬杀的 run
 *  在引擎 cron.runs 永远缺行，本地 kv 台账是运行历史的唯一痕迹来源。 */
describe('droppedRunLedger (2026-11-07)', () => {
  test('write and list round-trip, scoped by jobId', () => {
    const db = makeDb();
    writeDroppedRun(db, entry());
    writeDroppedRun(db, entry({ jobId: 'job-2', runId: 'run-b' }));

    expect(listDroppedRuns(db, 'job-1').map(item => item.runId)).toEqual(['run-a']);
    expect(listDroppedRuns(db, 'job-2').map(item => item.runId)).toEqual(['run-b']);
    expect(listDroppedRuns(db, 'job-unknown')).toEqual([]);
  });

  test('re-writing the same run is idempotent (upsert, no duplicate rows)', () => {
    const db = makeDb();
    writeDroppedRun(db, entry());
    writeDroppedRun(db, entry());
    expect(listDroppedRuns(db, 'job-1')).toHaveLength(1);
  });

  test('runId missing falls back to the startedAt key — same run at most one row', () => {
    const db = makeDb();
    const noRunId = entry({ runId: null });
    writeDroppedRun(db, noRunId);
    writeDroppedRun(db, noRunId);
    expect(listDroppedRuns(db, 'job-1')).toHaveLength(1);
    expect(droppedRunKey('job-1', null, 1_700_000_000_000))
      .toBe('scheduled_task:dropped_run:job-1:ts-1700000000000');
  });

  test('clear removes the row (engine back-filled the gateway run later)', () => {
    const db = makeDb();
    writeDroppedRun(db, entry());
    clearDroppedRun(db, entry());
    expect(listDroppedRuns(db, 'job-1')).toEqual([]);
  });

  /** [2026-11-11 1111 现场 job 69e0512b] 被重启打断的轮等不到 runKey 回灌，
   *  台账行 runId 恒为 null（key 落成 `ts-<startedAtMs>`）。旧签名按
   *  `:${runId}` 拼 key，对 null 拼出 `:null`，一行都删不掉 —— 引擎 startup
   *  repair 补的 task_runs 行于是与台账行同时出现在运行历史里。 */
  test('clear also removes runId-less rows (startedAtMs fallback key)', () => {
    const db = makeDb();
    writeDroppedRun(db, entry({ runId: null }));
    clearDroppedRun(db, entry({ runId: null }));
    expect(listDroppedRuns(db, 'job-1')).toEqual([]);
  });

  test('listAllDroppedRuns spans jobs (cross-task run history page)', () => {
    const db = makeDb();
    writeDroppedRun(db, entry());
    writeDroppedRun(db, entry({ jobId: 'job-2', runId: 'run-b' }));
    expect(listAllDroppedRuns(db).map(item => item.jobId).sort()).toEqual(['job-1', 'job-2']);
  });

  test('corrupt rows are skipped without throwing', () => {
    const db = makeDb();
    db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)')
      .run('scheduled_task:dropped_run:job-1:bad', '{not json', 1);
    db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)')
      .run('scheduled_task:dropped_run:job-1:bad-shape', JSON.stringify({ jobId: 'job-1' }), 1);
    writeDroppedRun(db, entry());
    expect(listDroppedRuns(db, 'job-1').map(item => item.runId)).toEqual(['run-a']);
  });
});
