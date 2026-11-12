import type BetterSqlite3 from 'better-sqlite3';

/**
 * [S2b/P-04] 2026-10-21：模型自动切换标记的 kv 存储。
 *
 * 此前标记写在引擎 job payload（modelAutoSwitchFrom/To），但引擎 8.1 的
 * cron.update 闭环 schema（closedObject additionalProperties:false）**拒收**
 * 未知字段——标记永远写不进去，换回链整条死链（P-04 CONFIRMED）。
 * 此模块改存 App 侧 kv（sqliteStore 的 kv 表），key 形如：
 *   `scheduled_task:model_switch:<jobId>`
 * 值：`{ from: string; to: string; at: number }`。
 *
 * 存量清洗：启动迁移读 cron.list，payload 含这两个字段的 job——写 kv 后
 * 发 patch 去字段（见 CronJobService 的存量清洗钩子）。
 */

const KEY_PREFIX = 'scheduled_task:model_switch:';

export interface ModelSwitchLedgerEntry {
  from: string;
  to: string;
  at: number;
}

export function modelSwitchKey(jobId: string): string {
  return `${KEY_PREFIX}${jobId}`;
}

export function writeModelSwitch(
  db: BetterSqlite3.Database,
  jobId: string,
  entry: ModelSwitchLedgerEntry,
): void {
  const key = modelSwitchKey(jobId);
  db.prepare(
    `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(entry), entry.at);
}

export function readModelSwitch(
  db: BetterSqlite3.Database,
  jobId: string,
): ModelSwitchLedgerEntry | null {
  const key = modelSwitchKey(jobId);
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as ModelSwitchLedgerEntry;
    if (typeof parsed.from !== 'string' || typeof parsed.to !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearModelSwitch(db: BetterSqlite3.Database, jobId: string): void {
  db.prepare('DELETE FROM kv WHERE key = ?').run(modelSwitchKey(jobId));
}
