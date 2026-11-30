import type { CoworkBrowserAnnotationMessageBatch } from '../../shared/cowork/browserAnnotations';
import type {
  CoworkContextUsageFailureReason,
  CoworkContextUsageSource,
  CoworkForkMode,
} from '../../shared/cowork/constants';
import type { CoworkErrorDetail } from '../../shared/cowork/errorDetail';
import type { CoworkGoal } from '../../shared/cowork/goal';
import type {
  CoworkImageAttachmentPayload,
  CoworkImageAttachmentPreview,
} from '../../shared/cowork/imageAttachments';
import type { CoworkSelectedTextSnippet } from '../../shared/cowork/selectedText';
import type {
  KitReference,
  ResolvedKitCapabilities,
} from '../../shared/kit/constants';
import type {
  OpenClawEngineErrorCode,
  OpenClawEnginePhase as SharedOpenClawEnginePhase,
  OpenClawGatewayRepairErrorCode,
} from '../../shared/openclawEngine/constants';
import type { Platform } from '../../shared/platform';

// Cowork image attachment for vision-capable models
export type CoworkImageAttachment = CoworkImageAttachmentPayload;

// Cowork session status
export const CoworkSessionStatusValue = {
  Idle: 'idle',
  Running: 'running',
  Completed: 'completed',
  Error: 'error',
} as const;

export type CoworkSessionStatus =
  typeof CoworkSessionStatusValue[keyof typeof CoworkSessionStatusValue];

// Cowork message types
export type CoworkMessageType = 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';

// Cowork execution mode
export type CoworkExecutionMode = 'auto' | 'local' | 'sandbox';
export type CoworkAgentEngine = 'openclaw';

export interface CoworkSandboxProgress {
  stage: 'runtime' | 'image';
  received: number;
  total?: number;
  percent?: number;
}

export interface CoworkSandboxStatus {
  supported: boolean;
  runtimeReady: boolean;
  imageReady: boolean;
  downloading?: boolean;
  progress?: CoworkSandboxProgress;
  error?: string;
}

export const CoworkCollaborationMode = {
  Default: 'default',
  Plan: 'plan',
} as const;

export type CoworkCollaborationMode =
  typeof CoworkCollaborationMode[keyof typeof CoworkCollaborationMode];

export const OpenClawSessionKeepAlive = {
  OneDay: '1d',
  SevenDays: '7d',
  ThirtyDays: '30d',
  OneYear: '365d',
} as const;

export type OpenClawSessionKeepAlive =
  typeof OpenClawSessionKeepAlive[keyof typeof OpenClawSessionKeepAlive];

export interface OpenClawSessionPolicyConfig {
  keepAlive: OpenClawSessionKeepAlive;
}

// Cowork message metadata
export interface CoworkMessageMetadata {
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolResult?: string;
  toolUseId?: string | null;
  error?: string;
  errorDetail?: CoworkErrorDetail;
  /** 这条错误来自哪次定时任务运行（cron 出口才写）；按钮据此把**动作**换成重跑那个任务。 */
  cronJobId?: string;
  isError?: boolean;
  isStreaming?: boolean;
  isFinal?: boolean;
  /**
   * 流式输出被应用重启拦腰打断，终稿（含模型名）从未落地，由主进程
   * interruptedStreamReconcile 在下次打开会话时收口。meta 行据此画一行
   * 小灰字「应用重启时被中断」。只在收口路径写，正常轮次没有。
   */
  interruptedByRestart?: boolean;
  /**
   * 已经画在界面上、还没等到主进程回显的乐观用户气泡（见
   * renderer/services/cowork.ts 的 addOptimisticUserMessage）。主进程把这条
   * turn 写进对话后，整条消息会被它回显的那条替换掉，这个标记只在等待期间存在。
   */
  optimisticPending?: boolean;
  isThinking?: boolean;
  /**
   * 工具调用的参数还在流式生成中（引擎 phase: input_delta）。此时调用还没
   * 开始执行，是占位步骤；引擎会随事件带上实时 diff（liveEditDiff）。
   * 上游 LobsterAI 同名字段，抄自其 types。
   */
  isGenerating?: boolean;
  /**
   * 参数流式期间的实时 +N/-N 行数计数（引擎 input_delta 事件的 diff 字段，
   * 主进程 handleToolInputDelta 写入）。只在 isGenerating 期间有意义。
   */
  liveEditDiff?: { added: number; removed: number };
  isCommentary?: boolean;
  /** 本轮被自愈重驱作废的正文（同 main 端 CoworkMessageMetadata 同名字段）。 */
  supersededByRecovery?: boolean;
  skillIds?: string[];
  /**
   * 2026-11-24 文字点名技能仲裁：路由赢过用户点名时随最终 assistant 消息下发，
   * 渲染层在产出文件下方画小灰字「说明一下路由：…没用上」。同 main 端同名字段。
   */
  skillRouteNotice?: {
    namedSkillId: string;
    routedSkillId: string;
    namedDisplayName: string;
    routedDisplayName: string;
  };
  skillPlacements?: import('../../shared/cowork/skillPlacement').CoworkSkillPlacement[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  imageAttachments?: CoworkImageAttachment[];
  imageAttachmentPreviews?: CoworkImageAttachmentPreview[];
  imageEdits?: import('../../shared/imageEditing/types').ImageEditMessageSnapshot[];
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  contextPercent?: number;
  model?: string;
  agentName?: string;
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  goalSetting?: {
    action: 'start' | 'create' | 'set';
    objective: string;
  };
  localMediaAttachments?: Array<{
    localPath: string;
    mimeType?: string;
    name?: string;
  }>;
  [key: string]: unknown;
}

export interface CoworkContextUsage {
  sessionId: string;
  sessionKey?: string;
  usedTokens?: number;
  contextTokens?: number;
  percent?: number;
  compactionCount?: number;
  status: 'unknown' | 'normal' | 'warning' | 'danger' | 'compacting';
  latestCompactionCheckpointId?: string;
  latestCompactionReason?: string;
  latestCompactionCreatedAt?: number;
  model?: string;
  updatedAt: number;
}

export type CoworkContextUsageResult =
  | {
      success: true;
      usage?: CoworkContextUsage | null;
      source?: CoworkContextUsageSource;
    }
  | {
      success: false;
      error?: string;
      reason?: CoworkContextUsageFailureReason;
    };

// Cowork message
export interface CoworkMessage {
  id: string;
  type: CoworkMessageType;
  content: string;
  timestamp: number;
  metadata?: CoworkMessageMetadata;
}

// Cowork session
export interface CoworkSession {
  id: string;
  title: string;
  claudeSessionId: string | null;
  scheduledTaskId: string | null;
  /** 结果被播报进本会话的那个定时任务（本会话自己不属于它）：定时任务把结果
   * 投到钉钉/企微等 IM 会话时记下，输入框底部据此显示任务真正用的模型。 */
  attributedTaskId?: string | null;
  status: CoworkSessionStatus;
  pinned: boolean;
  pinOrder?: number | null;
  cwd: string;
  systemPrompt: string;
  modelOverride: string;
  executionMode: CoworkExecutionMode;
  activeSkillIds: string[];
  activeKitIds?: string[];
  agentId: string;
  messages: CoworkMessage[];
  /** Offset of the first loaded message in the full message history. 0 means loaded from the beginning. */
  messagesOffset: number;
  /** Total number of messages stored for this session. */
  totalMessages: number;
  parentSessionId?: string | null;
  forkedFromMessageId?: string | null;
  forkedAt?: number | null;
  forkMode?: CoworkForkMode;
  forkWorkspacePath?: string | null;
  forkGitBranch?: string | null;
  forkGitBaseRef?: string | null;
  goal?: CoworkGoal | null;
  createdAt: number;
  updatedAt: number;
}

// Cowork configuration
export interface CoworkConfig {
  workingDirectory: string;
  systemPrompt: string;
  executionMode: CoworkExecutionMode;
  agentEngine: CoworkAgentEngine;
  memoryEnabled: boolean;
  memoryImplicitUpdateEnabled: boolean;
  memoryLlmJudgeEnabled: boolean;
  memoryGuardLevel: 'strict' | 'standard' | 'relaxed';
  memoryUserMemoriesMaxItems: number;
  skipMissedJobs: boolean;
  openClawHeartbeatEnabled: boolean;
  embeddingEnabled: boolean;
  embeddingProvider: string;
  embeddingModel: string;
  embeddingLocalModelPath: string;
  embeddingVectorWeight: number;
  embeddingRemoteBaseUrl: string;
  embeddingRemoteApiKey: string;
  dreamingEnabled: boolean;
  dreamingFrequency: string;
  dreamingModel: string;
  dreamingTimezone: string;
  openClawSessionPolicy: OpenClawSessionPolicyConfig;
}

/** Per-directory `.cowork-temp` preview entry shown in the clean confirmation dialog. */
export interface CoworkTempDirPreview {
  cwd: string;
  tempDir: string;
  totalBytes: number;
  totalFiles: number;
  cleanableBytes: number;
  cleanableFiles: number;
  isActive: boolean;
  truncated: boolean;
}

export type CoworkConfigUpdate = Partial<Pick<
  CoworkConfig,
  | 'workingDirectory'
  | 'executionMode'
  | 'agentEngine'
  | 'memoryEnabled'
  | 'memoryImplicitUpdateEnabled'
  | 'memoryLlmJudgeEnabled'
  | 'memoryGuardLevel'
  | 'memoryUserMemoriesMaxItems'
  | 'skipMissedJobs'
  | 'openClawHeartbeatEnabled'
  | 'embeddingEnabled'
  | 'embeddingProvider'
  | 'embeddingModel'
  | 'embeddingLocalModelPath'
  | 'embeddingVectorWeight'
  | 'embeddingRemoteBaseUrl'
  | 'embeddingRemoteApiKey'
  | 'dreamingEnabled'
  | 'dreamingFrequency'
  | 'dreamingModel'
  | 'dreamingTimezone'
>>;

export interface CoworkApiConfig {
  apiKey: string;
  baseURL: string;
  model: string;
  apiType?: 'anthropic' | 'openai';
}

export type OpenClawEnginePhase = SharedOpenClawEnginePhase;

export interface OpenClawEngineStatus {
  phase: OpenClawEnginePhase;
  version: string | null;
  progressPercent?: number;
  message?: string;
  errorCode?: OpenClawEngineErrorCode;
  gatewayPort?: number | null;
  gatewayHttpUrl?: string | null;
  canRetry: boolean;
  /**
   * Non-blocking startup notice: the gateway is usable, but part of the
   * startup work failed (an OpenClawEngineWarningCode value). Shown as a
   * dismissible banner — never as the full-screen failure overlay, which is
   * reserved for `phase: 'error'`.
   */
  warning?: string;
}

export interface OpenClawGatewayRepairResult {
  success: boolean;
  status?: OpenClawEngineStatus;
  originalPath?: string;
  backupPath?: string;
  error?: string;
  errorCode?: OpenClawGatewayRepairErrorCode;
  recoverable?: boolean;
}

export interface CoworkUserMemoryEntry {
  revision?: string;
  entryRef?: number;
  id: string;
  text: string;
  section?: string;
  /**
   * 本次写入被语义/精确去重判定为重复，**没有落盘**（`id`/`text` 是已存在
   * 的那一条）。UI 必须据此提示「已存在相似记忆」，否则用户会以为自己的
   * 新说法被保存了。
   */
  duplicate?: boolean;
  /** `duplicate` 为真时命中的相似度分数（0–1）。 */
  matchScore?: number;
  /** `duplicate` 为真时命中的已有条目 id。 */
  matchedId?: string;
}

export interface CoworkMemoryStats {
  total: number;
}

// Cowork pending permission request
export interface CoworkPermissionRequest {
  sessionId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  requestId: string;
  toolUseId?: string | null;
}

export type CoworkPermissionResult =
  | {
      behavior: 'allow';
      updatedInput?: Record<string, unknown>;
      updatedPermissions?: Record<string, unknown>[];
      toolUseID?: string;
    }
  | {
      behavior: 'deny';
      message: string;
      interrupt?: boolean;
      toolUseID?: string;
    };

// Cowork permission response
export interface CoworkPermissionResponse {
  requestId: string;
  result: CoworkPermissionResult;
}

// Session summary for list display (without full messages)
export interface CoworkSessionSummary {
  id: string;
  title: string;
  scheduledTaskId: string | null;
  /** 结果被播报进本会话的那个定时任务（本会话自己不属于它）。 */
  attributedTaskId?: string | null;
  status: CoworkSessionStatus;
  pinned: boolean;
  pinOrder?: number | null;
  agentId?: string;
  imPlatform?: Platform | null;
  parentSessionId?: string | null;
  forkedAt?: number | null;
  forkMode?: CoworkForkMode;
  goal?: CoworkGoal | null;
  createdAt: number;
  updatedAt: number;
}

export interface CoworkForkSessionOptions {
  sessionId: string;
  forkedFromMessageId?: string | null;
  title?: string;
  /**
   * 交接模式（长会话「换车」）：新会话只继承连续性胶囊的精华，
   * 不复制源历史、不继承 ForkCompactionSummary。
   */
  handoff?: boolean;
  /**
   * 换绑定时任务的会话归属（超限卡片「新建对话」那条路）。
   *
   * 源会话是某个定时任务的会话时，fork 之后把任务的三层绑定一起换到新会话上 ——
   * 任务下一次运行才落进新对话，而不是回到那个已经装不下的旧会话
   *（2026-10-14 用户实证）。旧会话保留为普通历史，只摘掉 `[定时] ` 标题前缀。
   */
  rebindScheduledTask?: boolean;
}

// Subagent session summary for sidebar display
export interface SubagentSessionSummary {
  id: string;
  agentId: string | null;
  task: string | null;
  label: string | null;
  sessionKey: string | null;
  childCoworkSessionId?: string | null;
  parentSessionId: string;
  parentAgentId?: string | null;
  parentTitle?: string | null;
  parentUpdatedAt?: number | null;
  status: 'running' | 'done' | 'error';
  createdAt: number;
  endedAt: number | null;
}

// Start session options
export interface CoworkStartOptions {
  prompt: string;
  cwd?: string;
  systemPrompt?: string;
  title?: string;
  activeSkillIds?: string[];
  skillPlacements?: import('../../shared/cowork/skillPlacement').CoworkSkillPlacement[];
  runtimeSkillIds?: string[];
  allowAutomaticSkillRouting?: boolean;
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  agentId?: string;
  modelOverride?: string;
  imageAttachments?: CoworkImageAttachment[];
  mediaSelection?: { mode: string; modelId?: string; modelName?: string; imageModelId?: string; videoModelId?: string };
  mediaReferences?: import('./mediaGeneration').MediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  /**
   * 提交时用户处于手选模型模式（渲染层按**会话**判定后下发，见 renderer
   * services/modelModePreference.ts）。主进程
   * 靠它把手选会话排除在 auto failover / 档位路由之外 —— 手选模型报错时必须
   * 停下来报错，不能悄悄换模型（2026-09-22 用户要求）。
   */
  manualModelSelection?: boolean;
}

// Continue session options
export interface CoworkContinueOptions {
  sessionId: string;
  prompt: string;
  systemPrompt?: string;
  activeSkillIds?: string[];
  skillPlacements?: import('../../shared/cowork/skillPlacement').CoworkSkillPlacement[];
  runtimeSkillIds?: string[];
  allowAutomaticSkillRouting?: boolean;
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  imageAttachments?: CoworkImageAttachment[];
  mediaSelection?: { mode: string; modelId?: string; modelName?: string; imageModelId?: string; videoModelId?: string };
  mediaReferences?: import('./mediaGeneration').MediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  /** 见 CoworkStartOptions.manualModelSelection。 */
  manualModelSelection?: boolean;
}

// IPC result types
export interface CoworkSessionResult {
  success: boolean;
  session?: CoworkSession;
  error?: string;
}

export interface CoworkSessionListResult {
  success: boolean;
  sessions?: CoworkSessionSummary[];
  /** Whether more sessions exist beyond the currently loaded set. */
  hasMore?: boolean;
  error?: string;
}

export interface CoworkMessageListResult {
  success: boolean;
  messages?: CoworkMessage[];
  /** Offset of the first returned message. */
  offset?: number;
  /** Total message count for the session. */
  total?: number;
  error?: string;
}

export interface CoworkConfigResult {
  success: boolean;
  config?: CoworkConfig;
  error?: string;
}

// ── Dreaming content display types ──────────────────────────────────

export interface DreamingPhaseInfo {
  enabled: boolean;
  cron: string;
  nextRunAtMs?: number;
}

export interface DreamingEntry {
  key: string;
  path: string;
  startLine: number;
  endLine: number;
  snippet: string;
  recallCount: number;
  dailyCount: number;
  groundedCount: number;
  totalSignalCount: number;
  lightHits: number;
  remHits: number;
  phaseHitCount: number;
  promotedAt?: string;
  lastRecalledAt?: string;
}

export interface DreamingStatusData {
  enabled: boolean;
  timezone?: string;
  shortTermCount: number;
  groundedSignalCount: number;
  totalSignalCount: number;
  promotedToday: number;
  promotedTotal: number;
  shortTermEntries: DreamingEntry[];
  promotedEntries: DreamingEntry[];
  phases?: {
    light: DreamingPhaseInfo;
    deep: DreamingPhaseInfo;
    rem: DreamingPhaseInfo;
  };
}

export interface DreamDiaryData {
  found: boolean;
  path: string;
  content?: string;
  updatedAtMs?: number;
}

// Stream event types for IPC communication
export type CoworkStreamEventType =
  | 'message'
  | 'tool_use'
  | 'tool_result'
  | 'permission_request'
  | 'complete'
  | 'error';

export interface CoworkStreamEvent {
  type: CoworkStreamEventType;
  sessionId: string;
  data: {
    message?: CoworkMessage;
    permission?: CoworkPermissionRequest;
    error?: string;
    claudeSessionId?: string;
  };
}
