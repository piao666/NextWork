/**
 * [2026-11-11] 重进后的「重启打断」报错提速：引擎冷启动前直读 state 库预判。
 *
 * 问题（用户现场实测）：退出应用打断在跑的 cron run，重进后错误条要等
 * 「引擎冷启动（dev ~40s，弱机 >120s）→ ws 握手 → CronJobService 15s 轮询 →
 * 对账落条」整条链走完才出现 —— 53 秒到几分钟的空白期里界面毫无动静。
 *
 * 事实链：失败状态在退出那一刻就已经持久化在**本地磁盘**的引擎 state 库
 * （<stateDir>/state/openclaw.sqlite 的 cron_jobs.state_json，startup repair
 * 或网关退出前写入 lastStatus=error + lastError="cron: job interrupted by
 * gateway restart"）。读它不需要网关、不需要 ws —— 唯一要等引擎就绪的是
 * CronJobService 轮询（它经 ws 拉 job.state）。
 *
 * 方案：启动早期（initStore 之后、引擎冷启动之前）直读该库，对每个
 * `lastError` 撞「重启打断」关键词的 job 提前调 reconcile。幂等由既有
 * 五层闸兜住 —— 尤其闸⑤ 的 hasErrorNotice（2026-11-11 修好 system 行
 * 可见性）：预读先落条，15 秒后正式对账到同一轮时被闸⑤ 拦下，不会双报。
 * 反过来也一样：正式对账先到（快机），预读后到被同一道闸拦下 —— 两路
 * 谁先谁后都安全。
 *
 * 风险控制：readonly + fileMustExist（库不存在=引擎从未跑过，直接空列表）；
 * 读失败/解析失败静默返回空（预读只是提速，正式链路仍是权威兜底）；快照
 * 只扫 lastStatus=error 的行，正常运行的 job 不碰。
 */
import Database from 'better-sqlite3';

import { CoworkErrorI18nKey } from '../../../common/coworkErrorClassify';

/** 引擎 state 库中被打断 job 的最小快照。 */
export interface InterruptedCronJobSnapshot {
  jobId: string;
  /** job.state.lastRunAtMs（epoch 毫秒）；缺失时调用方只能按 0 处理 → 对账闸③ 拦下，安全跳过。 */
  lastRunAtMs: number | null;
}

/**
 * 读取引擎 state 库里「被重启打断」的 cron job 快照。
 * 只读 `cron_jobs` 表；`state_json.lastError` 含「interrupted」且
 * `lastStatus=error` 才算（与 CronJobService.maybeReconcileInterruptedRun
 * 的 classifyErrorKey === CronRunInterruptedByRestart 同口径的粗筛 ——
 * 精确归口由 reconcile 侧自己再分类一次，这里宁可多召回）。
 */
export function readInterruptedCronJobsFromEngineState(
  stateDir: string,
): InterruptedCronJobSnapshot[] {
  const dbPath = stateDir
    ? `${stateDir.replace(/[\\/]+$/, '')}/state/openclaw.sqlite`
    : '';
  if (!dbPath) return [];

  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const rows = db.prepare(
      `SELECT job_id, state_json FROM cron_jobs WHERE enabled = 1`,
    ).all() as Array<{ job_id: string; state_json: string | null }>;

    const snapshots: InterruptedCronJobSnapshot[] = [];
    for (const row of rows) {
      if (typeof row.job_id !== 'string' || !row.job_id.trim()) continue;
      if (!row.state_json) continue;
      let state: Record<string, unknown>;
      try {
        const parsed = JSON.parse(row.state_json) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        state = parsed as Record<string, unknown>;
      } catch {
        continue;
      }
      if (state.lastStatus !== 'error') continue;
      const lastError = typeof state.lastError === 'string' ? state.lastError : '';
      if (!lastError.includes('interrupted')) continue;
      const lastRunAtMs = typeof state.lastRunAtMs === 'number' && Number.isFinite(state.lastRunAtMs)
        ? state.lastRunAtMs
        : null;
      snapshots.push({ jobId: row.job_id.trim(), lastRunAtMs });
    }
    return snapshots;
  } catch {
    // 库不存在 / 表不存在 / 读失败：引擎从未启动过或形态不认识 —— 预读只是
    // 提速，正式对账链路仍是权威兜底，静默空列表即可。
    return [];
  } finally {
    db?.close();
  }
}

/**
 * 预读入口适配的判据（导出给测试）：该 job 是否值得提前对账。
 * 与 reconcile 的触发口径一致 —— CronRunInterruptedByRestart 才管。
 */
export function isInterruptedByRestartErrorKey(key: string): boolean {
  return key === CoworkErrorI18nKey.CronRunInterruptedByRestart;
}
