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
      taskSnapshot: deps.taskSnapshot,
    });
  }
  return cronJobService;
}
