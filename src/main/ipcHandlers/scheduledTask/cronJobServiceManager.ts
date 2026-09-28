import { CronJobService, type ScheduledTaskOwnerScope, type ScheduledTaskSnapshotStore } from '../../../scheduledTask/cronJobService';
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
  /** Auto-retry hook for model-unavailable run failures; mirrors the manual
   *  retry (refresh model catalog + config sync, then re-run the job). */
  onModelUnavailableFailure?: (info: {
    jobId: string;
    modelRef: string;
  }) => Promise<boolean>;
  /** Pre-run model check hook; runs shortly BEFORE a job's next scheduled run so
   *  an unavailable model is switched to a usable one before the run can fail. */
  onRunPreflightModelCheck?: (info: {
    jobId: string;
    modelRef: string;
  }) => Promise<boolean>;
  /**
   * 定时任务的账号归属过滤。引擎侧的 cron 数据没有账号维度（见
   * ScheduledTaskOwnerScope），归属由主进程记在本地库，这里只负责把读写接口透传
   * 给 CronJobService。缺席 = 不过滤。
   */
  ownerScope?: ScheduledTaskOwnerScope;
  /**
   * 列表的本地快照。引擎没就绪时 list 先把上一份显示出来，避免每次冷启动都退成
   * 「定时任务服务正在启动...」。见 ScheduledTaskSnapshotStore。
   */
  taskSnapshot?: ScheduledTaskSnapshotStore;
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
      onModelUnavailableFailure: deps.onModelUnavailableFailure,
      onRunPreflightModelCheck: deps.onRunPreflightModelCheck,
      ownerScope: deps.ownerScope,
      taskSnapshot: deps.taskSnapshot,
    });
  }
  return cronJobService;
}
