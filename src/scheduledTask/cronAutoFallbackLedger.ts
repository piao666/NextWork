import type BetterSqlite3 from 'better-sqlite3';

/**
 * [2026-11-16] 定时任务「连续失败自动换模型（Auto 兜底）」台账。
 *
 * 机制（用户拍板口径）：
 *   - 连续失败 1-3 次：任务钉的**原模型**照常跑（引擎 job.state.consecutiveErrors
 *     自己计数：失败 +1、成功清零，跨重启持久）；
 *   - 第 3 次失败后：从第 4 轮起任务进入 Auto 兜底 —— App 侧把引擎侧
 *     `payload.model` 清空（引擎语义：空 = 不钉模型，跑 agent 默认并自带
 *     auto failover），**原模型记进本台账**；
 *   - 期间任何一轮成功：恢复原模型、清台账、引擎计数自动归零（下一轮失败
 *     还是原模型 1-2-3 重新数起）；
 *   - 连续失败到 6 次：把任务开关拨到关闭（enabled=false，任务本体/配置/历史
 *     保留，用户可手动重开），并恢复原模型、清台账。
 *
 * 台账存在的唯一理由：**「Auto 只是切换机制，不是显示形态」**。Auto 期间引擎侧
 * payload.model 是空的，而界面上（任务详情/编辑表单）模型名要「原来叫什么还是
 * 什么」——读侧在 CronJobService 的各出口把 originalModel 附到 ScheduledTask
 * （autoFallbackOriginalModel 字段）。会话/运行历史里显示的**实际**跑的模型
 * （run.model / cron-history-reconcile 真值链路）与本台账无关。
 *
 * kv 布局（与 droppedRunLedger 共用同一张 kv 表）：
 *   key   `scheduled_task:auto_fallback:<jobId>`
 *   value `{ jobId, originalModel, engagedAtMs }`
 * 一个 job 至多一条（key 即 jobId），写入 = ON CONFLICT 覆盖。
 */
const KEY_PREFIX = 'scheduled_task:auto_fallback:';

export interface CronAutoFallbackLedgerEntry {
  jobId: string;
  /** 进入 Auto 兜底那一刻任务钉的模型（payload.model 原值，含 provider 前缀）。 */
  originalModel: string;
  /** 进入 Auto 兜底的时刻（epoch 毫秒），只作诊断痕迹。 */
  engagedAtMs: number;
}

export function autoFallbackKey(jobId: string): string {
  return `${KEY_PREFIX}${jobId}`;
}

/** 写入/覆盖一条 Auto 兜底记录。db 不可用时静默跳过（显示回填缺席，机制照跑）。 */
export function writeAutoFallbackLedger(
  db: BetterSqlite3.Database,
  entry: CronAutoFallbackLedgerEntry,
): void {
  db.prepare(
    `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(autoFallbackKey(entry.jobId), JSON.stringify(entry), Date.now());
}

/** 读一个 job 的 Auto 兜底记录；没有（或行损坏）返回 null。 */
export function readAutoFallbackLedger(
  db: BetterSqlite3.Database,
  jobId: string,
): CronAutoFallbackLedgerEntry | null {
  const row = db
    .prepare('SELECT value FROM kv WHERE key = ?')
    .get(autoFallbackKey(jobId)) as { value: string } | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as Partial<CronAutoFallbackLedgerEntry>;
    if (
      typeof parsed.jobId !== 'string'
      || typeof parsed.originalModel !== 'string'
      || !parsed.originalModel.trim()
    ) return null;
    return {
      jobId: parsed.jobId,
      originalModel: parsed.originalModel,
      engagedAtMs: typeof parsed.engagedAtMs === 'number' ? parsed.engagedAtMs : 0,
    };
  } catch {
    // 损坏行按「无记录」处理：台账是显示回填+恢复依据，宁可缺也别炸列表读路径。
    return null;
  }
}

/** 清掉一个 job 的 Auto 兜底记录（成功恢复 / 6 连败关闭 / 用户接管模型）。 */
export function clearAutoFallbackLedger(db: BetterSqlite3.Database, jobId: string): void {
  db.prepare('DELETE FROM kv WHERE key = ?').run(autoFallbackKey(jobId));
}
