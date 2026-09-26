import type { DeliveryMode, SessionTarget, TaskStatus, WakeMode } from './constants';

export interface ScheduleAt {
  kind: 'at';
  at: string;
}

export interface ScheduleEvery {
  kind: 'every';
  everyMs: number;
  anchorMs?: number;
}

export interface ScheduleCron {
  kind: 'cron';
  expr: string;
  tz?: string;
  staggerMs?: number;
}

export type Schedule = ScheduleAt | ScheduleEvery | ScheduleCron;

export interface AgentTurnPayload {
  kind: 'agentTurn';
  message: string;
  timeoutSeconds?: number;
  model?: string;
}

export interface SystemEventPayload {
  kind: 'systemEvent';
  text: string;
}

export type ScheduledTaskPayload = AgentTurnPayload | SystemEventPayload;

export interface ScheduledTaskDelivery {
  mode: DeliveryMode;
  channel?: string;
  to?: string;
  accountId?: string;
  bestEffort?: boolean;
}

export type TaskLastStatus = TaskStatus | null;

export interface TaskState {
  nextRunAtMs: number | null;
  lastRunAtMs: number | null;
  lastStatus: TaskLastStatus;
  lastError: string | null;
  lastDurationMs: number | null;
  runningAtMs: number | null;
  consecutiveErrors: number;
}

export interface ScheduledTask {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  schedule: Schedule;
  sessionTarget: SessionTarget;
  wakeMode: WakeMode;
  payload: ScheduledTaskPayload;
  delivery: ScheduledTaskDelivery;
  agentId: string | null;
  sessionKey: string | null;
  state: TaskState;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledTaskRun {
  id: string;
  taskId: string;
  sessionId: string | null;
  sessionKey: string | null;
  status: TaskStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
  summary?: string | null;
  deliveryError?: string | null;
  /**
   * 本轮实际使用的模型名（引擎 cron.runs 的 `model` 字段）。
   * 运行中的那一轮还没有确定模型时为 null；老记录也没有这个字段。
   * 带自动兜底换模型的场景，这一项就是「实际跑的」而不是任务上配的。
   */
  model?: string | null;
}

export interface ScheduledTaskRunWithName extends ScheduledTaskRun {
  taskName: string;
  /**
   * 这条记录所属的 job 已经不在当前任务列表里了：任务被删除，或者引擎把同名任务
   * 重建过（jobId 变了，旧记录留在旧 id 上）。
   *
   * 记录本身照常展示 —— 删任务不该顺手抹掉历史，用户明确要「哪怕删了也要留着」——
   * 但必须标出来。不标的话它会混在正常记录里显示「成功」，用户当成自己某个现存
   * 任务的记录去找，进哪个任务的详情页都找不到，只会得出「历史丢了」的结论。
   */
  taskDeleted?: boolean;
}

export interface ScheduledTaskInput {
  name: string;
  description: string;
  enabled: boolean;
  schedule: Schedule;
  sessionTarget: SessionTarget;
  wakeMode: WakeMode;
  payload: ScheduledTaskPayload;
  delivery?: ScheduledTaskDelivery;
  agentId?: string | null;
  sessionKey?: string | null;
}

export interface ScheduledTaskStatusEvent {
  taskId: string;
  state: TaskState;
}

export interface ScheduledTaskRunEvent {
  run: ScheduledTaskRunWithName;
}

/**
 * 兜底换模型：任务原本用的模型跑不通，系统自己换了一个。
 *
 * 手动运行会把结果直接回给调用方（渲染层照 returned.switchedTo 自己弹提示），
 * 自动运行没有那条回路 —— 这个事件就是补上它：`fromModel` 是报错的模型，
 * `toModel` 是换成的那个，两个都带上，用户才看得出「换过了、从谁换到谁」。
 */
export interface ScheduledTaskModelAutoSwitchEvent {
  jobId: string;
  fromModel: string;
  toModel: string;
}

export interface ScheduledTaskChannelOption {
  value: string;
  label: string;
  /** Multi-instance platforms use this stable instance selector as
   *  `delivery.accountId`. Plugins may internally map it to a protocol-level
   *  account identity such as appKey:accid. */
  accountId?: string;
  /** Optional account identifier used only when querying local conversation
   *  mappings. Some plugins persist a different routing-safe account prefix
   *  than the delivery-time accountId expected by OpenClaw. */
  filterAccountId?: string;
}

export interface ScheduledTaskConversationOption {
  conversationId: string;
  platform: string;
  coworkSessionId: string;
  lastActiveAt: number;
  /** Peer kind parsed from the conversationId, when recognizable. */
  peerKind?: 'direct' | 'group' | 'channel';
  /** Human-friendly name: a user-renamed Cowork session title when available,
   *  otherwise the conversation peer id without routing prefixes/domains. */
  displayName?: string;
}

export type ScheduledTaskViewMode = 'list' | 'create' | 'edit' | 'detail';

export interface RunFilter {
  /** ISO date string (YYYY-MM-DD), inclusive lower bound for startedAt */
  startDate?: string;
  /** ISO date string (YYYY-MM-DD), inclusive upper bound for startedAt */
  endDate?: string;
  /** Filter by task run status */
  status?: TaskStatus;
}
