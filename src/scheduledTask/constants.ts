/**
 * Centralized constants for the scheduledTask module.
 *
 * Every discriminated-union kind value, delivery mode, session target, wake mode,
 * status code, IPC channel name, and magic string lives here as an `as const`
 * object.  Types are derived from these objects so that values and types share
 * a single source of truth.
 *
 * Usage:
 *   import { ScheduleKind, SessionTarget } from './constants';
 *   const s: SessionTarget = SessionTarget.Main;
 */

// 鈹€鈹€鈹€ Schedule Kind 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const ScheduleKind = {
  At: 'at',
  Every: 'every',
  Cron: 'cron',
} as const;
export type ScheduleKind = typeof ScheduleKind[keyof typeof ScheduleKind];

// 鈹€鈹€鈹€ Payload Kind 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const PayloadKind = {
  AgentTurn: 'agentTurn',
  SystemEvent: 'systemEvent',
} as const;
export type PayloadKind = typeof PayloadKind[keyof typeof PayloadKind];

// OpenClaw owns these payload kinds and creates their cron jobs internally.
// They must not be exposed as editable NextWork scheduled tasks.
//
// 必须与引擎 `openclaw/src/cron/types.ts` 的 `isSystemOwnedCronPayloadKind`
// 逐项对齐（引擎侧 SYSTEM_OWNED_DECLARATION_PREFIXES：heartbeat /
// skillCollectionReview / skill-history-scan）。漏一项的后果不是「多显示一条」，
// 而是这条系统任务被当成用户任务：显示在列表里、可点删除，删除时被引擎回
// `system-owned monitor jobs cannot be removed by cron clients`（1027 现场）。
export const OpenClawSystemPayloadKind = {
  Heartbeat: 'heartbeat',
  SkillCollectionReview: 'skillCollectionReview',
  SkillHistoryScan: 'skillHistoryScan',
} as const;
export type OpenClawSystemPayloadKind =
  typeof OpenClawSystemPayloadKind[keyof typeof OpenClawSystemPayloadKind];

// ═══ Delivery Mode ══════════════════════════════════════════════════════════════════════════════════════════════════════
export const DeliveryMode = {
  None: 'none',
  Announce: 'announce',
  Webhook: 'webhook',
} as const;
export type DeliveryMode = typeof DeliveryMode[keyof typeof DeliveryMode];

// 鈹€鈹€鈹€ Delivery Channel (magic values) 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const DeliveryChannel = {
  Last: 'last',
} as const;

// 鈹€鈹€鈹€ Session Target 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const SessionTarget = {
  Main: 'main',
  Isolated: 'isolated',
} as const;
export const SessionTargetPrefix = {
  Persistent: 'session:',
} as const;
export type PersistentSessionTarget = `${typeof SessionTargetPrefix.Persistent}${string}`;
export type SessionTarget =
  | typeof SessionTarget.Main
  | typeof SessionTarget.Isolated
  | PersistentSessionTarget;

export function buildPersistentSessionTarget(sessionKey: string): PersistentSessionTarget {
  return `${SessionTargetPrefix.Persistent}${sessionKey.trim()}`;
}

// 鈹€鈹€鈹€ Wake Mode 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const WakeMode = {
  Now: 'now',
  NextHeartbeat: 'next-heartbeat',
} as const;
export type WakeMode = typeof WakeMode[keyof typeof WakeMode];

// 鈹€鈹€鈹€ Task Origin Kind 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const OriginKind = {
  Legacy: 'legacy',
  IM: 'im',
  Cowork: 'cowork',
  Manual: 'manual',
} as const;
export type OriginKind = typeof OriginKind[keyof typeof OriginKind];

// 鈹€鈹€鈹€ Execution Binding Kind 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const BindingKind = {
  NewSession: 'new_session',
  UISession: 'ui_session',
  IMSession: 'im_session',
  SessionKey: 'session_key',
} as const;
export type BindingKind = typeof BindingKind[keyof typeof BindingKind];

// 鈹€鈹€鈹€ Task / Run Status 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const TaskStatus = {
  Success: 'success',
  Error: 'error',
  Skipped: 'skipped',
  Running: 'running',
} as const;
export type TaskStatus = typeof TaskStatus[keyof typeof TaskStatus];

export const ScheduledTaskDataStatus = {
  Starting: 'starting',
  Loading: 'loading',
  Ready: 'ready',
  /**
   * 加载失败后正在自动重试（2026-11-05 用户要求：首屏超时不再是「停下等人点重试」）。
   *
   * 它与 Loading 的区别只在文案：Loading 是「正常的一次请求还没回来」，Retrying 是
   * 「已经失败过、正在自己补火」。分开是因为 cron.list 超时要等满 30 秒网关超时，
   * 用户盯着「正在加载定时任务...」几十秒会以为卡死，得让他知道后台确实在重试。
   * 三次重试都失败才落 Error（那时才出现手动「重试」按钮）。
   */
  Retrying: 'retrying',
  Error: 'error',
} as const;
export type ScheduledTaskDataStatus =
  typeof ScheduledTaskDataStatus[keyof typeof ScheduledTaskDataStatus];

// 鈹€鈹€鈹€ Gateway Status (OpenClaw wire format) 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€锟斤拷锟解攢
export const GatewayStatus = {
  Ok: 'ok',
  Error: 'error',
  Skipped: 'skipped',
} as const;
export type GatewayStatus = typeof GatewayStatus[keyof typeof GatewayStatus];

// 鈹€鈹€鈹€ Default Agent ID 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const DefaultAgentId = 'main' as const;

// 鈹€鈹€鈹€ Internal OpenClaw Task Markers 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const InternalTaskMarker = {
  MemoryCoreManagedDescriptionPrefix: '[managed-by=memory-core',
  MemoryCorePayloadPrefix: '__openclaw_memory_core_',
} as const;

// 鈹€鈹€鈹€ Policy Run-Behavior Descriptions 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const RunBehavior = {
  newSession: 'Creates a new session on each trigger',
  uiSession: 'Runs within the associated UI session',
  imSession: (platform: string) => `Triggers and delivers results via ${platform}`,
  sessionKey: 'Runs with explicit OpenClaw session key',
} as const;

// 鈹€鈹€鈹€ IPC Channels 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const IpcChannel = {
  List: 'scheduledTask:list',
  Get: 'scheduledTask:get',
  Create: 'scheduledTask:create',
  Update: 'scheduledTask:update',
  Delete: 'scheduledTask:delete',
  Toggle: 'scheduledTask:toggle',
  RunManually: 'scheduledTask:runManually',
  Stop: 'scheduledTask:stop',
  ListRuns: 'scheduledTask:listRuns',
  CountRuns: 'scheduledTask:countRuns',
  ListAllRuns: 'scheduledTask:listAllRuns',
  ResolveSession: 'scheduledTask:resolveSession',
  ListChannels: 'scheduledTask:listChannels',
  ListChannelConversations: 'scheduledTask:listChannelConversations',
  StatusUpdate: 'scheduledTask:statusUpdate',
  RunUpdate: 'scheduledTask:runUpdate',
  Refresh: 'scheduledTask:refresh',
} as const;

// 鈹€鈹€鈹€ Migration Keys 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
export const MigrationKey = {
  TasksToOpenclaw: 'scheduled_tasks_migrated_to_openclaw_v1',
  RunsToOpenclaw: 'scheduled_task_runs_migrated_to_openclaw_v1',
} as const;

export const RunDeliveryStatus = {
  Delivered: 'delivered',
  NotDelivered: 'not-delivered',
  Unknown: 'unknown',
  NotRequested: 'not-requested',
} as const;
export type RunDeliveryStatusValue = (typeof RunDeliveryStatus)[keyof typeof RunDeliveryStatus];

/**
 * [2026-11-16] Auto 兜底的两个阈值（用户拍板口径）：连续失败 ≥3 从下轮起自动换
 * 模型（Auto 只是切换机制，不改变任务配置里显示的原模型）；累计 6 次任务开关自动
 * 拨到关闭。渲染层的计数徽标/黄条与 main 侧 CronJobService 判定共用这两个数，
 * 别在组件里写字面量（曾出现组件写 6、机制改阈值后文案不跟的隐患）。
 * 阈值本体在 CronJobService 上私有（AUTO_FALLBACK_ERROR_THRESHOLD /
 * AUTO_FALLBACK_MAX_CONSECUTIVE_ERRORS），这里是对外可读的镜像。
 */
export const AUTO_FALLBACK_ERROR_THRESHOLD = 3;
export const AUTO_FALLBACK_MAX_CONSECUTIVE_ERRORS = 6;
