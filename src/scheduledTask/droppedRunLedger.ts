import type BetterSqlite3 from 'better-sqlite3';

/**
 * [2026-11-07] 「照杀但补记录」：丢终态 cron run 的本地运行历史台账。
 *
 * 背景（1106 报障会话 0c3b20f5 / job 17176f23，17:15 那轮）：登出触发网关重启
 * SIGTERM 硬杀在跑的 run → 引擎侧连终态事件都没报 → 该 run 从未进 gateway 的
 * `cron.runs` 表 → 运行历史缺这条（17:28 时 77 条、17:45 后 79 条，全程没有
 * run 8ae855e6）。客户端唯一的补偿是往会话落一条 CronRunNoResult 系统消息
 * （surfaceDroppedCronRunNotice），但那条不带 cronJobId，连「属于哪个任务」都
 * 标不出来，运行历史行更无从合成。
 *
 * 方向（用户拍板，二选一里选了补记录）：run 的死亡本身不可救 —— 登出的语义就是
 * 清凭证，凭证没了 run 必然失败，「等收尾再重启」等来的只是更晚的失败。缺的
 * 是**痕迹**：运行历史里看得到这轮存在过、为什么没了。所以：
 *   - 写侧：adapter 在 surfaceDroppedCronRunNotice 处（会话兜底消息落库的同
 *     一现场），从会话转录窗口回捞该轮的 cron run sessionKey 解析出
 *     jobId/runId，把这条「丢终态」记录写进 kv；
 *   - 读侧：CronJobService.listRuns / countRuns 把 kv 记录合成 error run 行
 *     并入结果（引擎若后来补写了同 runId 的 gateway 行则跳过合成行，不双记）。
 *
 * kv 布局（与 modelSwitchLedger 同一张 kv 表）：
 *   key   `scheduled_task:dropped_run:<jobId>:<runId>`
 *   value `{ jobId, runId, sessionId, startedAtMs, errorKey, errorText }`
 * runId 解析不出（legacy sessionKey 不带 run 段）时以 startedAtMs 兜底成 key，
 * 保证「同一轮至多一条记录」的幂等。
 */
const KEY_PREFIX = 'scheduled_task:dropped_run:';

export interface DroppedRunLedgerEntry {
  jobId: string;
  /** 引擎 run 级 id（sessionKey `:run:<runId>` 段）；解析不出时为 null。 */
  runId: string | null;
  /** 本地会话 id —— 运行历史点开时靠它切到会话。 */
  sessionId: string;
  /** run 起飞时刻（epoch 毫秒）。进程重启丢追踪标记的那条路原本拿不到起跑
   *  时刻、写不进台账；2026-11-07 起改为从会话尾部反查唤醒消息回填，所以这里
   *  恒有值。 */
  startedAtMs: number;
  errorKey: string;
  errorText: string;
}

export function droppedRunKey(jobId: string, runId: string | null, startedAtMs: number): string {
  return `${KEY_PREFIX}${jobId}:${runId ?? `ts-${startedAtMs}`}`;
}

export function writeDroppedRun(
  db: BetterSqlite3.Database,
  entry: DroppedRunLedgerEntry,
): void {
  db.prepare(
    `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(
    droppedRunKey(entry.jobId, entry.runId, entry.startedAtMs),
    JSON.stringify(entry),
    Date.now(),
  );
}

export function listDroppedRuns(
  db: BetterSqlite3.Database,
  jobId: string,
): DroppedRunLedgerEntry[] {
  return parseDroppedRunRows(
    db.prepare(
      'SELECT key, value FROM kv WHERE key LIKE ? ORDER BY updated_at ASC',
    ).all(`${KEY_PREFIX}${jobId}:%`) as Array<{ key: string; value: string }>,
  );
}

/** 跨任务的「全部运行历史」页用：扫出所有 job 的丢终态记录。 */
export function listAllDroppedRuns(db: BetterSqlite3.Database): DroppedRunLedgerEntry[] {
  return parseDroppedRunRows(
    db.prepare(
      'SELECT key, value FROM kv WHERE key LIKE ? ORDER BY updated_at ASC',
    ).all(`${KEY_PREFIX}%`) as Array<{ key: string; value: string }>,
  );
}

function parseDroppedRunRows(
  rows: Array<{ key: string; value: string }>,
): DroppedRunLedgerEntry[] {
  const entries: DroppedRunLedgerEntry[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.value) as DroppedRunLedgerEntry;
      if (
        typeof parsed.jobId !== 'string'
        || typeof parsed.sessionId !== 'string'
        || typeof parsed.startedAtMs !== 'number'
      ) continue;
      entries.push({
        jobId: parsed.jobId,
        runId: typeof parsed.runId === 'string' ? parsed.runId : null,
        sessionId: parsed.sessionId,
        startedAtMs: parsed.startedAtMs,
        errorKey: typeof parsed.errorKey === 'string' ? parsed.errorKey : '',
        errorText: typeof parsed.errorText === 'string' ? parsed.errorText : '',
      });
    } catch {
      // 损坏行直接跳过：台账是显示层的补丁，不值得为一条坏行炸掉 listRuns。
    }
  }
  return entries;
}

/**
 * 引擎后来补写了同一轮的 gateway 行时清掉本地合成行（防双记）。
 *
 * [2026-11-11 1111 现场 job 69e0512b] 入参从 `(jobId, runId)` 改成整条 entry：
 * 被重启打断的轮从来等不到 runKey 回灌，台账行的 runId 恒为 null，key 落成
 * `ts-<startedAtMs>` 形态。旧签名按 `:${runId}` 拼 key 删，对 null 拼出
 * `:<jobId>:null`，一行都删不掉 —— 运行历史于是把引擎 startup repair 补的
 * task_runs 行和这条台账行同时列出来（同一时间戳、同一文案，用户看到的就是
 * 「2 条记录」）。改走 droppedRunKey 的同一套兜底口径，两种形态都能删。
 */
export function clearDroppedRun(
  db: BetterSqlite3.Database,
  entry: Pick<DroppedRunLedgerEntry, 'jobId' | 'runId' | 'startedAtMs'>,
): void {
  db.prepare('DELETE FROM kv WHERE key = ?').run(
    droppedRunKey(entry.jobId, entry.runId, entry.startedAtMs),
  );
}
