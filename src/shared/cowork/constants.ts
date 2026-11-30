/**
 * Sentinel sessionId for permission requests that arrive without a resolvable
 * OpenClaw session key (e.g. AskUserQuestion callbacks missing sessionKey).
 * The renderer must surface these in whichever session is currently open —
 * they can never match a real session id.
 */
export const SESSION_AGNOSTIC_PERMISSION_SESSION_ID = '__askuser__';

/**
 * Tool name carried by AskUserQuestion requests when they are surfaced through
 * the permission-request channel. Used to classify "waiting for input"
 * requests apart from regular approval requests.
 */
export const ASK_USER_QUESTION_TOOL_NAME = 'AskUserQuestion';

/** Default page size for session list pagination. */
export const COWORK_SESSION_PAGE_SIZE = 50;

/** Default page size for message history pagination. */
export const COWORK_MESSAGE_PAGE_SIZE = 30;

/**
 * Number of rows from the full mixed-message timeline inspected per
 * conversation-search request. Search pages intentionally use a separate,
 * bounded projection so tool/system payloads and message metadata never cross
 * the renderer IPC boundary.
 */
export const COWORK_SEARCH_MESSAGE_PAGE_SIZE = 200;

/** Defensive upper bound for renderer-supplied conversation-search page sizes. */
export const COWORK_SEARCH_MESSAGE_PAGE_MAX_SIZE = 500;

/** Maximum aggregate searchable UTF-8 content returned by one IPC page. */
export const COWORK_SEARCH_MESSAGE_PAGE_MAX_CONTENT_BYTES = 16_777_216;

/** Maximum number of rows inspected from the complete mixed-message timeline. */
export const COWORK_SEARCH_HISTORY_MAX_MIXED_ROWS = 100_000;

/** Maximum searchable content retained by the renderer, measured in UTF-16 code units. */
export const COWORK_SEARCH_HISTORY_MAX_CONTENT_CODE_UNITS = 16_777_216;

/** Maximum searchable content retained for one message, measured in UTF-16 code units. */
export const COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS = 1_048_576;

/**
 * Per-working-directory scratch directory for intermediate files (model
 * helper scripts, pasted attachments, drafts). Swept by the cowork temp
 * janitor; user-facing deliverables must not live here.
 */
export const COWORK_TEMP_DIR_NAME = '.cowork-temp';

/**
 * Subdirectory of the cowork temp dir holding pasted/manual attachments.
 * Attachment originals are referenced by message metadata (re-edit restores
 * them), so the janitor never deletes this subtree.
 */
export const COWORK_TEMP_ATTACHMENTS_DIR_NAME = 'attachments';

export const CoworkIpcChannel = {
  StreamActivity: 'cowork:stream:activity',
  StreamSessionStatus: 'cowork:stream:sessionStatus',
  MediaStatusPollUpdate: 'cowork:media:statusPollUpdate',
  ForkSession: 'cowork:session:fork',
  DeleteSession: 'cowork:session:delete',
  DeleteSessions: 'cowork:session:deleteBatch',
  StopSession: 'cowork:session:stop',
  SubTaskHistory: 'cowork:subTask:history',
  SubagentList: 'cowork:subagent:list',
  SubagentListByAgent: 'cowork:subagent:listByAgent',
  SubagentRunningParents: 'cowork:subagent:runningParents',
  SubagentDelete: 'cowork:subagent:delete',
  MarkSessionViewed: 'cowork:session:markViewed',
  SetActiveSession: 'cowork:session:setActive',
  SeedNewUserWelcomeTask: 'cowork:session:seedNewUserWelcomeTask',
  ExportSessionDiagnostics: 'cowork:session:exportDiagnostics',
  GetSessionMessageRailIndex: 'cowork:session:getMessageRailIndex',
  OpenSessionFromNotification: 'cowork:session:openFromNotification',
  OpenSessionFromNotificationReady: 'cowork:session:openFromNotificationReady',
  GoalCommand: 'cowork:session:goalCommand',
  SubmitBtw: 'cowork:session:submitBtw',
  AbortBtw: 'cowork:session:abortBtw',
  SubmitSteer: 'cowork:session:submitSteer',
  SessionModelOverrideChanged: 'cowork:session:modelOverrideChanged',
  UpdateSessionCwd: 'cowork:session:updateCwd',
  VerifySessionWorkingDirectory: 'cowork:session:verifyWorkingDirectory',
  ResolveNewSessionWorkingDirectory: 'cowork:session:resolveNewSessionWorkingDirectory',
  SessionsChanged: 'cowork:sessions:changed',
  StreamBtwResult: 'cowork:stream:btwResult',
  StreamGoal: 'cowork:stream:goal',
  MemoryListEntries: 'cowork:memory:listEntries',
  MemoryCreateEntry: 'cowork:memory:createEntry',
  MemoryUpdateEntry: 'cowork:memory:updateEntry',
  MemoryDeleteEntry: 'cowork:memory:deleteEntry',
  MemoryGetStats: 'cowork:memory:getStats',
  MemoryReadRaw: 'cowork:memory:readRaw',
  MemoryWriteRaw: 'cowork:memory:writeRaw',
  BootstrapRead: 'cowork:bootstrap:read',
  BootstrapWrite: 'cowork:bootstrap:write',
  TempStorageUsage: 'cowork:tempStorage:usage',
  TempStorageClean: 'cowork:tempStorage:clean',
  GetSessionSearchMessages: 'cowork:session:getSearchMessages',
  CancelMediaTask: 'cowork:media:cancel',
  GetMediaModels: 'media:getModels',
  ArchiveWorkspaceArtifact: 'cowork:artifact:archiveWorkspaceFile',
  DirectStart: 'cowork:direct:start',
  DirectStop: 'cowork:direct:stop',
  DirectStatus: 'cowork:direct:status',
  StreamDirectChunk: 'cowork:stream:directChunk',
  DirectHandoffReady: 'cowork:direct:handoffReady',
  StreamDirectState: 'cowork:stream:directState',
} as const;
export type CoworkIpcChannel = typeof CoworkIpcChannel[keyof typeof CoworkIpcChannel];

export const CoworkActivityStage = {
  PreparingRequest: 'preparing_request',
  ConnectingService: 'connecting_service',
  PreparingSession: 'preparing_session',
  BuildingContext: 'building_context',
  SendingRequest: 'sending_request',
  WaitingForModel: 'waiting_for_model',
  Thinking: 'thinking',
  Generating: 'generating',
  ProcessingToolResult: 'processing_tool_result',
  /**
   * 公共重试状态（2026-11-06，诊断包 307a8485「会话闪烁/萎缩」定案）：这轮失败
   * 已被自动自愈接管（同模型重试 / 换模型重发 / 限流等待 / 定时任务自愈挂起窗口），
   * 主进程在排定重试的那一刻广播本 stage。
   *
   * 为什么走 activity 通道而不是新开 IPC：时间线、终态守卫、RuntimeActivityTimeline
   * 的呈现全部现成——renderer 的 setActivity 守卫只拦 Completed/Failed，Retrying
   * 天然放行；重试真正跑起来后 runTurn 的 PreparingSession（新 runId）会把时间线
   * 重置回常规阶段。UI 判据「会话 running + 末条 Retrying」= 转圈 + 「正在重试…」，
   * 终态（completed/failed）一到自然覆盖。
   */
  Retrying: 'retrying',
  Completed: 'completed',
  Failed: 'failed',
} as const;
export type CoworkActivityStage = typeof CoworkActivityStage[keyof typeof CoworkActivityStage];

export interface CoworkActivityEvent {
  sessionId: string;
  runId?: string;
  stage: CoworkActivityStage;
  timestamp: number;
}

export interface CoworkActivityTimelineEntry extends CoworkActivityEvent {
  endedAt?: number;
}

export interface CoworkSessionsChangedPayload {
  sessionIds: string[];
}

export const CoworkOnboardingMessageKind = {
  NewUserWelcome: 'new_user_welcome',
} as const;
export type CoworkOnboardingMessageKind =
  typeof CoworkOnboardingMessageKind[keyof typeof CoworkOnboardingMessageKind];

export const CoworkForkMode = {
  None: 'none',
  Conversation: 'conversation',
  Worktree: 'worktree',
  /**
   * 会话交接（长会话「换车」）：不复制源会话历史、不继承 ForkCompactionSummary，
   * 只把连续性胶囊（精华）整行复制过去。
   *
   * 与 Conversation 的两点关键差别（都不能靠传参绕开，见 coworkStore.forkSession）：
   * ① Conversation 必然全量复制源历史；② contextMessages 传空数组时会回退扫描
   * 源会话最近的压缩摘要并继承（getForkContextMessages）——语义正好相反。
   */
  CapsuleOnly: 'capsule-only',
} as const;
export type CoworkForkMode = typeof CoworkForkMode[keyof typeof CoworkForkMode];

export const CoworkContextUsageSource = {
  Live: 'live',
  Cache: 'cache',
  Unavailable: 'unavailable',
} as const;
export type CoworkContextUsageSource =
  typeof CoworkContextUsageSource[keyof typeof CoworkContextUsageSource];

export const CoworkContextUsageFailureReason = {
  Timeout: 'timeout',
  GatewayError: 'gateway_error',
} as const;
export type CoworkContextUsageFailureReason =
  typeof CoworkContextUsageFailureReason[keyof typeof CoworkContextUsageFailureReason];

export const CoworkContextUsageRefreshMode = {
  Auto: 'auto',
  Manual: 'manual',
  PostRun: 'postRun',
} as const;
export type CoworkContextUsageRefreshMode =
  typeof CoworkContextUsageRefreshMode[keyof typeof CoworkContextUsageRefreshMode];

/**
 * Marker embedded in the replay prompt when a completed direct-channel
 * (cold-start) exchange is promoted into a real engine session. The engine
 * stores the composed prompt for context; the renderer filters this message
 * out of the stream (the migrated per-turn history is displayed instead —
 * 2026-09-14: users lost their original chat bubbles to this composed block).
 */
export const DIRECT_REPLAY_PROMPT_MARKER = '--- 上文对话（冷启动快速通道已完成，供引擎衔接上下文） ---';
