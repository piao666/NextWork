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
   * renderer services/modelModePreference.ts）。UI 手选会
   * 把选中的模型同时写进 agent 默认模型，于是 adapter 里
   * isSessionModelUserPicked 那套「override ≠ agent 默认」的判据对手选失效，
   * 手选会话看起来像 auto 路由。没有这个标志，手选模型被上游下架后会被 auto
   * failover / 档位路由悄悄换掉，而不是停下来报错（2026-09-22 用户要求：
   * 非 auto 模式必须第一时间停止并在对话里标注模型不可用）。
   */
  manualModelSelection?: boolean;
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
  stopAllSessions(): void;
  respondToPermission(requestId: string, result: PermissionResult): void | Promise<void>;
  isSessionActive(sessionId: string): boolean;
  getSessionConfirmationMode(sessionId: string): 'modal' | 'text' | null;
  deleteSubagentSession?(parentSessionId: string, runId: string): Promise<boolean>;
  onSessionDeleted?(sessionId: string): void;
}
