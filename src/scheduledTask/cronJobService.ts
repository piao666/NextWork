import { BrowserWindow } from 'electron';

import { LOCAL_ACCOUNT_OWNER_KEY } from '../main/accountOwner';
import {
  isManagedSessionKey,
  parseChannelSessionKey,
} from '../main/libs/openclawChannelSessionSync';
import { normalizeModelIdForFailover } from '../main/libs/agentEngine/coworkAutoFailover';
import { getAllServerModelMetadata } from '../main/libs/claudeSettings';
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
import { isScheduledTaskModelUnavailableError } from './modelUnavailable';
import { resolveCronSessionTargetFix } from './sessionTargetPolicy';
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
  lastDurationMs?: number;
  consecutiveErrors?: number;
  /** Delivery status from the last run. */
  lastDeliveryStatus?: string;
  /** Delivery error message from the last run. */
  lastDeliveryError?: string;
}

interface GatewayJob {
  id: string;
  name: string;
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
  runAtMs?: number;
  durationMs?: number;
  jobName?: string;
  summary?: string;
  deliveryStatus?: string;
  deliveryError?: string;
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
 * 定时任务的账号归属来源。
 *
 * 引擎侧的 cron_jobs 只有 store_key（home 路径）这一个归属维度，cron.list 也不接受
 * 账号参数，所以"这条任务属于哪个登录账号"只能由 app 侧记录与判定 —— 过滤因此发生在
 * 本服务内，而不是在网关查询里。
 *
 * 缺席（undefined）时整个过滤自动关闭，行为与加隔离之前完全一致 —— 这是测试与
 * 未接入主进程的场景所依赖的默认值。
 */
export interface ScheduledTaskOwnerScope {
  /** 当前登录账号的归属键；未登录返回 LOCAL_ACCOUNT_OWNER_KEY。 */
  getOwnerAccountKey(): string;
  /** 已登记的任务归属；本地库读取失败时应返回空 Map 而不是抛错。 */
  loadOwners(): Map<string, string>;
  /** 登记归属（存量任务首次被读到时就地认领，以及新建任务时写入）。 */
  saveOwners(entries: ReadonlyArray<readonly [string, string]>): void;
}

/**
 * 定时任务列表的本地快照（2026-09-27）。
 *
 * 任务本体在引擎侧（cron_jobs），app 每次启动都要等引擎冷启 + gateway client 握手
 * 才读得到列表——期间渲染层只能显示「定时任务服务正在启动...」，而用户对这块的预期
 * 是"打开就有"（1.0 时代任务存在本地，确实打开就有）。折中做法：每次成功读到列表
 * 就存一份，引擎没就绪时先把上一份显示出来，等 gateway client 连上再接轮询覆盖。
 *
 * 按 ownerKey 分桶，与 ownerScope 同一把钥匙——否则换账号会看到上一个账号的任务
 * （0925 修过的那类问题，见 ScheduledTaskOwnerScope）。
 */
export interface ScheduledTaskSnapshotStore {
  load(ownerKey: string): ScheduledTask[] | null;
  save(ownerKey: string, tasks: ScheduledTask[]): void;
}

interface CronJobServiceDeps {
  getGatewayClient: () => GatewayClientLike | null;
  ensureGatewayReady: () => Promise<void>;
  appDataName?: string;
  /** 账号归属过滤；缺席 = 不做过滤。见 ScheduledTaskOwnerScope。 */
  ownerScope?: ScheduledTaskOwnerScope;
  /** 列表的本地快照；缺席 = 引擎没起来时列表仍为空。见 ScheduledTaskSnapshotStore。 */
  taskSnapshot?: ScheduledTaskSnapshotStore;
  /** Auto-retry hook for model-unavailable run failures (see field docs). */
  onModelUnavailableFailure?: (info: {
    jobId: string;
    modelRef: string;
  }) => Promise<boolean>;
  /** Pre-run model check hook (see field docs): invoked shortly BEFORE a job's
   *  next scheduled run so a model that is already known to be unavailable gets
   *  switched to a usable one before the run can fail on it. */
  onRunPreflightModelCheck?: (info: {
    jobId: string;
    modelRef: string;
  }) => Promise<boolean>;
}

/** Delivery routing summary cached per job for synchronous lookups. */
export interface ScheduledTaskJobDelivery {
  mode: DeliveryModeType;
  channel?: string;
  /**
   * IM 投递目标（peer id）与账号。
   * `resolveOrCreateCronSession` 靠它把「结果投递到 IM」的 run 归属到那条会话，
   * 从而让 run 的实时事件落到用户正在看的对话里；只留 mode/channel 就没法定位。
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

const MAC_APP_DATA_PATH_RE = new RegExp(
  `(Library[\\\\/]Application Support[\\\\/])(?:${APP_DATA_ALIAS_PATTERN})(?=[\\\\/]openclaw[\\\\/]state(?:[\\\\/]|$))`,
  'g',
);
const WINDOWS_APP_DATA_PATH_RE = new RegExp(
  `(AppData[\\\\/]Roaming[\\\\/])(?:${APP_DATA_ALIAS_PATTERN})(?=[\\\\/]openclaw[\\\\/]state(?:[\\\\/]|$))`,
  'g',
);
const LINUX_APP_DATA_PATH_RE = new RegExp(
  `(\\.config[\\\\/])(?:${APP_DATA_ALIAS_PATTERN})(?=[\\\\/]openclaw[\\\\/]state(?:[\\\\/]|$))`,
  'g',
);

export function normalizeScheduledTaskRuntimePaths(text: string, appDataName = 'NextWork'): string {
  if (!text) return text;
  return text
    .replace(MAC_APP_DATA_PATH_RE, `$1${appDataName}`)
    .replace(WINDOWS_APP_DATA_PATH_RE, `$1${appDataName}`)
    .replace(LINUX_APP_DATA_PATH_RE, `$1${appDataName}`);
}

export function isInternalScheduledTaskJob(job: InternalScheduledTaskCandidate): boolean {
  const description = job.description?.trim() ?? '';
  if (description.startsWith(InternalTaskMarker.MemoryCoreManagedDescriptionPrefix)) {
    return true;
  }

  const payload = job.payload;
  if (
    payload?.kind === OpenClawSystemPayloadKind.Heartbeat ||
    payload?.kind === OpenClawSystemPayloadKind.SkillCollectionReview
  ) {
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
  if (filter?.status && run.status !== filter.status) return false;
  const startedAtMs = Date.parse(run.startedAt);
  if (Number.isFinite(startedAtMs)) {
    if (filter?.startDate) {
      const startMs = new Date(filter.startDate + 'T00:00:00').getTime();
      if (Number.isFinite(startMs) && startedAtMs < startMs) return false;
    }
    if (filter?.endDate) {
      // 结束日要包含整天：用「次日零点」而不是「当日 23:59:59」。
      // 后者会漏掉 23:59:59.001–23:59:59.999 之间开始的 run，遇上夏令时切换的
      // 日子（某天不是 24 小时）还会算歪；setDate 走本地日历进位，两个问题一起解决。
      // 移植自上游 9aaba1dec。
      const end = new Date(filter.endDate + 'T00:00:00');
      end.setDate(end.getDate() + 1);
      const endMs = end.getTime();
      if (Number.isFinite(endMs) && startedAtMs >= endMs) return false;
    }
  }
  return true;
}

// Engine delivery-channel resolution failure text (channel-selection.ts):
// "Channel is required (no configured channels detected). ...". For jobs
// without an explicit delivery target the engine never fills lastDeliveryError
// (delivery is "not-requested" in engine state), so the error===deliveryError
// check in isDeliveryOnlyError can never fire; match the text directly instead.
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
 * never picked a channel/conversation). Two shapes:
 * - the engine's channel-resolution failure text (none-mode jobs and
 *   no-target announce jobs never get deliveryError filled);
 * - error === deliveryError (delivery fields filled — pure delivery failure).
 * For jobs WITH an explicit target this returns false: the user asked for a
 * notification that never arrived, which must stay visible as a failure.
 */
function isNoTargetDeliveryFailure(opts: {
  error?: string | null;
  ctx: DeliveryFailureContext;
  deliveryOnlyError: boolean;
}): boolean {
  if (opts.ctx.mode === DeliveryMode.Webhook) return false;
  if (opts.ctx.hasExplicitTarget) return false;
  if (opts.deliveryOnlyError) return true;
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
    ...(payload.modelAutoSwitchFrom
      ? { modelAutoSwitchFrom: payload.modelAutoSwitchFrom }
      : {}),
    ...(payload.modelAutoSwitchTo ? { modelAutoSwitchTo: payload.modelAutoSwitchTo } : {}),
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
    ...(typeof delivery.bestEffort === 'boolean' ? { bestEffort: delivery.bestEffort } : {}),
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
  const deliveryOnly = Boolean(
    state.lastError &&
    (state.lastRunStatus ?? state.lastStatus) === GatewayStatus.Error &&
    state.lastError === state.lastDeliveryError,
  );
  let suppressedToSuccess = false;
  if (
    lastStatus === TaskStatus.Error &&
    isNoTargetDeliveryFailure({ error: state.lastError, ctx, deliveryOnlyError: deliveryOnly })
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
    return { kind: PayloadKind.SystemEvent, text: payload.text };
  }
  if (payload.kind === PayloadKind.AgentTurn) {
    return {
      kind: PayloadKind.AgentTurn,
      message: payload.message,
      ...(typeof payload.timeoutSeconds === 'number'
        ? { timeoutSeconds: payload.timeoutSeconds }
        : {}),
      ...(payload.model ? { model: payload.model } : {}),
      ...(payload.modelAutoSwitchFrom ? { modelAutoSwitchFrom: payload.modelAutoSwitchFrom } : {}),
      ...(payload.modelAutoSwitchTo ? { modelAutoSwitchTo: payload.modelAutoSwitchTo } : {}),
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

  return {
    id: job.id,
    name: job.name,
    description: job.description ?? '',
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
  delivery?: DeliveryModeType | GatewayDelivery,
): ScheduledTaskRun {
  let status =
    entry.action && entry.action !== 'finished'
      ? TaskStatus.Running
      : (mapGatewayResultStatus(entry.status) ?? TaskStatus.Error);

  // Same downgrade rule as mapGatewayTaskState: jobs without an explicit
  // delivery target (mode=none, or announce defaulting to "channel: last")
  // must not show delivery failures as failed runs — the agent turn completed
  // and the user never picked a channel to be notified through. Jobs with an
  // explicit target keep the failure and the raw error text.
  const ctx = resolveDeliveryFailureContext(delivery);
  const deliveryOnly = Boolean(
    entry.error &&
    entry.status === GatewayStatus.Error &&
    entry.error === entry.deliveryError,
  );
  if (
    status === TaskStatus.Error &&
    isNoTargetDeliveryFailure({ error: entry.error, ctx, deliveryOnlyError: deliveryOnly })
  ) {
    status = TaskStatus.Success;
  }

  const tsMs = safeFiniteNumber(entry.runAtMs ?? entry.ts, Date.now());

  return {
    id: `${entry.jobId}-${entry.ts}`,
    taskId: entry.jobId,
    sessionId: entry.sessionId ?? null,
    sessionKey: entry.sessionKey ?? null,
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
  };
}

function sortRunsByStartedAtDesc<T extends ScheduledTaskRun>(runs: T[]): T[] {
  return [...runs].sort((a, b) => {
    const bStartedAt = Date.parse(b.startedAt);
    const aStartedAt = Date.parse(a.startedAt);
    return safeFiniteNumber(bStartedAt, 0) - safeFiniteNumber(aStartedAt, 0);
  });
}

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
  /** 账号归属过滤；undefined = 不过滤（测试与未接入场景）。 */
  private readonly ownerScope?: ScheduledTaskOwnerScope;
  /** 列表的本地快照；undefined = 引擎没起来时列表仍为空。 */
  private readonly taskSnapshot?: ScheduledTaskSnapshotStore;
  /** 上次写进快照的内容（含桶的 ownerKey），用于跳过多余的重复写入。 */
  private lastTaskSnapshot: { ownerKey: string; json: string } | null = null;
  /** Optional auto-retry hook: invoked when polling observes a run fail with a
   *  model-unavailable error. The main process implements the manual-retry
   *  behavior (refresh server model catalog + force config sync, then re-run
   *  the job if the model is still listed). */
  private readonly onModelUnavailableFailure?: (info: {
    jobId: string;
    modelRef: string;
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
  private pollingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastKnownStates: Map<string, string> = new Map();
  private lastKnownRunAtMs: Map<string, number> = new Map();
  private polling = false;
  private firstPollDone = false;
  /** jobId -> timestamp of the last auto model-retry, used to rate-limit the
   *  hook so one failing run only triggers one automatic re-run. */
  private lastModelAutoRetryAtMs: Map<string, number> = new Map();
  /** jobId -> the `nextRunAtMs` whose pre-run model check already ran. Keyed by
   *  the upcoming run rather than by time so one run gets exactly one check no
   *  matter how many polls land inside the pre-run window. */
  private preflightCheckedNextRunAtMs: Map<string, number> = new Map();
  /** Synchronous jobId -> name cache, populated during polling. */
  private jobNameCache: Map<string, string> = new Map();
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
  /** How close to `nextRunAtMs` a job must be before the pre-run model check
   *  fires. Wide enough to cover the slow (15s) poll cadence several times over,
   *  narrow enough that a job is not checked on every poll all day long. */
  private static readonly PREFLIGHT_WINDOW_MS = 60_000;

  constructor(deps: CronJobServiceDeps) {
    this.getGatewayClient = deps.getGatewayClient;
    this.ensureGatewayReady = deps.ensureGatewayReady;
    this.appDataName = deps.appDataName?.trim() || 'NextWork';
    this.onModelUnavailableFailure = deps.onModelUnavailableFailure;
    this.onRunPreflightModelCheck = deps.onRunPreflightModelCheck;
    // 账号隔离已停用（2026-09-28）：不注入归属 scope，于是三处闸门
    // （resolveVisibleJobIds / isJobVisibleForCurrentAccount / visibleOwnedJobIds）
    // 全部走 "!scope → 放行" 分支，定时任务列表与操作不再按账号过滤。
    // 恢复：把下面两行换回来（注释掉这行 undefined）。
    this.ownerScope = undefined; /* 隔离停用 0928 */
    // this.ownerScope = deps.ownerScope;
    this.taskSnapshot = deps.taskSnapshot;
  }

  /**
   * Look up a job name synchronously from the polling cache.
   * Returns the job name if known, or null if the cache hasn't been populated yet.
   */
  getJobNameSync(jobId: string): string | null {
    return this.jobNameCache.get(jobId) ?? null;
  }

  /**
   * Look up a job's delivery routing synchronously from the polling cache.
   * Returns null if the cache hasn't been populated yet.
   */
  getJobDeliverySync(jobId: string): ScheduledTaskJobDelivery | null {
    return this.jobDeliveryCache.get(jobId) ?? null;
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
      includeDisabled: true,
      limit: 200,
      ...params,
    });
    const jobs = Array.isArray(result.jobs) ? result.jobs : [];
    await this.repairGatewayJobs(jobs, client);
    await this.repairNoneModeDeliveryResidue(jobs, client);
    // 账号过滤放在所有 self-heal 之后：repair* 修的是任务本身（与归属无关），
    // 让它们看到全量任务，不然上一个账号的残留任务永远修不到。
    const visible = this.resolveVisibleJobIds(jobs);
    return visible ? jobs.filter(job => visible.has(job.id)) : jobs;
  }

  /**
   * 当前账号可见的任务 id 集合；返回 null = 不做过滤。
   *
   * 引擎侧的 cron 数据没有账号维度（见 ScheduledTaskOwnerScope），所以闸设在这里：
   * 拿本地记的"任务 id → 归属键"与当前账号比对。
   *
   * 此前没有归属的任务在此就地认领给当前账号 —— 与会话/记忆的
   * `claimUnownedAccountDataForAccount` 同一取舍：不认领的话，升级上来的老用户
   * 会看到一个空的定时任务列表，那是"数据凭空消失"的观感。认领是持久的，所以
   * 下一个账号不会再看到这些任务。
   */
  private resolveVisibleJobIds(jobs: GatewayJob[]): Set<string> | null {
    const scope = this.ownerScope;
    if (!scope) return null;
    const ownerKey = scope.getOwnerAccountKey();
    // 未登录不做过滤：任务仍在按 cron 跑，未登录时把它们藏起来只会让用户以为
    // 任务丢了（登录态与后台任务的生命周期本来就不绑定，见本文件顶部说明）。
    if (!ownerKey || ownerKey === LOCAL_ACCOUNT_OWNER_KEY) return null;

    const owners = scope.loadOwners();
    const unowned = jobs.filter(job => !owners.has(job.id)).map(job => job.id);
    if (unowned.length > 0) {
      scope.saveOwners(unowned.map(id => [id, ownerKey] as const));
      for (const id of unowned) owners.set(id, ownerKey);
    }
    return new Set(jobs.filter(job => owners.get(job.id) === ownerKey).map(job => job.id));
  }

  /**
   * 拦下对"属于其他账号的任务"的直接操作。
   *
   * listJobs / getJob / 运行历史走 listGatewayJobs，天然被过滤；但 toggleJob /
   * runJob / updateJob / removeJob 是直接向网关发请求的，不过同一道闸的话，换账号后
   * 仍能靠残留的任务 id 去停掉、跑起或删掉上一个账号的任务。
   *
   * 只拦"明确登记给别人"的任务：没有归属记录的在这里放行，让它们走 listGatewayJobs
   * 那条就地认领路径 —— 否则新建但尚未登记的任务会立刻变成不可操作。
   */
  private assertJobVisible(jobId: string): void {
    if (!this.isJobVisibleForCurrentAccount(jobId)) {
      throw new Error('该定时任务属于其他账号，当前账号无法操作。');
    }
  }

  /**
   * 任务是否归当前账号。
   *
   * 除了本文件里的操作闸，会话镜像（openclawChannelSessionSync）也用这道闸判断
   * "该不该为引擎里的这个 cron 会话建本地记录" —— 引擎的 cron 会话是全局的，
   * 不拦的话换账号登录会把上一个账号的定时任务会话镜像进新账号，用户在新账号里
   * 点开就能看到别人任务的运行内容。
   *
   * 未登记的任务就地认领后放行 —— 与 listGatewayJobs 同一取舍：老账号升级上来的
   * 任务没有任何归属记录，这里若判否，用户在任务列表里看得见任务、却永远生不出
   * 对应的 "[定时]" 会话。
   */
  isJobVisibleForCurrentAccount(jobId: string): boolean {
    const scope = this.ownerScope;
    if (!scope) return true;
    const ownerKey = scope.getOwnerAccountKey();
    if (!ownerKey || ownerKey === LOCAL_ACCOUNT_OWNER_KEY) return true;
    const owners = scope.loadOwners();
    const owner = owners.get(jobId);
    if (!owner) {
      scope.saveOwners([[jobId, ownerKey]]);
      return true;
    }
    return owner === ownerKey;
  }

  /**
   * 当前账号名下的任务 id 集合；null = 不做过滤。
   *
   * 与 resolveVisibleJobIds 的区别：那个面向"引擎返回的全量任务"（顺带完成就地认领），
   * 这个面向"引擎返回的全量运行历史"—— cron.runs 的 scope:'all' 只回 jobId，没有任务
   * 对象。两处的归属判定必须同源，否则会出现"任务列表里没有这个任务、运行历史里却有
   * 它的记录"这种矛盾观感。
   *
   * 调用前必须先跑过一次 listGatewayJobs：未登记的老任务在那里被就地认领，否则这里
   * 会把它们当"别人的任务"整批滤掉，老用户升级后就只剩空的历史列表。
   */
  private visibleOwnedJobIds(): Set<string> | null {
    const scope = this.ownerScope;
    if (!scope) return null;
    const ownerKey = scope.getOwnerAccountKey();
    if (!ownerKey || ownerKey === LOCAL_ACCOUNT_OWNER_KEY) return null;
    const owners = scope.loadOwners();
    const ids = new Set<string>();
    owners.forEach((owner, id) => {
      if (owner === ownerKey) ids.add(id);
    });
    return ids;
  }

  /**
   * 新建任务时登记归属。
   *
   * 不登记的话它会落在"未登记"里，被下一个登录的账号就地认领走 —— 那时原账号反而
   * 看不到自己刚建的任务。
   */
  private registerJobOwner(jobId: string): void {
    const scope = this.ownerScope;
    if (!scope) return;
    const ownerKey = scope.getOwnerAccountKey();
    if (!ownerKey || ownerKey === LOCAL_ACCOUNT_OWNER_KEY) return;
    scope.saveOwners([[jobId, ownerKey]]);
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
    });
    const mapped = mapGatewayJob(job);
    this.registerJobOwner(mapped.id);
    this.jobNameCache.set(mapped.id, mapped.name);
    this.cacheJobDelivery(mapped.id, mapped.delivery);
    return mapped;
  }

  async updateJob(id: string, input: Partial<ScheduledTaskInput>): Promise<ScheduledTask> {
    this.assertJobVisible(id);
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
    this.jobNameCache.set(mapped.id, mapped.name);
    this.cacheJobDelivery(mapped.id, mapped.delivery);
    return mapped;
  }

  async removeJob(id: string): Promise<void> {
    this.assertJobVisible(id);
    const client = await this.client();
    await client.request('cron.remove', { id });
    this.lastKnownStates.delete(id);
    this.lastKnownRunAtMs.delete(id);
    this.jobNameCache.delete(id);
    this.jobDeliveryCache.delete(id);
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
      return snapshot.load(this.snapshotOwnerKey()) ?? [];
    } catch (error) {
      console.warn('[CronJobService] failed to read the task list snapshot:', error);
      return [];
    }
  }

  /**
   * 未登录 / 未接入归属过滤时归到 LOCAL_ACCOUNT_OWNER_KEY —— 与 resolveVisibleJobIds
   * 同一口径：这两种情况下列表本来就不按账号过滤，快照也不该按账号取。
   */
  private snapshotOwnerKey(): string {
    return this.ownerScope?.getOwnerAccountKey() || LOCAL_ACCOUNT_OWNER_KEY;
  }

  private saveTaskSnapshot(tasks: ScheduledTask[]): void {
    const snapshot = this.taskSnapshot;
    if (!snapshot) return;
    try {
      const ownerKey = this.snapshotOwnerKey();
      const serialized = JSON.stringify(tasks);
      // 轮询每 15s 会让渲染层回读一次列表，内容没变就别反复写库（也免得 kv 的
      // change 事件空转）。带上 ownerKey 一起比：换账号后即使列表恰好相同，
      // 也要写进新账号那个桶。
      if (this.lastTaskSnapshot?.ownerKey === ownerKey && this.lastTaskSnapshot.json === serialized) {
        return;
      }
      snapshot.save(ownerKey, tasks);
      this.lastTaskSnapshot = { ownerKey, json: serialized };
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
      return null;
    }
  }

  async toggleJob(id: string, enabled: boolean): Promise<ScheduledTask> {
    this.assertJobVisible(id);
    const client = await this.client();
    const job = await client.request<GatewayJob>('cron.update', { id, patch: { enabled } });
    return mapGatewayJob(job);
  }

  async runJob(id: string): Promise<void> {
    this.assertJobVisible(id);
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
    // 同一次兜底可能被两条钩子各推一次（失败后 / 执行前检查），已经是这个状态
    // 就别再写一遍，免得白刷一次任务列表。
    if (payload.modelAutoSwitchFrom === from && payload.modelAutoSwitchTo === to) return;
    await this.updateJob(event.jobId, {
      payload: { ...payload, modelAutoSwitchFrom: from, modelAutoSwitchTo: to },
    });
    this.refreshRenderers();
  }

  async listRuns(
    jobId: string,
    limit = 20,
    offset = 0,
    filter?: RunFilter,
  ): Promise<ScheduledTaskRun[]> {
    const job = await this.getJobRaw(jobId);
    if (job && isInternalScheduledTaskJob(job)) return [];

    // 别的账号的任务：getJobRaw 拿不到它（listGatewayJobs 已按账号过滤），但下面这条
    // 请求是直接打引擎的 cron.runs —— 不过闸的话，换账号后靠残留的 jobId 就能问出
    // 上一个账号任务的运行记录与报错。未登记的任务走就地认领路径放行，与
    // isJobVisibleForCurrentAccount 同一取舍。
    if (!this.isJobVisibleForCurrentAccount(jobId)) return [];

    const client = await this.client();
    const visibleLimit = normalizeRunPageNumber(limit);
    const visibleOffset = normalizeRunPageNumber(offset);
    if (visibleLimit === 0) return [];

    const targetCount = visibleOffset + visibleLimit;
    const visibleRuns: ScheduledTaskRun[] = [];
    const runningRun = job ? mapRunningJobToRun(job) : null;
    if (runningRun && matchesRunFilter(runningRun, filter)) {
      visibleRuns.push(runningRun);
    }

    let rawOffset = 0;
    const pageSize = getGatewayRunPageSize(targetCount);
    logGatewayRunPageClamp('job', targetCount, visibleOffset, pageSize);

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
        const run = mapGatewayRun(entry, job?.delivery);
        if (!matchesRunFilter(run, filter)) continue;
        visibleRuns.push(run);
        if (visibleRuns.length >= targetCount) break;
      }

      rawOffset += entries.length;
      if (entries.length < requestLimit) break;
    }

    return sortRunsByStartedAtDesc(visibleRuns).slice(visibleOffset, visibleOffset + visibleLimit);
  }

  async countRuns(jobId: string): Promise<number> {
    const job = await this.getJobRaw(jobId);
    if (job && isInternalScheduledTaskJob(job)) return 0;
    // 与 listRuns 同一道闸：这条也直接打引擎，不过闸就能问出别人任务的运行次数。
    if (!this.isJobVisibleForCurrentAccount(jobId)) return 0;

    const client = await this.client();
    // limit 不能传 0：cron.runs 的 schema 是
    // `limit: Type.Integer({ minimum: 1, maximum: 200 })`，0 越界会被
    // assertValidParams 判非法参数直接拒绝（我们要的只是返回里的 total，
    // 引擎侧对 limit 也是 clamp 到 [1,200]，传 1 与传 0 拿到的 total 相同）。
    const result = await client.request<{ total?: number }>('cron.runs', {
      scope: 'job',
      id: jobId,
      limit: 1,
    });
    return typeof result.total === 'number' ? result.total : 0;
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
    const nameMap = new Map(jobs.map(job => [job.id, job.name]));
    // Run-history suppression needs each job's full delivery config (jobs
    // without an explicit delivery target must not show delivery failures).
    const deliveryMap = new Map(jobs.map(job => [job.id, job.delivery]));
    // 运行历史走 cron.runs 的 scope:'all'：entries 里是全设备的记录，只有 jobId。
    // 上面这次 listGatewayJobs 已经完成了未登记任务的就地认领，所以此刻算出来的集合
    // 就是"当前账号名下"的完整集合。
    const visibleJobIds = this.visibleOwnedJobIds();
    const targetCount = visibleOffset + visibleLimit;
    const visibleRuns: ScheduledTaskRunWithName[] = [];
    for (const job of jobs) {
      if (internalJobIds.has(job.id)) continue;
      const run = mapRunningJobToRun(job);
      if (!run || !matchesRunFilter(run, filter)) continue;
      visibleRuns.push({
        ...run,
        taskName: job.name || job.id,
      });
    }

    let rawOffset = 0;
    const pageSize = getGatewayRunPageSize(targetCount);
    logGatewayRunPageClamp('all', targetCount, visibleOffset, pageSize);

    while (visibleRuns.length < targetCount) {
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
        if (visibleJobIds && !visibleJobIds.has(entry.jobId)) continue;
        const run = mapGatewayRun(entry, deliveryMap.get(entry.jobId));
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
    this.preflightCheckedNextRunAtMs.clear();
    this.jobNameCache.clear();
    this.jobDeliveryCache.clear();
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
    const fast = this.runningJobIds.size > 0 || Date.now() < this.fastPollUntilMs;
    const delay = fast
      ? CronJobService.ACTIVE_POLL_INTERVAL_MS
      : CronJobService.POLL_INTERVAL_MS;
    this.pollingTimer = setTimeout(() => {
      void this.pollOnce().finally(() => this.scheduleNextPoll());
    }, delay);
  }

  private async pollOnce(forceFullRefresh = false): Promise<void> {
    if (!this.polling) return;

    try {
      // await this.ensureGatewayReady();
      const client = this.getGatewayClient();
      if (!client) return;

      const result = await client.request<{ jobs?: GatewayJob[] }>('cron.list', {
        includeDisabled: true,
        limit: 200,
      });
      const jobs = Array.isArray(result.jobs) ? result.jobs : [];
      await this.repairGatewayJobs(jobs, client);
      const visibleJobs = jobs.filter(job => !isInternalScheduledTaskJob(job));

      // Refresh jobId -> name/delivery caches for synchronous lookups
      // (used by session naming and cron session routing).
      this.jobNameCache.clear();
      this.jobDeliveryCache.clear();
      this.runningJobIds.clear();
      for (const job of jobs) {
        this.jobNameCache.set(job.id, job.name);
        this.cacheJobDelivery(job.id, job.delivery);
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
            this.maybeAutoRetryModelUnavailable(job, task);
          }
        }

        const lastRunAtMs = job.state.lastRunAtMs ?? 0;
        const previousRunAtMs = this.lastKnownRunAtMs.get(job.id) ?? 0;
        if (lastRunAtMs > previousRunAtMs && previousRunAtMs > 0) {
          try {
            const runs = await this.listRuns(job.id, 1, 0);
            if (runs[0]) {
              const task = mapGatewayJob(job);
              this.emitRunUpdate({ ...runs[0], taskName: task.name });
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
        }
      }

      if (forceFullRefresh || !this.firstPollDone) {
        this.firstPollDone = true;
        this.emitFullRefresh();
      }
    } catch (error) {
      console.warn('[CronJobService] Polling error:', error);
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
  private async restoreAutoSwitchedModel(job: GatewayJob): Promise<void> {
    if (job.payload.kind !== PayloadKind.AgentTurn) return;
    const payload = mapGatewayPayload(job.payload);
    if (payload.kind !== PayloadKind.AgentTurn) return;
    const from = payload.modelAutoSwitchFrom?.trim();
    const to = payload.modelAutoSwitchTo?.trim();
    if (!from || !to) return;
    if ((payload.model?.trim() || '') !== to) return;
    const models = getAllServerModelMetadata();
    if (!models.length) return;
    const fromId = normalizeModelIdForFailover(from);
    if (!fromId) return;
    if (!models.some(model => model.modelId === fromId)) return;
    await this.updateJob(job.id, { payload: { ...payload, model: from } });
    console.log(
      `[CronJobService] run-preflight: the original model "${from}" is back in the catalog → ` +
        `restored job ${job.id} (was on "${to}")`,
    );
    this.refreshRenderers();
  }

  /**
   * Mirror the manual retry path when a run fails with a model-unavailable
   * error: the engine's config-synced allowlist can lag behind the server
   * model catalog, so engine-triggered runs keep failing while a manual retry
   * (which refreshes the catalog + syncs config first) succeeds. Hand the job
   * to the hook once per cooldown window so the system performs that retry
   * itself; a genuinely dead model is left to the existing UI guidance.
   */
  private maybeAutoRetryModelUnavailable(job: GatewayJob, task: ScheduledTask): void {
    const hook = this.onModelUnavailableFailure;
    if (!hook || !job.enabled) return;
    const lastError = task.state.lastError;
    if (!lastError || !isScheduledTaskModelUnavailableError(lastError)) return;
    // 这里**不**放宽空 model（对比 maybeCheckModelBeforeRun 那一处）：这个钩子
    // 只在任务报了"模型不可用"之后才接手，而空 model 的任务走的是引擎的 auto
    // 路由 —— 那一轮不会报 model not allowed（实机：成语任务被清空后每轮都跑
    // 成功，只是界面显示 Auto）。空 model 的捞回交给运行前的
    // maybeCheckModelBeforeRun，它本来就在下一轮开始前动手术。留着这道闸还能
    // 保住另一件事：**非 agentTurn 的任务**（引擎内置的 heartbeat /
    // skillCollectionReview）不掺和这条模型路径。
    const modelRef = task.payload.kind === 'agentTurn' ? task.payload.model?.trim() || '' : '';
    if (!modelRef) return;
    const lastRetryAtMs = this.lastModelAutoRetryAtMs.get(job.id) ?? 0;
    if (Date.now() - lastRetryAtMs < CronJobService.MODEL_RETRY_COOLDOWN_MS) return;
    this.lastModelAutoRetryAtMs.set(job.id, Date.now());
    void hook({ jobId: job.id, modelRef }).catch(error => {
      console.warn('[CronJobService] model-unavailable auto retry failed:', job.id, error);
    });
  }
}
