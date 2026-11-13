import type { OpenClawSessionPatch } from '../../../common/openclawSession';
import type { CoworkBrowserAnnotationMessageBatch } from '../../../shared/cowork/browserAnnotations';
import type {
  CoworkBtwAbortResponse,
  CoworkBtwEntry,
  CoworkBtwSubmitResponse,
} from '../../../shared/cowork/btw';
import type { CoworkActivityEvent } from '../../../shared/cowork/constants';
import type { CoworkGoal } from '../../../shared/cowork/goal';
import type { CoworkImageAttachmentPayload } from '../../../shared/cowork/imageAttachments';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import type { CoworkSkillPlacement } from '../../../shared/cowork/skillPlacement';
import type { CoworkSteerResponse } from '../../../shared/cowork/steer';
import type {
  KitReference,
  ResolvedKitCapabilities,
} from '../../../shared/kit/constants';
import type { SkinWorkflowKind } from '../../../shared/skin/constants';
import type { CoworkMessage, CoworkSessionStatus } from '../../coworkStore';

export type CoworkAgentEngine = 'openclaw';

export type PermissionResult =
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

export const ENGINE_SWITCHED_CODE = 'ENGINE_SWITCHED';

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseId?: string | null;
}

export interface CoworkRuntimeEvents {
  activity: (event: CoworkActivityEvent) => void;
  message: (sessionId: string, message: CoworkMessage, beforeMessageId?: string) => void;
  messageUpdate: (sessionId: string, messageId: string, content: string, metadata?: Record<string, unknown>) => void;
  sessionStatus: (sessionId: string, status: CoworkSessionStatus, inputLocked?: boolean) => void;
  btwResult: (sessionId: string, result: CoworkBtwEntry) => void;
  goalUpdate: (sessionId: string, goal: CoworkGoal | null) => void;
  contextUsageUpdate: (sessionId: string, usage: CoworkContextUsage) => void;
  contextMaintenance: (sessionId: string, active: boolean) => void;
  permissionRequest: (sessionId: string, request: PermissionRequest) => void;
  permissionResolved: (sessionId: string, requestId: string) => void;
  complete: (sessionId: string, claudeSessionId: string | null) => void;
  error: (sessionId: string, error: string) => void;
  sessionStopped: (sessionId: string) => void;
}

export type CoworkContextUsage = {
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
};

export type CoworkForkCompactionSummary = {
  summary: string;
  sessionKey: string;
  checkpointId?: string;
  reason?: string;
  createdAt?: number;
  tokensBefore?: number;
  tokensAfter?: number;
  truncated?: boolean;
};

export type CoworkImageAttachment = CoworkImageAttachmentPayload;

export type CoworkMediaAttachmentRef = {
  imageEdit?: import('../../../shared/imageEditing/types').ImageEditRequest;
  token: string;
  mediaType: 'image' | 'video' | 'audio';
  index: number;
  fileId: string;
  fileName: string;
  mimeType: string;
  localPath?: string;
  remoteUrl?: string;
  dataUrl?: string;
  role?: 'first_frame' | 'last_frame' | 'reference_image' | 'reference_video' | 'reference_audio';
};

export type CoworkMediaSelection = {
  mode: 'auto' | 'image' | 'video' | 'none';
  modelId?: string;
  modelName?: string;
  imageModelId?: string;
  videoModelId?: string;
};

export type CoworkStartOptions = {
  skipInitialUserMessage?: boolean;
  /** Opt in to the adapter-level city-clarification gate (app cowork turns only). */
  clarifyGate?: boolean;
  skillIds?: string[];
  allowAutomaticSkillRouting?: boolean;
  messageSkillIds?: string[];
  skillPlacements?: CoworkSkillPlacement[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  systemPrompt?: string;
  autoApprove?: boolean;
  workspaceRoot?: string;
  confirmationMode?: 'modal' | 'text';
  imageAttachments?: CoworkImageAttachment[];
  agentId?: string;
  mediaSelection?: CoworkMediaSelection;
  workflowKind?: SkinWorkflowKind;
  mediaReferences?: CoworkMediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  /**
   * 渲染层处于手选模型模式（由渲染层按**会话**判定后随载荷下发，见
   * renderer services/modelModePreference.ts）。
   *
   * 2026-10-09 起这条标志不再等于「override ≠ agent 默认」那条判据 —— 首页手选
   * 已不再把选中的模型写进 agent 默认模型（见 CoworkPromptInput.tsx 手选分支的
   * 注释），两者通常不相等。但当 override 恰好等于 agent 默认时（AgentSettingsPanel
   * 改过 agent 默认、restoreAutoModelMode、或 auto 预跑 failover 换过基线），
   * isSessionModelUserPicked 会把这轮误判成 auto，此时这条标志仍是唯一可靠信号。
   * 没有这个标志，手选模型被上游下架后会被 auto failover / 档位路由悄悄换掉，
   * 而不是停下来报错（2026-09-22 用户要求：非 auto 模式必须第一时间停止并在对话
   * 里标注模型不可用）。
   */
  manualModelSelection?: boolean;
  /**
   * 本轮被判为媒体生成轮（生图/生视频），由 main.ts 判定后下发（判定口径见
   * src/main/mediaTurnModelRouting.ts）。媒体轮**忽略手选的对话模型**、改用
   * agent 默认模型驱动，且全程不写库（不清 session.modelOverride、不改 agent
   * 默认模型）；媒体后端模型照旧按 mediaSelection 走默认图/视频模型。
   * 未传（undefined）＝普通轮，行为与改造前逐字一致。
   */
  mediaGenerationTurn?: boolean;
};

export type CoworkContinueOptions = {
  skipInitialUserMessage?: boolean;
  /** Marks the turn as the hidden prewarm ping (guards the prewarm abort timer). */
  isPrewarmTurn?: boolean;
  /** Opt in to the adapter-level city-clarification gate (app cowork turns only). */
  clarifyGate?: boolean;
  systemPrompt?: string;
  skillIds?: string[];
  allowAutomaticSkillRouting?: boolean;
  messageSkillIds?: string[];
  skillPlacements?: CoworkSkillPlacement[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  imageAttachments?: CoworkImageAttachment[];
  mediaSelection?: CoworkMediaSelection;
  workflowKind?: SkinWorkflowKind;
  mediaReferences?: CoworkMediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  /** 见 CoworkStartOptions.manualModelSelection。 */
  manualModelSelection?: boolean;
  /** 见 CoworkStartOptions.mediaGenerationTurn。 */
  mediaGenerationTurn?: boolean;
};

export interface CoworkSessionPatchResult {
  modelOverride?: string;
  thinkingLevel?: string;
}

export interface CoworkRuntime {
  on<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this;
  off<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this;
  startSession(sessionId: string, prompt: string, options?: CoworkStartOptions): Promise<void>;
  continueSession(sessionId: string, prompt: string, options?: CoworkContinueOptions): Promise<void>;
  submitBtw?(sessionId: string, question: string, runId: string): Promise<CoworkBtwSubmitResponse>;
  abortBtw?(sessionId: string, runId: string): Promise<CoworkBtwAbortResponse>;
  submitSteer?(sessionId: string, text: string, clientSteerId: string): Promise<CoworkSteerResponse>;
  runGoalCommand?(sessionId: string, command: string): Promise<CoworkGoal | null>;
  patchSession?(sessionId: string, patch: OpenClawSessionPatch): Promise<CoworkSessionPatchResult | void>;
  getContextUsage?(sessionId: string): Promise<CoworkContextUsage | null>;
  compactContext?(sessionId: string): Promise<{ compacted: boolean; reason?: string; usage?: CoworkContextUsage | null }>;
  getForkCompactionSummary?(sessionId: string, beforeCreatedAt?: number): Promise<CoworkForkCompactionSummary | null>;
  stopSession(sessionId: string): void;
  /**
   * 交接换绑专用（超限卡片「新建对话」）：把源会话在引擎侧的一切运行停掉，并让它彻底
   * 闭嘴。与 stopSession 的差别只在「本地已经没有活跃 turn、引擎那一轮却还在跑」时
   * 也按 sessionKey 停 —— 详见 openclawRuntimeAdapter 里的同名实现。
   *
   * 可选：别的 runtime 实现没有这条时，router 会退回 stopSession。
   */
  stopSessionForScheduledTaskHandoff?(sessionId: string): void;
  stopAllSessions(): void;
  respondToPermission(requestId: string, result: PermissionResult): void | Promise<void>;
  isSessionActive(sessionId: string): boolean;
  getSessionConfirmationMode(sessionId: string): 'modal' | 'text' | null;
  deleteSubagentSession?(parentSessionId: string, runId: string): Promise<boolean>;
  onSessionDeleted?(sessionId: string): void;
}
