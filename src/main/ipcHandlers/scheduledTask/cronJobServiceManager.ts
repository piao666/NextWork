import { CronJobService, type ScheduledTaskSnapshotStore } from '../../../scheduledTask/cronJobService';
import { ProductProfileNames } from '../../../shared/branding/product';
import { APP_PROFILE } from '../../appConstants';

type GatewayClientLike = {
  request: <T = Record<string, unknown>>(
    method: string,
    params?: unknown,
    opts?: { expectFinal?: boolean },
  ) => Promise<T>;
};

export interface CronJobServiceDeps {
  appDataName?: string;
  getOpenClawRuntimeAdapter: () => {
    getGatewayClient: () => GatewayClientLike | null;
    ensureReady: () => Promise<void>;
  } | null;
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
  /** [2026-11-16] Auto 兜底介入提示（同上纯透传；见 CronJobServiceDeps 同名字段）。 */
  onAutoFallbackEngaged?: (info: {
    jobId: string;
    errorCount: number;
  }) => void;
  /** [2026-11-16] 六连败自动关闭结论（同上纯透传）。 */
  onAutoFallbackExhausted?: (info: {
    jobId: string;
    errorCount: number;
  }) => void;
  /** [2026-11-24] Auto 兜底恢复受阻（原模型已不在引擎 allowlist，任务留在
   *  Auto）→ 往会话补「请重新选模型」提示（同上纯透传；见
   *  CronJobServiceDeps.onAutoFallbackRestoreBlocked）。 */
  onAutoFallbackRestoreBlocked?: (info: {
    jobId: string;
    originalModel: string;
  }) => void;
  /** [2026-11-24] 恢复前预检：模型 ref 是否仍在引擎 agents.defaults.
   *  modelPolicy.allow 白名单（同上纯透传；见
   *  CronJobServiceDeps.isModelAllowedByEngine——保守三值语义在那边）。 */
  isModelAllowedByEngine?: (modelRef: string) => boolean | null;
  /** [2026-11-25] 发起前预检拦截（runJob 所有来路共用）：任务钉的模型确定已不在
   *  服务端模型目录（口径：以后端 modellist 为准）→ run 不发给引擎，经本钩子往
   *  任务会话补「模型已不可用」提示条（同上纯透传；见
   *  CronJobServiceDeps.onPinnedModelUnavailableRunBlocked）。 */
  onPinnedModelUnavailableRunBlocked?: (info: {
    jobId: string;
    model: string;
  }) => void;
  /**
   * kv 台账存储的 SQLite 句柄（透传 CronJobServiceDeps.getLedgerDb）。
   * 2026-11-12 随「自动换模型重试」链路删除后仅剩 dropped-run 台账在用。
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
  /** [2026-11-16] 空产出补跑已接管的主轮 runId（实现 adapter 同名方法；纯透传）。
   *  listRuns/listAllRuns 用它把「已完成但零产出」的主轮从历史里滤掉（补跑轮是
   *  这轮任务的交付行）。缺省 = 不过滤。 */
  getCronEmptyRunSupersededRunIds?: () => ReadonlySet<string> | null;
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
      appDataName: deps.appDataName ?? ProductProfileNames[APP_PROFILE].legacy[0],
      getLedgerDb: deps.getLedgerDb,
      onRateLimitRetriesExhausted: deps.onRateLimitRetriesExhausted,
      onRunTimeoutFailure: deps.onRunTimeoutFailure,
      onTimeoutRetriesExhausted: deps.onTimeoutRetriesExhausted,
      onAutoFallbackEngaged: deps.onAutoFallbackEngaged,
      onAutoFallbackExhausted: deps.onAutoFallbackExhausted,
      onAutoFallbackRestoreBlocked: deps.onAutoFallbackRestoreBlocked,
      isModelAllowedByEngine: deps.isModelAllowedByEngine,
      onPinnedModelUnavailableRunBlocked: deps.onPinnedModelUnavailableRunBlocked,
      taskSnapshot: deps.taskSnapshot,
      getSessionModelForRun: deps.getSessionModelForRun,
      getCronEmptyRunSupersededRunIds: deps.getCronEmptyRunSupersededRunIds,
      onInterruptedRunUnsurfaced: deps.onInterruptedRunUnsurfaced,
    });
  }
  return cronJobService;
}
