import { CronJobService, type ScheduledTaskSnapshotStore } from '../../../scheduledTask/cronJobService';
import { APP_NAME } from '../../appConstants';

type GatewayClientLike = {
  request: <T = Record<string, unknown>>(
    method: string,
    params?: unknown,
    opts?: { expectFinal?: boolean },
  ) => Promise<T>;
};

export interface CronJobServiceDeps {
  getOpenClawRuntimeAdapter: () => {
    getGatewayClient: () => GatewayClientLike | null;
    ensureReady: () => Promise<void>;
  } | null;
  /** Auto-retry hook for run failures a model switch can rescue; mirrors the manual
   *  retry (refresh model catalog + config sync, then re-run the job). `reason`
   *  tells the host which shape it is — `context-overflow` must skip the
   *  retry-current branch and switch models outright (2026-10-15). */
  onModelUnavailableFailure?: (info: {
    jobId: string;
    modelRef: string;
    reason?: 'model-unavailable' | 'context-overflow';
  }) => Promise<boolean>;
  /** Pre-run model check hook; runs shortly BEFORE a job's next scheduled run so
   *  an unavailable model is switched to a usable one before the run can fail. */
  onRunPreflightModelCheck?: (info: {
    jobId: string;
    modelRef: string;
  }) => Promise<boolean>;
  /** Rate-limit retry budget exhausted — the host writes a "switch model" notice into
   *  the job's session (2026-10-19). Mirrors the field of the same name on
   *  CronJobService's own deps; this layer is a plain passthrough, so a new hook must
   *  be added in BOTH interfaces and threaded through the constructor below. */
  onRateLimitRetriesExhausted?: (info: {
    jobId: string;
    attempts: number;
  }) => void;
  /** BUG-004（2026-11-03）：超时失败 → 同模型自动重跑钩子（最多 3 次）。与
   *  CronJobServiceDeps 同名字段同语义；本层是纯透传，新钩子必须两边接口都加
   *  并在下面的构造里穿过去（见 onRateLimitRetriesExhausted 的注释）。 */
  onRunTimeoutFailure?: (info: {
    jobId: string;
    attempt: number;
  }) => Promise<boolean>;
  /** BUG-004：超时重试额度用尽 → 往该任务会话里补一条结论（同上纯透传）。 */
  onTimeoutRetriesExhausted?: (info: {
    jobId: string;
    attempts: number;
  }) => void;
  /**
   * [S2b/P-04] 模型切换台账 kv 存储的 SQLite 句柄（透传 CronJobServiceDeps.getLedgerDb）。
   * 缺席 = 台账恒不可用：换模型留痕丢失（"switch record lost"）、原模型恢复后
   * 永远不换回（restoreAutoSwitchedModel 无据可依）。2026-11-06 报障现场实测：
   * 此前装配漏了这一项，构造函数兜成恒 null，两次自动换模型全部无痕。
   */
  getLedgerDb?: () => import('better-sqlite3').Database | null;
  /**
   * 列表的本地快照。引擎没就绪时 list 先把上一份显示出来，避免每次冷启动都退成
   * 「定时任务服务正在启动...」。见 ScheduledTaskSnapshotStore。
   */
  taskSnapshot?: ScheduledTaskSnapshotStore;
  /** BUG-007：run entry 缺 model 时按窗口查本地会话消息的回填 probe（纯显示层）。
   *  实现在 OpenClawRuntimeAdapter.getCronRunModelFromSessionWindow；缺省 = 不回填。 */
  getSessionModelForRun?: (info: {
    sessionId: string;
    startedAtMs: number;
    finishedAtMs: number;
  }) => string | null;
  /** [2026-11-09] 重启后丢播报对账钩子：轮询观察到 CronRunInterruptedByRestart
   *  失败时通知宿主对账会话（实现 openclawRuntimeAdapter.reconcileUnsurfaced-
   *  InterruptedCronRun）。与 CronJobServiceDeps 同名字段同语义；纯透传。 */
  onInterruptedRunUnsurfaced?: (info: {
    jobId: string;
    lastRunAtMs: number;
  }) => void;
}

let cronJobService: CronJobService | null = null;
let deps: CronJobServiceDeps | null = null;

export function initCronJobServiceManager(d: CronJobServiceDeps): void {
  deps = d;
}

export function getCronJobService(): CronJobService {
  if (!cronJobService) {
    if (!deps) {
      throw new Error('CronJobServiceManager not initialized. Call initCronJobServiceManager() first.');
    }
    const adapter = deps.getOpenClawRuntimeAdapter();
    if (!adapter) {
      throw new Error('OpenClaw runtime adapter not initialized. CronJobService requires OpenClaw.');
    }
    cronJobService = new CronJobService({
      getGatewayClient: () => adapter.getGatewayClient(),
      ensureGatewayReady: () => adapter.ensureReady(),
      appDataName: APP_NAME,
      getLedgerDb: deps.getLedgerDb,
      onModelUnavailableFailure: deps.onModelUnavailableFailure,
      onRunPreflightModelCheck: deps.onRunPreflightModelCheck,
      onRateLimitRetriesExhausted: deps.onRateLimitRetriesExhausted,
      onRunTimeoutFailure: deps.onRunTimeoutFailure,
      onTimeoutRetriesExhausted: deps.onTimeoutRetriesExhausted,
      taskSnapshot: deps.taskSnapshot,
      getSessionModelForRun: deps.getSessionModelForRun,
      onInterruptedRunUnsurfaced: deps.onInterruptedRunUnsurfaced,
    });
  }
  return cronJobService;
}
