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
 * 读失败/解析失败静默返回空（预读只是提速，正式链路仍是权威兜底）。
 *
 * [2026-11-11 二次提速] 首版只认 `lastStatus === 'error'` 且 lastError 含
 * interrupted，可实机复测（20:15 那轮退出 → 20:17 重进）**预读没命中**：
 * 退出那一刻引擎的 startup repair 还一次都没跑，库里 `lastStatus` 仍是上一轮
 * 的 ok，只有 `runningAtMs`（这一轮起飞标记）残留着。于是错误条依然要等
 * 52 秒后的 gateway ready 才出现。
 *
 * 补一条判据：`runningAtMs` 残留且早于**本次进程启动时刻**，等价于「上一进程
 * 起飞后被打断」—— 本进程还没启动过引擎，不可能有自己的 run 在飞。此时锚点
 * 必须用 `runningAtMs`（这一轮起飞时刻），**不能**用 `lastRunAtMs`（那是上一轮
 * 的收尾时刻，窗口会找错轮）。
 */
import Database from 'better-sqlite3';

import { CoworkErrorI18nKey } from '../../../common/coworkErrorClassify';

/** 预读命中的成因（只用于日志区分与测试断言）。 */
export type InterruptedCronJobReason =
  /** 引擎已把该轮判成失败（startup repair 或网关退出前写入 lastStatus=error）。 */
  | 'interrupted-by-restart'
  /** 起飞标记残留：run 起飞后进程消失，引擎 startup repair 还没机会跑。 */
  | 'abandoned-running';

/** 引擎 state 库中被打断 job 的最小快照。 */
export interface InterruptedCronJobSnapshot {
  jobId: string;
  /** 该轮起飞时刻（epoch 毫秒）；缺失时调用方只能按 0 处理 → 对账闸③ 拦下，安全跳过。 */
  lastRunAtMs: number | null;
  reason: InterruptedCronJobReason;
}

export interface ReadInterruptedCronJobsOptions {
  /**
   * 本次进程的启动时刻（epoch 毫秒）。`runningAtMs` 早于它才说明是**上一个**
   * 进程留下的残留。默认按 `Date.now() - process.uptime() * 1000` 推算。
   */
  processStartedAtMs?: number;
}

function resolveProcessStartedAtMs(): number {
  const uptimeMs = Math.floor(process.uptime() * 1000);
  return Number.isFinite(uptimeMs) && uptimeMs >= 0 ? Date.now() - uptimeMs : Date.now();
}

/**
 * 读取引擎 state 库里「被重启打断」的 cron job 快照。
 * 只读 `cron_jobs` 表，两条判据（任一命中即召回）：
 *   ① `lastStatus=error` 且 `lastError` 含「interrupted」（与
 *      CronJobService.maybeReconcileInterruptedRun 的 classifyErrorKey ===
 *      CronRunInterruptedByRestart 同口径的粗筛 —— 精确归口由 reconcile 侧
 *      自己再分类一次，这里宁可多召回）；
 *   ② `runningAtMs` 残留且早于本进程启动时刻（见文件头注释）。
 * 两条都只取 `enabled = 1` 的行，正常收尾的 job 不碰。
 */
export function readInterruptedCronJobsFromEngineState(
  stateDir: string,
  options: ReadInterruptedCronJobsOptions = {},
): InterruptedCronJobSnapshot[] {
  const dbPath = stateDir
    ? `${stateDir.replace(/[\\/]+$/, '')}/state/openclaw.sqlite`
    : '';
  if (!dbPath) return [];
  const processStartedAtMs = options.processStartedAtMs ?? resolveProcessStartedAtMs();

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
      const jobId = row.job_id.trim();
      const lastError = typeof state.lastError === 'string' ? state.lastError : '';

      // ① 引擎已判失败。
      if (state.lastStatus === 'error' && lastError.includes('interrupted')) {
        const lastRunAtMs = typeof state.lastRunAtMs === 'number' && Number.isFinite(state.lastRunAtMs)
          ? state.lastRunAtMs
          : null;
        snapshots.push({ jobId, lastRunAtMs, reason: 'interrupted-by-restart' });
        continue;
      }

      // ② 起飞标记残留。锚点用 runningAtMs 而不是 lastRunAtMs（后者是上一轮）。
      const runningAtMs = typeof state.runningAtMs === 'number' && Number.isFinite(state.runningAtMs)
        ? state.runningAtMs
        : null;
      if (runningAtMs !== null && runningAtMs < processStartedAtMs) {
        snapshots.push({ jobId, lastRunAtMs: runningAtMs, reason: 'abandoned-running' });
      }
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
