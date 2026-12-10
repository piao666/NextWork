import { BrowserWindow } from 'electron';

import {
  classifyErrorKey,
  CoworkErrorI18nKey,
} from '../common/coworkErrorClassify';
import { recordGatewayConnectionEvent } from '../main/libs/agentEngine/gatewayConnectionDiagnostics';
import { isServerCatalogModelAvailable } from '../main/libs/claudeSettings';
import { t } from '../main/i18n';
import {
  isManagedSessionKey,
  parseChannelSessionKey,
} from '../main/libs/openclawChannelSessionSync';
import {
  peekFreshOpenClawTokenProxyEndpointClosedError,
  peekRecentOpenClawTokenProxyQuotaError,
} from '../main/libs/openclawTokenProxy';
import { replaceUserVisibleEngineBrandText } from '../shared/branding/openClawBrandText';
import { ProductProfileNames } from '../shared/branding/product';
import { OPENCLAW_ENGINE_HOME_DIRNAME } from '../shared/openclawEngineHome';
import { PlatformRegistry } from '../shared/platform';
import type {
  DeliveryMode as DeliveryModeType,
  GatewayStatus as GatewayStatusType,
  SessionTarget as SessionTargetType,
  WakeMode as WakeModeType,
} from './constants';
import {
  buildPersistentSessionTarget,
  DeliveryChannel,
  DeliveryMode,
  GatewayStatus,
  InternalTaskMarker,
  IpcChannel,
  OpenClawSystemPayloadKind,
  PayloadKind,
  ScheduleKind,
  SessionTarget,
  TaskStatus,
} from './constants';
import {
  clearAutoFallbackLedger,
  readAutoFallbackLedger,
  writeAutoFallbackLedger,
} from './cronAutoFallbackLedger';
import { resolveTaskDisplayName } from './displayName';
import {
  clearDroppedRun,
  type DroppedRunLedgerEntry,
  listAllDroppedRuns,
  listDroppedRuns,
} from './droppedRunLedger';
import { isScheduledTaskRateLimitError } from './rateLimitFailure';
import { createRunFilter } from './runFilter';
import { resolveCronSessionTargetFix } from './sessionTargetPolicy';
import { isCronAgentDeletedError } from './scheduledTaskOnlyErrorKeys';
import { isScheduledTaskTimeoutFailure } from './timeoutFailure';
import type {
  RunFilter,
  Schedule,
  ScheduledTask,
  ScheduledTaskDelivery,
  ScheduledTaskInput,
  ScheduledTaskPayload,
  ScheduledTaskRun,
  ScheduledTaskRunWithName,
  TaskState,
} from './types';

type GatewayClientLike = {
  request: <T = Record<string, unknown>>(
    method: string,
    params?: unknown,
    opts?: { expectFinal?: boolean },
  ) => Promise<T>;
};

interface GatewayScheduleAt {
  kind: 'at';
  at: string;
}

interface GatewayScheduleEvery {
  kind: 'every';
  everyMs: number;
  anchorMs?: number;
}

interface GatewayScheduleCron {
  kind: 'cron';
  expr: string;
  tz?: string;
  staggerMs?: number;
}

type GatewaySchedule = GatewayScheduleAt | GatewayScheduleEvery | GatewayScheduleCron;

type GatewayPayload =
  | {
      kind: typeof PayloadKind.AgentTurn;
      message: string;
      timeoutSeconds?: number;
      /**
       * `null` 是「清空任务钉住的模型、回到 Auto」，与 undefined（这次不动模型）
       * 是两回事：引擎按 patch.model 的类型分派删除/设置，省略字段等于保留旧值。
       */
      model?: string | null;
      thinking?: string;
    }
  | {
      kind: typeof PayloadKind.SystemEvent;
      text: string;
    }
  | {
      kind: typeof OpenClawSystemPayloadKind.Heartbeat;
    }
  | {
      kind: typeof OpenClawSystemPayloadKind.SkillCollectionReview;
    }
  | {
      kind: typeof OpenClawSystemPayloadKind.SkillHistoryScan;
    };

interface GatewayDelivery {
  mode: DeliveryModeType;
  channel?: string | null;
  to?: string | null;
  threadId?: string | number | null;
  accountId?: string | null;
  bestEffort?: boolean;
}

interface GatewayJobState {
  nextRunAtMs?: number;
  runningAtMs?: number;
  lastRunAtMs?: number;
  lastRunStatus?: GatewayStatusType;
  lastStatus?: GatewayStatusType;
  lastError?: string;
  /**
   * 引擎对该轮失败的归类（FailoverReason，见 openclaw/src/cron/types.ts 的
   * `CronJobStateSchema.lastErrorReason`），限流时是 `'rate_limit'`。
   * 只在 `lastStatus === 'error'` 那一轮有值；public-job 只删 scheduler-only 字段，
   * 所以它会原样跨过 cron.list 边界到这一层。
   */
  lastErrorReason?: string;
  lastDurationMs?: number;
  consecutiveErrors?: number;
  /** Delivery status from the last run. */
  lastDeliveryStatus?: string;
  /** Delivery error message from the last run. */
  lastDeliveryError?: string;
  /** [S4/P-30] 引擎 10 连败自动停用（schema/cron.ts:507 透出）。 */
  autoDisabled?: boolean;
}

interface GatewayJob {
  id: string;
  name: string;
  /**
   * 引擎可选的人类可读标签（cron-tool-schema.ts：「Human-readable label」）。
   * `name` 是路由/去重身份，对话里由模型创建的任务常是英文 slug；真正该给用户
   * 看的中文名往往只落在这里。不映射它，UI 就只能显示 slug（2026-11-07 实报
   * 「每日成语分享」显示成 daily-idiom-share）。
   */
  displayName?: string;
  description?: string;
  enabled: boolean;
  schedule: GatewaySchedule;
  sessionTarget: SessionTargetType;
  wakeMode: WakeModeType;
  payload: GatewayPayload;
  delivery?: GatewayDelivery;
  agentId?: string | null;
  sessionKey?: string | null;
  state: GatewayJobState;
  /**
   * 同一 IM 投递会话上的排队位置：前面还有几个 run 正在跑（0 = 下一个就轮到它）。
   * 只有「已到点、启用中、目标被别的任务占着」时才有值（2026-11-16）。
   */
  deliveryQueueAhead?: number;
  /**
   * [2026-11-19 产品第 3/4 条] 用户触发的执行在排队等**同一任务**在飞轮结束。
   * 引擎在 `cron.run`（userInvoked）遇 already-running 时不再拒绝而是排队，
   * 此字段标出排队态。缺席 = 没在排队。
   */
  queuedBehindActiveRun?: boolean;
  /**
   * [2026-11-18] 引擎 job 的触发条件脚本（`job.trigger.script`，对话里模型
   * 创建/更新任务时可挂）。带 trigger 的 job 每槽先评估脚本，fire:false 整轮
   * 跳过（不执行 agentTurn、run 记 skipped）。App 此前对这个字段全盲：
   * 列表/详情看不见、表单改不动（现场案例 PMO 任务被门死六天）。
   * 引擎 schema 见 cron.ts:716——patch `trigger: null` 可清除。
   */
  trigger?: { script?: unknown } | null;
  createdAtMs: number;
  updatedAtMs: number;
}

interface GatewayRunLogEntry {
  ts: number;
  jobId: string;
  action?: string;
  status?: GatewayStatusType;
  error?: string;
  sessionId?: string;
  sessionKey?: string;
  /**
   * 引擎 CronRunLogEntry.runId：会话消息 metadata 里 openclawCronRunSessionKey
   * （cron:<jobId>:run:<runId>）的 run 段。运行历史弹窗用它把整个会话切片成
   * 本轮 run 的消息（2026-11-05）。缺失时弹窗退回时间戳就近锚定。
   */
  runId?: string;
  runAtMs?: number;
  durationMs?: number;
  jobName?: string;
  summary?: string;
  deliveryStatus?: string;
  deliveryError?: string;
  /**
   * 引擎 CronDeliveryTrace（投递链路 trace）：这里只取 channel 供运行历史
   * 展示投递目标渠道（resolved 优先、intended 兜底）。完整 trace 暂不消费。
   */
  delivery?: {
    intended?: { channel?: string };
    resolved?: { channel?: string };
  };
  /** 引擎 CronRunLogEntry.delivered（与 deliveryStatus 同源）。 */
  delivered?: boolean;
  /**
   * 引擎侧 CronRunLogEntrySchema 有 model / provider / usage，这里只取
   * model（运行历史上要显示「本轮实际跑的模型」）。其余字段暂时不消费。
   */
  model?: string;
}

/**
 * `cron.runs` 的 limit 在 gateway 侧有硬上限：schema 里写死
 * `limit: Type.Integer({ minimum: 1, maximum: 200 })`
 * （openclaw/packages/gateway-protocol/src/schema/cron.ts），超限的请求会被
 * assertValidParams 判为非法参数直接拒绝 —— 表现就是运行历史整段加载失败。
 * 所以上层要"一次拿很多条"时必须在 app 侧自己分页，不能把大 limit 透传给 gateway。
 * 移植自上游 bc9343243。
 */
const CRON_RUNS_MIN_PAGE_SIZE = 50;
const CRON_RUNS_MAX_PAGE_SIZE = 200;

/**
 * 引擎 displayName 的硬上限（openclaw/src/cron/service/jobs.ts:52
 * `CRON_DECLARATIVE_LABEL_MAX_LENGTH = 200`）。超长会整条 cron.update 被拒，
 * 而 name 没有长度限制——改名的 patch 必须先过这道闸。
 */
const CRON_DISPLAY_NAME_MAX_LENGTH = 200;

/**
 * listAllRuns 单次加载最多向引擎翻的页数（每页 ≤200 行，即最多看 2000 行原始
 * run log）。用途见 listAllRuns 里的翻页保险丝注释。
 */
const MAX_RUN_HISTORY_PAGES = 10;

/** 请求条数归一化：非有限值当 0，负数归零，小数向下取整。 */
function normalizeRunPageNumber(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

/** 单次向 gateway 请求的页大小：不小于下限、不超过 gateway 上限。 */
function getGatewayRunPageSize(visibleLimit: number): number {
  if (visibleLimit <= 0) return 0;
  return Math.min(Math.max(visibleLimit, CRON_RUNS_MIN_PAGE_SIZE), CRON_RUNS_MAX_PAGE_SIZE);
}

/**
 * 本次实际请求条数：剩余可见条数决定要多少，但仍受 gateway 上限约束、
 * 且不低于下限（少于下限时多取一些，避免被本地过滤掉后拿不满）。
 */
function getGatewayRunRequestLimit(pageSize: number, remainingVisible: number): number {
  return Math.min(pageSize, Math.max(remainingVisible, CRON_RUNS_MIN_PAGE_SIZE));
}

function logGatewayRunPageClamp(
  scope: 'job' | 'all',
  requestedLimit: number,
  visibleOffset: number,
  pageSize: number,
): void {
  if (requestedLimit <= CRON_RUNS_MAX_PAGE_SIZE) return;
  console.debug(
    `[CronJobService] paginating ${scope} run history within gateway limit: requestedLimit=${requestedLimit}, offset=${visibleOffset}, gatewayPageSize=${pageSize}.`,
  );
}

/**
 * 定时任务列表的本地快照（2026-09-27）。
 *
 * 任务本体在引擎侧（cron_jobs），app 每次启动都要等引擎冷启 + gateway client 握手
 * 才读得到列表——期间渲染层只能显示「定时任务服务正在启动...」，而用户对这块的预期
 * 是"打开就有"（1.0 时代任务存在本地，确实打开就有）。折中做法：每次成功读到列表
 * 就存一份，引擎没就绪时先把上一份显示出来，等 gateway client 连上再接轮询覆盖。
 *
 * 快照只有一份，不分账号。
 */
export interface ScheduledTaskSnapshotStore {
  load(): ScheduledTask[] | null;
  save(tasks: ScheduledTask[]): void;
}

interface CronJobServiceDeps {
  getGatewayClient: () => GatewayClientLike | null;
  ensureGatewayReady: () => Promise<void>;
  appDataName?: string;
  /** 列表的本地快照；缺席 = 引擎没起来时列表仍为空。见 ScheduledTaskSnapshotStore。 */
  taskSnapshot?: ScheduledTaskSnapshotStore;
  /** [S2b] æ¨¡ååæ¢æ è®° kv å­å¨ç SQLite å¥æã */
  getLedgerDb?: () => import('better-sqlite3').Database | null;
  /**
   * 「限流重试额度用尽」钩子：调用方往该任务的会话里补一条说清状况的提示
   *（落在 OpenClawRuntimeAdapter.surfaceCronRateLimitRetriesExhausted）。
   *
   * 这条钩子**不换模型** —— 任务里钉的是用户自己选的模型，换掉它等于替用户改配置
   *（理由与 maybeScheduleRateLimitRetry 的文件注释同源）。所以出口只剩「把话说
   * 清楚，让用户自己决定换不换」。
   *
   * 2026-10-19 用户拍板：先自动重试 3 次，失败再友好提示（原话）。
   *
   * 同步、无返回值、**不许抛**：它在 15s 轮询的尾段被调用，抛出去会打断整轮 poll；
   * 调用方（main 侧）自己兜异常。
   */
  onRateLimitRetriesExhausted?: (info: {
    jobId: string;
    attempts: number;
  }) => void;
  /**
   * BUG-004（2026-11-03）：超时失败后的自动重跑钩子（用户拍板：「定时任务超时自动
   * 重试 3 次，还是不行就停止，并记录报错内容」）。
   *
   * 判据在 `timeoutFailure.ts` 的 isScheduledTaskTimeoutFailure（时长贴着超时上限 +
   * 错误形态属于「引擎说不出原因」那一族）。**同模型重跑、不换模型**：任务里钉的
   * 是用户自己选的模型，换掉它等于替用户改配置（纪律与限流那条同源）；且超时换模型
   * 本身就可疑（coworkAutoFailover 的 NOT switchable 列表里 timeouts 榜上有名 ——
   * 切了只会抖）。
   *
   * 返回值语义（true = 已发起重跑）只用于日志。
   */
  onRunTimeoutFailure?: (info: {
    jobId: string;
    /** 第几次自动重试（1 起）。 */
    attempt: number;
  }) => Promise<boolean>;
  /**
   * 超时重试额度用尽（3 次都没跑成）→ 调用方往该任务的会话里补一条说清状况的
   * 中性提示（落点 openclawRuntimeAdapter.surfaceCronTimeoutRetriesExhausted，
   * 形态与限流那条 onRateLimitRetriesExhausted 同构）。
   *
   * 「停止」的含义：**本轮到此为止**，任务状态保持 error、真实报错原文留在运行
   * 历史 / 详情页的技术详情里 —— 任务不禁用，下一个调度周期照常触发（引擎侧
   * catchup / 正常调度自己会再跑）。同步、无返回值、不许抛（15s 轮询尾段调用）。
   */
  onTimeoutRetriesExhausted?: (info: {
    jobId: string;
    attempts: number;
  }) => void;
  /**
   * [2026-11-16] Auto 兜底介入 → 往该任务的会话里补一条中性提示（落点
   * openclawRuntimeAdapter.surfaceCronAutoFallbackEngaged）。
   *
   * 机制（用户拍板口径，完整说明见 cronAutoFallbackLedger.ts 文件头）：连续
   * 失败 3 次后任务进入 Auto 兜底——引擎侧 payload.model 清空（Auto 只是切换
   * 机制，不是显示形态），原模型记进 kv 台账；成功恢复；6 连败关开关。
   * 这里只在「从原模型切换到 Auto 的那一刻」唤起一次。同步、无返回值、
   * 不许抛（15s 轮询尾段调用；调用方自己兜异常）。
   */
  onAutoFallbackEngaged?: (info: {
    jobId: string;
    /** 介入时的连续失败次数（恒 3）。 */
    errorCount: number;
  }) => void;
  /**
   * [2026-11-24] Auto 兜底恢复受阻（原模型已不在引擎 allowlist，成功后**不**
   * 恢复、任务留在 Auto）→ 调用方往该任务的会话里补一条「请重新选模型」提示
   *（落点 openclawRuntimeAdapter.surfaceCronAutoFallbackModelUnavailable）。
   * 只在「每次成功撞预检且台账还没打过标记」的那一刻唤起一次（模型回到
   * allowlist 再成功、或用户改模型，都走正常恢复/清台账路径）。同步、无返回
   * 值、不许抛（轮询尾段调用；调用方自己兜异常）。
   */
  onAutoFallbackRestoreBlocked?: (info: {
    jobId: string;
    /** 受阻的原模型（payload.model 原值，含 provider 前缀）。 */
    originalModel: string;
  }) => void;
  /**
   * [2026-11-24] 模型可用性预检：给定模型 ref，它是否仍在引擎的
   * `agents.defaults.modelPolicy.allow` 白名单里（正是拒绝 cron run 的那道闸，
   * 现场判词 `automation model override '...' rejected by
   * agents.defaults.modelPolicy.allow`）。
   *
   * 返回语义：true = 确定在；false = **确定不在**（恢复会复活死循环，改为
   * 不恢复+一次性提示）；null / 钩子缺席 = 判不了（配置读不到、含通配符、
   * job 挂了自定义 agent 等保守场景）→ 维持旧行为照恢复。**宁可判不了也别
   * 误判 false**：误判 true 只是把预检退化成无预检（旧循环），误判 false 会把
   * 好模型永久留在 Auto。
   *
   * 只读、同步、不许抛（预检侧自己兜异常）。
   */
  isModelAllowedByEngine?: (modelRef: string) => boolean | null;
  /**
   * [2026-11-25] 发起前预检拦截（手动运行/超时重试/空产出补跑共用入口 runJob）：
   * 任务钉的模型**确定不在服务端目录**（isServerCatalogModelAvailable === false，
   * 口径 = 以后端 modellist 为准，不以 NewAPI 通道行为为准）时，run 直接不发给
   * 引擎（落点 openclawRuntimeAdapter.surfaceCronModelUnavailableBlocked，往该
   * 任务的会话补一条「模型已不可用」提示条）。同步、不许抛（runJob 的预检侧
   * 自己兜异常）。判定为 null（目录未加载/手选专用模型/ref 空）一律放行。
   */
  onPinnedModelUnavailableRunBlocked?: (info: {
    jobId: string;
    /** 任务钉住的模型（payload.model 原值，含 provider 前缀）。 */
    model: string;
  }) => void;
  /**
   * [2026-11-16] Auto 兜底也没救回来（6 连败）→ 任务已自动关闭，往会话里补
   * 一条结论。
   * [2026-11-26 用户拍板撤销] 结论播报不再进对话流（那是状态提示、不是报错；
   * 对话只展示当轮真实失败原文）。main 侧已不再接线 onAutoFallbackExhausted，
   * 钩子保留为可选扩展点；结论由详情页黄条承担。
   * 与 onTimeoutRetriesExhausted 同纪律：只补结论、不动状态（各轮失败早由
   * 各自出口落过了），只在「刚好第 6 次失败的那一跳」唤起一次。同步、不许抛。
   */
  onAutoFallbackExhausted?: (info: {
    jobId: string;
    errorCount: number;
  }) => void;
  /**
   * 限流重试的等待时长，缺省 = RATE_LIMIT_RETRY_DELAY_MS（用户 2026-10-10 拍板的
   * 5 分钟）。留这个口子只为测试不必真等 5 分钟 —— 生产调用点一个都不传。
   */
  /**
   * BUG-007（2026-11-03）：按时间窗从本地会话消息查该次 run 实际用的模型。
   *
   * 引擎 run entry 的 `model` 只在正路 finalize 写入（`finalRunResult.meta.agentMeta.model
   * ?? fallbackModel ?? liveSelection.model`）；重试轮 / 中断恢复轮的 entry 可以缺这一格，
   * 而本地会话消息上模型标签是全的（`chat.final-persist`、`usage-event`、
   * `cron-history-reconcile` 三个写入方都收敛到「实际产出模型优先」）。列表展示时对
   * model 为空的 run 用本查询回填，窗口 = [startedAt, finishedAt]（两侧留容差吸收
   * 客户端落盘的时间差）。
   *
   * 纯显示层补齐：probe 缺席 / 窗口内找不到 / 查询抛错一律不填（宁缺勿错 ——
   * 猜错模型比留空更糟）。可选，与其它 hook 一样留给测试替身省事的余地。
   */
  getSessionModelForRun?: (info: {
    sessionId: string;
    startedAtMs: number;
    finishedAtMs: number;
  }) => string | null;
  /**
   * [2026-11-16] 空产出补跑已接管的 cron run runId 集合（实现
   * OpenClawRuntimeAdapter.getCronEmptyRunSupersededRunIds）。listRuns /
   * listAllRuns 把这些主轮从历史列表里滤掉——补跑轮才是这轮任务的交付行，
   * 主轮那条「已完成但零产出」的空行点开只有「已完成·啥都没有」（1113 同款
   * 体验问题，2026-11-16 用户拍板「没返回结果重试的应该合并」）。缺省 =
   * 不过滤（旧装配/测试替身）。内存集合，跨重启丢一次过滤可接受。
   */
  getCronEmptyRunSupersededRunIds?: () => ReadonlySet<string> | null;
  /**
   * [2026-11-09] 重启后丢播报对账钩子：轮询观察到 job.state 是
   * `CronRunInterruptedByRestart`（应用退出/重启打断的那轮）的 error 时调用。
   *
   * 背景（1109 现场，fengyan Mac，job da45b58e「科技早报」）：引擎 startup repair
   * 在 bootstrap 阶段把被杀的 run 标 error 并 emit 失败事件，而客户端 ws 要再等
   * ~1s 才握手成功 —— **事件先于连接发出，丢了就永远丢了**。job.state 是
   * cron.list 拉的（详情页/运行历史看得到失败），会话转录是推的（一个字没有），
   * 两边对不上。
   *
   * 只收 `CronRunInterruptedByRestart` 这一个 key：其余 error 维持「首轮不重放」
   * 的刻意取舍（见 pollOnce 首轮分支注释）。同步、无返回值、**不许抛**（与
   * onRateLimitRetriesExhausted 同纪律：15s 轮询尾段调用）。
   */
  onInterruptedRunUnsurfaced?: (info: {
    jobId: string;
    /** 被打断那轮的起跑时刻（job.state.lastRunAtMs，startup repair 写的是 run 起飞时刻）。 */
    lastRunAtMs: number;
  }) => void;
}

/** Delivery routing summary cached per job for synchronous lookups. */
export interface ScheduledTaskJobDelivery {
  mode: DeliveryModeType;
  channel?: string;
  /**
   * IM 投递目标（peer id）与账号。
   *
   * 2026-10-13：`resolveOrCreateCronSession` 不再靠它把 run 归属到 IM 会话 ——
   * 播报到 IM 的任务同样有自己的本地 "[定时]" 会话，投递镜像随之下线，所以这两个
   * 字段目前没有消费方。保留是因为它们本来就是投递配置的一部分，
   * `getJobDeliverySync` 照常从引擎的 delivery 配置里读出来。
   */
  to?: string;
  accountId?: string;
}

type InternalScheduledTaskCandidate = {
  description?: string | null;
  payload?: {
    kind?: string;
    message?: string;
    text?: string;
  } | null;
};

const APP_DATA_PATH_ALIASES = [
  ...Object.values(ProductProfileNames).map(profile => profile.data),
  'NextClaw',
  'LobsterAI',
  'NextWork',
  'NextWorkTest',
  'NextWorkDev',
  'NextWorkDevProd',
];

const APP_DATA_ALIAS_PATTERN = APP_DATA_PATH_ALIASES
  .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');

// Task prompts are free text a model wrote once and the engine then stores
// verbatim, so they can embed a runtime path from any earlier install. Two
// things about such a path go stale, and both have to be fixed here because the
// engine replays the stored prompt as-is:
//
//   - the app-data directory name (NextClaw / LobsterAI → the current profile),
//     e.g. after the NextClaw→NextWork rename or when moving between profiles;
//   - the engine home generation (`openclaw` → `openclaw-8.1`). This half was
//     missing: the alias was corrected while `/openclaw/` was kept on purpose,
//     so a prompt written against the 6.1 home kept naming a home the 8.1
//     engine never reads (2026-10-09 — the daily-log cron's own task text was
//     one of the paths pointing the model at the old workspace).
//
const MAC_APP_DATA_PATH_RE = new RegExp(
  `(Library[\\\\/]Application Support[\\\\/])(?:${APP_DATA_ALIAS_PATTERN})([\\\\/])openclaw(?:-[\\d.]+)?([\\\\/]state(?:[\\\\/]|$))`,
  'g',
);
const WINDOWS_APP_DATA_PATH_RE = new RegExp(
  `(AppData[\\\\/]Roaming[\\\\/])(?:${APP_DATA_ALIAS_PATTERN})([\\\\/])openclaw(?:-[\\d.]+)?([\\\\/]state(?:[\\\\/]|$))`,
  'g',
);
const LINUX_APP_DATA_PATH_RE = new RegExp(
  `(\\.config[\\\\/])(?:${APP_DATA_ALIAS_PATTERN})([\\\\/])openclaw(?:-[\\d.]+)?([\\\\/]state(?:[\\\\/]|$))`,
  'g',
);

export function normalizeScheduledTaskRuntimePaths(
  text: string,
  appDataName: string = ProductProfileNames.prod.data,
  engineHomeDirName = OPENCLAW_ENGINE_HOME_DIRNAME,
): string {
  if (!text) return text;
  const replacement = `$1${appDataName}$2${engineHomeDirName}$3`;
  return text
    .replace(MAC_APP_DATA_PATH_RE, replacement)
    .replace(WINDOWS_APP_DATA_PATH_RE, replacement)
    .replace(LINUX_APP_DATA_PATH_RE, replacement);
}

/**
 * 引擎自有的 payload kind 集合。由 `OpenClawSystemPayloadKind` 派生，加新 kind
 * 时只需改那个常量，这里和 `isInternalScheduledTaskJob` 自动跟着生效。
 */
const OPENCLAW_SYSTEM_PAYLOAD_KINDS: ReadonlySet<string> = new Set(
  Object.values(OpenClawSystemPayloadKind),
);

export function isInternalScheduledTaskJob(job: InternalScheduledTaskCandidate): boolean {
  const description = job.description?.trim() ?? '';
  if (description.startsWith(InternalTaskMarker.MemoryCoreManagedDescriptionPrefix)) {
    return true;
  }

  const payload = job.payload;
  // 按枚举整体判，不再逐项字面比较：每加一种引擎自有 payload kind 都要在三处
  // （这里、GatewayPayload 联合、cronDeliveryTarget）同步，而漏改一处就是系统任务
  // 泄漏成用户任务（1027 skillHistoryScan 漏的就是这一处）。
  if (payload?.kind && OPENCLAW_SYSTEM_PAYLOAD_KINDS.has(payload.kind)) {
    return true;
  }

  let payloadText: string | undefined;
  if (payload?.kind === PayloadKind.SystemEvent) {
    payloadText = payload.text;
  } else if (payload?.kind === PayloadKind.AgentTurn) {
    payloadText = payload.message;
  }

  return (
    typeof payloadText === 'string' &&
    payloadText.trim().startsWith(InternalTaskMarker.MemoryCorePayloadPrefix)
  );
}

/**
 * 已被引擎收敛删除的 OpenClaw 系统任务（skill history scan）留在 run log 里的
 * 孤儿行判别。
 *
 * `internalJobIds` 按「当前活着的 job」反查 payload.kind，盖不住 job 已删的行：
 * 扫描周期置 0 / agent 或 workspace 消失时，引擎会把 skill-history-scan-* 的
 * 系统 job 整个收敛删除（skill-history-scan-monitor.ts 的 stale monitor
 * cleanup），但 task_runs 里它名下的历史行按「job 删除后历史保留」的通用规则
 * 留存 —— jobId 匹配不到任何活 job，过滤漏掉，就以 summary 文本当标题、
 * 打上「任务已删除」混进用户运行历史（2026-11-06 现场就是这批
 * "skill history scan completed / Skill history scan failed for ..."）。
 *
 * 孤儿行上没有 job 可查 payload.kind，只能认引擎 run summary 常量
 * （openclaw/src/skills/workshop/history-scan-cron.ts 全部三条出口）：
 * 'skill history scan completed' / 'skill history scan disabled' /
 * `Skill history scan failed for <workspace>: ...`。这些是引擎写库的机器
 * 常量而非用户文案，与错误判据靠 code 的原则不冲突。
 *
 * 成功/关闭两条按**前缀**认，不做全等：2026-12-04 扫描任务合并为全局一个之后
 * （补丁 zzzzzzzz-openclaw-skill-history-scan-single-job-20261204），成功出口的
 * summary 多了统计后缀，全等匹配认不出来，这批行就带着「任务已删除」标重新漏进
 * 用户运行历史（2026-12-08 现场：每分钟一条 "skill history scan completed: ..."）。
 *
 * 心跳/收藏审阅不在此列：那两个 monitor job 由引擎常驻收敛，没有「关掉开关
 * 即删 job」的出口，孤儿形态没有现场；发现再补，别先放大判面。
 */
const SKILL_HISTORY_SCAN_RUN_SUMMARY_PREFIXES: readonly string[] = [
  'skill history scan completed',
  'skill history scan disabled',
];

function isOrphanedInternalRunEntry(entry: GatewayRunLogEntry): boolean {
  const summary = typeof entry.summary === 'string' ? entry.summary.trim() : '';
  if (!summary) return false;
  if (SKILL_HISTORY_SCAN_RUN_SUMMARY_PREFIXES.some(prefix => summary.startsWith(prefix))) {
    return true;
  }
  return summary.startsWith('Skill history scan failed for ');
}

/**
 * Coerce a value to a finite number, returning `fallback` when the value is
 * undefined, null, NaN, Infinity, or not a number at all.
 * Used to guard against malformed Gateway responses that could surface NaN in the UI.
 */
function safeFiniteNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return fallback;
}

/**
 * Same as {@link safeFiniteNumber} but returns `null` when the value is absent
 * instead of a numeric fallback.  Suitable for optional timestamp fields.
 */
function safeFiniteNumberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function mapGatewayResultStatus(
  status?: GatewayStatusType,
): 'success' | 'error' | 'skipped' | null {
  if (status === GatewayStatus.Ok) return TaskStatus.Success;
  if (status === GatewayStatus.Error) return TaskStatus.Error;
  if (status === GatewayStatus.Skipped) return TaskStatus.Skipped;
  return null;
}

function matchesRunFilter(run: ScheduledTaskRun, filter?: RunFilter): boolean {
  // [P-11 收口] 2026-10-20：日期/状态过滤的唯一实现移入 runFilter.ts（与渲染层共享，
  // 本地日语义含 DST；上游 9aaba1dec 同源）。服务端分页循环与事件推入的行两侧同判据。
  return createRunFilter(filter)(run);
}

// Engine delivery-channel resolution failure text (channel-selection.ts):
// "Channel is required (no configured channels detected). ...". This is the only
// delivery-failure shape a target-less job can legitimately surface, so it is
// matched by text. The former error===deliveryError heuristic in
// isNoTargetDeliveryFailure was removed on 2026-10-19 — see its JSDoc.
const DELIVERY_CHANNEL_FAILURE_RE = /Channel is required|no configured channels detected/i;

/**
 * True when the delivery config names a concrete channel + conversation — the
 * user explicitly picked "notify via this IM bot/chat". Jobs WITHOUT an
 * explicit target (mode=none, or announce falling back to the engine's
 * default "channel: last" routing) resolve their target at delivery time, so
 * a channel-resolution failure there is not a task failure the user can act
 * on: the agent turn itself completed and the user never picked a target.
 */
function hasExplicitDeliveryTarget(delivery: GatewayDelivery | undefined): boolean {
  if (!delivery) return false;
  if (delivery.mode !== DeliveryMode.Announce) return false;
  // channel='last' (最近会话) is not a concrete target either — it resolves
  // to whatever session was active most recently, same failure shape as the
  // no-channel default.
  return Boolean(delivery.channel && delivery.channel !== DeliveryChannel.Last && delivery.to);
}

interface DeliveryFailureContext {
  mode?: DeliveryModeType;
  hasExplicitTarget: boolean;
}

/**
 * Normalizes the legacy `mapGatewayTaskState` / `mapGatewayRun` delivery arg.
 * Production callers pass the full GatewayDelivery (target-aware); the bare
 * mode string survives only in tests, where announce is treated as
 * "explicit target" (conservative: keep the failure visible).
 */
function resolveDeliveryFailureContext(
  input?: DeliveryModeType | GatewayDelivery,
): DeliveryFailureContext {
  if (!input) return { hasExplicitTarget: false };
  if (typeof input === 'string') {
    return { mode: input, hasExplicitTarget: input === DeliveryMode.Announce };
  }
  return { mode: input.mode, hasExplicitTarget: hasExplicitDeliveryTarget(input) };
}

/**
 * True when a gateway error is a delivery failure that should NOT count as a
 * task failure because the job has no explicit delivery target (the user
 * never picked a channel/conversation). For jobs WITH an explicit target this
 * returns false: the user asked for a notification that never arrived, which
 * must stay visible as a failure.
 *
 * 只认引擎那条明确的渠道解析失败文本（= DELIVERY_CHANNEL_FAILURE_RE）。
 * **不再用「error === deliveryError」推断「这只是投递失败」** —— 2026-10-19
 * 查明那条判据没有任何一种形态能正确支持降级，整条删除：
 *
 * ① 真·纯投递失败（agent 跑完、通知没送出）两槽**不会**相等。引擎写
 *    lastDeliveryError 的来源是
 *    resolveDeliveryState({ error: result.deliveryError ?? result.error })
 *    （openclaw/src/cron/service/timer-outcomes.ts 与 timer-job-runner.ts 的
 *    authorCronRunCompletion）；agent 跑完 ⇒ result.error 为空 ⇒ lastError
 *    为空，而 lastDeliveryError 取的是那最后一句非空投递文本，两边必然不等。
 * ② 两槽真相等时，讲的**全都是运行失败**，两种形态：
 *    - mode=none 的 job 被应用重启硬打断：emitInterruptedRun
 *      （openclaw/src/cron/service/ops-lifecycle.ts）手工构造事件，绕开
 *      resolveDeliveryState，把 STARTUP_INTERRUPTED_ERROR 这个**同一常量**
 *      显式填进 error 与 deliveryError 两槽 —— 2026-10-14「娱乐新闻」记成
 *      成功/16m、2026-10-16「每日古诗」记成成功/7m 即此，界面呈现为
 *      「绿勾 + 无模型名 + 耗时 = 挂起时长」；
 *    - announce 但无显式目标（channel=last）的 job **运行失败**：
 *      resolveCronDeliveryPlan 对 announce 恒 requested=true
 *      （openclaw/src/cron/delivery-plan.ts），于是走得到
 *      resolveDeliveryState 的 runStatus==="error" 分支，把 result.error
 *      原样回填进 lastDeliveryError → 两槽相等。
 *    这两种的语义都与投递无关，降级即「把运行失败记成成功」。
 *
 * 因此修法是**删判据**而不是加白名单：白名单只能堵住已知的那个常量，
 * 上面第二种形态会从旁边漏过去。
 */
function isNoTargetDeliveryFailure(opts: {
  error?: string | null;
  ctx: DeliveryFailureContext;
}): boolean {
  if (opts.ctx.mode === DeliveryMode.Webhook) return false;
  if (opts.ctx.hasExplicitTarget) return false;
  return Boolean(opts.error) && DELIVERY_CHANNEL_FAILURE_RE.test(opts.error ?? '');
}

export function mapGatewaySchedule(schedule: GatewaySchedule): Schedule {
  switch (schedule.kind) {
    case ScheduleKind.At:
      return { kind: ScheduleKind.At, at: schedule.at };
    case ScheduleKind.Every: {
      const everyMs = safeFiniteNumber(schedule.everyMs, 60_000);
      const anchorMs = safeFiniteNumberOrNull(schedule.anchorMs);
      return {
        kind: ScheduleKind.Every,
        everyMs,
        ...(anchorMs !== null ? { anchorMs } : {}),
      };
    }
    case ScheduleKind.Cron: {
      const staggerMs = safeFiniteNumberOrNull(schedule.staggerMs);
      return {
        kind: ScheduleKind.Cron,
        expr: schedule.expr,
        ...(schedule.tz ? { tz: schedule.tz } : {}),
        ...(staggerMs !== null ? { staggerMs } : {}),
      };
    }
  }
}

function toGatewaySchedule(schedule: Schedule): GatewaySchedule {
  switch (schedule.kind) {
    case ScheduleKind.At:
      return { kind: ScheduleKind.At, at: schedule.at };
    case ScheduleKind.Every:
      return {
        kind: ScheduleKind.Every,
        everyMs: schedule.everyMs,
        ...(typeof schedule.anchorMs === 'number' ? { anchorMs: schedule.anchorMs } : {}),
      };
    case ScheduleKind.Cron:
      return {
        kind: ScheduleKind.Cron,
        expr: schedule.expr,
        ...(schedule.tz ? { tz: schedule.tz } : {}),
        ...(typeof schedule.staggerMs === 'number' ? { staggerMs: schedule.staggerMs } : {}),
      };
  }
}

function toGatewayPayload(payload: ScheduledTaskPayload, appDataName?: string): GatewayPayload {
  if (payload.kind === PayloadKind.SystemEvent) {
    return {
      kind: PayloadKind.SystemEvent,
      text: normalizeScheduledTaskRuntimePaths(payload.text, appDataName),
    };
  }

  return {
    kind: PayloadKind.AgentTurn,
    message: normalizeScheduledTaskRuntimePaths(payload.message, appDataName),
    ...(typeof payload.timeoutSeconds === 'number'
      ? { timeoutSeconds: payload.timeoutSeconds }
      : {}),
    // payload.model 空串是「切 Auto，清掉任务钉住的模型」。引擎按 patch.model
    // 的类型分派（openclaw/src/cron/service/payload-merge.ts 的 mergeCronPayload）：
    // 字符串 = 设置、null = 删除、字段省略 = 保留旧值。这里若按 falsy 把 '' 连同
    // 字段一起省掉，patch 里就没有 model，引擎会原样留住那个刚被判死的模型 ——
    // 「已自动切换到 Auto」只写进了日志，任务下一轮照样拿着死模型失败（2026-09-27
    // 实测：同一任务连续 5 次 "model unavailable → switched the job to Auto"，
    // 每次都切、读回来还是旧模型）。undefined 仍走省略：那是「这次不动模型」。
    // 注意：2026-11-12 起模型兜底（换具体模型/清空）链路已按用户拍板删除，`''` 这条
    // 分支只剩「调用方显式要求清空」一种来路 —— 映射本身仍然正确，别删。
    ...(payload.model === '' ? { model: null } : payload.model ? { model: payload.model } : {}),
  };
}

function normalizeGatewayJobPayloadRuntimePaths(payload: GatewayPayload, appDataName?: string): GatewayPayload {
  if (payload.kind === PayloadKind.SystemEvent) {
    return {
      ...payload,
      text: normalizeScheduledTaskRuntimePaths(payload.text, appDataName),
    };
  }

  if (payload.kind !== PayloadKind.AgentTurn) {
    return payload;
  }

  return {
    ...payload,
    message: normalizeScheduledTaskRuntimePaths(payload.message, appDataName),
  };
}

function buildRuntimePathPatch(job: GatewayJob, appDataName?: string): { payload: GatewayPayload } | null {
  const normalizedPayload = normalizeGatewayJobPayloadRuntimePaths(job.payload, appDataName);
  return JSON.stringify(normalizedPayload) === JSON.stringify(job.payload)
    ? null
    : { payload: normalizedPayload };
}

type GatewayJobRepairPatch = {
  payload?: GatewayPayload;
  sessionTarget?: SessionTargetType;
  delivery?: GatewayDelivery;
};

export function buildGatewayJobRepairPatch(
  job: GatewayJob,
  appDataName?: string,
): GatewayJobRepairPatch | null {
  const patch: GatewayJobRepairPatch = {};
  const runtimePathPatch = buildRuntimePathPatch(job, appDataName);
  if (runtimePathPatch) {
    patch.payload = runtimePathPatch.payload;
  }

  // [1110 需求] 存量 announce 任务补盖 bestEffort=true（见 toGatewayDelivery 同名
  // 注释）。cron.update 的 delivery patch 按字段合并，缺省字段 = 保留旧值，所以
  // 这里只带 mode+bestEffort 就够；mode 与现值相同，纯防 schema 拒收。
  // 幂等：引擎读回 bestEffort=true 后本条不再触发。显式 false 的任务（将来若
  // 有 UI 开关写出）不动——只补「从未设置」的那批。
  if (
    job.delivery?.mode === DeliveryMode.Announce &&
    typeof job.delivery.bestEffort !== 'boolean'
  ) {
    patch.delivery = { mode: DeliveryMode.Announce, bestEffort: true };
  }

  const sessionKey = job.sessionKey?.trim() ?? '';
  const isImAnnounce = job.delivery?.mode === DeliveryMode.Announce
    && Boolean(job.delivery.channel)
    && job.delivery.channel !== DeliveryChannel.Last;
  let persistentTarget: SessionTargetType | undefined;
  if (
    job.sessionTarget === SessionTarget.Main
    && sessionKey
    && !isImAnnounce
    && isManagedSessionKey(sessionKey)
  ) {
    persistentTarget = buildPersistentSessionTarget(sessionKey);
    patch.sessionTarget = persistentTarget;
  }

  // 再问一遍「这个组合合法吗」：agentTurn 停在 main 上（0924 那条写反的归一化留下
  // 的）、或者停在 0925 实验留下的 `session:cron:` 坏形态上，都要拉回 isolated，
  // 否则任务要么被引擎拒收、要么每次运行都在 admission 阶段失败。上面那条刻意绑定
  // 的 `session:<job.sessionKey>` 是合法目标，不会被这里覆盖。判据与新建、改任务、
  // 启动迁移共用同一份：sessionTargetPolicy。
  const sessionTargetFix = resolveCronSessionTargetFix({
    sessionTarget: persistentTarget ?? job.sessionTarget,
    payload: job.payload,
  });
  if (sessionTargetFix) {
    patch.sessionTarget = sessionTargetFix;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

function toGatewayDelivery(
  delivery?: ScheduledTaskDelivery,
  options: { forCreate?: boolean } = {},
): GatewayDelivery | undefined {
  if (!delivery) {
    return undefined;
  }
  if (delivery.mode === DeliveryMode.None) {
    if (options.forCreate) {
      // cron.add validates the full delivery object: routing fields must be
      // string / string|number, an explicit null fails its schema with
      // "must be string ... must match a schema in anyOf". A brand-new job
      // has no residue to clear, so a bare { mode: 'none' } is enough.
      return { mode: DeliveryMode.None };
    }
    // mode='none' means no notification; explicitly null out the routing
    // fields. The gateway patch-merges delivery field-by-field, and a missing
    // field means "keep the old value" — a bare { mode: 'none' } patch leaves
    // a previously-set channel/to in place. The engine then treats the job as
    // "none mode with an explicit delivery target" and still attempts (and
    // fails) delivery on every run (openclaw run.ts skips delivery only when
    // mode=none has NO explicit target). null is the gateway's documented
    // "clear this field" sentinel. (cron.update only — see forCreate above.)
    return {
      mode: DeliveryMode.None,
      channel: null,
      to: null,
      threadId: null,
      accountId: null,
    };
  }

  // Translate logical UI channel names to OpenClaw channel names.
  // e.g. 'popo' (UI/config key) 閳?'moltbot-popo' (OpenClaw plugin name).
  const openclawChannel = delivery.channel
    ? (() => {
        const platform = PlatformRegistry.platformOfChannel(delivery.channel);
        return platform ? PlatformRegistry.channelOf(platform) : delivery.channel;
      })()
    : undefined;

  const result: GatewayDelivery = {
    mode: delivery.mode,
    ...(openclawChannel ? { channel: openclawChannel } : {}),
    ...(delivery.to ? { to: delivery.to } : {}),
    ...(delivery.accountId ? { accountId: delivery.accountId } : {}),
    // [1110 需求] IM 通知投递默认 bestEffort=true：任务主体跑完即成功，通知没送出去
    // 只降级为「未投递」徽标，不再把整轮拉成 error（引擎 delivery-dispatch 的
    // bestEffort 分支）。显式给了 boolean 时照传——将来要做「投递必须成功」的开关
    // 直接在这条透传上接。none/webhook 不盖：none 没有投递；webhook 的失败语义
    // 用户自己看着回调方，客户端不做降级决定。
    ...(typeof delivery.bestEffort === 'boolean'
      ? { bestEffort: delivery.bestEffort }
      : delivery.mode === DeliveryMode.Announce
        ? { bestEffort: true }
        : {}),
  };
  return result;
}

export function mapGatewayTaskState(
  state: GatewayJobState,
  delivery?: DeliveryModeType | GatewayDelivery,
  deliveryQueueAhead?: number,
  queuedBehindActiveRun?: boolean,
): TaskState {
  let lastStatus = state.runningAtMs
    ? TaskStatus.Running
    : mapGatewayResultStatus(state.lastRunStatus ?? state.lastStatus);

  // The gateway conflates delivery failure with job failure: status=error even
  // though the agent turn completed. For jobs WITHOUT an explicit delivery
  // target (mode=none, or announce defaulting to "channel: last") a delivery
  // failure is not actionable — the user never picked a channel, so "no
  // configured channels" must not surface as a task failure. Jobs WITH an
  // explicit target keep the failure: the user asked for a notification that
  // never arrived.
  const ctx = resolveDeliveryFailureContext(delivery);
  let suppressedToSuccess = false;
  if (
    lastStatus === TaskStatus.Error &&
    isNoTargetDeliveryFailure({ error: state.lastError, ctx })
  ) {
    lastStatus = TaskStatus.Success;
    suppressedToSuccess = true;
  }

  return {
    nextRunAtMs: safeFiniteNumberOrNull(state.nextRunAtMs),
    lastRunAtMs: safeFiniteNumberOrNull(state.lastRunAtMs),
    lastStatus,
    lastError: lastStatus === TaskStatus.Success ? null : (state.lastError ?? null),
    lastDurationMs: safeFiniteNumberOrNull(state.lastDurationMs),
    runningAtMs: safeFiniteNumberOrNull(state.runningAtMs),
    // The consecutive-error counter fed on suppressed pseudo-failures; once
    // the last run is treated as success the visible streak must reset too,
    // or the "will be auto-disabled after too many consecutive errors" hint
    // keeps scaring users over failures that were never real.
    consecutiveErrors: suppressedToSuccess
      ? 0
      : safeFiniteNumber(state.consecutiveErrors ?? 0, 0),
    // [S4/P-30] 引擎自动停用映射——UI 区分「自动停用」与「手动暂停」
    ...(state.autoDisabled === true ? { autoDisabled: true } : {}),
    // 同一 IM 会话上的排队位置（2026-11-16）。null 与缺席同义：没在排队。
    ...(typeof deliveryQueueAhead === 'number' ? { deliveryQueueAhead } : {}),
    // 手动执行排队（2026-11-19 第 3/4 条）：在等同一任务在飞轮结束。
    ...(queuedBehindActiveRun === true ? { queuedBehindActiveRun: true } : {}),
  };
}

/**
 * Maps a non-`none` gateway delivery onto the UI model, inferring channel/to
 * from `sessionKey` when the gateway job has no explicit delivery target
 * (common for agent-initiated cron.add tasks). Callers must handle
 * `mode === 'none'` separately so stale gateway-retained targets are stripped.
 */
function mapGatewayDeliveryTarget(
  delivery: GatewayDelivery,
  sessionKey: string | null | undefined,
): ScheduledTaskDelivery {
  let inferredChannel: string | undefined;
  let inferredTo: string | undefined;
  if (!delivery.channel && sessionKey) {
    const parsed = parseChannelSessionKey(sessionKey);
    if (parsed) {
      const channelName = PlatformRegistry.channelOf(parsed.platform);
      if (channelName) {
        inferredChannel = channelName;
        inferredTo = parsed.conversationId;
      }
    }
  }

  return {
    mode: delivery.mode,
    ...(delivery.channel || inferredChannel
      ? { channel: delivery.channel ?? inferredChannel }
      : {}),
    ...(delivery.to || inferredTo ? { to: delivery.to ?? inferredTo } : {}),
    ...(delivery.accountId ? { accountId: delivery.accountId } : {}),
    ...(typeof delivery.bestEffort === 'boolean' ? { bestEffort: delivery.bestEffort } : {}),
  };
}

function mapGatewayPayload(payload: GatewayPayload): ScheduledTaskPayload {
  if (payload.kind === PayloadKind.SystemEvent) {
    return { kind: PayloadKind.SystemEvent, text: replaceUserVisibleEngineBrandText(payload.text) };
  }
  if (payload.kind === PayloadKind.AgentTurn) {
    return {
      kind: PayloadKind.AgentTurn,
      message: replaceUserVisibleEngineBrandText(payload.message),
      ...(typeof payload.timeoutSeconds === 'number'
        ? { timeoutSeconds: payload.timeoutSeconds }
        : {}),
      ...(payload.model ? { model: payload.model } : {}),
    };
  }

  // OpenClaw-owned cron jobs are filtered before mapping. Keep this fallback
  // non-throwing so unexpected gateway data cannot unmount the scheduled-task UI.
  return { kind: PayloadKind.SystemEvent, text: '' };
}

export function mapGatewayJob(job: GatewayJob): ScheduledTask {
  const delivery = job.delivery ?? { mode: DeliveryMode.None };

  // mode='none' means no notification. The gateway patch-merges delivery on
  // cron.update and cannot clear a previously-set channel/to, so a job that was
  // switched to "不通知" still carries the stale target on subsequent reads.
  // Strip any residual channel/to/accountId here so update/list/get/refresh
  // all surface a clean { mode: 'none' } to the UI. This is the single
  // chokepoint for gateway→UI job mapping, so it covers every read path.
  const mappedDelivery: ScheduledTaskDelivery =
    delivery.mode === DeliveryMode.None
      ? { mode: DeliveryMode.None }
      : mapGatewayDeliveryTarget(delivery, job.sessionKey);

  // [附录C#25 回退修复] 2026-10-20：对话内由模型创建的任务，其名称/描述/提示词
  // 由引擎原样存取，App 读取路径不过品牌消毒——内部名（LobsterAI/openclaw 系）
  // 直出任务 UI。这里在唯一的 gateway→UI 映射收口处统一消毒（三处渲染随 store
  // 数据自然干净，不再重复消毒）。replaceUserVisibleEngineBrandText 认
  // openclaw/lobster 系（含 lobsterai-server/ provider 前缀剥离），见其文件头。
  const brandSafe = (text: string): string => replaceUserVisibleEngineBrandText(text);

  return {
    id: job.id,
    name: brandSafe(job.name),
    // displayName 只做展示，不参与路由/去重身份，所以原样消毒后单独带出；
    // 空串不落，让 resolveTaskDisplayName 干净地回退到 name。
    ...(job.displayName?.trim()
      ? { displayName: brandSafe(job.displayName.trim()) }
      : {}),
    description: brandSafe(job.description ?? ''),
    enabled: job.enabled,
    schedule: mapGatewaySchedule(job.schedule),
    sessionTarget: job.sessionTarget,
    wakeMode: job.wakeMode,
    payload: mapGatewayPayload(job.payload),
    delivery: mappedDelivery,
    agentId: job.agentId ?? null,
    sessionKey: job.sessionKey ?? null,
    state: mapGatewayTaskState(job.state, delivery, job.deliveryQueueAhead, job.queuedBehindActiveRun),
    createdAt: new Date(safeFiniteNumber(job.createdAtMs, Date.now())).toISOString(),
    updatedAt: new Date(safeFiniteNumber(job.updatedAtMs, Date.now())).toISOString(),
    // [2026-11-18] 触发条件脚本存在性：不透脚本原文（对用户无意义且可能很长），
    // 只立标志。UI 靠它提示「条件不满足时轮次会被跳过」并给出移除动作。
    // 判据用 job.trigger 非空——引擎 normalize 保证挂了 trigger 就有 script。
    ...(job.trigger ? { hasTriggerScript: true } : {}),
  };
}

export function mapGatewayRun(
  entry: GatewayRunLogEntry,
  _delivery?: DeliveryModeType | GatewayDelivery,
): ScheduledTaskRun {
  let status =
    entry.action && entry.action !== 'finished'
      ? TaskStatus.Running
      : (mapGatewayResultStatus(entry.status) ?? TaskStatus.Error);

  // [P-56/S10a] 2026-10-21：不再洗白——保留引擎真实终态（同 mapGatewayTaskState）。

  const tsMs = safeFiniteNumber(entry.runAtMs ?? entry.ts, Date.now());

  return {
    id: `${entry.jobId}-${entry.ts}`,
    taskId: entry.jobId,
    sessionId: entry.sessionId ?? null,
    sessionKey: entry.sessionKey ?? null,
    // 引擎交付的 runId 一路透传到渲染层，运行历史弹窗按它切片会话消息（见
    // ScheduledTaskRun.runId 的注释）。此前被这里丢弃，弹窗只能整会话渲染。
    runId: entry.runId ?? null,
    status,
    startedAt: new Date(tsMs).toISOString(),
    finishedAt:
      status === TaskStatus.Running
        ? null
        : new Date(safeFiniteNumber(entry.ts, tsMs)).toISOString(),
    durationMs: safeFiniteNumberOrNull(entry.durationMs),
    error: status === TaskStatus.Success ? null : (entry.error ?? null),
    summary: entry.summary ?? null,
    deliveryError: entry.deliveryError ?? null,
    model: entry.model ?? null,
    // [P-48] 2026-10-20：此前引擎已交付的 delivered/deliveryStatus/trace 渠道被
    // 整块丢弃——「显示成功但群里没收到」无法从运行历史区分。此处补齐映射。
    deliveryStatus: entry.deliveryStatus ?? null,
    delivered: entry.delivered ?? null,
    deliveryChannel:
      entry.delivery?.resolved?.channel ?? entry.delivery?.intended?.channel ?? null,
  };
}

function mapRunningJobToRun(job: GatewayJob): ScheduledTaskRun | null {
  const runningAtMs = safeFiniteNumberOrNull(job.state.runningAtMs);
  if (runningAtMs === null) return null;

  return {
    id: `${job.id}-running-${runningAtMs}`,
    taskId: job.id,
    sessionId: null,
    sessionKey: job.sessionKey ?? null,
    status: TaskStatus.Running,
    startedAt: new Date(runningAtMs).toISOString(),
    finishedAt: null,
    durationMs: null,
    error: null,
    summary: null,
    deliveryError: null,
    // 运行中的那一轮还没跑到落模型的那一步；显示 null 比猜一个更诚实。
    model: null,
    // 投递发生在 run 收尾，运行中的轮次同样如实缺席。
    deliveryStatus: null,
    delivered: null,
    deliveryChannel: null,
  };
}

/**
 * [2026-11-07「照杀但补记录」] 本地台账里的丢终态 run → 运行历史合成行。
 *
 * 被网关重启硬杀的 run 在引擎侧 cron.runs 永远缺行（1106 报障：17:15 那轮
 * 8ae855e6 从未出现，运行历史 17:01 → 17:30 凭空缺一格）。写侧在
 * openclawRuntimeAdapter.surfaceDroppedCronRunNotice 落 kv（droppedRunLedger），
 * 这里把它合成 error 行并进 listRuns 结果 —— 用户翻运行历史看得到这轮存在过、
 * 为什么没了。runId 透传：点开这条历史，弹窗还能按 run 切片看到那轮的消息。
 * 引擎后来补写了同 runId 的 gateway 行（事件迟到但进程没死）时由调用方判重跳过。
 */
function mapDroppedRunToRun(entry: DroppedRunLedgerEntry): ScheduledTaskRun {
  return {
    id: `${entry.jobId}-dropped-${entry.runId ?? entry.startedAtMs}`,
    taskId: entry.jobId,
    sessionId: entry.sessionId,
    sessionKey: null,
    runId: entry.runId,
    status: TaskStatus.Error,
    startedAt: new Date(entry.startedAtMs).toISOString(),
    // run 已死（丢终态兜底触发的前提），finished 如实给值，别挂 null 冒充「还在跑」。
    finishedAt: new Date(entry.startedAtMs).toISOString(),
    durationMs: null,
    error: entry.errorText || null,
    summary: null,
    deliveryError: null,
    model: null,
    deliveryStatus: null,
    delivered: null,
    deliveryChannel: null,
  };
}

/**
 * [2026-11-11 1111 现场 job 69e0512b] 台账行是否在引擎侧已有对应行（判重）。
 *
 * 两级判据，任一命中即算「这轮已经由引擎自己的行代表了」：
 *   ① runId 相同 —— 常规形态（引擎补写了同 runId 的 cron.runs 行）；
 *   ② 起跑毫秒相同 —— 台账行 runId 为 null 时的兜底。被重启打断的轮，
 *      唤醒条永远等不到 runKey 回灌（回灌发生在收尾之后，被打断的轮没有收尾），
 *      台账 key 落成 `ts-<startedAtMs>`；而引擎 startup repair 一定会为这一轮
 *      补写 task_runs 行，其 runAtMs 与本台账的 startedAtMs 是同一个值
 *      （job.state.lastRunAtMs）。只比 runId 会让这种行恒不命中，运行历史
 *      于是同时列出引擎行和台账行 —— 两条同一时间戳、同一文案。
 *
 * 起跑时刻按 `jobId:startedAtMs` 复合键存：listAllRuns 跨任务合并，不同任务的
 * 起跑毫秒可能撞上（同事整点任务），只比毫秒会误删别的任务的台账行。
 */
function gatewayRunStartKey(jobId: string, startedAtMs: number): string {
  return `${jobId}:${startedAtMs}`;
}

function isLedgerRunAlreadyInGateway(
  entry: DroppedRunLedgerEntry,
  gatewayRunIds: ReadonlySet<string>,
  gatewayRunStartKeys: ReadonlySet<string>,
): boolean {
  if (entry.runId && gatewayRunIds.has(entry.runId)) return true;
  return gatewayRunStartKeys.has(gatewayRunStartKey(entry.jobId, entry.startedAtMs));
}

function sortRunsByStartedAtDesc<T extends ScheduledTaskRun>(runs: T[]): T[] {
  return [...runs].sort((a, b) => {
    const bStartedAt = Date.parse(b.startedAt);
    const aStartedAt = Date.parse(a.startedAt);
    return safeFiniteNumber(bStartedAt, 0) - safeFiniteNumber(aStartedAt, 0);
  });
}

/** BUG-007：mapGatewayRun 输出 model 为空时按窗口回填的容差。
 * finished 侧 +5s：引擎的 entry.ts 是 run 收尾时刻，本地消息 timestamp 是客户端
 * 落盘时刻，两者天然有秒级漂移；started 侧 -1s 只吸收同向小抖动。容差刻意小 ——
 * 同一 job 相邻两轮至少间隔数秒，太宽会把下一轮的模型标到上一轮头上。 */
const RUN_MODEL_WINDOW_LEAD_MS = 1_000;
const RUN_MODEL_WINDOW_LAG_MS = 5_000;

/** Extract a short title from a run's summary (first line, trimmed to 30 chars). */
function extractRunTitle(summary?: string): string | undefined {
  if (!summary) return undefined;
  const firstLine = summary.split('\n')[0].trim();
  if (!firstLine) return undefined;
  return firstLine.length > 30 ? `${firstLine.slice(0, 30)}...` : firstLine;
}


export class CronJobService {
  private readonly getGatewayClient: () => GatewayClientLike | null;
  private readonly ensureGatewayReady: () => Promise<void>;
  private readonly appDataName: string;
  /** [S2b] 模型切换标记 kv 的 SQLite 句柄（null = 未配置，标记静默不生效）。 */
  private readonly getLedgerDb: () => import('better-sqlite3').Database | null;
  /** 列表的本地快照；undefined = 引擎没起来时列表仍为空。 */
  private readonly taskSnapshot?: ScheduledTaskSnapshotStore;
  /** 上次写进快照的内容，用于跳过多余的重复写入。 */
  private lastTaskSnapshot: string | null = null;
  /** 限流重试额度用尽后的通知钩子；见 CronJobServiceDeps.onRateLimitRetriesExhausted。 */
  private readonly onRateLimitRetriesExhausted?: (info: {
    jobId: string;
    attempts: number;
  }) => void;
  /** 见 CronJobServiceDeps.getSessionModelForRun（BUG-007 显示层回填）。 */
  private readonly getSessionModelForRun?: (info: {
    sessionId: string;
    startedAtMs: number;
    finishedAtMs: number;
  }) => string | null;
  /** 见 CronJobServiceDeps.getCronEmptyRunSupersededRunIds（空产出补跑主轮过滤）。 */
  private readonly getCronEmptyRunSupersededRunIds?: () => ReadonlySet<string> | null;
  /** 见 CronJobServiceDeps.onRunTimeoutFailure（BUG-004 超时重跑）。 */
  private readonly onRunTimeoutFailure?: (info: {
    jobId: string;
    attempt: number;
  }) => Promise<boolean>;
  /** 见 CronJobServiceDeps.onTimeoutRetriesExhausted（BUG-004 重试用尽通知）。 */
  private readonly onTimeoutRetriesExhausted?: (info: {
    jobId: string;
    attempts: number;
  }) => void;
  /** 见 CronJobServiceDeps.onInterruptedRunUnsurfaced（1109 重启后丢播报对账）。 */
  private readonly onInterruptedRunUnsurfaced?: (info: {
    jobId: string;
    lastRunAtMs: number;
  }) => void;
  /** 见 CronJobServiceDeps.onAutoFallbackEngaged（1116 Auto 兜底介入提示）。 */
  private readonly onAutoFallbackEngaged?: (info: {
    jobId: string;
    errorCount: number;
  }) => void;
  /** 见 CronJobServiceDeps.onAutoFallbackExhausted（1116 六连败自动关闭结论）。 */
  private readonly onAutoFallbackExhausted?: (info: {
    jobId: string;
    errorCount: number;
  }) => void;
  /** 见 CronJobServiceDeps.onAutoFallbackRestoreBlocked（1124 恢复受阻提示）。 */
  private readonly onAutoFallbackRestoreBlocked?: (info: {
    jobId: string;
    originalModel: string;
  }) => void;
  /** 见 CronJobServiceDeps.isModelAllowedByEngine（1124 恢复前预检）。 */
  private readonly isModelAllowedByEngine?: (modelRef: string) => boolean | null;
  /** 见 CronJobServiceDeps.onPinnedModelUnavailableRunBlocked（1125 发起前预检拦截）。 */
  private readonly onPinnedModelUnavailableRunBlocked?: (info: {
    jobId: string;
    model: string;
  }) => void;
  /** [2026-11-16] Auto 兜底动作（切 Auto / 恢复 / 六连败关闭）在途的 jobId 集合：
   *  动作本身是异步 cron.update，落库前下一轮 poll 可能又观察到同一个失败跳变 ——
   *  没有这道闸会重复发起（engaged 通知也会重复落）。动作结束（成功或失败）移除。 */
  private autoFallbackActionsInFlight: Set<string> = new Set();
  private pollingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastKnownStates: Map<string, string> = new Map();
  private lastKnownRunAtMs: Map<string, number> = new Map();
  private polling = false;
  private firstPollDone = false;
  /** jobId -> 限流重试账本（见 maybeScheduleRateLimitRetry）：上游限流没有换模型
   *  这条后路可走（TPM 是按模型的分钟窗口，同档候选往往一起被限），只能等窗口
   *  过去再跑 —— 每任务最多三次、每次隔 5 分钟，成功一次即清零。 */
  /** jobId -> 超时重试已用次数（BUG-004，见 maybeAutoRetryTimedOutRun）：失败一轮
   *  扣一次，最多 3 次；观察到该任务跑成一轮（lastStatus=success）就清零 —— 账记
   *  的是「连续失败」，不是任务终身额度。进程内存态，重启清零（同限流账本取舍）。 */
  private timeoutRetryAttempts: Map<string, number> = new Map();
  /** [2026-11-27] jobId -> 引擎重启打断的重跑已用次数（maybeScheduleInterrupted
   *  Rerun）：每 job 每进程最多 2 次（防引擎频繁重启下转圈）。进程内存态。 */
  private interruptedRerunAttempts: Map<string, number> = new Map();
  /** [2026-11-27] 正在等延迟触发重跑的 job（去重：同一失败跳变只登记一次）。 */
  private pendingInterruptedReruns: Set<string> = new Set();
  /** [2026-12-03] jobId → 上次因「执行员工已删除」停掉任务时，那一轮的运行时间
   *  （job.state.lastRunAtMs）。见 shouldDisableForDeletedAgent：只凭 lastError 的文字
   *  判断会误停 —— 引擎重新开启任务时只清连败计数、不清 lastError。进程内存态。 */
  private deletedAgentDisabledRunAtMs: Map<string, number> = new Map();
  /** Synchronous jobId -> name cache, populated during polling. */
  private jobNameCache: Map<string, string> = new Map();
  /** Synchronous jobId → 任务钉住的模型（payload.model）。空串表示这个 job 没钉
   *  模型（跑 agent 默认）。
   *
   *  为什么要缓存一份：定时任务会话的 assistant 消息标签在 turn 起飞时就要定下来
   *  （openclawRuntimeAdapter 的 ensureActiveTurn），那条路径是**同步**的，拿不到
   *  `await getJob()`。而标签该显示的就是「这一轮引擎实际跑的模型」= payload.model
   *  —— 任务模型（payload.model）改写走的也正是它。此前标签 seed 取的是「会话
   *  modelOverride || agent 默认模型」，与 cron 轮无关，于是消息末尾先显示 agent
   *  默认模型、再被 cron-history-reconcile 用引擎真值改写，同一轮两个名字（1112
   *  钉钉私聊报障：结尾 kimi-k3.1-pro、结构 qwen3.6-plus）。 */
  private jobModelCache: Map<string, string> = new Map();
  /** Synchronous jobId → delivery routing cache, populated during polling.
   *  Used by channel session sync to decide whether a cron run needs a local
   *  "[定时]" session or delivers into an IM conversation instead. */
  private jobDeliveryCache: Map<string, ScheduledTaskJobDelivery> = new Map();
  /** Job IDs currently running (non-null `runningAtMs`), updated during polling. */
  private runningJobIds: Set<string> = new Set();
  /** Keep the fast poll cadence until this timestamp (set by manual runs). */
  private fastPollUntilMs = 0;

  private static readonly POLL_INTERVAL_MS = 15_000;
  /** Faster cadence while a job is running so status changes land quickly. */
  private static readonly ACTIVE_POLL_INTERVAL_MS = 3_000;
  /** Fast-poll window after a manual trigger, covering the gap before the
   *  gateway reports the job as running. */
  private static readonly MANUAL_RUN_BOOST_MS = 30_000;
  /** 限流轮的自动重试间隔（2026-10-10 用户拍板：**5 分钟一次**）。TPM 是每分钟
   *  窗口，等待本身就是这套兜底的要点 —— 立刻重驱必然撞回同一堵墙。 */
  /** 限流轮的自动重试次数上限（用户拍板：**三次**）。用尽就交回正常的调度周期，
   *  不再无限打转 —— 三次都撞墙说明不是瞬时抖动，等下去也不会有结果。 */
  /** 超时轮的自动重试次数上限（BUG-004，2026-11-03 用户拍板：**三次**，与限流
   *  同口径）。用尽即停：不再重跑，任务状态保持 error、真实报错留在运行历史，
   *  由 onTimeoutRetriesExhausted 往会话补一条「已自动重试 3 次仍未成功」的说明。 */
  private static readonly TIMEOUT_RETRY_MAX_ATTEMPTS = 3;
  /** [2026-11-16] Auto 兜底介入阈值（用户拍板：失败 1-2-3 用原模型跑，第 4 轮起
   *  Auto）。连续失败计数直接用引擎 job.state.consecutiveErrors（失败 +1、成功
   *  归零、跨重启持久），App 侧不另立账本。 */
  private static readonly AUTO_FALLBACK_ERROR_THRESHOLD = 3;
  /** [2026-11-16] Auto 兜底也没救回来的阈值：6 连败（3 次原模型 + 3 次 Auto）→
   *  任务开关拨到关闭（enabled=false，任务本体/配置/历史保留，用户可手动重开）。 */
  private static readonly AUTO_FALLBACK_MAX_CONSECUTIVE_ERRORS = 6;
  /** [2026-11-27] 引擎重启打断的重跑上限（每 job 每进程）：防「引擎频繁重启 +
   *  重跑又被打断」的循环。 */
  private static readonly INTERRUPTED_RERUN_MAX_ATTEMPTS = 2;
  /** [2026-11-27] 引擎重启打断的重跑延迟：观察到失败时 cron.list 已通，但引擎
   *  startup 尾段还差几秒 —— 留个窗口再跑（runJob 内部还会等 ensureGatewayReady）。 */
  private static readonly INTERRUPTED_RERUN_DELAY_MS = 10_000;

  constructor(deps: CronJobServiceDeps) {
    this.getGatewayClient = deps.getGatewayClient;
    this.ensureGatewayReady = deps.ensureGatewayReady;
    this.appDataName = deps.appDataName?.trim() || ProductProfileNames.prod.data;
    this.getLedgerDb = deps.getLedgerDb ?? (() => null);
    this.onRateLimitRetriesExhausted = deps.onRateLimitRetriesExhausted;
    this.onRunTimeoutFailure = deps.onRunTimeoutFailure;
    this.onTimeoutRetriesExhausted = deps.onTimeoutRetriesExhausted;
    this.onInterruptedRunUnsurfaced = deps.onInterruptedRunUnsurfaced;
    this.onAutoFallbackEngaged = deps.onAutoFallbackEngaged;
    this.onAutoFallbackExhausted = deps.onAutoFallbackExhausted;
    this.onAutoFallbackRestoreBlocked = deps.onAutoFallbackRestoreBlocked;
    this.isModelAllowedByEngine = deps.isModelAllowedByEngine;
    this.onPinnedModelUnavailableRunBlocked = deps.onPinnedModelUnavailableRunBlocked;
    this.getSessionModelForRun = deps.getSessionModelForRun;
    this.getCronEmptyRunSupersededRunIds = deps.getCronEmptyRunSupersededRunIds;
    this.taskSnapshot = deps.taskSnapshot;
  }

  /**
   * Look up a job name synchronously from the polling cache.
   * Returns the job name if known, or null if the cache hasn't been populated yet.
   */
  /**
   * [S11] cron 诊断埋点：复用 gatewayConnectionDiagnostics 的 JSONL 轮转设施。
   * 埋点失败绝不影响主流程（try/catch 全包）；每类事件节流 1/分钟，防轮询
   * 空转/连续失败刷爆日志（P-33「静默空转」从此有痕迹）。
   */
  private cronDiagnosticsThrottle: Map<string, number> = new Map();
  private recordCronDiagnostics(type: string, payload: Record<string, unknown> = {}): void {
    try {
      const now = Date.now();
      const last = this.cronDiagnosticsThrottle.get(type) ?? 0;
      if (now - last < 60_000) return;
      this.cronDiagnosticsThrottle.set(type, now);
      recordGatewayConnectionEvent(`cron_${type}`, payload);
    } catch {
      // 诊断是锦上添花，任何失败都吞掉。
    }
  }

  getJobNameSync(jobId: string): string | null {
    return this.jobNameCache.get(jobId) ?? null;
  }

  /**
   * 同步读一个 job 钉住的模型（payload.model）。没钉模型（或缓存还没填）返回
   * null。给 openclawRuntimeAdapter 的 turn 起飞路径用 —— 那条路径同步，见
   * `jobModelCache` 字段注释。
   */
  getJobModelSync(jobId: string): string | null {
    return this.jobModelCache.get(jobId) ?? null;
  }

  /**
   * Look up a job's delivery routing synchronously from the polling cache.
   * Returns null if the cache hasn't been populated yet.
   */
  getJobDeliverySync(jobId: string): ScheduledTaskJobDelivery | null {
    return this.jobDeliveryCache.get(jobId) ?? null;
  }

  /**
   * 刷新 jobId → 钉住模型的同步缓存（见 `jobModelCache` 字段注释）。
   * systemEvent 型 job 与「没钉模型」的 agentTurn 一样落空串 —— 两者都表示
   * 「这一轮跑 agent 默认模型」，适配器据此回落到 agent 默认。
   */
  private cacheJobModel(jobId: string, payload: { kind?: string; model?: string } | null | undefined): void {
    const model = payload?.kind === 'agentTurn' ? (payload.model ?? '').trim() : '';
    if (model) {
      this.jobModelCache.set(jobId, model);
    } else {
      this.jobModelCache.delete(jobId);
    }
  }

  private cacheJobDelivery(
    jobId: string,
    delivery?: { mode: DeliveryModeType; channel?: string; to?: string; accountId?: string } | null,
  ): void {
    this.jobDeliveryCache.set(jobId, {
      mode: delivery?.mode ?? DeliveryMode.None,
      ...(delivery?.channel ? { channel: delivery.channel } : {}),
      ...(delivery?.to ? { to: delivery.to } : {}),
      ...(delivery?.accountId ? { accountId: delivery.accountId } : {}),
    });
  }

  hasRunningJobs(): boolean {
    return this.runningJobIds.size > 0;
  }

  private async client(): Promise<GatewayClientLike> {
    let client = this.getGatewayClient();
    if (!client) {
      await this.ensureGatewayReady();
      client = this.getGatewayClient();
    }
    if (!client) {
      throw new Error('OpenClaw gateway client is unavailable for cron operations.');
    }
    return client;
  }

  private async listGatewayJobs(params: Record<string, unknown> = {}): Promise<GatewayJob[]> {
    const client = await this.client();
    // 200 是 cron.list 的 schema 上限（`limit: Integer({ minimum: 1, maximum: 200 })`），
    // 正好卡满、不能再往上加 —— 超限会被判非法参数整条请求被拒。代价是任务总数超过
    // 200 时这里只会拿到前 200 条（轮询路径 pollOnce 里的同名调用同理），
    // 真要支持更多需要像 run history 那样自己分页。
    const result = await client.request<{ jobs?: GatewayJob[] }>('cron.list', {
      includeDeliveryPreviews: false,
      includeDisabled: true,
      limit: 200,
      ...params,
    });
    const jobs = Array.isArray(result.jobs) ? result.jobs : [];
    await this.repairGatewayJobs(jobs, client);
    await this.repairNoneModeDeliveryResidue(jobs, client);
    return jobs;
  }

  /**
   * Self-heal legacy jobs saved as mode='none' while their gateway delivery
   * still carries a channel/to residue (jobs edited before the null-clearing
   * patch existed — the gateway keeps unmentioned fields on merge). The engine
   * treats such a job as "none mode WITH an explicit target" and attempts
   * delivery on every run, so a disconnected channel turns the task into a
   * permanent "Channel is required" failure even though the UI shows "no
   * notification". Idempotent: once cleared, the residue is gone and the
   * patch is no longer sent.
   */
  private async repairNoneModeDeliveryResidue(
    jobs: GatewayJob[],
    client: GatewayClientLike,
  ): Promise<void> {
    for (const job of jobs) {
      const delivery = job.delivery;
      if (delivery?.mode !== DeliveryMode.None) continue;
      const hasResidue =
        Boolean(delivery.channel) ||
        Boolean(delivery.to) ||
        delivery.threadId != null ||
        Boolean(delivery.accountId);
      if (!hasResidue) continue;
      const deliveryPatch: GatewayDelivery = {
        mode: DeliveryMode.None,
        channel: null,
        to: null,
        threadId: null,
        accountId: null,
      };
      const patch = { delivery: deliveryPatch };
      try {
        await client.request('cron.update', { id: job.id, patch });
        job.delivery = { mode: DeliveryMode.None };
        console.log(
          '[CronJobService] cleared legacy delivery residue on none-mode job:',
          job.id,
        );
      } catch (error) {
        console.warn(
          '[CronJobService] failed to clear delivery residue on none-mode job:',
          job.id,
          error,
        );
      }
    }
  }

  private async repairGatewayJobs(
    jobs: GatewayJob[],
    client: GatewayClientLike,
  ): Promise<void> {
    for (const job of jobs) {
      const patch = buildGatewayJobRepairPatch(job, this.appDataName);
      if (!patch) continue;
      try {
        await client.request('cron.update', { id: job.id, patch });
        if (patch.payload) job.payload = patch.payload;
        if (patch.sessionTarget) job.sessionTarget = patch.sessionTarget;
        // delivery patch 按字段合并：把盖上的 bestEffort 并回内存对象，
        // 否则同一次 list 之后的映射仍读到 undefined（引擎侧已生效，只是本地视图滞后）。
        if (patch.delivery && job.delivery) {
          job.delivery = { ...job.delivery, ...patch.delivery };
        }
        console.log('[CronJobService] repaired scheduled task gateway fields:', job.id);
      } catch (error) {
        console.warn('[CronJobService] failed to repair scheduled task gateway fields:', job.id, error);
      }
    }
  }

  /**
   * 写引擎之前，把这次更新合并后的 sessionTarget 拉回合法组合（见
   * sessionTargetPolicy）。
   *
   * 每次都查一次存量任务是必要的代价：cron.update 校验的是**合并后的完整任务**，
   * 所以「任务停在 main、这次只改 payload」这种更新同样会撞
   * `main cron jobs require payload.kind="systemEvent" or "script"` —— 用户在编辑页
   * 改模型就是这么失败的。只在 patch 里带了 sessionTarget 时才查，正好漏掉这一类。
   *
   * 传进 patch 的 sessionTarget 以调用方给的为准；调用方没给时用存量任务的，
   * payload 同理 —— 但要按「合并后」的样子判断，而不是只看 patch 里有什么。
   */
  private async normalizeJobSessionTarget(
    id: string,
    input: Partial<ScheduledTaskInput>,
    patch: Record<string, unknown>,
  ): Promise<void> {
    const current = await this.getJobRaw(id);
    const mergedTarget = (input.sessionTarget ?? current?.sessionTarget ?? undefined) as
      | SessionTargetType
      | undefined;
    const mergedPayload = input.payload ?? current?.payload;
    const fix = resolveCronSessionTargetFix({
      sessionTarget: mergedTarget,
      payload: mergedPayload,
    });
    if (!fix || fix === mergedTarget) return;
    patch.sessionTarget = fix;
  }

  async addJob(input: ScheduledTaskInput): Promise<ScheduledTask> {
    const client = await this.client();
    // forCreate: cron.add's schema rejects null routing fields (unlike the
    // patch semantics of cron.update, which uses null to clear residue).
    const gatewayDelivery = toGatewayDelivery(input.delivery, { forCreate: true });
    // 建任务时就落成合法组合（见 sessionTargetPolicy）：agentTurn 落 isolated、
    // systemEvent 落 main。表单给的目标本来就该是这个，这里兜一道，免得非法组合被
    // 存进引擎 —— 存进去之后每一轮 cron.update 都会连带被拒，用户改什么都保存失败。
    const sessionTarget =
      resolveCronSessionTargetFix({ sessionTarget: input.sessionTarget, payload: input.payload })
      ?? input.sessionTarget;
    const job = await client.request<GatewayJob>('cron.add', {
      name: input.name,
      description: input.description || undefined,
      enabled: input.enabled,
      schedule: toGatewaySchedule(input.schedule),
      sessionTarget,
      wakeMode: input.wakeMode,
      payload: toGatewayPayload(input.payload, this.appDataName),
      ...(gatewayDelivery ? { delivery: gatewayDelivery } : {}),
      ...(input.agentId?.trim() ? { agentId: input.agentId.trim() } : {}),
      ...(input.sessionKey?.trim() ? { sessionKey: input.sessionKey.trim() } : {}),
      // [S3/P-16] 声明式收敛身份：引擎按 declarationKey 匹配已有 job 去重
      //（ops-mutations.ts:332——同 key 的 add 走 update 路径不新建）
      ...(input.declarationKey?.trim()
        ? { declarationKey: input.declarationKey.trim() }
        : {}),
    });
    const mapped = mapGatewayJob(job);
    this.jobNameCache.set(mapped.id, resolveTaskDisplayName(mapped));
    this.cacheJobDelivery(mapped.id, mapped.delivery);
    this.cacheJobModel(mapped.id, mapped.payload);
    return mapped;
  }

  async updateJob(id: string, input: Partial<ScheduledTaskInput>): Promise<ScheduledTask> {
    const client = await this.client();
    const patch: Record<string, unknown> = {};

    if (input.name !== undefined) {
      patch.name = input.name;
      // [2026-11-18] 展示名同步：展示侧一律 displayName 优先（resolveTaskDisplayName），
      // 而表单「标题」只写 name——用户改多少次标题，列表/详情/左侧会话标题都钉死
      // 旧 displayName（现场：标题改了，卡片仍显「PMO 归档（工作日 17:30）」）。
      // 引擎 cron.update 支持 patch displayName（jobs.ts:320 normalize 可设可清），
      // 这里跟着 name 一起写新标题。name 身份语义不变（路由前缀照旧跟 name 走）。
      //
      // 长度闸：引擎对 displayName 有 200 字符硬上限（jobs.ts:52
      // CRON_DECLARATIVE_LABEL_MAX_LENGTH，超了直接抛错），而 name 没有任何
      // 长度限制。标题超长时跳过同步（保持旧展示名）而不是让整次保存失败——
      // 改名本身不该因为展示层约束被拒。
      if (input.name.trim().length <= CRON_DISPLAY_NAME_MAX_LENGTH) {
        patch.displayName = input.name;
      }
    }
    // [2026-11-18] 显式移除触发条件脚本：详情页「移除触发条件」按钮的唯一来路。
    // 引擎 patch 语义「trigger in patch + null = 删除」（jobs.ts:350-352）。
    // 不挂在表单保存上：表单不拥有的字段沿用原值（1112 原则）。
    if (input.clearTriggerScript) patch.trigger = null;
    if (input.description !== undefined) {
      patch.description = input.description || undefined;
    }
    if (input.enabled !== undefined) patch.enabled = input.enabled;
    if (input.schedule !== undefined) patch.schedule = toGatewaySchedule(input.schedule);
    if (input.sessionTarget !== undefined) patch.sessionTarget = input.sessionTarget;
    if (input.wakeMode !== undefined) patch.wakeMode = input.wakeMode;
    if (input.payload !== undefined) patch.payload = toGatewayPayload(input.payload, this.appDataName);
    if (input.delivery !== undefined)
      patch.delivery = toGatewayDelivery(input.delivery) ?? { mode: DeliveryMode.None };
    if (input.agentId !== undefined) patch.agentId = input.agentId?.trim() || null;
    if (input.sessionKey !== undefined) patch.sessionKey = input.sessionKey?.trim() || null;

    // [2026-11-16] 引擎 state patch 通道（cron.update 的 patch.state）：只服务
    // Auto 兜底的内部动作（恢复原模型时把 nextRunAtMs 钉在引擎成功结算的自然
    // 槽上，防过期退避槽被 armTimer 立即消费，见 restoreAutoFallbackModel 的
    // 注释）。引擎侧只剥 scheduleActivatedAtMs/autoDisabled/streamSourceIdentity
    // 三个调度器专属字段，nextRunAtMs 可写（schema 要求非负整数，调用方负责）。
    // 有意不进 ScheduledTaskInput 的公开类型：这不是用户可配的东西。
    const statePatch = (input as { state?: { nextRunAtMs?: number } }).state;
    if (statePatch !== undefined) {
      const nextRunAtMs = statePatch.nextRunAtMs;
      if (typeof nextRunAtMs === 'number' && Number.isFinite(nextRunAtMs) && nextRunAtMs >= 0) {
        patch.state = { nextRunAtMs: Math.floor(nextRunAtMs) };
      }
    }

    // [2026-11-16] 用户在 Auto 兜底期间显式改了模型（表单里选了非空模型）=
    // 用户接管：清台账，显示/恢复都以新选的模型为准。内部动作（切 Auto 发
    // model:''、恢复发原模型）不进这条——它们要么 model 为空（不清，见判据），
    // 要么发出后本方法自己就是动作的一部分（恢复时台账由 restoreAutoFallbackModel
    // 清）。判据只认「input 显式带非空 model」，别把内部 patch 误伤。
    if (input.payload?.kind === PayloadKind.AgentTurn && (input.payload.model ?? '').trim()) {
      const db = this.ledgerDbOrNull();
      if (db) {
        try {
          clearAutoFallbackLedger(db, id);
        } catch (error) {
          console.warn(`[CronJobService] failed to clear auto-fallback ledger for job ${id}:`, error);
        }
      }
    }

    await this.normalizeJobSessionTarget(id, input, patch);
    const job = await client.request<GatewayJob>('cron.update', { id, patch });
    const mapped = this.attachAutoFallback(mapGatewayJob(job));
    this.jobNameCache.set(mapped.id, resolveTaskDisplayName(mapped));
    this.cacheJobDelivery(mapped.id, mapped.delivery);
    // 任务模型（payload.model）的改写就是走这条路，缓存必须跟着走，否则下一轮
    // turn 起飞时 seed 的还是旧模型。
    this.cacheJobModel(mapped.id, mapped.payload);
    return mapped;
  }

  async removeJob(id: string): Promise<void> {
    const client = await this.client();
    await client.request('cron.remove', { id });
    this.lastKnownStates.delete(id);
    this.lastKnownRunAtMs.delete(id);
    this.jobNameCache.delete(id);
    this.jobDeliveryCache.delete(id);
    this.jobModelCache.delete(id);
    // [2026-11-16] 删任务顺手清 Auto 兜底台账/在途标记：jobId 不复用，纯卫生。
    this.autoFallbackActionsInFlight.delete(id);
    const db = this.ledgerDbOrNull();
    if (db) {
      try {
        clearAutoFallbackLedger(db, id);
      } catch {
        // 台账是显示补丁，清不掉不值得炸 removeJob。
      }
    }
  }

  async listJobs(): Promise<ScheduledTask[]> {
    const jobs = await this.listGatewayJobs();
    const tasks = jobs.filter(job => !isInternalScheduledTaskJob(job)).map(mapGatewayJob)
      .map(task => this.attachAutoFallback(task));
    this.saveTaskSnapshot(tasks);
    return tasks;
  }

  /**
   * 引擎还没就绪时能拿到的列表：上一次成功读到的那份（见 ScheduledTaskSnapshotStore）。
   * 读不到就返回空数组，调用方据此走「服务正在启动」那一支。
   */
  listJobsSnapshot(): ScheduledTask[] {
    const snapshot = this.taskSnapshot;
    if (!snapshot) return [];
    try {
      const tasks = snapshot.load() ?? [];
      // `runningAtMs` 是「这一轮正在飞」的瞬时标记，只对写下它的那个进程成立。
      // 这份快照是引擎冷启动窗口里回给渲染层的**静态残影**（handlers 的 ready:false
      // 分支）：原样带上它，详情页会拿它当计时起点现算「已运行 {duration}」，从快照
      // 落库那一刻一路往上滚（2026-11-13 报障：引擎启动后显示「已运行 5m7s」，而那
      // 一轮 22 秒前就跑完了）。只剥出参、不动存储：快照其余字段（上次运行时刻、
      // 结论、下次运行）是如实的静态记录，保留给「引擎没起来也别让数据凭空消失」。
      return tasks.map((task): ScheduledTask => ({
        ...task,
        state: { ...task.state, runningAtMs: null },
      }));
    } catch (error) {
      console.warn('[CronJobService] failed to read the task list snapshot:', error);
      return [];
    }
  }

  /**
   * 快照只有一份，不按账号分桶 —— 与列表本身同一口径。
   */
  private saveTaskSnapshot(tasks: ScheduledTask[]): void {
    const snapshot = this.taskSnapshot;
    if (!snapshot) return;
    try {
      const serialized = JSON.stringify(tasks);
      // 轮询每 15s 会让渲染层回读一次列表，内容没变就别反复写库（也免得 kv 的
      // change 事件空转）。
      if (this.lastTaskSnapshot === serialized) {
        return;
      }
      snapshot.save(tasks);
      this.lastTaskSnapshot = serialized;
    } catch (error) {
      console.warn('[CronJobService] failed to persist the task list snapshot:', error);
    }
  }

  async getJob(id: string): Promise<ScheduledTask | null> {
    const raw = await this.getJobRaw(id);
    if (raw && isInternalScheduledTaskJob(raw)) return null;
    return raw ? this.attachAutoFallback(mapGatewayJob(raw)) : null;
  }

  private async getJobRaw(id: string): Promise<GatewayJob | null> {
    try {
      const jobs = await this.listGatewayJobs({
        query: id,
        limit: 20,
      });
      return jobs.find(job => job.id === id) ?? null;
    } catch {
      // [P-27/P-33 关联] 读失败被吞成 null（下游误判「任务不存在」/投递失败降级）——
      // 至少留下诊断痕迹，此前这条路径静默。
      this.recordCronDiagnostics('get_swallowed', { id });
      return null;
    }
  }

  async toggleJob(id: string, enabled: boolean): Promise<ScheduledTask> {
    const client = await this.client();
    const job = await client.request<GatewayJob>('cron.update', { id, patch: { enabled } });
    // [2026-11-16] 用户手动重开六连败被自动关闭的任务：引擎 patch.enabled=true
    // 会清零 consecutiveErrors / 删 autoDisabled，重开 = 原模型从 1 重新数。
    // 但若关闭时台账没清干净（极端：禁用动作的 cron.update 成功而清台账失败），
    // 显示回填会把已恢复的原模型再盖一层同值 —— attachAutoFallback 只在
    // payload.model 为空时回填，禁用时模型已恢复非空，天然幂等。
    return this.attachAutoFallback(mapGatewayJob(job));
  }

  /**
   * [S1/P-01] 停止运行中的定时任务轮次——调引擎 tasks.cancel 原语。
   *
   * 引擎侧（task-registry-cancel.ts:101）：对 runtime=cron 的 task 走
   * cancelActiveCronTaskRun（abort 在跑轮次）。找不到 task 或无可取消句柄
   * 时 found/cancelled 如实返回，不虚报成功。
   *
   * 取消-重跑循环防护：停止后清除该 job 的 App 侧在途恢复簿记（限流账本/
   * 模型冷却条目——停止是用户意图，重试钩子不得立刻补跑）。
   */
  async stopRun(id: string): Promise<{ found: boolean; cancelled: boolean; reason?: string }> {
    const client = await this.client();
    // 引擎 tasks.cancel 的 task_id 是 task ledger 行 ID（形如
    // cron:jobId:startedAt:receiptId），不是 jobId。当前 job 的活跃 run
    // 行需要从 task_runs 查——但 App 侧没有直接查活跃行的 RPC。
    // 简化方案：用 cron.runs 取最近一条 running 状态的行（runningAtMs 匹配）。
    // 如果引擎支持按 jobId 取消（未来 cron.stop RPC），这里替换。
    const job = await this.getJobRaw(id);
    if (!job) return { found: false, cancelled: false, reason: 'Task not found' };
    if (!job.state.runningAtMs) {
      return { found: true, cancelled: false, reason: 'Task is not running' };
    }
    // 尝试用 tasks.cancel：taskId 形如 cron:jobId:ts:receiptId
    // 引擎侧 getTaskById 需要 ledger 行 ID——这里用 cron.runs 的行 ID
    const runs = await this.listRuns(id, 1, 0);
    const runningRun = runs.find(run => run.status === 'running');
    if (!runningRun) {
      return { found: true, cancelled: false, reason: 'No active run found' };
    }
    // running run 的 id 形如 jobId-ts（App 合成）——但 tasks.cancel 需要引擎
    // ledger 行 ID。用 cron.list 的 jobId 查活跃 task 行（未来引擎暴露专用
    // cron.stop 时替换）。
    // 当前方案：通过引擎的 task ledger 行 ID 查找
    const result = await client.request<{
      found?: boolean;
      cancelled?: boolean;
      reason?: string;
    }>('tasks.cancel', {
      taskId: runningRun.id,
      reason: 'Cancelled by user (scheduled task stop)',
    });
    // 取消成功后清除 App 侧在途恢复簿记
    if (result?.cancelled) {
      this.timeoutRetryAttempts.delete(id);
    }
    return {
      found: result?.found ?? false,
      cancelled: result?.cancelled ?? false,
      reason: result?.reason,
    };
  }

  async runJob(id: string): Promise<boolean> {
    // [2026-11-24] 手动执行/重试入口的 Auto 兜底前置（问题二治标半）：poll 侧的
    // maybeEngageAutoFallback 挂在 15s 轮询的「状态跳变」观察上，用户在第 3 次
    // 失败后十几秒内点重试（对话错误条/立即运行），cron.run 抢在切换落地前发出
    // —— 第 4 轮仍钉着必败的原模型（现场 job 5ae2d03a：13:48:38 重试 67ms 秒拒，
    // 切换 13:48:55 才发生）。这里在发 cron.run 之前先按引擎当前 consecutiveErrors
    // 判一次：已达阈值且仍钉着模型 → 先把 payload.model 清空再跑。失败不拦跑
    //（预检异常/在途冲突时行为退回旧行为，兜底交给 poll）。
    await this.maybeEngageAutoFallbackBeforeManualRun(id);
    // [2026-11-25] 发起前预检（口径：以后端模型列表为准）：任务钉的模型确定已
    // 不在服务端目录 → 这轮不发给引擎，直接抛错（三个调用方——手动运行 IPC、
    // 超时重试、空产出补跑——都有 catch：手动运行把它展示给用户，无人值守路径
    // 记 warn 不影响主流程），并经钩子往任务会话落一条「模型已不可用」提示条。
    // 注意顺序在 maybeEngageAutoFallbackBeforeManualRun 之后：已达失败阈值的任务
    // 先被切到 Auto（payload.model 清空），Auto 兜底轮不该被本闸拦下。
    // 判定只拦「确定不在」（=== false）；目录未加载/手选专用模型/ref 为空一律放行。
    await this.rejectRunForUnavailablePinnedModel(id);
    const client = await this.client();
    const result = await client.request<{
      ok?: boolean;
      enqueued?: boolean;
      queuedBehindActiveRun?: boolean;
    }>('cron.run', { id });
    // The gateway enqueues the run and returns immediately. Poll right away
    // and keep a fast cadence briefly so renderers see the running state and
    // the finished run without waiting for the regular poll interval.
    this.fastPollUntilMs = Date.now() + CronJobService.MANUAL_RUN_BOOST_MS;
    void this.pollOnce().finally(() => this.scheduleNextPoll());
    // 2026-11-19 产品第 3 条：同一任务在飞轮未结束时，这次执行排队等它结束
    //（引擎不再直接拒绝）。把标记带回渲染层，对话/列表据此显示排队提示。
    return result?.queuedBehindActiveRun === true;
  }

  /**
   * 任务 payload 被系统自己改写之后（模型兜底换模型），让渲染层重新拉一次任务
   * 列表 —— 状态轮询只带 state/run，改不动任务本身，不通知的话任务详情和列表
   * 还显示那个已经不可用的旧模型，用户看不出兜底发生过。
   */
  refreshRenderers(): void {
    this.emitFullRefresh();
  }

  /**
   * BUG-007（2026-11-03）：run entry 的 model 空时从本地会话消息回填。
   *
   * 只补「显示列缺模型」——不改引擎侧数据、不猜：probe 缺席、run 还在跑、没有
   * sessionId、窗口不合法、查询抛错，一律原样返回。窗口取 [startedAt-1s,
   * finishedAt+5s]，见 RUN_MODEL_WINDOW_LAG_MS 的注释。
   */
  private backfillRunModelFromSession<T extends ScheduledTaskRun>(run: T): T {
    if (run.model) return run;
    if (!this.getSessionModelForRun) return run;
    if (run.status === TaskStatus.Running || !run.sessionId || !run.finishedAt) return run;
    const startedAtMs = Date.parse(run.startedAt);
    const finishedAtMs = Date.parse(run.finishedAt);
    if (!Number.isFinite(startedAtMs) || !Number.isFinite(finishedAtMs)) return run;
    if (finishedAtMs < startedAtMs) return run;
    try {
      const model = this.getSessionModelForRun({
        sessionId: run.sessionId,
        startedAtMs: startedAtMs - RUN_MODEL_WINDOW_LEAD_MS,
        finishedAtMs: finishedAtMs + RUN_MODEL_WINDOW_LAG_MS,
      });
      if (typeof model === 'string' && model.trim()) return { ...run, model };
      return run;
    } catch {
      // 显示层补齐不配有失败路径：probe 抛错就当没这个口子。
      return run;
    }
  }

  /**
   * [2026-11-16] 该 runId 是否是「空产出补跑已接管的主轮」（adapter 的
   * cronEmptyRunSupersededRunIds）。probe 缺席/抛错 = 不过滤。
   */
  private isSupersededEmptyRun(runId: string): boolean {
    try {
      const probe = this.getCronEmptyRunSupersededRunIds?.();
      return probe ? probe.has(runId) : false;
    } catch {
      return false;
    }
  }

  async listRuns(
    jobId: string,
    limit = 20,
    offset = 0,
    filter?: RunFilter,
  ): Promise<ScheduledTaskRun[]> {
    const job = await this.getJobRaw(jobId);
    if (job && isInternalScheduledTaskJob(job)) return [];

    const client = await this.client();
    const visibleLimit = normalizeRunPageNumber(limit);
    const visibleOffset = normalizeRunPageNumber(offset);
    if (visibleLimit === 0) return [];

    const targetCount = visibleOffset + visibleLimit;
    const visibleRuns: ScheduledTaskRun[] = [];
    // 运行中的合成行**不先入列**（见下面 while 之后的合并块）：它是「引擎还没为
    // 这一轮落行」时的补位，引擎落了行就必须让位。
    const runningRun = job ? mapRunningJobToRun(job) : null;

    let rawOffset = 0;
    const pageSize = getGatewayRunPageSize(targetCount);
    logGatewayRunPageClamp('job', targetCount, visibleOffset, pageSize);

    // 引擎侧已回填的 runId（判重用）：本地台账的合成行只在引擎**没有**对应行时
    // 并入 —— 事件迟到但进程没死的那种丢终态，引擎后来补写了 cron.runs，此时
    // 顺手清掉台账行，双记一条也不留。
    const gatewayRunIds = new Set<string>();
    // [2026-11-11 1111 现场 job 69e0512b] 台账行的 runId 常为 null（被重启打断
    // 的轮等不到 runKey 回灌，key 落成 `ts-<startedAtMs>`），只比 runId 恒不命中，
    // 于是引擎 startup repair 补的 task_runs 行与台账行同时列出、时间戳与文案
    // 完全一致 —— 用户看到的就是「运行历史 2 条记录」。runId 缺席时改按起跑
    // 毫秒比对：引擎行 startedAt 取 runAtMs ?? ts，与台账 startedAtMs 同源
    // （都是 job.state.lastRunAtMs），精确相等。
    const gatewayRunStartKeys = new Set<string>();

    while (visibleRuns.length < targetCount) {
      const requestLimit = getGatewayRunRequestLimit(pageSize, targetCount - visibleRuns.length);
      const result = await client.request<{ entries?: GatewayRunLogEntry[] }>('cron.runs', {
        scope: 'job',
        id: jobId,
        limit: requestLimit,
        offset: rawOffset,
        sortDir: 'desc',
      });
      const entries = Array.isArray(result.entries) ? result.entries : [];
      if (entries.length === 0) break;

      for (const entry of entries) {
        if (typeof entry.runId === 'string' && entry.runId.trim()) {
          gatewayRunIds.add(entry.runId.trim());
        }
        // 引擎行的起跑时刻（与 mapGatewayRun 的 tsMs 同款口径），台账行靠它兜底判重。
        gatewayRunStartKeys.add(
          gatewayRunStartKey(entry.jobId, safeFiniteNumber(entry.runAtMs ?? entry.ts, -1)),
        );
        const run = this.backfillRunModelFromSession(mapGatewayRun(entry, job?.delivery));
        // [2026-11-16] 空产出补跑已接管的主轮不进列表：补跑轮才是这轮任务的交付
        // 行，主轮那条「已完成但零产出」点开只有「已完成·啥都没有」。
        if (entry.runId && this.isSupersededEmptyRun(entry.runId)) continue;
        if (!matchesRunFilter(run, filter)) continue;
        visibleRuns.push(run);
        if (visibleRuns.length >= targetCount) break;
      }

      rawOffset += entries.length;
      if (entries.length < requestLimit) break;
    }

    // 「运行中」合成行：引擎 run 行还没落（这一轮刚开始）时的补位。**最后并入并
    // 判重** —— 2026-11-12 测试反馈「10:16:03 有两条、重跑那条不在最上面」：列表
    // 请求（10:16:05.328）早于引擎 finished 事件（10:16:05.601）273ms，拿到的
    // job.state.runningAtMs 还是陈旧的；而引擎随后为同一轮补写了 task_runs 行
    // （runAtMs 与 runningAtMs 同源，毫秒相等）。先入列的做法让两条并存、同毫秒
    // 稳定排序把合成行压在真行后面。改成：引擎侧已有同起跑时刻的行 → 合成行让位。
    try {
      const db = this.getLedgerDb();
      if (db) {
        for (const entry of listDroppedRuns(db, jobId)) {
          if (isLedgerRunAlreadyInGateway(entry, gatewayRunIds, gatewayRunStartKeys)) {
            clearDroppedRun(db, entry);
            continue;
          }
          const run = mapDroppedRunToRun(entry);
          if (!matchesRunFilter(run, filter)) continue;
          visibleRuns.push(run);
        }
      }
    } catch (error) {
      // 台账是显示层补丁，读失败只丢补丁不丢主列表。
      console.warn('[CronJobService] failed to merge dropped-run ledger entries:', jobId, error);
    }

    if (runningRun) {
      // 合成行的起跑毫秒就是 `job.state.runningAtMs`（`mapRunningJobToRun` 直接拿它
      // 生成 `startedAt`），这里从 `startedAt` 反解，与 `gatewayRunStartKeys` 里
      // 引擎行的 `runAtMs ?? ts` 同口径。
      const runningStartMs = safeFiniteNumber(Date.parse(runningRun.startedAt), -1);
      if (
        matchesRunFilter(runningRun, filter)
        && !gatewayRunStartKeys.has(gatewayRunStartKey(jobId, runningStartMs))
      ) {
        visibleRuns.push(runningRun);
      }
    }

    return sortRunsByStartedAtDesc(visibleRuns).slice(visibleOffset, visibleOffset + visibleLimit);
  }

  async countRuns(jobId: string): Promise<number> {
    const job = await this.getJobRaw(jobId);
    if (job && isInternalScheduledTaskJob(job)) return 0;

    const client = await this.client();
    // 「照杀但补记录」：本地台账的丢终态行也计入总数（listRuns 会把它们并进
    // 列表），翻页计数才对得上。极端情况下引擎后来补写、listRuns 顺手清了台账，
    // total 短暂偏大一条 —— 下一轮轮询自愈，可接受。
    let droppedEntries: DroppedRunLedgerEntry[] = [];
    let db: import('better-sqlite3').Database | null = null;
    try {
      db = this.getLedgerDb();
      if (db) droppedEntries = listDroppedRuns(db, jobId);
    } catch {
      // 计数是显示层补丁，失败按 0 算。
    }

    // limit 不能传 0：cron.runs 的 schema 是
    // `limit: Type.Integer({ minimum: 1, maximum: 200 })`，0 越界会被
    // assertValidParams 判非法参数直接拒绝（我们要的只是返回里的 total，
    // 引擎侧对 limit 也是 clamp 到 [1,200]，传 1 与传 0 拿到的 total 相同）。
    //
    // [2026-11-11 1111 现场 job 69e0512b] 台账非空时改拉一页明细做判重（口径
    // 同 listRuns）：被重启打断的轮，引擎 startup repair 必然补写同起跑时刻的
    // task_runs 行，台账行 runId 又是 null —— 无脑 `total + 台账条数` 会把
    // 同一轮数成两条。明细为空（拉失败/超出 200 条窗口）时退化为旧口径，
    // 宁可多算一条也不把真实记录算丢。
    if (droppedEntries.length === 0 || !db) {
      const result = await client.request<{ total?: number }>('cron.runs', {
        scope: 'job',
        id: jobId,
        limit: 1,
      });
      return typeof result.total === 'number' ? result.total : 0;
    }

    const result = await client.request<{ total?: number; entries?: GatewayRunLogEntry[] }>(
      'cron.runs',
      {
        scope: 'job',
        id: jobId,
        limit: 200,
        sortDir: 'desc',
      },
    );
    const gatewayTotal = typeof result.total === 'number' ? result.total : 0;
    const gatewayRunIds = new Set<string>();
    const gatewayRunStartKeys = new Set<string>();
    for (const entry of Array.isArray(result.entries) ? result.entries : []) {
      if (typeof entry.runId === 'string' && entry.runId.trim()) {
        gatewayRunIds.add(entry.runId.trim());
      }
      gatewayRunStartKeys.add(
        gatewayRunStartKey(entry.jobId ?? jobId, safeFiniteNumber(entry.runAtMs ?? entry.ts, -1)),
      );
    }
    let droppedTotal = 0;
    for (const entry of droppedEntries) {
      if (isLedgerRunAlreadyInGateway(entry, gatewayRunIds, gatewayRunStartKeys)) {
        clearDroppedRun(db, entry);
        continue;
      }
      droppedTotal++;
    }
    return gatewayTotal + droppedTotal;
  }

  async listAllRuns(
    limit = 20,
    offset = 0,
    filter?: RunFilter,
  ): Promise<ScheduledTaskRunWithName[]> {
    const client = await this.client();
    const visibleLimit = normalizeRunPageNumber(limit);
    const visibleOffset = normalizeRunPageNumber(offset);
    if (visibleLimit === 0) return [];

    let jobs: GatewayJob[] = [];
    try {
      jobs = await this.listGatewayJobs();
    } catch {
      jobs = [];
    }

    const internalJobIds = new Set(
      jobs.filter(job => isInternalScheduledTaskJob(job)).map(job => job.id),
    );
    // 运行历史里的任务名是给人看的，displayName 优先 —— `name` 是路由/去重身份，
    // 对话里由模型创建的任务常常是英文 slug（2026-11-07：daily-idiom-share）。
    const nameMap = new Map(jobs.map(job => [job.id, resolveTaskDisplayName(job) || job.id]));
    // Run-history suppression needs each job's full delivery config (jobs
    // without an explicit delivery target must not show delivery failures).
    const deliveryMap = new Map(jobs.map(job => [job.id, job.delivery]));
    const targetCount = visibleOffset + visibleLimit;
    const visibleRuns: ScheduledTaskRunWithName[] = [];
    // 「运行中」合成行**不先入列**（语义同 listRuns 的同名改动）：引擎为这一轮落
    // 了行之后，合成行必须让位，否则同一轮会出现两条（2026-11-12 测试反馈
    // 「10:16:03 有两条、重跑那条不在最上面」）。
    const runningPlans: Array<{ run: ScheduledTaskRun; taskName: string }> = [];
    for (const job of jobs) {
      if (internalJobIds.has(job.id)) continue;
      const run = mapRunningJobToRun(job);
      if (!run || !matchesRunFilter(run, filter)) continue;
      runningPlans.push({
        run,
        taskName: resolveTaskDisplayName(job) || job.id,
      });
    }

    let rawOffset = 0;
    const pageSize = getGatewayRunPageSize(targetCount);
    logGatewayRunPageClamp('all', targetCount, visibleOffset, pageSize);

    // 翻页保险丝：被过滤掉的行（内部 job / 孤儿系统行 / 状态日期不匹配）不计入
    // 可见条数，循环会一直向后翻直到填满或翻完。引擎侧 cron.runs 每页都是一次
    // task_runs 全表读 + 排序（task-run-history.ts 没有 SQL 级分页），行数大的
    // 库（高频系统扫描 + 每轮失败都记行）会把首屏拖成几十次串行全表读。这里把
    // 单次加载封顶在 MAX_RUN_HISTORY_PAGES 页——可见条数不足就少给几条，别把
    // 整本翻完。正解（SQL 分页 + 行数保留上限）在引擎侧，见
    // docs/engine-diagnostics/ 的对应文档。
    let fetchedPages = 0;
    // 引擎侧已回填的 runId（判重用，语义同 listRuns 的同名集合）。
    const gatewayRunIds = new Set<string>();
    // 引擎行的 `jobId:起跑毫秒`（判重用，语义同 listRuns 的同名集合；跨任务
    // 列表必须带 jobId，否则整点任务撞毫秒会误删别的任务的台账行）。
    const gatewayRunStartKeys = new Set<string>();

    while (visibleRuns.length < targetCount) {
      if (fetchedPages >= MAX_RUN_HISTORY_PAGES) break;
      fetchedPages++;
      const requestLimit = getGatewayRunRequestLimit(pageSize, targetCount - visibleRuns.length);
      const result = await client.request<{ entries?: GatewayRunLogEntry[] }>('cron.runs', {
        scope: 'all',
        limit: requestLimit,
        offset: rawOffset,
        sortDir: 'desc',
      });
      const entries = Array.isArray(result.entries) ? result.entries : [];
      if (entries.length === 0) break;

      for (const entry of entries) {
        if (internalJobIds.has(entry.jobId)) continue;
        if (typeof entry.runId === 'string' && entry.runId.trim()) {
          gatewayRunIds.add(entry.runId.trim());
        }
        // 引擎行的起跑时刻（与 mapGatewayRun 的 tsMs 同款口径），台账行靠它兜底判重。
        gatewayRunStartKeys.add(
          gatewayRunStartKey(entry.jobId, safeFiniteNumber(entry.runAtMs ?? entry.ts, -1)),
        );
        // job 还活着的内部行由上面那道盖住；job 已被引擎收敛删除的孤儿行
        // （skill history scan 等）在这里按 summary 常量补判，见
        // isOrphanedInternalRunEntry 的注释。
        if (isOrphanedInternalRunEntry(entry)) continue;
        const run = this.backfillRunModelFromSession(mapGatewayRun(entry, deliveryMap.get(entry.jobId)));
        // [2026-11-16] 空产出补跑已接管的主轮不进列表（语义同 listRuns 的同名过滤）。
        if (entry.runId && this.isSupersededEmptyRun(entry.runId)) continue;
        if (!matchesRunFilter(run, filter)) continue;
        visibleRuns.push({
          ...run,
          taskName:
            entry.jobName ||
            nameMap.get(entry.jobId) ||
            extractRunTitle(entry.summary) ||
            entry.jobId,
          // nameMap 只装当前还存在的任务（含 disabled）。落不进去 = 任务没了，
          // 这条是它留下的历史 —— 照常显示，但要打标。
          taskDeleted: !nameMap.has(entry.jobId),
        });
        if (visibleRuns.length >= targetCount) break;
      }

      rawOffset += entries.length;
      if (entries.length < requestLimit) break;
    }

    // 「照杀但补记录」：本地台账的丢终态 run 并进跨任务列表（语义同 listRuns
    // 的合并块；内部 job 的判重靠 nameMap 缺席 + taskDeleted 打标）。
    try {
      const db = this.getLedgerDb();
      if (db) {
        for (const entry of listAllDroppedRuns(db)) {
          if (internalJobIds.has(entry.jobId)) continue;
          if (isLedgerRunAlreadyInGateway(entry, gatewayRunIds, gatewayRunStartKeys)) {
            clearDroppedRun(db, entry);
            continue;
          }
          const run = mapDroppedRunToRun(entry);
          if (!matchesRunFilter(run, filter)) continue;
          visibleRuns.push({
            ...run,
            taskName: nameMap.get(entry.jobId) || entry.jobId,
            taskDeleted: !nameMap.has(entry.jobId),
          });
        }
      }
    } catch (error) {
      console.warn('[CronJobService] failed to merge dropped-run ledger entries (all):', error);
    }

    // 「运行中」合成行最后并入并判重（语义同 listRuns 的同名块）：列表请求早于
    // 引擎 finished 事件时，`job.state.runningAtMs` 还是陈旧的，而引擎随后会为同
    // 一轮补写 task_runs 行（`runAtMs` 与 `runningAtMs` 同源，毫秒相等）。引擎侧
    // 已有同起跑时刻的行 → 合成行让位，避免「同一轮两条、重跑那条不在最上面」。
    for (const plan of runningPlans) {
      const runningStartMs = safeFiniteNumber(Date.parse(plan.run.startedAt), -1);
      if (gatewayRunStartKeys.has(gatewayRunStartKey(plan.run.taskId, runningStartMs))) {
        continue;
      }
      visibleRuns.push({
        ...plan.run,
        taskName: plan.taskName,
      });
    }

    return sortRunsByStartedAtDesc(visibleRuns).slice(visibleOffset, visibleOffset + visibleLimit);
  }

  startPolling(): void {
    if (this.polling) return;
    this.polling = true;
    void this.pollOnce().finally(() => this.scheduleNextPoll());
  }

  notifyGatewayReady(): void {
    if (!this.polling) {
      this.startPolling();
      return;
    }
    void this.pollOnce(true).finally(() => this.scheduleNextPoll());
  }

  stopPolling(): void {
    this.polling = false;
    if (this.pollingTimer) {
      clearTimeout(this.pollingTimer);
      this.pollingTimer = null;
    }
    this.lastKnownStates.clear();
    this.lastKnownRunAtMs.clear();
    this.timeoutRetryAttempts.clear();
    // 排队中的限流重试一并撤掉：轮询停了就没人再观察状态，让定时器悬着只会在
    // 引擎早关掉之后凭空触发一次 cron.run。
    this.jobNameCache.clear();
    this.jobDeliveryCache.clear();
    this.jobModelCache.clear();
    this.runningJobIds.clear();
    this.fastPollUntilMs = 0;
    this.firstPollDone = false;
    // [2026-11-27] 引擎重启打断的重跑登记一并撤掉：轮询停了没人观察状态，悬着的
    // 延迟重跑只会在引擎早关掉之后凭空触发一次 cron.run（与限流重试同取舍）。
    this.pendingInterruptedReruns.clear();
    this.interruptedRerunAttempts.clear();
  }

  /**
   * (Re-)arm the poll timer with an adaptive delay: fast while a job is
   * running or a manual run was just triggered, relaxed otherwise.
   */
  private scheduleNextPoll(): void {
    if (!this.polling) return;
    if (this.pollingTimer) {
      clearTimeout(this.pollingTimer);
    }
    // [C1b] 固定 30s + 0-5s 随机抖动——不再有快慢两档。
    const delay = CronJobService.POLL_INTERVAL_MS + Math.floor(Math.random() * 5_000);
    this.pollingTimer = setTimeout(() => {
      void this.pollOnce().finally(() => this.scheduleNextPoll());
    }, delay);
  }

  private async pollOnce(forceFullRefresh = false): Promise<void> {
    if (!this.polling) return;

    try {
      // await this.ensureGatewayReady();
      const client = this.getGatewayClient();
      if (!client) {
        this.recordCronDiagnostics('poll_skipped', { reason: 'no-client' });
        return;
      }

      const result = await client.request<{ jobs?: GatewayJob[] }>('cron.list', {
        includeDeliveryPreviews: false,
        includeDisabled: true,
        limit: 200,
      });
      const jobs = Array.isArray(result.jobs) ? result.jobs : [];
      await this.repairGatewayJobs(jobs, client);
      const visibleJobs = jobs.filter(job => !isInternalScheduledTaskJob(job));

      // Refresh jobId -> name/delivery/model caches for synchronous lookups
      // (used by session naming, cron session routing, and the turn-start model
      // label seed).
      this.jobNameCache.clear();
      this.jobDeliveryCache.clear();
      this.jobModelCache.clear();
      this.runningJobIds.clear();
      for (const job of jobs) {
        this.jobNameCache.set(job.id, resolveTaskDisplayName(job));
        this.cacheJobDelivery(job.id, job.delivery);
        this.cacheJobModel(job.id, job.payload);
        if (job.state.runningAtMs) {
          this.runningJobIds.add(job.id);
        }
      }

      for (const job of visibleJobs) {
        const stateHash = JSON.stringify(job.state);
        const previousHash = this.lastKnownStates.get(job.id);
        if (previousHash !== stateHash) {
          this.lastKnownStates.set(job.id, stateHash);
          if (previousHash !== undefined) {
            const task = mapGatewayJob(job);
            this.emitStatusUpdate(task.id, task.state);
            // [C1a/P-17] 2026-10-21：首轮非 error 状态也推事件（首跑 RunUpdate 门槛
            // 已废除——新任务的第一次完成/运行也应有事件增量）。
            // 先集中打一条「这一轮失败了，谁接手」的结论，再让各条钩子各自决定。
            this.logAutoRetryDecision(job, task);
            // 超时那条（BUG-004，2026-11-03）排在最后：判据（timeoutFailure.ts）已
            // 显式排除其它钩子的领地，这里只是兜底「时长贴上限 + 引擎说不出原因」的
            // 那一种 —— 同模型重跑，不碰任务配置。成功清零也在这一跳里做。
            this.maybeAutoRetryTimedOutRun(job, task);
            // [2026-11-16] Auto 兜底（用户拍板：1-2-3 原模型、4-6 Auto 自动选模型、
            // 6 连败关开关；成功归零回原模型）。与超时/限流同源纪律：只在状态跳变
            // 时动手、fire-and-forget 不炸轮询；首轮 previousHash===undefined 那道闸
            // 天然挡掉历史失败（app 启动前已经欠下的连败不追溯，从当前轮重新观察）。
            this.maybeEngageAutoFallback(job, task);
            // [2026-11-09] 重启后丢播报对账：跳变分支兜「本进程活着但 ws 短暂断开
            // 时引擎（热）重启」的丢事件形态；跨进程丢事件（事件早于 ws 握手）由
            // 首轮分支那道例外补。钩子自带五层幂等闸，重复观察无害。
            this.maybeReconcileInterruptedRun(job, task);
            // [2026-11-27] 引擎重启打断 → 等引擎就绪后自动重跑（见方法注释）。
            this.maybeScheduleInterruptedRerun(job, task);
            // 限流那条与上面两条同源：都只在**观察到状态跳变**时动手 —— app 启动后
            // 才看到的历史失败不重跑（首轮 `previousHash === undefined` 那道闸已经
            // 挡掉了），用户手点「运行」走的是另一条路（handlers 里的 run）。
            //
            // ⚠️ 因此「引擎自己还在同一个 runId 里重试」那种形态**整块进不来**：
            // job.state 一直是 running，`previousHash !== stateHash` 可能成立（runningAtMs
            // 之类的字段会动），但下一层的 `lastStatus !== Error` 立刻早退；状态要是不动，
            // 连这一层都进不来。2026-10-19 客户机的 job 97ac8c7c 就是这么整轮静默的
            //（对照：同一天同型号的 job 2306c101 / 338c483e 都正常重试了）—— 完整判据与
            // 现场数据见 maybeScheduleRateLimitRetry 的注释，别在这里重写一遍。
          } else {
            // [C1a/P-17] 首轮：error 不重放（刻意取舍），非 error 状态推事件。
            const task = mapGatewayJob(job);
            if (task.state.lastStatus !== 'error') {
              this.emitStatusUpdate(task.id, task.state);
            } else {
              // [2026-11-09] 首轮唯一的例外：CronRunInterruptedByRestart。这种失败
              // 的播报事件由引擎 startup repair 在 bootstrap 阶段 emit —— 早于任何
              // ws 握手，跨进程重启后**必丢**（1109 现场：事件 11:37:18.63 发出、
              // ws 11:37:19.49 才握手成功）。job.state 拉得到（详情页/运行历史有失
              // 败行），会话转录推不到 —— 这个钩子就是对账补落条的入口。其余 error
              // 维持「不重放」：钩子侧还有五层幂等闸（见 adapter
              // reconcileUnsurfacedInterruptedCronRun）。
              this.maybeReconcileInterruptedRun(job, task);
            }
          }
        }

        const lastRunAtMs = job.state.lastRunAtMs ?? 0;
        const previousRunAtMs = this.lastKnownRunAtMs.get(job.id) ?? 0;
        if (lastRunAtMs > previousRunAtMs && previousRunAtMs > 0) {
          try {
            const runs = await this.listRuns(job.id, 1, 0);
            if (runs[0]) {
              const task = mapGatewayJob(job);
              this.emitRunUpdate({ ...runs[0], taskName: resolveTaskDisplayName(task) });
            }
          } catch {
            // Ignore run fetch failures during polling.
          }
        }
        this.lastKnownRunAtMs.set(job.id, lastRunAtMs);
      }

      const currentIds = new Set(visibleJobs.map(job => job.id));
      for (const knownId of this.lastKnownStates.keys()) {
        if (!currentIds.has(knownId)) {
          this.lastKnownStates.delete(knownId);
          this.lastKnownRunAtMs.delete(knownId);
          this.timeoutRetryAttempts.delete(knownId);
        }
      }

      if (forceFullRefresh || !this.firstPollDone) {
        this.firstPollDone = true;
        this.emitFullRefresh();
      }
    } catch (error) {
      console.warn('[CronJobService] Polling error:', error);
      this.recordCronDiagnostics('poll_error', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private emitStatusUpdate(taskId: string, state: TaskState): void {
    BrowserWindow.getAllWindows().forEach(window => {
      if (!window.isDestroyed()) {
        window.webContents.send(IpcChannel.StatusUpdate, { taskId, state });
      }
    });
  }

  private emitRunUpdate(run: ScheduledTaskRunWithName): void {
    BrowserWindow.getAllWindows().forEach(window => {
      if (!window.isDestroyed()) {
        window.webContents.send(IpcChannel.RunUpdate, { run });
      }
    });
  }

  private emitFullRefresh(): void {
    BrowserWindow.getAllWindows().forEach(window => {
      if (!window.isDestroyed()) {
        window.webContents.send(IpcChannel.Refresh);
      }
    });
  }


  /**
   * 定时任务失败后的**自动重试判定汇总**（2026-10-15 加，纯日志，不改行为）。
   *
   * 为什么需要它：这一轮「定时任务报错了、为什么没有自动重试」查了很久，症结就是
   * 判据散在下面几条钩子里、而且**全是静默早退** —— 旧现场里一条 context overflow
   * 的失败（模型在目录里、不限流、不欠费）**两条钩子都不认**，于是日志里一个字都
   * 没有，任务就那么躺着失败，看起来像「自动重试整个没生效」。
   * 实际现场（会话 97eccf36 / job 7a8de524，2026-10-15 13:46）：
   *
   *   cron run started → 33s 后 chat.error（Context overflow: prompt too large for
   *   the model.）→ 界面落错误条。之后翻日志才看出引擎自己又压了三次上下文
   *   （13:47:17 / 39 / 47 各一次 auto-compaction），84.6s 才真正失败。
   *
   * 所以这里在**状态跳变到失败的那一刻**集中打一次：各条判据各自的结论 +
   * errorKey + 原文，一条日志说明「谁接手了 / 谁都没接手」。将来再加钩子，
   * **务必回到这里补一行**，否则又会出现「明明加了兜底，日志里还是判不出它为什么
   * 没跑」。
   *
   * ⚠️ 但先看清它的**生效前提**：本方法自己也只在 pollOnce 的「状态跳变」分支里
   * 被调用，所以「日志里连一行 auto-retry decision 都没有」有**两种**完全不同的成因，
   * 排障时别混：
   *   A. 进得来、但 `lastStatus !== Error` 或三条判据都不认 → 会打 handled=false 那条
   *      warn（这就是加本方法的初衷，见上）；
   *   B. **根本进不来** —— job.state 在两次轮询之间没有任何跳变，或者跳变了但
   *      `lastStatus` 不是 Error。此时本方法一次都没执行过，一行日志都没有。
   * 2026-10-19 客户机的 job 97ac8c7c（会话 ef6c5f96，任务「热门的AI项目」）属 B：
   * 09:36:01 已经落了限流 chat error、界面错误条都亮了，可引擎还在同一个 runId 里
   * 跑自己的恢复，job.state 全程 running，到 09:40 导出诊断包时本方法零调用。
   * 对照（同一天、同客户机、同样手选 kimi-k2.6 的定时任务，引擎在那两轮都给出了
   * cron 终态）：
   *
   *   09:21:06 job 2306c101 → auto-retry decision: handled=true ... rateLimit=true
   *   09:29:42 job 338c483e → auto-retry decision: handled=true ... rateLimit=true
   *
   * 判据、口径与「将来要修该动哪里」一并收在 maybeScheduleRateLimitRetry 的注释里。
   */
  /**
   * [2026-11-09] 轮询观察到「应用退出/重启打断的那轮」失败时，交钩子对账会话里
   * 报过没有（见 CronJobServiceDeps.onInterruptedRunUnsurfaced 的现场与判据）。
   *
   * 只认 `CronRunInterruptedByRestart` 一个 key（与 1107 拍板的
   * RESTART_WINDOW_ERROR_KEYS 口径一致：本场景的成因只有「跑着的时候进程没了」）；
   * `CronRunNoOutput`、预检失败等别的 error 不属于丢播报补偿的领地，首轮照旧
   * 静默。lastRunAtMs 必须是数值（startup repair 恒写 run 起飞时刻，拿不到就不补）。
   * 钩子抛错吞掉 —— 它在轮询链路里，不能炸穿 pollOnce。
   */
  private maybeReconcileInterruptedRun(job: GatewayJob, task: ScheduledTask): void {
    if (task.state.lastStatus !== 'error') return;
    const lastError = task.state.lastError ?? '';
    if (classifyErrorKey(lastError) !== CoworkErrorI18nKey.CronRunInterruptedByRestart) return;
    const lastRunAtMs = job.state.lastRunAtMs;
    if (typeof lastRunAtMs !== 'number' || !Number.isFinite(lastRunAtMs)) return;
    try {
      this.onInterruptedRunUnsurfaced?.({ jobId: job.id, lastRunAtMs });
    } catch (error) {
      console.warn(`[CronJobService] interrupted-run reconcile hook failed for job ${job.id}:`, error);
    }
  }

  /**
   * [2026-11-27] 引擎重启打断的那轮 → 等引擎就绪后自动重跑（用户拍板「能不能等
   * 引擎启动完了再执行，非要卡在报错么」）。现场 2026-11-27 09:45：09:42:39 登出
   * 触发引擎硬重启（40s 冷启动），09:45:04 的 cron 轮恰在启动窗口里起飞，引擎
   * startup repair 把它判成「cron: job interrupted by gateway restart」→ 此前
   * **没有任何 auto-retry 钩子认领这种失败**（errorKey=InterruptedByRestart，
   * 日志「NO auto-retry hook claims」），轮躺平在 error、连败计数还被污染 ——
   * 明明是引擎的锅，却给兜底计数 +1。
   *
   * 与超时重跑（maybeAutoRetryTimedOutRun）同款纪律：同模型/当前任务状态原样
   * 重跑（runJob —— 若任务已切 Auto 就照 Auto 跑；钉的模型若已下架会被发起前
   * 预检拦下，红字早落过，这里 catch 掉即可）。runJob 内部走 ensureGatewayReady，
   * 引擎若还没就绪会等它 —— 「等引擎启动完了再执行」正是靠这一腿。
   *
   * 防循环：每 job 每进程最多 2 次（引擎频繁重启的极端下不至于转圈）；仅在
   * **状态跳变**分支登记（本进程活着观察到的），跨进程历史失败不追溯（首轮
   * previousHash===undefined 的既有取舍，与超时/兜底同闸）。延迟 10s 触发：给
   * 引擎 startup 尾段留窗口（观察到失败时 cron.list 已通，但完整 ready 还差几秒）。
   */
  private maybeScheduleInterruptedRerun(job: GatewayJob, task: ScheduledTask): void {
    if (task.state.lastStatus !== TaskStatus.Error) return;
    const lastError = task.state.lastError ?? '';
    if (classifyErrorKey(lastError) !== CoworkErrorI18nKey.CronRunInterruptedByRestart) return;
    const attempts = this.interruptedRerunAttempts.get(job.id) ?? 0;
    if (attempts >= CronJobService.INTERRUPTED_RERUN_MAX_ATTEMPTS) return;
    if (this.pendingInterruptedReruns.has(job.id)) return;

    this.pendingInterruptedReruns.add(job.id);
    this.interruptedRerunAttempts.set(job.id, attempts + 1);
    console.log(
      `[CronJobService] job ${job.id} was interrupted by a gateway restart → re-running it `
      + `once the engine settles (attempt ${attempts + 1}/${CronJobService.INTERRUPTED_RERUN_MAX_ATTEMPTS}).`,
    );
    setTimeout(() => {
      this.pendingInterruptedReruns.delete(job.id);
      void this.runJob(job.id).catch(error => {
        console.warn(
          `[CronJobService] interrupted-run rerun failed for job ${job.id}:`,
          error,
        );
      });
    }, CronJobService.INTERRUPTED_RERUN_DELAY_MS);
  }


  private logAutoRetryDecision(job: GatewayJob, task: ScheduledTask): void {
    if (task.state.lastStatus !== TaskStatus.Error) return;
    const lastError = task.state.lastError ?? '';
    const lastErrorReason = job.state.lastErrorReason ?? null;
    // 判据与钩子**逐字同源**（同一对函数、同一份 proxy 证据），不另立一套 ——
    // 这里算出来的结论必须就是钩子会算出来的结论，否则日志会撒谎。
    // 2026-11-12 用户拍板删除「自动换模型重试」整条链路（失败即报错、同模型
    // 重试保留）：modelUnavailable / contextOverflow / anyError 三项随之移除，
    // 这里只剩限流与超时两条同模型重试的判定。
    const quotaEvidence = {
      preDeductionShortOfBalance:
        peekRecentOpenClawTokenProxyQuotaError()?.preDeductionShortOfBalance === true,
      endpointClosed: !!peekFreshOpenClawTokenProxyEndpointClosedError(),
    };
    const rateLimit = isScheduledTaskRateLimitError(lastError, lastErrorReason);
    // BUG-004（2026-11-03）：超时重跑（maybeAutoRetryTimedOutRun）。判据同源
    //（isScheduledTaskTimeoutFailure）。
    const timeoutSeconds =
      task.payload.kind === 'agentTurn' && typeof task.payload.timeoutSeconds === 'number'
        ? task.payload.timeoutSeconds
        : null;
    const timedOut = isScheduledTaskTimeoutFailure({
      lastError,
      durationMs: task.state.lastDurationMs,
      timeoutSeconds,
      // 同一份证据必须传给超时判据：它在内部靠它把模型不可用那族的领地让出来，
      // 否则日志会出现「timedOut=true」而超时钩子不动手的两套说法。
      evidence: quotaEvidence,
    });
    const errorKey = classifyErrorKey(lastError);
    const handled = rateLimit || timedOut;
    console.log(
      `[CronJobService] job ${job.id} run failed → auto-retry decision: `
      + `handled=${handled} rateLimit=${rateLimit} timedOut=${timedOut} `
      + `agentDeleted=${isCronAgentDeletedError(lastError)} `
      + `errorKey=${errorKey ?? 'none'} lastErrorReason=${lastErrorReason ?? 'none'} `
      + `lastRunAtMs=${task.state.lastRunAtMs ?? 0} `
      + `lastError="${lastError.replace(/\s+/g, ' ').slice(0, 300)}"`,
    );
    if (!handled) {
      console.warn(
        `[CronJobService] job ${job.id} run failed and NO auto-retry hook claims this `
        + `failure (errorKey=${errorKey ?? 'none'}, lastErrorReason=${lastErrorReason ?? 'none'}); `
        + 'the run stays error until the user re-runs it or the next schedule cycle fires.',
      );
    }
  }

  /**
   * BUG-004（2026-11-03）：一轮定时任务失败于**超时** → 同模型自动重跑，最多 3 次，
   * 用尽即停并通知（用户拍板原话：「定时任务这块报错，自动重试3次，如果还是不行停止，
   * 并且记录报错内容，超时等报错」）。
   *
   * 真实链路（2026-10-15 诊断包，run 9b9c52b3）：job 配了 timeoutSeconds=1000，run
   * 跑到 1000s 被墙钟 abort，transport 报 `LLM request timed out`；引擎把这个失败
   * 洗成 `⚠️ Agent couldn't generate a response`（形态见 timeoutFailure.ts 文件头），
   * 客户端落「思考已完成，但没有输出内容」—— 与事实相反，且**当时没有任何一条
   * 自动重试钩子认领这种失败**（模型在目录里、不限流、不欠费、上下文没溢出），
   * 任务就那么躺着，等下一个调度周期。
   *
   * 与限流钩子的分工：
   *   - 限流：引擎已自带退避（30s/60s/5m ≤3，App 侧补跑已于 [ST-T205] 退役）；
   *   - 本条：超时**不换模型**（任务里钉的是用户自己选的模型；且 coworkAutoFailover
   *     的 NOT-switchable 清单里 timeouts 榜上有名，切了只会抖），同模型重跑 ——
   *     超时的常见成因是模型当轮卡死/上游抖动，原样再跑一次本身就是对症处置。
   *   - 模型不可用 / 上下文溢出 / 其它任何报错（2026-11-12 用户拍板）：不换模型、
   *     不重跑，失败按原样展示，等用户自己处理或下个调度周期。
   *
   * 判据委托 isScheduledTaskTimeoutFailure（时长贴上限 + 错误形态白名单 + 显式
   * 排除前三条的领地），互斥性由它保证，这里不做文本判断。
   *
   * 「停止」= 本轮到此为止：任务不禁用、状态保持 error、报错原文留在运行历史与
   * 详情页的技术详情里（引擎侧每轮 run entry 都带 error，重试轮次也各有记录）；
   * 由 onTimeoutRetriesExhausted 往会话补一条人能读懂的结论。下一个调度周期照常。
   *
   * 账本语义：`timeoutRetryAttempts` 记的是**连续失败**次数 —— 观察到该任务跑成
   * 一轮（lastStatus=success）立刻清零（同一跳里做，别处不用知道这个 Map 的存在）。
   * 与 lastModelAutoRetryAtMs 的时间戳冷却不同，这里按次扣减，用户拍的就是「3 次」。
   *
   * 生效前提与其它钩子同款：只在 poll 观察到**状态跳变**时动手 —— app 启动后第一
   * 轮 poll 看到的历史失败不重跑（previousHash===undefined 那道闸挡掉）；「引擎还在
   * 同一个 runId 里自愈」的形态 job.state 一直是 running，也进不来（见 pollOnce 里
   * 那段 ⚠️ 注释，job 97ac8c7c 现场的完整说明）。
   */
  private maybeAutoRetryTimedOutRun(job: GatewayJob, task: ScheduledTask): void {
    // 成功一跳先把连续失败账清零 —— 无论这轮是不是超时重试链的产物，跑成了就翻篇。
    if (task.state.lastStatus === TaskStatus.Success) {
      if (this.timeoutRetryAttempts.has(job.id)) {
        this.timeoutRetryAttempts.delete(job.id);
      }
      return;
    }
    if (task.state.lastStatus !== TaskStatus.Error) return;

    const hook = this.onRunTimeoutFailure;
    if (!hook || !job.enabled) return;

    const timeoutSeconds =
      task.payload.kind === 'agentTurn' && typeof task.payload.timeoutSeconds === 'number'
        ? task.payload.timeoutSeconds
        : null;
    const timedOut = isScheduledTaskTimeoutFailure({
      lastError: task.state.lastError,
      durationMs: task.state.lastDurationMs,
      timeoutSeconds,
      // 与 logAutoRetryDecision 传同一份证据（判据同源）：超时判据内部靠它把
      // modelUnavailable 的领地让出来。不传的话，端点关闭/预扣费那一族会被这里
      // 抢走，拿同一个跑不通的模型再跑一轮。
      evidence: {
        preDeductionShortOfBalance:
          peekRecentOpenClawTokenProxyQuotaError()?.preDeductionShortOfBalance === true,
        endpointClosed: !!peekFreshOpenClawTokenProxyEndpointClosedError(),
      },
    });
    if (!timedOut) return;

    const attempts = this.timeoutRetryAttempts.get(job.id) ?? 0;
    if (attempts >= CronJobService.TIMEOUT_RETRY_MAX_ATTEMPTS) {
      // 已经用尽：说一次结论就闭嘴 —— 这条 return 每轮超时都会走到，钩子侧
      //（surfaceCronTimeoutRetriesExhausted）自带同文案去重，但日志也别刷屏。
      const exhaustedHook = this.onTimeoutRetriesExhausted;
      if (exhaustedHook && attempts === CronJobService.TIMEOUT_RETRY_MAX_ATTEMPTS) {
        // 只在「刚好用尽的那一跳」通知一次：attempts 停在 3 不再增长，后续每轮
        // 超时都拿 3 进来，靠这个等值判断只放第一次过。
        exhaustedHook({ jobId: job.id, attempts });
        this.timeoutRetryAttempts.set(job.id, attempts + 1); // 4 = 「已通知」哨兵
      }
      return;
    }

    const attempt = attempts + 1;
    this.timeoutRetryAttempts.set(job.id, attempt);
    console.log(
      `[CronJobService] job ${job.id} failed with a timeout `
      + `(durationMs=${task.state.lastDurationMs ?? 'unknown'}, `
      + `timeoutSeconds=${timeoutSeconds ?? 'default 3600'}) → auto re-run `
      + `attempt ${attempt}/${CronJobService.TIMEOUT_RETRY_MAX_ATTEMPTS} on the same model.`,
    );
    void hook({ jobId: job.id, attempt }).catch(error => {
      console.warn(`[CronJobService] timeout auto retry failed:`, job.id, error);
    });
  }

  /**
   * [2026-11-16] Auto 兜底主钩子（只在 pollOnce 观察到状态跳变时被调；手动
   * 执行/重试入口的前置判定在 maybeEngageAutoFallbackBeforeManualRun，判据同源）。
   *
   * 用户拍板口径（原话语义）：连续报错 1-2-3 次用任务原模型跑；第 3 次失败后从
   * 第 4 轮起切 Auto（引擎自动选模型，可每轮不同）；成功一轮就归零——恢复原模型、
   * 引擎 consecutiveErrors 自动清零，下次报错还是原模型 1-2-3 重新数；Auto 阶段
   * 又连败 3 次（总 6 次）→ 任务开关拨到关闭（enabled=false，本体/配置/历史保留，
   * 用户可手动重开），同时恢复原模型。**Auto 只是切换机制，不是显示形态**：任务
   * 详情/表单显示台账里的原模型（attachAutoFallback），会话/运行历史显示实际跑的
   * 模型（run.model / cron-history-reconcile 链路，与本机制无关）。
   *
   * 计数器不另立账本：引擎 job.state.consecutiveErrors 就是「失败 +1、成功归零、
   * 跨重启持久」的那个数（timer-outcomes.ts 维护），这里只读。
   *
   * 与 1112 删除的「自动换模型重试」链路的分界：那次删的是**失败后立刻换模型
   * 重跑本轮**（换掉用户配置 = 替用户改配置）；本机制只在**第 4 个调度周期**让
   * 引擎走 Auto（payload.model 置空）、且配置语义上用户选的模型只是被「暂时
   * 旁路 + 台账记录 + 成功即恢复」—— 不是替换用户配置。
   *
   * 幂等/竞态：动作走异步 cron.update，落库前下一轮 poll 会再观察到同一失败
   * 跳变 —— autoFallbackActionsInFlight 挡掉；动作本身有判据自防（切 Auto 只在
   * payload.model 非空时发、恢复/关闭只在台账有记录时发）。
   *
   * 与引擎自身 auto-disable（MAX_CONSECUTIVE_RUN_FAILURES=10）的关系：那是
   * 引擎内置的独立机制（1112 拍板删的是换模型链路，10 连败停用从未删过），
   * 与本机制并存。实际关系是 **6 抢先于 10**——本机制 6 连败就把开关关了，
   * 引擎的 10 永远轮不到，降级为兜底中的兜底（本钩子缺席/失效时引擎兜住）。
   *
   * 高频任务场景推演（用户 2026-11-16 定案口径，排障别误诊）：
   *   - 单模型故障（只有 glm 坏，其他模型都好）：glm 三连败 → 切 Auto →
   *     Auto 轮成功 → 恢复 glm → 又三连败 → 再 Auto …… **循环但任务永远
   *     活着、产出不断**（Auto 轮扛着）。用户会话里会周期性出现报错条——
   *     这是设计使然（「成功就换回原模型」：原模型是用户选的，不能永久换掉），
   *     不是 bug。**2026-11-24 已加恢复前预检（restoreAutoFallbackModel →
   *     isModelAllowedByEngine）**：原模型**确定已被移出引擎 allowlist**（模型
   *     下架/渠道清退，现场 qwen3.5-plus）时不再恢复——留在 Auto + 一次性
   *     「请重新选模型」提示，这条循环的确定性形态已封死；判不了的（瞬态坏、
   *     配置读不到）维持本条原行为。
   *   - 系统性故障（欠费/断网/引擎挂，所有模型都报错）：Auto 轮也失败 →
   *     6 连败关开关。**仍会关**，但这是刻意的：6 次全失败说明问题不在模型，
   *     继续刷只浪费配额+刷屏；关的是开关（配置/历史保留，一键重开），
   *     与旧引擎 10 连败的差异只在于停得更早、通知更友好。
   */
  private maybeEngageAutoFallback(job: GatewayJob, task: ScheduledTask): void {
    // 关闭着的任务不动（六连败自动关闭后 enabled=false，从这条早退静默收场）。
    if (!job.enabled) return;

    // [2026-12-03 用户拍板] 执行员工已删除：这一轮在调用模型之前就被拒绝，换模型
    // 无济于事 —— 不走 Auto 兜底，直接把任务停掉（见 disableJobForDeletedAgent）。
    if (this.shouldDisableForDeletedAgent(job, task)) {
      this.disableJobForDeletedAgent(job, task);
      return;
    }
    // 执行员工已删除但这一轮不是新发生的失败（任务已被重新开启、报错文字还留着）：
    // 也不走下面的 Auto 兜底 —— 那会让它再切一次模型。连败计数照旧由引擎维护。
    if (isCronAgentDeletedError(task.state.lastError)) return;

    const consecutiveErrors = task.state.consecutiveErrors;
    const lastStatus = task.state.lastStatus;

    if (lastStatus === TaskStatus.Success) {
      // 成功归零：在 Auto 阶段（台账有记录）就把原模型写回去。引擎侧
      // consecutiveErrors 自己清零，不需要 App 侧动作。
      this.restoreAutoFallbackModel(job.id);
      return;
    }

    if (lastStatus !== TaskStatus.Error) return;

    if (consecutiveErrors >= CronJobService.AUTO_FALLBACK_MAX_CONSECUTIVE_ERRORS) {
      this.disableJobAfterAutoFallbackExhausted(job, consecutiveErrors);
      return;
    }

    if (consecutiveErrors >= CronJobService.AUTO_FALLBACK_ERROR_THRESHOLD) {
      this.engageAutoFallback(job, consecutiveErrors);
    }
    // 1-2 次失败：什么都不做（原模型照常跑，下一轮调度自然来）。
  }

  /**
   * 切入 Auto：清空引擎侧 payload.model（引擎语义：空 = 不钉模型，跑 agent
   * 默认 + 自带 failover），原模型写 kv 台账，往会话补一条提示。只在任务当前
   * 钉着模型时发（已空 = 已在 Auto / 用户本来就选了 Auto，不重复切）。
   */
  private engageAutoFallback(job: GatewayJob, errorCount: number): void {
    const pinnedModel =
      job.payload?.kind === PayloadKind.AgentTurn
        ? (job.payload.model ?? '').trim()
        : '';
    if (!pinnedModel) return; // 已在 Auto（或本就没钉模型），无事可做。
    if (this.autoFallbackActionsInFlight.has(job.id)) return;

    this.autoFallbackActionsInFlight.add(job.id);
    console.log(
      `[CronJobService] job ${job.id} hit ${errorCount} consecutive failures `
      + `→ engaging Auto model fallback (original model "${pinnedModel}" recorded in the ledger).`,
    );
    void this.performAutoFallbackEngage(job, pinnedModel, errorCount)
      .finally(() => this.autoFallbackActionsInFlight.delete(job.id));
  }

  /**
   * [2026-11-25] 发起前预检闸（runJob 的所有来路共用：手动运行 IPC、超时重试、
   * 空产出补跑）。口径（产品/算法拍板）：**以后端模型列表（modellist）为准，
   * 列表里没有 = 不可用**，不以 NewAPI 通道的实际行为为准——现场 job 5ae2d03a
   * 「查询北京天气」：qwen3.5-plus 已从目录下架，上游通道却仍 200、引擎 allowlist
   * 又因 config 重写漂移而放行，任务在「模型不可用」红字下跑成「成功 24.6s」。
   * 确定不在目录（isServerCatalogModelAvailable === false）→ 这轮不发给引擎：
   * 抛错（调用方各自 catch：手动运行展示给用户，无人值守路径记 warn）+ 经钩子
   * 往任务会话落一条「模型已不可用」提示条。
   *
   * 判不了（null：目录未加载、手选专用模型、ref 空）与预检自身异常一律放行 ——
   * 与 isModelAllowedByEngine 同一条纪律：宁可判不了，绝不误判拦下好任务。
   */
  private async rejectRunForUnavailablePinnedModel(id: string): Promise<void> {
    const job = await this.getJobRaw(id);
    if (!job || job.payload?.kind !== PayloadKind.AgentTurn) return;
    const pinnedModel = (job.payload.model ?? '').trim();
    if (!pinnedModel) return; // 未钉模型（Auto / systemEvent 类）不归本闸管。
    if (isServerCatalogModelAvailable(pinnedModel) !== false) return;

    console.log(
      `[CronJobService] job ${id} pinned model "${pinnedModel}" is no longer in the server `
      + 'model catalog; blocking the run before it reaches the engine.',
    );
    try {
      this.onPinnedModelUnavailableRunBlocked?.({ jobId: id, model: pinnedModel });
    } catch (error) {
      console.warn(`[CronJobService] model-unavailable notice hook failed for job ${id}:`, error);
    }
    throw new Error(t('scheduledTasksFormValidationModelUnavailable'));
  }

  /**
   * [2026-11-24] 手动执行入口（runJob：错误条重试 / 详情页立即运行 / 超时空跑
   * 补跑）的 Auto 兜底前置。判据与 poll 侧 maybeEngageAutoFallback 完全同源
   *（引擎 job.state.consecutiveErrors >= 阈值 且 payload.model 非空），只是
   * **await 到切换落地**再放行 cron.run —— 手动重试赶不上 15s 轮询的那扇窗就
   * 补在这里。动作失败/判不了一律放行（预检是优化不是闸），在途冲突（poll 的
   * engage 正在飞）也放行：那次更新 1-2s 内落地，最坏情形 = 本次重试仍用原
   * 模型（与旧行为一致），下一轮必然已切。
   */
  private async maybeEngageAutoFallbackBeforeManualRun(id: string): Promise<void> {
    let acquired = false;
    try {
      if (this.autoFallbackActionsInFlight.has(id)) return;
      const job = await this.getJobRaw(id);
      if (!job || !job.enabled) return;
      // [2026-12-03 用户拍板] 执行员工已删除的任务不走 Auto 兜底（见
      // maybeEngageAutoFallback 的同名早退）。手动重试入口照常放行到 cron.run，
      // 那一轮会以同一句话失败，并由 poll 侧把任务停掉。
      if (isCronAgentDeletedError(job.state.lastError)) return;
      if (job.payload?.kind !== PayloadKind.AgentTurn) return;
      const pinnedModel = (job.payload.model ?? '').trim();
      if (!pinnedModel) return;
      const consecutiveErrors = safeFiniteNumber(job.state.consecutiveErrors ?? 0, 0);
      if (consecutiveErrors < CronJobService.AUTO_FALLBACK_ERROR_THRESHOLD) return;

      this.autoFallbackActionsInFlight.add(id);
      acquired = true;
      console.log(
        `[CronJobService] job ${id} manually re-run at ${consecutiveErrors} consecutive `
        + `failures → engaging Auto fallback before the run (poll-side engage may lag).`,
      );
      await this.performAutoFallbackEngage(job, pinnedModel, consecutiveErrors);
    } catch (error) {
      console.warn(
        `[CronJobService] failed to engage auto fallback before manual run of job ${id}; falling back to poll-side engage.`,
        error,
      );
    } finally {
      if (acquired) this.autoFallbackActionsInFlight.delete(id);
    }
  }

  /**
   * engage 的实际动作（cron.update 清 payload.model + 写台账 + 推刷新 + 钩子）。
   * 调用方自管 autoFallbackActionsInFlight 闸（poll 侧 fire-and-forget、手动入口
   * await），这里只做纯动作 —— 抛错由调用方各自的 catch/finally 收尾。
   */
  private async performAutoFallbackEngage(
    job: GatewayJob,
    pinnedModel: string,
    errorCount: number,
  ): Promise<void> {
    try {
      // payload.model 置空走 toGatewayPayload 的 `'' → null` 分支（引擎按
      // null = 删除处理，见其注释——那正是「切 Auto」的既定语义）。message
      // 等字段一并带上，引擎侧字段级 merge 会保留其余不变。
      await this.updateJob(job.id, {
        payload: {
          kind: PayloadKind.AgentTurn,
          message: job.payload?.kind === PayloadKind.AgentTurn ? job.payload.message : '',
          model: '',
        },
      });
      // 写台账在 patch 落库之后：万一 cron.update 失败，任务还钉着原模型，
      // 显示回填也不该发生（台账与引擎状态必须一致，宁可都没切）。
      const db = this.ledgerDbOrNull();
      if (db) {
        writeAutoFallbackLedger(db, {
          jobId: job.id,
          originalModel: pinnedModel,
          engagedAtMs: Date.now(),
        });
      } else {
        console.warn(
          `[CronJobService] auto-fallback ledger unavailable; the original model `
          + `"${pinnedModel}" cannot be restored/displayed for job ${job.id}.`,
        );
      }
      // 任务已切 Auto 但列表 store 里的还是旧 task —— 主动推全量刷新，
      // 否则详情页/表单看到的还是「钉着原模型」的残影。
      this.emitFullRefresh();
      try {
        this.onAutoFallbackEngaged?.({ jobId: job.id, errorCount });
      } catch (error) {
        console.warn(`[CronJobService] auto-fallback engaged hook failed:`, job.id, error);
      }
    } catch (error) {
      // 自己吞（log 而非抛）：poll 侧 fire-and-forget 不能变成未处理拒绝；
      // 手动入口的 await 也不该把「兜底没切成」升级成「重试失败」。
      console.warn(`[CronJobService] failed to engage auto fallback for job ${job.id}:`, error);
    }
  }

  /** 成功一跳：在 Auto 阶段（台账有记录）恢复原模型并清台账。没记录 = 不在 Auto，直接跳过。 */
  private restoreAutoFallbackModel(jobId: string): void {
    if (this.autoFallbackActionsInFlight.has(jobId)) return;
    const db = this.ledgerDbOrNull();
    if (!db) return;
    const entry = readAutoFallbackLedger(db, jobId);
    if (!entry) return;

    // [2026-11-27 用户拍板「改回去」] 撤销 1124 的恢复前预检：**Auto 成功一律
    // 换回原模型**——哪怕模型确定已下架（用户原话：「成功后重新换回原来的模型，
    // 重复 1-3 次报错」；确认接受循环后果）。预检曾以「死循环治不好」为由留在
    // Auto 静默跑，但用户明确要回这个循环：失败就是失败（1-3 次原模型报错）、
    // 成功就是成功（第 4 次起 Auto 跑成、换回）、循环重复——任务配置永远跟着
    // 用户钉的模型走，不被系统永久旁路。1124 的死循环现场不再算问题。
    // isModelAllowedByEngine 钩子保留（判据还有别的消费面），这里不再调用。

    this.autoFallbackActionsInFlight.add(jobId);
    console.log(
      `[CronJobService] job ${jobId} succeeded while on Auto fallback `
      + `→ restoring the pinned model "${entry.originalModel}".`,
    );
    void (async () => {
      try {
        // payload patch 是字段级 merge，message 必须带当前值——传空串会把任务
        // 提示词清掉（mergeCronPayload 对字符串字段=设置）。先读回当前 job。
        const current = await this.getJob(jobId);
        const message = current?.payload.kind === PayloadKind.AgentTurn
          ? current.payload.message
          : '';
        // [2026-11-16 现场修复] 恢复 patch 必须显式带上 state.nextRunAtMs = 引擎
        // 成功结算后算的自然槽（current.state.nextRunAtMs）。不带的话：连败期间
        // 写的退避槽可能还留在引擎内存 store —— 成功结算的 state 写库是异步
        // drain，恢复 update 触发的 armTimer 抢在 drain 前醒来，会把过期退避槽
        // 当「已到点」立即又跑一轮（现场 13:52：Auto 轮成功后 2 秒，同一 job 又
        // 拿原模型跑了一轮）。引擎 state patch 只剥 3 个调度器专属字段
        //（scheduleActivatedAtMs/autoDisabled/streamSourceIdentity），nextRunAtMs
        // 可写；schema 要求数字，读到 null/缺失就不带（此时引擎侧也没有可消费
        // 的过期槽，维持原行为）。
        const naturalNextRunAtMs = current?.state.nextRunAtMs ?? null;
        await this.updateJob(jobId, {
          payload: {
            kind: PayloadKind.AgentTurn,
            message,
            model: entry.originalModel,
          },
          ...(naturalNextRunAtMs !== null
            ? { state: { nextRunAtMs: naturalNextRunAtMs } }
            : {}),
        });
        clearAutoFallbackLedger(db, jobId);
        this.emitFullRefresh();
      } catch (error) {
        console.warn(`[CronJobService] failed to restore model for job ${jobId}:`, error);
      } finally {
        this.autoFallbackActionsInFlight.delete(jobId);
      }
    })();
  }

  /**
   * 六连败收场：任务开关拨到关闭 + 恢复原模型（有台账时）+ 清台账 + 往会话补
   * 一条结论。恢复原模型的理由：任务关闭期间列表/详情的模型名显示、以及用户
   * 手动重开后的起点（引擎 patch.enabled=true 会顺带清零 consecutiveErrors、
   * 删 autoDisabled，重开 = 原模型从 1 重新数）都要「原来叫什么还是什么」。
   */
  private disableJobAfterAutoFallbackExhausted(job: GatewayJob, errorCount: number): void {
    if (this.autoFallbackActionsInFlight.has(job.id)) return;
    this.autoFallbackActionsInFlight.add(job.id);
    console.warn(
      `[CronJobService] job ${job.id} hit ${errorCount} consecutive failures even on Auto fallback `
      + `→ disabling the task (switch off; config and history kept).`,
    );
    void (async () => {
      try {
        const db = this.ledgerDbOrNull();
        const entry = db ? readAutoFallbackLedger(db, job.id) : null;
        const message = job.payload?.kind === PayloadKind.AgentTurn ? job.payload.message : '';
        await this.updateJob(job.id, {
          enabled: false,
          // 有台账才带 payload（恢复原模型）；没台账（任务本就没钉模型直接 6 败）
          // 只关开关，不动 payload。
          ...(entry
            ? {
              payload: {
                kind: PayloadKind.AgentTurn,
                message,
                model: entry.originalModel,
              },
            }
            : {}),
        });
        if (db && entry) clearAutoFallbackLedger(db, job.id);
        this.emitFullRefresh();
        try {
          this.onAutoFallbackExhausted?.({ jobId: job.id, errorCount });
        } catch (error) {
          console.warn(`[CronJobService] auto-fallback exhausted hook failed:`, job.id, error);
        }
      } catch (error) {
        console.warn(`[CronJobService] failed to disable job ${job.id} after exhaustion:`, error);
      } finally {
        this.autoFallbackActionsInFlight.delete(job.id);
      }
    })();
  }

  /**
   * [2026-12-03 用户拍板] 定时任务归属的数字员工已被删除 → **直接停掉任务**。
   *
   * 现场（诊断包 e9832650）：任务归属的分身前一天被删，到点连败 4 次后触发
   * 「自动更换模型重试」，第 5 次仍以 `cron job agent is unavailable` 失败。引擎
   * 在调用模型之前就拒绝了这一轮，换模型救不了。
   *
   * 为什么是「停掉」而不是改派：数字员工有专门的人设、技能和操作指引，改派给
   * 普通对话继续执行，表现会和之前不同，甚至无法返回期望结果。所以不改派、
   * 不换模型，报错说明原因，任务保持停止直到用户自己改选执行员工。
   *
   * 「停掉」= 与六连败自动关闭同一种动作：开关拨到关闭（enabled=false），任务
   * 配置、运行历史都保留，用户编辑任务改选执行员工后可手动重开。处于 Auto 兜底
   * 阶段的（台账有记录）顺带把原模型写回去，与 disableJobAfterAutoFallbackExhausted
   * 同款 —— 关闭期间模型名显示、以及重开后的起点都是「原来叫什么还是什么」。
   *
   * 幂等：已经关着的任务（上一跳已经处理过）不再动。
   *
   * ⚠️ 判据不能只看 lastError 的文字（2026-12-03 评审发现）：引擎在任务重新开启时
   * 只清连败计数、**不清 lastError**（openclaw/src/cron/service/jobs.ts 的
   * `patch.enabled === true` 分支）。用户按提示改选执行员工、重新开启后，lastError
   * 仍是那句旧错误 —— 之后任务只要再跳一次状态（哪怕是跑成功了），只看文字就会
   * 把它立刻再停掉。所以这里额外要求「这一轮是新发生的」：见
   * shouldDisableForDeletedAgent。
   */
  private shouldDisableForDeletedAgent(job: GatewayJob, task: ScheduledTask): boolean {
    if (!isCronAgentDeletedError(task.state.lastError)) return false;
    // 必须是一次真实的失败：跑成功了（lastStatus=success）说明执行员工已经没问题。
    if (task.state.lastStatus !== TaskStatus.Error) return false;
    // 必须是停掉之后新发生的一轮：同一轮失败只处理一次。
    const lastRunAtMs = task.state.lastRunAtMs;
    if (typeof lastRunAtMs !== 'number') return true;
    const handledRunAtMs = this.deletedAgentDisabledRunAtMs.get(job.id);
    if (handledRunAtMs !== undefined && lastRunAtMs <= handledRunAtMs) return false;
    return true;
  }

  private disableJobForDeletedAgent(job: GatewayJob, task: ScheduledTask): void {
    if (!job.enabled) return;
    if (this.autoFallbackActionsInFlight.has(job.id)) return;
    this.autoFallbackActionsInFlight.add(job.id);
    // 先记下这一轮：动作是异步的，落库前下一轮 poll 还会看到同一个失败跳变。
    if (typeof task.state.lastRunAtMs === 'number') {
      this.deletedAgentDisabledRunAtMs.set(job.id, task.state.lastRunAtMs);
    }
    console.warn(
      `[CronJobService] job ${job.id} failed because its agent has been deleted `
      + `→ disabling the task (switch off; config and history kept).`,
    );
    void (async () => {
      try {
        const db = this.ledgerDbOrNull();
        const entry = db ? readAutoFallbackLedger(db, job.id) : null;
        // 恢复原模型的补丁必须带上 timeoutSeconds：引擎对 payload 是逐字段合并，
        // 没带的字段保留 —— 但 updateJob 收到的 input 会先过 toGatewayPayload，
        // 只有写在这里的字段才会进补丁。漏了它，任务的超时设置就被清回默认值
        //（2026-12-03 评审发现）。提示词同理，照旧带上当前值。
        const base = job.payload?.kind === PayloadKind.AgentTurn ? job.payload : null;
        await this.updateJob(job.id, {
          enabled: false,
          ...(entry && base
            ? {
              payload: {
                kind: PayloadKind.AgentTurn,
                message: base.message,
                model: entry.originalModel,
                ...(typeof base.timeoutSeconds === 'number'
                  ? { timeoutSeconds: base.timeoutSeconds }
                  : {}),
              },
            }
            : {}),
        });
        if (db && entry) clearAutoFallbackLedger(db, job.id);
        this.emitFullRefresh();
      } catch (error) {
        // 没停成就把这一轮的记录撤掉：否则这个任务以后再以同一句失败也不会被停。
        if (typeof task.state.lastRunAtMs === 'number'
          && this.deletedAgentDisabledRunAtMs.get(job.id) === task.state.lastRunAtMs) {
          this.deletedAgentDisabledRunAtMs.delete(job.id);
        }
        console.warn(`[CronJobService] failed to disable job ${job.id} (agent deleted):`, error);
      } finally {
        this.autoFallbackActionsInFlight.delete(job.id);
      }
    })();
  }

  /** getLedgerDb 的安全包装：异常吞成 null（台账不可用 = 显示回填缺席，机制照跑）。 */
  private ledgerDbOrNull(): import('better-sqlite3').Database | null {
    try {
      return this.getLedgerDb();
    } catch {
      return null;
    }
  }

  /**
   * [2026-11-16] 读侧显示回填：任务处于 Auto 兜底（payload.model 空 + kv 台账
   * 有记录）→ 把原模型附到 task.autoFallbackOriginalModel。在所有把 ScheduledTask
   * 交给渲染层的出口调用（listJobs / getJob / updateJob / toggleJob）。同步
   * sqlite 读，量级 = 任务数（≤200），可忽略。台账读不到（无 db）= 不回填，
   * 渲染层显示 Auto（与引擎状态一致，宁缺勿错）。
   */
  private attachAutoFallback(task: ScheduledTask): ScheduledTask {
    const pinnedModel =
      task.payload.kind === PayloadKind.AgentTurn ? (task.payload.model ?? '').trim() : '';
    if (pinnedModel) return task; // 钉着模型 = 不在 Auto 阶段。
    const db = this.ledgerDbOrNull();
    if (!db) return task;
    const entry = readAutoFallbackLedger(db, task.id);
    if (!entry) return task;
    return {
      ...task,
      autoFallbackOriginalModel: entry.originalModel,
      // [2026-11-24] 恢复受阻（模型下架）：面板「请重新选模型」黄条的显式判据
      //（payload.model 在 Auto 期间为空，isScheduledTaskModelUnavailable 判不出）。
      ...(entry.restoreBlockedNotifiedAtMs ? { autoFallbackRestoreBlocked: true } : {}),
    };
  }
}
