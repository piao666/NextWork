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
  /**
   * 任务钉住的模型不可用、被系统自动换掉时留下的记录（2026-09-28）。
   * `from` 是用户原本设的那个模型，`to` 是兜底换上的那个。
   *
   * 唯一用途：每轮运行前的执行前检查拿它判断「原模型是不是回到模型目录了」，回来了
   * 就把任务的 model 换回 `from`（见 cronJobService 的 restoreAutoSwitchedModel）——
   * 即用户 2026-09-28 明确要的「原模型恢复了要自动换回」。
   *
   * 界面**不读**这两个字段：模型胶囊一直如实显示 payload.model，也就是引擎实际在跑
   * 的那一个（包括它是被自动换来的）。当天早些时候曾用它们把胶囊显示成 "Auto"，
   * 当天下午用户改了口径 ——「不要求切换 auto 模式了，展示切换的模型即可」——
   * 展示层那段判据已经删掉。**别再往这两个字段上挂显示逻辑**。
   *
   * 为什么存在 payload 里而不是 app 侧另建一张表：引擎的 mergeCronPayload 用
   * `{...existing}` 合并同 kind 的 patch（openclaw/src/cron/service/payload-merge.ts），
   * 未知字段原样透传且不做 schema 校验 —— payload 里的 toolsAllowIsDefault 是
   * 同一个口子上的先例。省掉新建表 + 迁移，也不必给 CronJobService 加依赖
   * （它的构造在 main.ts，加依赖就得改那个文件）。
   */
  modelAutoSwitchFrom?: string;
  modelAutoSwitchTo?: string;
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
  /**
   * [S4/P-30] 引擎 10 连败自动停用标记（schema/cron.ts:507 已透出，
   * public-job.ts:14 不删）。App 侧此前零映射——任务被引擎停用后
   * UI 只显示一个被关掉的开关，无原因无恢复指引。映射后 UI 区分
   * 「引擎自动停用」与「用户手动暂停」。
   */
  autoDisabled?: boolean;
}

export interface ScheduledTask {
  id: string;
  name: string;
  /**
   * 引擎的人类可读标签（可选）。`name` 是路由/去重身份，对话里由模型创建的
   * 任务常常是英文 slug，中文名只落在 displayName。所有面向用户的名称渲染应走
   * `resolveTaskDisplayName(task)`（src/scheduledTask/displayName.ts）。
   */
  displayName?: string;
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
  /**
   * 引擎 CronRunLogEntry.runId —— 会话消息 metadata 里 `openclawCronRunSessionKey`
   * （`cron:<jobId>:run:<runId>`）的 run 段。运行历史弹窗靠它把「整个会话」切成
   * 「本轮 run」的消息（2026-11-05：一个任务复用同一 session，轮次全叠在一起，
   * 点开一条历史会看到所有轮的思考行和输出）。
   *
   * 注意与上面的 id 区分：id 是 `jobId-ts` 拼出来的稳定展示键，不是引擎的 runId。
   * 老记录/引擎未回填时为 null，弹窗切片退回时间戳就近锚定。
   */
  runId?: string | null;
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
  /**
   * [P-48] 本轮投递结果（引擎 CronRunLogEntry 已交付，2026-10-20 起映射）：
   * delivered | not-delivered | unknown | not-requested。老记录缺席为 null。
   * 「任务显示成功但群里没收到」靠它区分——deliveryError 只有失败时才有值。
   */
  deliveryStatus?: string | null;
  /** 引擎 delivered 布尔（与 deliveryStatus 语义同源，缺失为 null）。 */
  delivered?: boolean | null;
  /** 投递 trace 解析出的目标渠道（resolved 优先、intended 兜底），缺失为 null。 */
  deliveryChannel?: string | null;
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
  /**
   * [S3] 声明式收敛身份（引擎 cron.add 已支持 declarationKey 匹配去重）。
   * 迁移场景下用 legacy id 派生（如 migrated-legacy-<oldId>），重放时
   * 引擎不新建同名 job——修 P-16 迁移非幂等。
   */
  declarationKey?: string;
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
