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
  /**
   * [S4/P-30] 引擎 10 连败自动停用标记（schema/cron.ts:507 已透出，
   * public-job.ts:14 不删）。App 侧此前零映射——任务被引擎停用后
   * UI 只显示一个被关掉的开关，无原因无恢复指引。映射后 UI 区分
   * 「引擎自动停用」与「用户手动暂停」。
   */
  autoDisabled?: boolean;
  /**
   * 同一 IM 投递会话上的排队位置：**前面还有几个 run 正在跑**（0 = 下一个就轮到
   * 它）。null/缺席 = 没在排队。
   *
   * 为什么需要它：多个定时任务投到同一个 IM 机器人时，引擎按投递目标串行（2026-11-13
   * 修复），后到的任务要等前面的跑完。这段等待对用户是**完全不可见**的——任务开着、
   * 已到点、却没在跑，界面只会显示「上次运行 成功」，用户读成「任务没执行」。
   * 值来自引擎准入层的进程内队列，不落库（`cron.list` 的读视图现算）。
   */
  deliveryQueueAhead?: number | null;
  /**
   * 用户触发的执行正在排队等**同一任务**的在飞轮结束（2026-11-19 产品第 3/4 条）：
   * 手动/对话触发执行时该任务正在跑，引擎不再直接拒绝，改为排队并在在飞轮结束后
   * 自动执行。true 只在排队期间出现；缺席 = 没在排队。同为引擎内存视图。
   */
  queuedBehindActiveRun?: boolean | null;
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
  /**
   * [2026-11-16] Auto 兜底期间该任务钉的**原模型**（含 provider 前缀）。
   *
   * 机制：连续失败 3 次后任务进入 Auto 兜底（引擎侧 payload.model 被清空，
   * 引擎自动选模型），成功即恢复。这期间「Auto 只是切换机制，不是显示形态」——
   * 任务详情/编辑表单的模型名要显示原模型而非空白，靠这个字段回填。
   *
   * 只在「payload.model 为空且 kv 台账有记录」时由 CronJobService 附加；
   * 其余场景（正常钉模型 / 用户显式选 Auto）恒 undefined。运行历史与会话里
   * 显示的**实际**跑的模型走 run.model，与本字段无关。
   */
  autoFallbackOriginalModel?: string;
  /**
   * [2026-11-24] Auto 兜底**恢复受阻**：原模型已确定不在引擎 allowlist（模型
   * 下架/渠道清退），成功后不再恢复，任务留在 Auto 继续跑（见
   * cronAutoFallbackLedger 的 restoreBlockedNotifiedAtMs）。任务详情/列表据此
   * 亮「请重新选择模型」黄条（isScheduledTaskModelUnavailable 的口径读
   * payload.model，Auto 期间为空判不出来，只能靠这个显式标记）。用户重选模型
   * 或模型回到白名单，标记随台账一起消亡。
   */
  autoFallbackRestoreBlocked?: boolean;
  /**
   * [2026-11-18] 引擎 job 上挂着触发条件脚本（`job.trigger.script`）。
   *
   * 对话里模型创建/更新任务时可能顺手挂上（现场案例：PMO 任务被分身挂了
   * 触发脚本，从挂上起一次都没 fire）。引擎语义：带 trigger 的 job 每槽先
   * 评估脚本，`fire:false` 整轮跳过——不执行 agentTurn、不产出、不投递，
   * run 记 skipped。App 表单不展示也改不动这个字段，用户「更新任务」救不
   * 回来——所以至少要**看得见**（详情页提示 + 运行行「触发条件未满足」），
   * 并提供显式移除动作（ScheduledTaskInput.clearTriggerScript）。
   */
  hasTriggerScript?: boolean;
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
  /**
   * [2026-11-18] 显式清除引擎 job 上的触发条件脚本（cron.update patch
   * `trigger: null`）。只由详情页的「移除触发条件」按钮置 true——表单保存
   * 不带它：表单不拥有的字段沿用原值（1112 原则），不能顺手抹掉模型挂的
   * 条件逻辑；移除必须是用户的显式动作。
   */
  clearTriggerScript?: boolean;
}

export interface ScheduledTaskStatusEvent {
  taskId: string;
  state: TaskState;
}

export interface ScheduledTaskRunEvent {
  run: ScheduledTaskRunWithName;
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
