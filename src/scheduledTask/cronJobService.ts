import { BrowserWindow } from 'electron';

import {
  classifyErrorKey,
  CoworkErrorI18nKey,
  isLobsterAIQuotaExhaustedError,
} from '../common/coworkErrorClassify';
import { normalizeModelIdForFailover } from '../main/libs/agentEngine/coworkAutoFailover';
import { recordGatewayConnectionEvent } from '../main/libs/agentEngine/gatewayConnectionDiagnostics';
import { getAllServerModelMetadata } from '../main/libs/claudeSettings';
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
import { isScheduledTaskContextOverflowError } from './contextOverflowFailure';
import { resolveTaskDisplayName } from './displayName';
import {
  clearDroppedRun,
  type DroppedRunLedgerEntry,
  listAllDroppedRuns,
  listDroppedRuns,
} from './droppedRunLedger';
import { clearModelSwitch, readModelSwitch, writeModelSwitch } from './modelSwitchLedger';
import { isScheduledTaskModelUnavailableError } from './modelUnavailable';
import { isScheduledTaskRateLimitError } from './rateLimitFailure';
import { createRunFilter } from './runFilter';
import { resolveCronSessionTargetFix } from './sessionTargetPolicy';
import { isScheduledTaskTimeoutFailure } from './timeoutFailure';
import type {
  RunFilter,
  Schedule,
  ScheduledTask,
  ScheduledTaskDelivery,
  ScheduledTaskInput,
  ScheduledTaskModelAutoSwitchEvent,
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
      /** 模型被自动换掉的记录，透传自 ScheduledTaskPayload（见那边的注释）。
       * 引擎把它当未知字段原样保留 —— mergeCronPayload 走 `{...existing}`。 */
      modelAutoSwitchFrom?: string;
      modelAutoSwitchTo?: string;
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
   * Auto-retry hook for run failures that a model switch can rescue. 2026-10-15 起
   * 它认**两种**形态（`reason` 区分）：
   *   - `model-unavailable`：模型被拿走 / 目录 stale（原语义）；
   *   - `context-overflow`：这一轮的 prompt 撑爆了模型的上下文窗口。同模型重跑
   *     必然同败（撑爆的是会话历史），所以调用方必须让它**跳过 retry-current**、
   *     直接换一个候选（见 main 侧 applyCronModelFallback 的同名参数）。
   * 2026-11-11 加第三种（用户拍板，原话「只要任何报错就给我切换模型，重试」）：
   *   - `any-error`：其它钩子都不认领的失败（判据见 maybeAutoRetryModelUnavailable
   *     的 catch-all 分支）—— 走 forceModelSwitch 直接换模型重跑。
   */
  onModelUnavailableFailure?: (info: {
    jobId: string;
    modelRef: string;
    /** 缺省（不传）= `model-unavailable`，与加这个字段之前的行为完全一致。 */
    reason?: 'model-unavailable' | 'context-overflow' | 'any-error';
  }) => Promise<boolean>;
  /** Pre-run model check hook (see field docs): invoked shortly BEFORE a job's
   *  next scheduled run so a model that is already known to be unavailable gets
   *  switched to a usable one before the run can fail on it. */
  onRunPreflightModelCheck?: (info: {
    jobId: string;
    modelRef: string;
  }) => Promise<boolean>;
  /**
   * 「限流重试额度用尽」钩子：调用方往该任务的会话里补一条说清状况的提示
   *（落在 OpenClawRuntimeAdapter.surfaceCronRateLimitRetriesExhausted）。
   *
   * 与上面那条 onModelUnavailableFailure 的分工是**能不能替用户改配置**：那条会换
   * 模型（模型不可用时用户没得选），这条**不换** —— 任务里钉的是用户自己选的模型，
   * 换掉它等于替用户改配置（理由与 maybeScheduleRateLimitRetry 的文件注释同源）。
   * 所以出口只剩「把话说清楚，让用户自己决定换不换」。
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
   * 返回值语义与 onModelUnavailableFailure 一致（true = 已发起重跑），只用于日志。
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
 * 心跳/收藏审阅不在此列：那两个 monitor job 由引擎常驻收敛，没有「关掉开关
 * 即删 job」的出口，孤儿形态没有现场；发现再补，别先放大判面。
 */
const SKILL_HISTORY_SCAN_RUN_SUMMARIES: ReadonlySet<string> = new Set([
  'skill history scan completed',
  'skill history scan disabled',
]);

function isOrphanedInternalRunEntry(entry: GatewayRunLogEntry): boolean {
  const summary = typeof entry.summary === 'string' ? entry.summary.trim() : '';
  if (!summary) return false;
  if (SKILL_HISTORY_SCAN_RUN_SUMMARIES.has(summary)) return true;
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
    // 注意：0928 起模型兜底**不再走清空**（改成写回一个具体可用的模型，见 main.ts
    // 的 applyCronModelFallback），所以 `''` 这条分支只剩「调用方显式要求清空」一种
    // 来路 —— 映射本身仍然正确，别删。
    ...(payload.model === '' ? { model: null } : payload.model ? { model: payload.model } : {}),
    // 自动切换记录（见 ScheduledTaskPayload 的注释）。省略 = 这次不动这两个字段，
    // 与引擎对未知字段的「保留旧值」语义一致；只有显式给出时才写。
    // 换回原模型那条路**不删**它 —— 判据「model 还等于 modelAutoSwitchTo 吗」在
    // 换回后自然不成立，标记自动失效。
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
    state: mapGatewayTaskState(job.state, delivery),
    createdAt: new Date(safeFiniteNumber(job.createdAtMs, Date.now())).toISOString(),
    updatedAt: new Date(safeFiniteNumber(job.updatedAtMs, Date.now())).toISOString(),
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
  /** Optional auto-retry hook: invoked when polling observes a run fail with a
   *  model-unavailable error. The main process implements the manual-retry
   *  behavior (refresh server model catalog + force config sync, then re-run
   *  the job if the model is still listed). */
  private readonly onModelUnavailableFailure?: (info: {
    jobId: string;
    modelRef: string;
    reason?: 'model-unavailable' | 'context-overflow' | 'any-error';
  }) => Promise<boolean>;
  /** Pre-run model check hook: invoked while polling sees a job's next run
   *  approaching, so an unavailable model is switched to a usable one BEFORE the
   *  run burns a cycle failing on it (2026-09-27 user requirement: "定时任务执行
   *  之前就做两件事：模型可用就留着，不可用就切 auto"；0928 定死兜底口径：
   *  "如果模型没报错按照模型的加载不要走 auto，只有异常才走 auto" —— 兜底写成
   *  一个具体可用的模型，不是把任务清成 Auto)。 */
  private readonly onRunPreflightModelCheck?: (info: {
    jobId: string;
    modelRef: string;
  }) => Promise<boolean>;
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
  private pollingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastKnownStates: Map<string, string> = new Map();
  private lastKnownRunAtMs: Map<string, number> = new Map();
  private polling = false;
  private firstPollDone = false;
  /** jobId -> timestamp of the last auto model-retry, used to rate-limit the
   *  hook so one failing run only triggers one automatic re-run. */
  private lastModelAutoRetryAtMs: Map<string, number> = new Map();
  /** jobId -> 限流重试账本（见 maybeScheduleRateLimitRetry）：上游限流没有换模型
   *  这条后路可走（TPM 是按模型的分钟窗口，同档候选往往一起被限），只能等窗口
   *  过去再跑 —— 每任务最多三次、每次隔 5 分钟，成功一次即清零。 */
  /** jobId -> 超时重试已用次数（BUG-004，见 maybeAutoRetryTimedOutRun）：失败一轮
   *  扣一次，最多 3 次；观察到该任务跑成一轮（lastStatus=success）就清零 —— 账记
   *  的是「连续失败」，不是任务终身额度。进程内存态，重启清零（同限流账本取舍）。 */
  private timeoutRetryAttempts: Map<string, number> = new Map();
  /** jobId -> the `nextRunAtMs` whose pre-run model check already ran. Keyed by
   *  the upcoming run rather than by time so one run gets exactly one check no
   *  matter how many polls land inside the pre-run window. */
  private preflightCheckedNextRunAtMs: Map<string, number> = new Map();
  /** Synchronous jobId -> name cache, populated during polling. */
  private jobNameCache: Map<string, string> = new Map();
  /** Synchronous jobId → 任务钉住的模型（payload.model）。空串表示这个 job 没钉
   *  模型（跑 agent 默认）。
   *
   *  为什么要缓存一份：定时任务会话的 assistant 消息标签在 turn 起飞时就要定下来
   *  （openclawRuntimeAdapter 的 ensureActiveTurn），那条路径是**同步**的，拿不到
   *  `await getJob()`。而标签该显示的就是「这一轮引擎实际跑的模型」= payload.model
   *  —— 换挡（applyCronModelFallback）改的也正是它。此前标签 seed 取的是「会话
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
  /** Cooldown between auto model-retries per job: one failed run triggers at
   *  most one automatic re-run, and a retry that fails again (model genuinely
   *  gone) stays quiet for this window instead of looping. */
  private static readonly MODEL_RETRY_COOLDOWN_MS = 10 * 60_000;
  /** 上下文溢出那条换模型重跑的冷却（2026-10-15 加）：60 秒只够确认「上一轮换
   *  模型之后的那次运行确实已经跑起来并再次失败」，不拖成「失败之后半天没动静」。
   *  与 MODEL_RETRY_COOLDOWN_MS 的差别与理由见 maybeAutoRetryModelUnavailable。 */
  private static readonly CONTEXT_OVERFLOW_RETRY_COOLDOWN_MS = 60_000;
  /** 限流轮的自动重试间隔（2026-10-10 用户拍板：**5 分钟一次**）。TPM 是每分钟
   *  窗口，等待本身就是这套兜底的要点 —— 立刻重驱必然撞回同一堵墙。 */
  /** 限流轮的自动重试次数上限（用户拍板：**三次**）。用尽就交回正常的调度周期，
   *  不再无限打转 —— 三次都撞墙说明不是瞬时抖动，等下去也不会有结果。 */
  /** 超时轮的自动重试次数上限（BUG-004，2026-11-03 用户拍板：**三次**，与限流
   *  同口径）。用尽即停：不再重跑，任务状态保持 error、真实报错留在运行历史，
   *  由 onTimeoutRetriesExhausted 往会话补一条「已自动重试 3 次仍未成功」的说明。 */
  private static readonly TIMEOUT_RETRY_MAX_ATTEMPTS = 3;
  /** How close to `nextRunAtMs` a job must be before the pre-run model check
   *  fires. Wide enough to cover the slow (15s) poll cadence several times over,
   *  narrow enough that a job is not checked on every poll all day long. */
  private static readonly PREFLIGHT_WINDOW_MS = 60_000;

  constructor(deps: CronJobServiceDeps) {
    this.getGatewayClient = deps.getGatewayClient;
    this.ensureGatewayReady = deps.ensureGatewayReady;
    this.appDataName = deps.appDataName?.trim() || ProductProfileNames.prod.data;
    this.getLedgerDb = deps.getLedgerDb ?? (() => null);
    this.onModelUnavailableFailure = deps.onModelUnavailableFailure;
    this.onRunPreflightModelCheck = deps.onRunPreflightModelCheck;
    this.onRateLimitRetriesExhausted = deps.onRateLimitRetriesExhausted;
    this.onRunTimeoutFailure = deps.onRunTimeoutFailure;
    this.onTimeoutRetriesExhausted = deps.onTimeoutRetriesExhausted;
    this.onInterruptedRunUnsurfaced = deps.onInterruptedRunUnsurfaced;
    this.getSessionModelForRun = deps.getSessionModelForRun;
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

    if (input.name !== undefined) patch.name = input.name;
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

    await this.normalizeJobSessionTarget(id, input, patch);
    const job = await client.request<GatewayJob>('cron.update', { id, patch });
    const mapped = mapGatewayJob(job);
    this.jobNameCache.set(mapped.id, resolveTaskDisplayName(mapped));
    this.cacheJobDelivery(mapped.id, mapped.delivery);
    // 换挡（applyCronModelFallback → updateJob）就是走这条路改的 payload.model，
    // 缓存必须跟着走，否则下一轮 turn 起飞时 seed 的还是旧模型。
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
  }

  async listJobs(): Promise<ScheduledTask[]> {
    const jobs = await this.listGatewayJobs();
    const tasks = jobs.filter(job => !isInternalScheduledTaskJob(job)).map(mapGatewayJob);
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
      return snapshot.load() ?? [];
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
    return raw ? mapGatewayJob(raw) : null;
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
    return mapGatewayJob(job);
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
      this.lastModelAutoRetryAtMs.delete(id);
      this.preflightCheckedNextRunAtMs.delete(id);
      this.timeoutRetryAttempts.delete(id);
    }
    return {
      found: result?.found ?? false,
      cancelled: result?.cancelled ?? false,
      reason: result?.reason,
    };
  }

  async runJob(id: string): Promise<void> {
    const client = await this.client();
    await client.request('cron.run', { id });
    // The gateway enqueues the run and returns immediately. Poll right away
    // and keep a fast cadence briefly so renderers see the running state and
    // the finished run without waiting for the regular poll interval.
    this.fastPollUntilMs = Date.now() + CronJobService.MANUAL_RUN_BOOST_MS;
    void this.pollOnce().finally(() => this.scheduleNextPoll());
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
   * 兜底换模型之后补一句「换过了」。
   *
   * 刷新任务列表只解决「显示的是新模型」，解决不了「我知道它被换过」——
   * 自动触发的那一轮没有手动运行那样的返回值，渲染层凭空看到模型变了。用户
   * 2026-09-25 的要求正是这一句：模型报错要提示「当前模型报错，已自动切换成
   * 其他模型」。只发提示，不重复刷新（换模型那一步已经 refreshRenderers 过）。
   */
  notifyModelAutoSwitched(event: ScheduledTaskModelAutoSwitchEvent): void {
    // 先把「换过了、从谁换到谁」写进任务本身（见 ScheduledTaskPayload 的
    // modelAutoSwitchFrom / modelAutoSwitchTo）：执行前检查靠它判断「原模型是不是
    // 恢复可用了、该不该换回去」（restoreAutoSwitchedModel）。
    //
    // 只发 IPC 是不够的 —— 那只是一次性提示，重启 app 之后就丢了，换回逻辑也就
    // 无从判断该不该动手。
    void this.recordModelAutoSwitch(event).catch(error => {
      console.warn(
        '[CronJobService] failed to record the model auto-switch:',
        event.jobId,
        error,
      );
    });
    BrowserWindow.getAllWindows().forEach(window => {
      if (!window.isDestroyed()) {
        window.webContents.send(IpcChannel.ModelAutoSwitched, event);
      }
    });
  }

  /**
   * 把「这个任务现在用的模型是自动换来的、原来是谁」写进任务 payload。
   *
   * 这份记录只服务于「原模型恢复后换回」（见 restoreAutoSwitchedModel）——
   * **界面不读它**：模型胶囊一直如实显示 payload.model，也就是引擎实际在跑的那个。
   *
   * 写完必须 refreshRenderers：兜底那一步也刷过任务列表（main.ts 的
   * applyCronModelFallback 换完模型就刷），但**那一次推送里还没有这两个字段** ——
   * 不补一次，任务列表要等下一轮 15 秒轮询才拿到完整状态。
   *
   * 引擎会把这两个字段原样留着：mergeCronPayload 合并同 kind 的 patch 时走
   * `{...existing}`，未知字段既不过滤也不做 schema 校验（payload 里的
   * toolsAllowIsDefault 是同一个口子上的先例）。
   */
  private async recordModelAutoSwitch(event: ScheduledTaskModelAutoSwitchEvent): Promise<void> {
    const job = await this.getJobRaw(event.jobId);
    if (!job || job.payload.kind !== PayloadKind.AgentTurn) return;
    const payload = mapGatewayPayload(job.payload);
    if (payload.kind !== PayloadKind.AgentTurn) return;
    const from = event.fromModel.trim();
    const to = event.toModel.trim();
    if (!from || !to) return;
    // [S2b/P-04] 改存 kv（引擎闭环 schema 拒收 payload 未知字段——写 payload 永远不生效）
    const db = this.getLedgerDb();
    if (!db) {
      console.warn('[CronJobService] model switch ledger DB not available; switch record lost');
      return;
    }
    const existing = readModelSwitch(db, event.jobId);
    if (existing && existing.from === from && existing.to === to) return;
    writeModelSwitch(db, event.jobId, { from, to, at: Date.now() });
    this.refreshRenderers();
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
    this.lastModelAutoRetryAtMs.clear();
    this.timeoutRetryAttempts.clear();
    // 排队中的限流重试一并撤掉：轮询停了就没人再观察状态，让定时器悬着只会在
    // 引擎早关掉之后凭空触发一次 cron.run。
    this.preflightCheckedNextRunAtMs.clear();
    this.jobNameCache.clear();
    this.jobDeliveryCache.clear();
    this.jobModelCache.clear();
    this.runningJobIds.clear();
    this.fastPollUntilMs = 0;
    this.firstPollDone = false;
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
            // 顺序不能倒：钩子会改任务状态（换模型写回 payload），事后算判据就不是
            // 当时那一轮的原貌了。
            this.logAutoRetryDecision(job, task);
            this.maybeAutoRetryModelUnavailable(job, task);
            // 超时那条（BUG-004，2026-11-03）排在最后：判据（timeoutFailure.ts）已
            // 显式排除前三条的领地，这里只是兜底「时长贴上限 + 引擎说不出原因」的
            // 那一种 —— 同模型重跑，不碰任务配置。成功清零也在这一跳里做。
            this.maybeAutoRetryTimedOutRun(job, task);
            // [2026-11-09] 重启后丢播报对账：跳变分支兜「本进程活着但 ws 短暂断开
            // 时引擎（热）重启」的丢事件形态；跨进程丢事件（事件早于 ws 握手）由
            // 首轮分支那道例外补。钩子自带五层幂等闸，重复观察无害。
            this.maybeReconcileInterruptedRun(job, task);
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
        this.maybeCheckModelBeforeRun(job);
      }

      const currentIds = new Set(visibleJobs.map(job => job.id));
      for (const knownId of this.lastKnownStates.keys()) {
        if (!currentIds.has(knownId)) {
          this.lastKnownStates.delete(knownId);
          this.lastKnownRunAtMs.delete(knownId);
          this.preflightCheckedNextRunAtMs.delete(knownId);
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
   * Check the job's model shortly BEFORE its next scheduled run, so a model the
   * catalog no longer lists is switched to a usable one ahead of time instead of
   * being discovered by a failed run.
   *
   * Why before rather than after (2026-09-27 user requirement, verbatim: "定时任务
   * 执行之前就做两件事：1.模型是否存在可用，如果可以那么展示模型。2.不可用展示
   * auto"; 0928 定死兜底口径: "如果模型没报错按照模型的加载不要走 auto，只有异常才
   * 走 auto"): the failure path below costs a whole schedule cycle — the job runs on
   * the dead model, fails, and only then gets switched, so the user sees a failed
   * run and a wrong model name in the meantime. Checking inside the pre-run window
   * makes the switch land before the run starts, and the switch **writes back a
   * concrete model ref** (main.ts's applyCronModelFallback), so the job always
   * carries a definite model name — it never sits on "Auto" with no way back.
   *
   * Only jobs whose next run is imminent are checked, and each upcoming run is
   * checked at most once (`preflightCheckedNextRunAtMs`), so this neither polls
   * the catalog constantly nor re-checks a job that just got fixed.
   */
  private maybeCheckModelBeforeRun(job: GatewayJob): void {
    const hook = this.onRunPreflightModelCheck;
    if (!hook || !job.enabled) return;
    // A run in flight already read its payload; the switch would only apply to
    // the run after it, which the next poll will see with a fresh nextRunAtMs.
    if (job.state.runningAtMs) return;
    // 只管用户创建的 agentTurn 任务：引擎内置的 heartbeat /
    // skillCollectionReview 本来就不带 model 字段（它们不走这条模型路径），
    // 给它们补模型是纯粹的误伤。
    if (job.payload.kind !== 'agentTurn') return;
    // 空 model 照样交下去。任务表单里模型是必填的（TaskForm 的
    // scheduledTasksFormValidationModelRequired，且它那个 ModelSelector 连 auto
    // 项都没有），用户根本造不出"故意不钉模型"的任务 —— 所以空 model 只可能是
    // 旧版兜底把 payload.model 清空（写 { model: null }）留下的**损坏态**，而
    // 那种任务恰恰最需要被捞回来：清空以后模型名就永久丢了，没有任何别的机制能
    // 把它找回来。早退等于把它钉死在 Auto 上（2026-09-28 用户报障的成语任务
    // 20:13 被清空、到次日一直显示 Auto）。判据详见 libs/cronModelFallback.ts
    // 的文件头。
    const modelRef = job.payload.model?.trim() || '';
    const nextRunAtMs = job.state.nextRunAtMs;
    if (!nextRunAtMs) return;
    // Negative deltas (overdue, or a run the engine has not started yet) count as
    // imminent on purpose: that is exactly the moment worth fixing.
    if (nextRunAtMs - Date.now() > CronJobService.PREFLIGHT_WINDOW_MS) return;
    if (this.preflightCheckedNextRunAtMs.get(job.id) === nextRunAtMs) return;
    this.preflightCheckedNextRunAtMs.set(job.id, nextRunAtMs);
    // 先看能不能把原模型换回来（见 restoreAutoSwitchedModel）：换回来了 hook 自然
    // 判它可用 → keep；换不动（原模型还没恢复）就照旧交给 hook 兜底。顺序不能反
    // —— 反了 hook 会先对着兜底模型判一次，维持现状。
    //
    // catch 在 then **前面**：换回那一步万一抛错（读目录、写任务都可能失败），
    // 也要照旧把任务交给 hook —— 漏掉这次调用等于让这一轮的执行前检查整轮消失，
    // 比"没换回原模型"严重得多。
    void this.restoreAutoSwitchedModel(job)
      .catch((error) => {
        console.warn(
          '[CronJobService] restoring the original model failed:',
          job.id,
          error,
        );
      })
      .then(() => hook({ jobId: job.id, modelRef }))
      .catch((error) => {
        console.warn('[CronJobService] run-preflight model check failed:', job.id, error);
      });
  }

  /**
   * 任务原先钉住的模型在服务端目录里又出现了 → 换回去（2026-09-28 用户拍板：
   * 原模型恢复后「要，自动换回」）。
   *
   * 只管「自动切换态」的任务，判据是 `model` 正好还是当初兜底换上的 `to`：用户
   * 自己改过模型（`model !== to`）就不插手 —— 那是他的决定。
   *
   * 换回后**不删**那两条标记：判据是「`model` 还等于 `to` 吗」，换回后自然不成立
   * （`model` 已经变回 `from`），所以不需要任何清理逻辑。界面一直如实显示
   * payload.model，换回后胶囊也就跟着显示回原模型名。
   *
   * 目录判据与 main.ts 的 getAutoFailoverAvailableModelIds 同源（都走
   * getAllServerModelMetadata），短 id 也共用 normalizeModelIdForFailover 归一化，
   * 免得两边对「这个模型还在不在」给出不同答案。
   */
  /**
   * [P-05/S2a] 2026-10-21：原模型失败形态是否已解除——换回前置判定。
   *
   * 此前换回只判「from 在目录」，不看当初**为什么**换走。预扣费 403（余额够别的
   * 不够这轮）触发换便宜模型后，原模型一直在目录——原失败形态（403）可能还没解除
   * 就被换回，形成 失败→换→成功→换回→再失败 的循环。此判据修复后：
   * - 403/配额类：proxy TTL 窗口内无该模型的新 403 证据
   * - 上下文溢出类：该 job 无溢出失败史（consecutiveErrors 为 0 或 lastError 非溢出）
   * - 无法判定时不换回（保守方向：宁可停在便宜模型——用户至少能跑）
   */
  private hasOriginalFailureResolved(job: GatewayJob, _from: string): boolean {
    // 引擎侧最近一轮的失败信息
    const lastError = job.state.lastError ?? '';
    const lastErrorReason = job.state.lastErrorReason ?? '';

    // 上下文溢出：job 最近失败仍是溢出 → 未解除
    if (isScheduledTaskContextOverflowError(lastError)) return false;

    // 403/配额：proxy 证据窗口内有 preDeductionShortOfBalance → 未解除
    // （proxy 证据是全局单槽、5 分钟 TTL——保守版只看有无证据，不看归属；
    //  C2 改多槽后可精确到模型）
    const proxyEvidence = peekRecentOpenClawTokenProxyQuotaError();
    if (proxyEvidence?.preDeductionShortOfBalance === true) return false;

    // 限流：引擎最近失败理由是 rate_limit → 未解除（虽然限流不该换模型——
    // 但兜底换过的任务，原模型限流也可能未解除）
    if (lastErrorReason === 'rate_limit') return false;

    // 其余形态（目录刷新/上游 404/模型下架后恢复）：无活跃失败信号 → 视为解除。
    // consecutiveErrors > 0 说明还在失败周期内，保守不换回。
    if ((job.state.consecutiveErrors ?? 0) > 0) return false;

    return true;
  }

  private async restoreAutoSwitchedModel(job: GatewayJob): Promise<void> {
    if (job.payload.kind !== PayloadKind.AgentTurn) return;
    const payload = mapGatewayPayload(job.payload);
    if (payload.kind !== PayloadKind.AgentTurn) return;
    // [S2b/P-04] 改读 kv（引擎 schema 拒收那两个字段，payload 里读不到）
    const db = this.getLedgerDb();
    if (!db) return;
    const switchRecord = readModelSwitch(db, job.id);
    if (!switchRecord) return;
    const from = switchRecord.from.trim();
    const to = switchRecord.to.trim();
    if (!from || !to) return;
    if ((payload.model?.trim() || '') !== to) return;
    const models = getAllServerModelMetadata();
    if (!models.length) return;
    const fromId = normalizeModelIdForFailover(from);
    if (!fromId) return;
    if (!models.some(model => model.modelId === fromId)) return;
    // [P-05/S2a] 换回前置判定：原失败形态已解除才换（防 失败→换→成功→换回→再失败 循环）
    if (!this.hasOriginalFailureResolved(job, from)) {
      console.log(
        `[CronJobService] run-preflight: the original model "${from}" is back in the catalog, ` +
          `but its failure mode is not resolved; staying on "${to}" for job ${job.id}`,
      );
      return;
    }
    await this.updateJob(job.id, { payload: { ...payload, model: from } });
    const ledgerDb = this.getLedgerDb();
    if (ledgerDb) clearModelSwitch(ledgerDb, job.id);
    console.log(
      `[CronJobService] run-preflight: the original model "${from}" is back in the catalog → ` +
        `restored job ${job.id} (was on "${to}")`,
    );
    this.refreshRenderers();
  }

  /**
   * 定时任务失败后的**自动重试判定汇总**（2026-10-15 加，纯日志，不改行为）。
   *
   * 为什么需要它：这一轮「定时任务报错了、为什么没有自动重试」查了很久，症结就是
   * 判据散在下面几条钩子里、而且**全是静默早退** ——
   *   - maybeAutoRetryModelUnavailable：`if (!lastError || !isScheduledTaskModelUnavailableError(...)) return;`
   *   - maybeScheduleRateLimitRetry：`if (!isScheduledTaskRateLimitError(...)) return;`
   * 一条 context overflow 的失败（模型在目录里、不限流、不欠费）**两条钩子都不认**，
   * 于是日志里一个字都没有，任务就那么躺着失败，看起来像「自动重试整个没生效」。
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
   * 「任何报错兜底」的领地判定（2026-11-11 用户拍板，原话「只要任何报错就给我切换
   * 模型，重试」）—— 供 maybeAutoRetryModelUnavailable 的 catch-all 分支与
   * logAutoRetryDecision **共用**（判据逐字同源，否则汇总日志会撒谎）。
   *
   * 语义：凡是 model-unavailable / context-overflow 两条既有判据**不认领**、且不落
   * 在下面这些「换模型救不了/不该换」的领地里的失败，一律接走换模型 + 重跑
   * （main 侧 applyCronModelFallback 走 forceModelSwitch，跳过 retry-current）。
   * 用户要的就是这个：失败原因判不出来（引擎洗过的模板、上游换新判词、未知形态）
   * 时，宁可换一个模型马上再跑，也不要躺在原模型上等下一个调度周期。
   *
   * 排除清单（每条都是「换模型解决不了」或「另有归属」，不是偷懒）：
   *   1. **真欠费**（isLobsterAIQuotaExhaustedError）：余额是账户状态，换哪个模型
   *      都回同一句 403；接走只会把任务钉的模型在候选链里白churn一遍再 give-up，
   *      任务模型还被改得面目全非（0927 定案口径）。
   *   2. **重启打断**（CronRunInterruptedByRestart）：进程死因，模型无罪 —— 下一轮
   *      调度照常跑，播报补偿另有 maybeReconcileInterruptedRun 负责。
   *   3. **超时且同模型重跑额度未用尽**：超时是 BUG-004（2026-11-03 用户拍板：
   *      「自动重试3次，还是不行停止」）的领地，同模型重跑本身就是对症处置
   *      （NOT-switchable 清单里 timeouts 榜上有名）。额度用尽后这里**会**接手换
   *      模型 —— 3 次同模型都救不回来，就该换一个了。
   * 限流**不排除**：引擎内部退避（≤3）用尽后落到 lastError 的限流文案会进这里，
   * 而限流是按模型计的 TPM，换模型正是解 —— 与对话侧 SWITCHABLE_FAILOVER_REASONS
   * 同口径。
   */
  private isCatchAllModelFallbackEligible(job: GatewayJob, task: ScheduledTask): boolean {
    const lastError = task.state.lastError;
    if (!lastError?.trim()) return false;
    if (isLobsterAIQuotaExhaustedError(lastError)) return false;
    if (classifyErrorKey(lastError) === CoworkErrorI18nKey.CronRunInterruptedByRestart) {
      return false;
    }
    const timedOut = isScheduledTaskTimeoutFailure({
      lastError,
      durationMs: task.state.lastDurationMs,
      timeoutSeconds:
        task.payload.kind === 'agentTurn' && typeof task.payload.timeoutSeconds === 'number'
          ? task.payload.timeoutSeconds
          : null,
      evidence: {
        preDeductionShortOfBalance:
          peekRecentOpenClawTokenProxyQuotaError()?.preDeductionShortOfBalance === true,
        endpointClosed: !!peekFreshOpenClawTokenProxyEndpointClosedError(),
      },
    });
    if (timedOut && (this.timeoutRetryAttempts.get(job.id) ?? 0) < CronJobService.TIMEOUT_RETRY_MAX_ATTEMPTS) {
      return false;
    }
    return true;
  }

  private logAutoRetryDecision(job: GatewayJob, task: ScheduledTask): void {
    if (task.state.lastStatus !== TaskStatus.Error) return;
    const lastError = task.state.lastError ?? '';
    const lastErrorReason = job.state.lastErrorReason ?? null;
    // 判据与两条钩子**逐字同源**（同一对函数、同一份 proxy 证据），不另立一套 ——
    // 这里算出来的结论必须就是钩子会算出来的结论，否则日志会撒谎。
    const quotaEvidence = {
      preDeductionShortOfBalance:
        peekRecentOpenClawTokenProxyQuotaError()?.preDeductionShortOfBalance === true,
      endpointClosed: !!peekFreshOpenClawTokenProxyEndpointClosedError(),
    };
    const modelUnavailable = !!lastError
      && isScheduledTaskModelUnavailableError(lastError, quotaEvidence);
    const rateLimit = isScheduledTaskRateLimitError(lastError, lastErrorReason);
    const contextOverflow = !!lastError && isScheduledTaskContextOverflowError(lastError);
    // BUG-004（2026-11-03）第四条钩子：超时重跑（maybeAutoRetryTimedOutRun）。
    // 判据同源（isScheduledTaskTimeoutFailure 内部先排除前三条的领地）。
    const timeoutSeconds =
      task.payload.kind === 'agentTurn' && typeof task.payload.timeoutSeconds === 'number'
        ? task.payload.timeoutSeconds
        : null;
    const timedOut = isScheduledTaskTimeoutFailure({
      lastError,
      durationMs: task.state.lastDurationMs,
      timeoutSeconds,
      // 同一份证据必须传给超时判据：它在内部靠它把 modelUnavailable 的领地让出来，
      // 否则日志会出现「timedOut=true」而钩子按 modelUnavailable 动手的两套说法。
      evidence: quotaEvidence,
    });
    const errorKey = classifyErrorKey(lastError);
    // 任何报错兜底（2026-11-11）：判据与钩子共用 isCatchAllModelFallbackEligible，
    // 但在 model-unavailable / context-overflow 已认领时不再重复计数（谁先认领
    // 谁接手，reason 里体现的就是那一条）。
    const anyError = !modelUnavailable && !contextOverflow
      && this.isCatchAllModelFallbackEligible(job, task);
    const handled = modelUnavailable || rateLimit || contextOverflow || timedOut || anyError;
    console.log(
      `[CronJobService] job ${job.id} run failed → auto-retry decision: `
      + `handled=${handled} modelUnavailable=${modelUnavailable} rateLimit=${rateLimit} `
      + `contextOverflow=${contextOverflow} timedOut=${timedOut} anyError=${anyError} `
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
   * Mirror the manual retry path when a run fails with an error **a model switch can
   * rescue**: the engine's config-synced allowlist can lag behind the server model
   * catalog, so engine-triggered runs keep failing while a manual retry (which
   * refreshes the catalog + syncs config first) succeeds. Hand the job to the hook
   * once per cooldown window so the system performs that retry itself; a genuinely
   * dead model is left to the existing UI guidance.
   *
   * 2026-10-15 起这条钩子收**两种**形态（判据见下面两条，互不重叠）：
   *   ① `model-unavailable`：模型被拿走 / 目录 stale（原语义）；
   *   ② `context-overflow`：这一轮的 prompt 撑爆了模型的上下文窗口。
   * ② 的现场（会话 97eccf36 / 任务 7a8de524，手动运行的那一轮）：33 秒落 error，
   * 错误原文 `Context overflow: prompt too large for the model.`，之后**两条既有
   * 钩子都不认它**（模型在目录里、也没限流），自动重试整个没发生 —— 用户原话：
   * 「对定时任务都有自动重试3次不行，自动切换其他模型的啊」。② 与 ① 共用这条
   * 换模型骨架是刻意的：撑爆窗口的是会话自己的历史，同模型重跑必然同败，能救的
   * 只有换一个 contextWindow 更大的候选（引擎那侧的结论也是
   * `suggestedAction=reset_or_new`）。所以调用方必须让它跳过 retry-current
   *（reason 一路传到 main 侧 applyCronModelFallback）。
   *
   * 2026-11-11 加第三种 `any-error`（用户拍板：「只要任何报错就给我切换模型，
   * 重试」）：①② 都不认领、又不落在「换模型救不了」领地（真欠费 / 重启打断 /
   * 超时重跑额度未用尽）的失败，也走这条出口换模型重跑 —— 排除清单与理由见
   * isCatchAllModelFallbackEligible。现场正是本分支要堵的洞（诊断包 8d471d3d）：
   * 上游对 glm-5.1 回 `400 The model glm-5.1 has been offline`，旧判词一个不认，
   * 任务躺在死模型上到下一个调度周期。
   */
  private maybeAutoRetryModelUnavailable(job: GatewayJob, task: ScheduledTask): void {
    const hook = this.onModelUnavailableFailure;
    if (!hook || !job.enabled) return;
    const lastError = task.state.lastError;
    // proxy 的证据与 lastError 是同一次失败的两种记录：引擎把上游 403 原文洗成
    // `LLM request failed.` 的那一轮（出口见 resolveOpenClawRuntimeError），只有
    // proxy 还留着「余额够别的、只是不够这一轮」这个事实。不传它，整个换模型环节
    // 对那一轮就是失效的 —— 2026-10-13 客户机实测：同一任务相邻两轮，拿到原文的
    // 那轮自动换了便宜模型并跑通，只拿到 `LLM request failed.` 的那轮直接失败。
    const modelUnavailable = !!lastError && isScheduledTaskModelUnavailableError(lastError, {
      preDeductionShortOfBalance:
        peekRecentOpenClawTokenProxyQuotaError()?.preDeductionShortOfBalance === true,
      // 上游把模型 endpoint 关了（2026-11-05 诊断包 058d3126）：`lastError` 里只有
      // 引擎洗过的 schema 模板，判不出面别，全靠这份证据让换模型闸认领。
      endpointClosed: !!peekFreshOpenClawTokenProxyEndpointClosedError(),
    });
    // 两种形态互斥（上下文溢出的原文既不是 ModelNotFound 也不是限流），所以谁先谁后
    // 无所谓；写成两段只为让「它为什么接手」在日志里一眼可辨（reason 会一起打出去）。
    const contextOverflow = !modelUnavailable
      && isScheduledTaskContextOverflowError(lastError);
    // 任何报错兜底（2026-11-11 用户拍板：「只要任何报错就给我切换模型，重试」）：
    // 前两条都不认领、又不落在「换模型救不了」的领地（真欠费 / 重启打断 / 超时
    // 重跑额度未用尽，判据与排除理由见 isCatchAllModelFallbackEligible）→ 也接走，
    // reason=any-error，main 侧据此 forceModelSwitch 直接换模型重跑。本事故的教训
    // 正是它要堵的洞：上游给「模型下线」换了第三种判词（The model X has been
    // offline），两条既有判据全哑火，任务躺在死模型上不动（诊断包 8d471d3d）。
    const anyError = !modelUnavailable && !contextOverflow
      && this.isCatchAllModelFallbackEligible(job, task);
    if (!modelUnavailable && !contextOverflow && !anyError) return;
    const reason = contextOverflow
      ? 'context-overflow' as const
      : anyError
        ? 'any-error' as const
        : 'model-unavailable' as const;
    // 这里**不**放宽空 model（对比 maybeCheckModelBeforeRun 那一处）：这个钩子
    // 只在任务报了"模型不可用"之后才接手，而空 model 的任务走的是引擎的 auto
    // 路由 —— 那一轮不会报 model not allowed（实机：成语任务被清空后每轮都跑
    // 成功，只是界面显示 Auto）。空 model 的捞回交给运行前的
    // maybeCheckModelBeforeRun，它本来就在下一轮开始前动手术。留着这道闸还能
    // 保住另一件事：**非 agentTurn 的任务**（引擎内置的 heartbeat /
    // skillCollectionReview）不掺和这条模型路径。
    const modelRef = task.payload.kind === 'agentTurn' ? task.payload.model?.trim() || '' : '';
    if (!modelRef) return;
    // 上下文溢出用**短冷却**：它要的是「换一个候选马上再跑一次」，而换模型本身要
    // 花一轮运行的时间（几十秒）—— 10 分钟那样等下去，用户看到的还是「任务失败
    // 之后半天没动静」。10 分钟那条保留给模型不可用**和 any-error**：两种形态下
    // 候选链都常要连着换好几个，慢一点是刻意的（避免短时间内把任务模型反复改写）。
    const cooldownMs = contextOverflow
      ? CronJobService.CONTEXT_OVERFLOW_RETRY_COOLDOWN_MS
      : CronJobService.MODEL_RETRY_COOLDOWN_MS;
    const lastRetryAtMs = this.lastModelAutoRetryAtMs.get(job.id) ?? 0;
    if (Date.now() - lastRetryAtMs < cooldownMs) {
      // 判据命中了、却被冷却挡下 —— 这也是「为什么没自动重试」的一种答案，
      // 而且是最容易被误读成「兜底没生效」的一种（汇总日志里 handled=true 却
      // 什么都没发生）。记下还剩多久，别让它继续静默。
      const waitMs = cooldownMs - (Date.now() - lastRetryAtMs);
      console.log(
        `[CronJobService] job ${job.id} failed with ${reason} but is inside the auto-retry cooldown `
        + `(${Math.ceil(waitMs / 1000)}s left); not triggering another re-run.`,
      );
      return;
    }
    this.lastModelAutoRetryAtMs.set(job.id, Date.now());
    console.log(
      `[CronJobService] job ${job.id} failed with ${reason} → asking the host to refresh the catalog `
      + `and re-run it on another model (current model "${modelRef}").`,
    );
    void hook({ jobId: job.id, modelRef, reason }).catch(error => {
      console.warn(`[CronJobService] ${reason} auto retry failed:`, job.id, error);
    });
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
   * 与前三条钩子的分工：
   *   - maybeAutoRetryModelUnavailable：会**换模型**（模型真没了/上下文撑爆，重跑
   *     同模型没意义）；
   *   - 限流：引擎已自带退避（30s/60s/5m ≤3，App 侧补跑已于 [ST-T205] 退役）；
   *   - 本条：超时**不换模型**（任务里钉的是用户自己选的模型；且 coworkAutoFailover
   *     的 NOT-switchable 清单里 timeouts 榜上有名，切了只会抖），同模型重跑 ——
   *     超时的常见成因是模型当轮卡死/上游抖动，原样再跑一次本身就是对症处置。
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


}
