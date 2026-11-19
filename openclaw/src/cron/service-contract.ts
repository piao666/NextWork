/** Public cron service interface shared by callers and implementations. */
import type { CronListPageOptions, CronListPageResult } from "./service/list-page-types.js";
import type {
  CronAddInput,
  CronAddOptions,
  CronAddResult,
  CronCommitGuardOptions,
  CronListResult,
  CronRemoveResult,
  CronRunMode,
  CronRunResult,
  CronStatusSummary,
  CronUpdateInput,
  CronUpdateOptions,
  CronUpdatePrecondition,
  CronUpdateResult,
  CronWakeMode,
} from "./service/state.js";
import type { CronJob, CronPayload } from "./types.js";

type CronWakeResult = { ok: true } | { ok: false; reason?: "unwakeable-session-key" };

/** Result shape for direct/queued cron runs. */
export type CronServiceRunResult = CronRunResult;
export type CronServiceRunOptions = {
  payload?: CronPayload;
  /** Internal event-source runs keep their persisted trigger on force execution. */
  evaluateTrigger?: boolean;
  /** Current stream batch exposed to trigger scripts as trigger.streamBatch. */
  streamBatch?: string;
  /** Source schedule identity checked under the cron store lock before admission. */
  streamScheduleKey?: string;
  /** Logical source identity; rejects retired batches under same-schedule ABA. */
  streamSourceIdentity?: string;
  onTriggerDisposition?: (disposition: "fired" | "dropped" | "busy" | "error") => void;
  /** Synchronous caller-authority guard consumed before run reservation. */
  commitGuard?: () => void;
};

/** Public cron service facade used by gateway, plugin SDK, and tests. */
export interface CronServiceContract {
  start(): Promise<void>;
  stop(): void;
  status(): Promise<CronStatusSummary>;
  list(opts?: { includeDisabled?: boolean }): Promise<CronListResult>;
  listPage(opts?: CronListPageOptions): Promise<CronListPageResult>;
  /**
   * 每个任务在它所属 IM 投递目标队列里前面还有几个 run（键 = jobId）。
   * 只含「已到点、启用中、目标被占」的任务。展示层视图，不进 job 契约。
   */
  deliveryQueueAheadByJobId(): Map<string, number>;
  /**
   * 正在排队等待「同一 job 在飞轮结束」的 jobId 集合（2026-11-19 产品需求第
   * 3/4 条：用户触发的执行遇在飞轮改为排队，页面要能看到排队态）。纯内存
   * 展示视图，不进 job 契约。
   */
  queuedBehindActiveRunJobIds(): ReadonlySet<string>;
  add(input: CronAddInput, opts?: CronAddOptions): Promise<CronAddResult>;
  update(id: string, patch: CronUpdateInput, opts?: CronUpdateOptions): Promise<CronUpdateResult>;
  updateWithPrecondition(
    id: string,
    patch: CronUpdateInput,
    precondition: CronUpdatePrecondition,
    opts?: CronUpdateOptions,
  ): Promise<CronUpdateResult>;
  remove(
    id: string,
    opts?: { systemOwned?: boolean } & CronCommitGuardOptions,
  ): Promise<CronRemoveResult>;
  run(id: string, mode?: CronRunMode, opts?: CronServiceRunOptions): Promise<CronServiceRunResult>;
  enqueueRun(
    id: string,
    mode?: CronRunMode,
    opts?: CronCommitGuardOptions & {
      /** 用户手动触发的测试运行（见 ManualRunOptions.userInvoked）。 */
      userInvoked?: boolean;
    },
  ): Promise<CronServiceRunResult>;
  getJob(id: string): CronJob | undefined;
  readJob(id: string): Promise<CronJob | undefined>;
  getDefaultAgentId(): string | undefined;
  wake(opts: {
    mode: CronWakeMode;
    text: string;
    sessionKey?: string;
    agentId?: string;
  }): CronWakeResult;
}
