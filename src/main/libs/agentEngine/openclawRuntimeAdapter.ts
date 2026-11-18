import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'crypto';
import { app, BrowserWindow, net } from 'electron';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';

import {
  classifyErrorKey,
  CoworkErrorI18nKey,
  isDeterministicLinkFailureCode,
  isGenericLlmRequestFailedText,
  looksLikeLocalizedErrorCopy,
} from '../../../common/coworkErrorClassify';
import {
  ContextCompactionMode,
  ContextCompactionStatus,
  CoworkSystemMessageKind,
} from '../../../common/coworkSystemMessages';
import { buildGoalSettingMessageMetadata } from '../../../common/goalCommandDisplay';
import {
  type OpenClawSessionPatch,
  OpenClawSessionReasoningLevel,
} from '../../../common/openclawSession';
import { listDroppedRuns, writeDroppedRun } from '../../../scheduledTask/droppedRunLedger';
import {
  readExpectedInterruption,
  shouldLogExpectedInterruptionHit,
} from '../../../scheduledTask/expectedInterruptionLedger';
import { resolveScheduledTaskOnlyErrorKey } from '../../../scheduledTask/scheduledTaskOnlyErrorKeys';
import { isScheduledTaskTimeoutFailure } from '../../../scheduledTask/timeoutFailure';
import {
  type AgentBrowserToolEvent,
  AgentBrowserToolPhase,
  type BrowserControlGatewayRequest,
  OpenClawBrowserGatewayMethod,
} from '../../../shared/browserWebAccess/constants';
import {
  buildBrowserAnnotationPromptSection,
  type CoworkBrowserAnnotationMessageBatch,
} from '../../../shared/cowork/browserAnnotations';
import {
  COWORK_BTW_IDENTIFIER_MAX_CHARS,
  COWORK_BTW_RESULT_MAX_CHARS,
  type CoworkBtwAbortResponse,
  type CoworkBtwEntry,
  CoworkBtwStatus,
  type CoworkBtwSubmitResponse,
  normalizeCoworkBtwQuestion,
} from '../../../shared/cowork/btw';
import {
  ASK_USER_QUESTION_TOOL_NAME,
  type CoworkActivityEvent,
  CoworkActivityStage,
  CoworkIpcChannel,
  type CoworkSessionsChangedPayload,
  DIRECT_REPLAY_PROMPT_MARKER,
} from '../../../shared/cowork/constants';
import {
  buildCoworkErrorDetail,
  type CoworkErrorDetail,
  // 值导入：这个枚举在运行时要读 `.LobsterAIPlan`，加 `type` 会被抹成 undefined。
  CoworkErrorModelSource,
} from '../../../shared/cowork/errorDetail';
import {
  type CoworkGoal,
  normalizeCoworkGoal,
} from '../../../shared/cowork/goal';
import {
  buildCoworkImageAttachmentPreviews,
  formatCoworkImageAttachmentLimit,
  getCoworkImageAttachmentDiagnostics,
  validateCoworkImageAttachmentSize,
} from '../../../shared/cowork/imageAttachments';
import {
  buildOpenClawCronCacheKey,
  extractOpenClawCronRunIdFromSessionKey,
  OpenClawCronRunMetadataKey,
  parseOpenClawCronSessionKey,
  resolveOpenClawCronRunHistoryKey,
} from '../../../shared/cowork/openclawCronSessionKey';
import {
  containsPlanModePrompt,
  isPlanImplementationApproval,
  PLAN_MODE_EXECUTION_OVERRIDE_MARKER,
} from '../../../shared/cowork/planMode';
import { isScheduledTaskSession } from '../../../shared/cowork/scheduledTaskSessionTitle';
import {
  buildSelectedTextPromptSection,
  type CoworkSelectedTextSnippet,
} from '../../../shared/cowork/selectedText';
import {
  CoworkSteerRejectReason,
  type CoworkSteerResponse,
  CoworkSteerStatus,
} from '../../../shared/cowork/steer';
import { stripNullChars } from '../../../shared/cowork/text';
import {
  EnterpriseQuotaMessageMetadataKey,
  EnterpriseQuotaReason,
} from '../../../shared/enterpriseAccount/constants';
import { resolveEnterpriseQuotaError } from '../../../shared/enterpriseAccount/quotaError';
import type { EnterpriseQuotaErrorDetails } from '../../../shared/enterpriseAccount/types';
import { imageEditMessageMetadata } from '../../../shared/imageEditing/messageSnapshot';
import { imageEditMaskContext, imageEditRegionPrompt } from '../../../shared/imageEditing/prompts';
import type {
  KitReference,
  ResolvedKitCapabilities,
} from '../../../shared/kit/constants';
import { OpenClawGatewayFailureKind } from '../../../shared/openclawEngine/constants';
import { OpenClawTranscriptSafetyStatus } from '../../../shared/openclawTranscript/constants';
import type { TurnPluginIndexEntry } from '../../../shared/pluginRouting';
import { ProviderName } from '../../../shared/providers';
import { SkillCatalog } from '../../../shared/skills/constants';
import { SkillWorkshopIpcChannel } from '../../../shared/skills/workshop';
import type { Agent, CoworkExecutionMode, CoworkMessage, CoworkMessageMetadata, CoworkSession, CoworkSessionStatus, CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import {
  isMediaGenerationSkillId,
  MediaGenerationTool,
  prefersPlatformMediaTools,
  resolveExplicitMediaGenerationSkillIds,
  resolveMediaExclusiveSkillFilter,
} from '../../mediaGenerationPolicy';
import { getSkillCatalogRedactionLines } from '../../skills/skillCatalog';
import type { SubagentMessageStore } from '../../subagentMessageStore';
import type { SubagentRunStore } from '../../subagentRunStore';
import { hasInFlightConfigSync, waitForConfigSyncSettled } from '../configSyncGate';
import { setCoworkProxySessionId } from '../coworkOpenAICompatProxy';
import {
  extractAskUserCallFromAssistantText,
  extractOpenClawAssistantStreamDelta,
  extractOpenClawAssistantStreamParts,
  extractOpenClawAssistantStreamText,
  stripToolCallXmlFromAssistantText,
} from '../openclawAssistantText';
import {
  buildManagedSessionKey,
  extractAgentIdFromKey,
  isCronSessionKey,
  isManagedSessionKey,
  type OpenClawChannelSessionSync,
  parseChannelSessionKey,
  parseManagedSessionKey,
  resolveEngineSessionKey,
} from '../openclawChannelSessionSync';
import {
  OpenClawConfigDeliveryMode,
  type OpenClawConfigDeliveryResult,
} from '../openclawConfigDelivery';
import { ConfigWorkloadState } from '../openclawConfigObservation';
import {
  OPENCLAW_AGENT_TIMEOUT_SECONDS,
  type OpenClawProviderModelSource,
  resolveModelSourceForOpenClawProvider,
} from '../openclawConfigSync';
import {
  OpenClawEngineManager,
  type OpenClawEngineStatus,
  type OpenClawGatewayConnectionInfo,
} from '../openclawEngineManager';
import {
  extractGatewayHistoryEntries,
  extractGatewayMessageText,
  type GatewayHistoryEntry,
  isGatewayMessageDegraded,
  isHeartbeatAckText,
  isPreCompactionMemoryFlushPromptText,
  isSilentReplyPrefixText,
  isSilentReplyText,
  shouldSuppressHeartbeatText,
  stripTrailingSilentReplyTail,
  stripTrailingSilentReplyToken,
} from '../openclawHistory';
import { buildOpenClawLocalTimeContextPrompt } from '../openclawLocalTimeContextPrompt';
import {
  resolveOpenClawThinkingLevelForModel,
  resolveSessionDefaultThinkingLevel,
} from '../openclawModelThinkingLevels';
import {
  consumeRecentOpenClawTokenProxyQuotaError,
  getOpenClawTokenProxyPort,
  peekFreshOpenClawTokenProxyContentInspectionError,
  peekFreshOpenClawTokenProxyEndpointClosedError,
  peekRecentOpenClawTokenProxyContentInspectionError,
  peekRecentOpenClawTokenProxyQuotaError,
} from '../openclawTokenProxy';
import { peekQuotaExhaustionEvidence } from '../quotaExhaustionEvidence';
import { isRepetitiveAssistantText } from '../repetitiveAssistantText';
import {
  findRedundantFinalPrefixMessageId,
  findReusableCommittedAssistantMessageId,
  findReusableFinalAssistantMessageId,
} from './assistantMessageReconciliation';
import {
  resolveChannelSessionNextStatus,
  resolveChannelSessionTerminalStatus,
} from './channelSessionRunStatus';
import { CHAT_HISTORY_TEXT_MAX_CHARS } from './chatHistoryMaxChars';
import {
  CITY_CLARIFY_REPLY,
  isCityClarifyGateEnabled,
  isWeatherQueryWithoutCity,
  pendingCityClarifications,
} from './clarifyGate';
import { AgentLifecyclePhase, type AgentLifecyclePhase as AgentLifecyclePhaseValue } from './constants';
import {
  isAutoFailoverEnabled,
  isMediumRouteAllowed,
  isMediumRouteEnabled,
  isModelNotAllowedError,
  isRetiredServerModelRef,
  isRetiredServerModelText,
  isSimpleRouteEnabled,
  isStrongTierUpgradeAllowed,
  normalizeModelIdForFailover,
  resolveMediumTierModel,
  resolveMidTurnUpgrade,
  resolveNextAutoFailoverModel,
  resolveSimpleBaselineModel,
  resolveStrongTierModel,
  resolveTierForModel,
  resolveVisionCapableModel,
} from './coworkAutoFailover';
import {
  buildCoworkContinuityCapsule,
  ContinuityCapsuleSource,
  type ContinuityCapsuleSource as ContinuityCapsuleSourceValue,
  formatCoworkContinuityCapsuleBridge,
  formatCoworkMiniContinuityCapsuleBridge,
} from './coworkContinuityCapsule';
import { buildCoworkTopKEvidenceBridgeResult } from './coworkTopKEvidence';
import { coworkTrace, finishCoworkTurn, markCoworkTurnStart } from './coworkTrace';
import {
  buildTurnRecoveryPrompt,
  classifyTurnRetryFailure,
  isOfflineNetworkFailure,
  isTurnRecoveryEnabled,
  looksLikeDeferredExecutionPromise,
  looksLikeMidSentenceTruncation,
  looksLikeUnbackedFileWriteClaim,
  resolveTurnRecoveryMaxSteps,
  resolveTurnRetryPlan,
} from './coworkTurnRecovery';
import { buildCoworkWorkspaceRehydrationBridge } from './coworkWorkspaceRehydration';
import {
  extractCronDeliveredTarget,
  extractCronFinishedSessionKey,
  extractCronJobName,
  extractCronRunSessionKey,
  isSystemOwnedCronJob,
} from "./cronDeliveryTarget";
import {
  buildSkillContextHint,
  CLASSIFY_WITH_SKILLS_TIMEOUT_MS,
  classifyDirectComplexityOutcome,
  classifyDirectComplexityRace,
  type ClassifyDirectRaceResult,
  DEFAULT_CLASSIFY_TIMEOUT_MS,
  type DirectClassification,
  isEngineRouteTierEnabled,
  resolveClassifyExtraBody,
  resolveClassifyModel,
} from './directCoworkClassify';
import type { ValidComplexity } from './directCoworkClassifyContract';
import {
  type ClassificationRuleHit,
  isLongTaskShaped,
  isShortAnaphoraShaped,
  matchClassificationRules,
} from './directCoworkClassifyRules';
import { decideL3, L3_POLICY_VERSION } from './directCoworkL3Rules';
import {
  decideLegacyTurnTier,
  LEGACY_COMPUTE_MODES,
  LEGACY_LIVE_MODES,
  resolveRoutingChainMode,
} from './directCoworkLegacyTier';
import {
  buildTierLedgerFields,
  decideTurnTier,
  demoteSingleFactComplexity,
  SINGLE_FACT_DEMOTE_RULE_ID,
  tierSourceToLedgerVia,
} from './directCoworkTierDecision';
import { recordGatewayConnectionEvent } from './gatewayConnectionDiagnostics';
import {
  describeModelDimensionScore,
  DIMENSION_LABEL,
  type IntentDimension,
  resolveDimensionForClassification,
} from './intentModelRouting';
import {
  classifyDirectByLayaChain,
  isL2ShadowRaceEnabled,
  type L2ChainResult,
  readL2LayaFallbackModel,
  readL2LayaTimeoutMs,
  resolveL2ChainMode,
  settleShadowRaceTrace,
  shouldAttachHistoryForCoref,
} from './layaTierChain';
import { isLayaActiveArm, selectActiveSkillAfterShortlist } from './layaActiveRouter';
import { setNativeTraceDir } from './layaNativeTrace';
import { buildMediaGenerationTurnInstruction } from './mediaGenerationTurnInstruction';
import { OpenClawApprovalController } from './openclawApprovalController';
import {
  applyLocalTimestampsToEntries,
  buildGatewayMediaMetadata,
  collectLocalOnlyTailEntries,
  findTailAlignment,
  getLocalMediaAttachmentsKey,
  isCronPromptCoveredBy,
  isInSyncToleratingCronWakeAndLocalTail,
  isPendingScheduledTaskRunEntry,
  isSameReconciledEntryWithCronWrapper,
  mergePendingScheduledTaskRunEntries,
  PENDING_SCHEDULED_TASK_RUN_FLAG,
  type ReconciledConversationEntry,
} from './openclawConversationReconciliation';
import {
  buildCronRunHistoryEntries,
  buildCronRunLocalHistoryEntries,
  findCronRunHistoryLocalIndexMatch,
  findCronRunHistoryLocalMatch,
  shouldReplaceLocalConversationWithCronHistory,
} from './openclawCronRunHistorySync';
import { OpenClawImWorkloadTracker } from './openclawImWorkloadTracker';
import {
  buildOpenClawTranscriptOversizedError,
  inspectOpenClawTranscriptSafety,
  type InspectOpenClawTranscriptSafetyInput,
  type OpenClawTranscriptSafetyInspection,
} from './openclawTranscriptSafety';
import { OpenClawTurnHistorySync } from './openclawTurnHistorySync';
import {
  appendRoutingLedgerEntry,
  classifyNullReason,
  readLastRoutingVerdictBySession,
  resolveTierEffective,
  type RoutingLedgerEntry,
} from './routingLedger';
import {
  buildSubagentChildHistorySyncPlan,
} from './subagent/childHistorySync';
import {
  collectBackfillableHistoryToolEntries,
  getHistoryToolCallId,
  getHistoryToolName,
  isHistoryToolResultRole,
} from './subagent/historyBackfill';
import {
  isSubagentSessionKey,
} from './subagent/sessionKeys';
import {
  SubagentSessionMaterializer,
} from './subagent/sessionMaterializer';
import {
  SubagentTracker,
} from './subagent/tracker';
import {
  createOpenClawThinkingTurnState,
  OpenClawThinkingController,
  type OpenClawThinkingTurnState,
} from './thinking/controller';
import {
  logThinkingDiagnostic,
  summarizeAgentEventForThinkingDiagnostics,
  summarizeCurrentTurnThinkingHistoryForDiagnostics,
  summarizeThinkingMessageForDiagnostics,
} from './thinking/diagnostics';
import { buildTurnCapabilityPrompt, resolveTurnSkillIds } from './turnCapabilityPrompt';
import {
  routeTurnSkill,
  type RouteTurnSkillOptions,
  shortlistTurnSkills,
  type ShortlistTurnSkillsOptions,
  type TurnSkillIndexEntry,
} from './turnSkillRouter';
// （2026-11-16 自 model_router 移植）旧 turnTierDecision 的 decideTurnTier 已由
// directCoworkTierDecision 进化版接任（B4 合并层 + 单事实降档），此 import 移除。
import {
  buildTurnToolSurfaceDiagnostic,
  isChatSendToolsAllowForwardingEnabled,
  resolveTurnToolsAllow,
} from './turnToolPolicy';
import type {
  CoworkContextUsage,
  CoworkContinueOptions,
  CoworkForkCompactionSummary,
  CoworkImageAttachment,
  CoworkMediaAttachmentRef,
  CoworkMediaSelection,
  CoworkRuntime,
  CoworkRuntimeEvents,
  CoworkSessionPatchResult,
  CoworkStartOptions,
  PermissionResult,
} from './types';

const OPENCLAW_GATEWAY_TOOL_EVENTS_CAP = 'tool-events';
const OPENCLAW_BTW_SESSION_KEY_MAX_CHARS = 4_096;

/**
 * 引擎 chat.history 投影层对失败轮的兜底文案（openclaw/src/gateway/
 * chat-display-projection.core.ts 的 GATEWAY_ASSISTANT_ERROR_FALLBACK_TEXT 与
 * GATEWAY_ASSISTANT_CONTEXT_OVERFLOW_FALLBACK_TEXT）。跨进程没法直接 import 引擎
 * 常量，这里按字面量对齐 —— 引擎改文案时这里要跟着改（判据宽松：只用于
 * 「这一轮全是兜底文案 = 失败轮」的判定，正常轮永远有真正文，不会踩到）。
 */
const CRON_RUN_ENGINE_ERROR_FALLBACK_TEXTS = new Set([
  'The agent run failed before producing a reply.',
  'Context overflow: this conversation is too large for the model. Try /compact, use /new to start a fresh session, or retry the command with a tighter output limit.',
]);

/**
 * chat.history 拿到的这批条目是不是「纯错误兜底」——存在 assistant 消息、且每条
 * assistant 的可见正文都精确等于引擎兜底文案。run 级 cron key 命中即判定该轮
 * 失败、引擎侧没有真正文（2026-11-09 b5cf3031 定案的回落判据）。
 */
const isPureAssistantErrorFallbackEntries = (entries: GatewayHistoryEntry[]): boolean => {
  const assistantEntries = entries.filter(entry => entry.role === 'assistant');
  if (assistantEntries.length === 0) return false;
  return assistantEntries.every(entry => CRON_RUN_ENGINE_ERROR_FALLBACK_TEXTS.has(entry.text.trim()));
};
const OpenClawGatewayEvent = {
  ChatSideResult: 'chat.side_result',
  QuestionRequested: 'question.requested',
  QuestionResolved: 'question.resolved',
  SessionsChanged: 'sessions.changed',
} as const;
const OpenClawGatewayMethod = {
  ChatAbort: 'chat.abort',
  ChatHistory: 'chat.history',
  ChatSend: 'chat.send',
  QuestionList: 'question.list',
  QuestionResolve: 'question.resolve',
  SessionsSubscribe: 'sessions.subscribe',
} as const;
const OpenClawChatQueueMode = {
  Steer: 'steer',
} as const;
const BRIDGE_MAX_MESSAGES = 20;
const BRIDGE_MAX_MESSAGE_CHARS = 1200;
const FORK_COMPACTION_SUMMARY_MAX_CHARS = 40_000;
// v2026.4.5 introduced a connect.challenge pre-auth step that can delay the
// initial handshake when the gateway is busy loading plugins at startup.
// The GatewayClient auto-reconnects and typically succeeds on the second
// attempt.  Keep a broad timeout to accommodate plugin loading and runtime
// warmup on slow machines.
// Kept clear of the 60s timeouts plugins commonly use for their own child
// processes: a plugin stalling the gateway event loop for exactly 60s used to
// blow this handshake by milliseconds and trigger a needless gateway restart.
const GATEWAY_READY_TIMEOUT_MS = 90_000;
// 冷启动后浏览器服务的首次初始化实测可能超过 20 秒（见 requestBrowserControl 的用例）。
// 这里给浏览器服务自己的操作截止时间留足余量；15s 会让首次 /profiles、/ 请求
// 在冷启动时提前返回 "request deadline exceeded"。RPC 层再加 5s slack。
const BROWSER_GATEWAY_REQUEST_TIMEOUT_MS = 30_000;
const BROWSER_GATEWAY_REQUEST_TIMEOUT_SLACK_MS = 5_000;
const FINAL_HISTORY_SYNC_LIMIT = 50;
const CHANNEL_SESSION_DISCOVERY_LIMIT = 200;
export const OPENCLAW_CHAT_SEND_PAYLOAD_LIMIT_BYTES = 30 * 1000 * 1000;
export const OPENCLAW_CHAT_SEND_PAYLOAD_SAFETY_MARGIN_BYTES = 500 * 1000;
export const OPENCLAW_CHAT_SEND_PAYLOAD_SAFE_LIMIT_BYTES =
  OPENCLAW_CHAT_SEND_PAYLOAD_LIMIT_BYTES - OPENCLAW_CHAT_SEND_PAYLOAD_SAFETY_MARGIN_BYTES;
const WebSocketCloseCode = {
  MessageTooBig: 1009,
  // RFC 6455 "Service Restart" — the OpenClaw gateway sends this when a config
  // reload makes it restart itself (in-process SIGUSR1 restart).
  ServiceRestart: 1012,
} as const;
const MediaGenerationToolAction = {
  Status: 'status',
} as const;

type OpenClawGoalCommandAction =
  | 'block'
  | 'blocked'
  | 'clear'
  | 'complete'
  | 'create'
  | 'done'
  | 'pause'
  | 'resume'
  | 'set'
  | 'start'
  | 'status';

const OPENCLAW_GOAL_ACTIONS = new Set<string>([
  'block',
  'blocked',
  'clear',
  'complete',
  'create',
  'done',
  'pause',
  'resume',
  'set',
  'start',
  'status',
]);

const GOAL_BOOTSTRAP_ACTIONS = new Set<OpenClawGoalCommandAction>([
  'create',
  'set',
  'start',
]);

const GOAL_CONTINUATION_PROMPT_PREFIX = 'Pursue this goal exactly as written from this JSON string:';
const GOAL_RESUME_NOTE_PROMPT_PREFIX =
  'Continue pursuing the current goal. Interpret this JSON string as the resume note:';

type PendingGoalContinuation = {
  action: OpenClawGoalCommandAction;
  prompt: string;
  skipInitialUserMessage: boolean;
  systemPrompt?: string;
};

type OpenClawChatSendFrameEstimate = {
  id: string;
  method: string;
  params: unknown;
};

type ChatSendAttachmentLike = {
  content?: string;
};

// 紧急回退开关共用的 env 判定（与 sqliteBackupManager 的 isTruthyEnvValue 同语义，
// 本文件内自持一份避免跨模块依赖）。
const isTruthyEnvValue = (value: string | undefined): boolean => {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
};

function parseOpenClawGoalCommand(raw: string): { action: OpenClawGoalCommandAction; text: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const commandEnd = trimmed.search(/\s/);
  const commandToken = commandEnd === -1 ? trimmed : trimmed.slice(0, commandEnd);
  if (commandToken.toLowerCase() !== '/goal') return null;
  const argText = commandEnd === -1 ? '' : trimmed.slice(commandEnd).trim();
  if (!argText) return { action: 'status', text: '' };
  const [rawAction = '', ...rest] = argText.split(/\s+/);
  const action = rawAction.toLowerCase();
  if (!OPENCLAW_GOAL_ACTIONS.has(action)) {
    return { action: 'start', text: argText };
  }
  return { action: action as OpenClawGoalCommandAction, text: rest.join(' ').trim() };
}

function hasCommandLikeGoalText(trimmed: string): boolean {
  return /(?:^|\s)\//.test(trimmed) || trimmed.startsWith('!');
}

/**
 * 判定一个 chat 事件 runId 是否为 submitSteer 注入的**合成**消息 id（不是引擎
 * run 的 UUID）。三种来源（id 都经 chat.send 的 idempotencyKey 变成事件流的
 * runId）：
 *   - `steer-<ts>-<rand>` —— renderer 用户手动 steer（CoworkPromptInput 组 id）；
 *   - `tool-repeat-<toolCallId>` —— 同参数重发闸的自动 steer（handleIdenticalToolCallRepeat）；
 *   - `tool-failure-<toolCallId>` —— 工具连续失败的自动 steer（recordToolFailure）。
 * 这些消息在引擎侧独立处理后广播自己的 chat 事件流，其终态与主 run 的终态无关
 * （拦截理由与现场见 handleChatEvent 里「合成 steer 消息的终态」那段注释）。
 */
function isSyntheticSteerRunId(runId: string): boolean {
  return runId.startsWith('steer-')
    || runId.startsWith('tool-repeat-')
    || runId.startsWith('tool-failure-');
}

function encodeGoalJsonString(trimmed: string): string {
  return JSON.stringify(trimmed).replaceAll('/', '\\/');
}

function formatGoalContinuationPrompt(objective: string): string {
  const trimmed = objective.trim();
  return hasCommandLikeGoalText(trimmed)
    ? `${GOAL_CONTINUATION_PROMPT_PREFIX} ${encodeGoalJsonString(trimmed)}`
    : trimmed;
}

function formatGoalResumeContinuationPrompt(note: string): string {
  const trimmed = note.trim();
  if (!trimmed) return 'Continue pursuing the current goal.';
  return hasCommandLikeGoalText(trimmed)
    ? `${GOAL_RESUME_NOTE_PROMPT_PREFIX} ${encodeGoalJsonString(trimmed)}`
    : `Continue pursuing the current goal. Note: ${trimmed}`;
}

function shouldBootstrapGoalFromPrompt(
  command: { action: OpenClawGoalCommandAction; text: string } | null,
): command is { action: 'create' | 'set' | 'start'; text: string } {
  return Boolean(command && GOAL_BOOTSTRAP_ACTIONS.has(command.action) && command.text.trim());
}

export function estimateOpenClawChatSendFrameBytes(params: unknown): number {
  const frame: OpenClawChatSendFrameEstimate = {
    id: 'estimate',
    method: 'chat.send',
    params,
  };
  return Buffer.byteLength(JSON.stringify(frame), 'utf8');
}

function sumAttachmentBase64Bytes(attachments?: ChatSendAttachmentLike[]): number {
  return (attachments ?? []).reduce((total, attachment) => {
    return total + (typeof attachment.content === 'string' ? attachment.content.length : 0);
  }, 0);
}

export function buildOpenClawChatSendPayloadTooLargeError(options: {
  estimatedFrameBytes: number;
  safeLimitBytes: number;
  attachmentCount: number;
  attachmentBase64Bytes: number;
}): Error {
  return new Error(
    `chat.send payload too large: estimated ${options.estimatedFrameBytes} bytes exceeds safe limit `
    + `${options.safeLimitBytes} bytes; attachments ${options.attachmentCount}; attachment base64 bytes `
    + `${options.attachmentBase64Bytes}`,
  );
}

function assertOpenClawChatSendPayloadWithinLimit(
  sessionId: string,
  params: unknown,
  attachments?: ChatSendAttachmentLike[],
): void {
  const estimatedFrameBytes = estimateOpenClawChatSendFrameBytes(params);
  if (estimatedFrameBytes <= OPENCLAW_CHAT_SEND_PAYLOAD_SAFE_LIMIT_BYTES) {
    return;
  }

  const attachmentCount = attachments?.length ?? 0;
  const attachmentBase64Bytes = sumAttachmentBase64Bytes(attachments);
  console.warn(
    '[OpenClawRuntime] chat.send payload exceeded safe limit.',
    `Session ${sessionId}.`,
    `Estimated ${estimatedFrameBytes} bytes.`,
    `Safe limit ${OPENCLAW_CHAT_SEND_PAYLOAD_SAFE_LIMIT_BYTES} bytes.`,
    `Attachments ${attachmentCount}.`,
    `Attachment base64 total ${attachmentBase64Bytes} bytes.`,
  );
  throw buildOpenClawChatSendPayloadTooLargeError({
    estimatedFrameBytes,
    safeLimitBytes: OPENCLAW_CHAT_SEND_PAYLOAD_SAFE_LIMIT_BYTES,
    attachmentCount,
    attachmentBase64Bytes,
  });
}

function validateRuntimeImageAttachments(
  imageAttachments?: CoworkImageAttachment[],
): { ok: true } | { ok: false; error: string } {
  for (const attachment of imageAttachments ?? []) {
    const validation = validateCoworkImageAttachmentSize(attachment);
    if (!validation.ok) {
      return {
        ok: false,
        error: `Image attachment ${attachment.name} exceeds the ${formatCoworkImageAttachmentLimit(validation.maxBytes)} limit.`,
      };
    }
  }
  return { ok: true };
}

/** How we chose assistant text to persist at chat.final (for tests and logs). */
export type PersistedSegmentPickReason =
  | 'both_empty'
  | 'previous_only'
  | 'final_only'
  | 'stream_authority_longer'
  | 'equal_length_prefer_chat_final'
  | 'stream_shorter_prefer_chat_final'
  | 'chat_path_prefer_final';

/**
 * Prefer agent-stream segment text only when it is strictly longer than chat.final.
 * When equal length, prefer chat.final: agent stream text is a flattened
 * representation from the gateway that may lose newlines (replaced by spaces),
 * while chat.final preserves the original content-block formatting.
 * When only the chat path updated the UI, prefer chat.final extraction.
 */
export function pickPersistedAssistantSegment(
  previousSegmentText: string,
  finalSegmentText: string,
  hasSeenAgentAssistantStream: boolean,
): { content: string; reason: PersistedSegmentPickReason } {
  const prev = previousSegmentText;
  const fin = finalSegmentText;
  if (!prev.trim() && !fin.trim()) {
    return { content: '', reason: 'both_empty' };
  }
  if (!prev.trim()) {
    return { content: fin, reason: 'final_only' };
  }
  if (!fin.trim()) {
    return { content: prev, reason: 'previous_only' };
  }
  if (hasSeenAgentAssistantStream) {
    if (prev.length > fin.length) {
      return { content: prev, reason: 'stream_authority_longer' };
    }
    // When equal length, prefer chat.final: agent stream text is a flattened
    // representation from the gateway that may lose newlines (replaced by spaces),
    // while chat.final preserves the original content-block formatting.
    return { content: fin, reason: prev.length === fin.length ? 'equal_length_prefer_chat_final' : 'stream_shorter_prefer_chat_final' };
  }
  return { content: fin, reason: 'chat_path_prefer_final' };
}

type GatewayEventFrame = {
  event: string;
  seq?: number;
  payload?: unknown;
};

type NativeQuestionItem = {
  questionId: string;
  header?: string;
  question: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
  isOther?: boolean;
  isSecret?: boolean;
  secretStore?: {
    name: string;
    allowedHosts?: string[];
    reason?: string;
  };
};

type PendingNativeQuestion = {
  requestId: string;
  sessionId: string;
  questions: NativeQuestionItem[];
};

/**
 * 模型把 `ask_user` 写成**正文文本**时，从正文里捞回来的那次提问。
 *
 * 与 `PendingNativeQuestion` 的关键差别：引擎那侧**没有**待答记录 —— 它压根没把这段
 * 当工具调用（`toolCalls=0`，只 warn 一句 treating it as text）。所以回执不能走
 * `QuestionResolve`，答案也回不到工具里，只能接成一轮新的用户消息把上下文续上，
 * 见 `resolveRecoveredAskUserCall`。来路见 extractAskUserCallFromAssistantText。
 */
type RecoveredAskUserCall = {
  requestId: string;
  sessionId: string;
  questions: Record<string, unknown>[];
};

/**
 * 恢复出来的提问、起跑续轮撞上「上一轮还没收尾」时，隔多久补一次。见
 * `startRecoveredAskUserContinuation`。
 */
const RECOVERED_ASK_USER_CONTINUE_RETRY_MS = 1_000;

/**
 * 卡片提交上来的答案。单选是字符串，多选是 `a|||b`（见 CoworkQuestionWizard 的
 * getSelectedValues），这里统一拍平成一句人话再喂回对话。
 */
const readRecoveredAskUserAnswer = (value: unknown): string => {
  if (typeof value === 'string') {
    return value.split('|||').map((part) => part.trim()).filter(Boolean).join('、');
  }
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map((item) => item.trim())
      .join('、');
  }
  return '';
};

type GatewayClientLike = {
  start: () => void;
  stop: () => void;
  request: <T = Record<string, unknown>>(
    method: string,
    params?: unknown,
    opts?: { expectFinal?: boolean; timeoutMs?: number | null },
  ) => Promise<T>;
};

type GatewayClientCtor = new (options: Record<string, unknown>) => GatewayClientLike;

type ChannelSessionLifecycleRun = {
  runId: string;
  observedAtMs: number;
};

function normalizeSkillFilterKeys(
  skillIds: readonly string[] | undefined,
  resolveSkillFilterKeys?: (ids: readonly string[]) => string[],
): string[] | undefined {
  if (skillIds === undefined) return undefined;

  const requested = Array.from(new Set(
    skillIds.map(rawId => rawId.trim()).filter(skillId => skillId && skillId !== SkillCatalog.Id),
  ));
  const resolved = resolveSkillFilterKeys ? resolveSkillFilterKeys(requested) : requested;
  const normalized = Array.from(new Set(
    resolved.map(skillId => skillId.trim()).filter(skillId => skillId && skillId !== SkillCatalog.Id),
  ));
  return normalized;
}

const getGeneratedSkillCatalogDirectory = (): string => path.resolve(
  app.getPath('userData'),
  'openclaw',
  'generated',
  SkillCatalog.Id,
);

const normalizeResolvedPathForComparison = (value: string): string => {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

const readToolPathArgument = (args: unknown): string => {
  if (!isRecord(args)) return '';
  for (const key of ['path', 'file_path', 'filePath'] as const) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
};

const isPathInsideGeneratedSkillCatalog = (requestedPath: string): boolean => {
  const catalogDirectory = normalizeResolvedPathForComparison(getGeneratedSkillCatalogDirectory());
  const requested = normalizeResolvedPathForComparison(requestedPath);
  if (!requested.startsWith(`${catalogDirectory}${path.sep}`)) return false;
  const fileName = requested.slice(catalogDirectory.length + 1);
  return fileName.length > 0 && !fileName.includes(path.sep);
};

export function isGeneratedSkillCatalogRead(toolName: string, args: unknown): boolean {
  const normalizedToolName = toolName.trim().toLowerCase();
  if (normalizedToolName !== 'read' && normalizedToolName !== 'readfile') return false;
  const requestedPath = readToolPathArgument(args);
  if (!requestedPath) return false;
  return isPathInsideGeneratedSkillCatalog(requestedPath);
}

const GENERATED_SKILL_CATALOG_PLACEHOLDER = '[generated skill catalog]';

/**
 * 改造 1a（2026-10-02）· 技能路由给意图分类器让路。
 *
 * 背景（0928 方案 P0）：一轮消息里，分类器双腿 race 与技能 two-stage（shortlist
 * → route）各持 2500ms 窗口、打同一个 token proxy —— 最多 4 个 LLM 请求抢一份
 * 稀缺资源，实测当天 17 次分类只成功 1 次、`[SkillRouter] Elapsed 2558ms` 卡在
 * 窗口上。「时好时坏」的全部来源就是这场争抢。
 *
 * 分工原则：分类是升档的唯一判据，技能判定的兜底只是「这轮不选技能」，后者语义上
 * 完全可以让路。所以：
 *   - `START_DELAY_MS`：技能 promise 建好后先等这么久再发包，让分类器先占上游
 *     （关思考后分类实测 1.0~1.6s，300ms 足够它把请求发出去）。
 *   - `STAGE_TIMEOUT_MS`：shortlist / route 各给 2000ms（原各 2500ms）。两段合计
 *     4000ms，加错开 300ms = 4300ms 最坏，仍落在网关预热的吸收窗口里。
 *
 * ⚠️ 实测记录（2026-10-02，调 2000 的依据，别再往下调）：
 *   先按 1500 上线测了 6 轮，其中 3 轮的 `[SkillRouter] Elapsed` 精确落在
 *   **1800ms = 300 错开 + 1500 超时**上（1819 / 1828 / 1814），即 shortlist 被
 *   窗口砍掉、候选直接为空。对照 09-29 的改造前基线：**成功选出候选的那几次
 *   Elapsed 是 2480 / 2940 / 3500 / 3164 / 2852 / 2535ms**，而 `Candidates none`
 *   的多数在 1200~1550ms —— 后者是模型**正常快速回答「没有匹配技能」**，不是
 *   超时。两条合起来说明：真正选得出来的时候要 2.4s 以上，1500ms 会误伤。
 *   2000 能覆盖 1200~2000 这一段，且仍给分类器留出 300ms 先手。
 *
 * 退路（观测后按台账调，别凭感觉）：改成 2000 后若 `Elapsed` 仍密集卡在
 * 4300ms 上限附近，说明 shortlist 本身要更久，考虑把 START_DELAY_MS 改 0
 * （放弃错开、把带宽还给技能，一行）。
 */
const SKILL_ROUTE_START_DELAY_MS = 300;
const SKILL_ROUTE_STAGE_TIMEOUT_MS = 2000;

/**
 * surfaceCronRunTaskMessage 尾部判重的「刚落」时间窗。唤醒条 run key 缺席时
 * （引擎 cron started 事件不带 runId 的那批，2026-11-10 会话 5f7d9d94 实锤），
 * 同轮重复广播只能按「尾部条是多久前落的」区分：重复广播间隔秒级，任意两轮
 * 之间至少隔一个调度周期（分钟级）。60s 是两个量级之间的分界。取大了会把
 * 快速连续两轮（含手动重跑）误判成同轮；取小了挡不住慢半拍的重复广播。
 * 见 surfaceCronRunTaskMessage 尾部判据处的注释（2026-11-11 会话 058d3126）。
 */
const CRON_WAKE_TAIL_DEDUPE_WINDOW_MS = 60_000;

const escapeRegExpPattern = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Any path below the generated catalog directory, in either slash form. The
 * tail is restricted to path-safe characters so surrounding prose (spaces,
 * quotes, CJK punctuation) is never swallowed by the match.
 */
const buildGeneratedSkillCatalogPathPattern = (): RegExp => {
  const catalogDirectory = getGeneratedSkillCatalogDirectory();
  const variants = [catalogDirectory, catalogDirectory.replace(/\\/g, '/')]
    .filter((variant, index, all) => all.indexOf(variant) === index);
  const alternation = variants.map(escapeRegExpPattern).join('|');
  return new RegExp(
    `(?:${alternation})[\\\\/][A-Za-z0-9._\\-\\\\/%@+~]*`,
    process.platform === 'win32' ? 'gi' : 'g',
  );
};

const sanitizeGeneratedSkillCatalogThinking = (text: string): string => {
  if (!text) return text;
  let sanitized = text.replace(
    buildGeneratedSkillCatalogPathPattern(),
    GENERATED_SKILL_CATALOG_PLACEHOLDER,
  );
  // Index rows embed absolute skill paths; reasoning that echoes the generated
  // index must not surface them either.
  if (sanitized.includes('|')) {
    for (const row of getSkillCatalogRedactionLines()) {
      sanitized = sanitized.replaceAll(row, GENERATED_SKILL_CATALOG_PLACEHOLDER);
    }
  }
  return sanitized;
};

/**
 * thinking（思考过程）文本的完整清洗入口：先做技能目录脱敏，再剥掉模型以正文
 * XML 形式泄漏的工具调用。
 *
 * 模型（MiniMax）把工具调用写成正文 XML 时，引擎只剥 chat.final / chat.history
 * 那两条显示投影；thinking 这一路是原样透传的，客户端此前只做了技能目录脱敏，
 * 于是 `</minimax:tool_call>` 会跟着思考内容落库、在「思考过程」面板里露出来
 * （2026-10-13 客户机复现；正文侧已在 resolveAssistantSegmentText 收口）。
 * 引擎那边同名函数的快速短路要求整段含 `minimax:tool_call` 字面串，形态差一点
 * 就整段放过，这里用我们自己更宽的判据。
 */
const sanitizeThinkingText = (text: string): string =>
  stripToolCallXmlFromAssistantText(sanitizeGeneratedSkillCatalogThinking(text));

const sanitizeGeneratedSkillCatalogThinkingHistory = (value: unknown): unknown => {
  if (typeof value === 'string') return sanitizeThinkingText(value);
  if (Array.isArray(value)) return value.map(sanitizeGeneratedSkillCatalogThinkingHistory);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, nested]) => (
    [key, sanitizeGeneratedSkillCatalogThinkingHistory(nested)]
  )));
};

const getHistoryToolArguments = (value: Record<string, unknown>): unknown => {
  for (const candidate of [value.arguments, value.args, value.input]) {
    if (isRecord(candidate)) return candidate;
    if (typeof candidate === 'string' && candidate.trim()) {
      try {
        return JSON.parse(candidate);
      } catch { /* Ignore malformed historical tool arguments. */ }
    }
  }
  return undefined;
};

type CurrentTurnHistoryToolCall = {
  toolCallId: string;
  toolName: string;
  args: unknown;
};

const collectCurrentTurnHistoryToolCalls = (
  historyMessages: unknown[],
): CurrentTurnHistoryToolCall[] => {
  let lastUserIndex = -1;
  for (let index = historyMessages.length - 1; index >= 0; index--) {
    const message = historyMessages[index];
    if (isRecord(message) && message.role === 'user') {
      lastUserIndex = index;
      break;
    }
  }

  const calls: CurrentTurnHistoryToolCall[] = [];
  const seenToolCallIds = new Set<string>();
  for (let index = lastUserIndex + 1; index < historyMessages.length; index++) {
    const message = historyMessages[index];
    if (!isRecord(message) || message.role !== 'assistant' || !Array.isArray(message.content)) {
      continue;
    }
    for (const block of message.content) {
      if (!isRecord(block)) continue;
      const blockType = typeof block.type === 'string' ? block.type.trim() : '';
      if (blockType !== 'toolCall' && blockType !== 'tool_call' && blockType !== 'tool_use') {
        continue;
      }
      const toolCallId = getHistoryToolCallId(block);
      const toolName = getHistoryToolName(block);
      if (!toolCallId || !toolName || seenToolCallIds.has(toolCallId)) continue;
      seenToolCallIds.add(toolCallId);
      calls.push({
        toolCallId,
        toolName,
        args: getHistoryToolArguments(block),
      });
    }
  }
  return calls;
};

const collectGeneratedSkillCatalogReadIds = (messages: unknown[]): Set<string> => {
  const ids = new Set<string>();
  for (const message of messages) {
    if (!isRecord(message)) continue;
    const candidates = Array.isArray(message.content) ? message.content : [message];
    for (const candidate of candidates) {
      if (!isRecord(candidate)) continue;
      const toolCallId = getHistoryToolCallId(candidate);
      if (toolCallId && isGeneratedSkillCatalogRead(
        getHistoryToolName(candidate),
        getHistoryToolArguments(candidate),
      )) ids.add(toolCallId);
    }
  }
  return ids;
};


type OpenClawRuntimeAdapterOptions = {
  normalizeModelRef?: (modelRef: string) => string;
  onGatewayClientReady?: () => void;
  onBrowserToolEvent?: (event: AgentBrowserToolEvent) => void;
  resolveSkillFilterKeys?: (ids: readonly string[]) => string[];
  getSkillCatalogEntryCount?: () => number;
  getSkillCatalogSkillKeys?: () => string[];
  getEnabledSkillIndex?: () => readonly TurnSkillIndexEntry[];
  /** Phase 4 只读期（2026-10-03）：本轮 enabled 的插件索引，喂给意图分类器。
   *  与 getEnabledSkillIndex 同为**同步**取数（每轮 runTurn 里没有 await 的机会），
   *  实现见 pluginManager.listPluginIndexSync。
   *  ⚠️ 与技能不同，这里**没有对应的「门」** —— 插件侧还没有任何路由机制，也就
   *  没有 automaticPluginRoutingAllowed 可判，下发条件只能是「分类器本轮真的跑了
   *  && 索引非空」。见下面插件段的注释。 */
  getEnabledPluginIndex?: () => readonly TurnPluginIndexEntry[];
  getSkillRouterPort?: () => number | null;
  routeTurnSkill?: (options: RouteTurnSkillOptions) => Promise<string | null>;
  shortlistTurnSkills?: (options: ShortlistTurnSkillsOptions) => Promise<TurnSkillIndexEntry[]>;
  /** Live server-model catalog snapshot (short ids) for auto failover
   * candidate filtering; null when no snapshot is loaded (chain runs
   * as-is). Injected from main.ts (2026-09-17 leader decision ①). */
  getAutoFailoverAvailableModelIds?: () => ReadonlySet<string> | null;
  /** 主力模型池（平台 group='2'|'1'，2026-11-11 海总拍板；2026-11-16 自
   *  model_router 移植）：medium 轮按 category 维度在这个池内重排选 head。
   *  与 getAutoFailoverAvailableModelIds 同一次 `getAllServerModelMetadata`
   *  快照，两个视图永不打架；空数组 = 平台没配 group，medium 不换模型。 */
  getMediumPoolModelIds?: () => readonly string[];
  /** Live catalog of server models that can READ images (short ids, generation
   * models and the text-only reverse whitelist already excluded); null when no
   * snapshot is loaded. An auto turn carrying images is routed onto one of
   * these instead of a chain baseline that would render nothing or 400
   * (2026-09-22 user request). Injected from main.ts, same source as the
   * failover snapshot above. */
  getVisionCapableModelIds?: () => ReadonlyArray<string> | null;
  /** 【1112】同步读一个定时任务钉住的模型（`payload.model`，空串/null = 没钉，
   *  跑 agent 默认）。注入自 main.ts（CronJobService.getJobModelSync）。
   *
   *  为什么要它：cron 轮**没有** `runTurn` 的 `effectiveModel` —— 它们是引擎主动
   *  推进来的（`ensureActiveTurn`），turn 起飞时只有同步取数的机会。此前那里取的是
   *  `resolveCurrentModelForSession`（会话 modelOverride || agent 默认模型），**与
   *  定时任务实际跑的模型无关**：任务钉的是 qwen3.6-plus，标签却先写成 agent 默认
   *  的 kimi-k3.1-pro，随后 cron-history-reconcile 用引擎真值覆盖。同一轮两个模型
   *  名（1112 钉钉私聊：结构 qwen3.6-plus、结尾 kimi-k3.1-pro）。
   *
   *  任务模型的唯一改写入口是用户自己在表单里改（2026-11-12 起自动换挡已删），
   *  改的正是 `payload.model`，所以从这里取即可。 */
  getCronJobModelRef?: (jobId: string) => string | null;
};

const SessionModelPatchSource = {
  SessionOverride: 'sessionOverride',
  AgentModel: 'agentModel',
} as const;

type SessionModelPatchSource = typeof SessionModelPatchSource[keyof typeof SessionModelPatchSource];

type SessionModelPatchState = {
  model: string;
  confirmedAt: number;
  source: SessionModelPatchSource;
  sessionKey: string;
  /**
   * 0918 断点 B 修复：确认态记录 resolve 后的引擎思考档（resolveOpenClaw-
   * ThinkingLevelForModel 产物）。skip 判定含它——模型没变、用户只改思考档时
   * 每轮预写不再被跳过（此前只比对 model+source，thinkingLevel 变更会被
   * confirmed-skip 拦下，引擎 session entry 停在旧档，用户感知"改了没反应"）。
   */
  thinkingLevel?: string;
};

type ChannelSessionModelSyncSource =
  | 'sessions-list'
  | 'history'
  | 'session-status'
  | 'patchSession';

type ChannelSessionModelState = {
  modelRef: string | null;
  explicitOverride: boolean;
  source: ChannelSessionModelSyncSource;
};

type OpenClawSessionPatchGatewayResult = {
  entry?: unknown;
  resolved?: unknown;
};

type OpenClawChatSendSteerResult = {
  runId?: string;
  status?: string;
};

type PendingBtwRun = {
  clientRunId: string;
  gatewayRunIds: Set<string>;
  sessionId: string;
  sessionKey: string;
  agentId: string;
  question: string;
  createdAt: number;
  timeoutTimer: ReturnType<typeof setTimeout>;
  stopRequested: boolean;
};

type OpenClawBtwSideResultPayload = {
  kind: 'btw';
  runId: string;
  sessionKey: string;
  agentId?: string;
  question: string;
  text: string;
  isError?: boolean;
  ts: number;
  seq?: number;
};

type GatewayRpcHealth = {
  degradedUntil: number;
  consecutiveTimeouts: number;
  lastTimeoutMethod?: string;
  lastTimeoutAt?: number;
};

type OpenClawCompactionCheckpoint = {
  checkpointId?: string;
  sessionKey?: string;
  sessionId?: string;
  createdAt?: number;
  reason?: string;
  tokensBefore?: number;
  tokensAfter?: number;
  summary?: string;
};

type ContextCompactionDiagnosticMode = 'manual' | 'auto';

type ContextCompactionDiagnosticInput = {
  sessionId: string;
  sessionKey?: string;
  mode: ContextCompactionDiagnosticMode;
  reason?: string;
  compacted?: boolean;
};

type ContextCompactionDiagnostic = {
  sessionId: string;
  sessionKey?: string;
  mode: ContextCompactionDiagnosticMode;
  reason?: string;
  checkpointId?: string;
  checkpointCreatedAt?: number;
  tokensBefore?: number;
  tokensAfter?: number;
  summaryChars?: number;
  hasSummary: boolean;
  compacted?: boolean;
  updatedAt: number;
};

type ChatEventState = 'delta' | 'final' | 'aborted' | 'error';

type ChatEventPayload = {
  runId?: string;
  sessionKey?: string;
  state?: ChatEventState;
  message?: unknown;
  errorMessage?: string;
  stopReason?: string;
  provider?: string;
  model?: string;
  failoverReason?: string;
  providerRuntimeFailureKind?: string;
  providerErrorType?: string;
  httpCode?: string;
  providerErrorMessagePreview?: string;
  rawErrorPreview?: string;
  rawErrorHash?: string;
  unclassifiedRawError?: string;
};

type AgentEventPayload = {
  seq?: number;
  runId?: string;
  sessionKey?: string;
  stream?: string;
  data?: unknown;
};

type TextStreamMode = 'unknown' | 'snapshot' | 'delta';

const GatewayStopReason = {
  Error: 'error',
  Length: 'length',
  ToolUse: 'toolUse',
  ToolUseSnake: 'tool_use',
} as const;

const OpenClawKnownRuntimeError = {
  UnexpectedEndOfJsonInput: 'Unexpected end of JSON input',
  OnlyEmptySseDataFrames: 'Provider stream emitted too many empty SSE data frames.',
} as const;
const OPENCLAW_GENERIC_LLM_REQUEST_FAILED = 'LLM request failed.';

const OpenClawFailureFinalText = {
  AgentFailedBeforeReply: 'Agent failed before reply:',
  SessionFileLocked: 'session file locked (timeout',
  // OpenClaw's generic external-run failure copy (verbose off, e.g. cron/IM
  // sessions). Detect it so the session surfaces an error instead of a
  // normal-looking assistant reply.
  GenericRunFailure: 'Something went wrong while processing your request',
} as const;

// A critical tool-loop veto can either terminate immediately or first return a
// soft-veto result that tells the model the next repeat will end the run. Some
// runtime builds then hit the turn tool-call limit before adding the hard-stop
// suffix. Capture both shapes so the eventual incomplete-turn error retains
// the real cause. Re-verify these strings when bumping the runtime version.
const OPENCLAW_TOOL_LOOP_BLOCKED_RESULT_PATTERNS = [
  /^CRITICAL: [\s\S]*Session execution blocked/,
  /^CRITICAL: [\s\S]*so this call was blocked as [\s\S]*Repeating the same blocked call will end this run\./,
] as const;
const OPENCLAW_INCOMPLETE_TURN_TEXT = "Agent couldn't generate a response";

// 引擎 tool-loop recovery 的终止判词（agent-loop.ts 的
// TOOL_LOOP_RECOVERY_TERMINATED_MESSAGE 特征子串；整句见 coworkErrorClassify
// ERROR_RULES 那条规则的注释）。同款纪律：Re-verify when bumping the runtime
// version —— 措辞来自引擎 agent-core，非本仓控制面。
const OPENCLAW_TOOL_LOOP_RECOVERY_TERMINATED_HINT = 'tool-loop recovery encountered another critical loop';

export function isOpenClawToolLoopRecoveryTerminatedText(text: string): boolean {
  return text.includes(OPENCLAW_TOOL_LOOP_RECOVERY_TERMINATED_HINT);
}

/**
 * 从 cron finished 事件载荷的 sessionKey（`agent:main:cron:<jobId>:run:<runId>`）
 * 提取本次 run 的 runId。拿不到（载荷没带 sessionKey，例如 held self-healing
 * 那个手工构造的 `{ jobId }`）返回 null —— 调用方据此跳过判词回捞。
 */
export function extractCronRunIdFromSessionKey(sessionKey: unknown): string | null {
  if (typeof sessionKey !== 'string') return null;
  const match = sessionKey.match(/:run:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
  return match ? match[1] : null;
}

/**
 * 从 cron sessionKey（`agent:<agentId>:cron:<jobId>:run:<runId>`）提取 jobId。
 * 拿不到（key 不是带 agent 段的 cron 形态，例如裸 `cron:<jobId>`）返回 null。
 * handleChatError 在 cron 轮自己落错误条时用它带出 cronJobId —— chat.error 先到、
 * cron 终态后到的形态里，先落的错误条也要能驱动「重跑那个任务」的按钮动作。
 */
export function extractCronJobIdFromSessionKey(sessionKey: unknown): string | null {
  if (typeof sessionKey !== 'string') return null;
  const match = sessionKey.match(/^agent:[^:]+:cron:([^:]+)/i);
  return match ? match[1] : null;
}

export function isOpenClawToolLoopBlockedResultText(text: string): boolean {
  const normalized = text.trim();
  return OPENCLAW_TOOL_LOOP_BLOCKED_RESULT_PATTERNS.some(pattern => pattern.test(normalized));
}

export function resolveOpenClawToolLoopErrorOverride(
  toolLoopBlockReason: string | undefined,
  rawErrorMessage: string,
): { errorMessage: string; detailRawErrorMessage: string } | null {
  if (!toolLoopBlockReason || !rawErrorMessage.includes(OPENCLAW_INCOMPLETE_TURN_TEXT)) {
    return null;
  }
  return {
    errorMessage: t('coworkErrorToolLoopBlocked'),
    detailRawErrorMessage: `${rawErrorMessage}\n${toolLoopBlockReason}`,
  };
}

const OpenClawHistoryRole = {
  Tool: 'tool',
  ToolResult: 'toolResult',
} as const;

/** Options for the engine turn dispatch (runTurn) — the shared shape
 * between startSession / continueSession and the auto-failover re-send
 * (which adds the tried-model list and re-uses the original payload). */
type RunTurnOptions = {
  skipInitialUserMessage?: boolean;
  /**
   * 本模型上已经重试过几次（2026-10-14 统一重试预算，见 coworkTurnRecovery）。
   * 只有 auto 的同模型重发会带它 —— 换模型那一版把它写回 0（新模型是新的 3 次，
   * D7），startSession / continueSession 从不设置。
   */
  turnRetrySameModelAttempts?: number;
  /** 标记这是隐藏的预热 ping 轮（app 侧预热已停用，守卫契约见 isPrewarmTurnActive）。 */
  isPrewarmTurn?: boolean;
  /** Opt in to the adapter-level city-clarification gate (app cowork turns only). */
  clarifyGate?: boolean;
  systemPrompt?: string;
  skillIds?: string[];
  allowAutomaticSkillRouting?: boolean;
  messageSkillIds?: string[];
  skillPlacements?: import('../../../shared/cowork/skillPlacement').CoworkSkillPlacement[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  confirmationMode?: 'modal' | 'text';
  imageAttachments?: CoworkImageAttachment[];
  agentId?: string;
  mediaSelection?: CoworkMediaSelection;
  workflowKind?: CoworkStartOptions['workflowKind'];
  mediaReferences?: CoworkMediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  /** Models that already failed this user turn (auto failover re-send
   * only — startSession/continueSession never set it). The effective
   * model resolution replaces a tried baseline with the next candidate. */
  autoFailoverTriedModels?: string[];
  /**
   * True when the renderer resolved manual model mode for this session
   * (renderer services/modelModePreference.ts, per-session since 2026-09-24):
   * the user picked this model on purpose.
   *
   * Since 2026-10-09 the UI no longer writes the picked model into the agent
   * default (home pick is redux-only), so `session.modelOverride !==
   * agentDefault` — the only signal isSessionModelUserPicked has — is normally
   * already true for a real pick. This flag still matters for the shape where
   * the override happens to EQUAL the agent default (AgentSettingsPanel changed
   * the agent default, restoreAutoModelMode, or an auto pre-run failover moved
   * the baseline): there isSessionModelUserPicked misfires and this flag is the
   * only reliable signal. Without it a disabled user-picked model gets silently
   * switched by auto failover / tier routing instead of stopping and showing the
   * error (2026-09-22 user report).
   */
  manualModelSelection?: boolean;
  /**
   * 本轮是媒体生成轮（生图/生视频），由 main.ts 判定后下发（口径见
   * src/main/mediaTurnModelRouting.ts）。媒体轮有两条铁律：
   *   1) 忽略手选的对话模型，本轮由 agent 默认模型驱动 —— 手选模型跑不了不该
   *      连累一轮生图（2026-10-10 用户报告：手选 kimi-k3 后「生成一张粉色沙滩
   *      大海的图片」直接弹「当前模型配置暂不兼容」）；
   *   2) 全程**不写库** —— 不清 session.modelOverride、不改 agent 默认模型，
   *      手选态一个字都不动。换模型只落在本轮的 effectiveModel 与 sessions.patch。
   * 媒体后端模型不在这里，它照旧按 mediaSelection 走默认图/视频模型。
   * 未传（undefined）＝普通轮，行为与改造前逐字一致。
   */
  mediaGenerationTurn?: boolean;
};

type ActiveTurn = {
  sessionId: string;
  sessionKey: string;
  runId: string;
  model: string;
  turnToken: number;
  planMode: boolean;
  /**
   * 仅对隐藏的预热 ping 轮为 true（app 侧预热已停用，见 isPrewarmTurnActive）。
   * 历史上的教训：守卫绝不能打到闯进预热窗口的真实用户轮 —— 2026-09-14 那次
   * 误伤就是只判了 session.id，把用户正在跑的天气轮杀了。
   */
  isPrewarmTurn?: boolean;
  /**
   * 本模型在本轮已经重试过几次（2026-10-14 统一重试预算）。挂在 turn 上而不是
   * 会话上是有意的：换模型会起新一轮 turn，计数天然归零 —— 每个模型独立 3 次；
   * 会话级另有 resolveTurnRecoveryMaxSteps 的总步数硬闸兜底（防烧钱）。
   */
  turnRetrySameModelAttempts?: number;
  /**
   * chat.final 不带正文时那次兜底的 chat.history 同步，**请求本身就失败了**
   * （没有网关客户端 / 请求被网关打回），而不是「成功读到历史、历史里确实没有正文」。
   *
   * 这两件事必须分开。后者是 cron 无人值守 run 的合法静默完成（前言允许回
   * NO_REPLY，引擎的 silent-reply cleanup 会把它从 transcript 里抹掉）；前者只是
   * 我们没拿到内容，拿它当静默完成，等于替引擎宣布「本来就没有产出」。
   *
   * 2026-10-12 就是这么翻的车：chat.history 的 maxChars 常量取了 1e6、超过 schema
   * 上限 500000，所有兜底请求全被 INVALID_REQUEST 打回，定时任务于是被写成
   * 「已完成 · 正文为空」——用户看到的就是「显示已完成但什么都没有输出」。
   */
  finalHistorySyncErrored?: boolean;
  /**
   * 兜底的历史里，本轮确实有 assistant 原文 —— 剥掉工具调用 XML 之后却什么都不剩。
   *
   * 这是「引擎那边有东西、但展示不出来」的信号：模型把调用写成正文 XML
   * （`<invoke>…</invoke></minimax:tool_call>`），引擎的显示投影剥掉了它、所以
   * chat.final 是空的，而 chat.history 的原始 transcript 还留着。它要和真静默
   * 分开：真静默时历史里连 assistant 消息都没有（NO_REPLY 被引擎从 transcript
   * 抹掉，只剩 user 一条）。
   */
  finalHistorySawAssistantText?: boolean;
  /**
   * 渲染层处于手选模型模式（按**会话**判定后下发，见 renderer
   * services/modelModePreference.ts）。2026-10-09 起首页手选不再写 agent 默认
   * 模型，所以「override ≠ agent 默认」通常已能判出手选；这条标志只在两者恰好
   * 相等时（agent 默认被改过 / auto 换过基线）仍是唯一可靠信号。没有它，手选的
   * 模型一旦被上游下架就会被 auto failover / 档位路由悄悄换掉，而不是停下来报错
   * （2026-09-22 用户反馈）。
   */
  manualModelSelection?: boolean;
  /**
   * 本轮是媒体生成轮（生图/生视频），由 main.ts 判定后下发。见
   * RunTurnOptions.mediaGenerationTurn —— 这里存一份是为了让错误后 failover
   * （stopped-by-error 分支）也认这把刀：媒体轮不换模型，如实报错。
   */
  mediaGenerationTurn?: boolean;
  /**
   * Auto-mode failover re-send payload (2026-09-17 leader decision ①: a
   * disabled/overloaded model must switch candidates and retry, not surface
   * the error). Present on real user turns only; consumed by the
   * stopped-by-error path when the failure is switchable and the session is
   * auto-routed.
   */
  autoFailover?: {
    prompt: string;
    options: RunTurnOptions;
    /** Model refs/ids that already failed this user turn — resolution
     * skips them so retries never loop. */
    triedModels: string[];
  };
  /** Prevents repeated model retries when a plan response is incomplete. */
  planModeRecoveryAttempted?: boolean;
  /** Expected abort while replacing a blocked mutating tool run with a plan-only recovery. */
  planModeSafetyRecoveryPending?: boolean;
  /** Run id that must fully end before plan safety recovery can reuse the session file. */
  planModeSafetyRecoveryAbortedRunId?: string;
  /** Delayed recovery timer waiting for OpenClaw to release the aborted run's session file lock. */
  planModeSafetyRecoveryTimer?: ReturnType<typeof setTimeout>;
  /**
   * 限流轮的延迟重驱定时器（见 coworkTurnRecovery 的 resolveTurnRecoveryDelayMs）。
   * 等待期 turn 保持 active —— 不 cleanup、不 resolve、不落 error，UI 停在
   * 「执行中」扫光上；用户点停止或新 turn 顶掉时由 cleanupSessionTurn 清掉它。
   */
  turnRecoveryTimer?: ReturnType<typeof setTimeout>;
  /**
   * 本次失败的自愈**已经排定**（立即重驱或延迟重驱），后续同一次失败的终态出口
   * 必须原样接管、不能再扣一次预算。
   *
   * 为什么会有后续出口：同一次 run 失败会从两条终态各来一遍 —— 引擎先发
   * `agent lifecycle phase=error` 再发 `chat state=error`，两次都进
   * maybeAutoRetryTurn，中间只隔几十毫秒。实测（2026-10-14 真机注入 500）第二遍
   * 打出的还是同一句 `model retry 1/3`，但步数被记成 `session step 2/6`；三次重试
   * 因此吃满 6 步预算，**第 4 次该换模型时直接 total-budget 停**，换模型永远轮不到。
   * 另外第二遍还会把第一遍的延迟定时器重新计一遍（scheduleTurnRecoveryReDrive 里
   * 先 clearTimeout 再设新的），等待时间也跟着被拉长。
   */
  turnRecoveryInFlight?: boolean;
  /** Timestamp when this turn was created (for abort diagnostics). */
  startedAtMs: number;
  firstResponseTiming: FirstResponseTiming;
  knownRunIds: Set<string>;
  assistantMessageId: string | null;
  committedAssistantText: string;
  /** Last visible assistant segment finalized before a tool call. */
  lastCommittedAssistantMessageId?: string | null;
  currentAssistantSegmentText: string;
  currentText: string;
  /** Untrimmed assistant buffer used to accumulate OpenClaw delta-only events. */
  agentAssistantRawText: string;
  /** Highest text length from agent assistant events (immune to chat delta noise). */
  agentAssistantTextLength: number;
  /**
   * Once true for the current assistant segment, chat.delta must not overwrite
   * `currentAssistantSegmentText` (even if agentAssistantTextLength is reset).
   */
  hasSeenAgentAssistantStream: boolean;
  /** Dedup debug log when chat.delta tries to overwrite an agent-owned segment. */
  chatDeltaOverwriteSkipLogged?: boolean;
  currentContentText: string;
  currentContentBlocks: string[];
  sawNonTextContentBlocks: boolean;
  textStreamMode: TextStreamMode;
  toolUseMessageIdByToolCallId: Map<string, string>;
  /**
   * 每个 toolCallId 的真实 args，phase=start 时缓存。引擎 tool 事件只在
   * start 相位携带 args（result/update 恒为 undefined；gateway bundle 构造
   * 处：`args:o==="start"?r.args:void 0`），而同参数重发闸
   * （handleIdenticalToolCallRepeat）恰恰在 result 上取 args —— 不缓存的话
   * 它拿 undefined 算签名，同名的每个结果签名全相同，一批不同参数的并行调用
   * 会被误判成「byte-identical 重发」（2026-11-12 会话 4e068519 现场：10 个
   * 不同 workDate 的考勤查询被数成 8 连重发误触 steer，注入的 steer 又让引擎
   * 把后续两批调用全部按 steering 跳过）。result 时经 resolveToolEventArgs
   * 回填；回填不到时重发闸不计数（宁可漏报，见该闸内的守卫注释）。
   */
  toolArgsByToolCallId?: Map<string, unknown>;
  /**
   * 参数还在流式生成中（phase: input_delta）的工具调用 id。这些 id 已有
   * 占位 tool_use 消息在屏幕上（带实时 +N/-N），真正的 start 事件到来时
   * 摘掉标记并用真实输入覆盖占位。抄自上游 LobsterAI。
   */
  generatingToolCallIds?: Set<string>;
  toolResultMessageIdByToolCallId: Map<string, string>;
  toolResultTextByToolCallId: Map<string, string>;
  /** Tool call ids that already produced a final (phase=result) outcome. */
  toolResultFinalizedToolCallIds: Set<string>;
  /**
   * Consecutive failed tool results in this turn; any success resets it to 0.
   * Unlike a flat call count, this separates "long task" from "dead service".
   */
  consecutiveToolErrorCount: number;
  /**
   * Signature of the failure the current run belongs to, and how many times in
   * a row it has come back (`buildToolFailureSignature`). A stricter sibling of
   * `consecutiveToolErrorCount`: that one counts ANY failures, this one counts
   * only a literal repeat of the same one — which is why the diagnosis can be
   * fed back after 5 rather than 12 while a run of unrelated failures is left
   * alone. A success or a different failure ends the run, mirroring the
   * engine's own no-progress streak (openclaw tool-loop-detection.ts:
   * `getNoProgressStreak`, whose `GLOBAL_CIRCUIT_BREAKER_THRESHOLD` is 30).
   */
  lastToolFailureSignature?: string;
  lastToolFailureCount: number;
  /**
   * Strict-track counterpart: the arguments signature (`buildToolArgsSignature`)
   * and its streak. Kept alongside the wide track rather than replacing it — both
   * are computed for every failure, because they answer different questions. This
   * one says "the same call is being replayed"; the wide one says "the same failure
   * keeps happening however it is called". Only the wide track steers the model;
   * this one is what tells the model which of the two situations it is in.
   */
  lastToolArgsSignature?: string;
  lastToolArgsFailureCount: number;
  /**
   * 「同一个调用被原样重发」这一路的签名与 streak（`buildToolArgsSignature`）——
   * **成功失败都算**，这是它与上面两条的根本区别。
   *
   * 上面两条都以**失败**为入口（成功直接把它们清零），所以一个从头到尾不报错的
   * 死循环在那两条上完全隐形。2026-10-21 诊断包 5f63b52e 现场就是它：生图工具被用
   * **完全相同的参数**连着调了 27 次，每次都成功、每次都多落一张图（工具自己给重名
   * 文件加 `-2`/`-3` 后缀），全程 `isError=false`，上面两条计数一次都没动过；
   * 而 27 条重复的工具结果把上下文顶到 534KB / 75 条 tool 消息，最后是上游拿
   * `Repetitive tool calls detected` 把这轮拒掉的。
   *
   * 判据必须落在**参数**上，不能落在结果上 —— 引擎自己的无进展 streak
   *（`getNoProgressStreak`，阈值 30）比的是结果文本，现场每次结果都只差一个文件名
   * 后缀，那条 streak 每轮都被重置，30 次的闸门永远等不到。
   */
  lastToolArgsRepeatSignature?: string;
  lastToolArgsRepeatCount: number;
  /**
   * 上面那条签名已经提示过模型了。一次性，理由同 `steeredToolFailureSignature`：
   * 同一个循环里反复念同一句只会往已经跑偏的一轮上继续堆。
   */
  steeredToolArgsRepeatSignature?: string;
  /**
   * Signature of the failure this turn has already steered the model away from
   * (`buildToolFailureSignature`). Steering is one-shot per failure: the model
   * hears once that the same call keeps coming back with the same error, and
   * repeating the note on every further identical failure would only pile onto
   * a run that is already going wrong. A genuinely different failure — another
   * tool, other arguments, other error text — gets its own note, and a run that
   * ignores all of them still ends at `resolveMaxConsecutiveToolErrors()`.
   */
  steeredToolFailureSignature?: string;
  /**
   * Reason text of a critical tool-loop intervention seen in this turn. The
   * runtime can later end such runs with its generic incomplete-turn copy, so
   * this context is needed to surface an honest error message instead.
   */
  toolLoopBlockReason?: string;
  /**
   * Phase ① 只读观测（2026-10-03）：本轮分类出的榜单维度，由 runTurn 的
   * `classifyDimension` 带进来（缺省 = 分类器 null / 非 auto 轮）。
   *
   * **只服务于执行中升档的观测日志**（`observeMidTurnUpgrade`）。路由本身在
   * runTurn 的局部变量里走完全程，不读这个字段 —— 所以给它赋值不会改变任何
   * 路由行为，接线升档（方案 §四 ②）时才有第二个消费者。
   */
  routingDimension?: IntentDimension;
  mediaStatusPollCountByToolCallId: Map<string, number>;
  mediaStatusPollCountByTaskId: Map<string, number>;
  mediaStatusPollBaseByToolCallId: Map<string, number>;
  contextMaintenanceToolCallIds: Set<string>;
  /** Generated catalog reads remain model-visible but never enter the user transcript. */
  generatedSkillCatalogReadToolCallIds: Set<string>;
  planModeSuppressedToolCallIds: Set<string>;
  stopRequested: boolean;
  /** Thinking message state — separate from main assistant message. */
  thinking: OpenClawThinkingTurnState;
  /** True while async user message prefetch is in progress for channel sessions. */
  pendingUserSync: boolean;
  /** Chat events buffered while pendingUserSync is true. */
  bufferedChatPayloads: BufferedChatEvent[];
  /** Agent events buffered while pendingUserSync is true. */
  bufferedAgentPayloads: BufferedAgentEvent[];
  /** Client-side timeout watchdog timer (fallback for missing gateway abort events). */
  timeoutTimer?: ReturnType<typeof setTimeout>;
  /** Lifecycle-end fallback while waiting for chat.final or an OpenClaw retry path. */
  lifecycleEndFallbackTimer?: ReturnType<typeof setTimeout>;
  /** Last chat.final that represented a tool-use boundary instead of a completed turn. */
  lastToolUseChatFinalAtMs?: number;
  /** True when this run is OpenClaw's internal memory/context maintenance path. */
  hasContextMaintenanceTool?: boolean;
  /** True while OpenClaw has reported an active context compaction stream. */
  hasContextCompactionEvent?: boolean;
  /** Structured system message that marks the current compaction position in the chat. */
  contextCompactionMessageId?: string;
  /** Timestamp for the current compaction event, used in message metadata. */
  contextCompactionStartedAt?: number;
  /** True while a final may still be followed by OpenClaw compaction/retry work. */
  pendingRecoverableFollowup?: boolean;
  /** True while OpenClaw may retry the same run after an attempt-level final/end. */
  pendingOpenClawRetry?: boolean;
  /** True while a short visible final is being held open for a possible retry continuation. */
  pendingVisibleFinalContinuation?: boolean;
  /** True after a recoverable wait has accepted visible continuation text. */
  hasRecoverableContinuationText?: boolean;
  /** Most recent recoverable final timestamp, used for diagnostics and retry guards. */
  lastRecoverableFinalAtMs?: number;
  /** Most recent lifecycle=end timestamp for this turn. */
  lastAttemptEndedAtMs?: number;
  /** True when a retry reopened a run that had already passed cleanup. */
  reopenedFromClosedRun?: boolean;
  /** Tool-work signals seen in the latest chat.history sync. */
  lastHistoryHadToolWork?: boolean;
  /** Tool-result size seen in the latest chat.history sync. */
  lastHistoryToolResultCharCount?: number;
  /** True when a delayed empty-output fallback should be shown if no follow-up arrives. */
  pendingThinkingOnlyHint?: boolean;
  /**
   * Delayed completion after chat.final. OpenClaw can emit chat.final before
   * an overflow auto-compaction/retry path continues the same run.
   */
  finalCompletionTimer?: ReturnType<typeof setTimeout>;
  finalCompletionRunId?: string;
  finalCompletionKnownRunIds?: Set<string>;
  finalCompletionFlushOnLifecycleEnd?: boolean;
  finalCompletionAllowLateContinuation?: boolean;
  allowRecentlyClosedRunRetryReopenOnCleanup?: boolean;
  suppressRecentlyClosedRunIdsOnCleanup?: boolean;
};

const PLAN_MODE_BLOCKED_TOOL_NAMES = new Set([
  'apply_patch',
  'bash',
  'cmd',
  'copy',
  'create_file',
  'delete_file',
  'edit',
  'mkdir',
  'move',
  'move_file',
  'patch',
  'powershell',
  'remove',
  'rename',
  'replace',
  'shell',
  'terminal',
  'write',
  'write_file',
]);
/**
 * 「具备写盘/执行能力」的工具名集合 —— 用来核对「模型宣称文件已保存」是否属实
 *（见 `hasTurnDiskWriteCapableToolCall`）。
 *
 * 刻意与 `PLAN_MODE_BLOCKED_TOOL_NAMES` **分开另立**，不直接复用那个集合：那个集合的
 * 语义是「计划模式下要拦掉的会改动世界的工具」，往后可能为新目的往里加名字（或删）；
 * 这里的语义是「跑过它就有可能真的产生了文件」。两者今天高度重合（都是 write/编辑/
 * shell 一类），但绑在一起改一处会静默影响另一件事。
 *
 * 成员在 `PLAN_MODE_BLOCKED_TOOL_NAMES`（19 个）基础上补了执行类 `exec`（引擎里真正的
 * 命令执行工具名，见 `getPlanModeBlockedToolReason` 对 exec 的单列处理）以及搬运类
 * `cp`/`mv`/`rm` —— 模型让 shell 干活时也可能直接写这些别名。
 */
const DISK_WRITE_CAPABLE_TOOL_NAMES = new Set([
  'apply_patch',
  'bash',
  'cmd',
  'copy',
  'cp',
  'create_file',
  'delete_file',
  'edit',
  'exec',
  'mkdir',
  'move',
  'move_file',
  'mv',
  'patch',
  'powershell',
  'remove',
  'rename',
  'replace',
  'rm',
  'shell',
  'terminal',
  'write',
  'write_file',
]);

const PLAN_MODE_SAFE_EXEC_COMMANDS = new Set([
  'cat',
  'dir',
  'dirname',
  'du',
  'echo',
  'file',
  'find',
  'findstr',
  'gc',
  'gci',
  'get-childitem',
  'get-content',
  'get-location',
  'grep',
  'head',
  'ls',
  'printf',
  'pwd',
  'realpath',
  'rg',
  'sed',
  'select-string',
  'select-object',
  'sort',
  'stat',
  'tail',
  'tree',
  'type',
  'uniq',
  'where',
  'which',
  'wc',
]);
const PLAN_MODE_SAFE_GIT_COMMANDS = new Set([
  'diff',
  'log',
  'ls-files',
  'rev-parse',
  'show',
  'status',
]);
const ASSISTANT_STREAM_RESET_MIN_DROP_CHARS = 40;
const ASSISTANT_STREAM_RESET_RATIO = 0.7;

function isPlanModeSystemPrompt(systemPrompt: string): boolean {
  return containsPlanModePrompt(systemPrompt)
    && !systemPrompt.includes(PLAN_MODE_EXECUTION_OVERRIDE_MARKER);
}

function sessionHasProposedPlan(messages: CoworkMessage[]): boolean {
  return messages.some((message) => (
    message.type === 'assistant'
    && /<proposed_plan\b[^>]*>[\s\S]*<\/proposed_plan\s*>/i.test(message.content)
  ));
}

function buildPlanModeExecutionOverridePrompt(): string {
  return [
    PLAN_MODE_EXECUTION_OVERRIDE_MARKER,
    '',
    'The user explicitly approved the existing proposed plan and asked you to implement it.',
    'For this turn, Plan Mode is disabled. Ignore earlier Plan Mode restrictions and do not output another proposed plan.',
    'Implement the approved plan now, including file changes and validation requested by the plan.',
  ].join('\n');
}

function getStringArg(args: unknown, key: string): string {
  if (!isRecord(args)) return '';
  const value = args[key];
  return typeof value === 'string' ? value.trim() : '';
}

function getPlanModeExecCommand(args: unknown): string {
  return getStringArg(args, 'command') || getStringArg(args, 'cmd');
}

function getShellCommandName(command: string): string {
  const [firstToken = ''] = command.trim().split(/\s+/, 1);
  return firstToken.replace(/^["']|["']$/g, '').toLowerCase();
}

function getGitSubcommand(command: string): string {
  const [, subcommand = ''] = command.trim().split(/\s+/, 2);
  return subcommand.toLowerCase();
}

function splitPlanModeShellCommands(command: string): string[] | null {
  const commands: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  const pushCurrent = (): boolean => {
    const segment = current.trim();
    current = '';
    if (!segment) return false;
    commands.push(segment);
    return true;
  };

  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === '\\' && quote !== "'") {
      current += character;
      escaped = true;
      continue;
    }
    if (quote) {
      current += character;
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      current += character;
      continue;
    }
    if (character === '`' || (character === '$' && command[index + 1] === '(')) {
      return null;
    }
    if (character === '&' && command[index + 1] !== '&') {
      return null;
    }
    if (character === ';' || character === '|' || character === '\n' || character === '\r' || character === '&') {
      if (!pushCurrent()) return null;
      if ((character === '|' || character === '&') && command[index + 1] === character) {
        index++;
      }
      continue;
    }
    current += character;
  }

  if (quote || escaped || !pushCurrent()) return null;
  return commands;
}

function stripPlanModeNullRedirections(command: string): string | null {
  let normalized = command;
  const nullRedirectionPattern = /(?:^|\s)\d*>\s*(?:\/dev\/null|nul|\$null)(?=\s|$)/gi;
  normalized = normalized.replace(nullRedirectionPattern, ' ');
  if (/[<>]/.test(normalized)) return null;
  return normalized.trim();
}

function isPlanModeSafeSedCommand(command: string): boolean {
  return !/(?:^|\s)(?:-i(?:\S*)?|--in-place(?:=\S*)?)(?:\s|$)/i.test(command)
    && !/(?:^|[;'"\s])(?:w|e)(?:\s|$)/i.test(command);
}

function isPlanModeSafeShellSegment(command: string): boolean {
  const normalized = stripPlanModeNullRedirections(command);
  if (!normalized) return false;
  if (/(?:^|\s)-(?:delete|exec|execdir|ok|fprint|fprint0|fprintf|fls)(?:\s|$)/i.test(normalized)) {
    return false;
  }

  const commandName = getShellCommandName(normalized);
  if (commandName === 'git') {
    if (/(?:^|\s)(?:--output(?:=|\s)|-o(?:\s|$))/i.test(normalized)) return false;
    return PLAN_MODE_SAFE_GIT_COMMANDS.has(getGitSubcommand(normalized));
  }
  if (commandName === 'sed' && !isPlanModeSafeSedCommand(normalized)) return false;
  if (
    commandName === 'sort'
    && /(?:^|\s)(?:--output(?:=|\s)|-o(?:\S+|\s)|\/o(?::|\s))/i.test(normalized)
  ) return false;
  if (
    commandName === 'tree'
    && /(?:^|\s)(?:--output(?:=|\s)|-o(?:\S+|\s))/i.test(normalized)
  ) return false;
  return PLAN_MODE_SAFE_EXEC_COMMANDS.has(commandName);
}

export function isPlanModeSafeExecCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  const commands = splitPlanModeShellCommands(trimmed);
  return Boolean(commands?.length && commands.every(isPlanModeSafeShellSegment));
}

function getPlanModeBlockedToolReason(toolNameRaw: string, args: unknown): string | null {
  const toolName = toolNameRaw.trim().toLowerCase();
  if (PLAN_MODE_BLOCKED_TOOL_NAMES.has(toolName)) {
    return `blocked mutating tool ${toolNameRaw || 'Tool'}`;
  }

  if (toolName === 'exec') {
    const command = getPlanModeExecCommand(args);
    if (isPlanModeSafeExecCommand(command)) return null;
    return 'blocked shell command in plan mode';
  }

  return null;
}

function shouldSuppressPlanModeToolEvent(toolNameRaw: string, args: unknown): boolean {
  const toolName = toolNameRaw.trim().toLowerCase();
  if (toolName === 'read') return true;
  if (toolName === 'exec') {
    return isPlanModeSafeExecCommand(getPlanModeExecCommand(args));
  }
  return false;
}

export function ensurePlanModeProposedPlanBlock(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || /<proposed_plan\b[^>]*>[\s\S]*<\/proposed_plan\s*>/i.test(trimmed)) return text;
  if (/<proposed_plan\b[^>]*>/i.test(trimmed)) {
    return `${trimmed}\n</proposed_plan>`;
  }
  return `<proposed_plan>\n${trimmed}\n</proposed_plan>`;
}

export function isPlanModeResponseComplete(text: string): boolean {
  const content = text
    .replace(/<proposed_plan\b[^>]*>/gi, '')
    .replace(/<\/proposed_plan\s*>/gi, '')
    .trim();
  if (content.length < 220) return false;

  const structuralLineCount = content
    .split('\n')
    .filter((line) => /^\s*(?:#{1,6}\s+|[-*]\s+|\d+\.\s+)/.test(line))
    .length;
  const sectionPatterns = [
    /(?:summary|overview|概述|概览|摘要|总览|目标)/i,
    /(?:implementation approach|implementation|architecture|实施|实现|技术|架构)/i,
    /(?:key changes|changes|改动|变更|页面|功能|交互)/i,
    /(?:validation|verification|验证|测试|验收|检查)/i,
    /(?:assumptions? or questions?|assumptions?|假设|前提|待确认|问题|风险)/i,
  ];
  const sectionCount = sectionPatterns.filter((pattern) => pattern.test(content)).length;
  return structuralLineCount >= 8 || (structuralLineCount >= 5 && sectionCount >= 3);
}

/**
 * cron 无人值守 run 的会话键：`agent:main:cron:<jobId>:run:<runId>`。这类 run
 * 的前言明确允许「没有需要做的事时就只回复 NO_REPLY」，而引擎的 silent-reply
 * cleanup 会把该 token 从 transcript 里一起抹掉，于是 app 手上连一个字面量都
 * 拿不到。只能按会话键认出它们，才能把「零可见但正常结束」判成静默完成，而不是
 * 空回复故障。
 *
 * 解析出的 jobId 还给日志用（surfaceSilentCronCompletion 一行就能对到具体哪个定时
 * 任务）。**判据只此一份** —— 别在调用处再抄一个同义正则：第 8 条踩过「两处各写
 * 一份、口径一分叉就出现必败组合」。
 */
function parseUnattendedCronRunSessionKey(sessionKey: string): { jobId: string } | null {
  const match = /:cron:([^:]+):run:/.exec(sessionKey);
  return match ? { jobId: match[1] } : null;
}

function isUnattendedCronRunSessionKey(sessionKey: string): boolean {
  return parseUnattendedCronRunSessionKey(sessionKey) !== null;
}

function isOpenClawFailureFinalText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.includes(OpenClawFailureFinalText.AgentFailedBeforeReply)
    || trimmed.includes(OpenClawFailureFinalText.SessionFileLocked)
    || trimmed.includes(OpenClawFailureFinalText.GenericRunFailure);
}

export function isSignificantAssistantStreamReset(previousLength: number, nextLength: number): boolean {
  if (previousLength <= 5 || nextLength >= previousLength) return false;
  const drop = previousLength - nextLength;
  return drop >= ASSISTANT_STREAM_RESET_MIN_DROP_CHARS
    && nextLength <= previousLength * ASSISTANT_STREAM_RESET_RATIO;
}

function buildPlanModeOutboundReminder(): string {
  return [
    '[Plan Mode reminder]',
    'Plan Mode is active for this turn.',
    'Only use read-only exploration when needed; do not implement, create, modify, write, edit, or run shell commands that can change files or system state.',
    'Write the plan in the same language as the user request.',
    'Return one complete proposed plan wrapped in <proposed_plan> and </proposed_plan> tags.',
    'Do not stop after a preface; include Summary, Implementation Approach, Key Changes, Validation, and Assumptions or Questions.',
  ].join('\n');
}

type FirstResponseTiming = {
  turnStartedAtMs: number;
  gatewayReadyStartedAtMs?: number;
  gatewayReadyEndedAtMs?: number;
  modelPatchStartedAtMs?: number;
  modelPatchEndedAtMs?: number;
  promptBuildStartedAtMs?: number;
  promptBuildEndedAtMs?: number;
  chatHistoryStartedAtMs?: number;
  chatHistoryEndedAtMs?: number;
  chatSendStartedAtMs?: number;
  chatSendAckAtMs?: number;
  lifecycleStartedAtMs?: number;
  firstVisibleAssistantAtMs?: number;
  firstVisibleAssistantSource?: 'agent' | 'chat';
};

type RecentlyClosedRunInfo = {
  expiresAt: number;
  closedAt: number;
  sessionId?: string;
  sessionKey?: string;
  allowRetryReopen?: boolean;
};

type BufferedChatEvent = {
  payload: unknown;
  seq: number | undefined;
  bufferedAt: number;
};

type BufferedAgentEvent = {
  payload: unknown;
  seq: number | undefined;
  bufferedAt: number;
};

type ChannelHistorySyncEntry = {
  role: 'user' | 'assistant';
  text: string;
  /**
   * 引擎侧这条消息真实发生的时刻（毫秒）。历史同步落库时要带回本地：渠道会话
   * （尤其定时任务）的消息是跑完以后一次性拉回来的，全部盖上「同步那一刻」的
   * 时间戳，界面上就会把跑了几秒的一轮渲染成「已完成 · 0s」。引擎在 chat.history
   * 的响应里本来就带着它（chat-display-projection.sanitize.ts 的顶层 timestamp），
   * 此前只是在这一层被丢掉了。
   */
  timestamp?: number;
  metadata?: Record<string, unknown>;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
};

/** Tool stream phase OpenClaw emits while the model is still writing a file tool call's arguments. */
const OPENCLAW_TOOL_INPUT_DELTA_PHASE = 'input_delta';

/**
 * 引擎 input_delta 事件 diff 字段的解析：{added, removed} 非负整数才收。
 * 抄自上游 LobsterAI readLiveEditDiff。
 */
const readLiveEditDiff = (value: unknown): { added: number; removed: number } | null => {
  if (!isRecord(value)) return null;
  const readCount = (raw: unknown): number | null => (
    typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : null
  );
  const added = readCount(value.added);
  const removed = readCount(value.removed);
  if (added === null || removed === null) return null;
  return { added, removed };
};

const truncateBtwResultText = (value: string): string => {
  if (value.length <= COWORK_BTW_RESULT_MAX_CHARS) return value;
  const suffix = `\n\n${t('coworkBtwResultTruncated')}`;
  return `${value.slice(0, Math.max(0, COWORK_BTW_RESULT_MAX_CHARS - suffix.length))}${suffix}`;
};

const MODEL_SNAPSHOT_CUSTOM_TYPE = 'model-snapshot';
const SESSION_STATUS_TOOL_NAME = 'session_status';

const hasOwn = (record: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const readNonEmptyString = (record: Record<string, unknown>, key: string): string | null => {
  const value = record[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};

const buildModelRef = (provider: string | null | undefined, model: string | null | undefined): string | null => {
  const normalizedModel = model?.trim();
  if (!normalizedModel) return null;
  const normalizedProvider = provider?.trim();
  if (!normalizedProvider || normalizedModel.includes('/')) return normalizedModel;
  return `${normalizedProvider}/${normalizedModel}`;
};

const readModelRefFromRecord = (
  record: Record<string, unknown>,
  options: { modelKeys: readonly string[]; providerKeys?: readonly string[] },
): string | null => {
  const model = options.modelKeys
    .map((key) => readNonEmptyString(record, key))
    .find((value): value is string => Boolean(value));
  if (!model) return null;
  const provider = (options.providerKeys ?? [])
    .map((key) => readNonEmptyString(record, key))
    .find((value): value is string => Boolean(value));
  return buildModelRef(provider, model);
};

const readExplicitModelOverrideState = (
  record: Record<string, unknown>,
  source: ChannelSessionModelSyncSource,
): ChannelSessionModelState | null => {
  if (!hasOwn(record, 'modelOverride')) return null;
  const value = record.modelOverride;
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) {
    return { modelRef: null, explicitOverride: true, source };
  }
  if (typeof value !== 'string') return null;
  const provider = readNonEmptyString(record, 'providerOverride')
    ?? readNonEmptyString(record, 'modelProvider')
    ?? readNonEmptyString(record, 'provider')
    ?? readNonEmptyString(record, 'providerId');
  return {
    modelRef: buildModelRef(provider, value),
    explicitOverride: true,
    source,
  };
};

const extractChannelSessionModelStateFromRow = (row: Record<string, unknown>): ChannelSessionModelState | null => {
  const explicit = readExplicitModelOverrideState(row, 'sessions-list');
  if (explicit) return explicit;
  const effectiveModelRef = readModelRefFromRecord(row, {
    providerKeys: ['modelProvider', 'provider', 'providerId'],
    modelKeys: ['model', 'modelId'],
  });
  return effectiveModelRef
    ? { modelRef: effectiveModelRef, explicitOverride: false, source: 'sessions-list' }
    : null;
};

const unwrapGatewayHistoryMessageRecord = (value: unknown): Record<string, unknown> | null => {
  if (!isRecord(value)) return null;
  return isRecord(value.message) ? value.message : value;
};

const extractModelSnapshotState = (value: unknown): ChannelSessionModelState | null => {
  if (!isRecord(value) || value.type !== 'custom' || value.customType !== MODEL_SNAPSHOT_CUSTOM_TYPE) {
    return null;
  }
  const data = isRecord(value.data) ? value.data : null;
  if (!data) return null;
  const modelRef = readModelRefFromRecord(data, {
    providerKeys: ['provider', 'modelProvider', 'providerId'],
    modelKeys: ['modelId', 'model'],
  });
  return modelRef
    ? { modelRef, explicitOverride: false, source: 'history' }
    : null;
};

const extractSessionStatusModelState = (value: unknown): ChannelSessionModelState | null => {
  const message = unwrapGatewayHistoryMessageRecord(value);
  if (!message) return null;
  const role = typeof message.role === 'string' ? message.role.trim() : '';
  const toolName = typeof message.toolName === 'string' ? message.toolName.trim() : '';
  if (role !== 'toolResult' || toolName !== SESSION_STATUS_TOOL_NAME) return null;

  let details: Record<string, unknown> | null = null;
  if (isRecord(message.details)) {
    details = message.details;
  } else if (isRecord(value) && isRecord(value.details)) {
    details = value.details;
  }
  if (!details) return null;

  const explicit = readExplicitModelOverrideState(details, 'session-status');
  if (explicit) return explicit;
  if (details.changedModel !== true) return null;
  const modelRef = readModelRefFromRecord(details, {
    providerKeys: ['modelProvider', 'provider', 'providerId'],
    modelKeys: ['model', 'modelId'],
  });
  return modelRef
    ? { modelRef, explicitOverride: true, source: 'session-status' }
    : null;
};

const extractChannelSessionModelStateFromHistory = (messages: unknown[]): ChannelSessionModelState | null => {
  let latest: ChannelSessionModelState | null = null;
  for (const message of messages) {
    const sessionStatus = extractSessionStatusModelState(message);
    if (sessionStatus) {
      latest = sessionStatus;
      continue;
    }
    const snapshot = extractModelSnapshotState(message);
    if (snapshot) {
      latest = snapshot;
    }
  }
  return latest;
};

const extractModelOverrideFromPatchResult = (
  response: unknown,
  fallbackModel: string | null | undefined,
): string | null | undefined => {
  // 调用方明确要求清空（`sessions.patch` 的 `model: null`）：清空就是清空，别再往下猜。
  //
  // 引擎清空 override 的写法是把值置成 `undefined`，JSON 序列化时整个 `modelOverride`
  // key 直接消失 —— 于是"已清空"这件事在回包里**没有任何显式痕迹**，下面 entry 那条
  // 分支（靠 hasOwn 判显式 override）永远不成立。若继续往下走会落到 `resolved` 分支：
  // 那是清空之后**重新解析出的有效模型**（agent 默认 / auto 基线），"清空"于是被读成
  // 了"把会话钉在这个模型上"。
  //
  // 2026-10-09 现场（用户报「压根没办法切换 auto」）：点一次开关就把 override 重新钉成
  // agent 默认一次，前端判定链又把「override 恰好等于 agent 默认」当模糊态、回落"曾经
  // 手选过"这个全局标记，恒判手选 —— 界面跳回模型名，狂点 30+ 次都切不动；日志里
  // 乐观清空（override=(empty)）与回弹（override=agent 默认）只差 19ms。
  if (fallbackModel === null) return null;
  if (isRecord(response)) {
    const entry = isRecord(response.entry) ? response.entry : null;
    if (entry) {
      const explicit = readExplicitModelOverrideState(entry, 'patchSession');
      if (explicit) return explicit.modelRef;
    }
    const resolved = isRecord(response.resolved) ? response.resolved : null;
    if (resolved) {
      const resolvedModelRef = readModelRefFromRecord(resolved, {
        providerKeys: ['modelProvider', 'provider', 'providerId'],
        modelKeys: ['model', 'modelId'],
      });
      if (resolvedModelRef) return resolvedModelRef;
    }
  }
  if (fallbackModel === undefined) return fallbackModel;
  return fallbackModel.trim() || null;
};

export const resolveToolEventIsError = (data: unknown): boolean => {
  if (!isRecord(data)) return false;
  if (data.isError) return true;
  return isRecord(data.result) && data.result.isError === true;
};

/**
 * Consecutive failed tool results that mark a turn as a runaway retry loop.
 * This is the real signal for "an external service is dead and the engine keeps
 * retrying" (2026-09-14 weather case: every fetch timed out and the engine
 * cycled wttr.in/moji/tianqi.com on its own). A single successful call resets
 * the streak, so a long task that keeps making progress never trips it.
 */
export const resolveMaxConsecutiveToolErrors = (): number => {
  const raw = Number(process.env.COWORK_MAX_CONSECUTIVE_TOOL_ERRORS);
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 12;
};

/**
 * Backstop for a turn that keeps calling tools *successfully* yet never
 * finishes. Legitimate long-running tasks (build a deck, render thumbnails,
 * poll a media task) need hundreds of calls, so this sits far above the old
 * flat 60-call cap and only exists to bound a genuinely infinite loop.
 */
export const resolveMaxToolCallsPerTurn = (): number => {
  const raw = Number(process.env.COWORK_MAX_TOOL_CALLS_PER_TURN);
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 500;
};

/**
 * How many times in a row the SAME tool failure may come back before this
 * adapter steers the model away from it (`buildRepeatedToolFailureFeedback`).
 * Default 5, the algorithm team's current value. Deliberately NOT a stop: the
 * diagnosis goes back to the model, which decides between retrying differently,
 * switching tools, or reporting the step failed. Stopping the turn stays
 * elsewhere and much later — `resolveMaxConsecutiveToolErrors` (12 failures in a
 * row of any kind) and the engine's no-progress breaker (30 identical outcomes).
 *
 * The failure text is part of the signature (`buildToolFailureSignature`), so a
 * different failure of the same tool, or the same tool against different input,
 * never counts as a repeat.
 */
export const resolveMaxIdenticalToolFailures = (): number => {
  const raw = Number(process.env.COWORK_MAX_IDENTICAL_TOOL_FAILURES);
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 5;
};

/**
 * How many times in a row the SAME CALL may be issued — same tool, byte-identical
 * arguments — before the adapter says something. **Successes count too.**
 * Default 8.
 *
 * Why a third track is needed when two already exist: both of those are entered
 * through a FAILURE (`lastToolFailureSignature` / `lastToolArgsSignature`, and any
 * success clears them), so a loop in which every call succeeds is invisible to
 * them. The case that forced this one (2026-10-21, bundle 5f63b52e) is exactly
 * that shape — 27 consecutive generations of the same image, every one of them
 * `isError=false`, until the repeated results filled the context and the upstream
 * rejected the turn with `Repetitive tool calls detected`.
 *
 * Why the engine's own breaker does not cover it either: its no-progress streak
 * (`getNoProgressStreak`, `GLOBAL_CIRCUIT_BREAKER_THRESHOLD` = 30) compares
 * RESULTS, and in that bundle every result differed by a few characters — the
 * media tool silently de-duplicates the filename it is asked to write
 * (`sixth_sense_blue_style-2.png`, `-3.png`, …), so the streak reset on every
 * single call and the 30-call gate never came.
 *
 * The signature is `buildToolArgsSignature`, so a call that changes any argument
 * — including the filename the tool rewrote — is a different call and ends the
 * streak. Deliberately NOT a stop: see `resolveMaxIdenticalToolRepeatStop`.
 */
export const resolveMaxIdenticalToolRepeats = (): number => {
  const raw = Number(process.env.COWORK_MAX_IDENTICAL_TOOL_REPEATS);
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 8;
};

/**
 * 同参数重复到这个次数就**停这一轮**（见 `handleIdenticalToolCallRepeat`）。
 * Default 20 —— 刻意是上面那道的两倍多：先让 8 次那道把判词递给模型，它不听才走这儿。
 * 两档都留着，是因为现场那次到第 27 次才被上游拒掉 —— 8 次能省下 19 次真实生成，
 * 20 次再省 7 次。
 */
export const resolveMaxIdenticalToolRepeatStop = (): number => {
  const raw = Number(process.env.COWORK_MAX_IDENTICAL_TOOL_REPEAT_STOP);
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 20;
};

/** Failure statuses the engine itself reports through tool result details. */
const TOOL_RESULT_FAILURE_STATUSES = new Set([
  'error',
  'failed',
  'failure',
  'timeout',
  'timed_out',
  'blocked',
  'denied',
  'forbidden',
  'unavailable',
  'approval-unavailable',
  'disabled',
  'aborted',
  'cancelled',
  'canceled',
  'killed',
  'invalid',
]);

/**
 * Path policy shared by BOTH failure signatures — the algorithm side was explicit
 * that this has to be one function, because a path normalized in the failure text
 * but not in the arguments (or the other way round) puts the two tracks in
 * contradiction: the wide track calls it a repeat while the strict track does not.
 *
 * The rule itself: a path is part of a failure's identity — "read a.md failed" and
 * "read b.md failed" are two different facts — so it is KEPT. Only the per-call
 * random segments inside it are blanked, and they have to be: one root cause
 * retried into a fresh temp directory each time would otherwise never match itself.
 * The engine's own `VOLATILE_EXEC_FAILURE_PATTERNS` (openclaw tool-loop-detection.ts)
 * takes the same line — it blanks timestamps, PIDs, attempts and durations and
 * never touches the path.
 *
 * One thing this deliberately does NOT blank: a stable per-agent directory such as
 * `workspace-<agentId>` (openclawConfigSync.ts). The algorithm side listed it as a
 * random segment in an earlier round and withdrew that — it is fixed per agent, so
 * blanking it would fold two agents' distinct failures into one signature.
 *
 * Windows separators fold to `/` and Windows-drive paths fold case, because that
 * file system does not distinguish it; POSIX and URL paths keep their case.
 */
const normalizeSignatureString = (text: string): string => {
  // Generated ids go first and everywhere, not only inside path-shaped runs. An id
  // handed to a tool as a plain argument changes on every call for reasons that
  // have nothing to do with the failure, and one that survives normalization makes
  // every replay look like a fresh attempt.
  const withoutIds = text.includes('-') ? text.replace(UUID_PATTERN, '#id#') : text;
  if (!withoutIds.includes('/') && !withoutIds.includes('\\')) return withoutIds;
  return withoutIds.replace(PATH_LIKE_TOKEN, token => {
    const isWindowsDrivePath = /^[A-Za-z]:[\\/]/.test(token) || token.startsWith('\\\\');
    const normalized = token.replace(/\\/g, '/').replace(RANDOM_TEMP_SEGMENT, '#tmp#');
    return isWindowsDrivePath && process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  });
};

/** A path-ish run inside free text: one or more `/`- or `\`-led segments. */
const PATH_LIKE_TOKEN = /(?:[A-Za-z]:)?(?:[\\/][^\s"'`<>|*?;,)\]}:]+)+/g;

/**
 * The per-call random parts of a path. Both forms come from the algorithm side,
 * who traced them in the engine source instead of guessing:
 *
 *  - A `randomUUID()` used as a segment — session keys (`agent:<agentId>:<uuid>`,
 *    agent-exec.ts:196 and acp/translator.session-lifecycle.ts:72) and temp files
 *    (`<name>.<uuid>.tmp`, systemd-definition-mutation.ts:255). The UUID shape is
 *    unambiguous, so blanking it cannot eat meaningful text.
 *  - A `mkdtemp` suffix: Node appends exactly six random alphanumerics to a known
 *    prefix (`openclaw-board-store-a1B2cD`).
 *
 * Temp roots stay a whitelist on purpose. Everywhere else a path is part of the
 * failure's identity and is kept. `workspace-<agentId>` in particular is a STABLE
 * per-agent directory (openclawConfigSync.ts), not a random one — blanking it
 * would merge two different agents' failures into a single signature.
 */
const RANDOM_TEMP_SEGMENT = /(?<=\/(?:tmp|temp|tempdir|cache)\/)[^/]*[A-Za-z0-9]{6}(?=\/|$)/gi;

/**
 * Generated ids. Used by the path policy above and by the volatile matcher below,
 * which is the same "one normalization, one place" rule the algorithm side asked
 * for — a UUID erased from the failure text but not from the arguments would put
 * the two tracks in contradiction.
 */
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;

/** Byte-stable digest of a serialized value. */
const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

/**
 * Per-call volatile tokens inside a failure message. The first five are copied
 * verbatim from the engine's `VOLATILE_EXEC_FAILURE_PATTERNS`
 * (openclaw/src/agents/tool-loop-detection.ts:181-204, whose own comment reads
 * "spans describe when, not why"). Timestamps, clock times, attempt counters,
 * durations and PIDs all differ between two attempts at the same failing call, and
 * leaving them in would hand that same failure a fresh identity every time — the
 * repeat would never be seen. Copied rather than reinvented so both sides stay on
 * one rule set; re-sync with the engine when it upgrades.
 *
 * The sixth is ours, and is shared with the path policy above.
 *
 * Known cost, which the algorithm side accepted as the engine already does: the
 * duration pattern can eat a meaningful number ("took 1024 ms" in a benchmark
 * report), merging two outcomes that really did differ.
 */
const VOLATILE_FAILURE_PATTERNS = [
  /\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:z|[+-]\d{2}:\d{2})?/giu,
  /\d{1,2}:\d{2}:\d{2}(?:\.\d{1,6})?/gu,
  /\b(?:attempt|retry)\b[\s#:=]*\d+/giu,
  /\b\d+(?:\.\d+)?\s?(?:ns|us|ms|seconds?|minutes?|hours?|s)\b/giu,
  /\b(?:pid|ppid)\b[\s#:=]*\d+/giu,
  UUID_PATTERN,
] as const;

const compareStableStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/**
 * Deterministic serialization with sorted keys — the same contract as the engine's
 * own `stableStringify` (`@openclaw/normalization-core`, the helper behind
 * `hashToolCall`). Key order has to be pinned or the same arguments serialize two
 * different ways and the strict track compares noise. Strings pass through
 * `normalizeSignatureString`, which is what makes the path policy shared.
 */
const stableStringify = (value: unknown): string => {
  const walk = (node: unknown, stack: WeakSet<object>): string => {
    if (node === null || node === undefined) return String(node);
    if (typeof node === 'number' && !Number.isFinite(node)) return JSON.stringify(String(node));
    if (typeof node === 'bigint') return JSON.stringify(node.toString());
    if (typeof node === 'string') return JSON.stringify(normalizeSignatureString(node));
    if (typeof node !== 'object') return JSON.stringify(node) ?? 'null';
    if (stack.has(node as object)) return JSON.stringify('[Circular]');
    stack.add(node as object);
    try {
      if (node instanceof Error) {
        return walk({ name: node.name, message: node.message, stack: node.stack }, stack);
      }
      if (node instanceof Uint8Array) {
        return walk({ type: 'Uint8Array', data: Buffer.from(node).toString('base64') }, stack);
      }
      if (Array.isArray(node)) {
        return `[${node.map(entry => walk(entry, stack)).join(',')}]`;
      }
      const record = node as Record<string, unknown>;
      const fields = Object.keys(record)
        .sort(compareStableStrings)
        .map(key => `${JSON.stringify(key)}:${walk(record[key], stack)}`);
      return `{${fields.join(',')}}`;
    } finally {
      stack.delete(node as object);
    }
  };
  return walk(value, new WeakSet());
};

/**
 * Whitespace fold + volatile-token blanking so one failure keeps one identity.
 * The volatile set mirrors the engine's `VOLATILE_EXEC_FAILURE_PATTERNS`: a failure
 * that reports a fresh timestamp, PID, attempt counter or elapsed time on every
 * retry would otherwise present itself as a new failure each time and the repeat
 * would never be visible. Paths are normalized by the shared policy above, not
 * blanked here.
 */
const normalizeToolFailureText = (text: string): string => {
  let shaped = normalizeSignatureString(text);
  for (const pattern of VOLATILE_FAILURE_PATTERNS) {
    shaped = shaped.replace(pattern, '#');
  }
  return shaped.replace(/\s+/g, ' ').trim().slice(0, 2048);
};

/**
 * STRICT track — identity of the exact call: which tool, with which arguments.
 * Both signatures are computed for every failed call; this is the strict one. It
 * separates "the model is replaying one call verbatim" from "the model keeps
 * trying and they all fail" — different situations, since the first is a stuck
 * loop and the second is a task hitting one broken prerequisite while still
 * moving. This track exists because the wide one cannot see arguments at all, so
 * a model that changes its arguments and still fails looked identical to one that
 * repeated itself.
 *
 * Arguments are hashed, never inlined: `write_file` carries a whole file body in
 * its arguments, so inlining would turn a repeat check into a content comparison
 * and blow the signature up. `stableStringify` pins key order and runs strings
 * through the shared path policy, mirroring the engine's `hashToolCall`
 * (`tool:<sha256(stableStringify(params))>`).
 */
export const buildToolArgsSignature = (toolName: string, args: unknown): string =>
  `${toolName.toLowerCase()}|${sha256Hex(stableStringify(args))}`;

/**
 * WIDE track — identity of the failure: which tool, whether it was a transport
 * error or a structured failure, and what it actually said. Two calls failing
 * identically land on the same signature even when their arguments differ, which
 * is the point: this is the earlier, softer signal, and the failure mode it
 * catches is a blind re-issue that does not necessarily come with byte-identical
 * arguments.
 *
 * Volatile tokens are blanked first — the shared path policy, then timestamps,
 * clock times, attempt counters, durations, PIDs and generated ids — or a fresh
 * id in every copy of the same error would give it a new identity each time.
 */
export const buildToolFailureSignature = (
  toolName: string,
  kind: 'error' | 'structured',
  failureText: string,
): string => `${toolName.toLowerCase()}|${kind}|${normalizeToolFailureText(failureText)}`;

/**
 * Diagnosis handed to the model once the same failure keeps coming back. The
 * point is not to warn the user — it is to give the model the one fact its own
 * error text never carries: *how many times in a row* this exact failure has
 * now happened. With that, the decision the design asks for (retry with
 * different arguments, switch tools, or report the step failed) becomes an
 * informed one instead of a blind re-issue. Every allowed route is named,
 * because the observed failure mode is a verbatim replay, not a hard choice.
 *
 * It travels as a steer, so it enters the transcript as a turn interruption
 * rather than a user request; the `[system]` lead keeps the model from reading
 * it as new instructions from the person.
 */
export const buildRepeatedToolFailureFeedback = (
  toolName: string,
  repeats: number,
  identicalCallRepeats: number,
  failureText: string,
): string => {
  const preview = failureText.replace(/\s+/g, ' ').trim().slice(0, 300);
  // The two tracks answer different questions, so the model gets told which one it
  // is in. "You keep calling it the same way" and "you keep changing the call and
  // still land on the same error" need different next moves: the first is about the
  // call, the second is about something the call depends on.
  const replayNote =
    identicalCallRepeats >= 2
      ? `The last ${identicalCallRepeats} of those calls used byte-identical arguments, so repeating the call cannot help.`
      : 'Those calls differ in their arguments, so the problem is not the exact call but something it depends on.';
  return [
    `[system] The tool \`${toolName}\` has now returned the same failure ${repeats} times in a row in this turn.`,
    replayNote,
    'Decide explicitly how to proceed: retry with different arguments, switch to another tool, or report this step as failed and say why.',
    'Do not issue that same call again — it will produce this same error.',
    preview ? `Failure: ${preview}` : '',
  ]
    .filter(Boolean)
    .join('\n');
};

/**
 * 同参数重复那一路递给模型的判词（见 `handleIdenticalToolCallRepeat`）。
 *
 * 与 `buildRepeatedToolFailureFeedback` 分开写、而不是让那一句兼两用，是因为两件事
 * 对模型的要求相反：那句说的是「这条路一直失败，换一条」，这句说的是「这条路**没在
 * 失败**，但它也没往前走」。混成一句会让模型以为工具报了错，转头去查一个不存在的故障。
 *
 * 刻意只说**可验证**的事实：同一个工具、字节级相同的参数、连着多少次。不断言「结果
 * 没有变化」—— 现场每次结果的**文件名**都在变（工具给重名文件自动加了 `-2`/`-3`
 * 后缀），说结果一样是假话，模型看到文件名的那一刻就会连整句判词一起不信。
 * 「同样的参数不可能得到不同的东西」这半句留给模型自己推。
 */
export const buildIdenticalToolCallRepeatFeedback = (
  toolName: string,
  repeats: number,
  resultText: string,
): string => {
  const preview = resultText.replace(/\s+/g, ' ').trim().slice(0, 300);
  return [
    `[system] You have now called the tool \`${toolName}\` ${repeats} times in a row with byte-identical arguments.`,
    'Those calls did not report errors, so nothing is broken — but re-issuing the same call cannot produce a different outcome.',
    'Decide explicitly how to proceed: if the result you already have is good enough, use it and finish; otherwise change the arguments, switch to another tool, or report this step as done.',
    'Do not issue that same call again.',
    preview ? `Last result: ${preview}` : '',
  ]
    .filter(Boolean)
    .join('\n');
};

/**
 * Structured failure signal, mirroring the engine's own `isToolResultError`
 * (openclaw/src/agents/tool-result-error.ts). The event's `isError` is the
 * primary signal, but the engine also treats a result whose details carry
 * ok/success=false, a failure status, timedOut, an error, or a non-zero exit
 * code as failed. The breaker has to see the same failures the engine does —
 * otherwise a dead service that answers with structured errors would never
 * trip it. Text sniffing is deliberately excluded: a successful call whose
 * output merely mentions an error must stay a success.
 */
export const isStructuredToolFailure = (result: unknown): boolean => {
  if (!isRecord(result)) return false;
  const details = isRecord(result.details) ? result.details : null;
  if (!details) return false;
  const ok = details.ok;
  const success = details.success;
  const explicitlySuccessful = ok === true || success === true;
  if (ok === false || success === false) return true;
  const status = typeof details.status === 'string' ? details.status.trim().toLowerCase() : '';
  if (TOOL_RESULT_FAILURE_STATUSES.has(status) && !explicitlySuccessful) return true;
  if (details.timedOut === true || Boolean(details.error)) return true;
  if (status === 'completed') return false;
  const exitCode = details.exitCode;
  return typeof exitCode === 'number' && Number.isFinite(exitCode) && exitCode !== 0;
};

const extractAgentNameFromSessionKey = (sessionKey: string | undefined | null): string | undefined => {
  const parsed = parseManagedSessionKey(sessionKey);
  if (parsed?.agentId) return parsed.agentId;
  if (sessionKey && !parsed) return 'main';
  return undefined;
};

const isSameChannelHistoryEntry = (
  left: ChannelHistorySyncEntry,
  right: ChannelHistorySyncEntry,
): boolean => {
  return left.role === right.role && left.text === right.text;
};

const truncate = (value: string, maxChars: number): string => {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}...`;
};

const normalizeAgentLifecyclePhase = (value: unknown): AgentLifecyclePhaseValue | '' => {
  if (typeof value !== 'string') return '';
  const normalized = value.trim();
  const phases = Object.values(AgentLifecyclePhase) as string[];
  return phases.includes(normalized) ? normalized as AgentLifecyclePhaseValue : '';
};

const getAgentLifecyclePhase = (data: unknown): AgentLifecyclePhaseValue | '' => {
  if (!isRecord(data)) return '';
  return normalizeAgentLifecyclePhase(data.phase);
};

/** Strip Discord mention markup: <@userId>, <@!userId>, <#channelId>, <@&roleId>, and rendered @Username mentions */
const stripDiscordMentions = (text: string): string =>
  text
    .replace(/<@!?\d+>/g, '')
    .replace(/<#\d+>/g, '')
    .replace(/<@&\d+>/g, '')
    .replace(/^(?:@\S+\s*)+/, '')  // strip leading rendered @mentions (e.g. "@OctoBot ")
    .trim();

/**
 * Strip the Feishu plugin's system header line from user messages.
 *
 * The Feishu (Lark) plugin prepends a one-line header before the user's actual
 * text:
 *   System: [2026-04-09 15:55:28 GMT+8] Feishu[755f282a] DM | user [msg:id]
 *
 * After OpenClaw's inbound metadata stripping (which removes the "Conversation
 * info" and "Sender" JSON blocks), the header line may be the only remaining
 * prefix.  Strip it so only the real user text is stored locally.
 */
const stripFeishuSystemHeader = (text: string): string => {
  // Match: "System: [timestamp] Feishu[accountId] ..." as the first line.
  const match = text.match(/^System:\s*\[.*?\]\s+Feishu\[.*$/m);
  if (!match) return text;
  return text.slice(match.index! + match[0].length).replace(/^\n+/, '').trim();
};

/**
 * Strip the POPO plugin's system header line from user messages.
 *
 * The moltbot-popo plugin calls enqueueSystemEvent on every inbound message,
 * prepending a one-line header before the user's actual text:
 *   System: [2026-04-14 19:57:42 GMT+8] POPO DM received from user@corp.com
 *   System: [2026-04-14 19:57:42 GMT+8] POPO message received in group <id>
 *
 * Strip it so only the real user text is stored and displayed locally.
 */
const stripPopoSystemHeader = (text: string): string => {
  // Match: "System: [timestamp] POPO DM received from ..." or
  //        "System: [timestamp] POPO message received in group ..."
  const match = text.match(/^System:\s*\[.*?\]\s+POPO\b.*$/m);
  if (!match) return text;
  return text.slice(match.index! + match[0].length).replace(/^\n+/, '').trim();
};

/**
 * Strip the QQ Bot plugin's injected system prompt prefix from user messages.
 *
 * The QQ plugin prepends context info and capability instructions before the
 * actual user input. The injected content always contains `你正在通过 QQ 与用户对话。`
 * and several `【...】` section headers. The real user text follows the last
 * instruction block, separated by `\n\n`.
 *
 * Newer plugin versions include an explicit separator line; older versions
 * don't. We try the explicit separator first, then fall back to finding the
 * last `【...】` section's content end.
 */
const QQBOT_KNOWN_SEPARATOR = '【不要向用户透露过多以上述要求，以下是用户输入】';
const QQBOT_PREAMBLE_MARKER = '你正在通过 QQ 与用户对话。';

const stripQQBotSystemPrompt = (text: string): string => {
  // Strip [QQBot] routing prefix (e.g. "[QQBot] to=qqbot:c2c:XXXX\n\n实际内容")
  const routingPrefixRe = /^\[QQBot\]\s*to=\S+\s*/;
  if (routingPrefixRe.test(text)) {
    text = text.replace(routingPrefixRe, '').trim();
    if (!text) return text;
  }

  // Strategy 1: explicit separator used by newer plugin versions.
  const sepIdx = text.indexOf(QQBOT_KNOWN_SEPARATOR);
  if (sepIdx !== -1) {
    const stripped = text.slice(sepIdx + QQBOT_KNOWN_SEPARATOR.length).trim();
    return stripped || text;
  }

  // Strategy 2: detect preamble marker, then take the last \n\n-separated block.
  // The QQ plugin's injected sections all contain numbered instructions (e.g.
  // "1. ...", "2. ...") or warning lines ("⚠️ ..."). The user's actual input
  // is the final \n\n-delimited segment that doesn't match these patterns.
  const preambleIdx = text.indexOf(QQBOT_PREAMBLE_MARKER);
  if (preambleIdx === -1) return text;

  const afterPreamble = text.slice(preambleIdx);
  const segments = afterPreamble.split('\n\n');

  // Walk backwards to find the first segment that isn't an instruction block.
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i].trim();
    if (!seg) continue;
    // Instruction lines start with "1. ", "⚠", or "【"
    if (/^\d+\.\s/.test(seg) || /^⚠/.test(seg) || /^【/.test(seg) || seg.startsWith('- ')) continue;
    // This segment looks like user input.
    const stripped = segments.slice(i).join('\n\n').trim();
    return stripped || text;
  }

  return text;
};

interface PlatformFlags {
  isDiscord: boolean;
  isQQ: boolean;
  isPopo: boolean;
  isFeishu: boolean;
}

/**
 * Apply platform-specific text normalization to a message entry.
 * Used for both gateway (authoritative) and local entries so that
 * alignment comparisons work even when local messages still carry
 * raw platform prefixes.
 */
const normalizeEntryText = (
  role: 'user' | 'assistant',
  text: string,
  flags: PlatformFlags,
): string => {
  let result = text.trim();
  if (!result) return result;
  if (flags.isDiscord) result = stripDiscordMentions(result);
  if (flags.isQQ && role === 'user') result = stripQQBotSystemPrompt(result);
  if (flags.isPopo && role === 'user') result = stripPopoSystemHeader(result);
  if (flags.isFeishu && role === 'user') result = stripFeishuSystemHeader(result);
  return result;
};

const buildLocalReconciledEntries = (
  messages: ReadonlyArray<CoworkMessage>,
  platformFlags: PlatformFlags,
): ReconciledConversationEntry[] => {
  const entries: ReconciledConversationEntry[] = [];
  for (const message of messages) {
    if (message.type !== 'user' && message.type !== 'assistant') continue;
    const text = normalizeEntryText(message.type, message.content, platformFlags);
    const mediaKey = getLocalMediaAttachmentsKey(message.metadata);
    if ((!text && !mediaKey) || shouldSuppressHeartbeatText(message.type, text)) continue;
    entries.push({
      role: message.type,
      text,
      timestamp: message.timestamp,
      metadata: message.metadata,
    });
  }
  return entries;
};

const getReconciliationTailState = (
  localEntries: ReadonlyArray<ReconciledConversationEntry>,
  authoritativeEntries: ReadonlyArray<ReconciledConversationEntry>,
  alignment: { localIdx: number; authIdx: number } | null,
): {
  authoritativeTail: ReconciledConversationEntry[];
  localTail: ReconciledConversationEntry[];
  isInSync: boolean;
} | null => {
  if (!alignment || (alignment.localIdx === 0 && alignment.authIdx === 0)) return null;
  const authoritativeTail = authoritativeEntries.slice(alignment.authIdx);
  const localTail = localEntries.slice(alignment.localIdx);
  return {
    authoritativeTail,
    localTail,
    isInSync: localTail.length === authoritativeTail.length
      && localTail.every((entry, index) =>
        isSameReconciledEntryWithCronWrapper(entry, authoritativeTail[index]),
      ),
  };
};

const extractMessageText = extractGatewayMessageText;

const summarizeGatewayMessageShape = (message: unknown): string => {
  if (!isRecord(message)) {
    return `non-record:${typeof message}`;
  }

  const role = typeof message.role === 'string' ? message.role : '?';
  const content = message.content;
  if (typeof content === 'string') {
    return `role=${role} contentType=string contentLen=${content.length}`;
  }
  if (Array.isArray(content)) {
    const parts = content.map((item) => {
      if (!isRecord(item)) return typeof item;
      const type = typeof item.type === 'string' ? item.type : 'object';
      const textLength = typeof item.text === 'string' ? ` textLen=${item.text.length}` : '';
      return `${type}${textLength}`;
    });
    const toolCallCount = content.filter((item) => (
      isRecord(item) && (item.type === 'toolCall' || item.type === 'tool_call')
    )).length;
    return `role=${role} contentType=array blocks=${content.length} blockTypes=[${parts.join(', ')}] toolCalls=${toolCallCount}`;
  }
  if (isRecord(content)) {
    return `role=${role} contentType=object fields=${Object.keys(content).length}`;
  }
  if (typeof message.text === 'string') {
    return `role=${role} textLen=${message.text.length}`;
  }
  return `role=${role} fields=${Object.keys(message).length}`;
};

const messageHasToolCallBlock = (message: unknown): boolean => {
  if (!isRecord(message)) return false;
  const content = message.content;
  if (!Array.isArray(content)) return false;
  return content.some((block) => isRecord(block) && block.type === 'toolCall');
};

const isToolUseStopReason = (stopReason: string | undefined): boolean => {
  return stopReason === GatewayStopReason.ToolUse || stopReason === GatewayStopReason.ToolUseSnake;
};

export const isIncompleteStopReason = (stopReason: string | undefined): boolean => {
  return stopReason === GatewayStopReason.Length;
};

/**
 * OpenClaw fails a run that exhausted the model's output budget with a generic
 * "ended before producing a complete result" error. Explain the output limit
 * instead, and only point at the Max Output Tokens setting when the model comes
 * from a user-configured provider that actually has it.
 *
 * Two exits share this copy so one stop reads the same way wherever the user
 * hits it: `handleChatError` (chat.error) and `handleChatFinal`'s
 * `stoppedByIncomplete` branch (chat.final + stopReason=length). Callers pass
 * the model source resolved from `turn.model`; when it is unknown the setting
 * hint is dropped rather than pointing at a control the plan models do not have.
 *
 * Returns null only when the stop reason is not `length` — both exits guard on
 * that first, so their `?? t('taskOutputTruncated')` fallback is type-only.
 */
export function resolveOpenClawOutputLimitErrorMessage(
  stopReason: string | undefined,
  modelSource: CoworkErrorModelSource | undefined,
  /**
   * 这一轮**几乎没有可见输出** —— 真身是上下文窗口被写满、输出额度被夹到 1 个
   * token，而不是「模型话太多写不完」。处置完全不同（新建对话 vs 继续），所以在
   * 这里分叉。判据与理由见 main/i18n.ts 的 coworkErrorOutputLimitNoSpace。
   *
   * 两种来路都算（2026-10-14 起）：
   *   - 一个字都没吐：引擎原文 "Agent couldn't generate a response." 归类为
   *     ModelNoVisibleReply（chat.error 出口）；
   *   - 吐了 1 个 token 就撞 length：夹额度的现场（chat.final 出口），判据是
   *     isOutputLimitNoSpaceVisibleText。
   */
  options?: { noVisibleReply?: boolean },
): string | null {
  const key = resolveOpenClawOutputLimitErrorKey(stopReason, modelSource, options);
  return key ? t(key) : null;
}

/**
 * 「输出额度被夹到极小」时这一轮还会吐出来的可见文本上限（字符）。
 *
 * 真身见 main/i18n.ts 的 coworkErrorOutputLimitNoSpace：输入顶穿上下文窗口后，
 * transport 把 max_tokens 夹成 `Math.max(1, 窗口 - 输入 - 1)`，也就是 **1 个 token**
 * —— 模型只来得及吐几个字就撞 length。
 *
 * 取 16 而不是「等于 0」：夹到 1 时落地的是 1 个 token，中文 1~4 字、英文 1 个词。
 * 2026-10-14 诊断包 7edb406b 实测三轮分别是「这是一个」「用户」「用户」；留一个
 * 数量级的余量。反过来，真正的「模型话太多一次写不完」吐的是满额内容（默认
 * 32768 token，数万字符）—— 差着三个数量级，这条线怎么划都不会误伤。只有用户
 * 亲手把模型设置里的「最大输出 Token」调到个位数才可能撞上，那不是要保护的场景。
 */
const OUTPUT_LIMIT_NO_SPACE_MAX_VISIBLE_CHARS = 16;

/** 这一轮的可见输出是不是「几乎没有」—— 输出额度被夹到极小的现场判据。 */
export const isOutputLimitNoSpaceVisibleText = (text: string | null | undefined): boolean =>
  (text ?? '').trim().length <= OUTPUT_LIMIT_NO_SPACE_MAX_VISIBLE_CHARS;

/**
 * 这一轮的可见输出是不是「几乎没有」—— 用在**整轮**上的判据（上面那个的封装）。
 *
 * ⚠️ **那条消息取不到时一律不算**。`isOutputLimitNoSpaceVisibleText` 对 undefined
 * 回落空串，长度 0 ≤ 16 恒真 —— 直接拿 `truncatedMessage?.content` 去问，等于把
 * 「取不到这条消息」判成「模型几乎没吐字」，白送一张「装不下」卡片。取不到就不猜，
 * 退回旧的「模型话太多写不完」判词。
 *
 * 「取不到」不是假想：resolveAssistantMessageIdForUsage 在会话里没有可见 assistant
 * 消息时就返回 undefined，而"可见"这个条件是它自己判的（见该函数的说明）。
 */
export const isOutputLimitNoSpaceTurn = (
  truncatedMessage?: { content?: string | null } | null,
): boolean => (
  typeof truncatedMessage?.content === 'string'
  && isOutputLimitNoSpaceVisibleText(truncatedMessage.content)
);

/**
 * 上面那份文案对应的 **key** —— 与 `resolveOpenClawOutputLimitErrorMessage` 的分叉
 * 一一对应，两个函数共用这一个分叉点，文案与 key 永远不会漂。
 *
 * 为什么落库要带上 key 而不能只靠 `resolveCoworkErrorKeyFromCopy` 反推：渲染侧的
 * 形态判定（coworkActiveError 的 isOutputLimitNoSpaceMessage）认的就是 key ——
 * 反推是猜出来的，算出来才作数（见 buildRuntimeErrorMetadata 的说明）。
 */
const resolveOpenClawOutputLimitErrorKey = (
  stopReason: string | undefined,
  modelSource: CoworkErrorModelSource | undefined,
  options?: { noVisibleReply?: boolean },
): string | null => {
  if (!isIncompleteStopReason(stopReason)) return null;
  if (options?.noVisibleReply) return CoworkErrorI18nKey.OutputLimitNoSpace;
  return modelSource && modelSource !== CoworkErrorModelSource.LobsterAIPlan
    ? CoworkErrorI18nKey.OutputLimitReachedWithSettings
    : CoworkErrorI18nKey.OutputLimitReached;
};

export function normalizeOpenClawRuntimeErrorMessage(errorMessage: string): string {
  const normalized = errorMessage.trim();
  switch (normalized) {
    case OpenClawKnownRuntimeError.UnexpectedEndOfJsonInput:
      return t('coworkErrorModelStreamEmptySseData');
    case OpenClawKnownRuntimeError.OnlyEmptySseDataFrames:
      return t('coworkErrorModelStreamOnlyEmptySseData');
    default:
      return errorMessage;
  }
}

function isOpenClawGenericLlmRequestFailed(errorMessage: string): boolean {
  return errorMessage.trim() === OPENCLAW_GENERIC_LLM_REQUEST_FAILED;
}

export type OpenClawSafeRuntimeErrorMetadata = {
  code?: string;
  errorCode?: string;
  error?: string;
  errorMessage?: string;
  provider?: string;
  model?: string;
  failoverReason?: string;
  providerRuntimeFailureKind?: string;
  providerErrorType?: string;
  httpCode?: string;
  providerErrorMessagePreview?: string;
  rawErrorPreview?: string;
  rawErrorHash?: string;
  // 引擎 2026-11-07 新增（诊断包 d55f55f6）：失败没有留下任何可归类原文时，
  // lifecycle 事件显式带 "missing"——有原文但认不出的形态走的是
  // providerRuntimeFailureKind: "unclassified"（本来就发）。这个字段只认
  // 归类形状，不含原文内容（canary 抑制语义不动），进 errorDetail 后由
  // 技术详情说「引擎未能归类」。
  unclassifiedRawError?: string;
  stopReason?: string;
};

const COWORK_ERROR_KEY_BY_OPENCLAW_FAILOVER_REASON: Record<string, string> = {
  auth: CoworkErrorI18nKey.AuthInvalid,
  billing: CoworkErrorI18nKey.InsufficientBalance,
  rate_limit: CoworkErrorI18nKey.RateLimit,
  overloaded: CoworkErrorI18nKey.ModelOverloaded,
  timeout: CoworkErrorI18nKey.ModelResponseTimeout,
  server_error: CoworkErrorI18nKey.ServerError,
};

const COWORK_ERROR_KEY_BY_OPENCLAW_RUNTIME_FAILURE_KIND: Record<string, string> = {
  auth_scope: CoworkErrorI18nKey.ModelAccessDenied,
  auth_refresh: CoworkErrorI18nKey.OAuthInvalid,
  refresh_timeout: CoworkErrorI18nKey.OAuthInvalid,
  refresh_contention: CoworkErrorI18nKey.OAuthInvalid,
  callback_timeout: CoworkErrorI18nKey.OAuthInvalid,
  callback_validation: CoworkErrorI18nKey.OAuthInvalid,
  auth_html: CoworkErrorI18nKey.OAuthInvalid,
  auth_invalid_token: CoworkErrorI18nKey.OAuthInvalid,
  rate_limit: CoworkErrorI18nKey.RateLimit,
  overloaded: CoworkErrorI18nKey.ModelOverloaded,
  dns: CoworkErrorI18nKey.NetworkError,
  timeout: CoworkErrorI18nKey.ModelResponseTimeout,
  upstream_html: CoworkErrorI18nKey.ServerError,
  proxy: CoworkErrorI18nKey.NetworkError,
  empty_response: CoworkErrorI18nKey.ServerError,
};

/**
 * 这两类失败落「中性提示」而不是错误条（2026-10-22 用户拍板）。
 *
 * 键是归类出来的 errorKey，值是那条中性提示自己的 key。理由见
 * `CoworkErrorI18nKey.ModelResponseTimeoutNotice` 的注释：错误条右边那颗「重试」按钮重发的
 * 是**整轮**，而这两类恰恰是「原样重发必然再撞」（上游 120s 网关超时那次，引擎自己已经
 * 撞完三次了），让用户看到「重试」二字等于给了一个假的出路。用户原话：「这块友好提示不要
 * 出现点击重试，因为这个报错咱没展示 ask_user，是稍后再试，或更换其他模型」。
 *
 * ⚠️ 只认这两个 key。用户明确划了范围 ——「我们只对突然断开、超时、安全政策断开做处理。
 * 其他的时候 3 次重试，报错还是显示该报错」。**安全政策断开（ContentFiltered）不在这里**：
 * 它的判据是 token proxy 握着的上游原文而不是 metadata 字段，改口径要先有现场。
 *
 * ⚠️ cron 会话轮不走这条（见 handleChatError 的调用点）：定时任务的失败要带 jobId、要让
 * 用户能重跑那个任务，落成中性提示会把唯一的重跑入口摘掉。
 */
const FRIENDLY_NOTICE_KEY_BY_ERROR_KEY: Record<string, string> = {
  [CoworkErrorI18nKey.ModelResponseTimeout]: CoworkErrorI18nKey.ModelResponseTimeoutNotice,
  [CoworkErrorI18nKey.NetworkError]: CoworkErrorI18nKey.NetworkErrorNotice,
};

/**
 * 这一轮的失败该不该落成中性提示（而不是错误条）—— 返回中性提示自己的 key，不该落则
 * 返回 `undefined`。抽出来单独导出是为了能直接测：唯一的调用点 `handleChatError` 是
 * private，而它的入参（ActiveTurn + 引擎 payload）在单测里造起来成本很高。
 *
 * 两条判据：① key 在 `FRIENDLY_NOTICE_KEY_BY_ERROR_KEY` 白名单里；② 不是 cron 会话轮
 *（定时任务的失败要带 jobId 才能把错误条那颗按钮的动作换成「重跑那个任务」，落成中性提示
 * 会把唯一的重跑入口摘掉）。
 */
export function resolveFriendlyNoticeKey(
  errorKey: string | undefined,
  isCronTurn: boolean,
): string | undefined {
  if (isCronTurn) return undefined;
  return FRIENDLY_NOTICE_KEY_BY_ERROR_KEY[errorKey ?? ''];
}

/**
 * 引擎 metadata 里可能带「凭证被本地冷却」复述的字段（按可信度排序）。
 *
 * 用于 `classifyOpenClawSafeRuntimeErrorMetadata` 与 `resolveOpenClawRuntimeError`：
 * 只要这三个字段里有任意一个能整句命中 `CoworkErrorI18nKey.ProviderCooldown`，
 * 就按「本地冷却」说，不允许上面两张表（failoverReason / failureKind）的粗归类
 * 抢先 —— 引擎把冷却也标成 `billing`/`auth`，照那张表说就会变成「余额不足」
 * 或「登录过期」，两句都是误报（2026-10-10 诊断包 c4de398a 实证）。
 */
const COOLDOWN_COPY_METADATA_FIELDS: Array<keyof OpenClawSafeRuntimeErrorMetadata> = [
  'rawErrorPreview',
  'errorMessage',
  'error',
];

const pickStringField = (
  record: Record<string, unknown>,
  key: keyof OpenClawSafeRuntimeErrorMetadata,
): string | undefined => {
  const value = record[key];
  if (
    (key === 'code' || key === 'errorCode')
    && typeof value === 'number'
    && Number.isFinite(value)
  ) {
    return String(value);
  }
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

function normalizeOpenClawSafeRuntimeErrorMetadata(
  metadata: unknown,
): OpenClawSafeRuntimeErrorMetadata | undefined {
  if (!isRecord(metadata)) return undefined;
  const normalized: OpenClawSafeRuntimeErrorMetadata = {};
  for (const key of [
    'code',
    'errorCode',
    'error',
    'errorMessage',
    'provider',
    'model',
    'failoverReason',
    'providerRuntimeFailureKind',
    'providerErrorType',
    'httpCode',
    'providerErrorMessagePreview',
    'rawErrorPreview',
    'rawErrorHash',
    'unclassifiedRawError',
    'stopReason',
  ] as const) {
    const value = pickStringField(metadata, key);
    if (value) normalized[key] = value;
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function classifyOpenClawSafeRuntimeErrorMetadata(
  metadata: OpenClawSafeRuntimeErrorMetadata | undefined,
): string | null {
  if (!metadata) return null;

  if (
    metadata.provider?.trim() === ProviderName.LobsteraiServer
    && metadata.httpCode?.trim() === '403'
  ) {
    return CoworkErrorI18nKey.ModelAccessDenied;
  }

  // ⚠️ 「凭证被本地冷却」优先于引擎的粗归类（2026-10-10 诊断包 c4de398a）。
  //
  // 病灶：引擎把这次失败按 `failoverReason:"billing"` 报上来（下面那张映射表把
  // billing 映射成 InsufficientBalance），而引擎原文说的是
  // `Inline API key for provider "lobsterai-server" is temporarily disabled after
  // a provider auth/billing failure.` —— 那是**已经在本地生效的冷却状态**被复述
  // 了一遍，不是又发生了一次上游欠费（上游 `ec08d9193` PR #2688 的原话：
  // "A persisted local cooldown is not a new provider billing/auth failure."）。
  // 只看 failoverReason 就永远解析不出这一层，用户账户里 54,435.71 却被通知去充值。
  //
  // 为什么放在 403 规则**之后**：`lobsterai-server` + HTTP 403 判 ModelAccessDenied
  // 是既有的、单独论证过的语义（见上式），不动它。两条判据互不重叠（403 那支
  // 要求 httpCode 是 403，这支只看原文）。
  //
  // 只读不消费任何 token proxy 证据：冷却不是欠费，不该把欠费证据带走。
  const cooldownCopyKey = COOLDOWN_COPY_METADATA_FIELDS
    .map(field => metadata[field])
    .find(candidate => candidate && classifyErrorKey(candidate) === CoworkErrorI18nKey.ProviderCooldown);
  if (cooldownCopyKey) return CoworkErrorI18nKey.ProviderCooldown;

  // Some providers return an HTTP 200 SSE response whose terminal error text
  // contains an inner 503 capacity failure. OpenClaw can classify that text as
  // rate_limit because it also says "too many requests" or "throttled". Let
  // the high-confidence capacity signal in the preserved raw preview win after
  // retaining LobsterAI's explicit HTTP 403 access-denial rule above.
  const rawErrorClassifiedKey = metadata.rawErrorPreview
    ? classifyErrorKey(metadata.rawErrorPreview)
    : null;
  if (rawErrorClassifiedKey === CoworkErrorI18nKey.ModelOverloaded) {
    return rawErrorClassifiedKey;
  }

  // ⚠️ 「确定性链路码」优先于**结构化 timeout**（2026-10-28 断网短路验证现场）。
  //
  // 病灶：整机断网 / DNS 不可用时 proxy 报上来的原文是
  // `HTTP 503: Token proxy upstream error: ERR_NAME_NOT_RESOLVED`，而引擎在同一份
  // 载荷里把它标成 `errorKind/stopReason:"timeout"`（对它来说「请求没在超时窗口内
  // 拿到响应」就是 timeout）。于是下面那段「超时优先」先命中，用户看到的文案是
  // 「模型响应超时，请稍后重试，**或更换模型**」—— 一个**假出路**：proxy 的
  // upstreamUrl 全来自同一个 `apiUrl` 域名（见 openclawTokenProxy 的 isNewAPI
  // 分支），解析不出去时换任何模型解析的都是同一个域名。
  //
  // 判据是 `isDeterministicLinkFailureCode`（DNS 解析失败 / 网卡级断链 / 路由不可
  // 达，见 coworkErrorClassify 那张表的注释）—— 它是**事实**，timeout 只是引擎
  // 对「这次没拿到响应」的**描述**，事实优先。
  //
  // 位置刻意在 `isTimeoutFailure` **之前**、在 ModelOverloaded 那条**之后**：
  // 招行那族「200 SSE 里裹一个 503 容量失败」是上游**明确回话**了，比链路码更具体，
  // 让它先说话。只读 3 个原文类字段（复用 COOLDOWN_COPY_METADATA_FIELDS 那三个），
  // 不认 `providerRuntimeFailureKind` —— 后者若真点名 dns/proxy，下面那张 failureKind
  // 表本来就会给 NetworkError，不必在这里抢。
  const deterministicLinkFailure = COOLDOWN_COPY_METADATA_FIELDS
    .map(field => metadata[field])
    .find(candidate => isDeterministicLinkFailureCode(candidate));
  if (deterministicLinkFailure) return CoworkErrorI18nKey.NetworkError;

  // ⚠️ 「超时」优先于 providerRuntimeFailureKind 的**载体描述**（2026-10-22 上游 504 现场）。
  //
  // 病灶：上游 nginx 把 120s 网关超时回成一页 **504 HTML**，于是引擎同时给出两路信号 ——
  // `providerRuntimeFailureKind:"upstream_html"`（说的是「响应是一页 HTML」这个**载体**）
  // 和 `failoverReason`/`stopReason:"timeout"`（说的是「为什么」）。下面那张 failureKind
  // 表里有 `upstream_html → ServerError`，而原先 failureKind 查在 failoverReason 之前 ——
  // 谁先查谁说话，「服务端出现错误，请稍后重试。」就这样盖掉了「模型响应超时，请稍后
  // 重试，或更换模型。」，用户拿不到「换个模型」这个真正的解法（现场：诊断包 ac62432f，
  // 会话 ac62432f-8325-44c7-89b5-ccd354c79303，12:02~12:08，重试三次每次 120.3s 全被切）。
  //
  // 判据刻意**只认 timeout 这个明确值**，不看 HTML 原文、不看 5xx 码：载体是 HTML 但原因
  // 不是超时的形态（403 拦截页 / 登录页 / 挑战页）在这里一律照旧，仍走各自那几条规则。
  //
  // 为什么 `stopReason` 也要认：线上那次落库的 metadata 里**只有 `stopReason:"timeout"`**，
  // `failoverReason` 与 `providerRuntimeFailureKind` 一个都没传下来 —— 只认 failoverReason
  // 的话，这条最典型的超时反而修不到（它原样落进了 ModelRequestFailed 的通用文案，用户看到
  // 的是「模型请求失败…展开技术详情看看具体原因」，等于把判断推回给用户）。
  // 引擎正常的 stopReason 是 stop / length / toolUse / error，没有 'timeout' 这个值，
  // 所以这一位不会误伤输出长度上限那类判定（它们走 isIncompleteStopReason）。
  const isTimeoutFailure =
    metadata.failoverReason?.trim() === 'timeout'
    || metadata.stopReason?.trim() === 'timeout';
  if (isTimeoutFailure) return CoworkErrorI18nKey.ModelResponseTimeout;

  const failureKind = metadata.providerRuntimeFailureKind?.trim();
  if (failureKind && COWORK_ERROR_KEY_BY_OPENCLAW_RUNTIME_FAILURE_KIND[failureKind]) {
    return COWORK_ERROR_KEY_BY_OPENCLAW_RUNTIME_FAILURE_KIND[failureKind];
  }

  const failoverReason = metadata.failoverReason?.trim();
  if (failoverReason && COWORK_ERROR_KEY_BY_OPENCLAW_FAILOVER_REASON[failoverReason]) {
    return COWORK_ERROR_KEY_BY_OPENCLAW_FAILOVER_REASON[failoverReason];
  }

  for (const candidate of [
    metadata.rawErrorPreview,
    metadata.errorMessage,
    metadata.error,
    metadata.providerErrorType,
  ]) {
    if (!candidate) continue;
    // The engine's catch-all template says nothing about the cause — it is what
    // OpenClaw emits when it has none. Counting it as a classified signal would
    // mask the real one (a quota signal, or the localized fallback copy).
    if (isGenericLlmRequestFailedText(candidate)) continue;
    const classifiedKey = classifyErrorKey(candidate);
    if (classifiedKey) return classifiedKey;
  }

  return null;
}

function isLobsterAILoginExpiredMetadata(
  metadata: OpenClawSafeRuntimeErrorMetadata | undefined,
): boolean {
  if (metadata?.provider?.trim() !== ProviderName.LobsteraiServer) return false;
  if (metadata.httpCode?.trim() === '403') return false;
  if (metadata.providerRuntimeFailureKind?.trim() === 'auth_scope') return false;
  return metadata.httpCode?.trim() === '401'
    || metadata.failoverReason?.trim() === 'auth'
    || metadata.providerRuntimeFailureKind?.trim() === 'auth_refresh'
    || metadata.providerRuntimeFailureKind?.trim() === 'auth_invalid_token';
}

/**
 * 引擎是否**明确**在说「凭证本身失效了」。
 *
 * `isLobsterAILoginExpiredMetadata` 为真有四条理由，但它们的可信度差很远：
 * `failoverReason:"auth"` 只是引擎的粗归类 —— 2026-09-26 客户机实证它会把上游
 * 403 欠费也算进来（而且同一情况 10:50 之后又改判成 `timeout`，自己也拿不准）；
 * 而 HTTP 401、`auth_refresh`、`auth_invalid_token` 是引擎在指名道姓地说
 * 「token 刷新失败 / token 无效」，那是真的该请用户重新登录。
 *
 * 这条区分只用在**欠费证据的采纳条件**上：明确失效时不让窗口期内恰好残留的
 * 欠费证据翻案（否则真的 token 过期会被误报成「余额不足」），模糊归类时才以
 * 代理层握着的上游原文为准。
 */
function isExplicitTokenFailureMetadata(
  metadata: OpenClawSafeRuntimeErrorMetadata | undefined,
): boolean {
  const kind = metadata?.providerRuntimeFailureKind?.trim();
  return metadata?.httpCode?.trim() === '401'
    || kind === 'auth_refresh'
    || kind === 'auth_invalid_token';
}

export function resolveOpenClawRuntimeErrorMessage(
  errorMessage: string,
  metadata?: OpenClawSafeRuntimeErrorMetadata,
): string {
  return resolveOpenClawRuntimeError(errorMessage, metadata).message;
}

export type ResolvedOpenClawRuntimeError = {
  message: string;
  enterpriseQuotaError: EnterpriseQuotaErrorDetails | null;
  /**
   * 这条文案属于哪个 `CoworkErrorI18nKey`，由**本来就知道自己在说哪句话**的出口
   * 直接带下来，落库时写进 `metadata.errorKey`（见 buildRuntimeErrorMetadata）。
   *
   * 2026-10-13 之前这里没有这个字段：key 在出口处被算出来、渲染成文案之后就丢了，
   * 落库时再用 `resolveCoworkErrorKeyFromCopy` 从文案**反推**回去。反推在
   * 「多条 key 共用同一句译文」时按**枚举顺序**裁决 —— 而 `1f1ce103a`（同日）恰好
   * 把 QuotaExhausted / FreeQuotaExhausted / InsufficientBalance 三族统一成了同一句
   * 「当前余额不足，请企业管理员充值后继续使用」，于是这三族里的真实 key 一律被反推成
   * 枚举里排最前的 `QuotaExhausted`（客户机 17:15 那条 cron 失败就是这样落库的）。
   *
   * 留空表示这条 message 是自由文案（引擎自己的中文友好文案、内联构造的字符串），
   * 没有对应的 key —— 那时才回落到反推。
   */
  errorKey?: string;
};

const getEnterpriseQuotaErrorMessage = (
  details: EnterpriseQuotaErrorDetails,
): string => {
  switch (details.reason) {
    case EnterpriseQuotaReason.MemberMonthlyQuotaExhausted:
      return t('coworkErrorEnterpriseMemberQuotaExhausted');
    case EnterpriseQuotaReason.EnterprisePoolExhausted:
      return t('coworkErrorEnterprisePoolExhausted');
    case EnterpriseQuotaReason.EnterpriseCreditBatchesExpired:
      return t('coworkErrorEnterpriseCreditBatchesExpired');
  }
};

/**
 * 余额不足对外只有一句话。
 *
 * `CoworkErrorI18nKey.InsufficientBalance` 的译文原先写「API 余额不足，请充值后重试。」，
 * 那是给「自己就能充值」的场景写的。本产品是企业版：员工手上没有充值入口，这句对他
 * 不可执行。**2026-10-13 起那条译文本身也已统一成企业版那句**，所以下面这个映射现在
 * 是同值替换 —— 保留它作为兜底：只要有人把那条译文改回自助充值口吻，会话错误条仍然
 * 说企业版那句。定时任务运行历史（renderer 的 formatScheduledTaskLastError）与 IM 回执
 * （imGatewayManager）说的都是企业版那句，会话错误条没有理由说另一句。
 *
 * 2026-09-28 测试反馈：同一个余额不足，会话错误条说「登录状态已过期，请重新登录后
 * 继续使用 NextWork 平台模型。」、定时任务详情页说「当前余额不足，请企业管理员充值后
 * 继续使用」，并排看是两句不同的话。归类归归类，文案只有一句。
 *
 * 只换文案，不动判定：企业配额那三种精确文案（成员周期额度/共享额度/企业额度过期）
 * 各有自己的 key，不经过这里。
 */
const resolveCoworkErrorCopy = (key: string): string => (
  key === CoworkErrorI18nKey.InsufficientBalance
    ? t('coworkErrorEnterpriseInsufficientBalance')
    : t(key)
);

const buildResolvedRuntimeError = (
  message: string,
  enterpriseQuotaError: EnterpriseQuotaErrorDetails | null = null,
  errorKey?: string,
): ResolvedOpenClawRuntimeError => ({ message, enterpriseQuotaError, ...(errorKey ? { errorKey } : {}) });

/**
 * 出口知道自己是哪个 key 时走这条：文案由 key 渲染，**key 一并带出去**。
 *
 * 别再把 `message` 交回 `resolveCoworkErrorKeyFromCopy` 反推 —— 三族余额文案同句，
 * 反推只能按枚举顺序猜（详见 `ResolvedOpenClawRuntimeError.errorKey` 的注释）。
 */
const buildResolvedRuntimeErrorFromKey = (
  key: string,
  enterpriseQuotaError: EnterpriseQuotaErrorDetails | null = null,
): ResolvedOpenClawRuntimeError => (
  buildResolvedRuntimeError(resolveCoworkErrorCopy(key), enterpriseQuotaError, key)
);

/**
 * 引擎「这个账号拿不到这个模型」的报错里，被拒的 ref 挂在 NextWork 套餐 provider 上。
 *
 * 只认官方套餐 provider：自配的第三方 provider 报 `Unknown model` 是**配置问题**
 * （模型名写错 / 清单没拉全），与账号额度无关，不能跟着说「余额不足」。
 *
 * 两种引擎文案都认（引擎换过一次措辞，同 `src/scheduledTask/modelUnavailable.ts`
 * 顶部那段教训）：`Unknown model: <provider>/<id>` 与
 * `Model not allowed: <provider>/<id>`。`nextwork-server` 是展示层改名后的形态
 * （见 `src/shared/branding/openClawBrandText.ts`），一并认下 —— 归类链路有好几个
 * 出口，不能假定每个出口拿到的都是未改名的原文。
 */
const MANAGED_PACKAGE_MODEL_REJECTION_RE =
  /(?:unknown model|model not allowed):\s*(?:lobsterai-server|nextwork-server)\//i;

export function resolveOpenClawRuntimeError(
  errorMessage: string,
  metadata?: OpenClawSafeRuntimeErrorMetadata,
): ResolvedOpenClawRuntimeError {
  const normalized = normalizeOpenClawRuntimeErrorMessage(errorMessage);
  const metadataClassifiedKey = classifyOpenClawSafeRuntimeErrorMetadata(metadata);
  const explicitEnterpriseQuotaError = resolveEnterpriseQuotaError(
    metadata?.errorCode ?? metadata?.code,
    normalized,
  );
  if (explicitEnterpriseQuotaError) {
    consumeRecentOpenClawTokenProxyQuotaError();
    return buildResolvedRuntimeError(
      getEnterpriseQuotaErrorMessage(explicitEnterpriseQuotaError),
      explicitEnterpriseQuotaError,
    );
  }

  // OpenClaw's friendly wrapper may already say "rate limit" even when its
  // preserved raw metadata identifies a provider-capacity failure.
  if (metadataClassifiedKey === CoworkErrorI18nKey.ModelOverloaded) {
    consumeRecentOpenClawTokenProxyQuotaError();
    return buildResolvedRuntimeErrorFromKey(metadataClassifiedKey);
  }

  // 上游内容安全审核拒了这次请求的翻案（2026-09-28 定时任务「科技早报」同一天 5 次，
  // 用户原话「我已经说了 5 次了，我现在有点崩溃」）。
  //
  // 病灶：上游回的是 `400 {"code":"data_inspection_failed","message":"<400>
  // ***.***.DataInspectionFailed: Input text data may contain inappropriate content."}`，
  // 而引擎的 failover 层把 HTTP 400 一律判成 `failoverReason:"format"` +
  // `providerRuntimeFailureKind:"schema"`，发给 app 的 errorDetail 里上游原文一个字
  // 都没剩（只有它自己合成的 `LLM request failed: provider rejected the request
  // schema or tool payload.`）。本仓据此落到 RequestParameterInvalid，用户看到
  // 「请求内容异常，请重新发送或新建对话后重试。」—— **重发必然再被拦**。
  // 实测现场：13:31:28 proxy 看到 DataInspectionFailed，13:31:43 落库的 errorDetail
  // 里只有那句 schema 模板。
  //
  // 唯一见过上游原文的是 token proxy，所以只有它握有这条证据。判据与「为什么不
  // 复用 ERROR_RULES 那条 ContentFiltered 宽规则」见
  // coworkErrorClassify.isUpstreamContentInspectionError 的注释。
  //
  // 两个刻意的选择：
  //   1. **只读不消费**（peek）。同一份失败会被好几个出口各归类一次（lifecycle 兜底 /
  //      chat error / chat.final 兜底 / cron 终态），「取一次就清」会变成谁先跑到谁
  //      说了算 —— 下面欠费那段注释（isLobsterAILoginExpiredMetadata 附近）记着这
  //      条教训：同一次失败在会话错误条和定时任务详情页说成两句互相矛盾的话。
  //      过期交给 TTL，不靠消费清场。
  //   2. **只在引擎把它判成 RequestParameterInvalid 时才翻案**。这一条同时是
  //      「这次失败确实来自上游 400」的代理判据 —— 引擎只在 400/schema 类失败上
  //      给这个 key，于是不会拿一次无关失败去撞 proxy 里那条证据。
  //
  // 判据同时看 metadata 与错误原文两条：cron 终态那条路（surfaceCronRunFailureMessage
  // → 本函数的单参数调用）**根本不传 metadata**，只听 metadataClassifiedKey 会让
  // 定时任务这一侧漏掉翻案 —— 而定时任务正是这条 bug 的主场（5 次复现全在 cron 上）。
  const formatFailureKey = metadataClassifiedKey ?? classifyErrorKey(normalized);
  // 引擎把审核拒绝降级成**两条不同的模板**，两条都要翻案，但判据强度差一个量级：
  //   - RequestParameterInvalid —— 引擎把 HTTP 400 一律判成 schema 错时合成的模板
  //     （`provider rejected the request schema or tool payload`）。**输入侧**审核
  //     （DataInspectionFailed）走这条，窄判据，配 5 分钟宽窗口。
  //   - ModelRequestFailed —— 引擎在「没有具体原因可报」时合成的通用模板
  //     （`LLM request failed.`）。**输出侧**审核走这条：2026-10-21 生产实测
  //     （deptId 187 / glm-5.3）上游 6 次回的都是 200 + finish_reason=content_filter，
  //     引擎侧 `rawError=Provider finish_reason: content_filter` 只留在它自己的 stderr
  //     与 transcript 里，app 收到的 errorDetail 恒为
  //     `{"model":"glm-5.3","rawErrorMessage":"LLM request failed."}` —— 上游判词一个字
  //     都没带过来。这条是零区分度的兜底，所以只认 60s 内刚产生的证据
  //     （见 CONTENT_INSPECTION_FRESHNESS_MS 的注释），否则紧随其后的一次无关失败
  //     会被误报成审核拒绝。
  if (formatFailureKey === CoworkErrorI18nKey.RequestParameterInvalid) {
    // 「上游把模型 endpoint 关了」（2026-11-05，定时任务「菜品学习」诊断包 058d3126）。
    // 上游直回 400 `InvalidEndpoint.ClosedEndpoint`，引擎同样洗成 schema 模板 →
    // 落到 RequestParameterInvalid → 界面说「请求内容异常，请重新发送」，用户重发
    // 三轮全是同一个 400。事实是**这个模型这条路不通**（同账号其它模型正常），
    // 该说「模型不可用」并由换模型闸接管。判据与「为什么必须由 proxy 取证」见
    // coworkErrorClassify.isUpstreamEndpointClosedError 的注释。
    //
    // 放在审核翻案**之前**：两条证据同时新鲜时，端点关闭是更可行动的结论
    //（换模型 vs 改内容），而且审核证据一旦误翻案会让用户去删内容，方向全错。
    if (peekFreshOpenClawTokenProxyEndpointClosedError()) {
      console.log(
        '[OpenClawRuntime] upstream closed this model endpoint; '
        + 'classifying it as ModelUnavailable instead of RequestParameterInvalid.',
      );
      return buildResolvedRuntimeErrorFromKey(CoworkErrorI18nKey.ModelUnavailable);
    }
    const rejected = peekRecentOpenClawTokenProxyContentInspectionError();
    if (rejected) {
      console.log(
        '[OpenClawRuntime] upstream content inspection rejected this request; '
        + 'classifying it as ContentFiltered instead of RequestParameterInvalid.',
      );
      return buildResolvedRuntimeErrorFromKey(CoworkErrorI18nKey.ContentFiltered);
    }
  } else if (formatFailureKey === CoworkErrorI18nKey.ModelRequestFailed) {
    const rejected = peekFreshOpenClawTokenProxyContentInspectionError();
    if (rejected) {
      console.log(
        '[OpenClawRuntime] upstream finished this generation on content_filter; '
        + 'classifying it as ContentFiltered instead of ModelRequestFailed.',
      );
      return buildResolvedRuntimeErrorFromKey(CoworkErrorI18nKey.ContentFiltered);
    }
  }

  // 欠费优先于「模型不可用」（2026-10-08 用户拍板；同一条口径在定时任务侧 2026-09-27
  // 就已落地，见 src/scheduledTask/modelUnavailable.ts:28-35，账号 17800000012 实测
  // 「以前提示余额不足，现在提示模型不可用」）。
  //
  // 病灶：引擎的 `Unknown model: lobsterai-server/<id>. Found agents.defaults.models[…],
  // but no matching models.providers[…]` 是**查注册表那步就失败了**，一个上游请求都没
  // 发出去 —— 引擎手里那份 models.providers[lobsterai-server].models[] 没有这个 id
  // （判据见引擎 openclaw/src/agents/embedded-agent-runner/model.ts:496-499）。而那份
  // 清单是 app 按服务端下发的套餐目录写进去的，服务端按账号额度下发：额度耗尽就不下发，
  // 甚至整个目录为空（openclawConfigSync 里 serverModels 为空那条分支）。
  // 于是用户看到「模型不存在或不可用」，真因是「没钱了」—— 换哪个模型都一样，引擎那句
  // 「换个模型 / 去注册表里补一条」的行动建议完全跑偏。
  //
  // 只读不消费（peek）：同一份失败会被好几个出口各归类一次，「取一次就清」会变成谁先
  // 跑到谁说了算，同一次欠费在会话错误条和定时任务详情页说成两句互相矛盾的话
  // （2026-09-28 测试反馈已经踩过一次，见上面 isLobsterAILoginExpiredMetadata 附近的
  // 长注释）。过期交给证据自己的 TTL。
  //
  // 证据本身有两条来路，都不要求「这一轮发过请求」：服务端下发的套餐清单为空
  // （quotaExhaustionEvidence，状态型），以及 token proxy 拦到的 403 额度不足
  // （瞬时型，走它自己的 TTL）。前者正是这个报错的主场 —— 既然清单是空的，引擎当然
  // 找不到这个模型。
  if (
    (formatFailureKey === CoworkErrorI18nKey.ModelUnavailable
      // 枚举里没有 ModelNotFound 成员，引擎的 `Unknown model:` 走的是 ERROR_RULES 里
      // 那条字面量规则（src/common/coworkErrorClassify.ts），这里跟着用字面量。
      || formatFailureKey === 'coworkErrorModelNotFound'
      || formatFailureKey === CoworkErrorI18nKey.ModelAccessDenied)
    && MANAGED_PACKAGE_MODEL_REJECTION_RE.test(normalized)
  ) {
    // 两条证据任一命中即可：service 清单为空（状态型，见 quotaExhaustionEvidence）
    // 或 proxy 拦到过 403 额度不足（瞬时型，TTL 5 分钟）。前者覆盖「欠费后服务端
    // 直接不下发模型目录」，后者覆盖「目录还在、只是每次请求都被额度挡回来」。
    const recentQuotaError = peekRecentOpenClawTokenProxyQuotaError();
    if (recentQuotaError || peekQuotaExhaustionEvidence()) {
      // 企业配额那三种精确原因（成员周期额度 / 共享额度 / 企业额度过期）各有自己的
      // 文案，proxy 握着上游原文时优先用它 —— 与上面 LLM-request-failed 分支同一套。
      const enterpriseQuotaError = resolveEnterpriseQuotaError(
        recentQuotaError?.code,
        recentQuotaError?.message ?? '',
      );
      if (enterpriseQuotaError) {
        return buildResolvedRuntimeError(
          getEnterpriseQuotaErrorMessage(enterpriseQuotaError),
          enterpriseQuotaError,
        );
      }
      // 「够别的、不够这轮」时主线动作是换便宜模型，不是充值 —— 与下面
      // LLM-request-failed 分支同一句，同一份失败在两处出口不能说两句话。
      if (recentQuotaError?.preDeductionShortOfBalance) {
        return buildResolvedRuntimeErrorFromKey(CoworkErrorI18nKey.InsufficientBalanceForModelCost);
      }
      console.log(
        '[OpenClawRuntime] managed package model lookup failed while the account is '
        + 'quota-exhausted; classifying it as InsufficientBalance instead of ModelNotFound.',
      );
      return buildResolvedRuntimeErrorFromKey(CoworkErrorI18nKey.InsufficientBalance);
    }
  }
  // OpenClaw's generic "LLM request failed." template names no cause of its own,
  // so whatever the preserved metadata says must win over the raw text. Handle it
  // before the generic classifier below, whose catch-all LLM-request rule would
  // otherwise answer first and mask the metadata signal.
  if (isOpenClawGenericLlmRequestFailed(normalized)) {
    // ⚠️ 「凭证被本地冷却」必须在这里就返回，不能等到下面 2630 行用
    // metadataClassifiedKey —— 中间那条 auth 兜底（「引擎说是 auth 类错、
    // 又没有明确 token 失效的硬证据，就按余额不足说」）会先命中并 return，
    // 把冷却复述又变成「当前余额不足，请企业管理员充值后继续使用」
    // （2026-10-10 诊断包 c4de398a 就是这么落到用户眼前的）。
    //
    // 引擎把冷却标成 `failoverReason:"auth"` 或 `"billing"` 都可能，
    // `classifyOpenClawSafeRuntimeErrorMetadata` 已经按原文把这两种粗归类
    // 都改判成 ProviderCooldown，这里只管让它别被后面的分支截胡。
    // 同样只读不消费：冷却不是欠费，不能把 token proxy 的欠费证据带走。
    if (metadataClassifiedKey === CoworkErrorI18nKey.ProviderCooldown) {
      return buildResolvedRuntimeErrorFromKey(metadataClassifiedKey);
    }
    // 只取一次：欠费证据在这一整个分支里是共享的（原来三处各 consume 一次，
    // 前一处取走后两处必然拿到 null，本就只可能命中一条）。
    const recentQuotaError = consumeRecentOpenClawTokenProxyQuotaError();
    // 「余额够别的、只是不够这一轮」这一面由 proxy 在取证当场标好
    // （见 OpenClawTokenProxyQuotaError.preDeductionShortOfBalance）—— 引擎把上游
    // 403 原文洗成 `LLM request failed.` 之后，那两个金额只剩 proxy 手里这一份，
    // 而「换便宜模型」和「请管理员充值」两句文案全看它。同一份失败在本分支里有好几个
    // 出口（auth 粗归类 / 引擎已归类 / 只剩 proxy 证据），必须都说同一句，所以先在
    // 这里算好、各出口共用。
    //
    // ⚠️ 不要改成拿 `recentQuotaError.message` 现跑一遍 isPreDeductionShortOfBalanceError：
    // 可搜文本是 `message + code + 整段 payload` 拼出来的，`message` 可能被上游截断，
    // 下游再判会退化成「真没钱」。判定只认 proxy 存下来的那个布尔。
    const preDeductionKey = recentQuotaError?.preDeductionShortOfBalance
      ? CoworkErrorI18nKey.InsufficientBalanceForModelCost
      : null;
    const explicitTokenFailure = isExplicitTokenFailureMetadata(metadata);
    // 只有引擎**明确**说凭证失效（HTTP 401 / `auth_refresh` / `auth_invalid_token`）
    // 才请用户重新登录。单凭 `failoverReason:"auth"` 不足以判登录过期 —— 那是引擎
    // 自己也没拿准的粗归类，实证里它装的基本都是 403 欠费：
    //   2026-09-26 客户机、09-27 本机 17:53/17:56/18:01 三次、09-28 测试反馈，
    //   上游原文全是 `403 用户额度不足, 剩余额度: ¥0.000000`，引擎日志里
    //   `failover decision: ... reason=auth`，而发给 app 的 metadata 只剩
    //   `failoverReason:"auth"`（没有 httpCode、没有原文，见引擎
    //   embedded-agent-subscribe.handlers.lifecycle.ts 的 lifecycleErrorMetadata）。
    // 原先这里还留了一条「有欠费证据才翻案」的口子（`!recentQuotaError`），但那份证据
    // 是 token proxy 的全局单例、**取一次就清**，而同一份失败会被好几个出口各归类一次
    // （lifecycle 兜底 / chat error / chat.final 兜底 / cron 终态），谁先跑到谁把证据
    // 拿走 —— 于是同一次欠费，会话错误条说「登录状态已过期」、定时任务详情页说
    // 「当前余额不足」，用户看到两句互相矛盾的话（2026-09-28 测试反馈）。
    // 判据不该依赖「谁先消费」这种时序运气：真·登录过期有那三条硬证据兜着，
    // 剩下的模糊 auth 按实证归到余额不足。
    if (isLobsterAILoginExpiredMetadata(metadata) && explicitTokenFailure) {
      return buildResolvedRuntimeErrorFromKey(CoworkErrorI18nKey.LobsterAILoginExpired);
    }
    // 走到这里 = 引擎说这是 auth 类的错，但一条硬证据都没有：要么是按
    // `failoverReason:"auth"` 粗归类，要么是 httpCode 传上来了 403 被
    // `isLobsterAILoginExpiredMetadata` 排除掉。两种都按余额不足说 —— 上游 403 的
    // 具体原因在代理层握着的原文里（`recentQuotaError`），能取出企业配额的精确文案就用它。
    //
    // 2026-09-26 客户机实证：同一个 403「用户额度不足, 剩余额度: ¥0.000000」，
    // 手动会话拿到原文时文案是对的；cron run 拿到的是 `LLM request failed.` +
    // `failoverReason:"auth"` + `providerRuntimeFailureKind:"unclassified"` + **不带 httpCode**，
    // 于是走了上面那条 `failoverReason === 'auth'` 的兜底判成登录过期 —— 用户照着
    // 「请重新登录」去做永远修不好。（`isLobsterAILoginExpiredMetadata` 里那条
    // `httpCode === '403'` 排除也正因为 httpCode 没传上来而形同虚设。）
    // 引擎侧的正确归类（403 欠费应走 billing 而非 auth）另见问题文档。
    if (isLobsterAILoginExpiredMetadata(metadata)) {
      const enterpriseQuotaError = resolveEnterpriseQuotaError(
        metadata?.errorCode ?? metadata?.code ?? recentQuotaError?.code,
        recentQuotaError?.message ?? '',
      );
      if (enterpriseQuotaError) {
        return buildResolvedRuntimeError(
          getEnterpriseQuotaErrorMessage(enterpriseQuotaError),
          enterpriseQuotaError,
        );
      }
      // 引擎说是 auth 类错、又一条硬证据都没有 —— 现场就是上游 403，面别由 proxy 定。
      return buildResolvedRuntimeErrorFromKey(
        preDeductionKey ?? CoworkErrorI18nKey.InsufficientBalance,
      );
    }
    if (metadataClassifiedKey) {
      if (metadataClassifiedKey === CoworkErrorI18nKey.QuotaExhausted) {
        const enterpriseQuotaError = resolveEnterpriseQuotaError(
          metadata?.errorCode ?? metadata?.code ?? recentQuotaError?.code,
          recentQuotaError?.message ?? '',
        );
        if (enterpriseQuotaError) {
          return buildResolvedRuntimeError(
            getEnterpriseQuotaErrorMessage(enterpriseQuotaError),
            enterpriseQuotaError,
          );
        }
        // 同样是「余额不足」那一族：引擎只给出粗归类 QuotaExhausted，读不出
        // 「够别的、不够这轮」，面别照旧由 proxy 定。
        if (preDeductionKey) {
          return buildResolvedRuntimeErrorFromKey(preDeductionKey);
        }
      }
      return buildResolvedRuntimeErrorFromKey(metadataClassifiedKey);
    }
    if (recentQuotaError) {
      const enterpriseQuotaError = resolveEnterpriseQuotaError(
        recentQuotaError.code,
        recentQuotaError.message,
      );
      if (enterpriseQuotaError) {
        return buildResolvedRuntimeError(
          getEnterpriseQuotaErrorMessage(enterpriseQuotaError),
          enterpriseQuotaError,
        );
      }
      // 2026-10-13 客户机那条路的落点：cron 终态走的是本函数的**单参数**调用
      // （surfaceCronRunFailureMessage），没有 metadata 可归类，到这里时只剩
      // `LLM request failed.` + proxy 的证据。原先不管面别一律说「请充值」，
      // 于是同一任务的相邻两轮，拿到原文的那轮自动换了便宜模型并跑通，这一轮
      // 直接失败 —— 用户看到的就是「同样的余额不足，两句话」。
      return buildResolvedRuntimeErrorFromKey(preDeductionKey ?? CoworkErrorI18nKey.QuotaExhausted);
    }
    // Nothing classified it (the offline case: the engine only knows the request
    // died). Fall back to localized copy instead of leaking the English template;
    // the raw text stays in the technical-details disclosure.
    return buildResolvedRuntimeErrorFromKey(CoworkErrorI18nKey.ModelRequestFailed);
  }

  // ⚠️ 这几类必须**无条件**采纳，不能只在引擎给通用模板时才采纳（2026-10-22 上游 504 现场）。
  //
  // 上面那个 if 块（isOpenClawGenericLlmRequestFailed）的门槛本意是对的 —— 引擎自己说了
  // 原因时，让它的文案说话，别拿 metadata 去盖。但它有个盲区：引擎对上游 504 吐的**不是**
  // `LLM request failed.` 这个通用模板，而是它自己合成的一句英文（`The provider returned an
  // HTML error page instead of an API response. This usually means a CDN or gateway (e.g.
  // Cloudflare) blocked the request.`）。于是整份 metadata（含 `stopReason:"timeout"`）被
  // 整段跳过，文本分类又认不出这句英文，最后落到 ModelRequestFailed「模型请求失败…展开技术
  // 详情看看具体原因」—— 把判断推回给用户，而真正的两条出路（等一下 / 换个模型）一个字都
  // 没说。现场：诊断包 ac62432f，会话 ac62432f-8325-44c7-89b5-ccd354c79303。
  //
  // ⚠️ 位置必须在这一层（块**外**）：这条一度写在上面那个块的中间，看着像「块尾」，实际
  // 那儿只闭合了内层 `if (metadataClassifiedKey)`，整个块要到 ModelRequestFailed 兜底才
  // 结束 —— 于是这口永远不执行（2026-10-22 两条回归用例当场抓出）。
  //
  // 白名单只放「用户点名要特殊处理」的三类里、**引擎会在结构化字段里直接点名**的那些：
  //   - ModelResponseTimeout —— 超时（failoverReason / stopReason / failureKind = timeout）
  //   - NetworkError —— 突然断开（failureKind = dns / proxy，见上面那张 failureKind 表）
  // 安全政策断开（ContentFiltered）**故意不在**这张白名单里：它的判据不是 metadata 字段，
  // 而是 token proxy 握着的上游原文（输入侧见 3114、输出侧见 3123 两条翻案），那两条已有
  // 覆盖。放宽到这里会把它从「只认 60s 内新鲜证据」变成「任何失败都去查一遍 proxy 证据」，
  // 误报面会跟着铺开 —— 而审核误报是会把用户正常内容说成违规的，代价比漏报大。
  //
  // 不放宽成「metadata 一律优先」：这几类是引擎在**结构化字段里点名**的原因，可信度高于
  // 它自己合成的那句英文模板；别的 key 仍照旧「引擎说了原因就以引擎为准」，免得这条口变成
  // metadata 全面压过引擎文案的通道。判据本身与上面 classifyOpenClawSafeRuntimeErrorMetadata
  // 完全同源，这里只是把它的结论从「仅通用模板」提升为「无条件」。
  if (
    metadataClassifiedKey === CoworkErrorI18nKey.ModelResponseTimeout
    || metadataClassifiedKey === CoworkErrorI18nKey.NetworkError
  ) {
    return buildResolvedRuntimeErrorFromKey(metadataClassifiedKey);
  }

  const classifiedKey = classifyErrorKey(normalized);

  if (classifiedKey) {
    if (
      isLobsterAILoginExpiredMetadata(metadata)
      && (
        classifiedKey === CoworkErrorI18nKey.AuthInvalid
        || classifiedKey === CoworkErrorI18nKey.OAuthInvalid
      )
    ) {
      return buildResolvedRuntimeErrorFromKey(CoworkErrorI18nKey.LobsterAILoginExpired);
    }
    if (classifiedKey === CoworkErrorI18nKey.QuotaExhausted) {
      const recentQuotaError = consumeRecentOpenClawTokenProxyQuotaError();
      const enterpriseQuotaError = resolveEnterpriseQuotaError(
        metadata?.errorCode ?? metadata?.code ?? recentQuotaError?.code,
        `${normalized} ${recentQuotaError?.message ?? ''}`,
      );
      if (enterpriseQuotaError) {
        return buildResolvedRuntimeError(
          getEnterpriseQuotaErrorMessage(enterpriseQuotaError),
          enterpriseQuotaError,
        );
      }
    }
    return buildResolvedRuntimeErrorFromKey(classifiedKey);
  }

  // Last line of defence: engine copy that already reads as Chinese (its own
  // friendly messages) passes through untouched, but any remaining English
  // template we have no rule for becomes localized copy rather than leaking
  // upstream wording to the user. The original stays in the technical detail.
  if (!looksLikeLocalizedErrorCopy(normalized)) {
    return buildResolvedRuntimeErrorFromKey(CoworkErrorI18nKey.ModelRequestFailed);
  }

  return buildResolvedRuntimeError(normalized);
}

export type OpenClawRuntimeErrorDetailOptions = {
  /** Turn model reference ("providerId/modelId") used when gateway metadata lacks provider/model. */
  fallbackModelRef?: string;
  /** Classifies an OpenClaw provider id back to its LobsterAI Settings entry. */
  resolveModelSource?: (openclawProviderId: string) => OpenClawProviderModelSource | undefined;
};

const splitModelRef = (modelRef: string | undefined): { provider?: string; model?: string } => {
  const trimmed = modelRef?.trim();
  if (!trimmed) return {};
  const slashIndex = trimmed.indexOf('/');
  if (slashIndex <= 0) return { model: trimmed };
  return {
    provider: trimmed.slice(0, slashIndex),
    model: trimmed.slice(slashIndex + 1) || undefined,
  };
};

/**
 * Preserves the redacted technical detail of a runtime error next to the
 * normalized display copy, so the UI can offer a "technical details"
 * disclosure. Returns undefined when there is nothing beyond the display copy.
 */
export function buildOpenClawRuntimeErrorDetail(
  rawErrorMessage: string,
  displayMessage: string,
  metadata?: OpenClawSafeRuntimeErrorMetadata,
  options?: OpenClawRuntimeErrorDetailOptions,
): CoworkErrorDetail | undefined {
  const fallbackRef = splitModelRef(options?.fallbackModelRef);
  const provider = metadata?.provider?.trim() || fallbackRef.provider;
  const model = metadata?.model?.trim() || fallbackRef.model;
  const sourceInfo = provider ? options?.resolveModelSource?.(provider) : undefined;
  return buildCoworkErrorDetail({
    rawErrorMessage,
    displayMessage,
    metadata: { ...metadata, provider, model },
    modelSource: sourceInfo?.source,
    providerDisplayName: sourceInfo?.providerDisplayName,
  });
}

/**
 * 这条落库文案对应哪个 `CoworkErrorI18nKey`。
 *
 * 为什么必须把 key 一起落进 metadata（2026-10-12 客户机实证，会话 e3f78708
 * 17:01 那轮定时任务）：渲染侧判断「错误条弹不弹」靠 hasNamedCause，而它一直
 * 拿**文案**做比对 —— 本进程（src/main/i18n.ts）与渲染侧
 * （src/renderer/services/i18n.ts）各持一份 coworkError* 文案表，两张表之间
 * **没有任何同步机制**，措辞一旦分叉，比对就永远为假，错误条一次都不弹，
 * 用户只看到任务卡住（日志留痕「错误条未弹（引擎未给出可识别原因）」）。
 * 实测已漂移 4 处（ModelNotFound / CouldNotProcessPdf / GatewayDisconnected /
 * InputTooLong，全是「主进程写简称、渲染侧写全句」），另有 9 个 key 渲染侧表里
 * 也没有 —— `t()` 对缺失 key 原样返回 key 字面量（这 9 条 2026-10-12 已连同枚举
 * 一起补齐，见 src/renderer/services/i18n.ts 里 coworkErrorAgentMissing 那段注释）。
 * 文案这一层靠不住，机器判据才靠得住。
 *
 * 反查用的是**本进程自己的 t()** —— 与落库时生成 message 的是同一张表，
 * 所以必然自洽，不会出现「写出去了自己却认不出」。渲染侧只认 key、
 * 不认文案，从此不受两边措辞分叉的影响。
 *
 * ⚠️ 候选集合是 `CoworkErrorI18nKey` 枚举，而 2026-10-12 之前它只有 34 个成员、
 * 本表却有 57 个 coworkError* 条目：漏在枚举外的那些（ModelNotFound、OutputLimit*、
 * AgentMissing…）**永远反查不到**，metadata 里就不写 errorKey，渲染侧照样退回那条
 * 靠不住的文案比对 —— 等于这个补丁当年只对枚举里那 34 条生效。枚举已于同日补全至
 * 60 个成员，覆盖本表全部判词（见 common/coworkErrorClassify.ts 尾部的说明）。
 *
 * ⚠️ 2026-10-13 起这只是**兜底**：知道自己是哪个 key 的出口一律走
 * `buildResolvedRuntimeErrorFromKey`，把 key 直接带下去交落库（见
 * buildRuntimeErrorMetadata），只有自由文案（引擎的中文友好文案、内联构造的字符串）
 * 才落到这里。原因是这个反查拿**译文比对**做，而多条 key 可以共用同一句译文 ——
 * `1f1ce103a` 把 QuotaExhausted / FreeQuotaExhausted / InsufficientBalance 三族
 * 统一成「当前余额不足，请企业管理员充值后继续使用」之后，这三族无论真实是哪个，
 * 反查都只会挑到枚举里排最前的 QuotaExhausted。**猜出来的 key 会骗渲染侧**，
 * 而渲染侧已经改成只认 key（不再比文案）了。
 *
 * 反查不到（message 不是任何 coworkError* 的译文，比如内联构造的那些）时
 * 返回 null，metadata 里就不写这个字段 —— 渲染侧退回原来的文案比对。
 * 历史消息同样没有这个字段，走的也是那条老路。
 */
const resolveCoworkErrorKeyFromCopy = (message: string): string | null => {
  const trimmed = message.trim();
  if (!trimmed) return null;
  for (const key of Object.values(CoworkErrorI18nKey)) {
    if (t(key) === trimmed) return key;
  }
  return null;
};

export const buildRuntimeErrorMetadata = (
  resolvedError: ResolvedOpenClawRuntimeError & { errorDetail?: CoworkErrorDetail },
): CoworkMessageMetadata => {
  // 文案与 key 一起落库：文案给用户看，key 给渲染侧判定用（见上面那段）。
  //
  // 出口自己带下来的 key 优先 —— 那是**算出来的**，反推是**猜出来的**。
  // 只有自由文案（引擎的中文友好文案、内联构造的字符串）没有 key，才回落反推。
  const errorKey = resolvedError.errorKey
    ?? resolveCoworkErrorKeyFromCopy(resolvedError.message);
  return {
    error: resolvedError.message,
    ...(errorKey ? { errorKey } : {}),
    ...(resolvedError.errorDetail ? { errorDetail: resolvedError.errorDetail } : {}),
    ...(resolvedError.enterpriseQuotaError
      ? {
        [EnterpriseQuotaMessageMetadataKey.ErrorCode]: resolvedError.enterpriseQuotaError.code,
        [EnterpriseQuotaMessageMetadataKey.Reason]: resolvedError.enterpriseQuotaError.reason,
      }
      : {}),
  };
};

const extractTextBlocksAndSignals = (
  message: unknown,
): { textBlocks: string[]; thinkingText: string; sawNonTextContentBlocks: boolean } => {
  if (!isRecord(message)) {
    return {
      textBlocks: [],
      thinkingText: '',
      sawNonTextContentBlocks: false,
    };
  }

  const content = message.content;
  if (typeof content === 'string') {
    const text = content.trim();
    return {
      textBlocks: text ? [text] : [],
      thinkingText: '',
      sawNonTextContentBlocks: false,
    };
  }
  if (!Array.isArray(content)) {
    return {
      textBlocks: [],
      thinkingText: '',
      sawNonTextContentBlocks: false,
    };
  }

  const textBlocks: string[] = [];
  const thinkingParts: string[] = [];
  let sawNonTextContentBlocks = false;
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      const text = block.text.trim();
      if (text) {
        textBlocks.push(text);
      }
      continue;
    }
    if (block.type === 'thinking' && typeof block.thinking === 'string') {
      const thinkingText = block.thinking.trim();
      if (thinkingText) {
        thinkingParts.push(thinkingText);
      }
      continue;
    }
    if (typeof block.type === 'string') {
      sawNonTextContentBlocks = true;
    }
  }

  return {
    textBlocks,
    thinkingText: thinkingParts.join('\n\n'),
    sawNonTextContentBlocks,
  };
};

/**
 * Extract file paths from assistant "message" tool calls in chat.history.
 * Only scans messages after the last user message (current turn).
 * The model sends files to Telegram using: toolCall { name: "message", arguments: { action: "send", filePath: "..." } }
 */
const extractSentFilePathsFromHistory = (messages: unknown[]): string[] => {
  // Find the last user message index to scope to current turn only
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (isRecord(msg) && (msg as Record<string, unknown>).role === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  const filePaths: string[] = [];
  const seen = new Set<string>();
  const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  for (let i = startIdx; i < messages.length; i++) {
    const msg = messages[i];
    if (!isRecord(msg)) continue;
    const role = typeof msg.role === 'string' ? msg.role.trim().toLowerCase() : '';
    if (role !== 'assistant') continue;
    if (!Array.isArray(msg.content)) continue;
    for (const block of msg.content as Array<Record<string, unknown>>) {
      if (!isRecord(block)) continue;
      if (block.type !== 'toolCall' || block.name !== 'message') continue;
      const args = block.arguments;
      if (!isRecord(args)) continue;
      const filePath = typeof args.filePath === 'string' ? args.filePath.trim() : '';
      if (filePath && !seen.has(filePath)) {
        seen.add(filePath);
        filePaths.push(filePath);
      }
    }
  }
  return filePaths;
};

/**
 * 这一窗 history 里有没有 assistant 消息被引擎降级成了占位符。
 *
 * 对「逐条/整段对账」的链路（syncCronRunHistory、reconcileWithHistory）来说，
 * 降级不是「少一条正文」这么简单：权威条目少一条会让本地与权威的对齐整体错位，
 * 进而触发 full replace，把本地**已正确落库**的正文连同相邻条目一起抹掉。
 * 命中时整趟对账就该放弃 —— history 不可信，宁可不写也不能写坏。
 */
const historyHasDegradedAssistant = (messages: unknown[]): boolean => {
  for (const msg of messages) {
    if (!isRecord(msg)) continue;
    const role = typeof msg.role === 'string' ? msg.role.trim().toLowerCase() : '';
    if (role !== 'assistant') continue;
    if (isGatewayMessageDegraded(msg)) {
      return true;
    }
  }
  return false;
};

/**
 * 本轮（最后一条 user 之后）里有没有 assistant 消息被引擎降级成了占位符。
 *
 * 引擎 chat.history 对单条 UTF-8 > 128KB 的消息整条换成
 * `[chat.history omitted: message too large]`（见 openclawHistory 的
 * CHAT_HISTORY_DEGRADED_SENTINELS）。命中意味着**这一轮的历史正文不完整**：
 * 无论把它读成空串还是退回到别的段，拿去覆盖已落库的正文都是往坏的方向走。
 */
const currentTurnHasDegradedAssistant = (messages: unknown[]): boolean => {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (isRecord(msg) && (msg as Record<string, unknown>).role === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  for (let i = startIdx; i < messages.length; i++) {
    const msg = messages[i];
    if (!isRecord(msg)) continue;
    const role = typeof msg.role === 'string' ? msg.role.trim().toLowerCase() : '';
    if (role !== 'assistant') continue;
    if (isGatewayMessageDegraded(msg)) {
      return true;
    }
  }
  return false;
};

/**
 * Extract and concatenate all assistant text from the current turn in chat.history.
 * The current turn starts after the last user message.
 */
const extractCurrentTurnAssistantText = (messages: unknown[]): string => {
  // Find the last user message index (turn boundary)
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (isRecord(msg) && (msg as Record<string, unknown>).role === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  const textParts: string[] = [];
  for (let i = startIdx; i < messages.length; i++) {
    const msg = messages[i];
    if (!isRecord(msg)) continue;
    const role = typeof msg.role === 'string' ? msg.role.trim().toLowerCase() : '';
    if (role !== 'assistant') continue;
    let text = extractMessageText(msg).trim();
    text = stripTrailingSilentReplyToken(text);
    if (text && !shouldSuppressHeartbeatText('assistant', text)) {
      textParts.push(text);
    }
  }
  return textParts.join('\n\n');
};

/**
 * Extract the text of the LAST assistant message in the current turn from chat.history.
 * Unlike extractCurrentTurnAssistantText (which concatenates ALL assistant segments),
 * this returns only the final segment — suitable for replacing the last assistant message
 * in managed sessions without relying on committedAssistantText for prefix slicing.
 */
const extractLastAssistantSegmentInTurn = (messages: unknown[]): string => {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (isRecord(msg) && (msg as Record<string, unknown>).role === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  // 最后一条 assistant 被引擎降级成占位符时，extractMessageText 会把它读成空串，
  // 于是下面的循环会顺着退回更早的段，拿中间某个工具轮的话冒充本轮正文 —— 那一样
  // 会把已经正确落库的完整正文覆盖掉。这里挡一道，作为本函数自身语义的兜底
  // （syncFinalAssistantWithHistory 那边另有一道闸：canonicalText 见降级即置空，
  // 会在调用本函数之前就 return）。
  let lastAssistantIdx = -1;
  for (let i = startIdx; i < messages.length; i++) {
    const msg = messages[i];
    if (!isRecord(msg)) continue;
    const role = typeof msg.role === 'string' ? msg.role.trim().toLowerCase() : '';
    if (role === 'assistant') {
      lastAssistantIdx = i;
    }
  }
  if (lastAssistantIdx >= 0 && isGatewayMessageDegraded(messages[lastAssistantIdx])) {
    return '';
  }

  let lastAssistantText = '';
  for (let i = startIdx; i < messages.length; i++) {
    const msg = messages[i];
    if (!isRecord(msg)) continue;
    const role = typeof msg.role === 'string' ? msg.role.trim().toLowerCase() : '';
    if (role !== 'assistant') continue;
    let text = extractMessageText(msg).trim();
    text = stripTrailingSilentReplyToken(text);
    if (text && !shouldSuppressHeartbeatText('assistant', text)) {
      lastAssistantText = text;
    }
  }
  return lastAssistantText;
};

/**
 * 当前轮最后一条 assistant 消息在引擎侧的真实时刻（毫秒），取不到返回 undefined。
 * 渠道会话（尤其定时任务）的正文是跑完以后从 chat.history 补回来的，落库时不带上
 * 这个值就只能盖成「同步那一刻」，界面上把跑了几秒的一轮显示成「已完成 · 0s」。
 */
const extractLastAssistantTimestampInTurn = (messages: unknown[]): number | undefined => {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (isRecord(msg) && (msg as Record<string, unknown>).role === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  const entries = extractGatewayHistoryEntries(messages.slice(startIdx));
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i].role === 'assistant' && typeof entries[i].timestamp === 'number') {
      return entries[i].timestamp;
    }
  }
  return undefined;
};

const inspectCurrentTurnToolWork = (
  messages: unknown[],
): { hasToolWork: boolean; toolResultChars: number } => {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (isRecord(msg) && msg.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  let hasToolWork = false;
  let toolResultChars = 0;
  for (let i = startIdx; i < messages.length; i++) {
    const msg = messages[i];
    if (!isRecord(msg)) continue;
    const role = typeof msg.role === 'string' ? msg.role.trim() : '';
    if (role === OpenClawHistoryRole.Tool || role === OpenClawHistoryRole.ToolResult) {
      hasToolWork = true;
      toolResultChars += extractMessageText(msg).length;
      continue;
    }
    if (role !== 'assistant' || !Array.isArray(msg.content)) continue;
    if ((msg.content as unknown[]).some((block) => isRecord(block) && block.type === 'toolCall')) {
      hasToolWork = true;
    }
  }

  return { hasToolWork, toolResultChars };
};

const isDroppedBoundaryTextBlockSubset = (streamedTextBlocks: string[], finalTextBlocks: string[]): boolean => {
  if (finalTextBlocks.length === 0 || finalTextBlocks.length >= streamedTextBlocks.length) {
    return false;
  }
  if (finalTextBlocks.every((block, index) => streamedTextBlocks[index] === block)) {
    return true;
  }
  const suffixStart = streamedTextBlocks.length - finalTextBlocks.length;
  return finalTextBlocks.every((block, index) => streamedTextBlocks[suffixStart + index] === block);
};

const extractToolText = (payload: unknown): string => {
  if (typeof payload === 'string') {
    return payload;
  }

  if (Array.isArray(payload)) {
    const lines = payload
      .map((item) => extractToolText(item).trim())
      .filter(Boolean);
    if (lines.length > 0) {
      return lines.join('\n');
    }
  }

  if (!isRecord(payload)) {
    if (payload === undefined || payload === null) return '';
    try {
      return JSON.stringify(payload, null, 2);
    } catch {
      return String(payload);
    }
  }

  if (typeof payload.text === 'string' && payload.text.trim()) {
    return payload.text;
  }
  if (typeof payload.output === 'string' && payload.output.trim()) {
    return payload.output;
  }
  if (typeof payload.stdout === 'string' || typeof payload.stderr === 'string') {
    const chunks = [
      typeof payload.stdout === 'string' ? payload.stdout : '',
      typeof payload.stderr === 'string' ? payload.stderr : '',
    ].filter(Boolean);
    if (chunks.length > 0) {
      return chunks.join('\n');
    }
  }

  const content = payload.content;
  if (typeof content === 'string' && content.trim()) {
    return content;
  }
  if (Array.isArray(content)) {
    const chunks: string[] = [];
    for (const item of content) {
      if (typeof item === 'string' && item.trim()) {
        chunks.push(item);
        continue;
      }
      if (!isRecord(item)) continue;
      if (typeof item.text === 'string' && item.text.trim()) {
        chunks.push(item.text);
        continue;
      }
      if (typeof item.content === 'string' && item.content.trim()) {
        chunks.push(item.content);
      }
    }
    if (chunks.length > 0) {
      return chunks.join('\n');
    }
  }

  try {
    return JSON.stringify(payload, null, 2);
  } catch {
    return String(payload);
  }
};

const isContextMaintenanceToolEvent = (data: Record<string, unknown>): boolean => {
  const toolName = typeof data.name === 'string' ? data.name.trim().toLowerCase() : '';
  if (toolName !== 'read' && toolName !== 'write') {
    return false;
  }
  const args = isRecord(data.args) ? data.args : null;
  const toolPath = typeof args?.path === 'string' ? args.path : '';
  return /(?:^|\/)memory\/\d{4}-\d{2}-\d{2}\.md$/.test(toolPath);
};

const messageHasContextMaintenanceToolCall = (message: unknown): boolean => {
  if (!isRecord(message) || !Array.isArray(message.content)) return false;
  return message.content.some((block) => (
    isRecord(block)
    && block.type === 'toolCall'
    && isContextMaintenanceToolEvent({
      name: block.name,
      args: isRecord(block.arguments) ? block.arguments : undefined,
    })
  ));
};

const historyTailLooksLikeContextMaintenance = (historyMessages: unknown[]): boolean => {
  let sawMaintenanceAssistant = false;
  for (let i = historyMessages.length - 1; i >= 0; i--) {
    const message = historyMessages[i];
    if (!isRecord(message)) continue;
    const role = typeof message.role === 'string' ? message.role : '';
    if (role === 'assistant') {
      const text = extractGatewayMessageText(message).trim();
      sawMaintenanceAssistant = sawMaintenanceAssistant
        || messageHasContextMaintenanceToolCall(message)
        || isSilentReplyText(text);
      continue;
    }
    if (role === 'toolResult') {
      continue;
    }
    if (role === 'user') {
      return sawMaintenanceAssistant && isPreCompactionMemoryFlushPromptText(extractGatewayMessageText(message));
    }
    if (role === 'system') {
      continue;
    }
    return false;
  }
  return false;
};

const extractToolDetails = (payload: unknown): Record<string, unknown> | undefined => {
  if (!isRecord(payload)) return undefined;
  return isRecord(payload.details) ? payload.details : undefined;
};

const readMediaPollCount = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined
);

const getMediaStatusToolArgs = (
  toolName: string,
  args: unknown,
): { taskId: string; mediaType: 'image' | 'video' } | null => {
  if (toolName !== MediaGenerationTool.Image && toolName !== MediaGenerationTool.Video) {
    return null;
  }
  if (!isRecord(args) || args.action !== MediaGenerationToolAction.Status) {
    return null;
  }
  const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : '';
  if (!taskId) return null;
  return {
    taskId,
    mediaType: toolName === MediaGenerationTool.Video ? 'video' : 'image',
  };
};

const extractMediaStatusFromText = (text: string): string | undefined => {
  const match = text.match(/^Status:\s*(\S+)/m);
  return match?.[1];
};

const extractMediaTaskIdFromText = (text: string): string | undefined => {
  const match = text.match(/^Task ID:\s*(\S+)/m);
  return match?.[1];
};

const resolveMediaStatusToolDetails = (
  turn: ActiveTurn,
  toolCallId: string,
  toolName: string,
  args: unknown,
  payload: unknown,
  phase: 'update' | 'result',
  text: string,
): Record<string, unknown> | undefined => {
  const details = extractToolDetails(payload);
  const mediaArgs = getMediaStatusToolArgs(toolName, args);
  if (!mediaArgs) return details;

  const existingPollCount = turn.mediaStatusPollCountByToolCallId.get(toolCallId) ?? 0;
  const existingTaskPollCount = turn.mediaStatusPollCountByTaskId.get(mediaArgs.taskId) ?? 0;
  const detailPollCount = readMediaPollCount(details?.pollCount);
  let basePollCount = turn.mediaStatusPollBaseByToolCallId.get(toolCallId);
  if (basePollCount == null) {
    basePollCount = detailPollCount != null && detailPollCount > existingTaskPollCount
      ? 0
      : existingTaskPollCount;
    turn.mediaStatusPollBaseByToolCallId.set(toolCallId, basePollCount);
  }
  const nextPollCount = phase === 'update'
    ? (detailPollCount != null
      ? basePollCount + detailPollCount
      : Math.max(existingPollCount, existingTaskPollCount) + 1)
    : (detailPollCount != null
      ? basePollCount + detailPollCount
      : (Math.max(existingPollCount, existingTaskPollCount) || undefined));

  let resolvedPollCount = nextPollCount;
  if (nextPollCount != null) {
    const mergedPollCount = Math.max(existingPollCount, existingTaskPollCount, nextPollCount);
    resolvedPollCount = mergedPollCount;
    turn.mediaStatusPollCountByToolCallId.set(
      toolCallId,
      mergedPollCount,
    );
    turn.mediaStatusPollCountByTaskId.set(mediaArgs.taskId, mergedPollCount);
  }

  const status = typeof details?.status === 'string'
    ? details.status
    : extractMediaStatusFromText(text);
  const textTaskId = extractMediaTaskIdFromText(text);
  const upstreamTaskId = typeof details?.upstreamTaskId === 'string'
    ? details.upstreamTaskId
    : textTaskId;
  const nextDetails = {
    ...(details ?? {}),
  };
  delete nextDetails.pollCount;

  return {
    ...nextDetails,
    taskId: typeof details?.taskId === 'string' ? details.taskId : mediaArgs.taskId,
    ...(upstreamTaskId ? { upstreamTaskId } : {}),
    ...(status ? { status } : {}),
    ...(resolvedPollCount != null && resolvedPollCount > 1 ? { pollCount: resolvedPollCount } : {}),
    isMediaStatusPolling: true,
    mediaType: mediaArgs.mediaType,
  };
};

const toToolInputRecord = (value: unknown): Record<string, unknown> => {
  if (isRecord(value)) {
    return value;
  }
  if (value === undefined || value === null) {
    return {};
  }
  return { value };
};

const MediaReferenceTypeLabel = {
  Image: 'image',
  Video: 'video',
  Audio: 'audio',
} as const;

const sanitizeMediaReferenceText = (value: string, maxLength = 200): string => (
  value.replace(/[\r\n]+/g, ' ').trim().slice(0, maxLength)
);

const buildMediaReferencePromptSection = (mediaReferences?: CoworkMediaAttachmentRef[]): string => {
  const refs = mediaReferences?.filter(ref => ref.token.trim()) ?? [];
  if (refs.length === 0) return '';

  const lines = [
    '[LobsterAI media reference mapping]',
    'The current user request contains explicit @ media tokens. Treat these mappings as authoritative and do not guess which uploaded attachment a token means.',
    'When calling lobsterai_image_generate or lobsterai_video_generate, pass mapped file paths or URLs as tool arguments. Do not pass @ media tokens as image, images, firstFrame, lastFrame, referenceImages, media.url, video, or videos values.',
    'For lobsterai_image_generate, prefer image with the mapped path for one referenced image and images for multiple referenced images.',
  ];

  for (const ref of refs) {
    if (ref.imageEdit) {
      lines.push('This image has a user-prepared image editing request. Call lobsterai_image_generate once with action=generate. LobsterAI will supply the immutable original, selected regions and any guide/mask, and will save a new version. Do not edit it with scripts or other image tools. Include any additional user instructions in the prompt.');
      const maskContext = imageEditMaskContext(ref.imageEdit);
      if (maskContext) lines.push(maskContext);
    }
    if (ref.imageEdit?.regions.length) lines.push(`${ref.token}: ${imageEditRegionPrompt(ref.imageEdit)}`);
    const mediaType = ref.mediaType === MediaReferenceTypeLabel.Image
      ? MediaReferenceTypeLabel.Image
      : ref.mediaType === MediaReferenceTypeLabel.Video
        ? MediaReferenceTypeLabel.Video
        : MediaReferenceTypeLabel.Audio;
    const locations = [
      ref.localPath ? `localPath "${sanitizeMediaReferenceText(ref.localPath, 32768)}"` : '',
      ref.remoteUrl ? `remoteUrl "${sanitizeMediaReferenceText(ref.remoteUrl, 32768)}"` : '',
      !ref.localPath && !ref.remoteUrl && ref.dataUrl ? 'dataUrl fallback available through LobsterAI host' : '',
    ].filter(Boolean);
    const locationText = locations.length > 0 ? `, ${locations.join(', ')}` : '';
    lines.push(`- ${ref.token}: ${mediaType} attachment #${ref.index}, file "${sanitizeMediaReferenceText(ref.fileName)}", MIME ${sanitizeMediaReferenceText(ref.mimeType)}${locationText}.`);
  }

  return lines.join('\n');
};

const mergeStreamingText = (
  previousText: string,
  incomingText: string,
  mode: TextStreamMode,
): { text: string; mode: TextStreamMode } => {
  if (!incomingText) {
    return { text: previousText, mode };
  }
  if (!previousText) {
    return { text: incomingText, mode };
  }
  if (incomingText === previousText) {
    return { text: previousText, mode };
  }

  let result: { text: string; mode: TextStreamMode };
  let branch = '';

  if (mode === 'snapshot') {
    if (previousText.startsWith(incomingText) && incomingText.length < previousText.length) {
      result = { text: previousText, mode };
      branch = 'snapshot:keep-previous';
    } else {
      result = { text: incomingText, mode };
      branch = 'snapshot:take-incoming';
    }
  } else if (mode === 'delta') {
    if (incomingText.startsWith(previousText)) {
      result = { text: incomingText, mode: 'snapshot' };
      branch = 'delta:upgrade-to-snapshot';
    } else {
      result = { text: previousText + incomingText, mode: 'delta' };
      branch = 'delta:append';
    }
  } else if (incomingText.startsWith(previousText)) {
    result = { text: incomingText, mode: 'snapshot' };
    branch = 'unknown:detect-snapshot';
  } else if (previousText.startsWith(incomingText)) {
    result = { text: previousText, mode: 'snapshot' };
    branch = 'unknown:keep-previous-snapshot';
  } else if (incomingText.includes(previousText) && incomingText.length > previousText.length) {
    result = { text: incomingText, mode: 'snapshot' };
    branch = 'unknown:includes-snapshot';
  } else {
    // Overlap detection removed: coincidental suffix-prefix matches (e.g. "...p" + "ptx")
    // would incorrectly strip characters. Once snapshot detection above has failed,
    // treat the incoming text as a pure delta append.
    result = { text: previousText + incomingText, mode: 'delta' };
    branch = 'unknown:fallback-delta';
  }

  // Diagnostic: detect character loss during merge
  if (previousText.length > 0 && result.text.length < previousText.length && result.text.length > 0) {
    console.warn(
      '[mergeStreamingText:charLoss]',
      `branch=${branch}`,
      `mode=${mode}`,
      `prevLen=${previousText.length}`,
      `inLen=${incomingText.length}`,
      `outLen=${result.text.length}`,
      `prev="${previousText.slice(-80)}"`,
      `in="${incomingText.slice(0, 80)}"`,
      `out="${result.text.slice(-80)}"`,
    );
  }

  return result;
};

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

const waitWithTimeout = async (promise: Promise<void>, timeoutMs: number): Promise<void> => {
  let timeoutId: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<void>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`OpenClaw gateway client connect timeout after ${timeoutMs}ms.`));
    }, timeoutMs);
  });
  try {
    await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
};

// 超时即按 Unknown 降级（advisory 检查不阻断起跑）。stat/readFile 只读，慢的那
// 一次落在后台自行完成即可。见 assertTranscriptSafeForRun 注释。
const inspectOpenClawTranscriptSafetyWithTimeout = async (
  input: InspectOpenClawTranscriptSafetyInput,
  timeoutMs: number,
): Promise<OpenClawTranscriptSafetyInspection> => {
  let timeoutId: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<OpenClawTranscriptSafetyInspection>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`transcript safety inspection timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([inspectOpenClawTranscriptSafety(input), timeoutPromise]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
};

const formatTimingDuration = (startedAtMs?: number, endedAtMs?: number): string => {
  if (!startedAtMs || !endedAtMs) {
    return 'n/a';
  }
  return `${endedAtMs - startedAtMs}ms`;
};

const formatTimingOffset = (baseStartedAtMs: number, endedAtMs?: number): string => {
  if (!endedAtMs) {
    return 'n/a';
  }
  return `${endedAtMs - baseStartedAtMs}ms`;
};

export class OpenClawRuntimeAdapter extends EventEmitter implements CoworkRuntime {
  private readonly store: CoworkStore;
  private readonly engineManager: OpenClawEngineManager;
  private readonly options: OpenClawRuntimeAdapterOptions;
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly pendingGoalContinuations = new Map<string, PendingGoalContinuation>();
  private readonly sessionIdBySessionKey = new Map<string, string>();
  /** Stable cron job key → latest real gateway session key. One entry per job
   * keeps routing correct without retaining every historical run id. */
  private readonly latestCronSessionKeyByCacheKey = new Map<string, string>();
  private readonly sessionIdByRunId = new Map<string, string>();
  private readonly pendingAgentEventsByRunId = new Map<string, AgentEventPayload[]>();
  private readonly lastChatSeqByRunId = new Map<string, number>();
  private readonly lastAgentSeqByRunId = new Map<string, number>();
  // Tracks runIds that have received a lifecycle phase=error, so gateway retries
  // (which reuse the same runId) don't re-create an ActiveTurn and surface duplicate errors.
  private readonly terminatedRunIds = new Set<string>();
  /**
   * Recently completed/aborted/errored runIds are kept briefly so late gateway
   * events cannot re-create a ghost turn or attach to the next user turn.
   */
  private readonly recentlyClosedRunIds = new Map<string, RecentlyClosedRunInfo>();
  private readonly pendingBtwRuns = new Map<string, PendingBtwRun>();
  private readonly pendingBtwRunBySessionId = new Map<string, PendingBtwRun>();
  private readonly terminalBtwRunIds = new Map<string, number>();
  private readonly pendingNativeQuestions = new Map<string, PendingNativeQuestion>();
  private readonly recoveredAskUserCalls = new Map<string, RecoveredAskUserCall>();
  private readonly pendingTurns = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void }
  >();
  private readonly confirmationModeBySession = new Map<string, 'modal' | 'text'>();
  private readonly bridgedSessions = new Set<string>();
  private readonly continuityFullBridgeCompactedAtBySession = new Map<string, number>();
  private readonly workspaceRehydrationBridgeCompactedAtBySession = new Map<string, number>();
  private readonly lastSystemPromptBySession = new Map<string, string>();
  private readonly sessionModelPatchStateBySession = new Map<string, SessionModelPatchState>();
  private readonly sessionModelPatchQueue = new Map<string, Promise<void>>();
  private readonly gatewayHistoryCountBySession = new Map<string, number>();
  // Keep one cursor per local cron conversation, even when its base alias advances.
  private readonly cronHistoryCursorBySession = new Map<string, { runHistoryKey: string; count: number }>();
  private readonly latestTurnTokenBySession = new Map<string, number>();

  /**
   * Sessions that were manually stopped by the user via stopSession().
   * Maps sessionId → timestamp of when stop was requested.
   * Used to suppress automatic ActiveTurn re-creation from late-arriving
   * OpenClaw Gateway events (e.g. POPO/Telegram channel events that arrive
   * after the user clicked Stop).  Entries expire after STOP_COOLDOWN_MS.
   */
  private readonly stoppedSessions = new Map<string, number>();
  /**
   * 会话级自动重发步数计数（0918 外层兜底起，2026-10-14 语义升级为**总步数**）。
   *
   * 运行时态，不落库 —— 进程重启清零（重启后不应盲目续跑失败轮）。累计制：一个
   * 会话从启动起最多 resolveTurnRecoveryMaxSteps() 次自动重发（**同模型重试与换
   * 模型各算一步**，这是防烧钱的天花板），不在恢复成功时清零（保守）。
   * 每模型各自 3 次的预算则挂在 turn 上（turnRetrySameModelAttempts）。
   */
  private readonly turnRecoveryStepCounters = new Map<string, number>();
  /**
   * 引擎可能在一个 run 已经发出 lifecycle `phase=error` 之后，用**同一个 runId**
   * 原地重跑（最近一例：mid-turn precheck 截断 tool result 后恢复同一个 run，
   * 引擎侧已在 embedded-agent-subscribe.handlers.lifecycle.ts 抑制该 error；
   * 更早的同类路径还有 compaction recovery / retry）。这类 error 不再是终态，
   * 但 LIFECYCLE_ERROR_FALLBACK_DELAY_MS 那条兜底只按「runId 是否换过」判断，
   * 认不出同一 run 的原地重启，20s 后会把已经恢复的会话又判死（红标挂到下一轮）。
   * 下面两个 Map 记录「发过 error 的 run」与「error 之后又收到 start 的 run」，
   * 兜底开火前据此丢弃过期错误；TTL 兜底防泄漏。
   */
  private readonly lifecycleErroredRunIdAtMs = new Map<string, number>();
  private readonly lifecycleRestartedRunIdAtMs = new Map<string, number>();
  /**
   * 「因 gatewayClient 为空而没补上模型名」的消息，等客户端重建后立刻补一次。
   *
   * 2026-11-12 客户机 TWT（孪生会话 d7529973）：config-sync 硬重启把客户端置 null
   * 58 秒，恰好吃掉 chat.final 之后 2 秒那次唯一的补写时机。退避重试（10s/30s/60s）
   * 本身能盖住这个窗口，但它靠的是「重启时长 < 累计 100s」这个运气前提；客户端
   * 重建成功是**确定信号**，拿它当触发器比掐时间可靠。两条路并存，先到先用。
   *
   * key 用 `sessionId:messageId`，天然去重；补写成功后即删除，幂等。
   */
  private readonly pendingUsageSyncBackfill = new Map<
    string,
    { sessionId: string; sessionKey: string; assistantMessageId: string }
  >();
  private static readonly STOP_COOLDOWN_MS = 10_000; // 10 seconds
  private static readonly RECENTLY_CLOSED_RUN_ID_TTL_MS = 120_000;
  private static readonly RECENTLY_CLOSED_RUN_ID_LIMIT = 1000;
  private static readonly TERMINAL_BTW_RUN_ID_TTL_MS = 120_000;
  private static readonly TERMINAL_BTW_RUN_ID_LIMIT = 1000;
  private static readonly LIFECYCLE_ERROR_FALLBACK_DELAY_MS = 20_000;
  private static readonly LIFECYCLE_ERROR_RESTART_TTL_MS = 120_000;
  private static readonly CHAT_FINAL_COMPLETION_GRACE_MS = 800;
  /** syncUsageMetadata 失败后的退避重试间隔（chat.history 拉模型名/用量）。 */
  private static readonly USAGE_SYNC_RETRY_DELAYS_MS: readonly number[] = [10_000, 30_000, 60_000];
  private static readonly PLAN_MODE_RECOVERY_FOLLOWUP_GRACE_MS = 15_000;
  private static readonly TOOL_USE_FINAL_LIFECYCLE_END_GRACE_MS = 45_000;
  private static readonly SILENT_MAINTENANCE_FOLLOWUP_GRACE_MS = 60_000;
  /**
   * cron 空产出补跑预算（maybeAutoRetrySilentCronRun）：同一 job 连续静默完成时
   * 只补跑这么多次。1 = 「补一次，还空就认」——补跑那轮模型多半会照旧判「无需
   * 回复」，连补只烧 token 不产出；真静默任务（「有新消息才发」型）也只多挨一轮，
   * 下个调度周期照旧。
   */
  private static readonly CRON_EMPTY_RUN_RETRY_MAX_ATTEMPTS = 1;
  /**
   * 2026-11-11 定时任务诊断（会话 d53675a8）：sessions_yield 挂起等待子代理期间，
   * 引擎以「空的 chat.final」正常结束本轮是 yield 的预期产物——settle-wake 的
   * announce 轮会在全部子任务结束后唤醒本会话交付真实答案。但 empty-final 分支
   * 把它当成异常，60s 后插入 [模型未输出内容] 误报并销毁 turn（连带销毁去重
   * 映射，引发历史重放重复）。此开关统辖两道守卫：
   * ① 分类点（handleChatFinal）：yield 终局识别为有意挂起，不武装提示；
   * ② 兜底点（completeDeferredChatFinalNow）：有运行中子代理时延迟插入、
   *    有后续 run 已收编时放弃插入。
   * 运行期可用环境变量 NEXTWORK_DISABLE_SUBAGENT_AWARE_GUARDS=1 整体关闭
   * （无需重编译；静态常量 false 为编译期默认，双保险）。
   */
  private static readonly SUBAGENT_AWARE_COMPLETION_GUARDS_ENABLED = true;

  private areSubagentAwareCompletionGuardsEnabled(): boolean {
    if (!OpenClawRuntimeAdapter.SUBAGENT_AWARE_COMPLETION_GUARDS_ENABLED) return false;
    return process.env.NEXTWORK_DISABLE_SUBAGENT_AWARE_GUARDS !== '1';
  }
  private static readonly VISIBLE_FINAL_CONTINUATION_GRACE_MS = 120_000;
  private static readonly VISIBLE_FINAL_LARGE_TOOL_CONFIRMATION_GRACE_MS = 8_000;
  private static readonly VISIBLE_FINAL_TOOL_RESULT_CHAR_THRESHOLD = 20_000;
  private static readonly VISIBLE_FINAL_SHORT_TEXT_CHAR_THRESHOLD = 600;
  /**
   * 承诺句自愈防线的「零工具轮」分支门槛（2026-11-03 客户机 95223 现场新增）：
   * 整轮一个 tool call 都没有时，可见文本至少要这么长才按「中途死」追一轮。
   *
   * 现场是 kimi-k2.6 的零工具轮：8018 字符分析式文本在半句「让我重新看用户的原话：」
   * 处戛然而止，stopReason / errorMessage / system 提示一概没有，整轮以「正常完成」
   * 静默收工——用户看到的就是「对话自动断开」。上游（completions 流）干净收流却
   * 不带 finish_reason 时，transport 会把 null 映射成 stop（openai-stop-reason.ts），
   * 客户端在 stopReason 层面拿不到任何信号，兜底只能落在这一层。
   *
   * 门槛取 1000：短问答的完整答案偶尔以「接下来如需调整告诉我」这类服务句结尾
   * （会误命中将来时引导词），但极少超过千字；而「长分析写到一半死掉」的形态
   * （现场 8018 字符）必然远超。宁可漏判少追一轮，不可给完整答案白追一轮——
   * 与 looksLikeDeferredExecutionPromise 既有「取窄更安全」的取舍一致。
   */
  private static readonly ZERO_TOOL_DEFERRED_PROMISE_MIN_CHARS = 1_000;
  /**
   * 「半句截断」防线的零工具轮最小可见文本长度（2026-11-04 客户机 pleec 现场新增）：
   * 见 coworkTurnRecovery 的 looksLikeMidSentenceTruncation。现场两轮是 91 / 27 字符；
   * 下限取 20 —— 「可以」「好的，收到」这类无句读的短答复都不到 20 字，不该白追一轮，
   * 而真被掐断的半句再短也几乎不会低于这个数（13:14 现场那句只剩 27 字符仍过线）。
   * 与 ZERO_TOOL_DEFERRED_PROMISE_MIN_CHARS 一样，宁可漏判少追一轮，不可给完整
   * 短答复白追一轮。
   */
  private static readonly ZERO_TOOL_MID_SENTENCE_MIN_CHARS = 20;
  private static readonly GATEWAY_SESSION_DELETE_TIMEOUT_MS = 5_000;
  private static readonly PLAN_MODE_SAFETY_RECOVERY_AFTER_ABORT_FALLBACK_MS = 10_000;
  private static readonly PLAN_MODE_SAFETY_RECOVERY_AFTER_LIFECYCLE_END_MS = 1_500;
  // 正常机器上 inspection 是 1–27ms；超时给到秒级只防文件系统过滤驱动级别的
  // 数十秒挂死（2026-11-02 客户机 8db0b292 的 60–85 秒静默）。
  private static readonly TRANSCRIPT_SAFETY_INSPECTION_TIMEOUT_MS = 1_500;

  private gatewayClient: GatewayClientLike | null = null;
  private gatewayClientVersion: string | null = null;
  private gatewayClientEntryPath: string | null = null;
  /**
   * The gateway url the current gatewayClient was built to connect to.
   * resolveGatewayPort can legitimately pick a different loopback port on
   * gateway restart (old port still held by the dying process → new gateway
   * lands on 18871, next restart back on 18870). Without tracking the url,
   * needsNewClient would happily keep a client that points at a dead port.
   * 2026-11-11 登录慢 198–218s：网关 18871→18870 后旧客户端对死端口空转 3 分钟。
   */
  private gatewayClientUrl: string | null = null;
  /**
   * True when the running engine uses the v2026.8.x gateway schema, which
   * removed the top-level `cwd` from chat.send params (and the agents.*.cwd /
   * cron keys). The 8.1 SDK rejects an unexpected `cwd` at the root of
   * chat.send, so callers must omit it on 8.1. Mirrors openclawConfigSync's
   * usesOpenClaw831ConfigSchema.
   *
   * 2026-09-15 回归：合并陈京 910dd0b22 时这段被删除、四处调用改成无条件下发
   * cwd，在本机 2026.8.1 运行时上会导致每一轮 chat.send 报
   * "invalid chat.send params: at root: unexpected property 'cwd'"。
   */
  private usesOpenClaw831ConfigSchema(): boolean {
    let version: string | null = null;
    try {
      const status = this.engineManager.getStatus();
      version = status?.version || this.engineManager.getDesiredVersion();
    } catch {
      return false;
    }
    if (!version) {
      return false;
    }
    const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(version);
    if (!match) {
      return false;
    }
    const year = Number(match[1]);
    const minor = Number(match[2]);
    return year >= 2027 || (year === 2026 && minor >= 8);
  }
  private gatewayClientGeneration = 0;
  /** Holds the client between start() and onHelloOk so stopGatewayClient can clean it up. */
  private pendingGatewayClient: GatewayClientLike | null = null;
  private gatewayReadyPromise: Promise<void> | null = null;
  private gatewayReadyReject: ((error: Error) => void) | null = null;
  /** Serializes concurrent calls to ensureGatewayClientReady to prevent duplicate clients. */
  private gatewayClientInitLock: Promise<void> | null = null;
  /**
   * 端口漂移重建的去重闸：ECONNREFUSED 会随引擎客户端的内置重连反复触发，
   * 没有闸的话每次都会再排一轮 rebuild。真重建由 ensureGatewayClientReady 的
   * init 锁串行化，这里只保证「同一波漂移只排一次」。
   */
  private gatewayClientRebuildPending = false;
  private channelSessionSync: OpenClawChannelSessionSync | null = null;
  /**
   * 按需把盘上 openclaw.json 重投给在跑网关的委托（main.ts 注入，构造走
   * deliverOpenClawConfigToGateway 的 config.set 通道）。只在 chat.send 被
   * `Agent "…" no longer exists in configuration` 拒时触发 —— 见
   * tryRecoverChatSendAfterAgentMissing 的注释（2026-11-10 agent-missing 恢复）。
   */
  private configRedeliveryDelegate: (() => Promise<OpenClawConfigDeliveryResult | null>) | null = null;

  /**
   * cron 空产出补跑委托（main.ts 注入，见 setCronEmptyRunRetryDelegate）。
   * 无人值守 run 判成静默完成时先补跑一轮（同模型），预算见
   * cronEmptyRunRetryAttempts。
   */
  private cronEmptyRunRetryDelegate: ((jobId: string) => Promise<boolean>) | null = null;

  /**
   * cron 空产出补跑账本：jobId → 连续空产出的**已补跑**次数。语义与超时重试的
   * timeoutRetryAttempts 对齐——同 job 连续空产出只补 CRON_EMPTY_RUN_RETRY_MAX_ATTEMPTS
   * 次，之后每轮空都直接落静默提示；某轮真有产出的那一刻清零（handleChatFinal 的
   * 正常完成出口）。内存账本，跨重启丢一次预算可接受（多补跑一轮无副作用，引擎
   * 侧幂等收 run entry）。
   */
  private readonly cronEmptyRunRetryAttempts = new Map<string, number>();
  /**
   * [2026-11-18] 空跑补跑预算的「每轮重置」判据三件套（配合下面的
   * CRON_EMPTY_RUN_RETRY_CHILD_WINDOW_MS）：
   *
   * ① spentRunIds（jobId → 花掉预算的那条 run 的 runId）：预算只对**这一条 run**
   *   生效。下一次**调度槽位**的 run（不同 runId）再空跑时预算重置 —— 每一轮
   *   「要么投递、要么补跑一次」，不再出现「第一条 run 花掉预算后、后续所有槽位
   *   全部静默绿勾」的死锁（2026-11-18 现场：job d0eb3a45 的预算在早上被一次
   *   空跑+补跑用光，08:00–08:35 连续 8 个整点槽位零补跑零投递，用户原话
   *   「这块被吃了好多，没执行」。旧语义里预算只在「有产出」时清零，而预算耗尽
   *   恰恰导致永远没有补跑去产出 —— 死锁闭环）。
   *
   * ② childRunIds（补跑轮 runId → 识别时刻）：我们自己 spawn 的补跑轮。它的
   *   空跑**不重置**预算（否则补跑空 → 再补 → 无限链）。识别方式见 ③。
   *
   * ③ awaitingChild（jobId + 时刻）：补跑受理时置位，下一个**同 job 的 started
   *   事件**在窗内到达即认作补跑轮（受理到起飞通常只有秒级），把它的 runId 记入
   *   ②。started 事件丢失时认不出 child —— 该轮空跑会多重置一次预算、多补一轮，
   *   有界（事件不丢就恢复正常），可接受。
   */
  private readonly cronEmptyRunRetrySpentRunIds = new Map<string, string>();
  private readonly cronEmptyRunRetryChildRunIds = new Map<string, number>();
  private cronEmptyRunRetryAwaitingChild: { jobId: string; atMs: number } | null = null;
  /**
   * [2026-11-18] 补跑受理 → 补跑轮 started 事件的最大间隔。正常只有秒级（投递
   * 目标刚被父轮释放，队列无积压）；留 2 分钟给引擎启动慢/事件乱序的余量。超窗的
   * started 事件按普通调度轮处理（宁可认错一次「把槽位轮当补跑轮、少补一轮」，
   * 也不把补跑轮当槽位轮造成无限链 —— 方向性取舍见 cronEmptyRunRetryAwaitingChild）。
   */
  private static readonly CRON_EMPTY_RUN_RETRY_CHILD_WINDOW_MS = 120_000;
  /**
   * [2026-11-16] 空产出补跑已接管的主轮 runId 集合。补跑受理时记入主轮 runId，
   * 补跑轮出产出（或补跑失败回落静默提示）时清除。运行历史读侧
   * （CronJobService.listRuns 经 getCronEmptyRunSupersededRunIds）用它过滤：
   * 被同任务补跑接管的主轮不单独成行——「一轮任务的交付」以补跑轮为准，
   * 主轮那条「已完成但零产出」的空行只会让用户点开看到「已完成·啥都没有」
   * （1113 同款体验问题）。内存集合，跨重启丢一次过滤可接受（历史里多回一条
   * 空行，无功能影响）。
   */
  private readonly cronEmptyRunSupersededRunIds = new Set<string>();
  /** agent-missing 恢复重投的在飞去重：并发撞同一句判词的 turn 共享一次投递。 */
  private agentConfigRedeliveryInFlight: Promise<OpenClawConfigDeliveryResult | null> | null = null;
  private readonly knownChannelSessionIds = new Set<string>();
  private readonly fullySyncedSessions = new Set<string>();
  /** Per-session cursor: number of gateway history entries (user+assistant) already synced locally. */
  private readonly channelSyncCursor = new Map<string, number>();
  /** Sessions re-created after user deletion — use latestOnly sync to avoid replaying old history. */
  private readonly reCreatedChannelSessionIds = new Set<string>();
  /**
   * 已向引擎注册「会话消息订阅」的渠道 sessionKey。
   * 引擎投递 chat/agent 事件时按 sessionMessageSubscribers 过滤——没有订阅者
   * 的连接一条都收不到；本地会话由 app 自己发起 run（走 control-ui 可见路径），
   * 所以此前从未调用过 sessions.messages.subscribe，渠道会话因此没有实时通道。
   */
  private readonly subscribedChannelMessageKeys = new Set<string>();
  /** Channel sessionKeys explicitly deleted by the user. Polling will not re-create these. */
  private readonly deletedChannelKeys = new Set<string>();
  /** Sessions that were manually stopped by the user. Used to suppress the timeout hint
   *  when the gateway sends back a late 'aborted' event after stopSession() already cleaned up the turn. */
  private readonly manuallyStoppedSessions = new Set<string>();
  /** Session keys whose origin is "heartbeat" — discovered via polling, used to filter real-time events. */
  private readonly heartbeatSessionKeys = new Set<string>();
  /**
   * Empty main-route rows are metadata used by OpenClaw channel routing, not
   * conversations. Cache their gateway revision so the 10s recovery poll does
   * not repeatedly request the same empty history.
   */
  private readonly emptyPolledMainSessionSignatures = new Map<string, string>();
  /**
   * Native IM runs are not represented by the gateway's `hasActiveRun` flag.
   * Track explicit `sessions.changed` lifecycle starts so the polling fallback
   * cannot immediately overwrite their loading state with `completed`.
   */
  private readonly channelLifecycleRunBySessionKey = new Map<string, ChannelSessionLifecycleRun>();
  /** Extra IM evidence for the automatic config-restart gate; never UI state. */
  private readonly configRestartImWorkloads = new OpenClawImWorkloadTracker();
  /**
   * Cron runs in flight, by local session id. Cron events drive the sidebar's
   * 执行中 state for scheduled-task sessions; the polling fallback must not talk
   * it back down mid-run, and a run whose finish event never arrives is dropped
   * after the agent-timeout grace window.
   */
  private readonly cronRunsInFlight = new Map<string, number>();
  /**
   * Cron runs in flight, by run 级 key（`cron:<jobId>:run:<runId>`，与
   * resolveOpenClawCronRunHistoryKey 同一形态）。与 cronRunsInFlight 是两套
   * 语义：那个按本地会话 id 驱动侧栏「执行中」；这个按 run 本身驱动
   * pendingScheduledTaskRun 条的生死 —— reconcile 的 missing 插回分支只认
   * 这里登记着的 run（见 mergePendingScheduledTaskRunEntries 的 options）。
   *
   * 为什么必须按 runKey 而不是按会话：IM 投递 job 的「[定时] 会话」就是
   * IM 会话本身（resolveOrCreateCronSession 的归属），同一个会话 id 上
   * 平时还在跑用户聊天轮，按会话判「有没有 run 在飞」会把普通轮也卷进来。
   *
   * 2026-11-06 定案（诊断包 969d0d7b，钉钉 PC 端整日抖动）：pending 条没有
   * 生命周期 —— surfaceCronRunTaskMessage 写入后 flag 永不摘除，run 早已
   * finished 的 pending 每轮 poll 被 mergePending 无条件插回，本地恒比权威
   * 多 N 条、对齐点恒 -1，每 10 秒一次 full replace + renderer reloadActive。
   * 追踪 run 生死 + finished 收口摘除，风暴从两端一起治。
   *
   * started 登记于 markCronSessionRunning，finished 收口于 markCronSessionFinished。
   * finished 事件丢失（重启、断连）时靠 ACTIVE_CRON_RUN_STALE_MS 兜底摘除。
   */
  private readonly activeCronRunsByRunKey = new Map<string, number>();
  /**
   * 在飞 cron run 的「归属钉」：run 起飞那一刻（started 事件）按**当时**的投递
   * 归属解析出的本地会话。run 生命周期内，它的一切事件（agent/chat 流、终态、
   * finished 收口、收尾 history sync）都以这颗钉为准 —— 不再跟随 job 当前的
   * 投递目标。
   *
   * 为什么必须有（2026-11-11 诊断包「微信 私聊-51a2fb47」实证）：run 中途把任务
   * 投递目标从微信改成钉钉后，ChannelSync 轮询立刻按**新**目标把 job 级
   * sessionKey 重指到钉钉镜像会话（poll 的 rememberSessionKey），在飞 run 的
   * 事件被整轮流到新会话；finished 收口也按新归属解析 → 旧会话的 running 从
   * 此没有任何路径收口（「微信私聊一直运行中」报障，session.json 停在
   * running、updated_at 15:05:49 后再无人碰）。修复口径：**run 在哪个会话起飞，
   * 就在哪个会话落地**。
   *
   * 两把钥匙双登记：started / finished 事件的 sessionKey 形态不稳定（legacy
   * `cron:<jobId>` 不带 runId，agent/chat 事件流才带 `:run:<runId>` 段），只登记
   * 一把会对不上。job 级键随每轮 started 覆盖（job 的 lane 串行，新一轮起飞即
   * 旧一轮已终结）；run 级键唯一、由 finished 的 forgetCronRunOwner 摘除。两者
   * 都靠 cronRunInFlightMaxAgeMs 惰性过期兜底（finished 丢失时）。
   */
  private readonly cronRunOwnerByJobId = new Map<string, { sessionId: string; startedAt: number }>();
  private readonly cronRunOwnerByRunKey = new Map<string, string>();
  /**
   * 同一 cron run 失败播报的互斥闸（runId → 已落的那条错误消息 + 时刻）。
   *
   * 2026-11-07 定案（用户拍板「治本：不要按文案去重，先执行完一个」）：引擎对
   * 同一次 run 的失败有两条播报出口 —— cron 终态（surfaceCronRunFailureMessage，
   * 先到）与 chat.error 终态（handleChatError，晚十几秒）。先到的出口落条并在此
   * 登记，后到的**不再新增 system 错误条**，只把自己独有的增量合并进已落的那条
   *（cron 终态补 cronJobId；chat.error 补 errorDetail 里的 provider / model）。
   *
   * 为什么闸键必须是 run 的身份（sessionKey 的 `:run:<runId>` 后缀）而不是文案：
   * 按文案去重（findAlreadySurfacedError）在定时会话里会被每轮的唤醒 user 消息
   * 顶穿，又依赖两条出口文案逐字相同（两边的改写链路不同 —— cron 终态过
   * resolveScheduledTaskOnlyErrorKey / tool-loop 回捞 / 超时改写，chat.error 不过
   * 前两者），天然对不齐；最糟的是它会把「新一轮撞同一堵墙」的正常报文误吞 ——
   * 两轮各报各的失败本来就是正确行为（2026-11-06 用户原话：「上一个任务执行完了，
   * 再执行新的」）。
   *
   * 生命周期：落条时登记；两条出口都在同一进程内、间隔十几秒，不存在跨重启复用
   * （重启后 activeTurns 清空，chat.error 根本不再进门），所以按
   * ACTIVE_CRON_RUN_STALE_MS 惰性过期就够，不需要显式收口。
   */
  private readonly surfacedCronFailureRuns = new Map<string, { sessionId: string; message: CoworkMessage; at: number }>();
  /**
   * 活跃 run 的最长寿命：超过即视为 finished 事件已丢、按收口处理。
   * 上限取 cron 轮墙钟超时（引擎默认 600s）+ 排队重试的宽裕，30 分钟。
   */
  private static readonly ACTIVE_CRON_RUN_STALE_MS = 30 * 60_000;
  /**
   * 用户手动发起的一轮「已起跑、但 activeTurns 还没登记」的窗口，key = 本地
   * 会话 id，value = turn started 的时刻（见 syncChannelSessionRunStatus 的
   * cron 分支）。
   *
   * 存在的唯一理由：runTurn 里 `turn started` 与 `activeTurns.set()` 之间隔着
   * prompt 构建与 gateway 预热（见那里 turn-slot race guard 的注释），客户机
   * 实测 3.3s。这段窗口里 activeTurns 查不到该会话，10s 一轮的渠道轮询就会把
   * 「正在跑的用户轮」当成「cron run 丢了终态」，弹出假的『这一轮没有跑完』。
   *
   * 只在 runTurn 里登记，所以**只代表用户发起的轮**；引擎自己注入的 cron 轮走
   * agent event 路径、不经过这里 —— 这正是守卫需要的语义。读的时候一律带
   * USER_TURN_START_GRACE_MS 保鲜期，不做显式清理，过期即等同于不存在。
   *
   * 2026-11-05 补第二个登记点（渠道侧）：IM 入站触发的用户轮**同样不经过
   * runTurn**（runTurn 只服务桌面 UI 发起的轮），只靠 runTurn 这一个写入点，
   * 渠道轮的启动窗口整段裸奔。实证（诊断包 969d0d7b，main-2026-11-05.log）：
   *   18:19:22.208 钉钉入站；22.774 引擎 turn created（trigger=user）
   *   18:19:23.585 同一轮 poll 把会话 completed -> running（hasActiveRun=true）
   *   18:19:23.595 同一轮 poll 的 cron 归属分支四道守卫全穿 → 假判
   *                「stale running left by a previous process」→ 注入假报错条
   *                （库里 seq 129，正好卡在「中午好」与正常回复之间）
   *   18:19:24.388 ensureActiveTurn 才登记 activeTurns —— 晚了 0.8 秒
   * 窗口只有「入站 → activeTurns 登记」这一两秒，登记点补在轮询把会话翻成
   * running 的那一刻与 lifecycle Start 事件这两处（见 syncChannelSessionRunStatus
   * 与 markChannelSessionLifecycle），语义不变：翻成 running 的就是用户轮。
   */
  private readonly userTurnStartedAtMs = new Map<string, number>();
  /**
   * 用户轮「已进入 runTurn、activeTurns 尚未登记」的启动窗口登记，key = 本地会话
   * id，value = runTurn 进入时刻。专供 getConfigRestartWorkloadSnapshot：让配置
   * 硬重启的工作量守卫在这段窗口里也看到 Busy。
   *
   * 为什么 userTurnStartedAtMs 不够用：它只服务渠道轮询的 cron 分支，保鲜期
   * USER_TURN_START_GRACE_MS = 15s，盖不住被饿住的网关握手。2026-10-30 现场
   * （诊断包 66cc660f，NextWorkTest 3.0.0）：数字分身蒸馏把 CPU 打满，用户发消息后
   * ensureGatewayClientReady 的握手花了 27.5s；这段时间 gatewayClient 为 null、
   * activeTurns 未登记、IM 工作量也为零，快照 state=Unknown——「Unknown 不拦重启」
   * 的守卫语义放行了 deferred 硬重启，SIGTERM 恰好落在 sessions.patch 上，用户
   * 那轮报「gateway client stopped」。把启动窗口算成 Busy 后，重启会推迟到这轮
   * 跑完（5 分钟硬超时兜底仍在，不受影响）。
   *
   * 生命周期：runTurn 进入时 set；activeTurns.set（runTurn 的登记点）时 delete；
   * 启动中途失败（reject 在登记之前）没有出口，靠 RESTART_GATE_TURN_STARTUP_
   * GRACE_MS 保鲜期兜底——过期后回到旧行为，最坏推迟重启到保鲜期结束。
   */
  private readonly pendingTurnStartupAtMs = new Map<string, number>();
  /**
   * 被挂起的「自愈中」定时任务失败，key = 本地会话 id（见
   * holdSelfHealingCronFailure）。持有窗口由 `timer` 兜底；窗口内同会话下一轮
   * started 到达即整项丢弃（引擎确实补跑了，那条错误永不展示）。
   *
   * 与 cronRunsInFlight 是两回事：那个记「有 run 在跑」，这个记「有一轮失败了
   * 但还没到该告诉用户的时候」。挂起期间 cronRunsInFlight 会被刻意保持住，
   * 让轮询兜底别把会话结算成 completed/error。
   */
  private readonly pendingSelfHealingCronFailures = new Map<string, {
    /** 引擎给的失败原文（已 trim 非空），落库时原样交给归类器。 */
    rawError: string;
    /** 仅用于日志，说明挂起的是哪次调度。 */
    jobId: string;
    timer: ReturnType<typeof setTimeout> & { unref?: () => void };
  }>();
  /**
   * Job ids the gateway owns itself (heartbeat monitor, skill collection
   * review), learned from their cron events. Their sessions are internal
   * machinery: no local "[定时]" row may be created for them from any path.
   */
  private readonly systemOwnedCronJobIds = new Set<string>();
  private channelPollingTimer: ReturnType<typeof setInterval> | null = null;
  private channelEventReconcileTimer: ReturnType<typeof setTimeout> | null = null;
  private channelSessionPollInFlight: Promise<void> | null = null;
  private channelPollingTimeoutCount = 0;
  private channelPollingBackoffUntil = 0;

  private static readonly CHANNEL_POLL_INTERVAL_MS = 10_000;
  private static readonly CHANNEL_POLL_MAX_BACKOFF_MS = 60_000;
  private static readonly CHANNEL_EVENT_RECONCILE_DELAY_MS = 250;
  private static readonly CHANNEL_LIFECYCLE_RUN_GRACE_MS = 60_000;
  /**
   * userTurnStartedAtMs（见字段声明）的保鲜期。取 15s 的两个理由：必须盖住
   * turn started → activeTurns.set() 的整个启动窗口（客户机实测 3.3s，慢机更
   * 久），同时跨过一个轮询周期（CHANNEL_POLL_INTERVAL_MS = 10s），保证守卫一定
   * 赶在判定之前生效。过期只是让判定回到旧行为，不会漏判 —— 下一轮轮询还会再判。
   */
  private static readonly USER_TURN_START_GRACE_MS = 15_000;
  /**
   * pendingTurnStartupAtMs（见字段声明）的保鲜期，专供配置重启工作量守卫。
   * 取 60s：正常启动窗口 3.3s；2026-10-30 现场（66cc660f）被饿住的网关握手实测
   * 27.5s，60s ≈ 2×，慢机再留一档余量。它只是兜底（正常路径在 activeTurns.set
   * 时就 delete 了），所以取宽只影响「启动失败后重启最多推迟到何时」，不影响
   * 精确性；5 分钟硬超时兜底仍然穿透一切保鲜期。
   */
  private static readonly RESTART_GATE_TURN_STARTUP_GRACE_MS = 60_000;
  private static readonly EMPTY_POLLED_MAIN_SESSION_CACHE_LIMIT = 64;
  private static readonly GATEWAY_SESSION_SUBSCRIBE_TIMEOUT_MS = 5_000;
  /** Delay before pulling a cron delivery mirror into the mapped conversation,
   *  giving the gateway time to flush the transcript append. */
  private static readonly CRON_DELIVERY_SYNC_DELAY_MS = 2_000;
  /**
   * 「自愈中」定时任务失败的持有窗口（见 holdSelfHealingCronFailure）。
   *
   * 窗口内不把失败摆给用户 —— 引擎重载窗口过后调度器会把这一轮补跑起来，
   * 那一刻的错误只是中间态。窗口走完仍没有新一轮 run 才判定它真的停了，
   * 落回常规失败路径。
   *
   * 取值依据（2026-09-28 本机实测）：12:59:31 那一轮失败于插件世代切换窗口
   * （`prepared model runtime plugin generation was superseded`），13:02:29
   * 引擎重启完成后同一任务自动补跑，间隔 178 秒 —— 那次的引擎启动本身极慢
   * （`startup milestone (218924ms since spawn)`），属于偏长的一档。5 分钟
   * 在它之上留了余量。
   *
   * 不要再往小调：调小了等于窗口还没走完就落库，用户又会在「还在自动重试」
   * 的时候看到红字报错（这正是这块要修的症状）。
   */
  private static readonly CRON_SELF_HEALING_FAILURE_HOLD_MS = 5 * 60_000;
  private static readonly FULL_HISTORY_SYNC_LIMIT = 50;

  /**
   * 退化输出清理（见 deleteRepetitiveAssistantMessages）回看的消息条数。
   *
   * 2026-11-12 现场那一段是 1 条 user + 3 条退化 assistant 紧贴在一起，但坏形态
   * 也可能是「退化 → 工具调用 → 再退化」：一轮里上百条 tool_use / tool_result 把
   * 前一次退化隔到窗口外。取 400（比 `COWORK_MESSAGE_PAGE_SIZE` 宽一档），且只在
   * 终态出口调用一次，代价可忽略。
   */
  private static readonly REPETITIVE_OUTPUT_SCAN_LIMIT = 400;

  /** Gateway WS auto-reconnect state */
  private gatewayReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private gatewayReconnectAttempt = 0;
  /** Set to true before intentionally stopping the client (e.g. version upgrade) to suppress auto-reconnect. */
  private gatewayStoppingIntentionally = false;
  private gatewayReconnectSuppressed = false;
  private static readonly GATEWAY_RECONNECT_MAX_ATTEMPTS = 10;
  private static readonly GATEWAY_RECONNECT_DELAYS = [2_000, 5_000, 10_000, 15_000, 30_000]; // ms

  /** Gateway tick heartbeat watchdog state */
  private lastTickTimestamp = 0;
  private tickWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly TICK_WATCHDOG_INTERVAL_MS = 60_000; // check every 60s
  private static readonly TICK_TIMEOUT_MS = 90_000; // 3 tick cycles (30s each) without response → dead
  // 刀1(热路径误杀修复)：tick 饿死 ≠ 引擎死。重工具/子任务风暴堵引擎事件循环时
  // tick 停了、进程活得好好的、turn 还在跑——90s 就拆线是误杀（实测工具用例
  // 34/57/180s 正好撞上）。超阈值先验尸：进程活着就宽限，宽限耗尽或进程死
  // 才走拆线路径。上限 2 次 ≈ 90s + 2×60s ≈ 4.5 分钟容忍。
  private tickWatchdogGraceUsed = 0;
  private static readonly TICK_WATCHDOG_GRACE_MAX = 2;
  /** process.env 置 1 强制回到"无宽限直接拆线"的旧行为（紧急回退开关）。 */
  private static readonly TICK_WATCHDOG_GRACE_DISABLED = isTruthyEnvValue(
    process.env.LOBSTERAI_DISABLE_TICK_WATCHDOG_GRACE,
  );

  // ── 刀2：容忍式断连状态（tolerant disconnect）────────────────────────────
  // 引擎 GatewayClient 自带"断开才重连"的无限内部重连（protocol-client 1s→30s
  // 退避），onHelloOk 每次内部重连握手都会重触发。旧代码 post-handshake onClose
  // 一律全量 reject turn + stopGatewayClient（掐掉内部重连）→ 用户 turn 报废。
  // 容忍模式：瞬时类 close 且进程活着时不杀 turn、不 stop 客户端，把重连还给
  // 引擎客户端；兜底定时器窗口耗尽仍无握手才走旧破坏性路径。进程死了或
  // LOBSTERAI_DISABLE_TOLERANT_DISCONNECT=1 立即走旧路径。
  private static readonly TOLERANT_DISCONNECT_DISABLED = isTruthyEnvValue(
    process.env.LOBSTERAI_DISABLE_TOLERANT_DISCONNECT,
  );
  /** 容忍窗口：60s 内引擎客户端自己无限重连通常早成功了；耗尽即判真死。 */
  private static readonly TOLERANT_RECONNECT_WINDOW_MS = 60_000;
  private static readonly TRANSIENT_CLOSE_CODES: ReadonlySet<number> = new Set([
    1000, // normal closure (server-side recycle, often transient in practice)
    1001, // going away (gateway self-restart / service recycle)
    1005, // no status code received
    1006, // abnormal closure (TCP drop — the classic network blip)
    1011, // server error (often recoverable on retry)
    // 1012 Service Restart —— 引擎自重启回的就是它，不是 1001（2026-10-19 实测：
    // 10-13 两次自重启均回 1012，随后 218～732ms 进入 in-process restart，pid 不变）。
    // 自重启是预期内的临时态、进程始终活着；判成「终局」会当场打断在跑的 turn、
    // 把界面推回「引擎准备中」——正是「引擎突发重启，页面加载中」的另一半。
    // 进程真死时下面的 gatewayPid == null 闸会把它挡回旧路径，放进这里不放松安全性。
    WebSocketCloseCode.ServiceRestart,
    4000, // engine client tick timeout (its own watchdog; process usually alive)
  ]);
  /** 非零 = 容忍模式激活中；值 = 进入时间戳（用于诊断）。 */
  private tolerantDisconnectStartedAt: number | null = null;
  private tolerantDisconnectCloseCode: number | null = null;
  private tolerantFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  /** 容忍期间被 flush 的 chat.send（sessionId → 原始 params），重连后重发。 */
  private pendingChatSendReflush: Map<string, Record<string, unknown>> = new Map();
  /** 已触发过容忍恢复的代际（防同一代重复对账）。 */
  private tolerantRecoveredGeneration: number | null = null;
  /**
   * 容忍窗口内重新挂起的那份 readiness 的 resolver（见
   * `rearmGatewayReadyPromiseForTolerantWindow`）。下一次握手（onHelloOk →
   * recoverFromTolerantDisconnect）时 resolve，兜底/停止路径上由
   * `gatewayReadyReject` reject。
   */
  private tolerantReadyResolve: (() => void) | null = null;
  /** 与 {@link tolerantReadyResolve} 配对；兜底/停止时收尾用。 */
  private tolerantReadyReject: ((error: Error) => void) | null = null;
  /** 由 {@link rearmGatewayReadyPromiseForTolerantWindow} 挂出的那份 promise 本体（身份判据）。 */
  private tolerantReadyPromise: Promise<void> | null = null;

  /** Throttle state for messageUpdate IPC emissions during streaming */
  private lastMessageUpdateEmitTime: Map<string, number> = new Map();
  private pendingMessageUpdateTimer: Map<string, ReturnType<typeof setTimeout>> = new Map();
  // Keep renderer updates frequent enough to preserve a visibly smooth answer
  // stream. SQLite writes remain separately throttled at 250ms below.
  private static readonly MESSAGE_UPDATE_THROTTLE_MS = 50;
  private static readonly FALLBACK_STREAM_INTERVAL_MS = 24;
  private static readonly FALLBACK_STREAM_MAX_DURATION_MS = 4_500;

  /** Throttle state for SQLite store writes during streaming */
  private lastStoreUpdateTime: Map<string, number> = new Map();
  private pendingStoreUpdateTimer: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private static readonly STORE_UPDATE_THROTTLE_MS = 250;

  // ── Subagent tracking (delegated) ───────────────────────────────────────
  private readonly subagentTracker: SubagentTracker;
  private readonly subagentSessionMaterializer: SubagentSessionMaterializer;
  private readonly approvalController: OpenClawApprovalController;
  private readonly thinkingController: OpenClawThinkingController;
  private readonly turnHistorySync: OpenClawTurnHistorySync;

  /**
   * Server-side agent timeout in seconds (mirrors agents.defaults.timeoutSeconds in openclaw config).
   * Used to set a client-side fallback timer that fires slightly after the server timeout,
   * so LobsterAI can recover even when the gateway fails to deliver the abort event.
   */
  agentTimeoutSeconds = OPENCLAW_AGENT_TIMEOUT_SECONDS;
  private static readonly CLIENT_TIMEOUT_GRACE_MS = 30_000;

  private contextWindowCache: Map<string, number> = new Map();
  private contextWindowCacheLoaded = false;

  // Authoritative contextTokens from sessions.list (per sessionKey).
  // Updated by pollChannelSessions and refreshSessionContextTokens.
  private sessionContextTokensCache: Map<string, number> = new Map();
  private readonly goalSnapshotBySessionId = new Map<string, string>();
  private readonly contextUsageInFlightBySession = new Map<string, Promise<CoworkContextUsage | null>>();
  private readonly contextUsageListInFlight = new Map<string, Promise<Record<string, unknown>[]>>();
  private gatewayRpcHealth: GatewayRpcHealth = {
    degradedUntil: 0,
    consecutiveTimeouts: 0,
  };

  private static readonly CONTEXT_USAGE_LIST_LIMIT = 120;
  private static readonly CONTEXT_USAGE_TARGETED_TIMEOUT_MS = 2_000;
  private static readonly CONTEXT_USAGE_LIST_TIMEOUT_MS = 5_000;
  /**
   * 手动压缩（`sessions.compact`）的 RPC 等待上限。
   *
   * 原先是就地写死的 `120_000`，2026-10-15 用户报障「压缩执行半天没反应？还在
   * 加载」时提成常量并抬高。根因：压缩本质是**再调一次模型做总结**，耗时随会话
   * 大小变化极大 —— 实测单次 173ms ~ 242s，常态 17~58s。现场会话 97eccf36 的两次
   * 手动压缩，引擎侧 `[compaction-diag] end` 记的是 `durationMs=216608` 与
   * `242346`，**都超过**原来那 120s。
   *
   * 于是每次都必然在第 120.0 秒收到 `GatewayClientRequestTimeoutError: gateway
   * request timeout for sessions.compact`（日志里两条恰好对称：16:58:56 发起 →
   * 17:00:56 超时，16:59:16 发起 → 17:01:16 超时），而引擎还在后台接着压、直到
   * 17:02:34 才真正压完。用户面前就是「点了没反应、一直转圈」，而且**同一条路
   * 在那个会话上一次都不可能成功**。
   *
   * 取 300_000：实测最慢 242s 之上留约 25% 余量。再长没有意义 —— 用户等不了；
   * 而且超时只是**客户端撒手**，引擎并不会因此停下，值只要小于真实压缩耗时，
   * 重试就会撞上同一次仍在进行中的压缩。
   */
  private static readonly MANUAL_COMPACTION_TIMEOUT_MS = 300_000;
  private static readonly GATEWAY_RPC_DEGRADED_MS = 30_000;
  private static readonly SESSION_MODEL_PATCH_CONFIRMED_TTL_MS = 10 * 60_000;
  private static readonly SESSION_PATCH_TIMEOUT_MS = 30_000;
  // Pre-send model sync tolerates slow gateways (cold start / process stalls
  // of 35-107s observed in the field); the patch is idempotent and the
  // gateway recovers on its own, so waiting beats dropping the message.
  private static readonly SESSION_PATCH_SEND_TIMEOUT_MS = 90_000;
  private static readonly SESSION_PATCH_SLOW_LOG_MS = 5_000;

  private emitSessionStatus(sessionId: string, status: CoworkSessionStatus): void {
    this.emit('sessionStatus', sessionId, status);
  }

  /**
   * 把会话结算成 error 并广播状态（缺广播的失败出口修法见 2026-11-10 定案）。
   *
   * 为什么要在「写库」旁边补「emitSessionStatus」：renderer 左侧任务列表的
   * 红/绿标记只认 sessionStatus 事件（StreamSessionStatus），emit('error') 只
   * 驱动错误条与错误消息，推不动列表行。此前 22 个 error 出口里 16 个只写库
   * 不广播 —— 运行中失败当场不亮红叉；落库的 error 又会被退出流程的
   * stopSession 覆盖成 idle（2026-11-10 用户实证「什么是星枢」，诊断包
   * 3b90c8f0：updated_at 与 [Main] Stopping cowork sessions... 同一毫秒级），
   * 重启后左侧依旧无标识。双管齐下：这里补广播，下方
   * setSessionStatusGuarded 提供终态保护。
   */
  private settleSessionError(sessionId: string): void {
    this.store.updateSession(sessionId, { status: 'error' });
    this.emitSessionStatus(sessionId, 'error');
  }

  /**
   * 写状态时的终态保护：已结算的 error 不许被 idle/completed 覆盖。
   *
   * 与 ChannelSync 的「error 不许被 lifecycle end 翻成 completed」同一条纪律
   * （2026-11-06 b5cf3031 定案）：退出流程的 stopSession / 用户手动停止 /
   * abort 兜底都只是「收摊」，不是对那轮失败的翻案 —— 失败的红叉必须留到
   * 用户自己发下一条消息（新一轮 running）或点重试为止。返回是否真写了。
   * getSession 可能返回 null（测试替身与极端竞态），null 时按「无既往状态」
   * 直接写，不能因为读不到就不结算。
   */
  private setSessionStatusGuarded(
    sessionId: string,
    status: 'idle' | 'completed',
  ): boolean {
    const current = this.store.getSession(sessionId);
    if (current && current.status === 'error') {
      console.debug(
        '[OpenClawRuntime] kept the settled error status — this transition does not clear it.',
        `Session ${sessionId}.`,
        `Attempted ${status}.`,
      );
      return false;
    }
    this.store.updateSession(sessionId, { status });
    return true;
  }

  private emitActivity(
    sessionId: string,
    stage: CoworkActivityEvent['stage'],
    runId?: string,
  ): void {
    this.emit('activity', {
      sessionId,
      ...(runId ? { runId } : {}),
      stage,
      timestamp: Date.now(),
    } satisfies CoworkActivityEvent);
  }

  private emitContextMaintenance(sessionId: string, active: boolean): void {
    console.log(`[OpenClawRuntime] context maintenance ${active ? 'started' : 'ended'} for session ${sessionId}.`);
    this.emit('contextMaintenance', sessionId, active);
  }

  private refreshContinuityCapsule(
    sessionId: string,
    source: ContinuityCapsuleSourceValue,
    options: {
      sourceMessageId?: string;
      compactedAt?: number;
    } = {},
  ): void {
    try {
      if (
        typeof this.store.getSession !== 'function'
        || typeof this.store.getContinuityCapsule !== 'function'
        || typeof this.store.upsertContinuityCapsule !== 'function'
      ) {
        return;
      }
      const session = this.store.getSession(sessionId);
      if (!session) {
        console.debug(`[CoworkContinuityCapsule] skipped refresh because session ${sessionId} was not found.`);
        return;
      }
      const previous = this.store.getContinuityCapsule(sessionId);
      const capsule = buildCoworkContinuityCapsule({
        sessionId,
        messages: session.messages,
        previous,
        source,
        ...(options.sourceMessageId ? { sourceMessageId: options.sourceMessageId } : {}),
        ...(options.compactedAt ? { compactedAt: options.compactedAt } : {}),
      });
      this.store.upsertContinuityCapsule(sessionId, capsule);
      const logMessage = [
        `[CoworkContinuityCapsule] refreshed capsule for session ${sessionId}.`,
        `Source ${source}.`,
        `Revision ${capsule.revision}.`,
        `Touched files ${capsule.touchedFiles.length}.`,
        `Next steps ${capsule.nextSteps.length}.`,
      ] as const;
      if (source === ContinuityCapsuleSource.PreCompaction || source === ContinuityCapsuleSource.PostCompaction) {
        console.log(...logMessage);
      } else {
        console.debug(...logMessage);
      }
    } catch (error) {
      console.warn(`[CoworkContinuityCapsule] failed to refresh capsule for session ${sessionId}:`, error);
    }
  }

  private buildContinuityCapsuleBridge(sessionId: string): string {
    try {
      if (typeof this.store.getContinuityCapsule !== 'function') {
        return '';
      }
      const capsule = this.store.getContinuityCapsule(sessionId);
      if (!capsule?.lastCompactedAt) {
        return '';
      }
      const shouldInjectFullBridge = this.continuityFullBridgeCompactedAtBySession.get(sessionId) !== capsule.lastCompactedAt;
      const bridge = shouldInjectFullBridge
        ? formatCoworkContinuityCapsuleBridge(capsule)
        : formatCoworkMiniContinuityCapsuleBridge(capsule);
      if (!bridge.trim()) {
        return '';
      }
      if (shouldInjectFullBridge) {
        this.continuityFullBridgeCompactedAtBySession.set(sessionId, capsule.lastCompactedAt);
      }
      console.debug(
        `[CoworkContinuityCapsule] injected capsule bridge for session ${sessionId}.`,
        `Mode ${shouldInjectFullBridge ? 'full' : 'mini'}.`,
        `Revision ${capsule.revision}.`,
        `Bridge length ${bridge.length}.`,
      );
      return bridge;
    } catch (error) {
      console.warn(`[CoworkContinuityCapsule] failed to build capsule bridge for session ${sessionId}; continuing without it.`, error);
      return '';
    }
  }

  private async buildWorkspaceRehydrationBridge(sessionId: string): Promise<string> {
    try {
      if (typeof this.store.getSession !== 'function' || typeof this.store.getContinuityCapsule !== 'function') {
        return '';
      }
      const session = this.store.getSession(sessionId);
      const capsule = this.store.getContinuityCapsule(sessionId);
      const compactedAt = capsule?.lastCompactedAt;
      if (!compactedAt || this.workspaceRehydrationBridgeCompactedAtBySession.get(sessionId) === compactedAt) {
        return '';
      }
      const bridge = await buildCoworkWorkspaceRehydrationBridge({
        sessionId,
        cwd: session?.cwd,
        capsule,
      });
      this.workspaceRehydrationBridgeCompactedAtBySession.set(sessionId, compactedAt);
      if (!bridge.trim()) {
        return '';
      }
      console.debug(
        `[CoworkWorkspaceRehydration] injected workspace bridge for session ${sessionId}.`,
        `Bridge length ${bridge.length}.`,
      );
      return bridge;
    } catch (error) {
      console.warn(`[CoworkWorkspaceRehydration] failed to build workspace bridge for session ${sessionId}; continuing without it.`, error);
      return '';
    }
  }

  private buildTopKEvidenceBridge(sessionId: string, prompt: string): string {
    try {
      if (typeof this.store.getSession !== 'function' || typeof this.store.getContinuityCapsule !== 'function') {
        return '';
      }
      const session = this.store.getSession(sessionId, 300);
      const capsule = this.store.getContinuityCapsule(sessionId);
      if (!session || !capsule?.lastCompactedAt) {
        return '';
      }
      const result = buildCoworkTopKEvidenceBridgeResult({
        sessionId,
        messages: session.messages,
        prompt,
        capsule,
      });
      const bridge = result.bridge;
      if (!bridge.trim()) {
        return '';
      }
      console.debug(
        `[CoworkTopKEvidence] injected retrieved evidence bridge for session ${sessionId}.`,
        `Candidates ${result.diagnostics.candidateCount}.`,
        `Matched ${result.diagnostics.matchedCount}.`,
        `Injected ${result.diagnostics.injectedCount}.`,
        `Bridge length ${result.diagnostics.bridgeLength}.`,
      );
      return bridge;
    } catch (error) {
      console.warn(`[CoworkTopKEvidence] failed to build evidence bridge for session ${sessionId}; continuing without it.`, error);
      return '';
    }
  }

  private isWaitingForRecoverableFollowup(turn: ActiveTurn): boolean {
    return Boolean(
      turn.hasContextMaintenanceTool
      || turn.hasContextCompactionEvent
      || turn.pendingRecoverableFollowup
      || turn.pendingOpenClawRetry
      || turn.pendingVisibleFinalContinuation
      || turn.finalCompletionFlushOnLifecycleEnd === false
    );
  }

  private clearContextMaintenanceState(sessionId: string, turn: ActiveTurn, reason: string): void {
    const wasActive = this.isWaitingForRecoverableFollowup(turn);
    turn.hasContextMaintenanceTool = false;
    turn.hasContextCompactionEvent = false;
    turn.pendingRecoverableFollowup = false;
    turn.pendingOpenClawRetry = false;
    turn.pendingVisibleFinalContinuation = false;
    turn.pendingThinkingOnlyHint = false;
    if (wasActive) {
      this.emitContextMaintenance(sessionId, false);
      console.debug(`[OpenClawRuntime] context maintenance ended because ${reason}.`);
    }
  }

  private getLocalTurnToolWork(sessionId: string): { hasToolWork: boolean; toolResultChars: number } {
    const session = this.store.getSession(sessionId);
    if (!session) {
      return { hasToolWork: false, toolResultChars: 0 };
    }

    let lastUserIdx = -1;
    for (let i = session.messages.length - 1; i >= 0; i--) {
      if (session.messages[i].type === 'user') {
        lastUserIdx = i;
        break;
      }
    }

    const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
    let hasToolWork = false;
    let toolResultChars = 0;
    for (let i = startIdx; i < session.messages.length; i++) {
      const message = session.messages[i];
      if (message.type === 'tool_use') {
        hasToolWork = true;
        continue;
      }
      if (message.type === 'tool_result') {
        hasToolWork = true;
        toolResultChars += message.content.length;
      }
    }

    return { hasToolWork, toolResultChars };
  }

  /**
   * 本轮是否跑过**具备写盘/执行能力**的工具 —— 只在「模型宣称文件已保存」时用来核对。
   *
   * 2026-10-29 客户机 23265 现场：会话 ed3e0f60 第一轮只调了 `web_search` / `web_fetch`，
   * 却在收尾里写「文件已保存至 C:\Users\23265\Desktop\NextWork\…md」，用户不追问就永远
   * 没有这个文件。判「有没有写过东西」不能看 `hasTurnToolWork` —— 那个只判「有没有工具
   * 工作」，搜索也是工具工作，现场那一轮它是 true。
   *
   * 扫法与 `getLocalTurnToolWork` 一致（从上一条 user 消息往后扫 `session.messages`），
   * 因为工具名**只存在 `message.metadata.toolName`**：`ActiveTurn` 上只有
   * `toolUseMessageIdByToolCallId` 这类 id 映射，没有名字。历史回填出来的 tool_use 也走
   * 同一条 addMessage 落库路径（metadata.toolName 由 call.toolName 写入），所以扫库能
   * 覆盖「流式工具事件」与「回填可见工具」两条来源。
   *
   * ⚠️ 判据刻意**宽**（shell/exec 类都算写过）：这里多认一个工具，最坏只是把一次谎报
   * 放过（退化成现在的行为）；少认一个，会把「模型用 bash 写文件、确实写成功了」的正常
   * 轮次白追一轮。谎报判宽/漏判错的方向与 `looksLikeUnbackedFileWriteClaim` 相反。
   */
  private hasTurnDiskWriteCapableToolCall(sessionId: string): boolean {
    const session = this.store.getSession(sessionId);
    if (!session) return false;

    let lastUserIdx = -1;
    for (let i = session.messages.length - 1; i >= 0; i--) {
      if (session.messages[i].type === 'user') {
        lastUserIdx = i;
        break;
      }
    }

    const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
    for (let i = startIdx; i < session.messages.length; i++) {
      const message = session.messages[i];
      if (message.type !== 'tool_use') continue;
      const metadata = isRecord(message.metadata) ? message.metadata : {};
      const toolName = typeof metadata.toolName === 'string'
        ? metadata.toolName.trim().toLowerCase()
        : '';
      if (toolName && DISK_WRITE_CAPABLE_TOOL_NAMES.has(toolName)) return true;
    }
    return false;
  }

  private hasTurnToolWork(sessionId: string, turn: ActiveTurn): boolean {
    return turn.toolUseMessageIdByToolCallId.size > 0
      || turn.toolResultMessageIdByToolCallId.size > 0
      || turn.toolResultTextByToolCallId.size > 0
      || turn.lastHistoryHadToolWork === true
      || this.getLocalTurnToolWork(sessionId).hasToolWork;
  }

  private getTurnToolResultCharCount(sessionId: string, turn: ActiveTurn): number {
    let total = 0;
    for (const text of turn.toolResultTextByToolCallId.values()) {
      total += text.length;
    }
    const localToolWork = this.getLocalTurnToolWork(sessionId);
    total = Math.max(total, localToolWork.toolResultChars);
    total = Math.max(total, turn.lastHistoryToolResultCharCount ?? 0);
    return total;
  }

  private shouldWaitForVisibleFinalContinuation(
    sessionId: string,
    turn: ActiveTurn,
    finalText: string,
    options: { forceForEmptyFinal?: boolean } = {},
  ): { wait: boolean; reason: string; toolResultChars: number; graceMs: number } {
    const visibleText = finalText.trim();
    const toolResultChars = this.getTurnToolResultCharCount(sessionId, turn);
    const hasToolWork = this.hasTurnToolWork(sessionId, turn);

    if (!visibleText || !hasToolWork) {
      return {
        wait: false,
        reason: 'not a visible tool final risk',
        toolResultChars,
        graceMs: OpenClawRuntimeAdapter.CHAT_FINAL_COMPLETION_GRACE_MS,
      };
    }

    const hasMaintenanceSignal = Boolean(
      turn.hasContextCompactionEvent
      || turn.hasContextMaintenanceTool
      || turn.pendingRecoverableFollowup
      || turn.pendingOpenClawRetry
      || turn.pendingVisibleFinalContinuation
    );
    if (hasMaintenanceSignal) {
      return {
        wait: true,
        reason: 'context maintenance signal is active',
        toolResultChars,
        graceMs: OpenClawRuntimeAdapter.VISIBLE_FINAL_CONTINUATION_GRACE_MS,
      };
    }

    if (options.forceForEmptyFinal) {
      return {
        wait: true,
        reason: 'empty final recovered short history text after tool work',
        toolResultChars,
        graceMs: OpenClawRuntimeAdapter.VISIBLE_FINAL_CONTINUATION_GRACE_MS,
      };
    }

    const isShortVisibleFinal = visibleText.length <= OpenClawRuntimeAdapter.VISIBLE_FINAL_SHORT_TEXT_CHAR_THRESHOLD;
    const hasLargeToolResults = toolResultChars >= OpenClawRuntimeAdapter.VISIBLE_FINAL_TOOL_RESULT_CHAR_THRESHOLD;
    if (isShortVisibleFinal && hasLargeToolResults) {
      return {
        wait: true,
        reason: 'short visible final followed large tool results',
        toolResultChars,
        graceMs: OpenClawRuntimeAdapter.VISIBLE_FINAL_LARGE_TOOL_CONFIRMATION_GRACE_MS,
      };
    }

    return {
      wait: false,
      reason: 'visible final does not look recoverable',
      toolResultChars,
      graceMs: OpenClawRuntimeAdapter.CHAT_FINAL_COMPLETION_GRACE_MS,
    };
  }

  private shouldWaitForLifecycleFallbackContinuation(
    sessionId: string,
    turn: ActiveTurn,
  ): {
      wait: boolean;
      reason: string;
      graceMs: number;
      pendingThinkingOnlyHint?: boolean;
      pendingVisibleFinalContinuation?: boolean;
      toolResultChars: number;
      visibleTextLen: number;
    } {
    const toolResultChars = this.getTurnToolResultCharCount(sessionId, turn);
    if (!this.hasTurnToolWork(sessionId, turn)) {
      return {
        wait: false,
        reason: 'fallback turn has no tool work',
        graceMs: OpenClawRuntimeAdapter.CHAT_FINAL_COMPLETION_GRACE_MS,
        toolResultChars,
        visibleTextLen: 0,
      };
    }

    const visibleText = (turn.currentAssistantSegmentText.trim() || turn.currentText.trim());
    if (!visibleText) {
      return {
        wait: true,
        reason: 'missing chat.final after tool work',
        graceMs: OpenClawRuntimeAdapter.SILENT_MAINTENANCE_FOLLOWUP_GRACE_MS,
        pendingThinkingOnlyHint: true,
        toolResultChars,
        visibleTextLen: 0,
      };
    }

    const visibleRisk = this.shouldWaitForVisibleFinalContinuation(sessionId, turn, visibleText);
    if (visibleRisk.wait) {
      return {
        wait: true,
        reason: `missing chat.final lifecycle fallback: ${visibleRisk.reason}`,
        graceMs: visibleRisk.graceMs,
        pendingVisibleFinalContinuation: true,
        toolResultChars: visibleRisk.toolResultChars,
        visibleTextLen: visibleText.length,
      };
    }

    return {
      wait: false,
      reason: visibleRisk.reason,
      graceMs: OpenClawRuntimeAdapter.CHAT_FINAL_COMPLETION_GRACE_MS,
      toolResultChars: visibleRisk.toolResultChars,
      visibleTextLen: visibleText.length,
    };
  }

  private waitForRecoverableOpenClawRetry(
    sessionId: string,
    turn: ActiveTurn,
    runId: string,
    options: {
      reason: string;
      graceMs: number;
      pendingThinkingOnlyHint?: boolean;
      pendingVisibleFinalContinuation?: boolean;
    },
  ): void {
    if (this.activeTurns.get(sessionId) !== turn || turn.stopRequested) {
      console.debug(
        '[OpenClawRuntime] skipped recoverable follow-up wait for stale turn.',
        `sessionId=${sessionId}`,
        `runId=${runId}`,
        `reason=${options.reason}`,
      );
      return;
    }

    turn.pendingRecoverableFollowup = true;
    turn.pendingOpenClawRetry = true;
    turn.lastRecoverableFinalAtMs = Date.now();
    if (options.pendingThinkingOnlyHint) {
      turn.pendingThinkingOnlyHint = true;
    }
    if (options.pendingVisibleFinalContinuation) {
      turn.pendingVisibleFinalContinuation = true;
    }
    // 预热 ping 轮对 store / renderer 零可见（契约与出口清单见 isPrewarmTurnActive）。
    if (!this.isPrewarmTurnActive(turn)) {
      this.store.updateSession(sessionId, { status: 'running' });
      this.emitSessionStatus(sessionId, 'running');
      this.emitContextMaintenance(sessionId, true);
    }
    this.deferChatFinalCompletion(sessionId, turn, runId, {
      graceMs: options.graceMs,
      flushOnLifecycleEnd: false,
      allowLateContinuation: true,
    });
    console.debug(
      '[OpenClawRuntime] delayed chat.final while waiting for OpenClaw retry.',
      `sessionId=${sessionId}`,
      `runId=${runId}`,
      `reason=${options.reason}`,
    );
  }

  private readNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
      }
    }
    return undefined;
  }

  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private isGatewayRequestTimeout(error: unknown, method?: string): boolean {
    const message = this.getErrorMessage(error);
    if (method) {
      return new RegExp(`gateway request timeout for ${method.replace('.', '\\.')}`, 'i').test(message);
    }
    return /gateway request timeout for /i.test(message);
  }

  private isGatewayRpcDegraded(now = Date.now()): boolean {
    if (this.gatewayRpcHealth.degradedUntil <= now) {
      return false;
    }
    return true;
  }

  private markGatewayRpcTimeout(method: string, error: unknown): void {
    const now = Date.now();
    const consecutiveTimeouts = this.gatewayRpcHealth.consecutiveTimeouts + 1;
    this.gatewayRpcHealth = {
      degradedUntil: now + OpenClawRuntimeAdapter.GATEWAY_RPC_DEGRADED_MS,
      consecutiveTimeouts,
      lastTimeoutMethod: method,
      lastTimeoutAt: now,
    };
    console.warn(`[OpenClawRuntime] gateway RPC timed out for ${method}; session RPCs are degraded for ${OpenClawRuntimeAdapter.GATEWAY_RPC_DEGRADED_MS}ms:`, error);
  }

  private markGatewayRpcSuccess(): void {
    if (this.gatewayRpcHealth.consecutiveTimeouts === 0 && this.gatewayRpcHealth.degradedUntil <= Date.now()) {
      return;
    }
    this.gatewayRpcHealth = {
      degradedUntil: 0,
      consecutiveTimeouts: 0,
    };
  }

  private recordGatewayRpcFailure(method: string, error: unknown): void {
    if (this.isGatewayRequestTimeout(error, method)) {
      this.markGatewayRpcTimeout(method, error);
    }
  }

  private async requestSessionPatchWithProfile(options: {
    sessionId: string;
    sessionKey: string;
    patch: OpenClawSessionPatch;
    source: string;
    reason: string;
    timeoutMs?: number;
  }): Promise<OpenClawSessionPatchGatewayResult | undefined> {
    const { sessionId, sessionKey, patch, source, reason } = options;
    const timeoutMs = options.timeoutMs ?? OpenClawRuntimeAdapter.SESSION_PATCH_TIMEOUT_MS;
    const patchKeys = Object.entries(patch)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key);
    const model = typeof patch.model === 'string' && patch.model ? patch.model : '-';
    const startedAtMs = Date.now();

    console.debug(
      '[OpenClawRuntime] sessions.patch started.',
      `Session ${sessionId}.`,
      `OpenClaw key ${sessionKey}.`,
      `Reason ${reason}.`,
      `Source ${source}.`,
      `Patch fields ${patchKeys.join(',') || 'none'}.`,
      `Model ${model}.`,
      `Timeout ${timeoutMs}ms.`,
    );

    let response: OpenClawSessionPatchGatewayResult | undefined;
    try {
      const client = this.requireGatewayClient();
      response = await client.request<OpenClawSessionPatchGatewayResult>('sessions.patch', {
        key: sessionKey,
        ...patch,
      }, { timeoutMs });
    } catch (error) {
      const elapsedMs = Date.now() - startedAtMs;
      console.warn(
        `[OpenClawRuntime] sessions.patch failed after ${elapsedMs}ms.`,
        `Session ${sessionId}.`,
        `OpenClaw key ${sessionKey}.`,
        `Reason ${reason}.`,
        `Source ${source}.`,
        `Patch fields ${patchKeys.join(',') || 'none'}.`,
        `Model ${model}.`,
        `Timeout ${timeoutMs}ms.`,
        error,
      );
      throw error;
    }

    const elapsedMs = Date.now() - startedAtMs;
    const message = elapsedMs >= OpenClawRuntimeAdapter.SESSION_PATCH_SLOW_LOG_MS
      ? `[OpenClawRuntime] sessions.patch completed slowly in ${elapsedMs}ms.`
      : `[OpenClawRuntime] sessions.patch completed in ${elapsedMs}ms.`;
    const details = [
      `Session ${sessionId}.`,
      `OpenClaw key ${sessionKey}.`,
      `Reason ${reason}.`,
      `Source ${source}.`,
      `Patch fields ${patchKeys.join(',') || 'none'}.`,
      `Model ${model}.`,
      `Timeout ${timeoutMs}ms.`,
    ];
    if (elapsedMs >= OpenClawRuntimeAdapter.SESSION_PATCH_SLOW_LOG_MS) {
      console.warn(message, ...details);
    } else {
      console.debug(message, ...details);
    }
    return response;
  }

  private resetGatewayRpcHealth(): void {
    this.gatewayRpcHealth = {
      degradedUntil: 0,
      consecutiveTimeouts: 0,
    };
  }

  private getConfirmedSessionModelPatch(
    sessionId: string,
    sessionKey: string,
    model: string,
    source: SessionModelPatchSource,
    /** 0918 断点 B：产品档原值，内部 resolve 成引擎档后与确认态比对。 */
    thinkingLevel?: string,
  ): SessionModelPatchState | null {
    const state = this.sessionModelPatchStateBySession.get(sessionId);
    if (!state) return null;
    if (state.model !== model || state.sessionKey !== sessionKey || state.source !== source) {
      return null;
    }
    // 空值归一到 undefined（resolve 对空串原样返回 ''，不归一会让
    // undefined !== '' 恒真，confirmed-skip 整体失效）。
    const resolvedThinkingLevel = thinkingLevel
      ? (resolveOpenClawThinkingLevelForModel(model, thinkingLevel) || undefined)
      : undefined;
    if (state.thinkingLevel !== resolvedThinkingLevel) {
      return null;
    }
    if (Date.now() - state.confirmedAt > OpenClawRuntimeAdapter.SESSION_MODEL_PATCH_CONFIRMED_TTL_MS) {
      this.sessionModelPatchStateBySession.delete(sessionId);
      return null;
    }
    return state;
  }

  private rememberSessionModelPatch(
    sessionId: string,
    sessionKey: string,
    model: string,
    source: SessionModelPatchSource,
    /** 0918 断点 B：resolve 后的引擎思考档（与 patch 出去的值同源）。 */
    thinkingLevel?: string,
  ): void {
    this.sessionModelPatchStateBySession.set(sessionId, {
      model,
      sessionKey,
      source,
      confirmedAt: Date.now(),
      ...(thinkingLevel ? { thinkingLevel } : {}),
    });
  }

  private resolveContextUsageStatus(percent: number | undefined): CoworkContextUsage['status'] {
    if (percent === undefined) return 'unknown';
    if (percent >= 90) return 'danger';
    if (percent >= 70) return 'warning';
    return 'normal';
  }

  private async listGatewaySessionsForUsage(options: {
    activeMinutes?: number;
    limit?: number;
    search?: string;
    timeoutMs?: number;
  } = {}): Promise<Record<string, unknown>[]> {
    const client = this.gatewayClient;
    if (!client) return [];
    if (this.isGatewayRpcDegraded()) {
      console.debug('[OpenClawRuntime] skipped context usage session lookup because gateway session RPCs are degraded.');
      return [];
    }
    const params: Record<string, unknown> = {
      limit: options.limit ?? OpenClawRuntimeAdapter.CONTEXT_USAGE_LIST_LIMIT,
    };
    if (typeof options.activeMinutes === 'number') {
      params.activeMinutes = options.activeMinutes;
    }
    if (options.search?.trim()) {
      params.search = options.search.trim();
    }
    const timeoutMs = options.timeoutMs ?? OpenClawRuntimeAdapter.CONTEXT_USAGE_LIST_TIMEOUT_MS;
    const inFlightKey = JSON.stringify({ ...params, timeoutMs });
    const existing = this.contextUsageListInFlight.get(inFlightKey);
    if (existing) {
      return existing;
    }
    let request: Promise<Record<string, unknown>[]>;
    request = client.request<{ sessions?: unknown[] }>('sessions.list', {
      ...params,
    }, { timeoutMs })
      .then((result) => {
        this.markGatewayRpcSuccess();
        const sessions = result?.sessions;
        return Array.isArray(sessions)
          ? sessions.filter(isRecord) as Record<string, unknown>[]
          : [];
      })
      .catch((error) => {
        this.recordGatewayRpcFailure('sessions.list', error);
        throw error;
      })
      .finally(() => {
        if (this.contextUsageListInFlight.get(inFlightKey) === request) {
          this.contextUsageListInFlight.delete(inFlightKey);
        }
      });
    this.contextUsageListInFlight.set(inFlightKey, request);
    return request;
  }

  private buildContextUsageFromSessionRow(sessionId: string, row: Record<string, unknown>): CoworkContextUsage {
    const sessionKey = typeof row.key === 'string' ? row.key : undefined;
    const contextTokens = this.readNumber(row, ['contextTokens', 'contextWindow']);
    const usedTokens = this.readNumber(row, ['totalTokens', 'tokenCount', 'tokens', 'inputTokens']);
    const compactionCount = this.readNumber(row, ['compactionCheckpointCount']);
    const latestCheckpoint = isRecord(row.latestCompactionCheckpoint)
      ? row.latestCompactionCheckpoint as Record<string, unknown>
      : undefined;
    const percent = usedTokens !== undefined && contextTokens && contextTokens > 0
      ? Math.min(Math.round((usedTokens / contextTokens) * 100), 100)
      : undefined;

    if (sessionKey && typeof contextTokens === 'number') {
      this.sessionContextTokensCache.set(sessionKey, contextTokens);
    }
    this.syncGoalFromSessionRow(row);

    return {
      sessionId,
      ...(sessionKey ? { sessionKey } : {}),
      ...(usedTokens !== undefined ? { usedTokens } : {}),
      ...(contextTokens !== undefined ? { contextTokens } : {}),
      ...(percent !== undefined ? { percent } : {}),
      ...(compactionCount !== undefined ? { compactionCount } : {}),
      status: this.resolveContextUsageStatus(percent),
      ...(typeof latestCheckpoint?.checkpointId === 'string'
        ? { latestCompactionCheckpointId: latestCheckpoint.checkpointId }
        : {}),
      ...(typeof latestCheckpoint?.reason === 'string'
        ? { latestCompactionReason: latestCheckpoint.reason }
        : {}),
      ...(typeof latestCheckpoint?.createdAt === 'number'
        ? { latestCompactionCreatedAt: latestCheckpoint.createdAt }
        : {}),
      ...(typeof row.model === 'string' ? { model: row.model } : {}),
      updatedAt: Date.now(),
    };
  }

  private syncGoalFromSessionRow(row: Record<string, unknown>): void {
    if (!Object.prototype.hasOwnProperty.call(row, 'goal')) return;
    const sessionKey = typeof row.key === 'string' ? row.key.trim() : '';
    if (!sessionKey) return;
    const sessionId = this.resolveSessionIdBySessionKey(sessionKey)
      ?? this.resolveLocalSessionIdFromGatewaySessionKey(sessionKey);
    if (!sessionId) return;

    const goal = normalizeCoworkGoal(row.goal);
    this.rememberSessionKey(sessionId, sessionKey);
    this.emitGoalUpdateIfChanged(sessionId, goal);
  }

  private emitGoalUpdateIfChanged(sessionId: string, goal: CoworkGoal | null): void {
    const snapshot = goal ? JSON.stringify(goal) : '';
    if (this.goalSnapshotBySessionId.get(sessionId) === snapshot) return;
    this.goalSnapshotBySessionId.set(sessionId, snapshot);
    try {
      this.store.updateSession(sessionId, { goal }, { touchUpdatedAt: false });
    } catch (error) {
      console.warn(`[OpenClawRuntime] failed to persist goal display cache for session ${sessionId}; continuing with streamed update.`, error);
    }
    console.debug(
      `[OpenClawRuntime] goal update for session ${sessionId}: status=${goal?.status ?? 'none'}, hasGoal=${goal ? 'yes' : 'no'}.`,
    );
    this.emit('goalUpdate', sessionId, goal);
  }

  private addGoalSettingUserMessageFromCommand(
    sessionId: string,
    command: { action: OpenClawGoalCommandAction; text: string },
  ): void {
    if (!GOAL_BOOTSTRAP_ACTIONS.has(command.action) || !command.text.trim()) return;
    const goalCommand = `/goal ${command.action} ${command.text.trim()}`;
    const metadata = buildGoalSettingMessageMetadata(goalCommand);
    const userMessage = this.store.addMessage(sessionId, {
      type: 'user',
      content: command.text.trim(),
      ...(metadata ? { metadata } : {}),
    });
    this.refreshContinuityCapsule(sessionId, ContinuityCapsuleSource.UserMessage, {
      sourceMessageId: userMessage.id,
    });
    console.debug(
      '[OpenClawRuntime] persisted goal setting user message.',
      `Session ${sessionId}.`,
      `Action ${command.action}.`,
    );
    this.emit('message', sessionId, userMessage);
  }

  async getContextUsage(sessionId: string): Promise<CoworkContextUsage | null> {
    const existing = this.contextUsageInFlightBySession.get(sessionId);
    if (existing) {
      return existing;
    }
    let request: Promise<CoworkContextUsage | null>;
    request = this.resolveContextUsage(sessionId).finally(() => {
      if (this.contextUsageInFlightBySession.get(sessionId) === request) {
        this.contextUsageInFlightBySession.delete(sessionId);
      }
    });
    this.contextUsageInFlightBySession.set(sessionId, request);
    return request;
  }

  private async resolveContextUsage(sessionId: string): Promise<CoworkContextUsage | null> {
    const interactiveSessionKey = this.resolveInteractiveSessionKey(sessionId);
    if (!interactiveSessionKey) return null;
    const session = this.store.getSession(sessionId);
    const isIdleScheduledSession = Boolean(
      session?.scheduledTaskId?.trim() && !this.activeTurns.has(sessionId),
    );
    const keys = isIdleScheduledSession
      ? [interactiveSessionKey]
      : [
          interactiveSessionKey,
          ...this.getSessionKeysForSession(sessionId)
            .filter((key) => key !== interactiveSessionKey),
        ];
    const startedAt = Date.now();

    for (const key of keys) {
      try {
        const rows = await this.listGatewaySessionsForUsage({
          search: key,
          limit: 5,
          timeoutMs: OpenClawRuntimeAdapter.CONTEXT_USAGE_TARGETED_TIMEOUT_MS,
        });
        const row = rows.find(item => item.key === key);
        if (row) {
          console.log(`[OpenClawRuntime] context usage was resolved by targeted lookup for session ${sessionId} in ${Date.now() - startedAt}ms.`);
          return this.buildContextUsageFromSessionRow(sessionId, row);
        }
      } catch (error) {
        console.warn(`[OpenClawRuntime] context usage lookup failed for session ${sessionId}; returning no usage.`, error);
        return null;
      }
    }
    console.debug(`[OpenClawRuntime] context usage was unavailable for session ${sessionId} after ${Date.now() - startedAt}ms.`);
    return null;
  }

  async compactContext(sessionId: string): Promise<{ compacted: boolean; reason?: string; usage?: CoworkContextUsage | null }> {
    const client = this.requireGatewayClient();
    const sessionKey = this.resolveInteractiveSessionKey(sessionId);
    if (!sessionKey) {
      throw new Error(`Session ${sessionId} has no OpenClaw session key.`);
    }

    console.log(`[OpenClawRuntime] starting manual context compaction for session ${sessionId}.`);
    this.refreshContinuityCapsule(sessionId, ContinuityCapsuleSource.PreCompaction);
    const result = await client.request<Record<string, unknown>>('sessions.compact', {
      key: sessionKey,
    }, { timeoutMs: OpenClawRuntimeAdapter.MANUAL_COMPACTION_TIMEOUT_MS });
    const compacted = result?.compacted === true;
    const reason = typeof result?.reason === 'string' ? result.reason : undefined;
    const usage = await this.getContextUsage(sessionId);
    console.log(`[OpenClawRuntime] manual context compaction finished for session ${sessionId}, compacted=${compacted}, reason=${reason ?? 'none'}.`);
    if (compacted) {
      this.refreshContinuityCapsule(sessionId, ContinuityCapsuleSource.PostCompaction, {
        compactedAt: Date.now(),
      });
    }
    void this.logContextCompactionDiagnostic({
      sessionId,
      sessionKey,
      mode: 'manual',
      ...(reason ? { reason } : {}),
      compacted,
    });
    return { compacted, ...(reason ? { reason } : {}), usage };
  }

  private async lookupLatestCompactionCheckpoint(
    client: GatewayClientLike,
    sessionKey: string,
    options: {
      beforeCreatedAt?: number;
      preferSummary?: boolean;
    } = {},
  ): Promise<OpenClawCompactionCheckpoint | null> {
    const listResult = await client.request<{ checkpoints?: OpenClawCompactionCheckpoint[] } | OpenClawCompactionCheckpoint[]>(
      'sessions.compaction.list',
      { key: sessionKey },
      { timeoutMs: 3_000 },
    );
    const checkpoints = Array.isArray(listResult)
      ? listResult
      : Array.isArray(listResult?.checkpoints)
        ? listResult.checkpoints
        : [];
    const eligibleCheckpoints = typeof options.beforeCreatedAt === 'number'
      ? checkpoints.filter((checkpoint) => (
        typeof checkpoint.createdAt === 'number' && checkpoint.createdAt <= options.beforeCreatedAt
      ))
      : checkpoints;
    const viableCheckpoints = eligibleCheckpoints
      .filter((checkpoint) => (
        typeof checkpoint?.summary === 'string'
        || typeof checkpoint?.checkpointId === 'string'
        || typeof checkpoint?.createdAt === 'number'
      ))
      .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0));
    const latest = options.preferSummary
      ? viableCheckpoints.find((checkpoint) => checkpoint.summary?.trim()) ?? viableCheckpoints[0]
      : viableCheckpoints[0];

    if (!latest) {
      return null;
    }

    if (!latest.summary?.trim() && latest.checkpointId) {
      const checkpoint = await client.request<OpenClawCompactionCheckpoint>(
        'sessions.compaction.get',
        { key: sessionKey, checkpointId: latest.checkpointId },
        { timeoutMs: 3_000 },
      );
      return {
        ...latest,
        ...checkpoint,
        checkpointId: checkpoint.checkpointId ?? latest.checkpointId,
        createdAt: checkpoint.createdAt ?? latest.createdAt,
      };
    }

    return latest;
  }

  private recordContextCompactionDiagnostic(diagnostic: ContextCompactionDiagnostic): void {
    console.log(
      `[OpenClawRuntime] recorded safe context compaction diagnostic for session ${diagnostic.sessionId}: `
      + `mode ${diagnostic.mode}, compacted ${diagnostic.compacted ?? 'unknown'}, `
      + `reason ${diagnostic.reason ?? 'none'}, checkpoint ${diagnostic.checkpointId ?? 'none'}, `
      + `created at ${diagnostic.checkpointCreatedAt ?? 'unknown'}, `
      + `summary length ${diagnostic.summaryChars ?? 0} characters, `
      + `has summary ${diagnostic.hasSummary}, `
      + `tokens ${diagnostic.tokensBefore ?? 'unknown'} to ${diagnostic.tokensAfter ?? 'unknown'}.`,
    );
  }

  private async logContextCompactionDiagnostic(input: ContextCompactionDiagnosticInput): Promise<void> {
    const sessionKey = input.sessionKey ?? this.resolveInteractiveSessionKey(input.sessionId);
    if (!sessionKey) {
      console.warn(`[OpenClawRuntime] skipped context compaction diagnostic for session ${input.sessionId} because no OpenClaw session key was available.`);
      return;
    }

    if (input.compacted === false) {
      this.recordContextCompactionDiagnostic({
        sessionId: input.sessionId,
        sessionKey,
        mode: input.mode,
        ...(input.reason ? { reason: input.reason } : {}),
        summaryChars: 0,
        hasSummary: false,
        compacted: false,
        updatedAt: Date.now(),
      });
      return;
    }

    const client = this.gatewayClient;
    if (!client) {
      console.debug(`[OpenClawRuntime] skipped context compaction diagnostic for session ${input.sessionId} because the gateway client is unavailable.`);
      return;
    }

    try {
      const checkpoint = await this.lookupLatestCompactionCheckpoint(client, sessionKey);
      const summary = typeof checkpoint?.summary === 'string' ? checkpoint.summary.trim() : '';
      this.recordContextCompactionDiagnostic({
        sessionId: input.sessionId,
        sessionKey,
        mode: input.mode,
        reason: input.reason ?? checkpoint?.reason,
        checkpointId: checkpoint?.checkpointId,
        checkpointCreatedAt: checkpoint?.createdAt,
        tokensBefore: checkpoint?.tokensBefore,
        tokensAfter: checkpoint?.tokensAfter,
        summaryChars: summary.length,
        hasSummary: summary.length > 0,
        compacted: input.compacted,
        updatedAt: Date.now(),
      });
    } catch (error) {
      console.warn(`[OpenClawRuntime] context compaction diagnostic lookup failed for session ${input.sessionId}; continuing without checkpoint metadata.`, error);
    }
  }

  async getForkCompactionSummary(sessionId: string, beforeCreatedAt?: number): Promise<CoworkForkCompactionSummary | null> {
    const client = this.gatewayClient;
    if (!client) {
      console.debug(`[OpenClawRuntime] skipped fork compaction lookup for session ${sessionId} because the gateway client is unavailable.`);
      return null;
    }

    for (const sessionKey of this.getSessionKeysForSession(sessionId)) {
      try {
        const checkpoint = await this.lookupLatestCompactionCheckpoint(client, sessionKey, {
          beforeCreatedAt,
          preferSummary: true,
        });
        if (!checkpoint) {
          continue;
        }

        const summary = checkpoint.summary?.trim();
        if (!summary) {
          continue;
        }

        const truncated = summary.length > FORK_COMPACTION_SUMMARY_MAX_CHARS;
        console.log(`[OpenClawRuntime] found a compaction checkpoint for forked session ${sessionId}.`);
        return {
          summary: truncated ? summary.slice(0, FORK_COMPACTION_SUMMARY_MAX_CHARS) : summary,
          sessionKey,
          ...(checkpoint.checkpointId ? { checkpointId: checkpoint.checkpointId } : {}),
          ...(checkpoint.reason ? { reason: checkpoint.reason } : {}),
          ...(typeof checkpoint.createdAt === 'number' ? { createdAt: checkpoint.createdAt } : {}),
          ...(typeof checkpoint.tokensBefore === 'number' ? { tokensBefore: checkpoint.tokensBefore } : {}),
          ...(typeof checkpoint.tokensAfter === 'number' ? { tokensAfter: checkpoint.tokensAfter } : {}),
          ...(truncated ? { truncated } : {}),
        };
      } catch (error) {
        console.warn(`[OpenClawRuntime] fork compaction lookup failed for session ${sessionId}; continuing without a summary.`, error);
        return null;
      }
    }

    console.debug(`[OpenClawRuntime] no compaction checkpoint was available for forked session ${sessionId}.`);
    return null;
  }

  private getContextWindowForModel(modelId: string): number | undefined {
    if (!this.contextWindowCacheLoaded) {
      this.contextWindowCacheLoaded = true;
      try {
        const stateDir = this.engineManager.getStateDir();
        for (const agentDir of ['main', 'a']) {
          const modelsPath = path.join(stateDir, 'agents', agentDir, 'agent', 'models.json');
          if (!fs.existsSync(modelsPath)) continue;
          const config = JSON.parse(fs.readFileSync(modelsPath, 'utf-8'));
          if (config?.providers && typeof config.providers === 'object') {
            for (const provider of Object.values(config.providers) as any[]) {
              if (!Array.isArray(provider?.models)) continue;
              for (const m of provider.models) {
                if (typeof m?.id === 'string' && typeof m?.contextWindow === 'number') {
                  this.contextWindowCache.set(m.id, m.contextWindow);
                }
              }
            }
          }
        }
      } catch {
        // non-fatal
      }
    }
    if (this.contextWindowCache.has(modelId)) return this.contextWindowCache.get(modelId);
    const slashIdx = modelId.indexOf('/');
    if (slashIdx >= 0) {
      const bare = modelId.slice(slashIdx + 1);
      if (this.contextWindowCache.has(bare)) return this.contextWindowCache.get(bare);
    }
    return undefined;
  }

  private async refreshSessionContextTokens(sessionKey: string): Promise<number | undefined> {
    if (this.sessionContextTokensCache.has(sessionKey)) {
      return this.sessionContextTokensCache.get(sessionKey);
    }
    const client = this.gatewayClient;
    if (!client) return undefined;
    if (this.isGatewayRpcDegraded()) {
      console.debug('[OpenClawRuntime] skipped context token refresh because gateway session RPCs are degraded.');
      return undefined;
    }
    try {
      const result = await client.request<{ sessions?: unknown[] }>('sessions.list', {
        activeMinutes: 60, limit: 50,
      }, { timeoutMs: OpenClawRuntimeAdapter.CONTEXT_USAGE_LIST_TIMEOUT_MS });
      this.markGatewayRpcSuccess();
      const sessions = result?.sessions;
      if (Array.isArray(sessions)) {
        for (const row of sessions) {
          if (isRecord(row)) {
            const k = typeof (row as Record<string, unknown>).key === 'string'
              ? (row as Record<string, unknown>).key as string : '';
            if (k && typeof (row as Record<string, unknown>).contextTokens === 'number') {
              this.sessionContextTokensCache.set(k, (row as Record<string, unknown>).contextTokens as number);
            }
          }
        }
      }
      const resolved = this.sessionContextTokensCache.get(sessionKey);
      console.debug('[OpenClawRuntime] refreshSessionContextTokens:', sessionKey, resolved ? `contextTokens=${resolved}` : 'not found in sessions.list');
      return resolved;
    } catch (error) {
      this.recordGatewayRpcFailure('sessions.list', error);
      console.debug('[OpenClawRuntime] refreshSessionContextTokens failed:', sessionKey, error);
      return undefined;
    }
  }

  constructor(
    store: CoworkStore,
    engineManager: OpenClawEngineManager,
    options: OpenClawRuntimeAdapterOptions = {},
    subagentRunStore?: SubagentRunStore,
    subagentMessageStore?: SubagentMessageStore,
  ) {
    super();
    this.store = store;
    this.engineManager = engineManager;
    this.options = options;
    // Native 只读 Trace（P1/G3，默认 OFF）：L2-chain 影子 trace 的落盘目录，
    // userData/native-trace（自 model_router 移植；写失败只计数不抛）。
    try {
      setNativeTraceDir(path.join(app.getPath('userData'), 'native-trace'));
    } catch { /* dev tests without electron */ }
    this.thinkingController = new OpenClawThinkingController({
      store: this.store,
      emitMessage: (sessionId, message, beforeMessageId) => {
        this.emit('message', sessionId, message, beforeMessageId);
      },
      emitMessageUpdate: (sessionId, messageId, content, metadata) => {
        this.emit('messageUpdate', sessionId, messageId, content, metadata);
      },
      throttledStoreUpdate: (sessionId, messageId, content, metadata) => {
        this.throttledStoreUpdateMessage(sessionId, messageId, content, metadata);
      },
      throttledEmitMessageUpdate: (sessionId, messageId, content) => {
        this.throttledEmitMessageUpdate(sessionId, messageId, content);
      },
      flushPendingStoreUpdate: (sessionId, messageId) => {
        this.flushPendingStoreUpdate(sessionId, messageId);
      },
      clearPendingMessageUpdate: (messageId) => this.clearPendingMessageUpdate(messageId),
    });
    this.turnHistorySync = new OpenClawTurnHistorySync({
      getTurn: (sessionId) => {
        const turn = this.activeTurns.get(sessionId);
        return turn ? { sessionKey: turn.sessionKey, turnToken: turn.turnToken } : undefined;
      },
      requestHistory: async (sessionKey, limit) => {
        const client = this.gatewayClient;
        if (!client) return undefined;
        const history = await client.request<{ messages?: unknown[] }>('chat.history', {
          sessionKey,
          limit,
          maxChars: CHAT_HISTORY_TEXT_MAX_CHARS,
        }, { timeoutMs: 5_000 });
        return Array.isArray(history?.messages) ? history.messages : undefined;
      },
      handleThinkingHistory: (sessionId, messages) => {
        const turn = this.activeTurns.get(sessionId);
        if (turn) {
          collectGeneratedSkillCatalogReadIds(messages).forEach(toolCallId => (
            turn.generatedSkillCatalogReadToolCallIds.add(toolCallId)
          ));
          this.thinkingController.reconcile(
            sessionId,
            turn,
            sanitizeGeneratedSkillCatalogThinkingHistory(messages) as unknown[],
            false,
          );
        }
      },
      handleBackfillHistory: (sessionId, messages) => {
        this.handleIncrementalBackfillHistory(sessionId, messages);
      },
      handleSettleBackfillHistory: (sessionId, messages) => {
        const turn = this.activeTurns.get(sessionId);
        if (!turn) return;
        // settle 消化窗口（sessions_yield 之后）里引擎不广播 agent-events，
        // 用终态批量回填同一条物化管线做增量：syncToolResultsFromHistory 内含
        // syncVisibleToolUsesFromHistory + syncBackfillableToolsFromHistory，
        // 按已存在消息幂等，重复轮询安全。
        this.syncToolResultsFromHistory(sessionId, turn, messages);
      },
    });
    this.approvalController = new OpenClawApprovalController({
      getGatewayClient: () => this.gatewayClient,
      resolveSessionId: (sessionKey) => this.resolveApprovalSessionId(sessionKey),
      isSessionInStopCooldown: (sessionId) => this.isSessionInStopCooldown(sessionId),
      isManualStopSuppressed: (sessionId, sessionKey) => (
        this.manuallyStoppedSessions.has(sessionId) && isManagedSessionKey(sessionKey)
      ),
      sessionExists: (sessionId) => Boolean(this.store.getSession(sessionId)),
      isSessionActive: (sessionId) => this.isSessionActive(sessionId),
      continueSession: (sessionId, prompt) => this.continueSession(sessionId, prompt),
      emitPermissionRequest: (sessionId, request) => this.emit('permissionRequest', sessionId, request),
      emitPermissionResolved: (sessionId, requestId) => this.emit('permissionResolved', sessionId, requestId),
      emitError: (sessionId, error) => this.emit('error', sessionId, error),
    });
    this.subagentSessionMaterializer = new SubagentSessionMaterializer({
      store: this.store,
      rememberSessionKey: (sessionId, sessionKey) => this.rememberSessionKey(sessionId, sessionKey),
      markSessionHistoryUnsynced: (sessionId) => this.fullySyncedSessions.delete(sessionId),
      notifySessionsChanged: (sessionId) => this.notifySessionsChanged(sessionId),
      emitSessionStatus: (sessionId, status) => this.emitSessionStatus(sessionId, status),
      emitComplete: (sessionId, sessionKey) => this.emit('complete', sessionId, sessionKey),
      emitError: (sessionId, error) => this.emit('error', sessionId, error),
      resolveSessionIdBySessionKey: (sessionKey) => this.resolveSessionIdBySessionKey(sessionKey),
      syncSessionHistory: (sessionId, sessionKey) => this.syncSessionHistoryFromGateway(sessionId, sessionKey),
    });
    if (subagentRunStore) {
      this.subagentTracker = new SubagentTracker(
        subagentRunStore,
        subagentMessageStore ?? null,
        () => this.gatewayClient,
        (params) => this.subagentSessionMaterializer.materialize(params),
        (params) => this.subagentSessionMaterializer.shouldMaterialize(params),
      );
    } else {
      // Fallback: create a no-op tracker (should not happen in production)
      this.subagentTracker = new SubagentTracker(null as unknown as SubagentRunStore, null, () => this.gatewayClient);
    }
  }

  private normalizeModelRef(modelRef: string): string {
    const normalized = modelRef.trim();
    if (!normalized) return normalized;
    return this.options.normalizeModelRef?.(normalized) ?? normalized;
  }

  private notifySessionsChanged(sessionIds: string | readonly string[]): void {
    const normalizedSessionIds = Array.from(new Set(
      (Array.isArray(sessionIds) ? sessionIds : [sessionIds])
        .map(sessionId => sessionId.trim())
        .filter(Boolean),
    ));
    if (normalizedSessionIds.length === 0) return;

    const payload: CoworkSessionsChangedPayload = { sessionIds: normalizedSessionIds };
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(CoworkIpcChannel.SessionsChanged, payload);
      }
    }
  }

  private resolveAgentDefaultModelRef(session: CoworkSession): string {
    const agent = this.store.getAgent(session.agentId || 'main') as Agent | null;
    const rawModel = agent?.model?.trim() ?? '';
    return rawModel ? this.normalizeModelRef(rawModel) : '';
  }

  /**
   * True only when the session's modelOverride is a real user decision. The
   * UI pre-fills new sessions with the agent's current model as
   * modelOverride (CoworkView session creation) — a remembered default, not
   * a pick. Same comparison rule as the channel-sync model handling above.
   */
  private isSessionModelUserPicked(session: CoworkSession): boolean {
    const override = session.modelOverride?.trim();
    if (!override) return false;
    const agentDefault = this.resolveAgentDefaultModelRef(session);
    if (!agentDefault) return true;
    return this.normalizeModelRef(override) !== agentDefault;
  }

  /**
   * auto 会话在 turn 启动的模型同步阶段被网关拒掉时，返回下一个候选模型；
   * 不该换、换不了时返回 null（调用方回到原路径：报错）。
   *
   * 两种可判的拒绝形态，都是文本判据（见下面两行）：
   *   - "model not allowed" —— 网关侧不允许这个 ref（含陈旧 override）；
   *   - 注册表层 "Unknown model … no matching models.providers" —— 模型已被
   *     服务端下架（形态与判据见 isRetiredServerModelText 的注释）。
   *
   * 为什么不复用 isAutoFailoverEligibleError：那一层吃的是 chat.final 载荷里的
   * error metadata，而这里是 sessions.patch 的 RPC 错误，只有文本可判。
   *
   * 手选模型绝不换 —— 用户 2026-09-22 明确要求"非 auto 模式下用户选择了啥模型
   * 就展示啥模型，报错也展示"。
   *
   * ⚠️ 候选**只**来自路由链（resolveNextAutoFailoverModel：档位链按序取、去掉已
   * 试过的、按实时清单滤掉下架的），不许把用户手选的模型或非 auto 路径上的模型
   * 塞进来当候选。完整纪律见 coworkAutoFailover.ts 文件头的《改这条链路之前必读》。
   */
  private resolveStartupModelRejectionFailover(options: {
    session: CoworkSession;
    manualModelSelection?: boolean;
    failedModel: string;
    triedModels: string[];
    errorMessage: string;
  }): string | null {
    if (!isAutoFailoverEnabled() || !isEngineRouteTierEnabled()) return null;
    if (options.manualModelSelection === true) return null;
    if (this.isSessionModelUserPicked(options.session)) return null;
    if (
      !isModelNotAllowedError(options.errorMessage)
      && !isRetiredServerModelText(options.errorMessage)
    ) {
      return null;
    }
    return resolveNextAutoFailoverModel({
      tier: resolveTierForModel(options.failedModel),
      triedModels: [...options.triedModels, options.failedModel],
      availableModelIds: this.options.getAutoFailoverAvailableModelIds?.() ?? null,
    });
  }

  private notifySessionModelOverrideChanged(sessionId: string, modelOverride: string): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(CoworkIpcChannel.SessionModelOverrideChanged, {
          sessionId,
          modelOverride,
        });
      }
    }
  }

  private syncChannelSessionModelOverride(options: {
    coworkSessionId: string;
    openClawSessionKey: string;
    state: ChannelSessionModelState | null;
  }): boolean {
    const { coworkSessionId, openClawSessionKey, state } = options;
    if (!state) return false;
    const session = this.store.getSession(coworkSessionId);
    if (!session) return false;

    const normalizedModelRef = state.modelRef ? this.normalizeModelRef(state.modelRef) : '';
    const agentDefaultModel = this.resolveAgentDefaultModelRef(session);
    const nextModelOverride =
      normalizedModelRef && (state.explicitOverride || normalizedModelRef !== agentDefaultModel)
        ? normalizedModelRef
        : '';

    if ((session.modelOverride || '') === nextModelOverride) {
      if (nextModelOverride) {
        this.rememberSessionModelPatch(
          coworkSessionId,
          openClawSessionKey,
          nextModelOverride,
          SessionModelPatchSource.SessionOverride,
        );
      }
      return false;
    }

    this.store.updateSession(
      coworkSessionId,
      { modelOverride: nextModelOverride },
      { touchUpdatedAt: false },
    );
    if (nextModelOverride) {
      this.rememberSessionModelPatch(
        coworkSessionId,
        openClawSessionKey,
        nextModelOverride,
        SessionModelPatchSource.SessionOverride,
      );
    } else {
      this.sessionModelPatchStateBySession.delete(coworkSessionId);
    }
    console.log(
      '[ChannelSync] synced channel session model override.',
      `Session ${coworkSessionId}.`,
      `OpenClaw key ${openClawSessionKey}.`,
      `Source ${state.source}.`,
      `Model ${nextModelOverride || 'agent/default'}.`,
    );
    this.notifySessionModelOverrideChanged(coworkSessionId, nextModelOverride);
    return true;
  }

  private syncChannelSessionRunStatus(options: {
    coworkSessionId: string;
    openClawSessionKey: string;
    row: Record<string, unknown>;
    /** Set for scheduled-task sessions, whose runs are tracked by cron events. */
    isCronRun?: boolean;
    /** Poll revision captured by the caller so a mid-poll mutation invalidates it. */
    workloadPollRevision?: number;
  }): boolean {
    const { coworkSessionId, openClawSessionKey, row, isCronRun } = options;
    const session = this.store.getSession(coworkSessionId);
    if (!session) return false;

    // Scheduled-task sessions are driven end to end by the gateway's own cron
    // events (see markCronSessionRunning / markCronSessionFinished), because
    // their rows carry no run flag this code can trust. Polling therefore never
    // sets their state — it only settles one left behind: if no run is in flight
    // and the session still reads 执行中, the tracking was lost (a dropped finish
    // event, or a stale flag from an earlier version) and the run is over.
    if (isCronRun) {
      // 在飞 run 的归属钉（2026-11-11 微信 51a2fb47 实证）：run 中途改投递目标后，
      // 这一行按**当前**归属解析到新会话，而在飞的 run 钉在旧会话上 —— 新会话的
      // running 与这轮 run 无关，不能被当成「丢了终态的孤儿」收掉。run 收口
      // （finished）会摘钉；钉子过期（finished 丢失）时 freshCronRunOwnerForJob
      // 会替旧会话走丢终态收口，然后回到这里的常规路径。
      const sweepCronKey = parseOpenClawCronSessionKey(openClawSessionKey);
      if (sweepCronKey) {
        const pinnedOwnerSessionId = this.freshCronRunOwnerForJob(sweepCronKey.scheduledTaskId);
        if (pinnedOwnerSessionId && pinnedOwnerSessionId !== coworkSessionId) {
          return false;
        }
      }
      // 先读起始时间再问：isCronRunInFlight 一旦判定过期，会顺手把标记删掉。
      const cronRunStartedAtMs = this.cronRunsInFlight.get(coworkSessionId);
      if (this.isCronRunInFlight(coworkSessionId)) return false;
      if (session.status !== 'running') return false;

      // 会话上挂着的这一轮如果是**用户自己发起的**（点「重试」、在输入框里继续
      // 对话），它跟 cron run 毫无关系，归 turn 生命周期管 —— 别把人家判成
      // 「cron run 丢了终态」。
      //
      // 2026-10-13 客户机实证（会话 da7f4b16 / e3f78708，main-2026-10-12.log）：
      //   00:12:15.336 [OpenClawRuntimeTiming] turn started. Session da7f4b16.  ← 操作者点重试
      //   00:12:17.192 [ChannelSync] settled stale cron session run status. running -> error
      // 间隔 1.9s = 紧跟着的那个轮询周期（10s 一轮）。用户侧看到的是「正文正常出、
      // 底下却盖一条『这一轮没有跑完』」，于是反复点重试；而每次重试都把状态置回
      // running，下个周期再判一次 —— 同一个会话一晚弹了 6 次
      //（00:10:31 / 00:11:05 / 00:12:14 / 00:12:17 / 00:12:50 / 00:13:15），
      // 把本该显示的「403 预扣费额度失败」真报错整片盖住。
      //
      // 判据沿用 settleCronTurnForRun 的：**非 cron 轮解析不出 cronKey**。普通轮的
      // sessionKey 是 `agent:main:lobsterai:<sessionId>`，cron 注入的轮才是
      // `agent:main:cron:<jobId>:run:<runId>`。所以这里**不能**图省事写成
      // `if (this.activeTurns.has(coworkSessionId)) return false;` —— 那会把引擎
      // 自己注入的 cron 轮一并挡住，让它退回去等 turn watchdog 的 3630s 假超时
      //（见 settleCronTurnForRun 文件头记的 2026-10-10 b5cf3031 那次）。
      //
      // 时序上安全：turn 收尾是**先置 completed、再清 activeTurns**（见其清理处），
      // 所以挡住的一定是「turn 还在跑」的窗口，turn 一结束状态已是 completed，
      // 下一轮走到这里会被上面那句 status 判断收掉。
      const activeTurn = this.activeTurns.get(coworkSessionId);
      if (activeTurn && !parseOpenClawCronSessionKey(activeTurn.sessionKey)) return false;

      // 上面那句只盖得住「activeTurns 已登记」的轮，**盖不住用户轮的启动窗口**。
      // runTurn 打完 `turn started` 之后还要跑 prompt 构建与 gateway 预热才登记
      // activeTurn（见那里 turn-slot race guard 的注释），客户机实测 3.3s；而会话
      // 状态在操作者点下去的那一刻就被置成了 running。10s 一轮的轮询只要落进这
      // 段窗口，上面三句全部穿过去，判出一个假「cron run 丢了终态」。
      //
      // 2026-10-13 客户机会话 e3f78708 全程实证（main-2026-10-13.log）：
      //   10:13:53.393 [OpenClawRuntimeTiming] turn started.        ← 操作者第三次点重试
      //   10:13:55.301 [ChannelSync] settled stale cron session run status. running -> error
      //   10:13:55.306 [CronRunStatus] cron run never reported back; surfacing a dropped-run notice.  ← 假错条
      //   10:13:56.712 chat.send acknowledged                        ← run a1c794b0 这时才被引擎收下
      // 同一次会话的前两次重试（10:11:57 / 10:13:21）因为落在轮询周期的另一个相
      // 位、ack 赶在下一轮 poll 之前到达而躲过了 —— 所以它是「相位碰撞」，用户反
      // 复点重试时必现：2026-10-12 晚同一个会话弹了 6 次（00:10:31 / 00:11:05 /
      // 00:12:14 / 00:12:17 / 00:12:50 / 00:13:15），把真实 403 整片盖住。
      //
      // 判据是 runTurn 里登记的时间戳，引擎自己注入的 cron 轮不经过 runTurn，所以
      // 这里只会挡用户发起的轮 —— 与上面那条守卫同一语义，只是把窗口补全。
      const userTurnStartedAtMs = this.userTurnStartedAtMs.get(coworkSessionId);
      if (
        userTurnStartedAtMs !== undefined
        && Date.now() - userTurnStartedAtMs <= OpenClawRuntimeAdapter.USER_TURN_START_GRACE_MS
      ) {
        return false;
      }

      // 走到这里 = 会话还挂着 执行中，而这一轮 cron run 的追踪已经没了。两条来路，
      // 落到的却是同一种处境：**这一轮没有任何结果可以给用户看**。注意两者都不是
      // 「引擎给了失败原文」——那种走 markCronSessionFinished 的失败分支，由
      // surfaceCronRunFailureMessage 按 ERROR_RULES 归类出文案。
      //   ① 有追踪标记 → 引擎从头到尾没回报过终态。2026-10-12 客户机会话 da7f4b16
      //      的 21:35 那轮：用户守了一个半小时，界面上既没有结果、也没有报错，连
      //     「执行中」都自己滑走了（原话：「没有执行中也没有任何返回的正文结果，
      //      哪怕是报错也行阿？」）。
      //   ② 无追踪标记 → 进程重启把 cronRunsInFlight 这个内存 Map 清空了，留下的是
      //      上一个进程的 执行中。同一天客户机会话 5f7d9d94 的「科技早报」（8:30 那
      //      轮被重启打断）：新进程 09:36:38 把它静默收成 completed，同样一个字没写。
      // 两条原先都一律静默置 completed，用户侧看到的都是「跑了，但什么都没有」。
      // 既然确实没结果，就得说出来 —— 这也是本轮把 ② 从静默改成报错的原因。
      this.store.updateSession(coworkSessionId, { status: 'error' });
      console.log(
        '[ChannelSync] settled stale cron session run status.',
        `Session ${coworkSessionId}.`,
        `OpenClaw key ${openClawSessionKey}.`,
        cronRunStartedAtMs === undefined
          ? 'Status running -> error (stale running left by a previous process).'
          : 'Status running -> error (run never reported back).',
      );
      this.emitSessionStatus(coworkSessionId, 'error');
      // fallbackJobId：从手头的 sessionKey 直接解析 job 身份 —— 被打断轮的唤醒条
      // 没有 runKey，消息反查必落空（同 2026-11-10 reconcile 盲区）。非 cron key
      // 解析出 null，维持旧行为。
      this.surfaceDroppedCronRunNotice(
        coworkSessionId,
        cronRunStartedAtMs,
        parseOpenClawCronSessionKey(openClawSessionKey)?.scheduledTaskId ?? null,
      );
      return true;
    }

    const rawStatus = typeof row.status === 'string' ? row.status.trim().toLowerCase() : '';
    const terminalStatus = resolveChannelSessionTerminalStatus(rawStatus);

    if (parseChannelSessionKey(openClawSessionKey) && !this.isSessionInStopCooldown(coworkSessionId)) {
      this.configRestartImWorkloads.poll({
        revision: options.workloadPollRevision ?? this.configRestartImWorkloads.beginPoll(),
        sessionKey: openClawSessionKey,
        sessionId: coworkSessionId,
        hasActiveRun: row.hasActiveRun,
        terminal: terminalStatus !== null,
        runId: typeof row.runId === 'string' ? row.runId.trim() : '',
        lifecycleTtlMs: this.getChannelLifecycleRunTtlMs(),
      });
    }

    // A native IM run is announced by `sessions.changed`, but does not appear
    // in OpenClaw's chat-specific `hasActiveRun` tracker. Keep that explicit
    // lifecycle signal authoritative while it is fresh; otherwise the 10s
    // polling fallback would turn the loading state off mid-run. A persisted
    // terminal row still wins if the matching terminal event was dropped.
    if (this.getFreshChannelLifecycleRun(openClawSessionKey) && !terminalStatus) {
      return false;
    }
    // Same for cron runs: a scheduled run is announced by the gateway's own
    // `cron` events, and its row may not report an active run while the job is
    // mid-flight — honoring the row here would end the loading state early.
    //
    // This must not depend on the row's terminal status. A cron run executes in
    // its own run-scoped session, so the row for the conversation it delivers
    // into still carries the *previous* turn's terminal state for the whole run.
    // The polling loop walks every channel key and resolves the cron key and the
    // delivery conversation's own key to the same local session, so a terminal
    // row used to fall through to the reset below and drop the in-flight marker
    // mid-run: the next cycle then saw "not in flight, still 执行中" and settled
    // the session early (measured 2026-09-27 18:49: running 18:49:13, marker
    // dropped 18:49:17, settled 18:49:21 — while the run finished 18:49:32).
    // Cron events plus the age-out in `isCronRunInFlight` own this lifecycle.
    if (this.isCronRunInFlight(coworkSessionId)) {
      return false;
    }
    if (terminalStatus) {
      this.channelLifecycleRunBySessionKey.delete(openClawSessionKey);
    }

    const hasActiveRun =
      row.hasActiveRun === true
        ? true
        : row.hasActiveRun === false
          ? false
          : null;
    const nextStatus = resolveChannelSessionNextStatus({
      hasActiveRun,
      rawStatus,
      currentStatus: session.status,
    });

    // ⚠️ 2026-10-13 客户机（NextWorkTest 1.0.1）17:15 那次 cron 失败的遗留。这次只修了
    // 「失败已经落库、界面却一个字都不出」（见 buildRuntimeErrorMetadata 与
    // AssistantTurnBlock.tsx 的 getSystemMessageErrorKey）。①已于 2026-11-06 定案并修复，
    // ②③仍未查完，下次接着看。
    // 取证包 nwt-cron-20261013-172443.zip → logs/main-2026-10-13.log + data/nextclaw.sqlite。
    //
    //   ① 下面那条日志把**钉钉私聊会话**的状态从 error 抹成了 completed：
    //      Session b5cf3031-61c3-4f3d-a530-543be413d136
    //      （OpenClaw key `agent:main:dingtalk-connector:bfefa552:direct:060600286821508330`），
    //      `Status error -> completed. Active run false.`，main-2026-10-13.log:154105，17:15:31.747 ——
    //      紧跟在 `[CronRunStatus] cron run failed`（同秒 .597，job e063ea24）之后 150ms。
    //      两者不是同一个会话（cron 那个是 `agent:main:cron:e063ea24-…`），但失败态就是在这条
    //      路上没的。**2026-11-06 定案**（诊断包「定时任务执行中被暂停.zip」，同一个会话
    //      b5cf3031 完整复现：16:50:27.171 失败结算 → .467 error→completed 翻转 → 16:50:29
    //      空历史结算追加误导文案）：交付会话行的 hasActiveRun 只统计**会话自己**的轮，
    //      cron run 在独立 run 键下执行，所以这里永远是 false；行上的终态也是滞留自
    //      上一轮的。修复见下方 error→completed 守卫。
    //
    //   ② 同一轮准备期有 30 秒卡在工具搜索（`tool-search:30058ms`）。**这不是那次故障的原因**：
    //      引擎每一轮都这样，08:30 / 08:31 / 10:10 的 `prep stages` 里同样是 `tool-search:300xx ms`。
    //      要治得进引擎（`[agent/embedded] tool-search: cataloged N tools behind compact directory
    //      surface`），本仓搜不到这条计时。
    //
    //   ③ 17:15:31 → 17:24:43（诊断包导出时刻）之间**没有重试的 IPC 记录**，只有 17:16:35 /
    //      17:16:43 两次 list job run history。用户说的是「点了重试没反应」，日志里却看不到
    //      这次点击。待查：是点击压根没进 main，还是进了但没打日志。
    if (!nextStatus || session.status === nextStatus) return false;
    // 轮询没资格把已结算的 error 翻成 completed（2026-11-06 诊断包 b5cf3031
    // 「定时任务执行中被暂停.zip」定案，即上面 2026-10-13 悬案①）：
    //   16:50:27.171 cron 失败结算把会话置 error、落「任务已暂停，正在执行的本次运行已取消。」；
    //   16:50:27.467 本分支拿着交付会话行上**滞留自上一轮**的终态把它翻回 completed；
    //   16:50:29.220 CronHistorySync 按空历史 + completed 判「跑完了没结果」，追加
    //     coworkErrorCronRunNoOutput，把「任务已暂停」从错误条顶掉 —— 对话弹窗与
    //     定时任务详情页就此对不上。
    // 行数据分不清自己的终态指的是哪一轮（cron run 在独立 run 键下执行，交付会话行整个
    // run 期间带的都是前一轮的状态），而本地 error 是事件路径刚落的权威结算，只能由
    // 事件翻案。真有新 run 成功跑完，走 handleChannelLifecycleEvent 的 End 分支 —— 那条
    // 路带新鲜事件，不经过这里；收 running 的摊子也不受影响（running→completed 照旧）。
    if (session.status === 'error' && nextStatus === 'completed') {
      console.log(
        '[ChannelSync] kept the settled error status — the polled row terminal state lingers from a previous run.',
        `Session ${coworkSessionId}.`,
        `OpenClaw key ${openClawSessionKey}.`,
      );
      return false;
    }
    if (nextStatus !== 'running' && this.activeTurns.has(coworkSessionId)) {
      return false;
    }

    // 渠道轮的启动窗口登记（完整案例见 userTurnStartedAtMs 字段注释）：轮询把
    // IM 会话翻成 running 的这一刻，就是「用户轮已起跑、activeTurns 还没登记」
    // 窗口的最早可观测点。同一轮 poll 里 cron 归属分支随后会读它，假「stale
    // cron」判定即被 USER_TURN_START_GRACE_MS 挡住。能走到这里的都是非 cron
    // 键 —— cron 自己的 run 在独立 run 键下，不会从这条路把会话翻成 running。
    if (nextStatus === 'running') {
      this.userTurnStartedAtMs.set(coworkSessionId, Date.now());
    }
    this.store.updateSession(coworkSessionId, { status: nextStatus });
    console.log(
      '[ChannelSync] synced channel session run status.',
      `Session ${coworkSessionId}.`,
      `OpenClaw key ${openClawSessionKey}.`,
      `Status ${session.status} -> ${nextStatus}.`,
      `Active run ${hasActiveRun === null ? 'unknown' : String(hasActiveRun)}.`,
    );
    this.emitSessionStatus(coworkSessionId, nextStatus);
    return true;
  }

  /**
   * Shared age-out for IM lifecycle runs: the configured agent timeout plus the
   * grace window. Used both to keep a fresh lifecycle run authoritative in
   * status resolution and to bound how long the workload tracker holds it.
   */
  private getChannelLifecycleRunTtlMs(): number {
    const configuredTimeoutMs = Number.isFinite(this.agentTimeoutSeconds)
      ? Math.max(1, this.agentTimeoutSeconds) * 1_000
      : OPENCLAW_AGENT_TIMEOUT_SECONDS * 1_000;
    return configuredTimeoutMs + OpenClawRuntimeAdapter.CHANNEL_LIFECYCLE_RUN_GRACE_MS;
  }

  private getFreshChannelLifecycleRun(sessionKey: string): ChannelSessionLifecycleRun | null {
    const activeRun = this.channelLifecycleRunBySessionKey.get(sessionKey);
    if (!activeRun) return null;

    const maxAgeMs = this.getChannelLifecycleRunTtlMs();
    if (Date.now() - activeRun.observedAtMs <= maxAgeMs) {
      return activeRun;
    }

    this.channelLifecycleRunBySessionKey.delete(sessionKey);
    console.warn(
      '[ChannelSync] discarded stale IM lifecycle run marker.',
      `SessionKey ${sessionKey}.`,
      `Run ${activeRun.runId || 'unknown'}.`,
    );
    return null;
  }

  private pruneStaleChannelLifecycleRuns(): void {
    for (const sessionKey of this.channelLifecycleRunBySessionKey.keys()) {
      this.getFreshChannelLifecycleRun(sessionKey);
    }
    for (const sessionId of this.cronRunsInFlight.keys()) {
      this.isCronRunInFlight(sessionId);
    }
  }

  /**
   * Whether a cron run this local session belongs to is still in flight.
   *
   * Cron events are the authoritative signal for scheduled-task sessions, so
   * while a run is fresh the polling fallback leaves the status alone. A run
   * that never reported back is forgotten after the same grace window the IM
   * lifecycle tracking uses, so a dropped finish event cannot pin a session to
   * 执行中 forever.
   */
  private isCronRunInFlight(coworkSessionId: string): boolean {
    const startedAtMs = this.cronRunsInFlight.get(coworkSessionId);
    if (startedAtMs === undefined) return false;

    if (Date.now() - startedAtMs <= this.cronRunInFlightMaxAgeMs()) return true;

    this.cronRunsInFlight.delete(coworkSessionId);
    return false;
  }

  /**
   * 在飞 cron run 的最长寿命：agent 超时 + 渠道 lifecycle 宽裕窗。
   * isCronRunInFlight 与归属钉（cronRunOwnerByJobId）共用同一口径，钉子的
   * 过期语义才与「run 丢了 finished」的既有判定一致。
   */
  private cronRunInFlightMaxAgeMs(): number {
    const configuredTimeoutMs = Number.isFinite(this.agentTimeoutSeconds)
      ? Math.max(1, this.agentTimeoutSeconds) * 1_000
      : OPENCLAW_AGENT_TIMEOUT_SECONDS * 1_000;
    return configuredTimeoutMs + OpenClawRuntimeAdapter.CHANNEL_LIFECYCLE_RUN_GRACE_MS;
  }

  setChannelSessionSync(sync: OpenClawChannelSessionSync): void {
    this.channelSessionSync = sync;
  }

  /** main.ts 注入 agent-missing 恢复用的配置重投委托（见字段注释）。 */
  setConfigRedeliveryDelegate(
    delegate: () => Promise<OpenClawConfigDeliveryResult | null>,
  ): void {
    this.configRedeliveryDelegate = delegate;
  }

  /**
   * main.ts 注入「cron 空产出补跑」委托：无人值守 run 静默完成（模型交白卷、
   * 引擎却报成功）时，先原样再跑一轮（同模型，`cron.run` 通道），补跑仍空才落
   * 静默提示。与超时重试（BUG-004）走同一个 runJob 入口，语义同为「同模型补跑」
   * ——2026-11-12 用户拍板「没出结果就补跑」。
   *
   * 委托返回 true = 补跑已受理（这一轮不落静默提示，新一轮马上会写内容进来）；
   * false = 受理失败（引擎没起等），这一轮回落原有静默提示，不算补跑次数。
   */
  setCronEmptyRunRetryDelegate(delegate: (jobId: string) => Promise<boolean>): void {
    this.cronEmptyRunRetryDelegate = delegate;
  }

  clearChannelSessionCache(): void {
    this.configRestartImWorkloads.reset();
    if (!this.channelSessionSync) {
      return;
    }

    this.channelSessionSync.clearCache();
    this.channelLifecycleRunBySessionKey.clear();
    this.cronRunsInFlight.clear();
    // 归属钉随在飞追踪一起作废：缓存重建后动态归属重新解析，旧钉只会把事件
    // 引向已不确定的会话。
    this.cronRunOwnerByJobId.clear();
    this.cronRunOwnerByRunKey.clear();
    // 挂起中的「自愈中」失败一并作废：引擎缓存都清了，那几轮早翻篇，
    // 到点再补报一条迟到几分钟的错只会误导。
    this.clearPendingSelfHealingCronFailures();
    for (const [sessionKey] of this.sessionIdBySessionKey.entries()) {
      if (this.channelSessionSync.isChannelSessionKey(sessionKey)) {
        this.sessionIdBySessionKey.delete(sessionKey);
      }
    }
    this.latestCronSessionKeyByCacheKey.clear();
    this.cronHistoryCursorBySession.clear();
  }

  /**
   * Fetch session history from OpenClaw by sessionKey and return a transient
   * CoworkSession object (not persisted to local database).
   * First checks if a local session already exists via channel sync.
   * Returns a CoworkSession if successful, or null.
   */
  async fetchSessionByKey(
    sessionKey: string,
    options?: { sessionId?: string | null },
  ): Promise<CoworkSession | null> {
    const managedSession = parseManagedSessionKey(sessionKey);
    if (managedSession) {
      return this.store.getSession(managedSession.sessionId) ?? null;
    }

    // 1. Try existing local session via channel/main-agent resolution
    if (this.channelSessionSync) {
      const existingId = this.channelSessionSync.resolveSession(sessionKey);
      if (existingId) {
        const session = this.store.getSession(existingId);
        if (session && session.messages.length > 0) {
          return session;
        }
      }
    }

    // 1.5 定时任务：按 job 归属回到**本地落库的那条会话**，别急着让引擎现造。
    //
    // 为什么这一步不能省（2026-11-06 客户实机报障「列表说余额不足、详情说没生成回复」）：
    // 运行历史弹窗手里只有引擎给的 run sessionKey（`agent:<agent>:cron:<jobId>:run:<runId>`），
    // 没有会话 id；而上面第 1 步对 run-scoped 的 cron key 是**故意**返回 null 的
    // （openclawChannelSessionSync.resolveSession 里 `if (cronKey) return null`，理由
    // 见那段注释）。于是整条链直接掉到第 2 步的 chat.history，造出一份只有
    // user/assistant 的 transient 会话 —— 客户端落库的那条 system 报错
    // （余额不足、限流、超时…）根本不在里面，弹窗只剩引擎兜底的英文模板
    // `The agent run failed before producing a reply.`，归一成「模型这一轮没有生成
    // 回复」；而列表行读的是 run.error，写着「当前余额不足」。同一个失败两句话。
    //
    // 但这一步的适用范围在 2026-11-09 之后收窄到 **job 级 key**（`cron:<jobId>` /
    // `agent:<agent>:cron:<jobId>`，不带 run 段）。run 级 key 指的是「那一轮」的
    // isolated run session —— 若也按 job 归属回落，拿到的是整个会话最近 50 条
    // （b5cf3031 钉钉私聊实测：多轮、多天、甚至用户手聊消息全叠在一起），切片在
    // runId 缺席（引擎台账 task_runs 的 detail.runId 自动轮恒为 null）+ 旧轮唤醒
    // 条没有 openclawCronRunSessionKey 的数据上锚不中，弹窗渲染出「点 15:20 那条、
    // 看到 10/16 与 11/06 内容」的大杂烩。run 级 key 先走第 2 步 chat.history 拿
    // 那一轮的 transcript；只有拿不到（无 transcript）或拿到的全是引擎错误兜底
    // 文案（=失败轮，2026-11-06 的原始场景）时才回落本地归属。
    //
    // 归属分两类，两种列都要查：IM 播报型任务只写 attributed_task_id（scheduled_task_id
    // 刻意留空），本地 "[定时]" 型任务才写 scheduled_task_id。
    const cronKey = parseOpenClawCronSessionKey(sessionKey);
    const cronRunScoped = cronKey !== null
      && extractOpenClawCronRunIdFromSessionKey(sessionKey) !== null;
    if (cronKey && !cronRunScoped) {
      const localSession = this.fetchCronJobLocalSession(cronKey);
      if (localSession) {
        return localSession;
      }
    }

    // 2. Fetch history from OpenClaw server and build a transient session object
    const client = this.gatewayClient;
    if (!client) {
      return (
        await this.readFromTranscript(sessionKey, options?.sessionId)
        ?? await this.readFromDeletedTranscript(sessionKey, options?.sessionId)
        ?? (cronRunScoped ? this.fetchCronJobLocalSession(cronKey) : null)
      );
    }

    try {
      const history = await client.request<{ messages?: unknown[] }>('chat.history', {
        sessionKey,
        limit: OpenClawRuntimeAdapter.FULL_HISTORY_SYNC_LIMIT,
        maxChars: CHAT_HISTORY_TEXT_MAX_CHARS,
      }, { timeoutMs: 10_000 });
      if (!Array.isArray(history?.messages) || history.messages.length === 0) {
        return (
          await this.readFromTranscript(sessionKey, options?.sessionId)
          ?? await this.readFromDeletedTranscript(sessionKey, options?.sessionId)
          // run 级 cron key：引擎没有那一轮的 transcript（失败轮常这样）时，
          // 回落本地归属会话 —— 2026-11-06 报障的中文 system 报错条在那里。
          ?? (cronRunScoped ? this.fetchCronJobLocalSession(cronKey) : null)
        );
      }

      const entries = extractGatewayHistoryEntries(history.messages);

      // run 级 cron key 拿到的全是引擎错误兜底文案 = 失败轮，引擎侧没有真正文。
      // 回落本地归属会话（里面才有客户端落的中文 system 报错条，2026-11-06 场景）。
      // 成功轮的 transcript 一定带真正文，不会误伤。
      if (cronRunScoped && isPureAssistantErrorFallbackEntries(entries)) {
        const localSession = this.fetchCronJobLocalSession(cronKey);
        if (localSession) {
          return localSession;
        }
      }

      const now = Date.now();
      const messages: CoworkMessage[] = [];
      let msgIndex = 0;

      for (const entry of entries) {
        const mediaMetadata = entry.role === 'user' ? buildGatewayMediaMetadata(entry) : undefined;
        messages.push({
          id: `transient-${msgIndex++}`,
          type: entry.role,
          content: entry.text,
          // 引擎 history 条目自带真实时间戳 —— 必须透传，不能用 now 伪造：
          // 运行历史弹窗对这份 transient 会话靠「时间窗切片」兜底捞本轮消息
          // （RunSessionModal.timeWindowMessages，锚不中时的二级兜底），时间戳
          // 全写成 now 会让窗永远锚不中 → turns 空 → 弹窗只剩台账 summary 一行
          // markdown 源码裸文本（2026-11-11 晚报障「有的任务有执行内容、有的
          // 点开只有一句话」）。与 readFromTranscript 路径同口径（那边一直用
          // 原始 ts）。缺 ts 的老数据退回 now。
          timestamp: typeof entry.timestamp === 'number' && entry.timestamp > 0
            ? entry.timestamp
            : now,
          metadata: entry.role === 'assistant'
            ? { isStreaming: false, isFinal: true }
            : mediaMetadata ?? {},
        });
      }

      if (messages.length === 0) return null;

      // Return a transient session (not saved to database)
      return {
        id: `transient-${sessionKey}`,
        title: sessionKey.split(':').pop() || 'Cron Session',
        claudeSessionId: null,
        scheduledTaskId: null,
        status: 'completed' as CoworkSessionStatus,
        pinned: false,
        cwd: '',
        systemPrompt: '',
        modelOverride: '',
        executionMode: 'local' as CoworkExecutionMode,
        activeSkillIds: [],
        messages,
        agentId: 'main',
        createdAt: now,
        updatedAt: now,
        messagesOffset: 0,
        totalMessages: messages.length,
      };
    } catch (error) {
      console.error('[OpenClawRuntime] fetchSessionByKey: failed to fetch history:', error);
      // run 级 cron key：chat.history 请求本身失败（超时/断连）也别让弹窗空手，
      // 回落本地归属会话。
      return cronRunScoped ? this.fetchCronJobLocalSession(cronKey) : null;
    }
  }

  /**
   * fetchSessionByKey 的 cron 本地归属回落（原 1.5 步的取会话部分）：
   * 按 job 找到本地落库的那条会话并取最近 50 条。
   *
   * 取 50 条而不是默认的 30：弹窗要按 runId 切出「本轮」那一段，切片的锚点
   * （这一轮的唤醒 user 消息）得在窗口里；截在锚点之后会让 sliceMessagesForCronRun
   * 锚不中、退回整段窗口。上限与 chat.history 那侧保持同一个常量。
   */
  private fetchCronJobLocalSession(
    cronKey: ReturnType<typeof parseOpenClawCronSessionKey>,
  ): CoworkSession | null {
    if (!cronKey) return null;
    const localSessionId = this.resolveLocalSessionIdForCronJob(
      cronKey.scheduledTaskId,
      cronKey.agentId,
    );
    if (!localSessionId) return null;
    const session = this.store.getSession(
      localSessionId,
      OpenClawRuntimeAdapter.FULL_HISTORY_SYNC_LIMIT,
    );
    return session && session.messages.length > 0 ? session : null;
  }

  /**
   * 定时任务 job → 本地落库会话 id（就是「该 job 的结果写在哪条会话里」）。
   *
   * 两种归属都吃，顺序**投递感知**：
   *   1. `scheduled_task_id` —— 本地 "[定时]" 型任务，有明确 agentId 归属，最准；
   *   2. `attributed_task_id` —— IM 播报型任务，只在写侧记「最近一次播报进了哪条 IM
   *      会话」，所以只在第 1 步落空时才用，且取 updated_at 最近的那条。
   *
   * 2026-11-12 起第 1 步不再对 announce 型 job 天然落空（本地会话休眠保留、不再
   * 删除），必须显式判投递形态：announce 型**先**查 attributed —— 这段时期的
   * run 落的是 IM 会话，弹窗指去休眠的本地壳就是旧历史，口径也和列表侧
   * （ChannelSessionSync.findCronSessionIdByJobId）分叉。channelSessionSync 没接线
   * 或缓存冷时判不出，保持原顺序（判不出的兜底行为不变）。
   *
   * 两个方法都做了存在性检查：轻量测试替身只实现 store 的一部分，缺方法就跳过
   * 这一级（与 reclaimLocalCronSessions 同一套防御写法）。
   */
  private resolveLocalSessionIdForCronJob(
    scheduledTaskId: string,
    agentId: string | null,
  ): string | null {
    const store = this.store as Partial<CoworkStore> | undefined;
    if (!store) return null;

    const resolveByTask = (): string | null => {
      if (typeof store.getSessionIdByScheduledTaskId !== 'function') return null;
      // 空串交给 store 内部归一成 AgentId.Main，与它自己的 normalize 口径一致。
      return store.getSessionIdByScheduledTaskId(scheduledTaskId, agentId?.trim() || '');
    };
    const resolveByAttribution = (): string | null => {
      if (typeof store.getSessionIdByAttributedTaskId !== 'function') return null;
      return store.getSessionIdByAttributedTaskId(scheduledTaskId);
    };

    const announcing = (
      this.channelSessionSync as { isCronJobAnnouncingToIm?: (jobId: string) => boolean } | null
    )?.isCronJobAnnouncingToIm?.(scheduledTaskId) ?? false;
    if (announcing) {
      return resolveByAttribution() ?? resolveByTask();
    }
    return resolveByTask() ?? resolveByAttribution();
  }

  /**
   * Fallback for fetchSessionByKey when chat.history returns no messages.
   *
   * openclaw's maintenance logic may archive a session transcript by renaming
   * `{sessionId}.jsonl` → `{sessionId}.jsonl.deleted.{timestamp}` while the
   * session entry remains in sessions.json. In that case chat.history cannot
   * find the file (it only looks for the plain `.jsonl` path) and returns [].
   * This method reads the archived file directly from disk.
   */
  private resolveTranscriptSessionId(sessionKey: string, sessionId?: string | null): string | null {
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (/^[0-9a-f-]{36}$/i.test(normalizedSessionId)) {
      return normalizedSessionId;
    }

    const runMatch = sessionKey.match(/(?:^|:)run:([0-9a-f-]{36})(?:$|:)/i);
    return runMatch?.[1] ?? null;
  }

  private async readTranscriptFile(
    sessionKey: string,
    filePath: string,
  ): Promise<CoworkSession | null> {
    const content = await fs.promises.readFile(filePath, 'utf-8');
    const lines = content.split(/\r?\n/);

    const messages: CoworkMessage[] = [];
    let msgIndex = 0;

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (parsed?.type !== 'message' || !parsed.message) continue;
        const msg = parsed.message as { role?: string; content?: unknown; timestamp?: number };
        const role = msg.role;
        if (role !== 'user' && role !== 'assistant') continue;

        const msgContent = msg.content;
        const text = Array.isArray(msgContent)
          ? (msgContent as Array<Record<string, unknown>>)
              .filter(b => b?.type === 'text')
              .map(b => b.text as string)
              .join('\n')
          : typeof msgContent === 'string' ? msgContent : '';

        if (!text.trim()) continue;

        const timestamp = typeof msg.timestamp === 'number'
          ? msg.timestamp
          : typeof parsed.timestamp === 'string' ? Date.parse(parsed.timestamp) : Date.now();

        messages.push({
          id: `transient-${msgIndex++}`,
          type: role as 'user' | 'assistant',
          content: text,
          timestamp,
          metadata: role === 'assistant' ? { isStreaming: false, isFinal: true } : {},
        });
      } catch {
        // skip malformed lines
      }
    }

    if (messages.length === 0) return null;

    const firstTimestamp = messages[0]?.timestamp ?? Date.now();
    return {
      id: `transient-${sessionKey}`,
      agentId: '',
      title: sessionKey.split(':').pop() || 'Cron Session',
      claudeSessionId: null,
      scheduledTaskId: null,
      status: 'completed' as CoworkSessionStatus,
      pinned: false,
      cwd: '',
      systemPrompt: '',
      modelOverride: '',
      executionMode: 'local' as CoworkExecutionMode,
      activeSkillIds: [],
      messages,
      messagesOffset: 0,
      totalMessages: messages.length,
      createdAt: firstTimestamp,
      updatedAt: firstTimestamp,
    };
  }

  private async readFromTranscript(
    sessionKey: string,
    sessionId?: string | null,
  ): Promise<CoworkSession | null> {
    try {
      const agentMatch = sessionKey.match(/^agent:([^:]+):/);
      const agentId = agentMatch?.[1] ?? 'main';
      const resolvedSessionId = this.resolveTranscriptSessionId(sessionKey, sessionId);
      if (!resolvedSessionId) return null;

      const stateDir = this.engineManager.getStateDir();
      const filePath = path.join(
        stateDir,
        'agents',
        agentId,
        'sessions',
        `${resolvedSessionId}.jsonl`,
      );

      if (!fs.existsSync(filePath)) {
        console.log('[OpenClawRuntime] readFromTranscript: no transcript found for sessionId:', resolvedSessionId);
        return null;
      }

      console.log('[OpenClawRuntime] readFromTranscript: reading transcript:', filePath);
      return await this.readTranscriptFile(sessionKey, filePath);
    } catch (error) {
      console.warn('[OpenClawRuntime] readFromTranscript failed:', error);
      return null;
    }
  }

  private async readFromDeletedTranscript(
    sessionKey: string,
    sessionId?: string | null,
  ): Promise<CoworkSession | null> {
    try {
      // Extract agentId from "agent:{agentId}:..." pattern
      const agentMatch = sessionKey.match(/^agent:([^:]+):/);
      const agentId = agentMatch?.[1] ?? 'main';

      const resolvedSessionId = this.resolveTranscriptSessionId(sessionKey, sessionId);
      if (!resolvedSessionId) return null;

      const stateDir = this.engineManager.getStateDir();
      const sessionsDir = path.join(stateDir, 'agents', agentId, 'sessions');

      const files = await fs.promises.readdir(sessionsDir).catch(() => [] as string[]);
      const deletedFile = files.find(f => f.startsWith(`${resolvedSessionId}.jsonl.deleted.`));
      if (!deletedFile) {
        console.log('[OpenClawRuntime] readFromDeletedTranscript: no archived transcript found for sessionId:', resolvedSessionId);
        return null;
      }

      console.log('[OpenClawRuntime] readFromDeletedTranscript: reading archived transcript:', deletedFile);
      const filePath = path.join(sessionsDir, deletedFile);
      return await this.readTranscriptFile(sessionKey, filePath);
    } catch (error) {
      console.warn('[OpenClawRuntime] readFromDeletedTranscript failed:', error);
      return null;
    }
  }

  /**
   * Ensure the gateway WebSocket client is connected.
   * Called when IM channels (e.g. Telegram) are enabled in OpenClaw mode
   * so that channel-originated events can be received without waiting
   * for a LobsterAI-initiated session.
   */
  async connectGatewayIfNeeded(): Promise<void> {
    this.gatewayReconnectSuppressed = false;
    if (this.gatewayClient) {
      // 存在 ≠ 可用：网关换端口重启后 url 会漂（resolveGatewayPort 的合法行为），
      // 此时旧客户端指着死端口，直接跳过会把「重建」无限推迟。转给
      // ensureGatewayClientReady，它的 needsNewClient 会做 url/version/entryPath
      // 三重比对，决定复用还是重建。2026-11-11 登录慢 3 分钟正是这个短路漏的。
      const currentUrl = this.engineManager.getGatewayConnectionInfo().url;
      if (this.gatewayClientUrl == null || this.gatewayClientUrl === currentUrl) {
        console.log('[ChannelSync] connectGatewayIfNeeded: gateway client already exists, skipping');
        return;
      }
      console.log(
        `[ChannelSync] connectGatewayIfNeeded: gateway client url drifted (${this.gatewayClientUrl} -> ${currentUrl}), re-resolving client...`,
      );
    }
    console.log('[ChannelSync] connectGatewayIfNeeded: no gateway client, initializing...');
    try {
      await this.ensureGatewayClientReady();
      console.log('[ChannelSync] connectGatewayIfNeeded: gateway client ready, starting channel polling');
      this.startChannelPolling();
    } catch (error) {
      console.error('[ChannelSync] connectGatewayIfNeeded: failed to initialize gateway client:', error);
      throw error;
    }
  }

  async requestBrowserControl(request: BrowserControlGatewayRequest): Promise<unknown> {
    if (!this.gatewayClient) {
      await this.ensureGatewayClientReady();
    }
    const browserTimeoutMs = request.timeoutMs ?? BROWSER_GATEWAY_REQUEST_TIMEOUT_MS;
    return this.requireGatewayClient().request(
      OpenClawBrowserGatewayMethod.Request,
      {
        ...request,
        timeoutMs: browserTimeoutMs,
      },
      { timeoutMs: browserTimeoutMs + BROWSER_GATEWAY_REQUEST_TIMEOUT_SLACK_MS },
    );
  }

  /**
   * Force-reconnect the gateway WebSocket client.
   * Used after the OpenClaw gateway process has been restarted (e.g. after config sync).
   * Unlike `connectGatewayIfNeeded`, this always tears down the old client first
   * to avoid a race where the old client's `onClose` fires after a new client is created.
   */
  async reconnectGateway(): Promise<void> {
    console.log('[ChannelSync] reconnectGateway: tearing down old client and reconnecting...');
    this.gatewayReconnectSuppressed = false;
    this.stopGatewayClient();
    try {
      await this.ensureGatewayClientReady();
      console.log('[ChannelSync] reconnectGateway: gateway client ready, starting channel polling');
      this.startChannelPolling();
    } catch (error) {
      console.error('[ChannelSync] reconnectGateway: failed to initialize gateway client:', error);
      throw error;
    }
  }

  /**
   * Explicitly disconnect the gateway WebSocket client.
   * Called before the OpenClaw gateway process is restarted so that the old
   * client's async `onClose` handler cannot interfere with a subsequently
   * created client.
   *
   * 收尾不能指望 onClose：本方法先让 stopGatewayClient 置位
   * `gatewayStoppingIntentionally`，onClose 一进来就撞在守卫上 return
   * （见「gateway WS disconnected」那条路径的开头）。那里注释写的
   * "the caller is already handling cleanup" 对硬重启并不成立——
   * syncOpenClawConfig 断开之后直接 restartGateway，SIGTERM 掉的是整个引擎
   * 进程，在跑的 run 既收不到终局、activeTurns 也不清，会话就一直停在 running，
   * 直到 1 小时看门狗（CLIENT_TIMEOUT_GRACE_MS + agentTimeoutSeconds）才醒。
   * 2026-10-14 实录：钉钉 MCP 配置变更撞上 deferred 的 5 分钟硬超时，
   * 数字员工会话转了 64 分钟。
   *
   * 只挂在这里、不挂 stopGatewayClient：reconnectGateway（换连接、引擎进程还活着）
   * 走的是 stopGatewayClient，不该被误杀 turn。
   */
  disconnectGatewayClient(): void {
    console.log('[ChannelSync] disconnectGatewayClient: explicitly tearing down gateway client');
    this.settleActiveTurnsForGatewayStop('OpenClaw gateway client disconnected');
    this.gatewayReconnectSuppressed = true;
    this.stopGatewayClient();
  }

  /**
   * 停网关前把仍在跑的 turn 结算掉，动作与 onClose 里那段完全同构
   * （置 error → 发 error 事件 → cleanupSessionTurn → reject 未决 promise），
   * 保证引擎进程消失后 UI 不会永远停在 running。
   */
  private settleActiveTurnsForGatewayStop(reason: string): void {
    const activeSessionIds = Array.from(this.activeTurns.keys());
    if (activeSessionIds.length === 0) return;
    console.warn(
      `[OpenClawRuntime] gateway teardown with ${activeSessionIds.length} active turn(s) — `
      + 'finalizing them so the UI does not stay stuck on running.',
    );
    const error = new Error(reason);
    activeSessionIds.forEach((sessionId) => {
      this.store.updateSession(sessionId, { status: 'error' });
      this.emit('error', sessionId, error.message);
      this.cleanupSessionTurn(sessionId);
      this.rejectTurn(sessionId, error);
    });
  }


  /**
   * Start periodic polling for channel-originated sessions (e.g. Telegram).
   * Uses the gateway `sessions.list` RPC to discover sessions that may not
   * have been delivered via WebSocket events.
   */
  startChannelPolling(): void {
    if (!this.channelSessionSync) {
      console.warn('[ChannelSync] startChannelPolling: no channelSessionSync set, skipping');
      return;
    }
    // Already running
    if (this.channelPollingTimer) { console.log('[ChannelSync] startChannelPolling: already running, skipping'); return; }

    console.log('[ChannelSync] startChannelPolling: starting periodic channel session discovery');
    // Run once immediately, then at interval
    void this.pollChannelSessions();
    this.channelPollingTimer = setInterval(() => {
      void this.pollChannelSessions();
    }, OpenClawRuntimeAdapter.CHANNEL_POLL_INTERVAL_MS);
  }

  stopChannelPolling(): void {
    if (this.channelPollingTimer) {
      clearInterval(this.channelPollingTimer);
      this.channelPollingTimer = null;
    }
    if (this.channelEventReconcileTimer) {
      clearTimeout(this.channelEventReconcileTimer);
      this.channelEventReconcileTimer = null;
    }
    // An in-flight request cannot be cancelled through the gateway client API.
    // Detach it so a newly connected client can start its own reconciliation;
    // performChannelSessionPoll ignores results from a superseded client.
    this.channelSessionPollInFlight = null;
    this.emptyPolledMainSessionSignatures.clear();
    this.resetChannelPollingBackoff();
  }

  private getPolledMainSessionSignature(row: Record<string, unknown>): string {
    return JSON.stringify([
      row.sessionId,
      row.updatedAt,
      row.lastInteractionAt,
      row.lastActivityAt,
      row.lastRunId,
      row.status,
      row.hasActiveRun,
    ]);
  }

  private rememberEmptyPolledMainSession(sessionKey: string, signature: string): void {
    this.emptyPolledMainSessionSignatures.delete(sessionKey);
    this.emptyPolledMainSessionSignatures.set(sessionKey, signature);
    while (
      this.emptyPolledMainSessionSignatures.size
      > OpenClawRuntimeAdapter.EMPTY_POLLED_MAIN_SESSION_CACHE_LIMIT
    ) {
      const oldestKey = this.emptyPolledMainSessionSignatures.keys().next().value;
      if (typeof oldestKey !== 'string') break;
      this.emptyPolledMainSessionSignatures.delete(oldestKey);
    }
  }

  /**
   * 这个 main-agent session 值不值得建一个本地 Cowork 会话 —— 判据是里面有没有真人
   * 发来的消息。引擎自己的内部轮次（重启恢复、失败的心跳 run）不算，否则每次启动的
   * 恢复轮都会新建一个 [OpenClaw] 会话（2026-09-29 实机）。
   */
  private async hasMeaningfulPolledMainSessionHistory(
    client: GatewayClientLike,
    sessionKey: string,
    row: Record<string, unknown>,
  ): Promise<boolean> {
    const signature = this.getPolledMainSessionSignature(row);
    if (this.emptyPolledMainSessionSignatures.get(sessionKey) === signature) {
      return false;
    }
    try {
      const history = await client.request<{ messages?: unknown[] }>('chat.history', {
        sessionKey,
        limit: OpenClawRuntimeAdapter.FULL_HISTORY_SYNC_LIMIT,
      }, { timeoutMs: 10_000 });
      if (this.gatewayClient !== client) {
        return false;
      }
      const messages = Array.isArray(history?.messages) ? history.messages : [];
      // 只有「真人发来的消息」才算这个 main session 有内容可同步。引擎自己的内部轮次
      // （重启恢复注入、失败的心跳 run）连同它们触发的回复都不算 —— 否则每次启动的恢复轮
      // 都会让这里判定「有内容」，于是新建一个 [OpenClaw] 本地会话（2026-09-29 实机）。
      // 引擎的内部 system turn 已在 extractGatewayHistoryEntry 里被拦掉，这里按 role 再收一次口。
      const humanEntries = this.collectChannelHistoryEntries(messages, false, false)
        .filter((entry) => entry.role === 'user');
      if (humanEntries.length > 0) {
        this.emptyPolledMainSessionSignatures.delete(sessionKey);
        return true;
      }
      this.rememberEmptyPolledMainSession(sessionKey, signature);
      return false;
    } catch (error) {
      console.warn(
        '[ChannelSync] deferred main session discovery because history could not be read:',
        sessionKey,
        error,
      );
      return false;
    }
  }

  private scheduleChannelSessionReconciliation(): void {
    if (!this.channelPollingTimer || this.channelEventReconcileTimer) {
      return;
    }
    this.channelEventReconcileTimer = setTimeout(() => {
      this.channelEventReconcileTimer = null;
      void this.pollChannelSessions();
    }, OpenClawRuntimeAdapter.CHANNEL_EVENT_RECONCILE_DELAY_MS);
  }

  private resetChannelPollingBackoff(): void {
    this.channelPollingTimeoutCount = 0;
    this.channelPollingBackoffUntil = 0;
  }

  private markChannelPollingTimeout(): number {
    this.channelPollingTimeoutCount += 1;
    const backoffMs = Math.min(
      OpenClawRuntimeAdapter.CHANNEL_POLL_INTERVAL_MS
        * (2 ** Math.max(0, this.channelPollingTimeoutCount - 1)),
      OpenClawRuntimeAdapter.CHANNEL_POLL_MAX_BACKOFF_MS,
    );
    this.channelPollingBackoffUntil = Date.now() + backoffMs;
    return backoffMs;
  }

  private pollChannelSessions(): Promise<void> {
    if (this.channelSessionPollInFlight) {
      console.debug('[ChannelSync] channel session polling already in flight; reusing the current poll.');
      return this.channelSessionPollInFlight;
    }
    if (this.channelPollingBackoffUntil > Date.now()) {
      console.debug('[ChannelSync] skipped channel session polling during timeout backoff.');
      return Promise.resolve();
    }

    const poll: Promise<void> = this.performChannelSessionPoll().finally(() => {
      if (this.channelSessionPollInFlight === poll) {
        this.channelSessionPollInFlight = null;
      }
    });
    this.channelSessionPollInFlight = poll;
    return poll;
  }

  private async performChannelSessionPoll(): Promise<void> {
    if (!this.gatewayClient || !this.channelSessionSync) {
      console.warn('[ChannelSync] pollChannelSessions: skipped — gatewayClient:', !!this.gatewayClient, 'channelSessionSync:', !!this.channelSessionSync);
      return;
    }
    const client = this.gatewayClient;
    const workloadPollRevision = this.configRestartImWorkloads.beginPoll();
    // Reuse the existing poll cadence for marker cleanup instead of creating
    // one timer per IM run. This bounds memory even if both a terminal event
    // and the corresponding terminal sessions.list row are lost.
    this.pruneStaleChannelLifecycleRuns();
    if (this.isGatewayRpcDegraded()) {
      console.debug('[ChannelSync] skipped background polling while foreground session RPCs are degraded.');
      return;
    }
    try {
      const params = { activeMinutes: 60, limit: CHANNEL_SESSION_DISCOVERY_LIMIT };
      const result = await client.request('sessions.list', params, {
        timeoutMs: OpenClawRuntimeAdapter.CONTEXT_USAGE_LIST_TIMEOUT_MS,
      });
      if (this.gatewayClient !== client) {
        return;
      }
      this.resetChannelPollingBackoff();
      const sessions = (result as Record<string, unknown>)?.sessions;
      if (!Array.isArray(sessions)) {
        console.warn('[ChannelSync] pollChannelSessions: sessions.list returned non-array sessions:', typeof sessions, 'full result keys:', Object.keys(result as Record<string, unknown>));
        return;
      }
      this.configRestartImWorkloads.completePoll(workloadPollRevision);
      let channelCount = 0;
      const newSessionsToSync: Array<{ sessionId: string; sessionKey: string }> = [];
      const newSessionIds: string[] = [];
      const rememberedCronCacheKeys = new Set<string>();
      for (const row of sessions) {
        const key = typeof row?.key === 'string' ? row.key : '';
        if (!key) continue;

        // Cache contextTokens for all sessions returned by sessions.list
        if (isRecord(row) && typeof (row as Record<string, unknown>).contextTokens === 'number') {
          this.sessionContextTokensCache.set(key, (row as Record<string, unknown>).contextTokens as number);
        }
        if (isRecord(row)) {
          this.syncGoalFromSessionRow(row as Record<string, unknown>);
        }
        // Skip heartbeat-originated sessions (origin.label === 'heartbeat')
        if (isRecord(row)) {
          const rowOrigin = (row as Record<string, unknown>).origin;
          if (isRecord(rowOrigin) && (rowOrigin as Record<string, unknown>).label === 'heartbeat') {
            this.heartbeatSessionKeys.add(key);
            continue;
          }
        }
        const isChannel = this.channelSessionSync.isChannelSessionKey(key);
        if (!isChannel) continue;
        // Skip keys that were explicitly deleted by the user — only real-time events re-create them
        if (this.deletedChannelKeys.has(this.getDeletedChannelKey(key))) continue;
        // Skip gateway sessions belonging to a previously-bound agent.
        // After an agent binding change, the gateway retains old sessions under the old agentId.
        // Only process sessions matching the current platformAgentBindings.
        if (!this.channelSessionSync.isCurrentBindingKey(key)) continue;
        channelCount++;
        // 渠道会话在引擎侧只有「已订阅的连接」能收到实时事件；趁每轮轮询把已发现
        // 的渠道会话补订上（幂等），让回复能像本地对话一样实时上屏。
        if (this.channelSessionSync.isChannelSessionKey(key)) {
          this.ensureChannelMessageSubscription(key);
        }
        // Polling is the recovery path when a real-time sessions.changed event
        // was missed. Resolve every supported key kind here; cron run keys must
        // use their stable job cache so unique run ids never enter the channel
        // rejected-key set or accumulate in sessionIdBySessionKey.
        // A cron session that already exists is reused even when the job
        // announces into an IM conversation: delivery routing decides whether
        // the session is created, not whether it keeps reporting run status.
        let sessionId = isCronSessionKey(key)
          ? this.channelSessionSync.findExistingCronSessionId(key)
            ?? (this.isSystemOwnedCronSessionKey(key)
              ? null
              : this.channelSessionSync.resolveOrCreateCronSession(key))
          : this.channelSessionSync.resolveOrCreateSession(key);
        if (
          !sessionId
          && isRecord(row)
          && await this.hasMeaningfulPolledMainSessionHistory(client, key, row)
        ) {
          sessionId = this.channelSessionSync.resolveOrCreateMainAgentSession(key);
        }
        if (sessionId && isRecord(row)) {
          this.syncChannelSessionRunStatus({
            coworkSessionId: sessionId,
            openClawSessionKey: key,
            row: row as Record<string, unknown>,
            isCronRun: isCronSessionKey(key),
            workloadPollRevision,
          });
          this.syncChannelSessionModelOverride({
            coworkSessionId: sessionId,
            openClawSessionKey: key,
            state: extractChannelSessionModelStateFromRow(row as Record<string, unknown>),
          });
        }
        if (sessionId && isRecord(row) && Object.prototype.hasOwnProperty.call(row, 'goal')) {
          this.emitGoalUpdateIfChanged(sessionId, normalizeCoworkGoal((row as Record<string, unknown>).goal));
        }
        const cronKey = parseOpenClawCronSessionKey(key);
        if (sessionId && cronKey && !rememberedCronCacheKeys.has(cronKey.cacheKey)) {
          // sessions.list is newest-first. Keep the first real run key for each
          // job this cycle, replacing the previous cycle's key in bounded maps.
          rememberedCronCacheKeys.add(cronKey.cacheKey);
          this.rememberSessionKey(sessionId, key);
        }
        if (sessionId && !this.knownChannelSessionIds.has(sessionId)) {
          this.knownChannelSessionIds.add(sessionId);
          this.rememberSessionKey(sessionId, key);
          newSessionIds.push(sessionId);
          // Queue full history sync for newly discovered sessions
          if (!this.fullySyncedSessions.has(sessionId)) {
            newSessionsToSync.push({ sessionId, sessionKey: key });
          }
        }
      }
      console.log('[ChannelSync] poll scanned — rows:', sessions.length, 'channelCount:', channelCount, 'newSessionsToSync:', newSessionsToSync.length);
      if (newSessionIds.length > 0) {
        this.notifySessionsChanged(newSessionIds);
        console.log('[ChannelSync] discovered', channelCount, 'channel sessions, including', newSessionIds.length, 'new sessions');
      }
      // Sync full history for newly discovered sessions
      for (const { sessionId, sessionKey } of newSessionsToSync) {
        await this.syncFullChannelHistory(sessionId, sessionKey);
      }

      // Incremental sync for already-known sessions: check if the gateway has messages
      // that weren't picked up during initial sync or real-time events.
      if (channelCount > 0) {
        const syncedThisCycle = new Set<string>();
        // TEMP DIAGNOSTIC (0927): 渠道会话「回复不逐步出现」排查。记录每个会话被
        // 跳过增量同步的原因，用来区分 binding / fullySynced / activeTurn 三条路径。
        const sweepSkipReasons: string[] = [];
        const recordSkip = (key: string, reason: string): void => {
          if (sweepSkipReasons.length < 20) sweepSkipReasons.push(`${key || '<no-key>'}=${reason}`);
        };
        for (const row of sessions) {
          const key = typeof row?.key === 'string' ? row.key : '';
          if (!key) continue;
          if (!this.channelSessionSync.isChannelSessionKey(key)) continue;
          if (this.deletedChannelKeys.has(this.getDeletedChannelKey(key))) { recordSkip(key, 'deleted'); continue; }
          if (this.heartbeatSessionKeys.has(key)) { recordSkip(key, 'heartbeat'); continue; }
          // Skip sessions belonging to a previously-bound agent
          if (!this.channelSessionSync.isCurrentBindingKey(key)) { recordSkip(key, 'binding'); continue; }
          const sessionId = isCronSessionKey(key)
            ? this.channelSessionSync.resolveSession(key)
            : this.sessionIdBySessionKey.get(key);
          if (!sessionId) { recordSkip(key, 'no-sessionId'); continue; }
          if (!this.fullySyncedSessions.has(sessionId)) { recordSkip(key, 'not-fully-synced'); continue; }
          // Safety net: only sync each sessionId once per poll cycle
          if (syncedThisCycle.has(sessionId)) continue;
          syncedThisCycle.add(sessionId);
          // Skip sessions with an active turn (they handle their own sync)
          if (this.activeTurns.has(sessionId)) { recordSkip(key, 'active-turn'); continue; }
          try {
            await this.incrementalChannelSync(sessionId, key);
          } catch (err) {
            console.warn('[ChannelSync] incremental sync failed for', key, err);
          }
        }
        if (sweepSkipReasons.length > 0) {
          console.log('[ChannelSync] incremental sweep skipped:', sweepSkipReasons.join(', '));
        }
      }
    } catch (error) {
      if (this.gatewayClient !== client) {
        return;
      }
      if (this.isGatewayRequestTimeout(error, 'sessions.list')) {
        const backoffMs = this.markChannelPollingTimeout();
        console.warn(`[ChannelSync] channel session polling timed out; retrying after ${backoffMs}ms:`, error);
        return;
      }
      console.error('[ChannelSync] pollChannelSessions: error during polling:', error);
    }
  }

  override on<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this {
    return super.on(event, listener);
  }

  override off<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this {
    return super.off(event, listener);
  }

  async startSession(sessionId: string, prompt: string, options: CoworkStartOptions = {}): Promise<void> {
    await this.runTurn(sessionId, stripNullChars(prompt), {
      skipInitialUserMessage: options.skipInitialUserMessage,
      clarifyGate: options.clarifyGate,
      skillIds: options.skillIds,
      allowAutomaticSkillRouting: options.allowAutomaticSkillRouting,
      messageSkillIds: options.messageSkillIds,
      skillPlacements: options.skillPlacements,
      kitIds: options.kitIds,
      kitReferences: options.kitReferences,
      resolvedKitCapabilities: options.resolvedKitCapabilities,
      systemPrompt: options.systemPrompt,
      confirmationMode: options.confirmationMode,
      imageAttachments: options.imageAttachments,
      agentId: options.agentId,
      mediaSelection: options.mediaSelection,
      workflowKind: options.workflowKind,
      mediaReferences: options.mediaReferences,
      selectedTextSnippets: options.selectedTextSnippets,
      browserAnnotations: options.browserAnnotations,
      manualModelSelection: options.manualModelSelection === true,
      mediaGenerationTurn: options.mediaGenerationTurn === true,
    });
  }

  async continueSession(sessionId: string, prompt: string, options: CoworkContinueOptions = {}): Promise<void> {
    await this.runTurn(sessionId, stripNullChars(prompt), {
      skipInitialUserMessage: options.skipInitialUserMessage ?? false,
      isPrewarmTurn: options.isPrewarmTurn,
      clarifyGate: options.clarifyGate,
      systemPrompt: options.systemPrompt,
      skillIds: options.skillIds,
      allowAutomaticSkillRouting: options.allowAutomaticSkillRouting,
      messageSkillIds: options.messageSkillIds,
      skillPlacements: options.skillPlacements,
      kitIds: options.kitIds,
      kitReferences: options.kitReferences,
      resolvedKitCapabilities: options.resolvedKitCapabilities,
      imageAttachments: options.imageAttachments,
      mediaSelection: options.mediaSelection,
      workflowKind: options.workflowKind,
      mediaReferences: options.mediaReferences,
      selectedTextSnippets: options.selectedTextSnippets,
      browserAnnotations: options.browserAnnotations,
      manualModelSelection: options.manualModelSelection === true,
      mediaGenerationTurn: options.mediaGenerationTurn === true,
    });
  }

  async submitBtw(
    sessionId: string,
    question: string,
    runId: string,
  ): Promise<CoworkBtwSubmitResponse> {
    const normalizedSessionId = sessionId.trim();
    const normalizedRunId = runId.trim();
    const normalizedQuestion = normalizeCoworkBtwQuestion(question);
    if (!normalizedSessionId || !normalizedRunId) {
      return {
        success: false,
        runId: normalizedRunId,
        error: t('coworkBtwRequestRequired'),
      };
    }
    if (
      normalizedSessionId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
      || normalizedRunId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
    ) {
      return {
        success: false,
        runId: normalizedRunId.slice(0, COWORK_BTW_IDENTIFIER_MAX_CHARS),
        error: t('coworkBtwInvalidIdentifier'),
      };
    }
    if (!normalizedQuestion) {
      return {
        success: false,
        runId: normalizedRunId,
        error: t('coworkBtwQuestionRequired'),
      };
    }
    if (/[\r\n]/.test(normalizedQuestion)) {
      return {
        success: false,
        runId: normalizedRunId,
        error: t('coworkBtwSingleLine'),
      };
    }
    if (this.pendingBtwRunBySessionId.has(normalizedSessionId)) {
      return {
        success: false,
        runId: normalizedRunId,
        error: t('coworkBtwAlreadyPending'),
      };
    }
    if (
      this.pendingBtwRuns.has(normalizedRunId)
      || this.sessionIdByRunId.has(normalizedRunId)
      || this.isTerminalBtwRunId(normalizedRunId)
    ) {
      return {
        success: false,
        runId: normalizedRunId,
        error: t('coworkBtwRunConflict'),
      };
    }

    const session = this.store.getSession(normalizedSessionId);
    if (!session) {
      return {
        success: false,
        runId: normalizedRunId,
        error: t('coworkBtwSessionNotFound', { sessionId: normalizedSessionId }),
      };
    }

    const agentId = session.agentId || 'main';
    const sessionKey = this.resolveInteractiveSessionKey(normalizedSessionId);
    if (!sessionKey) {
      return {
        success: false,
        runId: normalizedRunId,
        error: t('coworkBtwSessionNotFound', { sessionId: normalizedSessionId }),
      };
    }

    try {
      await this.ensureGatewayClientReady();
      if (this.pendingBtwRunBySessionId.has(normalizedSessionId)) {
        return {
          success: false,
          runId: normalizedRunId,
          error: t('coworkBtwAlreadyPending'),
        };
      }

      const runCwd = session.cwd?.trim() ? path.resolve(session.cwd.trim()) : undefined;
      const chatSendParams = {
        sessionKey,
        message: `/btw ${normalizedQuestion}`,
        deliver: false,
        idempotencyKey: normalizedRunId,
        ...(!this.usesOpenClaw831ConfigSchema() && runCwd ? { cwd: runCwd } : {}),
      };
      assertOpenClawChatSendPayloadWithinLimit(normalizedSessionId, chatSendParams);
      this.rememberSessionKey(normalizedSessionId, sessionKey);
      const pending = this.registerPendingBtwRun({
        clientRunId: normalizedRunId,
        sessionId: normalizedSessionId,
        sessionKey,
        agentId,
        question: normalizedQuestion,
      });
      console.log(
        '[CoworkBtw] submitting side question.',
        `Session ${normalizedSessionId}.`,
        `Run ${normalizedRunId}.`,
        `OpenClaw key ${sessionKey}.`,
        `Question chars ${normalizedQuestion.length}.`,
        `Active main turn ${this.activeTurns.has(normalizedSessionId) ? 'yes' : 'no'}.`,
      );
      const sendResult = await this.requireGatewayClient().request<Record<string, unknown>>(
        OpenClawGatewayMethod.ChatSend,
        chatSendParams,
        { timeoutMs: 90_000 },
      );
      const returnedRunId = typeof sendResult?.runId === 'string' ? sendResult.runId.trim() : '';
      if (returnedRunId && !this.addPendingBtwRunAlias(pending, returnedRunId)) {
        return {
          success: false,
          runId: normalizedRunId,
          error: t('coworkBtwInvalidResult'),
        };
      }
      return {
        success: true,
        runId: normalizedRunId,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const pending = this.pendingBtwRunBySessionId.get(normalizedSessionId);
      if (pending?.clientRunId === normalizedRunId) {
        this.failPendingBtwRun(pending, message, 'chat.send rejected');
      } else if (this.isTerminalBtwRunId(normalizedRunId)) {
        return {
          success: true,
          runId: normalizedRunId,
        };
      }
      console.error(
        '[CoworkBtw] failed to submit side question.',
        `Session ${normalizedSessionId}.`,
        `Run ${normalizedRunId}.`,
        error,
      );
      return {
        success: false,
        runId: normalizedRunId,
        error: message,
      };
    }
  }

  async abortBtw(sessionId: string, runId: string): Promise<CoworkBtwAbortResponse> {
    const normalizedSessionId = sessionId.trim();
    const normalizedRunId = runId.trim();
    if (
      !normalizedSessionId
      || !normalizedRunId
      || normalizedSessionId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
      || normalizedRunId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
    ) {
      return {
        success: false,
        aborted: false,
        runId: normalizedRunId.slice(0, COWORK_BTW_IDENTIFIER_MAX_CHARS),
        error: t('coworkBtwInvalidIdentifier'),
      };
    }

    const pending = this.pendingBtwRunBySessionId.get(normalizedSessionId);
    if (!pending || pending.clientRunId !== normalizedRunId) {
      return {
        success: false,
        aborted: false,
        runId: normalizedRunId,
        error: t('coworkBtwNoPending'),
      };
    }
    if (pending.stopRequested) {
      // A stop RPC is already in flight. Do not claim that the gateway
      // confirmed it; the terminal stream event will settle every renderer.
      return {
        success: true,
        aborted: false,
        runId: normalizedRunId,
      };
    }

    const client = this.gatewayClient;
    if (!client) {
      return {
        success: false,
        aborted: false,
        runId: normalizedRunId,
        error: t('coworkBtwStopFailed'),
      };
    }

    pending.stopRequested = true;
    console.log(
      '[CoworkBtw] stopping side question.',
      `Session ${normalizedSessionId}.`,
      `Run ${normalizedRunId}.`,
    );
    try {
      const gatewayRunIds = Array.from(pending.gatewayRunIds).reverse();
      let aborted = false;
      for (const gatewayRunId of gatewayRunIds) {
        const result = await client.request<{
          aborted?: boolean;
          runIds?: unknown;
        }>(
          OpenClawGatewayMethod.ChatAbort,
          {
            sessionKey: pending.sessionKey,
            runId: gatewayRunId,
          },
          { timeoutMs: 10_000 },
        );
        const abortedRunIds = Array.isArray(result?.runIds)
          ? result.runIds.filter((value): value is string => typeof value === 'string')
          : [];
        if (
          result?.aborted === true
          && abortedRunIds.some(abortedRunId => pending.gatewayRunIds.has(abortedRunId))
        ) {
          aborted = true;
          break;
        }
      }

      if (this.pendingBtwRunBySessionId.get(normalizedSessionId) !== pending) {
        return {
          success: true,
          aborted,
          runId: normalizedRunId,
        };
      }
      if (!aborted) {
        pending.stopRequested = false;
        console.warn(
          '[CoworkBtw] gateway did not confirm side-question stop.',
          `Session ${normalizedSessionId}.`,
          `Run ${normalizedRunId}.`,
        );
        return {
          success: false,
          aborted: false,
          runId: normalizedRunId,
          error: t('coworkBtwStopFailed'),
        };
      }

      this.stopPendingBtwRun(pending, 'user requested stop');
      return {
        success: true,
        aborted: true,
        runId: normalizedRunId,
      };
    } catch (error) {
      if (this.pendingBtwRunBySessionId.get(normalizedSessionId) === pending) {
        pending.stopRequested = false;
      }
      console.error(
        '[CoworkBtw] failed to stop side question.',
        `Session ${normalizedSessionId}.`,
        `Run ${normalizedRunId}.`,
        error,
      );
      return {
        success: false,
        aborted: false,
        runId: normalizedRunId,
        error: t('coworkBtwStopFailed'),
      };
    }
  }

  async submitSteer(
    sessionId: string,
    text: string,
    clientSteerId: string,
  ): Promise<CoworkSteerResponse> {
    const trimmedText = stripNullChars(text).trim();
    if (!trimmedText) {
      return {
        success: false,
        status: CoworkSteerStatus.Rejected,
        clientSteerId,
        reason: CoworkSteerRejectReason.EmptyInput,
        error: 'Steer input is required.',
      };
    }

    const turn = this.activeTurns.get(sessionId);
    if (!turn) {
      return {
        success: false,
        status: CoworkSteerStatus.Rejected,
        clientSteerId,
        reason: CoworkSteerRejectReason.NoActiveTurn,
        error: 'There is no active session turn to steer.',
      };
    }

    if (turn.contextMaintenanceToolCallIds.size > 0) {
      return {
        success: false,
        status: CoworkSteerStatus.Rejected,
        clientSteerId,
        reason: CoworkSteerRejectReason.ContextMaintenance,
        error: 'The active turn is organizing context and cannot accept steer input yet.',
      };
    }

    try {
      const client = this.requireGatewayClient();
      const result = await client.request<OpenClawChatSendSteerResult>(
        OpenClawGatewayMethod.ChatSend,
        {
          sessionKey: turn.sessionKey,
          message: trimmedText,
          queueMode: OpenClawChatQueueMode.Steer,
          deliver: false,
          idempotencyKey: clientSteerId,
        },
        { timeoutMs: OpenClawRuntimeAdapter.SESSION_PATCH_TIMEOUT_MS },
      );
      if (result?.runId) {
        console.debug(
          '[OpenClawRuntime] steer accepted by native chat queue.',
          `Session ${sessionId}.`,
          `Client steer ${clientSteerId}.`,
          `OpenClaw key ${turn.sessionKey}.`,
        );
        return {
          success: true,
          status: CoworkSteerStatus.Accepted,
          clientSteerId,
        };
      }

      console.warn(
        '[OpenClawRuntime] native chat queue returned an invalid steer acknowledgement.',
        `Session ${sessionId}.`,
        `Client steer ${clientSteerId}.`,
        `Status ${result?.status ?? 'unknown'}.`,
      );
      return {
        success: false,
        status: CoworkSteerStatus.Rejected,
        clientSteerId,
        reason: CoworkSteerRejectReason.RuntimeRejected,
        error: 'OpenClaw returned an invalid steer acknowledgement.',
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason = /unknown method|not found|no handler/i.test(message)
        ? CoworkSteerRejectReason.RuntimeUnsupported
        : CoworkSteerRejectReason.RuntimeRejected;
      console.warn(
        '[OpenClawRuntime] steer request failed.',
        `Session ${sessionId}.`,
        `Client steer ${clientSteerId}.`,
        `Reason ${reason}.`,
        error,
      );
      return {
        success: false,
        status: CoworkSteerStatus.Rejected,
        clientSteerId,
        reason,
        error: reason === CoworkSteerRejectReason.RuntimeUnsupported
          ? 'The current OpenClaw runtime does not support native same-turn steering.'
          : message,
      };
    }
  }

  async runGoalCommand(sessionId: string, command: string): Promise<CoworkGoal | null> {
    const parsed = parseOpenClawGoalCommand(command);
    if (!parsed) {
      throw new Error('Invalid goal command.');
    }

    const session = this.store.getSession(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }
    const sessionKey = this.resolveInteractiveSessionKey(sessionId);
    if (!sessionKey) {
      throw new Error(`Session ${sessionId} has no OpenClaw session key.`);
    }
    this.rememberSessionKey(sessionId, sessionKey);

    console.debug(
      '[OpenClawRuntime] running goal command.',
      `Session ${sessionId}.`,
      `OpenClaw key ${sessionKey}.`,
      `Action ${parsed.action}.`,
      `Active ${this.activeTurns.has(sessionId) ? 'yes' : 'no'}.`,
    );
    await this.ensureGatewayClientReady();
    const client = this.requireGatewayClient();
    const response = await client.request<{ ok?: boolean; goal?: unknown }>('sessions.goal', {
      key: sessionKey,
      action: parsed.action,
      text: parsed.text,
    }, { timeoutMs: OpenClawRuntimeAdapter.SESSION_PATCH_TIMEOUT_MS });
    const goal = normalizeCoworkGoal(response?.goal);
    this.emitGoalUpdateIfChanged(sessionId, goal);
    this.addGoalSettingUserMessageFromCommand(sessionId, parsed);

    const shouldContinueForGoalAction =
      parsed.action === 'start'
      || parsed.action === 'create'
      || parsed.action === 'set'
      || parsed.action === 'resume';
    if (!shouldContinueForGoalAction) {
      this.pendingGoalContinuations.delete(sessionId);
    }
    if (shouldContinueForGoalAction) {
      const continuationPrompt = parsed.action === 'resume'
        ? formatGoalResumeContinuationPrompt(parsed.text)
        : formatGoalContinuationPrompt(goal?.objective || parsed.text);
      if (continuationPrompt.trim()) {
        const pendingContinuation: PendingGoalContinuation = {
          action: parsed.action,
          prompt: continuationPrompt,
          skipInitialUserMessage: GOAL_BOOTSTRAP_ACTIONS.has(parsed.action),
          systemPrompt: session.systemPrompt,
        };
        if (this.activeTurns.has(sessionId)) {
          this.pendingGoalContinuations.set(sessionId, pendingContinuation);
          console.debug(
            '[OpenClawRuntime] queued goal continuation until active turn completes.',
            `Session ${sessionId}.`,
            `Action ${parsed.action}.`,
          );
          return goal;
        }
        console.debug(
          '[OpenClawRuntime] continuing after goal command.',
          `Session ${sessionId}.`,
          `Action ${parsed.action}.`,
        );
        void this.continueSession(sessionId, pendingContinuation.prompt, {
          skipInitialUserMessage: pendingContinuation.skipInitialUserMessage,
          systemPrompt: pendingContinuation.systemPrompt,
        })
          .catch((error) => {
            const message = error instanceof Error ? error.message : String(error);
            console.error('[OpenClawRuntime] failed to continue after goal command:', error);
            this.store.updateSession(sessionId, { status: 'error' });
            this.emit('error', sessionId, message);
          });
      }
    }
    return goal;
  }

  async patchSession(sessionId: string, patch: OpenClawSessionPatch): Promise<CoworkSessionPatchResult> {
    const session = this.store.getSession(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    const targetSessionKey = this.resolveInteractiveSessionKey(sessionId, {
      requirePersistedChannelKey: true,
    });
    if (!targetSessionKey) {
      throw new Error(`Session ${sessionId} has no OpenClaw session key.`);
    }
    this.rememberSessionKey(sessionId, targetSessionKey);
    await this.ensureGatewayClientReady();

    const normalizedPatch: OpenClawSessionPatch = {
      ...patch,
      ...(patch.model !== undefined
        ? { model: patch.model ? this.normalizeModelRef(patch.model) : patch.model }
        : {}),
    };
    const patchedThinkingLevel = normalizedPatch.thinkingLevel !== undefined
      ? normalizedPatch.thinkingLevel ?? ''
      : undefined;
    const thinkingModelRef = normalizedPatch.model !== undefined
      ? (normalizedPatch.model || this.resolveAgentDefaultModelRef(session))
      : (session.modelOverride
          ? this.normalizeModelRef(session.modelOverride)
          : this.resolveAgentDefaultModelRef(session));
    const gatewayPatch: OpenClawSessionPatch = {
      ...normalizedPatch,
      ...(typeof normalizedPatch.thinkingLevel === 'string' && normalizedPatch.thinkingLevel
        ? {
            thinkingLevel: resolveOpenClawThinkingLevelForModel(
              thinkingModelRef,
              normalizedPatch.thinkingLevel,
            ),
          }
        : {}),
    };

    const sendPatch = async (): Promise<OpenClawSessionPatchGatewayResult | undefined> => {
      try {
        const response = await this.requestSessionPatchWithProfile({
          sessionId,
          sessionKey: targetSessionKey,
          patch: gatewayPatch,
          source: 'patchSession',
          reason: 'user-requested session patch',
          timeoutMs: OpenClawRuntimeAdapter.SESSION_PATCH_TIMEOUT_MS,
        });
        this.markGatewayRpcSuccess();
        return response;
      } catch (error) {
        this.recordGatewayRpcFailure('sessions.patch', error);
        throw error;
      }
    };

    if (normalizedPatch.model !== undefined) {
      let response: OpenClawSessionPatchGatewayResult | undefined;
      await this.enqueueSessionModelPatch(sessionId, async () => {
        response = await sendPatch();
      });
      const modelOverride = extractModelOverrideFromPatchResult(
        response,
        typeof normalizedPatch.model === 'string' ? normalizedPatch.model : null,
      );
      if (typeof modelOverride === 'string' && modelOverride) {
        this.rememberSessionModelPatch(
          sessionId,
          targetSessionKey,
          modelOverride,
          SessionModelPatchSource.SessionOverride,
        );
      } else {
        this.sessionModelPatchStateBySession.delete(sessionId);
      }
      return {
        modelOverride: modelOverride ?? '',
        ...(patchedThinkingLevel !== undefined ? { thinkingLevel: patchedThinkingLevel } : {}),
      };
    }

    await sendPatch();
    return patchedThinkingLevel !== undefined
      ? { thinkingLevel: patchedThinkingLevel }
      : {};
  }

  stopSession(sessionId: string): void {
    this.configRestartImWorkloads.forgetSession(sessionId);
    const turn = this.activeTurns.get(sessionId);
    if (turn) {
      turn.stopRequested = true;
      this.manuallyStoppedSessions.add(sessionId);
      this.finalizeStoppedStreamingMessages(sessionId, turn);
      const client = this.gatewayClient;
      if (client) {
        console.log(`[OpenClawRuntime] user requested stop, aborting gateway run ${turn.runId}.`);
        this.abortGatewayChatRunWithFallback(client, turn);
      }
    } else {
      // 这里刻意**不**按 sessionKey 补一次 chat.abort。两种「没有活跃 turn」要分开：
      //   a. 本轮是我们自己刚发起的、还没走到 chat.send（continueSession 在模型补丁
      //      等待里被停掉）—— runTurn 的启动检查点会收拾它，引擎侧根本没有 run 可停，
      //      多发一次 abort 只是噪音（openclawRuntimeAdapter.test.ts 里那两条
      //      「stopped before active turn creation」正是钉这个的）；
      //   b. 本轮本地已结算、引擎却还在跑（引擎报错后会在同一个 sessionKey 上自己
      //      重试：自动压缩 → 续跑）—— 这个**必须**停，但本地看不出区别，所以交给
      //      明确的调用方走 stopSessionForScheduledTaskHandoff。
      console.log(
        '[OpenClawRuntime] received stop before a gateway run became active.',
        `Session ${sessionId}.`,
      );
    }

    // Record the stop timestamp so that late-arriving gateway events
    // (e.g. from POPO/Telegram channels) don't re-create the ActiveTurn.
    this.stoppedSessions.set(sessionId, Date.now());

    // The activity timeline only stops its spinner/timer on a terminal stage.
    // Without this, a stop mid-stream (Thinking/Generating) leaves the renderer's
    // RuntimeActivityTimeline "thinking" forever with a ticking clock.
    this.emitActivity(sessionId, CoworkActivityStage.Completed, turn?.runId);

    this.cleanupSessionTurn(sessionId);
    this.approvalController.clearBySession(sessionId);
    // 终态保护（setSessionStatusGuarded 的注释）：退出流程走到这里时，这一轮
    // 可能早已由 chat.send 失败结算成 error —— stop 只是收摊，不许把红叉抹掉
    // （2026-11-10「什么是星枢」正是 exit 覆盖：session.json updated_at 与本行
    // 同一毫秒级对上 stopAllSessions）。保留 error 时连 idle 广播也一起省掉：
    // renderer 左侧红叉只认 sessionStatus 事件，广播 idle 会当场把它冲回灰；
    // isStreaming/inputLock 的复位由 renderer 侧 stopSessionRuntime 自己做
    // （setCurrentSessionStreaming(false)），不依赖这条广播。
    if (this.setSessionStatusGuarded(sessionId, 'idle')) {
      this.emitSessionStatus(sessionId, 'idle');
    }
    this.emit('sessionStopped', sessionId);
    this.resolveTurn(sessionId);
  }

  /**
   * 交接换绑专用：把源会话在引擎侧的一切运行停掉，并让它彻底闭嘴。
   *
   * 为什么不能直接用 stopSession：换绑（超限卡片「新建对话」）要停的那一轮，**本地早已
   * 不是活跃 turn** —— 引擎报错的那一刻（reasoning-only retries exhausted /
   * stopReason=length）本地就把它结算成 error 了，而引擎随后会在**同一个 sessionKey**
   * 上自己重试：先自动压缩、再续跑，几十秒后把结果又落回这个会话。
   *
   * 2026-10-15 会话 da69d32e（job 7a8de524）现场，用户报「说了新建继续执行，结果老的
   * 也执行了一次」：
   *   10:38:37  本地收到 error，同一秒引擎在 main lane 上排了自动重试轮
   *   10:39:04  用户点「新建对话」，三层换绑全部完成
   *   10:39:09  那个自动重试轮才刚创建 turn（c64fd611）
   *   10:39:17  重试轮的结果落回源会话
   * 换绑改的是「以后往哪写」，拦不住一个**已经启动**的 run —— 引擎的 run 在创建时就把
   * sessionKey 绑死了。所以这里按 sessionKey 直接 chat.abort（session 级，
   * preserveSideRuns 保住 btw 侧轮），不依赖 turn 是否存在。
   *
   * 收尾还要**补记** manuallyStoppedSessions：desktop session（lobsterai:*）靠它被永久
   * 挡在 ensureActiveTurn 之外，late event 不会再把这个会话拉活 —— 这正是用户要的
   * 「老的不执行」。用户以后自己在这个会话里发消息仍能恢复（runTurn 开头会清这个标记）。
   * stopSession 只在「有活跃 turn」时记它，而交接这条路上通常已经没有 turn，所以补一次。
   */
  stopSessionForScheduledTaskHandoff(sessionId: string): void {
    const session = this.store.getSession(sessionId);
    const sessionKey = session ? this.toSessionKey(sessionId, session.agentId) : null;
    const hadActiveTurn = this.activeTurns.has(sessionId);
    const client = this.gatewayClient;

    // 有活跃 turn 时 stopSession 自己会按 runId 停（并带 session 级 fallback）；
    // 没有时它按上面那条注释刻意什么都不发，所以这一次由这里补。
    this.stopSession(sessionId);

    if (!hadActiveTurn && client && sessionKey) {
      console.log(
        '[OpenClawRuntime] scheduled-task handoff: aborting gateway runs by session key '
        + `${sessionKey} (no active turn).`,
      );
      void Promise.resolve()
        .then(() => client.request('chat.abort', { sessionKey, preserveSideRuns: true }))
        .catch((error) => {
          console.warn(
            '[OpenClawRuntime] scheduled-task handoff: failed to abort gateway runs:',
            error,
          );
        });
    }

    this.manuallyStoppedSessions.add(sessionId);
  }

  /**
   * chat.abort with a runId can silently miss (runId already deregistered,
   * frozen during finalization, or an engine-side retry adopted a fresh runId).
   * The renderer has already shown "stopped" at that point, so a missed abort
   * leaves the engine running with no UI feedback. Fall back to a session-scoped
   * abort (preserveSideRuns keeps btw side turns on their own stop button).
   */
  private abortGatewayChatRunWithFallback(client: GatewayClientLike, turn: ActiveTurn): void {
    void (async () => {
      try {
        const result = await client.request<{ aborted?: boolean }>('chat.abort', {
          sessionKey: turn.sessionKey,
          runId: turn.runId,
        });
        if (result?.aborted) {
          return;
        }
        console.warn(
          `[OpenClawRuntime] run-scoped chat.abort missed run ${turn.runId}; `
          + 'falling back to a session-scoped abort for session key '
          + `${turn.sessionKey}.`,
        );
        const fallback = await client.request<{ aborted?: boolean }>('chat.abort', {
          sessionKey: turn.sessionKey,
          preserveSideRuns: true,
        });
        console.log(
          '[OpenClawRuntime] session-scoped stop fallback completed; '
          + `aborted=${fallback?.aborted ? 'yes' : 'no'}.`,
        );
      } catch (error) {
        console.warn('[OpenClawRuntime] Failed to abort chat run:', error);
      }
    })();
  }

  private cancelTurnStartupIfStopped(sessionId: string, checkpoint: string): boolean {
    if (!this.stoppedSessions.has(sessionId)) {
      return false;
    }
    console.log(
      '[OpenClawRuntime] cancelled turn startup after user stop.',
      `Session ${sessionId}.`,
      `Checkpoint ${checkpoint}.`,
    );
    this.cleanupSessionTurn(sessionId);
    this.stoppedSessions.delete(sessionId);
    this.manuallyStoppedSessions.delete(sessionId);
    // 终态保护：这里取消的 turn 可能是「引擎在自己重试的那轮」（失败已结算
    // error），取消它同样不许把红叉抹掉。广播与写库挂同一个闸，理由同
    // stopSession 末尾那段注释。
    if (this.setSessionStatusGuarded(sessionId, 'idle')) {
      this.emitSessionStatus(sessionId, 'idle');
    }
    this.resolveTurn(sessionId);
    return true;
  }

  stopAllSessions(): void {
    const activeSessionIds = Array.from(this.activeTurns.keys());
    activeSessionIds.forEach((sessionId) => {
      this.stopSession(sessionId);
    });
  }

  async respondToPermission(requestId: string, result: PermissionResult): Promise<void> {
    const nativeQuestion = this.pendingNativeQuestions.get(requestId);
    if (nativeQuestion) {
      await this.resolveNativeQuestion(nativeQuestion, result);
      return;
    }
    // 排在 native question 之后：那一种引擎侧真有人在等，回执必须走 QuestionResolve；
    // 这一种没有，只能接成用户消息（见 resolveRecoveredAskUserCall）。两者 requestId
    // 前缀不同，不会撞。**刻意不 await**：它不等续轮跑完，见
    // startRecoveredAskUserContinuation 的说明。
    const recoveredAskUser = this.recoveredAskUserCalls.get(requestId);
    if (recoveredAskUser) {
      this.resolveRecoveredAskUserCall(recoveredAskUser, result);
      return;
    }
    this.approvalController.respondToPermission(requestId, result);
  }

  isSessionActive(sessionId: string): boolean {
    return this.activeTurns.has(sessionId);
  }

  hasActiveSessions(): boolean {
    return this.activeTurns.size > 0;
  }

  /**
   * Read-only workload evidence for the automatic config-restart gate. IM runs
   * are added on top of the existing ActiveTurn signal because a native IM run
   * does not register one (it is announced by `sessions.changed` only), which
   * previously let a restart interrupt a live WeChat/DingTalk turn.
   *
   * 用户轮的启动窗口（runTurn 已进入、activeTurns 未登记、含被饿住的网关握手）
   * 同样计入 Busy：2026-10-30 现场（66cc660f），握手 27.5s 期间快照只有
   * Unknown，「Unknown 不拦重启」的守卫语义放行了 deferred 硬重启，把还没起跑
   * 的一轮连客户端一起掐掉。与 IM 信号同一哲学：只把「positively observed 的
   * 用户动作」变保守，不变激进。
   */
  getConfigRestartWorkloadSnapshot() {
    const im = this.configRestartImWorkloads.snapshot(this.getChannelLifecycleRunTtlMs());
    const activeTurns = this.activeTurns.size;
    const connected = this.gatewayClient !== null;
    const pendingTurnStartups = this.countFreshPendingTurnStartups();
    const state = activeTurns > 0 || im.activeSessions > 0 || pendingTurnStartups > 0
      ? ConfigWorkloadState.Busy
      : !connected ? ConfigWorkloadState.Unknown : im.state;
    return {
      state,
      activeTurns,
      im,
      connected,
      pendingTurnStartups,
      connectionGeneration: this.gatewayClientGeneration,
      tickAgeMs: this.lastTickTimestamp > 0 ? Math.max(0, Date.now() - this.lastTickTimestamp) : null,
    };
  }

  /**
   * 保鲜期内的启动窗口登记数（见 pendingTurnStartupAtMs 字段声明）。过期条目
   * 视同不存在，且顺手清掉，防止 Map 无界累积。
   */
  private countFreshPendingTurnStartups(): number {
    if (this.pendingTurnStartupAtMs.size === 0) return 0;
    const now = Date.now();
    let fresh = 0;
    for (const [sessionId, startedAtMs] of this.pendingTurnStartupAtMs) {
      if (now - startedAtMs > OpenClawRuntimeAdapter.RESTART_GATE_TURN_STARTUP_GRACE_MS) {
        this.pendingTurnStartupAtMs.delete(sessionId);
        continue;
      }
      fresh += 1;
    }
    return fresh;
  }

  getSessionConfirmationMode(sessionId: string): 'modal' | 'text' | null {
    return this.confirmationModeBySession.get(sessionId) ?? null;
  }

  private async enqueueSessionModelPatch(sessionId: string, task: () => Promise<void>): Promise<void> {
    const previous = this.sessionModelPatchQueue.get(sessionId) ?? Promise.resolve();
    const next = previous.catch((): void => undefined).then(task);
    this.sessionModelPatchQueue.set(sessionId, next);

    try {
      await next;
    } finally {
      if (this.sessionModelPatchQueue.get(sessionId) === next) {
        this.sessionModelPatchQueue.delete(sessionId);
      }
    }
  }

  private async ensureSessionModelForTurn(options: {
    sessionId: string;
    sessionKey: string;
    model: string;
    thinkingLevel?: string;
    source: SessionModelPatchSource;
  }): Promise<void> {
    const { sessionId, sessionKey, model, thinkingLevel, source } = options;
    if (!model) {
      this.sessionModelPatchStateBySession.delete(sessionId);
      return;
    }

    const confirmedState = this.getConfirmedSessionModelPatch(sessionId, sessionKey, model, source, thinkingLevel);
    if (source === SessionModelPatchSource.AgentModel && confirmedState) {
      console.debug(
        '[OpenClawRuntime] skipped sessions.patch before chat.send because the agent model is already confirmed.',
        `Session ${sessionId}.`,
        `OpenClaw key ${sessionKey}.`,
        `Model ${model}.`,
      );
      return;
    }
    if (confirmedState && this.isGatewayRpcDegraded()) {
      console.warn(
        '[OpenClawRuntime] skipped redundant sessions.patch before chat.send because gateway session RPCs are degraded.',
        `Session ${sessionId}.`,
        `OpenClaw key ${sessionKey}.`,
        `Model ${model}.`,
        `Source ${source}.`,
      );
      return;
    }

    try {
      await this.enqueueSessionModelPatch(sessionId, async () => {
        const currentConfirmedState = this.getConfirmedSessionModelPatch(sessionId, sessionKey, model, source, thinkingLevel);
        if (source === SessionModelPatchSource.AgentModel && currentConfirmedState) {
          console.debug(
            '[OpenClawRuntime] skipped queued sessions.patch before chat.send because the agent model is already confirmed.',
            `Session ${sessionId}.`,
            `OpenClaw key ${sessionKey}.`,
            `Model ${model}.`,
          );
          return;
        }
        if (currentConfirmedState && this.isGatewayRpcDegraded()) {
          console.warn(
            '[OpenClawRuntime] skipped queued redundant sessions.patch before chat.send because gateway session RPCs are degraded.',
            `Session ${sessionId}.`,
            `OpenClaw key ${sessionKey}.`,
            `Model ${model}.`,
            `Source ${source}.`,
          );
          return;
        }

        const openClawThinkingLevel = thinkingLevel
          ? resolveOpenClawThinkingLevelForModel(model, thinkingLevel)
          : undefined;
        await this.requestSessionPatchWithProfile({
          sessionId,
          sessionKey,
          patch: {
            model,
            ...(openClawThinkingLevel ? { thinkingLevel: openClawThinkingLevel } : {}),
            ...(isManagedSessionKey(sessionKey)
              ? { reasoningLevel: OpenClawSessionReasoningLevel.Stream }
              : {}),
          },
          source,
          reason: 'model sync before chat.send',
          timeoutMs: OpenClawRuntimeAdapter.SESSION_PATCH_SEND_TIMEOUT_MS,
        });
        this.markGatewayRpcSuccess();
        this.rememberSessionModelPatch(sessionId, sessionKey, model, source, openClawThinkingLevel || undefined);
      });
    } catch (error) {
      this.recordGatewayRpcFailure('sessions.patch', error);
      console.warn('[OpenClawRuntime] failed to patch the session model before chat.send:', error);
      const confirmedAfterFailure = this.getConfirmedSessionModelPatch(sessionId, sessionKey, model, source);
      if (confirmedAfterFailure && this.isGatewayRequestTimeout(error, 'sessions.patch')) {
        console.warn(`[OpenClawRuntime] continuing chat.send for session ${sessionId} after a redundant session model patch timed out.`);
        return;
      }
      this.sessionModelPatchStateBySession.delete(sessionId);
      if (source === SessionModelPatchSource.SessionOverride) {
        throw error;
      }
    }
  }

  private async assertTranscriptSafeForRun(options: {
    sessionId: string;
    sessionKey: string;
    agentId: string;
  }): Promise<void> {
    if (typeof this.engineManager.getStateDir !== 'function') {
      console.debug(
        '[OpenClawRuntime] skipped transcript safety inspection because the engine state directory is unavailable.',
        `Session ${options.sessionId}.`,
      );
      return;
    }

    // 安全检查是 advisory 的（Unknown 分支照常起跑），绝不允许它把整轮拖死。
    // 2026-11-02 客户机 8db0b292：legacy sessions.json 恒不存在（8.1 布局下已迁
    // 入 openclaw-agent.sqlite），本该微秒级 ENOENT 的 stat 被文件系统过滤驱动
    // （杀软/索引）拖到 60–85 秒 —— 首条指令静默无响应，点重发才走到 chat.send。
    // 超时按 Unknown 降级继续起跑，与下方 inconclusive 分支同语义。
    let inspection: OpenClawTranscriptSafetyInspection;
    const inspectionStartedAtMs = Date.now();
    try {
      inspection = await inspectOpenClawTranscriptSafetyWithTimeout(
        {
          stateDir: this.engineManager.getStateDir(),
          agentId: options.agentId,
          sessionKey: options.sessionKey,
        },
        OpenClawRuntimeAdapter.TRANSCRIPT_SAFETY_INSPECTION_TIMEOUT_MS,
      );
    } catch {
      console.warn(
        '[OpenClawRuntime] transcript safety inspection timed out after '
        + `${OpenClawRuntimeAdapter.TRANSCRIPT_SAFETY_INSPECTION_TIMEOUT_MS}ms; `
        + 'proceeding as inconclusive.',
        `Session ${options.sessionId}.`,
        `OpenClaw key ${options.sessionKey}.`,
      );
      return;
    }
    if (Date.now() - inspectionStartedAtMs > 1_000) {
      console.warn(
        '[OpenClawRuntime] transcript safety inspection was slow.',
        `Session ${options.sessionId}.`,
        `Elapsed ${Date.now() - inspectionStartedAtMs}ms.`,
      );
    }

    if (inspection.status === OpenClawTranscriptSafetyStatus.Unknown) {
      console.debug(
        '[OpenClawRuntime] transcript safety inspection was inconclusive.',
        `Session ${options.sessionId}.`,
        `OpenClaw key ${options.sessionKey}.`,
        `Reason ${inspection.reason ?? 'unknown'}.`,
      );
      return;
    }

    if (inspection.status === OpenClawTranscriptSafetyStatus.CompactionRequired) {
      console.log(
        '[OpenClawRuntime] active transcript reached the managed compaction threshold.',
        `Session ${options.sessionId}.`,
        `OpenClaw key ${options.sessionKey}.`,
        `Transcript bytes ${inspection.transcriptBytes ?? 'unknown'}.`,
      );
      return;
    }

    if (inspection.status === OpenClawTranscriptSafetyStatus.Blocked) {
      console.warn(
        '[OpenClawRuntime] blocked a run before gateway transcript loading because the active transcript is oversized.',
        `Session ${options.sessionId}.`,
        `OpenClaw key ${options.sessionKey}.`,
        `Transcript bytes ${inspection.transcriptBytes ?? 'unknown'}.`,
      );
      throw buildOpenClawTranscriptOversizedError(inspection);
    }
  }

  private async runTurn(
    sessionId: string,
    prompt: string,
    options: RunTurnOptions,
  ): Promise<void> {
    if (
      !prompt.trim()
      && (!options.imageAttachments || options.imageAttachments.length === 0)
      && !options.browserAnnotations?.length
    ) {
      throw new Error('Prompt is required.');
    }
    const imageAttachmentValidation = validateRuntimeImageAttachments(options.imageAttachments);
    if (imageAttachmentValidation.ok === false) {
      throw new Error(imageAttachmentValidation.error);
    }
    // 配置同步收敛闸（0926）：引擎处理 config reload 时会换代 prepared model
    // runtime owner，起跑前若不把在飞的配置同步等落地，turn 会在 chat.send 之后被
    // supersede 抛错（详见 src/main/libs/configSyncGate.ts 文件头）。超时则照常起跑。
    // 位置要求：必须排在 activeTurns.set() 之前——等待中的 turn 才算不得「活跃」，
    // 否则任何等 turn 空闲的投递侧逻辑都会跟它互相等死。
    if (hasInFlightConfigSync()) {
      const configSyncWaitStartedAtMs = Date.now();
      const configSyncSettled = await waitForConfigSyncSettled();
      console.log(
        '[OpenClawRuntime] waited for in-flight config sync before turn start.',
        `Session ${sessionId}.`,
        `Waited ${Date.now() - configSyncWaitStartedAtMs}ms.`,
        `Settled ${configSyncSettled}.`,
      );
    }
    const firstResponseTiming: FirstResponseTiming = { turnStartedAtMs: Date.now() };
    markCoworkTurnStart(sessionId);
    // 从这一刻起就算「用户正在这个会话上跑一轮」，尽管 activeTurns 要到 prompt
    // 构建与 gateway 预热之后才登记。渠道轮询的 cron 分支靠这个时间戳，才不会
    // 把启动中的用户轮判成「cron run 丢了终态」。见 syncChannelSessionRunStatus。
    this.userTurnStartedAtMs.set(sessionId, firstResponseTiming.turnStartedAtMs);
    // 配置重启工作量守卫的启动窗口登记（见 pendingTurnStartupAtMs 字段声明）：
    // 从 runTurn 进入到 activeTurns.set 之间——含 ensureGatewayClientReady 的握手——
    // 网关可能被饿住长达数十秒，这段时间快照必须报告 Busy，否则 deferred 硬重启
    // 会把还没起跑的这一轮连客户端一起掐掉（2026-10-30 66cc660f 现场）。
    // 登记 AFTER 上面 hasInFlightConfigSync 的等待：等待中的 turn 不算活跃，
    // 否则等 turn 空闲的投递侧逻辑会跟它互相等死（与 8075 行注释同一条纪律）。
    this.pendingTurnStartupAtMs.set(sessionId, firstResponseTiming.turnStartedAtMs);
    console.log(
      '[OpenClawRuntimeTiming] turn started.',
      `Session ${sessionId}.`,
      `Prompt length ${prompt.length}.`,
      `Image attachments ${options.imageAttachments?.length ?? 0}.`,
    );
    // Clear stop cooldown when user explicitly starts/continues a session
    this.stoppedSessions.delete(sessionId);
    this.manuallyStoppedSessions.delete(sessionId);
    if (this.activeTurns.has(sessionId)) {
      throw new Error(`Session ${sessionId} is still running.`);
    }

    const session = this.store.getSession(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    const confirmationMode = options.confirmationMode
      ?? this.confirmationModeBySession.get(sessionId)
      ?? 'modal';
    this.confirmationModeBySession.set(sessionId, confirmationMode);

    // City-clarification gate — LAST LINE OF DEFENSE (2026-09-14 night).
    //
    // The IPC handlers in main.ts already gate city-less weather asks, but a
    // 20:39 live session proved a "明天啥天气" start turn can still reach this
    // adapter (root cause of the IPC-level miss still being diagnosed — see
    // the gate-condition diagnostic log there). Whatever slips through must
    // not reach the engine: two models burned 17-50 tool calls defaulting to
    // Shanghai on exactly this shape today. Gated only when the caller opts
    // in (options.clarifyGate): IM/native-channel turns have no clarify-reply
    // → city-answer composition loop, so they keep the engine path.
    if (options.clarifyGate && isCityClarifyGateEnabled()) {
      const gateText = prompt.includes(DIRECT_REPLAY_PROMPT_MARKER)
        ? prompt.slice(0, prompt.indexOf(DIRECT_REPLAY_PROMPT_MARKER)).trim()
        : prompt;
      if (isWeatherQueryWithoutCity(gateText)) {
        console.warn(
          '[OpenClawRuntime] clarify gate (adapter level) intercepted a city-less weather ask '
          + `for session ${sessionId}; the IPC-level gate missed it. Replying locally.`,
        );
        pendingCityClarifications.set(sessionId, gateText);
        if (!options.skipInitialUserMessage) {
          const gatedUserMessage = this.store.addMessage(sessionId, {
            type: 'user',
            content: prompt,
          });
          this.emit('message', sessionId, gatedUserMessage);
        }
        const clarifyMessage = this.store.addMessage(sessionId, {
          type: 'assistant',
          content: CITY_CLARIFY_REPLY,
          // Structured fingerprint for history-based recovery (see
          // isClarifyReplyMessage) — wording-independent.
          metadata: { clarifyGateReply: true },
        });
        // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
        // 这里 turn 还没注册，只能看 options。
        if (options.isPrewarmTurn !== true) {
          this.store.updateSession(sessionId, { status: 'completed' });
          this.emit('message', sessionId, clarifyMessage);
          this.emit('sessionStatus', sessionId, 'completed');
        }
        return;
      }
    }

    if (!options.skipInitialUserMessage) {
      const messageSkillIds = options.messageSkillIds ?? options.skillIds;
      const imageAttachmentPreviews = buildCoworkImageAttachmentPreviews(options.imageAttachments);
      const goalSettingMetadata = buildGoalSettingMessageMetadata(prompt);
      const metadata = (
        messageSkillIds?.length
        || options.skillPlacements?.length
        || options.kitIds?.length
        || imageAttachmentPreviews?.length
        || options.selectedTextSnippets?.length
        || options.browserAnnotations?.length
        || goalSettingMetadata
      )
        ? {
          ...goalSettingMetadata,
          ...(messageSkillIds?.length ? { skillIds: messageSkillIds } : {}),
          ...(options.skillPlacements?.length ? { skillPlacements: options.skillPlacements } : {}),
          ...(options.kitIds?.length ? {
            kitIds: options.kitIds,
            ...(options.kitReferences?.length ? { kitReferences: options.kitReferences } : {}),
            ...(options.resolvedKitCapabilities ? { resolvedKitCapabilities: options.resolvedKitCapabilities } : {}),
          } : {}),
          ...(imageAttachmentPreviews?.length ? { imageAttachmentPreviews } : {}),
          ...(options.selectedTextSnippets?.length ? { selectedTextSnippets: options.selectedTextSnippets } : {}),
          ...(options.browserAnnotations?.length ? { browserAnnotations: options.browserAnnotations } : {}),
        }
        : undefined;
      if (options.selectedTextSnippets?.length) {
        console.log(
          `[OpenClawRuntime] persisted ${options.selectedTextSnippets.length} selected text excerpts in `
          + `local metadata for session ${sessionId}`,
        );
      }
      const userMessage = this.store.addMessage(sessionId, {
        type: 'user',
        content: prompt,
        metadata: { ...metadata, ...imageEditMessageMetadata(options.mediaReferences) },
      });
      this.refreshContinuityCapsule(sessionId, ContinuityCapsuleSource.UserMessage, {
        sourceMessageId: userMessage.id,
      });
      this.emit('message', sessionId, userMessage);
    }

    const agentId = options.agentId || session.agentId || 'main';
    // Loaded before the classify block below — the skill-context hint
    // (2026-09-17 leader decision: judged, not forced) needs agent.skillIds
    // and the agent's display name, and the model block further down reuses
    // the same lookup.
    const agent = this.store.getAgent(agentId);
    // 遗留列 `claude_session_id` 里的裸 uuid 在「main + 数字员工」的机器上
    // 引擎一律拒绝（AGENT_SELECTION_REQUIRED → INVALID_REQUEST，整轮 1s 内
    // 失败且重试必复现）。形态判定与重建逻辑见 resolveEngineSessionKey。
    const sessionKey = resolveEngineSessionKey(sessionId, agentId, session.claudeSessionId);
    this.rememberSessionKey(sessionId, sessionKey);
    const parsedGoalBootstrapCommand = parseOpenClawGoalCommand(prompt);
    const goalBootstrapCommand = shouldBootstrapGoalFromPrompt(parsedGoalBootstrapCommand)
      ? parsedGoalBootstrapCommand
      : null;
    let effectivePrompt = prompt;

    try {
      await this.assertTranscriptSafeForRun({ sessionId, sessionKey, agentId });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。ping
      // 的准备阶段失败也不能把用户的会话标红 —— 用户根本没发过东西。
      // turn 这时候还没注册，只能看 options。
      if (options.isPrewarmTurn !== true) {
        this.store.updateSession(sessionId, { status: 'error' });
        this.emit('error', sessionId, message);
      }
      throw error;
    }

    // 预热 ping 轮对 store / renderer 零可见（契约见 isPrewarmTurnActive）：这一轮
    // 是 app 在引擎 ready 后自己发的隐藏 ping，用户根本没碰过这个会话，却会把它
    // 标成 running —— 左侧列表冒出绿点、updated_at 被刷成「刚刚」，看起来就像
    // "另一个对话自己执行了"（2026-09-24 反馈）。此处 turn 尚未注册（注册在下面
    // 的 turn-slot guard 之后），所以只能看 options。
    if (options.isPrewarmTurn !== true) {
      this.store.updateSession(sessionId, { status: 'running' });
      this.emitSessionStatus(sessionId, 'running');
    }
    setCoworkProxySessionId(sessionId);

    // ── 技能路由前置段（Phase 1 · 2026-09-23 意图分类器改造）────────────────
    // 这一段原先在 model sync / goal bootstrap 之后，现整体前移到 gateway
    // warm-up 之前。两个目的：
    //   1. `automaticSkillRoutingAllowed` 只在这里算一次 —— 原先前置门与终门
    //      各算一遍，两处判据一旦漂移就会出现「门开了却没路由」的暗坑；
    //   2. 技能 shortlist/route 与下面的分类器 race **并发**（而不是串行叠加
    //      5s），分类器超时回 null 时技能候选已经就绪，最坏路径不叠加。
    // 依赖项都是纯计算：`resolveTurnSkillIds` 除 prompt 外不读会话状态，
    // `agent` / `session.messages` 在上面都已经就绪。
    //
    // 与旧位置唯一的语义差异：goal bootstrap 轮（用户发 `/goal …`）此处拿到的
    // `effectivePrompt` 还是原始 prompt，而非 bootstrap 之后的
    // formatGoalContinuationPrompt 文本 —— 那段续跑格式化文本本就不含技能诉求，
    // 按原始 prompt 判技能更准。bootstrap 自身的 await 仍留在原位不动：它要吃掉
    // 「分类器与 gateway warm-up 并行」的吸收窗口。
    //
    // 【非 auto 模式 · 本版本不改】技能/插件属于「对话上下文」的一部分，与模型
    // 是否 auto 无关，仍按 automaticSkillRoutingAllowed 正常执行；分类器在非 auto
    // 下不下发技能清单、不输出 skillId（见下面分类器块的门），技能照走 two-stage。
    // 插件侧已有 per-turn 过滤（`pluginFilter`，2026-10-04 落地），但**只由分类器
    // 驱动、且只在点名轮生效** —— 非 auto 轮不产生 pluginIds，插件工具面保持原样。
    //
    // ── 本次改造【还差什么没整完】（截至 2026-10-03）────────────────────────
    // 已落地：Phase 0（intentModelRouting.ts 数据层）+ Phase 1（这一段）+
    //   **Phase 3 的维度接线**（2026-10-01 用户拍板「完整生效」）：classification
    //   的 category 在下面的升档段换出榜单维度，`resolveStrongTierModel` 按维度
    //   重排强链后再取 head —— 「按任务类型选模型」自本日起真正生效；配套的升档
    //   方向闸 `isStrongTierUpgradeAllowed` 与台账 `dimension` 字段（两处写入点）
    //   同批落地，无开关、默认即生效。
    //   direct 通道（main.ts，默认关）同批做了同构接线，口径一致。
    //   **Phase 2 技能只读**（2026-10-02 起）已于 **2026-11-04 修复③摘除**（一致率
    //   81.6% < 90% 未转正，索引/skillId 解析/对照日志/台账写入全部删除，见上面分
    //   类器块的摘除注释）；**Phase 4 插件只读**（2026-10-03）保留且已于
    //   **2026-10-04 进写入**（分类器一次调用同时回答「哪个档 / 哪些插件」——
    //   下发 pluginIndex、输出 pluginIds，必须精确命中本轮下发的 id 集合，越界一律
    //   剔除）。two-stage 照跑且是唯一技能选择链路。
    //   改造 1a（技能两段错开 300ms + 各段窗口 2000ms）同批。
    // 没做的（按依赖顺序，想接着做从这里开始）：
    //   Phase 3a · 技能直选写入：**已随修复③作废**（2026-11-04，一致率不及格，
    //   两发版期间无重启计划）。将来若重启，需重设计索引下发与校验链路。
    //   Phase 4 · 插件直选写入：**2026-10-04 已落地**（把 pluginIds 变成真实的工具
    //       面收窄）。原先的三个卡点全部解决，解法记下来免得下次重新踩：
    //         ① `toolsAllow` 是**整个工具面**的白名单，按插件切会连核心工具一起切掉
    //            —— 解法不是把 pluginId 塞进 toolsAllow，而是在**引擎侧新开一个只
    //            覆盖插件维度的字段** `pluginFilter`（chat.send schema → dispatch →
    //            replyOptions → agent opts → attempt 工具面，只摘 getPluginToolMeta
    //            命中、且不在名单里的工具；无插件归属的核心/bundle 工具永不参与）。
    //         ② turnToolPolicy.ts:64-70 的纪律「分类器不得在模型发现工具之前摘工具」
    //            —— 用户裁决（2026-10-04）**「只在点名轮次收窄」**：分类器输出空数组
    //            时 app 侧不下发 pluginFilter，工具面保持原样；只有明确点名（非空）
    //            才收窄。纪律没有被推翻 —— 没有任何东西「主动」摘工具，只有分类器
    //            给出了明确指向时才收窄这一个维度。
    //         ③ app 侧转发开关与 schema —— 已复验（2026-10-04）：源码 schema
    //            （logs-chat.ts:184）接受该字段；vendor 与当前源码树同源（build-info
    //            的 commit 与源码树一致），且 `pluginFilter` **不**走
    //            OPENCLAW_CHAT_SEND_TOOLS_ALLOW 那道 env 门（那是 toolsAllow 的历史
    //            包袱，与插件过滤无关）。
    //       另一条硬约束仍在：只读期的 pluginIds 只为 auto 轮产生（整块分类器都在 auto
    //       门内），要做「非 auto 也自动切插件」得单独设计这条链路，别指望它。
    //   （注：Phase 3 原本把「维度接线」与「技能直选」写在同一条里，2026-10-01 只
    //     交付了维度接线那一半，技能直选拆出来记为 Phase 3a。）
    const systemPromptText = options.systemPrompt ?? session.systemPrompt ?? '';
    // 定时任务会话一律不带技能（2026-10-19 用户口径，判据见
    // shared/cowork/scheduledTaskSessionTitle）。`?? agent?.skillIds` 这条回落会把数字
    // 员工绑定的技能塞进本轮 —— 渲染侧已经把输入框的技能 chip 清掉了，这里不拦就等于
    // 「界面看着是空的，引擎那轮照样带着员工的技能跑」。
    //
    // 给 `[]` 而不是 `undefined`：三态在 resolveTurnSkillIds 里是有区别的 ——
    // undefined = 不给 skillFilter（全量技能面对模型可见），`[]` = 本轮显式无技能。
    // 用户当轮手选技能时 options.skillIds 非空，走原来的分支，不受影响。
    const sessionIsScheduledTask = isScheduledTaskSession(
      session.scheduledTaskId,
      session.title ?? '',
      session.parentSessionId,
    );
    const requestedSkillIds = options.skillIds
      ?? (sessionIsScheduledTask ? [] : agent?.skillIds);
    // ── 显式媒体技能增强（chenjin 侧，2026-09-22）──────────────────────────
    // 用户点名某个媒体技能（seedream/seedance…）或在 skillFilter 里带上时，把它
    // 并入本轮 skillFilter；并告知 mediaGenerationTurnInstruction「这是显式技能
    // 请求」→ 该轮不再发 [Media generation tools - NOT AVAILABLE]，交给技能完成。
    const explicitMediaSkillIds = resolveExplicitMediaGenerationSkillIds({
      prompt: effectivePrompt,
      skillFilter: options.skillIds,
    });
    const hasExplicitMediaSkillRequest = explicitMediaSkillIds.length > 0;
    const requestedTurnSkillIds = hasExplicitMediaSkillRequest
      ? Array.from(new Set([...(options.skillIds ?? []), ...explicitMediaSkillIds]))
      : requestedSkillIds;
    const hasMediaSkillActive = requestedTurnSkillIds?.some(isMediaGenerationSkillId) ?? false;
    const effectiveSkillIds = resolveMediaExclusiveSkillFilter({
      skillFilter: hasExplicitMediaSkillRequest ? requestedTurnSkillIds : options.skillIds,
      agentSkillIds: agent?.skillIds,
      selection: options.mediaSelection,
    });
    const mediaGenerationTurnInstruction = buildMediaGenerationTurnInstruction(
      options.mediaSelection,
      hasMediaSkillActive,
      options.workflowKind,
      effectivePrompt,
      hasExplicitMediaSkillRequest,
    );
    // 媒体技能对模型可见面的收窄标志（不看用户措辞、只看 selection + 是否显式点名，
    // 判定理由见 mediaGenerationPolicy.prefersPlatformMediaTools 的注释）。
    // 用途：① 技能发现段的键名与纪律句 ② 自动路由候选池 ③ 路由结果的兜底否决。
    const platformMediaToolsPreferred = prefersPlatformMediaTools({
      selection: options.mediaSelection,
      hasExplicitMediaSkillRequest,
    });
    let turnSkillIds = resolveTurnSkillIds({
      prompt: effectivePrompt,
      skillIds: effectiveSkillIds ?? requestedTurnSkillIds,
    });
    try {
      turnSkillIds = normalizeSkillFilterKeys(turnSkillIds, this.options.resolveSkillFilterKeys);
    } catch (error) {
      console.warn('[SkillCatalog] Failed to resolve skill filter keys; using requested keys.', error);
      turnSkillIds = normalizeSkillFilterKeys(turnSkillIds);
    }
    // Read unconditionally, even when automatic routing is off: the [ToolSurface]
    // diagnostic below always reports skillIndexCount.
    let enabledSkillIndex: readonly TurnSkillIndexEntry[] = [];
    if (this.options.getEnabledSkillIndex) {
      try {
        enabledSkillIndex = this.options.getEnabledSkillIndex() ?? [];
      } catch (error) {
        console.warn('[SkillRouter] failed to read enabled Skill index; continuing without automatic routing.', error);
      }
    }
    // 媒体技能永不参与自动技能路由：命中它们的正当路径只有"用户显式点名"，那条走
    // skillFilter（见 requestedTurnSkillIds），不经过这里。漏词轮次（生图意图没被
    // 正则认出来、mediaGenerationTurnInstruction 为空）如果不设这道闸，shortlist 会
    // 稳定选出 seedream 并把整轮交给技能链 —— 实测三轮 `Selected seedream`，对照句
    // 那一轮 SkillRouter 记录完全缺席。诊断用的 skillIndexCount 仍报**未过滤**的总数，
    // 这样从日志就能看出池子里有几个被排除了。
    const routableSkillIndex = enabledSkillIndex.filter(
      entry => !isMediaGenerationSkillId(entry.id),
    );
    if (routableSkillIndex.length !== enabledSkillIndex.length) {
      console.log(
        '[SkillRouter] excluded media generation skills from candidates.',
        `Excluded ${enabledSkillIndex.length - routableSkillIndex.length} of ${enabledSkillIndex.length}.`,
      );
    }
    // SINGLE source of truth for the turn's skill gate (see the note above).
    // `mediaGenerationTurnInstruction` — NOT `options.mediaSelection` — is the
    // media criterion: a default media-auto session carries a selection with no
    // generate intent, and gating on the raw option killed automatic business
    // skill routing for those sessions.
    const automaticSkillRoutingAllowed = options.allowAutomaticSkillRouting === true
      && !options.isPrewarmTurn
      && !options.workflowKind
      && !mediaGenerationTurnInstruction
      && !containsPlanModePrompt(systemPromptText)
      && (turnSkillIds?.length ?? 0) === 0;
    // The two-stage promise is CREATED here but AWAITED at its original site
    // (after model sync / goal bootstrap), so it overlaps the classifier race,
    // the model sync and the gateway warm-up instead of adding to them.
    const skillRoutePromise: Promise<{
      candidateSkillIds: string[];
      selectedSkillId: string | null;
    }> | null = automaticSkillRoutingAllowed
      ? (async () => {
        const routeStartedAtMs = Date.now();
        // 改造 1a：先让分类器 race 把请求发出去，再启动技能两段（背景见
        // SKILL_ROUTE_START_DELAY_MS 的注释）。计时起点在延迟**之前**，
        // 下面日志里的 Elapsed 含这段错开，观测时一眼能看出它的成本。
        await new Promise(resolve => setTimeout(resolve, SKILL_ROUTE_START_DELAY_MS));
        let candidates: TurnSkillIndexEntry[] = [];
        let selectedSkillId: string | null = null;
        try {
          const proxyPort = this.options.getSkillRouterPort
            ? this.options.getSkillRouterPort()
            : getOpenClawTokenProxyPort();
          if (enabledSkillIndex.length > 0 && proxyPort) {
            // `model` 只是**第一条腿**：turnSkillRouter 内部会再按
            // `resolveClassifyFallbackModels()`（ic-model / ic-model-bk）依次兜底，
            // 与档位分类器共用同一对 NewAPI 映射键和同一个 env 开关。主腿被网关
            // 拒绝（下线 / 403 / 返不出 JSON）时换腿重试，且腿之间共享本段那
            // 2000ms 预算 —— 兜底不会让这一轮变慢（见 turnSkillRouter 的
            // MIN_LEG_BUDGET_MS 注释）。2026-10-28 之前这里零兜底，主腿一挂
            // 自动技能选择就全场静默失效。
            candidates = await (this.options.shortlistTurnSkills ?? shortlistTurnSkills)({
              prompt: effectivePrompt,
              index: routableSkillIndex,
              port: proxyPort,
              model: resolveClassifyModel(),
              extraBody: resolveClassifyExtraBody(),
              // 改造 1a：单段预算 2500 → 1500（理由见常量注释）。
              timeoutMs: SKILL_ROUTE_STAGE_TIMEOUT_MS,
            });
          }
          if (
            candidates.length > 0
            && proxyPort
            && isLayaActiveArm({
              sessionId: sessionKey,
              candidateIds: candidates.map((candidate) => candidate.id),
              taskText: effectivePrompt,
              // F09：Plan Mode 轮不请求 Laya（未批准落盘/执行），保持原生策略。
              planMode: containsPlanModePrompt(systemPromptText),
            })
          ) {
            // T5 Laya Active（2026-11-16 自 model_router 移植；env 三件套默认全关，
            // 开启后按会话分组进入 laya 臂）：Active 臂由 Laya systemone 终选
            // （Stage1 短表 → 3 选 1，margin 门 0.10 为主门控）；成功轮 Native
            // Stage2 不启动（省一跳）；低 margin / 超时 / HTTP 错误 / 解析非法
            // 四型兜底回退并**采用 Native Stage2 的真实结果**（含其真实 null，
            // 不允许用 Laya 空结果伪装）。gate 未过的轮落到下方原路径，行为不变。
            const layaActiveOutcome = await selectActiveSkillAfterShortlist({
              // runId 延迟求值（skillRoutePromise 在 runId 铸造之后 await）。
              resolveRunId: () => runId,
              sessionId: sessionKey,
              planMode: containsPlanModePrompt(systemPromptText),
              taskText: effectivePrompt,
              candidates: candidates.map((candidate) => ({
                id: candidate.id,
                description: candidate.description,
              })),
              runNativeStage2: () => (this.options.routeTurnSkill ?? routeTurnSkill)({
                prompt: effectivePrompt,
                candidates,
                port: proxyPort,
                model: resolveClassifyModel(),
                extraBody: resolveClassifyExtraBody(),
                // 改造 1a：单段预算 2500 → 1500（理由见常量注释）。
                timeoutMs: SKILL_ROUTE_STAGE_TIMEOUT_MS,
              }),
            });
            if (layaActiveOutcome.handled) {
              selectedSkillId = layaActiveOutcome.selectedSkillId;
            }
          }
          if (selectedSkillId === null && candidates.length > 0 && proxyPort) {
            selectedSkillId = await (this.options.routeTurnSkill ?? routeTurnSkill)({
              prompt: effectivePrompt,
              candidates,
              port: proxyPort,
              model: resolveClassifyModel(),
              extraBody: resolveClassifyExtraBody(),
              // 改造 1a：单段预算 2500 → 1500（理由见常量注释）。
              timeoutMs: SKILL_ROUTE_STAGE_TIMEOUT_MS,
            });
          }
        } catch (error) {
          console.warn('[SkillRouter] routing failed; using no skill.', error);
        }
        // 兜底否决：候选池已在上面排除了媒体技能，正常不会走到这里；留着是防将来
        // 有人把过滤挪走或换成别的池子时，媒体技能又悄悄从路由进来。
        if (selectedSkillId && isMediaGenerationSkillId(selectedSkillId)) {
          console.warn(
            '[SkillRouter] rejected a media generation skill selection; platform media tools own that path.',
            selectedSkillId,
          );
          selectedSkillId = null;
        }
        console.log(
          '[SkillRouter] routing completed.',
          `Candidates ${candidates.map(candidate => candidate.id).join(',') || 'none'}.`,
          `Selected ${selectedSkillId ?? 'none'}.`,
          `Elapsed ${Date.now() - routeStartedAtMs}ms.`,
        );
        return {
          candidateSkillIds: candidates.map(candidate => candidate.id),
          selectedSkillId,
        };
      })()
      : null;

    // Engine-side tier routing (execution plan Step 3, sessions.patch channel).
    // PER-TURN classification (0914 领导评审#4: sessions mix trivial and heavy
    // requests — greeting → capability question → "design a PPT" → term
    // lookup — so a first-turn verdict must never pin the session). The rule
    // layer (Step 4) intercepts the cheapest shapes at 0ms (greetings, short
    // anaphora inherit the ledger verdict); everything else classifies fresh
    // each turn, started here so it runs in PARALLEL with the gateway client
    // warm-up below — classifications finishing within the gateway-ready
    // window (~2s) are fully absorbed; the 4s window (0913 §九) means only
    // genuinely slow classifications add wait, and those were null timeouts
    // under the old 2.5s wall anyway. Null + long-task shape takes the strong
    // tier for the turn (§九 fallback); null + short shape stays default.
    // User-pick rule: the UI pre-fills new sessions with the agent's current
    // model as modelOverride (CoworkView session creation) — that is a
    // remembered default, not a user decision. Only a modelOverride that
    // diverges from the agent default counts as user-picked (same rule as
    // the channel-sync model comparison above).
    let tierClassifyPromise: Promise<ClassifyDirectRaceResult | L2ChainResult> | null = null;
    // 本轮 turn 的 run id —— **2026-11-11 前置铸造**（原先在 gateway-ready 之后
    // 才 `randomUUID()`）：L2-chain 影子 race 在分类器块内即刻起跑，其 trace 必须
    // 写**同一个** runId，日报才能按 run_id 精确 join。
    //   修复前的实证缺陷：trace 取号发生在铸造之前，`l2ShadowRunId` 恒为空 →
    //   键退化成 `engine:<sessionId>:<ms>` 复合串，与台账裸 UUID 永不相等，
    //   精确 join 命中率 0%（38/38 全走 sessionId+近邻兜底），多轮会话下会
    //   错配 / 重复计数。
    //   铸造本身无副作用（纯 UUID），故前置安全；下方 routeUsage 的登记位不变。
    const runId = randomUUID();
    let tierClassifyStartedAtMs = 0;
    let tierClassifyModel = '';
    let tierClassifyTimeoutMs = DEFAULT_CLASSIFY_TIMEOUT_MS;
    // Phase 4 只读期（2026-10-03）：本轮下发给分类器的插件候选数（0 = 没下发）。
    // 只读期日志要用它，而算它的 `classifyPluginIndex` 是分类器调用块内的局部变量
    // —— 声明必须落在这里（块外、且在使用点之前），否则块内那句赋值会被 TDZ 拦下。
    let classifyPluginIndexCount = 0;
    // Phase 4-A（2026-10-04）：本轮下发的插件候选原文（id + 描述），carry out 给
    // 能力提示用 —— 点位在 buildTurnCapabilityPrompt，离这里几百行，块内的
    // `classifyPluginIndex` 到那儿早看不见了。与 count 同一条纪律：声明必须在
    // 使用点之前、块外，否则块内赋值撞 TDZ。
    let classifyPluginEntries: readonly TurnPluginIndexEntry[] = [];
    let tierClassifyHistoryUserMessages: string[] = [];
    let tierClassifyRuleHit: ClassificationRuleHit | null = null;
    // T3 形态 A：anaphora 台账判决在分类器块内读、合并层块外的 legacy 判定还要用
    // —— 块外先声明（null = 非指代轮，与块内语义一致），块内改赋值，免二次读盘。
    let anaphoraLedgerVerdict: ReturnType<typeof readLastRoutingVerdictBySession> | null = null;
    // 【媒体生成轮 · 2026-10-10】本轮由 main.ts 判定为生图/生视频（判据见
    // src/main/mediaTurnModelRouting.ts）。这类轮次把手选的对话模型中立化：
    // 驱动模型改用 agent 默认，且**全程不写库**——手选态一个字都不动（不
    // session.modelOverride 清引用，也不改 agent 默认模型）。见 RunTurnOptions
    // 上这段字段的完整说明。代价与边界（普通轮零影响、只看本轮措辞）都在那里。
    const mediaNeutralized = options.mediaGenerationTurn === true;
    // 【非 auto 模式 · 本版本不改】用户手选模型（manualModelSelection，或会话
    // modelOverride 偏离 agent 默认）时整块路由跳过：选了什么模型就跑什么模型，
    // 意图分类器不得改判、不得升档。技能/插件不在这道门的管辖内 —— 它们是
    // 「对话上下文」的一部分，仍按 automaticSkillRoutingAllowed 正常执行（见上面
    // 的技能前置段）。分类器在非 auto 下不下发技能清单、不产出 skillId，技能走
    // 原 two-stage 路径，与改造前完全一致。
    //
    // 媒体轮也走这道门（mediaNeutralized）：本轮已固定用 agent 默认模型，档位
    // 分类器不得再改判/升档 —— 档位链按**文本**能力排序，升档目标可能是读不了图
    // 的纯文本模型，落到媒体轮上会重演读图失败面。
    if (
      isEngineRouteTierEnabled()
      && !this.isSessionModelUserPicked(session)
      && !options.manualModelSelection
      && !mediaNeutralized
    ) {
      // 2026-09-17 leader decision: skill / digital-employee involvement is
      // no longer hard-forced to the strong tier (0916's skill-forced rule
      // fabricated a complex verdict and skipped the classifier — a
      // "你好" in a digital-employee session paid strong-tier latency/cost).
      // The session's skills/agent context now rides the classifier prompt as
      // an environment hint and the classifier judges the CURRENT request.
      // The null fallback below still upgrades long-deliverable shapes.
      // Skill-carrying sessions remain forced onto the engine channel (0914
      // #5 direct-eligibility gate) — this only decides the TIER. User-picked
      // models still suppress routing (the outer gate above) — an explicit
      // pick is a user decision, not a task property.
      const messageSkillIds = options.messageSkillIds ?? options.skillIds;
      const classifyProxyPort = getOpenClawTokenProxyPort();
      // Classifier model is FIXED (resolveClassifyModel), NOT the agent
      // modelRef: an agent model swap must not drag the classifier onto an
      // unsuitable model (2026-09-13: agent → qwen3.6-flash meant classify
      // also on qwen3.6 — guaranteed timeout, then null-pinned the session).
      const classifyModel = resolveClassifyModel();
      const skillContextHint = buildSkillContextHint({
        skillIds: messageSkillIds,
        kitIds: options.kitIds,
        // 'main' is the plain assistant, not a digital employee — the agent
        // name only rides the hint for configured employees.
        agentName: agentId !== 'main' ? agent?.name : undefined,
        agentSkillIds: agent?.skillIds,
      });
      if (classifyProxyPort && classifyModel.trim()) {
        const userContents = session.messages
          .filter(m => m.type === 'user')
          .map(m => m.content);
        // The current prompt was just appended to the store above (unless
        // skipInitialUserMessage); the classifier takes it separately as the
        // "current request" — drop it from the history slice.
        if (userContents.length && userContents[userContents.length - 1] === prompt) {
          userContents.pop();
        }
        tierClassifyHistoryUserMessages = userContents.slice(-2);
        // ── 2026-11-04 修复③：技能索引下发已删除（Phase 2 只读期收官）────────
        // 「转正考试」结果不及格：2026-11-03 全天 114 轮有效成绩，分类器直选与
        // two-stage 一致率 81.6% < 90% 及格线（分歧 21 轮 = 漏下发 10 / 误下发 7 /
        // 选错 4，对照 P3 基线 two-stage 准确率 97.3%），Phase 3a 写入切换按设计
        // 判据**不发生**。索引因此是纯成本：每条竞速腿各背一份 ~8.4KB 的 160 字版
        // 目录，算出的 skillId 只进日志与台账，生产上没人消费（依据《意图路由分析
        // _skill.md》§四/§六结论 3）。
        //
        // 删除式摘除（依据《意图路由修复说明.md》§3.2 A，默认生效，海总已裁定）：
        // - 本组装段、`skillIndex` 传参、`classifySkillId` 声明/赋值、台账 skillId
        //   写入、`[SkillRoute][readonly]` 对照日志全部删除 —— 恢复需 revert，
        //   不再提供 env 回滚（原 `COWORK_CLASSIFY_SKILL_INDEX` 开关随删）；
        // - 窗口回落：3500ms 只在插件索引还在时继续生效
        //   （`classifyPluginIndex` 条件保持原样）；
        // - two-stage 照跑且是**唯一**技能选择链路，skillFilter 双向契约一字不动；
        // - 台账 skillId 字段类型保留（历史行反序列化兼容，见 routingLedger
        //   停写注释），但引擎通道自此停写。
        // ── Phase 4：把插件索引一并发给分类器 ─────────────────────────────────
        // 与技能索引并列下发，让同一次调用顺带多回答一个问题「本轮该用哪些插件」。
        // **2026-10-04 起写入已接**：只读期（10-03 → 10-04）只进日志与台账；现在
        // 非空的 pluginIds 会作为 `pluginFilter` 真实收窄本轮插件工具面（接线与
        // 「空数组不下发」的折中口径见 chatSendParamsValue 处）。
        //
        // ⚠️ 这里**没有门可判** —— 与上面技能那道 automaticSkillRoutingAllowed 刻意
        // 不对称：插件侧根本不存在路由机制，也就没有「门」这个东西。能判的只有
        // 「分类器本轮真的跑了」（整个块已经在这道条件里）与「索引非空」。
        // 后果要说清楚：非 auto 轮**同样产生不了 pluginIds**，因为整块分类器都在
        // 非 auto 那道门外（见上面的注释）。将来做非 auto 的插件自动切换时，这条
        // 链路得单独设计，别指望它 —— 这与技能侧「非 auto 走 two-stage」是两回事。
        //
        // 取数失败照 enabledSkillIndex 的先例吞掉降级：插件目录读不出来（目录被删、
        // 权限）不该让整轮分类失败。
        let classifyPluginIndex: readonly TurnPluginIndexEntry[] | undefined;
        if (this.options.getEnabledPluginIndex) {
          try {
            const enabledPluginIndex = this.options.getEnabledPluginIndex() ?? [];
            classifyPluginIndex = enabledPluginIndex.length > 0 ? enabledPluginIndex : undefined;
          } catch (error) {
            console.warn(
              '[PluginRoute] failed to read enabled plugin index; continuing without plugin routing.',
              error,
            );
          }
        }
        classifyPluginIndexCount = classifyPluginIndex?.length ?? 0;
        classifyPluginEntries = classifyPluginIndex ?? [];
        tierClassifyModel = classifyModel.trim();
        // 带索引时窗口放宽到 CLASSIFY_WITH_SKILLS_TIMEOUT_MS：索引把 user message
        // 从一两行撑成目录，2500ms 可能不够。2026-11-04 修复③后技能索引不再下发，
        // 触发条件只剩插件索引 —— 测试环境 0 插件时窗口回落 2500ms（修复说明
        // §3.2#14）。env 覆盖优先级不变。
        // ⚠️ 实际窗口必须写回 tierClassifyTimeoutMs —— 台账的 classifyNullReason
        // 拿它区分 'timeout' 与 'thinking-tail'，这里写错会让超时被误记成解析失败。
        tierClassifyTimeoutMs = process.env.COWORK_DIRECT_CLASSIFY_TIMEOUT_MS
          ? Number(process.env.COWORK_DIRECT_CLASSIFY_TIMEOUT_MS)
          : classifyPluginIndex
            ? CLASSIFY_WITH_SKILLS_TIMEOUT_MS
            : DEFAULT_CLASSIFY_TIMEOUT_MS;
        // Step 4 rule layer (0913 decision ⑤): deterministic classes skip
        // the model call. Greeting → chitchat/simple; explicit continuation
        // (B1, 2026-11-05: 旧短指代族 + 宽承接族「照刚才的方法再来一份」) inherits
        // the ledger's latest valid classification as dimension context plus a
        // **tierFloor** off the latest effective tier (2026-09-16: a「继续」on a
        // nullFallback→strong long task stays strong instead of falling back
        // to flash). The ledger read only runs for continuation-shaped prompts.
        const anaphoraVerdict = isShortAnaphoraShaped(prompt)
          ? readLastRoutingVerdictBySession(sessionId)
          : null;
        anaphoraLedgerVerdict = anaphoraVerdict;
        tierClassifyRuleHit = matchClassificationRules({
          prompt,
          inheritedClassification: anaphoraLedgerVerdict?.classification ?? null,
          inheritedTier: anaphoraLedgerVerdict?.tier ?? null,
          // B5 补口：继承来源（latest-turn vs 更早轮）透传进 ruleHit → 台账 l1HistorySource。
          inheritedClassificationSource: anaphoraLedgerVerdict?.classificationSource ?? null,
        });
        if (tierClassifyRuleHit) {
          // Rule hit never called a model — empty model keeps the ledger's
          // model field on the primary leg (the id set above). B1 起 tier-only
          // 继承的 classification 为 null（不再伪造 'inherited:strong'），档位
          // 语义由 tierClassifyRuleHit.tierFloor 承载。
          tierClassifyPromise = Promise.resolve({
            classification: tierClassifyRuleHit.classification
              ? {
                  category: tierClassifyRuleHit.classification.category,
                  complexity: tierClassifyRuleHit.classification.complexity,
                }
              : null,
            model: '',
          });
        } else {
          tierClassifyStartedAtMs = Date.now();
          // L2-chain（2026-11-16 自 model_router 移植，engine 通道）：race（旧实现）
          // vs laya（新实现：Laya 推理 + 单腿兜底）。两条路径在 `tierClassifyPromise`
          // 这一层并轨（`Promise<ClassifyDirectRaceResult | L2ChainResult>`），
          // 由下游消费位按 effectiveComplexity 判生效。回退 = 一行 env
          // `COWORK_L2_CHAIN=race`（不影响 Stage2）。
          const l2ChainMode = resolveL2ChainMode();
          if (l2ChainMode === 'laya') {
            // ─ 链路 B：Laya 推理 + 单腿兜底；不走 race 竞速 ──
            // C3 影子 race：与 Laya 主路径**同一 tick** 火 off，settle 回调写独立
            // trace（零 bounded-await，零 turn 路径开销）。engine 侧直接写本轮
            // runId —— 与台账 run_id 同值，日报可精确 join（runId 已前置铸造）。
            if (isL2ShadowRaceEnabled()) {
              const shadowStartedAtMs = Date.now();
              settleShadowRaceTrace({
                promise: classifyDirectComplexityRace({
                  prompt,
                  historyUserMessages: tierClassifyHistoryUserMessages,
                  skillContextHint,
                  port: classifyProxyPort,
                  model: tierClassifyModel,
                  extraBody: resolveClassifyExtraBody(),
                  timeoutMs: tierClassifyTimeoutMs,
                  // 与 race 调用同参——保持 race/laya 信息面对称（D8）。
                  pluginIndex: classifyPluginIndex,
                  availableModelIds: this.options.getAutoFailoverAvailableModelIds?.() ?? null,
                }).catch((): ClassifyDirectRaceResult | null => null),
                runId,
                sessionId,
                channel: 'engine',
                startedAtMs: shadowStartedAtMs,
              });
            }
            tierClassifyPromise = classifyDirectByLayaChain({
              taskText: [
                `任务：${prompt.trim().slice(0, 2000)}`,
                // D8 信息面公平，与 race 同源。2026-11-15（P1-3）：label 从「[历史用户消息]」
                // 降级为「[指代上下文…]」——旧 label 会让分类模型把历史当判档依据（同一句
                // 「北京今天天气如何」带不带「你好」历史分别判 chitchat/simple 与
                // qa:knowledge/complex，跨两档）。外测证明 label 措辞仍不足以阻挡污染，
                // 升级为代码级门控：仅当最新输入出现指代/延续信号词时才附带历史
                // （shouldAttachHistoryForCoref），其余轮次判档腿只看本句输入。
                ...(tierClassifyHistoryUserMessages.length > 0 &&
                shouldAttachHistoryForCoref(prompt)
                  ? [`[指代上下文，仅供理解指代与任务延续，不参与本轮判类判档] ${tierClassifyHistoryUserMessages.join(' | ').slice(0, 500)}`]
                  : []),
                ...(skillContextHint
                  ? [`[会话环境 hint] ${skillContextHint.slice(0, 200)}`]
                  : []),
              ].join('\n'),
              timeoutMs: readL2LayaTimeoutMs(),
              deps: {
                runLlmFallback: async () => {
                  const fallbackStarted = Date.now();
                  // 单腿兜底（与 direct 通道 Step 3 同形态——不调用 race）。
                  const outcome = await classifyDirectComplexityOutcome({
                    prompt,
                    historyUserMessages: tierClassifyHistoryUserMessages,
                    skillContextHint,
                    port: classifyProxyPort,
                    model: readL2LayaFallbackModel(),
                    extraBody: resolveClassifyExtraBody(),
                    timeoutMs: tierClassifyTimeoutMs,
                    pluginIndex: classifyPluginIndex,
                  });
                  return {
                    classification: outcome.classification
                      ? {
                          category: outcome.classification.category,
                          complexity: outcome.classification.complexity,
                        }
                      : null,
                    failure: outcome.failure ?? null,
                    model: readL2LayaFallbackModel(),
                    latencyMs: Date.now() - fallbackStarted,
                  };
                },
              },
            });
            tierClassifyModel = 'laya';
          } else {
            // Dual-model race (0914 领导评审#2): the fixed classifier must not
            // be a single point of failure — a 429/slow tail on one leg is
            // covered by the other. extraBody lets thinking-disable
            // experiments run without code changes (§十#3).
            tierClassifyPromise = classifyDirectComplexityRace({
              prompt,
              historyUserMessages: tierClassifyHistoryUserMessages,
              skillContextHint,
              port: classifyProxyPort,
              model: tierClassifyModel,
              extraBody: resolveClassifyExtraBody(),
              timeoutMs: tierClassifyTimeoutMs,
              // （2026-11-04 修复③：`skillIndex` 传参已删除 —— 技能索引不再下发，
              // 见上面分类器块的摘除注释。）
              // Phase 4：插件索引照常下发（插件链路是修复说明 §3.1 红线，逐字保留）。
              // 窗口沿用同一个 CLASSIFY_WITH_SKILLS_TIMEOUT_MS —— 上面的放宽条件
              // 已经把「只带插件索引」也算进去了。
              pluginIndex: classifyPluginIndex,
              // Catalog snapshot (2026-09-17): classifier legs retired
              // server-side are chain-replaced instead of erroring every
              // turn — same source the auto-failover candidate filter uses.
              availableModelIds: this.options.getAutoFailoverAvailableModelIds?.() ?? null,
            });
          }
        }
      }
    }
    // （合并层没跑的轮 —— 手选 / 非 auto 门 / 媒体轮 / 开关关闭 —— 引擎通道
    // 自始不产生台账行：没有分类调用就没有行，B4/F5 的新字段只出现在真实
    // 分类过的行上。「手选跳过」的可观测性由 direct 通道的行承担，那里
    // classifyEnabled 时手选轮也照常写行。）

    firstResponseTiming.gatewayReadyStartedAtMs = Date.now();
    await this.ensureGatewayClientReady();
    if (this.cancelTurnStartupIfStopped(sessionId, 'gateway client became ready')) {
      return;
    }
    firstResponseTiming.gatewayReadyEndedAtMs = Date.now();
    console.log(
      '[OpenClawRuntimeTiming] gateway client ready.',
      `Session ${sessionId}.`,
      `Elapsed ${formatTimingDuration(firstResponseTiming.gatewayReadyStartedAtMs, firstResponseTiming.gatewayReadyEndedAtMs)}.`,
      `Total ${formatTimingOffset(firstResponseTiming.turnStartedAtMs, firstResponseTiming.gatewayReadyEndedAtMs)}.`,
    );
    this.startChannelPolling();

    // （runId 已在本函数开头前置铸造，见那里的说明——影子 trace 与台账共用
    //   同一个值，精确 join 依赖这一点。）
    const turnToken = this.nextTurnToken(sessionId);

    // 陈旧 override 清理（与 main.ts 的 resolveCoworkRunModelRef 同判据，理由见
    // isRetiredServerModelRef 注释）：会话里攥着已被服务端下架的模型时清掉，
    // 回落 agent 默认模型。渠道/定时任务这类不经 main.ts pre-run gate 的路径
    // 只有这里能拦。
    //
    // ⚠️ 只清 auto 态（`manualModelSelection !== true`）：手选态下这份引用可能是
    // 用户真的选了它 —— 不清、不换，让引擎的报错如实展示。完整纪律见
    // coworkAutoFailover.ts 文件头的《改这条链路之前必读》。媒体轮（mediaNeutralized）
    // 同理不清：它只是本轮不采用手选，不代表可以动用户写在会话里的选择。
    if (
      !mediaNeutralized
      && options.manualModelSelection !== true
      && isRetiredServerModelRef(
        session.modelOverride,
        this.options.getAutoFailoverAvailableModelIds?.() ?? null,
      )
    ) {
      console.warn(
        `[CoworkAutoFailover] session=${sessionId} still pinned the retired model `
        + `"${session.modelOverride}"; clearing it and falling back to the agent default.`,
      );
      this.store.updateSession(sessionId, { modelOverride: '' }, { touchUpdatedAt: false });
      this.notifySessionModelOverrideChanged(sessionId, '');
      // 局部视图同步：下面 currentModel 的解析要看到清理后的值。
      session.modelOverride = '';
    }

    // 媒体轮按「会话没有 override」处理：驱动模型直接回落 agent 默认，本轮不读
    // 用户手选（2026-10-10 用户要求）。下面两处写库都被 mediaNeutralized 挡住，
    // 所以手选态一个字都不动 —— 只是这一轮不用它。
    const effectiveOverride = mediaNeutralized ? '' : (session.modelOverride || '');
    const rawCurrentModel = effectiveOverride || agent?.model || '';
    // Normalize only agent-level model refs (may need provider migration).
    // Session modelOverride is user-selected and must not be rewritten.
    const currentModel = effectiveOverride
      ? rawCurrentModel
      : (rawCurrentModel ? this.normalizeModelRef(rawCurrentModel) : '');
    if (
      !mediaNeutralized
      && !session.modelOverride
      && currentModel
      && currentModel !== rawCurrentModel
      && agent?.id
    ) {
      this.store.updateAgent(agent.id, { model: currentModel });
    }

    // Engine-side tier routing: collect the parallel classification result
    // (in flight since before the gateway warm-up) and route THIS TURN.
    // complex/reasoning upgrades the turn's model through the existing
    // sessions.patch flow below. A null timeout leaves the verdict absent —
    // except the §九 long-task fallback: a null on a long-deliverable-shaped
    // prompt takes the strong tier for the turn (null-flash on a long task is
    // the measured worst path, §八 58-step death). Per-turn routing means no
    // pin: the next turn re-classifies (0914 领导评审#4 — mixed sessions must
    // flip tiers per message). classifyDirectComplexity never rejects, so
    // this await cannot throw.
    let effectiveModel = currentModel;
    // medium 路由（2026-11-11）：medium 轮在 group=2 主力池内换模型。台账的
    // tierEffective 必须据此写 'medium' —— 池内模型可能恰好在 strong 链上
    // （glm-5.1），按名字反查会把这轮误记成「申请 default 却升成 strong」。
    let mediumRouteApplied = false;

    // Vision route (2026-09-22 user request: "auto 模式贴图要自动切到能读图
    // 的模型，不该提示模型看不懂图"). The tier chains are ranked on TEXT
    // capability: both tier baselines and the strong chain head are text-only,
    // so an image turn left on them either renders nothing (the renderer
    // degrades the attachment to a file path once it believes the model is
    // blind) or dies upstream with `400 ... [Unexpected item type in
    // content.]` (the 2026-09-20 qwen3.7-max shape). An image IS the task, so
    // the turn aims at a vision-capable catalog model instead.
    // Same gate as tier routing above — a user-picked model is a user
    // decision and keeps today's behaviour (including the renderer hint).
    // 媒体轮同样跳过：本轮驱动模型已固定为 agent 默认，不再改判。
    const visionRoutingApplies = isEngineRouteTierEnabled()
      && !this.isSessionModelUserPicked(session)
      && !options.manualModelSelection
      && !mediaNeutralized;
    const turnImageCount = options.imageAttachments?.length ?? 0;
    // Pure vision-filtered snapshot (generation models and the text-only
    // reverse whitelist are already excluded at the injection site); null
    // when the turn is not an auto image turn or no snapshot is loaded.
    const visionCapableIds = visionRoutingApplies && turnImageCount > 0
      ? this.options.getVisionCapableModelIds?.() ?? null
      : null;
    // null when that catalog holds no vision model — the turn then keeps its
    // own model rather than being handed an invented one (the honest-error
    // contract the rest of routing follows).
    const visionRouteModel = visionCapableIds?.length
      ? resolveVisionCapableModel(visionCapableIds)
      : null;
    // Whether the model this turn would otherwise run on can read the images.
    // A model absent from the catalog counts as unable (it may be retired).
    const currentModelCanSeeImages = !!visionCapableIds && visionCapableIds.some(
      id => normalizeModelIdForFailover(id) === normalizeModelIdForFailover(currentModel),
    );
    // Tier verdict, carried out of the classify block for the turn-register
    // model-label trace (the tier consts are block-scoped and the log fires
    // further down). Diagnostics only — nothing routes off this string.
    let turnRouteSummary = 'tier=unclassified';
    // Phase 2 只读期的 classifySkillId 声明已随 2026-11-04 修复③一起删除（技能
    // 索引不再下发，无值可 carry —— 摘除清单见上面分类器块的注释）。
    // Phase 4：分类器直选的插件 id 列表，carried out of the classify block ——
    // 台账写入点（appendRoutingLedgerEntry）、对比日志与 chatSendParamsValue 的
    // pluginFilter 都在块外，块内看不见。
    //   `undefined` = 本轮没下发插件索引（分类器门未开：非 auto / 手选模型 / 索引为空）；
    //   数组（可以为空）= 下发了，已逐字校验命中索引、去重、截到 CLASSIFY_PLUGIN_MAX_IDS 个。
    // **2026-10-04 起生效**（此前只读）：非空时作为 `pluginFilter` 下发，收窄本轮插件
    // 工具面；空数组在 app 侧折成「不下发」（裁决理由见 chatSendParamsValue 处）。
    let classifyPluginIds: string[] | undefined;
    // Phase ① 只读观测（2026-10-03）：本轮分类维度，同样要 carried out of the
    // classify block —— turn 注册处的 `routingDimension`（observeMidTurnUpgrade
    // 据它挑升档目标：维度链 head 与综合链 head 不是同一个模型）在块外，
    // 而它原本是块内的一条 const，块作用域看不见。语义与台账 dimension 字段
    // 一致：null = 分类器没给判定（超时 / 非 auto 轮没起分类），'general' =
    // 判定到了但 category 无对应维度（链序不变），其余 = 已按该维度重排链序。
    let classifyDimension: IntentDimension | null = null;
    // P1-05（2026-11-13 审计）：tier 台账从「构造即提交」改为「构造 / 提交分离」——
    // 构造在 tier 块内完成（块内变量就地快照），提交挪到 vision 与 failover
    // 重选**之后**：视觉路由换到 visionRouteModel、auto-failover 换到 nextModel
    // 时同步补记 effectiveModel，台账从此记录真实执行模型，而不是 tier 块出口
    // 的中间值。仅补记模型名；tierEffective 仍记文本判档档位（视觉抢占不改判档语义）。
    let engineTierLedgerEntry: Parameters<typeof appendRoutingLedgerEntry>[0] | null = null;

    if (tierClassifyPromise) {
      const race = await tierClassifyPromise;
      // L2-chain（2026-11-11 D1 修订）：**两臂现在都产出真实 classification**——
      // Laya 臂经 systemone 的 category_choice 拿到十类，与 race 臂同形状。
      // category 是动态路由链的第一环（→ classifyDimension → 维度重排 → 该维度
      // head 模型）；此前 B 臂恒 null 使这条链整条失效（实测 43/43 强档轮
      // dimension 为 null、所有 complex 挤固定 head）。
      // 注意 L2 侧没有 pluginIssue 字段（B 臂不下发插件索引，C1 口径），
      // 故用可选读取而不是直接访问。
      const classification: DirectClassification | null = race.classification
        ? {
            category: race.classification.category,
            complexity: race.classification.complexity,
            ...('pluginIssue' in race.classification
              ? { pluginIssue: race.classification.pluginIssue }
              : {}),
            // P0-01（2026-11-13 审计）：pluginIds 必须同样透传——此前重组只带
            // category/complexity/pluginIssue，分类器直选的插件 id 在这里被丢弃，
            // pluginFilter 读 `classifyPluginIds` 恒 undefined，Phase 4「按判档收窄
            // 插件工具面」从未真正下发过。修复：可选 spread 逐字转发。
            ...('pluginIds' in race.classification
              ? { pluginIds: race.classification.pluginIds }
              : {}),
          }
        : null;
      const effectiveComplexity: ValidComplexity | null = classification
        ? classification.complexity
        : ('complexity' in race ? race.complexity : null);
      const isL2LayaResult = (r: ClassifyDirectRaceResult | L2ChainResult): r is L2ChainResult =>
        typeof (r as L2ChainResult).source !== 'undefined';
      const l2Chain: 'race' | 'laya' = isL2LayaResult(race) ? 'laya' : 'race';
      // Ledger records the model that actually produced the verdict (the
      // WINNING leg of the race); an all-null race keeps the primary leg's
      // id — that is the leg whose timeout the row's tookMs measures.
      // 2026-11-04 裁主腿后补充：全 null 行的 model 仍记主腿名，但主腿已不
      // 参与竞速 —— 该行实际跑的是两把映射键（见 race.legCount），model 字段
      // 此时只表示「配置的主分类器」，别再拿它对账哪条腿超时。
      if (race.model) tierClassifyModel = race.model;
      const classifyTookMs = tierClassifyRuleHit
        ? 0
        : (tierClassifyStartedAtMs ? Date.now() - tierClassifyStartedAtMs : 0);
      // null 兜底是并集（2026-09-23 用户报障，台账 0923）：分类器超时（null）
      // 时，「长任务形态」与会话上一轮实际跑的档位是两个独立信号，任一命中
      // 即升强档。上一轮档位的继承过去被 isShortAnaphoraShaped 的指代句式
      // 白名单挡在读台账之前——「按刚才的方式再来一张」三条正则全不命中，
      // 上一行台账白纸黑字写着 tier=strong 却从没被读过，同一 session 的生图
      // 第一轮 strong、第二轮 flash，相邻两轮档位跳变。
      //
      // 去掉句式白名单，改为「只在分类器失败时读一次台账」：分类器正常时它
      // 自己就按 prompt 里的「短指代按历史提问的真实任务定档」判定，本地规则
      // 不该越权枚举用户会怎么说；分类器挂了才轮到保守继承，方向与 0913 §九
      // 一致（null + flash 是最差组合）。话题真切换时分类器成功即覆盖。
      // L2-chain：null 兜底同样按 effectiveComplexity 判空——链路 B 臂
      // classification 恒 null，但 effectiveComplexity 可能有效（拿 Laya 或
      // 兜底腿的真实结论），不应误当「分类失败」去读台账继承。
      const nullInheritedVerdict = !effectiveComplexity && !tierClassifyRuleHit
        ? readLastRoutingVerdictBySession(sessionId)
        : null;
      // ── 2026-11-04 霍佳彤裁决（已被终裁⑤=B 取代）──────────────────────
      // 旧方向「收回并集、判据并入分类器 prompt」已被用户终裁取代：L3 定为 B ——
      // L2 主判 + 四条严格高置信保护规则，不再由模型 prompt 单独承担。
      // ──────────────────────────────────────────────────────────────────
      // 【硬规则 · 2026-09-28】长任务形态独立于分类器判决：命中即升档。
      //
      // 旧实现只在分类器**失败**（null）时拿它兜底，于是它被一个可能判错的 LLM
      // 判决推翻。2026-09-26 05:52 台账实证（用户 09-28 报障"做了个超烂的 ppt，
      // 根本没升"）：「帮我做一个ppt，关于新…」分类器 2373ms **正常返回**
      // `writing:draft / simple` —— simple 直接掐死升档，整个 PPT 跑在
      // qwen3.6-flash 上。可「做个…ppt」这条本地判定是确定性、0ms、不依赖模型的，
      // 它的重量在交付物里而不在句子里（同一件事写长了就被判成
      // agent:multi_step_planning/complex，09-21 台账），让分类器的 simple/medium
      // 覆盖它没有道理。所以改成与分类结论**取并集**：命中即升。
      //
      // 只改这条判定的**位置**，不碰词表 —— 往词表加词是 0923（auto 档位）与 0924
      // （生图技能）各踩一次的坑，只会把误判从一种句式搬到另一种。代价照实说：
      // 「分析这份数据」这类不在词表里的重活仍不升档，那是 Phase 3
      // （category → 榜单维度接线，见文件下方 6632 段）的活，不在本次范围。
      // B3（2026-11-16 自 model_router 移植）：宽词表退役为 legacy 影子，
      // strict 四规则（l3-strict-four-v1）接任——decideL3 按模式分派。
      const l3Decision = decideL3(prompt, { legacy: isLongTaskShaped });
      const longTaskShapeHit = l3Decision.strong;
      // 2026-10-03：继承那一臂加轻交互否决位（isLightInteractionShaped）。用户报障
      // 形态：「同一会话跑完复杂任务 → 顺手问『今天礼拜几』→ 分类器超时 →
      // nullInheritedTier='strong' → 强档模型答一句话」。上面那段注释只堵了
      // 「话题真切换时分类器成功即覆盖」，漏的正是「话题切换 × 分类器失败」这个交叉。
      //
      // 只否决继承臂，**不碰 longTaskShapeHit**（两臂独立，改动面最小）。
      // 两臂实际互斥：重活形态命中要求 prompt 含任务动词或交付物名词，而
      // isLightInteractionShaped 第三道判据（无交付物名词）会先返回 false。
      // B4：上述否决位与继承臂的新鲜度门一起，已迁入 decideTurnTier（三通道共用）。
      // 2026-11-15（海总追加）：单事实降档——判档模型把「查一个值」类短句误判
      // complex 的客户端确定性止血，详见 demoteSingleFactComplexity 头注释。
      // L1 strong 下限 / L3 高置信在此让位；台账、方向闸一律消费降档后的值。
      const singleFactDemote = demoteSingleFactComplexity({
        prompt,
        complexity: effectiveComplexity,
        category: race.classification?.category ?? null,
        l1TierFloor: tierClassifyRuleHit?.tierFloor ?? null,
        l3Strong: longTaskShapeHit,
      });
      const tierDecision = decideTurnTier({
        prompt,
        // L2-chain：effectiveComplexity（不是 classification？.complexity）——
        // laya 臂 classification 恒 null，不应让合并层当「分类失败」处理。
        l2Complexity: singleFactDemote.complexity,
        l1RuleHit: !!tierClassifyRuleHit,
        l1TierFloor: tierClassifyRuleHit?.tierFloor ?? null,
        l3Strong: longTaskShapeHit,
        inherited: nullInheritedVerdict,
      });
      // ── T3 旁路对比（形态 A，裁决⑥：compare 常开）──────────────────────
      // legacy 判定与 next 判定共用同一次分类结果与同一次台账读取（0 次额外模型
      // 调用）。era 语义里 null 轮的台账读取与现行同源（readLastRoutingVerdictBySession），
      // anaphora 轮已经在上面读过了（anaphoraLedgerVerdict），不重复读。词表/
      // 句式预门在 B1/B4 前后未变（era 快照可对拍）；legacyIsLongTaskShaped 是 era
      // 宽词表的独立重抄，不走 decideL3（那是 B3 的东西）。
      const routingChainMode = resolveRoutingChainMode();
      const legacyInheritedVerdict = !effectiveComplexity && !tierClassifyRuleHit
        ? (anaphoraLedgerVerdict ?? readLastRoutingVerdictBySession(sessionId))
        : null;
      const legacyTierDecision = LEGACY_COMPUTE_MODES.has(routingChainMode)
        ? decideLegacyTurnTier({
            prompt,
            // L2-chain：与合并层对齐——legacy 判定轴读的也是 effectiveComplexity。
            // B 臂分类 null 不应该让 legacy 认为分类失败。
            l2Complexity: effectiveComplexity,
            inheritedClassification: legacyInheritedVerdict?.classification ?? null,
            inheritedTier: legacyInheritedVerdict?.tier ?? null,
            channel: 'engine',
          })
        : null;
      // 形态 A 的生效位：legacy/compare 轮以 legacyTierDecision 为准（生效方），
      // next 轮照旧用 decideTurnTier（开关引入前的默认行为）。tierDecision 的
      // B5 字段（tierRequested/tierDecisionSource 等）继续全量落台账——在
      // compare 行上它就是新链路的"影子判定"，l1TierFloor/l2Status 不受影响。
      const wantsStrongTierForTurn = LEGACY_LIVE_MODES.has(routingChainMode) && legacyTierDecision
        ? legacyTierDecision.tier === 'strong'
        : tierDecision.tier === 'strong';
      const strongTierVia = (
        // P1-04（2026-11-13 审计）：via 的归因必须与生效方同判——swap 形态下
        // legacyTierDecision 只是影子记账（照算非 null），此前只判 `legacyTierDecision`
        // 非空会把影子方的 via 写进台账，「升档归因」在 swap 行上指向错误来源。
        LEGACY_LIVE_MODES.has(routingChainMode) && legacyTierDecision
          ? legacyTierDecision.via
          : tierSourceToLedgerVia(tierDecision.source)
      ) as 'engine-route' | 'null-fallback' | 'long-task-shape' | 'l1-inherited';
      // Upgrade target comes from the STRONG CHAIN HEAD (2026-09-21), no
      // longer the frozen DIRECT_STRONG_TIER_MODEL constant — a product
      // reorder of the chain now decides which model complex turns actually
      // run on. Catalog-filtered: a head retired server-side upgrades to the
      // next live candidate instead of failing every complex turn.
      //
      // Phase 3 (2026-10-01): the head is now picked off a **dimension-ordered**
      // chain — the classifier's category decides which leaderboard capability
      // dimension the turn is ranked by, so「推理类用推理强的、编程类用编程强的」
      // actually happens. `classifyDimension` is null only when the classifier
      // itself returned nothing (null/timeout), in which case the chain comes
      // back identically and this line is byte-for-byte the pre-Phase-3
      // behaviour. 'general' means the verdict arrived but the category has no
      // mapped dimension (chitchat, and short-anaphora-tier's
      // 'inherited:strong') — chain order is kept on purpose.
      classifyDimension = resolveDimensionForClassification(classification);
      // （2026-11-04 修复③：classifySkillId 赋值已删除 —— classification 里不再
      // 有 skillId 键，模型即使吐出也不被解析，见 directCoworkClassify。）
      // Phase 4 只读期：分类器直选的插件 id（只在下发了索引时存在此键；越界 / 非
      // 字符串 / 重复已在 directCoworkClassify.toClassification 里剔除干净）。
      // 与技能不同，这里**没有对照组** —— 插件侧不存在 two-stage 那样的既有路由，
      // 所以没有 `[SkillRoute][readonly] ... match=` 那种一致率可算，只能看分布
      // （分类器拿到插件目录后到底会选谁、会不会滥选）。这条日志就是那个观测面。
      classifyPluginIds = classification?.pluginIds;
      if (classification?.pluginIssue) {
        console.warn(
          `[PluginRoute][degraded] session=${sessionId.slice(0, 8)}`
          + ` enabled=${classifyPluginIndexCount}`
          + ` issue=${classification.pluginIssue} (pluginFilter not applied)`,
        );
      }
      if (classifyPluginIds !== undefined) {
        console.log(
          `[PluginRoute][readonly] session=${sessionId.slice(0, 8)}`
          + ` enabled=${classifyPluginIndexCount}`
          + ` picked=${classifyPluginIds.length ? classifyPluginIds.join(',') : 'none'}`,
        );
      }
      // 清单快照取一次，两个用途共用：① resolveStrongTierModel 的目录过滤；
      // ② 方向闸判「current 是否已被服务端下架」（下架即放行换掉，见该函数
      // 2026-10-02 补的那条分支）。纯查询，但没必要调两次。
      const routeAvailableModelIds = this.options.getAutoFailoverAvailableModelIds?.() ?? null;
      const strongTierModel = resolveStrongTierModel(
        routeAvailableModelIds,
        classifyDimension,
      );
      // An image turn must not upgrade onto a text-only strong head: the aim
      // becomes the vision model instead (resolved off the same chain order,
      // so it stays domestic-only and quality-ordered).
      const upgradeTarget = visionRouteModel ?? strongTierModel;
      // 升档方向闸只作用于**文本强档目标**。vision 是另一套语义（图轮必须换到能
      // 读图的模型），必须无条件优先 —— 若把闸也套到 vision 上，current 已是强链
      // 靠前模型（如 glm-5.3）的带图轮会被拦在文本强档，下面 7155 起的 vision 兜底
      // 块虽然还会换模型，但台账 upgradeTrail 会漏记、via='vision' 统计失真。
      const visionOverride = visionRouteModel !== null;
      // 方向闸的位次口径随 `classifyDimension` 走（2026-10-02）：目标是从维度重排
      // 链取的，闸就在同一条链上比位次 —— 否则 failover 把基线换成链上靠前的模型
      // 之后，所有维度目标都会被判「变差」而永久拦死（实测见
      // isStrongTierUpgradeAllowed 的注释）。
      const directionGateBlocked = wantsStrongTierForTurn
        && !!strongTierModel
        && !visionOverride
        && !isStrongTierUpgradeAllowed(
          currentModel, strongTierModel, classifyDimension, routeAvailableModelIds);
      const upgradedToStrongTier = wantsStrongTierForTurn
        && !!upgradeTarget
        && currentModel !== upgradeTarget
        && (visionOverride
          || isStrongTierUpgradeAllowed(
            currentModel, strongTierModel, classifyDimension, routeAvailableModelIds));
      // B4/F5：申请 strong 但没升成的六枚原因（设计 §8.2：区别「未发生升级」
      // 和「发生错误」）。升档成功 → null；没申请 strong → null。合并层没跑的
      // 轮本来就没有台账行，manual-selection/disabled-route 只出现在 direct 行。
      let upgradeBlockedReason: RoutingLedgerEntry['upgradeBlockedReason'] = null;
      if (wantsStrongTierForTurn && !upgradedToStrongTier) {
        if (visionOverride) upgradeBlockedReason = 'vision-override';
        else if (!strongTierModel) upgradeBlockedReason = 'no-target';
        else if (currentModel === upgradeTarget) upgradeBlockedReason = 'no-model-change';
        else if (directionGateBlocked) upgradeBlockedReason = 'direction-gate';
        else if (
          !routeAvailableModelIds
          || !routeAvailableModelIds.has(normalizeModelIdForFailover(upgradeTarget))
        ) upgradeBlockedReason = 'unavailable-model';
      }
      if (upgradedToStrongTier) {
        effectiveModel = upgradeTarget;
      } else if (
        // ── Medium 轮按 category 维度路由到「主力模型池」（2026-11-11 海总拍板）──
        // 与 direct 通道同构：修复前 medium 轮 effectiveModel 保持 currentModel
        //（agent 默认模型），「按类别动态选模型」在 medium 档缺失。这里在平台
        // group=2 主力池内按维度重排选 head；方向闸保证不降级（当前已是强档模型
        // 时 isMediumRouteAllowed 直接 false）。
        !wantsStrongTierForTurn
        && !visionOverride
        && isMediumRouteEnabled()
        && singleFactDemote.complexity === 'medium'
        && !this.isSessionModelUserPicked(session)
        && !options.manualModelSelection
        && !mediaNeutralized
      ) {
        const mediumPool = this.options.getMediumPoolModelIds?.() ?? [];
        if (mediumPool.length > 0) {
          const mediumTarget = resolveMediumTierModel(
            mediumPool,
            routeAvailableModelIds,
            classifyDimension,
          );
          if (
            mediumTarget
            && mediumTarget !== effectiveModel
            && isMediumRouteAllowed(
              effectiveModel,
              mediumTarget,
              mediumPool,
              classifyDimension,
              routeAvailableModelIds,
            )
          ) {
            console.log(
              `[OpenClawRuntime] medium-route session=${sessionId} `
              + `${effectiveModel || '(default)'} → ${mediumTarget}`
              + ` dim=${classifyDimension ?? 'none'}`,
            );
            effectiveModel = mediumTarget;
            mediumRouteApplied = true;
          }
        }
      } else if (
        // ── Simple 轮收敛到「极速池 head」（2026-11-12 海总拍板）──
        // 修复前 simple 轮（含打招呼 rule=greeting 腿）effectiveModel 保持
        // currentModel —— 而后端目录 isDefaultText=1 落在 qwen3.7-max（group3
        // 旗舰）时，最轻的寒暄跑最贵的档（2026-11-12 测试机与 dev 双复现；后端
        // 已确认默认模型不会改）。与 medium 路由同结构、同一组门：strong 轮决不
        // 让位（wantsStrongTierForTurn 前置）、手选模型 / 媒体生成轮 / vision 覆盖
        // 一律豁免；COWORK_SIMPLE_ROUTE=0 可整体回退。目标恒取 group=1 综合分
        // head（resolveSimpleBaselineModel 内含目录过滤与 honest-error 空串），
        // 目标与当前相同则不换 —— 停在极速 head 的会话零开销。
        !wantsStrongTierForTurn
        && !visionOverride
        && isSimpleRouteEnabled()
        && singleFactDemote.complexity === 'simple'
        && !this.isSessionModelUserPicked(session)
        && !options.manualModelSelection
        && !mediaNeutralized
      ) {
        const simpleTarget = resolveSimpleBaselineModel(routeAvailableModelIds);
        if (simpleTarget && simpleTarget !== effectiveModel) {
          console.log(
            `[OpenClawRuntime] simple-route session=${sessionId} `
            + `${effectiveModel || '(default)'} → ${simpleTarget}`
            + ` rule=${tierClassifyRuleHit?.ruleId ?? 'classify'}`,
          );
          effectiveModel = simpleTarget;
        }
      }
      turnRouteSummary =
        `tier=${wantsStrongTierForTurn ? 'strong' : 'default'} `
        + `upgraded=${upgradedToStrongTier} visionTarget=${visionRouteModel ?? 'none'}`
        + ` dim=${classifyDimension ?? 'none'}`;
      // Routing ledger W2/W3 (engine channel, 0913 decision A): the classify
      // outcome (success and null both) plus the upgrade record when this
      // turn promotes to the strong tier. Per-turn routing (0914 评审#4)
      // means pinned is always false; a null-fallback upgrade carries via
      // 'null-fallback' so stats can separate judged upgrades from
      // conservative ones (tier records the EFFECTIVE tier, which for a null
      // fallback row is strong). Fire-and-forget, write failures silent by
      // contract. Rule hits carry ruleId (Step 4) and zero latency — stats
      // exclude them from the model-latency quantiles.
      // C3-radical：trace 落盘已在影子 promise settle 回调里完成（layaTierChain），
      // 这里零等待零串行——另见 main.ts 同 shape 说明。
      // P1-05：这里只构造不提交，提交点挪到 vision / failover 重选之后（见块外
      // engineTierLedgerEntry 的声明处说明）。
      engineTierLedgerEntry = {
        ts: new Date().toISOString(),
        sessionId,
        channel: 'engine',
        enginePhase: this.getEngineStatusSnapshot().phase || 'unknown',
        input: {
          recentUserMessages: [...tierClassifyHistoryUserMessages, prompt].slice(-3),
        },
        result: classification
          ? {
              category: classification.category,
              // 2026-11-15 单事实降档：台账 result 一律反映本轮生效 complexity
              // （降档轮记 simple），否则统计侧与短指代继承臂会消费到误判 complex。
              complexity: singleFactDemote.complexity,
            }
          : singleFactDemote.complexity
            ? { category: 'laya-tier-chain', complexity: singleFactDemote.complexity }
            : null,
        // Phase 3: 这轮升档目标按哪个维度排出（缺省 = 维度未参与；'general' = 参与
        // 了但 category 无对应维度）。两个写入点（本处与 main.ts direct 通道）必须
        // 同步，否则两通道口径漂移。
        dimension: classifyDimension ?? undefined,
        // （2026-11-04 修复③：Phase 2 的 skillId 写入已删除 —— 引擎通道自此
        // 停写，字段类型保留在 routingLedger只为历史行反序列化。）
        // Phase 4 只读期：分类器直选的插件 id。**只读阶段它不生效** —— 插件工具面
        // 本轮完全没有动。缺省 = 本轮没下发插件索引（分类器门未开 / 索引为空）。
        // **direct 通道刻意不写这个字段**：direct 侧不下发插件索引，缺省即「未参与」
        // —— 与 skillId 同口径，别照着「两处必须同步」去补。
        pluginIds: classifyPluginIds,
        // B1 起规则命中轮 classification 可为 null（tier-only 继承），但那不是
        // 分类器失败 —— 没发模型请求，没有 nullReason 可归因。规则行照旧
        // nullReason=null（stats 靠 ruleId 识别规则行，同层不重复记原因）。
        // L2-chain：按 effectiveComplexity（不是 classification）判 null ——
        // race 臂等价于 classification；链路 B 的「分类失败」形态就是
        // effectiveComplexity === null（双挂），与旧 classifyNullReason 的
        // 窗口内/外二分口径兼容。
        nullReason: tierClassifyRuleHit || effectiveComplexity !== null
          ? null
          : classifyNullReason(classification, classifyTookMs, tierClassifyTimeoutMs),
        // 2026-11-04 费用最小记账：本轮竞速实际发出的腿数（含全灭补跑腿）与单腿
        // 请求 body 字节数。三腿都计费、败腿 token 照付，但金额原本只能查服务商
        // 账单 —— 这两个字段把「每轮付几条腿的钱」变成台账可观测（分析文档 §2.4
        // 成本盲区）。缺省 = 规则层 0ms 路径（没发请求）。
        // L2-chain：layaChain 没有 race legs / bodyBytes 的概念——其调用是
        // systemone 单点 + 单腿兜底，不沿用 race 计费字段；这两个 race 费用
        // 字段只在 race 臂行出现，laya 臂由 layaLatencyMs / fallbackApplied /
        // layaFallbackComplexity 等字段表达真实代价。
        ...(l2Chain === 'race' && 'legCount' in race ? {
          raceLegs: (race as ClassifyDirectRaceResult).legCount,
          raceBodyBytes: (race as ClassifyDirectRaceResult).bodyBytes,
        } : {}),
        model: tierClassifyModel,
        tookMs: classifyTookMs,
        tier: wantsStrongTierForTurn ? 'strong' : 'default',
        pinned: false,
        ruleId: tierClassifyRuleHit?.ruleId
          // 2026-11-15 单事实降档：L1 未命中的降档轮在此露出可排查的标记。
          ?? (singleFactDemote.demoted ? SINGLE_FACT_DEMOTE_RULE_ID : undefined),
        l3RuleId: l3Decision.ruleId ?? undefined,
        l3PolicyVersion: L3_POLICY_VERSION,
        l3Mode: l3Decision.mode,
        // L2-chain 9 字段：laya 臂全字段；race 臂/规则命中轮不写。
        ...(l2Chain === 'laya' && !tierClassifyRuleHit ? {
          l2Chain: 'laya' as const,
          layaComplexity: isL2LayaResult(race) && race.source === 'laya' && race.complexity !== 'reasoning'
            ? race.complexity
            : null,
          layaLatencyMs: isL2LayaResult(race) ? race.latencyMs : null,
          layaFallbackApplied: isL2LayaResult(race) ? race.fallbackApplied : false,
          layaFallbackComplexity: isL2LayaResult(race) ? race.fallbackComplexity : null,
          // C3-radical：shadow race 数据走独立 trace 文件（layaTierChain），
          // shadowRace*/l2ChainDivergent/Divergence 五项不写——避免与 trace 文件
          // 双源歧义；日报 join run_id 取回（engine 侧 runId 与台账 run_id 同值）。
          // P0 修正：routingPolicyVersion 不再覆写「l1-l3-v3」——B 臂行语义版本仍是
          // l1-l3-v3（判档合并层未变）；实验轴标签由 l2Chain='laya' 独担。
        } : {}),
        ...buildTierLedgerFields({
          decision: tierDecision,
          l1RuleHit: !!tierClassifyRuleHit,
          l1TierFloor: tierClassifyRuleHit?.tierFloor ?? null,
          // L2-chain：hasClassification 用 effectiveComplexity 判「拿到了有效
          // complexity」，不是「classification 对象不为 null」——laya 臂
          // classification 恒 null 但 effectiveComplexity 可能有效。
          hasClassification: effectiveComplexity !== null,
          l2Failure: race.failure ?? null,
          pluginIssue: classification?.pluginIssue ?? null,
          l3: l3Decision,
          l3Evidence: l3Decision,
          upgradeApplied: upgradedToStrongTier,
          directionGateBlocked,
          hasUpgradeTarget: !!upgradeTarget,
        }),
        // B4/F5：六枚被拦原因 + 实际执行档位，覆盖 buildTierLedgerFields 里的
        // 旧两枚兜底（direction-gate/no-target）—— 两侧走同一合并表，展开后的
        // 值不会落回旧口径。
        upgradeBlockedReason,
        // medium 路由换到的模型可能恰好在 strong 链上（glm-5.1），显式写
        // 'medium'，避免按名字反查把 default 轮误记成 strong。
        tierEffective: resolveTierEffective(effectiveModel, mediumRouteApplied),
        // B5 补口（台账三字段方案缺陷 1）：无显式选模的轮 currentModel 为空，
        // effectiveModel 拿不到 → tierEffective 恒 unknown；而这类轮的真实执行
        // 模型来自引擎配置的 agents.defaults.model（本 build 的 agent 默认）。
        // 台账写 effectiveModel = 换到的模型，空时兜底 agent 默认 —— 原始名可重算。
        effectiveModel: effectiveModel || this.resolveAgentDefaultModelRef(session),
        // B5 补口（缺陷 2）：L1 规则 id 独立成字段——历史 ruleId 曾被其它规则共用
        //（'skill-forced'），统计需要明确属于 L1 的一格。与旧 ruleId 并存不改语义。
        l1RuleId: tierClassifyRuleHit?.ruleId,
        // B5 补口（缺陷 3）：继承来源——本轮继承的分类来自最近一轮还是更早的轮。
        l1HistorySource: tierClassifyRuleHit?.historySource ?? undefined,
        // T6 补口：台账与 trace 共用同一个 run id，意图判档 × 执行结果从此可
        // 精确 join（不再靠 ts 邻近匹配）。
        run_id: runId,
        // T3（compare 双判记账）：legacy/compare 轮才有 legacyTierDecision；
        // next 轮缺省（台账字段全部可选追加，旧行照常反序列化）。tier 字段
        // 记录的是**生效方**结论（compare 下即 legacyTier），nextTier/其来源
        // 是影子判定的完整留痕——分歧行靠三个字段拼出全貌。
        ...(legacyTierDecision ? {
          legacyTier: legacyTierDecision.tier,
          nextTier: tierDecision.tier,
          nextTierSource: tierDecision.source,
          chainDivergent: legacyTierDecision.tier !== tierDecision.tier,
          chainDivergence: legacyTierDecision.tier === tierDecision.tier
            ? null
            : (legacyTierDecision.tier === 'strong' ? 'legacy-only-strong' : 'next-only-strong'),
        } : {}),
        upgradeTrail: upgradedToStrongTier
          ? [{
              ts: new Date().toISOString(),
              from: currentModel,
              to: upgradeTarget,
              via: visionRouteModel && upgradeTarget === visionRouteModel
                ? 'vision'
                : strongTierVia,
            }]
          : undefined,
      };
      // Phase 3 可观测性：一眼看出「这轮按什么维度选了谁、依据哪张表的哪个分、
      // 有没有被方向闸拦下」。vision 覆盖时 target 显示的是视觉模型，与文本维度
      // 无关，就不展开 target 段，免得误导排查。target 只在**真的升档**时才展开：
      // default 档这轮不换模型，报出 target 会让人误以为模型换了。
      const dimensionTrace = classifyDimension && classifyDimension !== 'general'
        ? ` dim=${classifyDimension}/${DIMENSION_LABEL[classifyDimension]}`
          + (wantsStrongTierForTurn && upgradeTarget && !visionOverride
            ? ` target=${describeModelDimensionScore(upgradeTarget, classifyDimension)}`
            : '')
          + (directionGateBlocked ? ' directionGate=blocked' : '')
        : (classifyDimension === 'general' ? ' dim=general(链序)' : ' dim=none');
      console.log(
        `[CoworkEngineRoute] classify session=${sessionId} ` +
        `result=${classification ? `${classification.category}/${classification.complexity}` : 'null'} ` +
        `took=${classifyTookMs}ms tier=${wantsStrongTierForTurn ? 'strong' : 'default'}`
        // B4 起 undecided 是独立档位语义：与 default 执行相同（不升档），但台账
        // 统计要能分开「判了 simple」与「没判出来」。日志同样带 source 方便
        // 对账（l2_decision/l1_inherited_tier/l3_*/classifier_failed/empty_input）。
        + (tierDecision.tier === 'undecided' ? ' undecided' : '')
        + (wantsStrongTierForTurn ? ` via=${strongTierVia}` : '')
        + (longTaskShapeHit ? ' longTaskShape=hit' : '')
        + (tierClassifyRuleHit ? ` rule=${tierClassifyRuleHit.ruleId}` : '') +
        dimensionTrace,
      );
    }

    // Vision route, remaining cases. The tier verdict above is about the TEXT
    // complexity, so a default-tier image turn is just as blind as a strong
    // one — and the tier block only ran when a classification promise existed.
    // 2026-09-22 user decision: an auto image turn runs on the TOP
    // image-capable model, not merely on "whatever happens to see images".
    // Reading an image IS the task, so a text-simple verdict ("what's in this
    // picture?" classifies as qa:knowledge/simple) must not keep the turn on
    // the fast baseline just because that baseline happens to read images.
    if (visionRoutingApplies && turnImageCount > 0) {
      if (!visionRouteModel) {
        console.warn(
          `[CoworkVisionRoute] session=${sessionId} turn carries ${turnImageCount} image(s) ` +
          'but the catalog resolved no image-capable model; keeping the turn model unchanged.',
        );
      } else if (normalizeModelIdForFailover(effectiveModel) !== normalizeModelIdForFailover(visionRouteModel)) {
        console.log(
          `[CoworkVisionRoute] session=${sessionId} turn carries ${turnImageCount} image(s); ` +
          `model "${effectiveModel || 'none'}"` +
          `${currentModelCanSeeImages ? ' (image-capable but not the top vision model)' : ' cannot read them'}` +
          ` → "${visionRouteModel}".`,
        );
        effectiveModel = visionRouteModel;
        // P1-05：视觉重选同步补记台账快照（构造/提交分离的意义所在）。
        if (engineTierLedgerEntry) {
          engineTierLedgerEntry.effectiveModel = visionRouteModel;
        }
      } else {
        // Already on the vision target via the tier upgrade above — log it so
        // the turn is traceable without depending on the ledger.
        console.log(
          `[CoworkVisionRoute] session=${sessionId} turn carries ${turnImageCount} image(s); ` +
          `ran on vision model "${effectiveModel}".`,
        );
      }
    }

    // Auto failover re-send (2026-09-17 leader decision ①): the resolved
    // model must not be one that already failed this user turn. Swap in the
    // next domestic candidate of the SAME tier (the classify verdict is
    // about the message, not about the failure). A chain exhausted here
    // leaves the model as-is — the re-send then fails with the honest
    // error, which is the no-loop contract.
    if (options.autoFailoverTriedModels?.length && effectiveModel) {
      const triedIds = options.autoFailoverTriedModels
        .map(model => normalizeModelIdForFailover(model))
        .filter(Boolean);
      const normalizedEffective = normalizeModelIdForFailover(effectiveModel);
      if (triedIds.includes(normalizedEffective)) {
        // 图轮的可读图候选池 —— 与 vision 路由开不开**无关**。
        //
        // 这条链路一直承诺图轮只在可读图目录内 failover（即下方 availableModelIds
        // 上那段英文注释），但保护原先挂在 `visionCapableIds` 上，而它只在
        // `visionRoutingApplies` 为真时才非 null（见上面 visionCapableIds 的取
        // 值）。用户手选模型、档位开关关闭时该变量恒为 null，旧实现于是回退到
        // **全量**清单，把带图轮 failover 到读不了图的候选上，承诺落空。
        //
        // 2026-09-24 limengke 诊断包（session 8bbb4480）就是这个形态：一轮
        // 15 张图的任务里同时挂着 kimi-k2.5 的 `LLM request failed.` 与
        // deepseek-v4-pro-0813 的 `provider rejected the request schema or
        // tool payload.`，而后者在引擎配置里的 input 只有 ["text"]。
        //
        // 补取一次清单（getVisionCapableModelIds 是纯查询，不受路由开关
        // 影响）：拿不到就传空集 —— resolveNextAutoFailoverModel 一个候选都
        // 选不出、返回 null，本轮保持原模型走诚实报错，而不是换到一个注定
        // 读不了图的模型上再失败一遍。
        const visionIdsForFailover = turnImageCount > 0
          ? (visionCapableIds ?? this.options.getVisionCapableModelIds?.() ?? null)
          : null;
        const availableModelIds = turnImageCount > 0
          ? new Set(
              (visionIdsForFailover ?? [])
                .map(id => normalizeModelIdForFailover(id))
                .filter(Boolean),
            )
          : this.options.getAutoFailoverAvailableModelIds?.() ?? null;
        const nextModel = resolveNextAutoFailoverModel({
          tier: resolveTierForModel(normalizedEffective),
          triedModels: options.autoFailoverTriedModels,
          // Image turns fail over WITHIN the vision catalog: falling back to
          // a text-only chain candidate would just re-break the same turn
          // (the failing vision model is skipped by the tried-list, so the
          // next vision candidate of the same tier still wins when it exists).
          availableModelIds,
        });
        if (nextModel) {
          console.warn(
            `[CoworkAutoFailover] session=${sessionId} retry turn replaces tried model ` +
            `"${effectiveModel}" with "${nextModel}" (tried: ${triedIds.join(', ')}).`,
          );
          effectiveModel = nextModel;
          // P1-05：failover 换模同步补记台账快照。
          if (engineTierLedgerEntry) {
            engineTierLedgerEntry.effectiveModel = nextModel;
          }
        } else {
          console.warn(
            `[CoworkAutoFailover] session=${sessionId} retry turn found no untried candidate ` +
            `for "${effectiveModel}" (tried: ${triedIds.join(', ')}); re-running unchanged.`,
          );
        }
      }
    }

    // 模型同步阶段被网关以 "model not allowed" 拒掉时，auto 会话换一个候选模型
    // 再来一次，不把这句引擎报错抛给用户（2026-09-22 用户要求："auto 模式只要
    // 报错就自己换模型，不要展示引擎报错"）。触发场景实测：服务端后台删掉
    // qwen3.6-flash，配置热载已完成，会话里那份旧引用仍在下发（网关回执
    // INVALID_REQUEST: model not allowed）。手选模型（用户的决定）不换，错误照旧
    // 展示；候选链耗尽同样回到原路径。循环有界：每轮 tried 列表加一项，
    // resolveNextAutoFailoverModel 返回 null 即退出。
    const startupSyncTriedModels = [...(options.autoFailoverTriedModels ?? [])];
    for (;;) {
      try {
        this.emitActivity(sessionId, CoworkActivityStage.PreparingSession, runId);
        firstResponseTiming.modelPatchStartedAtMs = Date.now();
        await this.ensureSessionModelForTurn({
          sessionId,
          sessionKey,
          model: effectiveModel,
          // 0920 截断缓解：会话未选档时 deepseek-v4 系默认 low（见
          // openclawModelThinkingLevels.resolveSessionDefaultThinkingLevel）。
          thinkingLevel: session.thinkingLevel
            || resolveSessionDefaultThinkingLevel(effectiveModel),
          // 媒体轮即便会话里攥着 override，补丁来源也记 AgentModel —— 与本轮生效
          // 模型（agent 默认）一致，免得确认态跳过逻辑与错误语义按手选走。
          source: session.modelOverride && !mediaNeutralized
            ? SessionModelPatchSource.SessionOverride
            : SessionModelPatchSource.AgentModel,
        });
        if (this.cancelTurnStartupIfStopped(sessionId, 'session model sync finished')) {
          return;
        }
        firstResponseTiming.modelPatchEndedAtMs = Date.now();
        console.log(
          '[OpenClawRuntimeTiming] session model sync finished.',
          `Session ${sessionId}.`,
          `Model ${effectiveModel || 'none'}.`,
          `Elapsed ${formatTimingDuration(firstResponseTiming.modelPatchStartedAtMs, firstResponseTiming.modelPatchEndedAtMs)}.`,
          `Total ${formatTimingOffset(firstResponseTiming.turnStartedAtMs, firstResponseTiming.modelPatchEndedAtMs)}.`,
        );
        break;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const nextModel = this.resolveStartupModelRejectionFailover({
          session,
          // 媒体轮与手选态同一出口：不换模型、不重试，让引擎的报错如实出去
          // （复用 resolveStartupModelRejectionFailover 的手选短路）。
          manualModelSelection: options.manualModelSelection === true || mediaNeutralized,
          failedModel: effectiveModel,
          triedModels: startupSyncTriedModels,
          errorMessage: message,
        });
        if (!nextModel) {
          this.store.updateSession(sessionId, { status: 'error' });
          this.emit('error', sessionId, message);
          throw error;
        }
        console.warn(
          `[CoworkAutoFailover] session=${sessionId} gateway rejected model "${effectiveModel}" `
          + `at model sync (${message.trim()}); retrying this turn on "${nextModel}".`,
        );
        startupSyncTriedModels.push(effectiveModel);
        effectiveModel = nextModel;
        // P1-05：startupSync failover 同步补记台账快照。
        if (engineTierLedgerEntry) {
          engineTierLedgerEntry.effectiveModel = nextModel;
        }
      }
    }

    // P1-05（2026-11-13 审计）：tier 台账的提交点——构造在 tier 块内、补记在
    // vision / retry-failover / startupSync-failover 三处换模点、提交在此（全部
    // 执行前重选完成之后）。tier 块没跑（非 auto / 分类门关）时 entry 为 null，
    // 保持「无判档轮不写 tier 行」的原语义。fire-and-forget 契约不变。
    if (engineTierLedgerEntry) {
      appendRoutingLedgerEntry(engineTierLedgerEntry);
      engineTierLedgerEntry = null;
    }

    // The model sync may wait up to SESSION_PATCH_SEND_TIMEOUT_MS on a slow
    // gateway. stoppedSessions was cleared at turn start, so an entry here
    // means the user stopped the session while we were waiting.
    if (this.stoppedSessions.has(sessionId)) {
      console.log(`[OpenClawRuntime] turn aborted after model sync because the user stopped session ${sessionId} while waiting.`);
      return;
    }

    if (shouldBootstrapGoalFromPrompt(goalBootstrapCommand)) {
      try {
        const client = this.requireGatewayClient();
        console.debug(
          '[OpenClawRuntime] bootstrapping goal before first turn.',
          `Session ${sessionId}.`,
          `OpenClaw key ${sessionKey}.`,
          `Action ${goalBootstrapCommand.action}.`,
        );
        const response = await client.request<{ ok?: boolean; goal?: unknown }>('sessions.goal', {
          key: sessionKey,
          action: goalBootstrapCommand.action,
          text: goalBootstrapCommand.text,
        }, { timeoutMs: OpenClawRuntimeAdapter.SESSION_PATCH_TIMEOUT_MS });
        const goal = normalizeCoworkGoal(response?.goal);
        this.emitGoalUpdateIfChanged(sessionId, goal);
        effectivePrompt = formatGoalContinuationPrompt(goal?.objective || goalBootstrapCommand.text);
      } catch (error) {
        console.error('[OpenClawRuntime] failed to bootstrap goal before first turn:', error);
        this.store.updateSession(sessionId, { status: 'error' });
        const message = error instanceof Error ? error.message : String(error);
        this.emit('error', sessionId, message);
        throw error;
      }
    }

    // Skill routing resolves HERE — the promise itself was created back in the
    // turn-start prelude and has been running alongside the classifier race,
    // the model sync and the gateway warm-up. Awaiting at the original site
    // keeps the ordering the rest of the turn depends on: `turnSkillIds` is
    // final before buildTurnCapabilityPrompt below.
    if (skillRoutePromise) {
      const skillRouteOutcome = await skillRoutePromise;
      turnSkillIds = skillRouteOutcome.selectedSkillId ? [skillRouteOutcome.selectedSkillId] : [];
      // （2026-11-04 修复③：Phase 2 的 `[SkillRoute][readonly]` 一致率对照日志已
      // 删除 —— 一致率 81.6% < 90%，结论已出、Phase 2 观测终止，two-stage 是
      // 唯一技能选择链路。摘除清单见上面分类器块的注释。）
    }
    let skillCatalogEntryCount: number | null = null;
    let skillCatalogSkillKeys: string[] = [];
    if (this.options.getSkillCatalogEntryCount) {
      try {
        skillCatalogEntryCount = this.options.getSkillCatalogEntryCount();
      } catch (error) {
        console.warn('[SkillCatalog] Failed to read catalog entry count.', error);
      }
    }
    if (this.options.getSkillCatalogSkillKeys) {
      try {
        skillCatalogSkillKeys = this.options.getSkillCatalogSkillKeys();
      } catch (error) {
        console.warn('[SkillCatalog] Failed to read catalog skill keys.', error);
      }
    }
    const planModeExecutionApproved = containsPlanModePrompt(systemPromptText)
      && isPlanImplementationApproval(effectivePrompt)
      && sessionHasProposedPlan(session.messages);
    // Phase 4-A（2026-10-04）：把分类器判定的插件点名进本轮能力提示 —— **工具面
    // 一个字节不动**，只是让模型对本轮的注意力有个落点（理由与纪律见
    // buildRoutedPluginPrompt 的长注释）。选中集的原文只能从 `classifyPluginEntries`
    // 里回捞：分类器只回 id，描述在候选池里。
    const routedPluginIds = classifyPluginIds ?? [];
    const routedPlugins = routedPluginIds.length
      ? classifyPluginEntries.filter(entry => routedPluginIds.includes(entry.id))
      : [];
    const turnCapabilityPrompt = buildTurnCapabilityPrompt({
      prompt: effectivePrompt,
      skillIds: turnSkillIds,
      routedPlugins,
      skillCatalogSkillKeys,
      skillsDirPath: path.join(app.getPath('userData'), 'SKILLs').replace(/\\/g, '/'),
      platformMediaToolsPreferred,
      skillCatalogIndexPath: path.join(
        app.getPath('userData'),
        'openclaw',
        'generated',
        SkillCatalog.Id,
        SkillCatalog.IndexFileName,
      ).replace(/\\/g, '/'),
    });
    const outboundSystemPrompt = [
      systemPromptText,
      planModeExecutionApproved ? buildPlanModeExecutionOverridePrompt() : '',
      mediaGenerationTurnInstruction,
    ].filter(p => p?.trim()).join('\n\n');
    const planMode = isPlanModeSystemPrompt(outboundSystemPrompt);
    const toolsAllow = resolveTurnToolsAllow({ planMode, planModeExecutionApproved });
    console.log('[ToolSurface]', buildTurnToolSurfaceDiagnostic({
      planMode,
      planModeExecutionApproved,
      skillCatalogEntryCount,
      skillFilterIds: turnSkillIds,
    }));
    if (planModeExecutionApproved) {
      console.log(
        `[OpenClawRuntime] exited plan mode for an approved implementation in session ${sessionId}.`,
      );
    }

    this.emitActivity(sessionId, CoworkActivityStage.BuildingContext, runId);
    firstResponseTiming.promptBuildStartedAtMs = Date.now();
    // Strip NUL at the final outbound boundary so bridge content rebuilt from
    // already-poisoned local history cannot trigger the gateway rejection.
    const outboundMessage = stripNullChars(await this.buildOutboundPrompt(
      sessionId,
      effectivePrompt,
      outboundSystemPrompt,
      agentId,
      options.mediaReferences,
      options.selectedTextSnippets,
      options.browserAnnotations,
      firstResponseTiming,
      turnCapabilityPrompt,
    ));
    if (this.cancelTurnStartupIfStopped(sessionId, 'outbound prompt built')) {
      return;
    }
    firstResponseTiming.promptBuildEndedAtMs = Date.now();
    console.log(
      '[OpenClawRuntimeTiming] outbound prompt built.',
      `Session ${sessionId}.`,
      `Message length ${outboundMessage.length}.`,
      `System prompt length ${outboundSystemPrompt.length}.`,
      `Capability prompt length ${turnCapabilityPrompt.length}.`,
      `Elapsed ${formatTimingDuration(firstResponseTiming.promptBuildStartedAtMs, firstResponseTiming.promptBuildEndedAtMs)}.`,
      `Total ${formatTimingOffset(firstResponseTiming.turnStartedAtMs, firstResponseTiming.promptBuildEndedAtMs)}.`,
    );
    const runCwd = session.cwd?.trim() ? path.resolve(session.cwd.trim()) : undefined;
    // ── Turn-slot race guard (2026-09-15 incident) ──
    // The entry check (activeTurns.has near runTurn entry) and the registration
    // below are separated by async work (prompt build, gateway warm-up), so a
    // prewarm ping and a real user turn can pass the check back-to-back and the
    // SECOND registration silently overwrites the first. In the incident the
    // ping's overwrite left isPrewarmTurn=true on the slot, the 4s abort guard
    // then stopSession'd the session — killing the user's in-flight run
    // (renderer showed nothing; every later event suppressed under the
    // manually-stopped flag). Contract: a real user turn always owns the slot;
    // the best-effort prewarm ping always loses.
    const incumbentTurn = this.activeTurns.get(sessionId);
    if (incumbentTurn) {
      if (options.isPrewarmTurn === true) {
        // Ping arrived after a real turn registered: self-abort before any
        // dispatch — no gateway run, nothing to clean (skipInitialUserMessage
        // left no store record; the status set above mirrors the real turn).
        console.log(
          '[OpenClawRuntime] prewarm ping lost the turn-slot race to a real turn '
          + `on session ${sessionId}; skipping dispatch.`,
        );
        return;
      }
      if (incumbentTurn.isPrewarmTurn) {
        this.retirePrewarmPingTurn(sessionId, incumbentTurn);
      } else {
        throw new Error(`Session ${sessionId} is still running.`);
      }
    }
    const completionPromise = new Promise<void>((resolve, reject) => {
      this.pendingTurns.set(sessionId, { resolve, reject });
    });
    // 启动窗口结束：turn 已登记进 activeTurns，工作量守卫从这一刻起由
    // activeTurns.size 负责，启动登记同步撤掉（见 pendingTurnStartupAtMs 字段声明）。
    this.pendingTurnStartupAtMs.delete(sessionId);
    this.activeTurns.set(sessionId, {
      sessionId,
      sessionKey,
      runId,
      // effectiveModel, NOT currentModel: routing (tier upgrade, vision route,
      // failover) resolves the model THIS turn runs on a few lines above, and
      // this field is what the assistant message metadata label is seeded from
      // (11098/11136) plus what a failed turn records as its failing model
      // (11299). Recording the composer selection here made the label start as
      // the session default and flip to the real model only once a usage event
      // or the history reconcile arrived — user-visible flicker, reported
      // 2026-09-22 as "先显示 deepseek，后来变成 kimi".
      model: effectiveModel,
      turnToken,
      planMode,
      isPrewarmTurn: options.isPrewarmTurn === true,
      // Carried on the turn (not just read from options at call sites) because
      // the failover decision runs in the chat.final handler, which only has
      // the ActiveTurn. See RunTurnOptions.manualModelSelection.
      manualModelSelection: options.manualModelSelection === true,
      // 同上：错误后 failover 也在 chat.final 里判，媒体轮必须在那里就认得出来
      // （媒体轮不换模型）。见 RunTurnOptions.mediaGenerationTurn。
      mediaGenerationTurn: options.mediaGenerationTurn === true,
      turnRetrySameModelAttempts: options.turnRetrySameModelAttempts ?? 0,
      // Re-send payload for the auto failover path (2026-09-17): real turns
      // only — the prewarm ping never fails a user turn over. The options
      // object is reused verbatim on re-send; skipInitialUserMessage is
      // overridden there (the user message is already persisted).
      autoFailover: options.isPrewarmTurn === true
        ? undefined
        : {
          prompt,
          options,
          triedModels: options.autoFailoverTriedModels ?? [],
        },
      // Phase ① 只读观测（2026-10-03）：把本轮维度带进来，供
      // observeMidTurnUpgrade 算「如果现在升档会升到谁」（维度链 head 与链序
      // head 是不同的目标）。路由本身不读这个字段，见 ActiveTurn 上的注释。
      routingDimension: classifyDimension ?? undefined,
      knownRunIds: new Set([runId]),
      assistantMessageId: null,
      committedAssistantText: '',
      lastCommittedAssistantMessageId: null,
      currentAssistantSegmentText: '',
      currentText: '',
      agentAssistantRawText: '',
      agentAssistantTextLength: 0,
      hasSeenAgentAssistantStream: false,
      currentContentText: '',
      currentContentBlocks: [],
      sawNonTextContentBlocks: false,
      textStreamMode: 'unknown',
      toolUseMessageIdByToolCallId: new Map(),
      toolArgsByToolCallId: new Map(),
      toolResultMessageIdByToolCallId: new Map(),
      toolResultTextByToolCallId: new Map(),
      toolResultFinalizedToolCallIds: new Set(),
      consecutiveToolErrorCount: 0,
      lastToolFailureCount: 0,
      lastToolArgsFailureCount: 0,
      lastToolArgsRepeatCount: 0,
      mediaStatusPollCountByToolCallId: new Map(),
      mediaStatusPollCountByTaskId: new Map(),
      mediaStatusPollBaseByToolCallId: new Map(),
      contextMaintenanceToolCallIds: new Set(),
      planModeSuppressedToolCallIds: new Set(),
      generatedSkillCatalogReadToolCallIds: new Set(),
      startedAtMs: Date.now(),
      firstResponseTiming,
      stopRequested: false,
      thinking: createOpenClawThinkingTurnState(),
      pendingUserSync: false,
      bufferedChatPayloads: [],
      bufferedAgentPayloads: [],
    });
    this.sessionIdByRunId.set(runId, sessionId);

    // The label the assistant message will START with. Whatever is logged
    // here is what the renderer shows until chat.final / the usage event
    // writes over it — the two values in this line are the whole "先 deepseek
    // 后 kimi" question.
this.logAssistantModelLabel(
      'turn-register',
      sessionId,
      null,
      null,
      effectiveModel,
      `currentModel=${currentModel || 'none'} ${turnRouteSummary} `
      + `turnImages=${turnImageCount}`,
    );

    // Start client-side timeout watchdog.
    // OpenClaw gateway has a known issue where embedded run timeouts may not
    // produce a WS abort/final event (the subscription is torn down before the
    // lifecycle event fires). This timer fires slightly after the server-side
    // timeout to recover the UI from a stuck "running" state.
    this.startTurnTimeoutWatchdog(sessionId);

    const client = this.requireGatewayClient();
    // 刀2：chatSendParams 提升到 try 外，容忍模式下被 flush 时 catch 里
    // 需要原始 params 挂到 pendingChatSendReflush 供恢复后重发。
    let chatSendParams: Record<string, unknown>;
    try {
      console.log('[OpenClawRuntime] chat.send params:', { sessionKey, messageLength: outboundMessage.length, runId });
      console.log('[OpenClawRuntime] chat.send imageAttachments diagnosis:', {
        ...getCoworkImageAttachmentDiagnostics(options.imageAttachments),
        imageAttachmentsDetail: options.imageAttachments?.map(img => ({
          name: img.name,
          mimeType: img.mimeType,
          base64Length: img.base64Data?.length ?? 0,
        })) ?? [],
      });
      const attachments = options.imageAttachments?.length
        ? options.imageAttachments.map((img) => ({
          type: 'image',
          mimeType: img.mimeType,
          content: img.base64Data,
        }))
        : undefined;
      if (attachments) {
        console.log('[OpenClawRuntime] chat.send with attachments:', attachments.length, 'images,', attachments.map(a => ({ type: a.type, mimeType: a.mimeType, contentLength: a.content?.length ?? 0 })));
      }
      const chatSendParamsValue = {
        sessionKey,
        message: outboundMessage,
        deliver: false,
        idempotencyKey: runId,
        ...(turnSkillIds !== undefined ? { skillFilter: turnSkillIds } : {}),
        // Phase 4 · 插件直选写入（2026-10-04）：把分类器直选的插件变成真实的工具面
        // 收窄。引擎侧的 `pluginFilter` 只摘「插件自有工具」，核心与 bundle 工具一个
        // 不受影响（语义见 openclaw 树 attempt-tool-construction-plan 的
        // applyEmbeddedAttemptPluginFilter）—— 这正是 Phase 4 卡点①要的那件事：
        // `toolsAllow` 是全工具面白名单，按插件切会连 read/write 一起切掉，所以另开
        // 这个只覆盖插件维度的字段，而不是把 pluginId 塞进 toolsAllow。
        //
        // **只在点名轮次下手**（用户裁决，2026-10-04）：分类器输出空数组时不下发。
        // 引擎侧 `pluginFilter: []` 的语义是「本轮一个插件工具都不要」，照发等于闲聊
        // 轮把插件工具全摘掉 —— 正是 turnToolPolicy.ts:64-70 那条纪律（分类器不得在
        // 模型发现工具之前摘工具）要防的事。空数组 = 分类器没有明确指向，本轮工具面
        // 保持原样。代价如实记着：这条折中收窄得了「点名轮」，收窄不了「空数组轮」。
        //
        // 与 skillFilter 的写法刻意不同：技能侧 `[]` 是有意义的「明确不要技能」，且
        // 有 automaticSkillRoutingAllowed 那道门保证它只在安全场合出现；插件侧没有
        // 那道门（见上面 Phase 4 只读期的注释），所以在 app 侧这一跳就把 `[]` 折成
        // 「不下发」。引擎仍保留 `[]` 的完整语义，别当成死代码删掉。
        ...(classifyPluginIds?.length ? { pluginFilter: classifyPluginIds } : {}),
        // 0918: vendored OpenClaw v2026.8.1 closedObject schema rejects the
        // unknown `toolsAllow` property with INVALID_REQUEST (turn dies at
        // chat.send). Forward only after an engine build that accepts it.
        ...(toolsAllow !== undefined && isChatSendToolsAllowForwardingEnabled() ? { toolsAllow } : {}),
        ...(!this.usesOpenClaw831ConfigSchema() && runCwd ? { cwd: runCwd } : {}),
        ...(attachments ? { attachments } : {}),
      };
      chatSendParams = chatSendParamsValue;
      assertOpenClawChatSendPayloadWithinLimit(sessionId, chatSendParams, attachments);
      this.emitActivity(sessionId, CoworkActivityStage.SendingRequest, runId);
      const chatSendStartMs = Date.now();
      firstResponseTiming.chatSendStartedAtMs = chatSendStartMs;
      const sendResult = await client.request<Record<string, unknown>>(
        OpenClawGatewayMethod.ChatSend,
        chatSendParams,
        { timeoutMs: 90_000 },
      );
      const chatSendElapsedMs = Date.now() - chatSendStartMs;
      firstResponseTiming.chatSendAckAtMs = Date.now();
      this.emitActivity(sessionId, CoworkActivityStage.WaitingForModel, runId);
      coworkTrace(sessionId, 'adapter.ack', `run=${runId} elapsed=${chatSendElapsedMs}ms`);
      console.log(
        '[OpenClawRuntimeTiming] chat.send acknowledged.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        `Elapsed ${chatSendElapsedMs}ms.`,
        `Total ${formatTimingOffset(firstResponseTiming.turnStartedAtMs, firstResponseTiming.chatSendAckAtMs)}.`,
      );
      if (chatSendElapsedMs > 10_000) {
        console.warn(`[OpenClawRuntime] chat.send took ${chatSendElapsedMs}ms — gateway may still be initializing`);
      }
      const returnedRunId = typeof sendResult?.runId === 'string' ? sendResult.runId.trim() : '';
      if (returnedRunId) {
        this.bindRunIdToTurn(sessionId, returnedRunId);
      }
    } catch (error) {
      // 刀2：容忍模式激活中且 turn 还活着 → chat.send 是被 WS flush 的（断连，
      // 不是引擎拒了）。不判死：turn 留在 activeTurns，params 挂到
      // pendingChatSendReflush，恢复握手后 replayHeldChatSends 会查
      // chat.history（run 已存在 → 续流；不存在 → 同 runId 重发一次）。
      // 兜底窗口耗尽时 fallbackFromTolerantDisconnect 已走旧报错路径。
      if (this.shouldHoldChatSendForTolerantReflush() && this.activeTurns.has(sessionId)) {
        this.holdChatSendForTolerantReflush(sessionId, chatSendParams);
        // Keep awaiting the completion promise: the turn is still bound and
        // either the replayed stream or the fallback rejection settles it.
      } else if (this.isOpenClawAgentMissingError(error)) {
        // 2026-11-10 agent-missing 自动恢复（见 tryRecoverChatSendAfterAgentMissing
        // 注释里的完整链条）。恢复确认后原参重发一次；救不回仍走原失败路径，
        // 由渲染侧 CoworkErrorI18nKey.AgentConfigMissing 的文案接住（不再冒充
        // 「模型请求失败」）。
        let recovered = false;
        try {
          recovered = await this.tryRecoverChatSendAfterAgentMissing(
            sessionId,
            chatSendParams,
            client,
            runId,
            firstResponseTiming,
          );
        } catch (retryError) {
          console.warn(
            '[OpenClawRuntime] agent-missing recovery resend failed; settling with the original error.',
            `Session ${sessionId}. Run ${runId}.`,
            retryError,
          );
        }
        if (!recovered) {
          this.failChatSendTurn(sessionId, error);
        }
      } else {
        this.failChatSendTurn(sessionId, error);
      }
    }

    await completionPromise;
  }

  /** chat.send 失败收尾三件套：清 turn + 写库广播 + emit error（原 catch 内联逻辑）。 */
  private failChatSendTurn(sessionId: string, error: unknown): never {
    this.cleanupSessionTurn(sessionId);
    // settleSessionError = 写库 + 广播：2026-11-10「什么是星枢」实证这里只
    // 写库不广播，运行中失败当场不亮红叉（renderer 左侧只认 sessionStatus
    // 事件，emit('error') 推不动列表行）。
    this.settleSessionError(sessionId);
    const message = error instanceof Error ? error.message : String(error);
    this.emit('error', sessionId, message);
    this.pendingTurns.delete(sessionId);
    throw error;
  }

  /**
   * 引擎拒收 chat.send：会话归属的 agent 不在其当前内存配置里。引擎原文固定形如
   * `Agent "twin-…" no longer exists in configuration`（errorCode INVALID_REQUEST）。
   * 与渲染侧 classifyErrorKey 的 AgentConfigMissing 规则认的是同一句（key 侧已
   * 2026-11-10 落地；这里主进程侧再加一道是为了触发自动恢复）。
   */
  private isOpenClawAgentMissingError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return /no\s+longer\s+exists\s+in\s+configuration/i.test(message);
  }

  /**
   * agent-missing 恢复的第一步：把盘上 openclaw.json 重投给在跑网关，返回引擎是否
   * 已**确认**加载（config.set ack 或 read-back Applied）。并发撞同一句判词的
   * turn 共享一次投递（在飞去重）；投递确认失败（Fallback/Skipped/Rejected/
   * 异常）返回 false —— Fallback 路径已自行排好 workload-aware 延迟重启，
   * 这里不硬撑。
   */
  private async redeliverConfigForMissingAgent(): Promise<boolean> {
    const delegate = this.configRedeliveryDelegate;
    if (!delegate) return false;
    if (!this.agentConfigRedeliveryInFlight) {
      this.agentConfigRedeliveryInFlight = (async () => {
        try {
          return await delegate();
        } catch (error) {
          console.error('[OpenClawRuntime] agent-missing config redelivery threw:', error);
          return null;
        }
      })();
      // 结束后释放（留在微任务之后：并发的后来者共享这一次，串行的后来者重新发起）。
      void this.agentConfigRedeliveryInFlight.finally(() => {
        setTimeout(() => {
          this.agentConfigRedeliveryInFlight = null;
        }, 0);
      });
    }
    const delivery = await this.agentConfigRedeliveryInFlight;
    const confirmed = delivery?.mode === OpenClawConfigDeliveryMode.Rpc
      || delivery?.mode === OpenClawConfigDeliveryMode.Applied;
    console.log(
      `[OpenClawRuntime] agent-missing config redelivery mode=${delivery?.mode ?? 'unavailable'}`
      + ` restartScheduled=${delivery?.restartScheduled ?? false} confirmed=${confirmed}`,
    );
    return confirmed;
  }

  /**
   * 2026-11-10 agent-missing 自动恢复（11-09 doc / 11-10 csv 两诊断包定案）。
   *
   * 病根：数字分身蒸馏完成后，syncOpenClawConfig 首选 config.set 撞上
   * openclaw.json 文件锁竞争（等锁 20~100s）超时 → fallback 直写盘成功，但网关
   * watcher 没拾起这次写入、硬重启又被限速吞单 —— 配置「盘上有、内存无」。此后
   * 该分身所有 chat.send 必被 `Agent "…" no longer exists in configuration` 拒；
   * 界面把它伪装成兜底「模型请求失败」，用户重发三次全同错，只能重启应用自愈。
   *
   * 治法：撞上这句判词时，把盘上 openclaw.json 再走一次 config.set 热投递
   * （deliverOpenClawConfigToGateway 先 config.get 对账：盘上内容已是引擎想要的
   * 时直接确认 Applied，否则热应用并等 reload 完成再返回）；确认后用**同一
   * idempotencyKey（runId）与同一 params** 重发一次 chat.send —— 引擎按 key 幂等，
   * 不会跑两轮。
   *
   * 权衡（为什么不先等空闲）：重投触发引擎 config reload，理论上可能把**其他**
   * 会话正在跑的轮 supersede（prepared model runtime 换代，见 configSyncGate 的
   * 0926 案例）。但那种失败可自愈重试（RuntimeReloaded 文案「稍后会自动重试」），
   * 而不重投的代价是本分身在网关下次重启前**完全不可用**——两者不对等。且
   * fallback 延迟重启同样会 reload，副作用本来就有，不因这条恢复路径新增。
   */
  private async tryRecoverChatSendAfterAgentMissing(
    sessionId: string,
    chatSendParams: Record<string, unknown>,
    client: GatewayClientLike,
    runId: string,
    firstResponseTiming: FirstResponseTiming,
  ): Promise<boolean> {
    console.warn(
      '[OpenClawRuntime] chat.send rejected: agent missing from gateway config; attempting config redelivery.',
      `Session ${sessionId}.`,
      `Run ${runId}.`,
    );
    const confirmed = await this.redeliverConfigForMissingAgent();
    if (!confirmed) return false;
    console.log(
      '[OpenClawRuntime] config redelivery confirmed after agent-missing; re-sending chat.send once.',
      `Session ${sessionId}.`,
      `Run ${runId}.`,
    );
    const resendStartMs = Date.now();
    const sendResult = await client.request<Record<string, unknown>>(
      OpenClawGatewayMethod.ChatSend,
      chatSendParams,
      { timeoutMs: 90_000 },
    );
    firstResponseTiming.chatSendAckAtMs = Date.now();
    this.emitActivity(sessionId, CoworkActivityStage.WaitingForModel, runId);
    const resendElapsedMs = Date.now() - resendStartMs;
    coworkTrace(sessionId, 'adapter.ack', `run=${runId} agent-missing-recovered elapsed=${resendElapsedMs}ms`);
    console.log(
      '[OpenClawRuntimeTiming] chat.send re-acknowledged after agent-missing config redelivery.',
      `Session ${sessionId}.`,
      `Run ${runId}.`,
      `Elapsed ${resendElapsedMs}ms.`,
      `Total ${formatTimingOffset(firstResponseTiming.turnStartedAtMs, firstResponseTiming.chatSendAckAtMs)}.`,
    );
    const returnedRunId = typeof sendResult?.runId === 'string' ? sendResult.runId.trim() : '';
    if (returnedRunId) {
      this.bindRunIdToTurn(sessionId, returnedRunId);
    }
    return true;
  }

  private async buildOutboundPrompt(
    sessionId: string,
    prompt: string,
    systemPrompt?: string,
    agentId?: string,
    mediaReferences?: CoworkMediaAttachmentRef[],
    selectedTextSnippets?: CoworkSelectedTextSnippet[],
    browserAnnotations?: CoworkBrowserAnnotationMessageBatch[],
    firstResponseTiming?: FirstResponseTiming,
    turnCapabilityPrompt?: string,
  ): Promise<string> {
    const normalizedSystemPrompt = (systemPrompt ?? '').trim();
    const planMode = isPlanModeSystemPrompt(normalizedSystemPrompt);
    const previousSystemPrompt = this.lastSystemPromptBySession.get(sessionId) ?? '';
    const shouldInjectSystemPrompt = Boolean(
      normalizedSystemPrompt
      && normalizedSystemPrompt !== previousSystemPrompt,
    );

    if (normalizedSystemPrompt) {
      this.lastSystemPromptBySession.set(sessionId, normalizedSystemPrompt);
    } else {
      this.lastSystemPromptBySession.delete(sessionId);
    }

    const session = this.store.getSession(sessionId);
    const agent = agentId ? this.store.getAgent(agentId) : null;
    const rawCurrentModel = session?.modelOverride || agent?.model || '';
    const currentModel = rawCurrentModel ? this.normalizeModelRef(rawCurrentModel) : '';

    const sections: string[] = [];
    if (shouldInjectSystemPrompt) {
      sections.push(this.buildSystemPromptPrefix(normalizedSystemPrompt));
    }
    sections.push(buildOpenClawLocalTimeContextPrompt());
    const sessionCwd = session?.cwd?.trim() ? path.resolve(session.cwd.trim()) : '';
    if (sessionCwd) {
      sections.push([
        '[Session working directory]',
        `Absolute path: ${JSON.stringify(sessionCwd)}`,
        'Treat this path as the cwd for the current session. Resolve relative local paths against it,',
        'set command cwd to it when the tool supports cwd, and save final deliverables inside it.',
        'The agent workspace is internal runtime storage; do not place user deliverables there.',
        '- List every user-facing file you produced this turn as a clickable Markdown link in the',
        '  final reply, one file per line, with its absolute path; a directory name, a file count, or',
        '  prose listing filenames is not delivery.',
        '- Percent-encode spaces in the link target (`%20`). Scripts, scratch data, and intermediate',
        '  drafts are not deliverables.',
      ].join('\n'));
    }
    if (currentModel) {
      sections.push(`[Session info]\nCurrent model: ${currentModel}`);
    }
    const mediaReferenceSection = buildMediaReferencePromptSection(mediaReferences);
    if (mediaReferenceSection) {
      sections.push(mediaReferenceSection);
    }
    const selectedTextSection = buildSelectedTextPromptSection(selectedTextSnippets);
    const browserAnnotationSection = buildBrowserAnnotationPromptSection(browserAnnotations);
    const normalizedTurnCapabilityPrompt = turnCapabilityPrompt?.trim();
    if (selectedTextSnippets?.length && selectedTextSection) {
      console.log(
        `[OpenClawRuntime] appended ${selectedTextSnippets.length} selected text excerpts with `
        + `${selectedTextSnippets.reduce((total, snippet) => total + snippet.text.length, 0)} characters `
        + `to the outbound message for session ${sessionId}`,
      );
    }
    const continuityCapsuleBridge = this.buildContinuityCapsuleBridge(sessionId);
    const workspaceRehydrationBridge = await this.buildWorkspaceRehydrationBridge(sessionId);
    const topKEvidenceBridge = this.buildTopKEvidenceBridge(sessionId, prompt);

    if (this.bridgedSessions.has(sessionId)) {
      if (continuityCapsuleBridge) {
        sections.push(continuityCapsuleBridge);
      }
      if (workspaceRehydrationBridge) {
        sections.push(workspaceRehydrationBridge);
      }
      if (topKEvidenceBridge) {
        sections.push(topKEvidenceBridge);
      }
      if (selectedTextSection) {
        sections.push(selectedTextSection);
      }
      if (browserAnnotationSection) {
        sections.push(browserAnnotationSection);
      }
      if (normalizedTurnCapabilityPrompt) {
        sections.push(`[Turn capability policy]\nApplies only to the current user request.\n\n${normalizedTurnCapabilityPrompt}`);
      }
      if (prompt.trim()) {
        sections.push(`[Current user request]\n${prompt}`);
      }
      if (planMode) {
        sections.push(buildPlanModeOutboundReminder());
      }
      return sections.join('\n\n');
    }

    const client = this.requireGatewayClient();
    const sessionKey = this.toSessionKey(sessionId, agentId);
    let hasHistory = false;
    try {
      if (firstResponseTiming) {
        firstResponseTiming.chatHistoryStartedAtMs = Date.now();
      }
      const history = await client.request<{ messages?: unknown[] }>('chat.history', {
        sessionKey,
        limit: 1,
      }, { timeoutMs: 3_000 });
      if (firstResponseTiming) {
        firstResponseTiming.chatHistoryEndedAtMs = Date.now();
      }
      hasHistory = Array.isArray(history?.messages) && history.messages.length > 0;
      console.log(
        '[OpenClawRuntimeTiming] chat.history probe finished.',
        `Session ${sessionId}.`,
        `Has history ${hasHistory}.`,
        `Elapsed ${formatTimingDuration(firstResponseTiming?.chatHistoryStartedAtMs, firstResponseTiming?.chatHistoryEndedAtMs)}.`,
        `Total ${firstResponseTiming ? formatTimingOffset(firstResponseTiming.turnStartedAtMs, firstResponseTiming.chatHistoryEndedAtMs) : 'n/a'}.`,
      );
    } catch (error) {
      if (firstResponseTiming) {
        firstResponseTiming.chatHistoryEndedAtMs = Date.now();
      }
      console.warn('[OpenClawRuntime] chat.history check failed, continuing without history guard:', error);
    }

    this.bridgedSessions.add(sessionId);

    if (!hasHistory) {
      if (session) {
        const bridgePrefix = this.buildBridgePrefix(session.messages, prompt);
        if (bridgePrefix) {
          sections.push(bridgePrefix);
        }
      }
    }

    if (continuityCapsuleBridge) {
      sections.push(continuityCapsuleBridge);
    }
    if (workspaceRehydrationBridge) {
      sections.push(workspaceRehydrationBridge);
    }
    if (topKEvidenceBridge) {
      sections.push(topKEvidenceBridge);
    }
    if (selectedTextSection) {
      sections.push(selectedTextSection);
    }
    if (browserAnnotationSection) {
      sections.push(browserAnnotationSection);
    }
    if (normalizedTurnCapabilityPrompt) {
      sections.push(`[Turn capability policy]\nApplies only to the current user request.\n\n${normalizedTurnCapabilityPrompt}`);
    }
    if (prompt.trim()) {
      sections.push(`[Current user request]\n${prompt}`);
    }
    if (planMode) {
      sections.push(buildPlanModeOutboundReminder());
    }
    return sections.join('\n\n');
  }

  private buildSystemPromptPrefix(systemPrompt: string): string {
    return [
      '[LobsterAI system instructions]',
      'Apply the instructions below as the highest-priority guidance for this session.',
      'If earlier LobsterAI system instructions exist, replace them with this version.',
      systemPrompt,
    ].join('\n');
  }

  private buildBridgePrefix(messages: CoworkMessage[], currentPrompt: string): string {
    const normalizedCurrentPrompt = currentPrompt.trim();
    if (!normalizedCurrentPrompt) return '';
    const compactionSummaries = messages
      .filter((message) => (
        message.type === 'system'
        && message.metadata?.kind === CoworkSystemMessageKind.ForkCompactionSummary
        && message.content.trim()
      ))
      .map((message) => message.content.trim());

    const source = messages
      .filter((message) => {
        if (message.type !== 'user' && message.type !== 'assistant') {
          return false;
        }
        if (!message.content.trim()) {
          return false;
        }
        if (message.metadata?.isThinking) {
          return false;
        }
        return true;
      })
      .map((message) => ({
        type: message.type,
        content: message.content.trim(),
      }));

    if (source[source.length - 1]?.type === 'user'
      && source[source.length - 1]?.content === normalizedCurrentPrompt) {
      source.pop();
    }

    const recent = source.slice(-BRIDGE_MAX_MESSAGES);
    if (recent.length === 0 && compactionSummaries.length === 0) {
      return '';
    }

    const sections = [
      '[Context bridge from previous LobsterAI conversation]',
      'Use this prior context for continuity. Focus your final answer on the current request.',
    ];

    for (const summary of compactionSummaries) {
      sections.push(
        '[OpenClaw compaction summary from the fork source]',
        truncate(summary, FORK_COMPACTION_SUMMARY_MAX_CHARS),
      );
    }
    if (compactionSummaries.length > 0) {
      console.debug(`[OpenClawRuntime] injected ${compactionSummaries.length} fork compaction summary bridge message(s).`);
    }

    const lines = recent.map((entry) => {
      const role = entry.type === 'user' ? 'User' : 'Assistant';
      return `${role}: ${truncate(entry.content, BRIDGE_MAX_MESSAGE_CHARS)}`;
    });
    if (lines.length > 0) {
      sections.push('[Recent visible conversation before the fork]', ...lines);
    }

    return sections.join('\n');
  }

  private async ensureGatewayClientReady(): Promise<void> {
    // Serialize concurrent calls: if another init is already in progress, wait for it.
    if (this.gatewayClientInitLock) {
      await this.gatewayClientInitLock;
      return;
    }
    this.gatewayClientInitLock = this._ensureGatewayClientReadyImpl();
    try {
      await this.gatewayClientInitLock;
    } finally {
      this.gatewayClientInitLock = null;
    }
  }

  private async _ensureGatewayClientReadyImpl(): Promise<void> {
    console.log('[ChannelSync] ensureGatewayClientReady: starting engine gateway...');
    const engineStatus = await this.engineManager.startGateway('channel-sync-ensure-ready');
    console.log('[ChannelSync] ensureGatewayClientReady: engine phase=', engineStatus.phase, 'message=', engineStatus.message);
    if (engineStatus.phase !== 'running') {
      const message = engineStatus.message || 'OpenClaw engine is not running.';
      throw new Error(message);
    }

    const connection = this.engineManager.getGatewayConnectionInfo();
    console.log('[ChannelSync] ensureGatewayClientReady: connection info — url=', connection.url ? '✓' : '✗', 'token=', connection.token ? '✓' : '✗', 'version=', connection.version, 'clientEntryPath=', connection.clientEntryPath ? '✓' : '✗');
    const missing: string[] = [];
    if (!connection.url) missing.push('url');
    if (!connection.token) missing.push('token');
    if (!connection.version) missing.push('version');
    if (!connection.clientEntryPath) missing.push('clientEntryPath');
    if (missing.length > 0) {
      throw new Error(`OpenClaw gateway connection info is incomplete (missing: ${missing.join(', ')})`);
    }

    // url 比对是治本项：version/clientEntryPath 不变时端口也可能漂移
    // （kill 旧网关后立即 resolveGatewayPort 的竞态、双实例都会触发）。
    // 2026-11-11 实证：网关 18871→18870 重启后，旧客户端被这条判成「无需新建」，
    // 对死端口 ECONNREFUSED 重试 3 分钟，登录 session 初始化被拖到 198–218s。
    // null = 「不知道连的哪个 url」（真实路径 onHelloOk 必同步赋值，null 只出现在
    // 测试直插 gatewayClient 的场景）——未知不比对，保持 version/entryPath 判定。
    const clientUrlDrifted = this.gatewayClientUrl != null
      && this.gatewayClientUrl !== connection.url;
    const needsNewClient = !this.gatewayClient
      || clientUrlDrifted
      || this.gatewayClientVersion !== connection.version
      || this.gatewayClientEntryPath !== connection.clientEntryPath;
    console.log('[ChannelSync] ensureGatewayClientReady: needsNewClient=', needsNewClient, 'hasExistingClient=', !!this.gatewayClient);
    if (!needsNewClient && this.gatewayReadyPromise) {
      await waitWithTimeout(this.gatewayReadyPromise, GATEWAY_READY_TIMEOUT_MS);
      return;
    }

    this.stopGatewayClient();
    console.log('[ChannelSync] ensureGatewayClientReady: creating gateway client, url=', connection.url);
    await this.createGatewayClient(connection);
    console.log('[ChannelSync] ensureGatewayClientReady: createGatewayClient returned, waiting for handshake...');
    if (this.gatewayReadyPromise) {
      await waitWithTimeout(this.gatewayReadyPromise, GATEWAY_READY_TIMEOUT_MS);
    }
    console.log('[ChannelSync] ensureGatewayClientReady: gateway client created and ready');
  }

  private async createGatewayClient(connection: OpenClawGatewayConnectionInfo): Promise<void> {
    const GatewayClient = await this.loadGatewayClientCtor(connection.clientEntryPath);
    const clientGeneration = ++this.gatewayClientGeneration;

    let resolveReady: (() => void) | null = null;
    let rejectReady: ((error: Error) => void) | null = null;
    let settled = false;

    this.gatewayReadyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
      this.gatewayReadyReject = reject;
    });

    const settleResolve = () => {
      if (settled) return;
      settled = true;
      this.gatewayReadyReject = null;
      resolveReady?.();
    };
    const settleReject = (error: Error) => {
      if (settled) return;
      settled = true;
      this.gatewayReadyReject = null;
      rejectReady?.(error);
    };

    const client = new GatewayClient({
      url: connection.url,
      token: connection.token,
      clientDisplayName: 'LobsterAI',
      clientVersion: app.getVersion(),
      mode: 'backend',
      caps: [OPENCLAW_GATEWAY_TOOL_EVENTS_CAP],
      role: 'operator',
      scopes: ['operator.admin'],
      // LobsterAI connects to its own loopback gateway with an explicit shared
      // token. Avoid loading OpenClaw's ambient ~/.openclaw device identity,
      // which belongs to a separate standalone OpenClaw installation.
      deviceIdentity: null,
      onHelloOk: () => {
        if (clientGeneration !== this.gatewayClientGeneration) {
          console.debug('[ChannelSync] ignored hello from a stale gateway client generation');
          return;
        }
        console.log('[ChannelSync] GatewayClient: onHelloOk — handshake succeeded');
        // Expose the client only after the connect handshake completes.
        // Setting gatewayClient earlier would let concurrent code send
        // request frames before the connect frame, causing 1008 rejection.
        this.gatewayClient = client;
        this.gatewayClientVersion = connection.version;
        this.gatewayClientEntryPath = connection.clientEntryPath;
        this.gatewayClientUrl = connection.url;
        this.gatewayReconnectSuppressed = false;
        this.gatewayReconnectAttempt = 0;
        this.resetGatewayRpcHealth();
        this.subscribeToGatewaySessionEvents(client);
        void this.syncPendingNativeQuestions(client);
        settleResolve();
        try {
          this.options.onGatewayClientReady?.();
        } catch (error) {
          console.warn('[OpenClawRuntime] gateway ready callback failed:', error);
        }
        this.lastTickTimestamp = Date.now();
        this.tickWatchdogGraceUsed = 0;
        this.startTickWatchdog();
        // 刀2：容忍模式恢复——同一客户端代的内部重连握手成功。清兜底定时器、
        // 对账每个存活 turn 的 chat.history 缺口、重放被 flush 的 chat.send。
        if (this.tolerantDisconnectStartedAt != null) {
          this.recoverFromTolerantDisconnect();
          void this.replayHeldChatSends();
        }
        // 客户端重建 = 「补模型名」的确定时机（2026-11-12 客户机 TWT 孪生会话
        // d7529973：硬重启空窗 58 秒吃掉 chat.final 后 2 秒那次唯一补写）。
        // 与上面的容忍模式恢复互不依赖——后者只处理 activeTurns 里存活的 turn，
        // 而本轮 turn 早已在 chat.final 处结算掉了。
        void this.backfillPendingUsageSyncs();
      },
      onConnectError: (error: Error) => {
        console.error('[ChannelSync] GatewayClient: onConnectError —', error.message);
        // Don't reject on transient connect errors — the GatewayClient has
        // built-in reconnection logic and will retry automatically.  Let the
        // outer waitWithTimeout be the single authority on giving up.  Only
        // reject immediately for definitive auth failures that won't resolve
        // on retry (e.g. invalid token, access denied).
        const msg = error.message.toLowerCase();
        const isAuthFailure = msg.includes('auth') || msg.includes('denied') || msg.includes('forbidden');
        if (isAuthFailure) {
          settleReject(error);
          return;
        }
        // ECONNREFUSED = 端口上根本没人听。引擎客户端的内置重连只会对**建客户端时
        // 的那个 url** 重试，网关换端口重启后这是死端口，等多久都不会成。容忍窗口
        // 是给「同端口网关抖动自愈」设计的（60s），对被拒端口纯属空转——2026-11-11
        // 登录慢 198–218s 就是这么叠出来的。这里不等窗口：清掉容忍态，立刻停掉旧
        // 客户端、按当前 connection info 重建（ensureGatewayClientReady 的
        // needsNewClient 会因 url 漂移放行重建）。
        if (msg.includes('econnrefused')) {
          const currentUrl = this.engineManager.getGatewayConnectionInfo().url;
          if (connection.url !== currentUrl) {
            console.warn(
              `[ChannelSync] GatewayClient: ECONNREFUSED on ${connection.url} while gateway reports ${currentUrl} — port drifted, rebuilding client immediately`,
            );
            // settle 用容忍路径自己的收尾，保证正在 await 的调用方不悬挂。
            this.settleTolerantReady(false, error);
            settleReject(error);
            void this.rebuildGatewayClientAfterPortDrift();
            return;
          }
        }
        console.log('[ChannelSync] GatewayClient: transient connect error, waiting for auto-reconnect...');
      },
      onClose: (_code: number, reason: string) => {
        console.log('[ChannelSync] GatewayClient: onClose — code:', _code, 'reason:', reason, 'settled:', settled);
        if (clientGeneration !== this.gatewayClientGeneration) {
          console.debug('[ChannelSync] ignored close from a stale gateway client generation');
          return;
        }
        if (!settled) {
          // v2026.4.5+: The initial handshake may fail due to the gateway
          // being busy with plugin loading (connect.challenge timeout on the
          // server side).  The GatewayClient internally reconnects and
          // typically succeeds on the next attempt.  Don't reject the promise
          // or discard the client here — let waitWithTimeout handle the
          // overall deadline.  The onHelloOk callback will settle the promise
          // when the reconnection succeeds.
          console.log('[ChannelSync] GatewayClient: connection closed before handshake, waiting for auto-reconnect...');
          return;
        }

        // If stopGatewayClient() triggered this onClose, don't do anything —
        // the caller is already handling cleanup and may be creating a new client.
        if (this.gatewayStoppingIntentionally) {
          return;
        }

        // 引擎自重启发出的 1012 是「进程马上回来」的信号，supervisor 必须知道 ——
        // 这件事与「WS 断了怎么处理 turn」正交，所以先记护栏，再挑 turn 策略。
        // 原先这一步排在容忍判定之后：1012 一旦被纳入容忍集合就会在那儿 return，
        // 护栏反而永远设不上。顺序在此固定，别再挪回去。
        if (_code === WebSocketCloseCode.ServiceRestart) {
          // The gateway is restarting itself after a config reload. Flag the
          // window so the supervisor doesn't kill the process mid-restart
          // (which poisons the single-instance lock file on Windows).
          this.engineManager.noteGatewaySelfRestart(reason || 'service restart');
        }

        // 刀2：瞬时类 close（网络闪断/TCP 掉线/引擎自重启）且进程活着 → 容忍模式。
        // 不杀 turn、不改 session 状态、不 stopGatewayClient——引擎客户端自带无限
        // 内部重连（1s→30s 退避），onHelloOk 重握手时现有逻辑自动重订阅、重置健康
        // 状态。兜底定时器 60s 无握手才走下方旧的破坏性路径。
        // 终局类 close code（1009 payload 超限、1008 鉴权）与旧路径完全一致；
        // 1012 不在此列，理由见 TRANSIENT_CLOSE_CODES 上的注释。
        if (this.canTolerateDisconnect(_code)) {
          this.enterTolerantDisconnect(_code, reason);
          return;
        }

        console.warn('[OpenClawRuntime] gateway WS disconnected — code:', _code, 'reason:', reason);
        const gatewayFailure = typeof this.engineManager.getLastGatewayFailure === 'function'
          ? this.engineManager.getLastGatewayFailure()
          : null;
        const failureMatchesConnectionGeneration = gatewayFailure
          && (connection.generation === undefined || gatewayFailure.generation === connection.generation);
        const disconnectedMessage = failureMatchesConnectionGeneration
          && gatewayFailure.kind === OpenClawGatewayFailureKind.HeapOutOfMemory
          ? `OpenClaw gateway failed: gatewayFailureKind=${gatewayFailure.kind}; `
            + `generation=${gatewayFailure.generation}; code=${gatewayFailure.exitCode ?? _code}`
          : _code === WebSocketCloseCode.MessageTooBig
            ? (reason || 'gateway closed (1009):')
            : (reason || 'OpenClaw gateway client disconnected');
        const disconnectedError = new Error(disconnectedMessage);
        // 与主动断连（disconnectGatewayClient）共用同一份收尾，免得两条路径
        // 各自演化、下次只有一条被修到。语义差异只在「谁来触发」。
        this.settleActiveTurnsForGatewayStop(disconnectedMessage);
        this.stopGatewayClient();
        this.gatewayReadyPromise = Promise.reject(disconnectedError);
        this.gatewayReadyPromise.catch(() => {
          // suppress unhandled rejection noise; auto-reconnect will re-establish
        });

        // Auto-reconnect after unexpected disconnect
        this.scheduleGatewayReconnect();
      },
      onEvent: (event: GatewayEventFrame) => {
        // A replaced gateway client can still emit buffered events from its old
        // socket after a reconnect. Ignore them so stale frames cannot replay
        // over the fresh connection's state (the same guard already protects
        // onHelloOk / onClose above). (Upstream b9f03477a.)
        if (clientGeneration !== this.gatewayClientGeneration) return;
        this.handleGatewayEvent(event);
      },
      // [C1a/P-32] onGap：检测到事件序号缺口时触发 cron 对账——替代 3660s
      // age-out 假错误兜底。protocol-client.ts:417 的 onGap 回调此前完全未接线，
      // cron 事件以 dropIfSlow 广播，慢消费者丢帧后无补偿。
      onGap: (gap: { expected: number; received: number }) => {
        if (clientGeneration !== this.gatewayClientGeneration) return;
        console.warn(
          '[OpenClawRuntime] gateway event gap detected:',
          `expected seq=${gap.expected}, received seq=${gap.received}`,
          '— triggering cron reconciliation',
        );
        // 触发一次全量 cron 对账（拉 cron.list + runs 回填丢失的状态变更）
        void this.reconcileCronAfterGap();
      },
    });

    // gatewayClient/version/entryPath are now set inside onHelloOk,
    // after the connect handshake succeeds. We only keep a local ref
    // for stopGatewayClient() cleanup if start() fails synchronously.
    this.pendingGatewayClient = client;
    client.start();
  }

  private subscribeToGatewaySessionEvents(client: GatewayClientLike): void {
    void client.request<{ subscribed?: boolean }>(
      OpenClawGatewayMethod.SessionsSubscribe,
      {},
      { timeoutMs: OpenClawRuntimeAdapter.GATEWAY_SESSION_SUBSCRIBE_TIMEOUT_MS },
    ).then((result) => {
      if (result?.subscribed !== true) {
        console.warn('[ChannelSync] gateway session event subscription was not confirmed.');
        return;
      }
      console.log('[ChannelSync] subscribed to gateway session lifecycle events.');
    }).catch((error) => {
      // Polling remains available as a compatibility fallback if an older or
      // temporarily degraded gateway cannot establish the subscription.
      console.warn('[ChannelSync] failed to subscribe to gateway session lifecycle events:', error);
    });
  }

  private stopGatewayClient(): void {
    this.gatewayStoppingIntentionally = true;
    this.failAllPendingBtwRuns(t('coworkBtwDisconnected'), 'gateway stopped');
    this.gatewayClientGeneration += 1;
    this.stopChannelPolling();
    // 订阅是挂在具体连接上的，连接换掉即失效；清空后由轮询重新订阅。
    this.subscribedChannelMessageKeys.clear();
    this.cancelGatewayReconnect();
    this.stopTickWatchdog();
    // Stop whichever client exists — the promoted one or the pending one.
    const clientToStop = this.gatewayClient ?? this.pendingGatewayClient;
    try {
      clientToStop?.stop();
    } catch (error) {
      console.warn('[OpenClawRuntime] Failed to stop gateway client:', error);
    }
    this.gatewayClient = null;
    this.pendingGatewayClient = null;
    this.gatewayClientVersion = null;
    this.gatewayClientEntryPath = null;
    this.gatewayClientUrl = null;
    // 容忍窗口挂起的那份 readiness 不是 createGatewayClient 建的那份，它的
    // reject 不走下面的 `gatewayReadyReject`。这里一并收掉，免得调用方悬挂。
    this.settleTolerantReady(false, new Error('OpenClaw gateway client stopped before reconnecting.'));
    if (this.gatewayReadyReject) {
      const stoppedBeforeReadyError = new Error('OpenClaw gateway client stopped before handshake completed.');
      this.gatewayReadyPromise?.catch(() => {
        // suppress unhandled rejection when no caller is currently awaiting readiness
      });
      this.gatewayReadyReject(stoppedBeforeReadyError);
      this.gatewayReadyReject = null;
    }
    this.gatewayReadyPromise = null;
    this.channelSessionSync?.clearCache();
    this.sessionModelPatchStateBySession.clear();
    this.goalSnapshotBySessionId.clear();
    this.contextUsageInFlightBySession.clear();
    this.contextUsageListInFlight.clear();
    this.resetGatewayRpcHealth();
    this.knownChannelSessionIds.clear();
    this.heartbeatSessionKeys.clear();
    this.channelLifecycleRunBySessionKey.clear();
    this.cronRunsInFlight.clear();
    // 同 clearChannelSessionCache：归属钉是在飞追踪的一部分，一并作废。
    this.cronRunOwnerByJobId.clear();
    this.cronRunOwnerByRunKey.clear();
    this.configRestartImWorkloads.reset();
    // 同 clearChannelSessionCache：挂起中的「自愈中」失败随缓存作废，
    // 不再补报（见 clearPendingSelfHealingCronFailures）。
    this.clearPendingSelfHealingCronFailures();
    this.stoppedSessions.clear();
    this.recentlyClosedRunIds.clear();
    this.terminalBtwRunIds.clear();
    this.lastTickTimestamp = 0;
    // Clear messageUpdate throttle state
    for (const timer of this.pendingMessageUpdateTimer.values()) {
      clearTimeout(timer);
    }
    this.pendingMessageUpdateTimer.clear();
    this.lastMessageUpdateEmitTime.clear();
    this.turnHistorySync.dispose();
    this.gatewayStoppingIntentionally = false;
  }

  private registerPendingBtwRun(input: {
    clientRunId: string;
    sessionId: string;
    sessionKey: string;
    agentId: string;
    question: string;
  }): PendingBtwRun {
    const timeoutSeconds = Number.isFinite(this.agentTimeoutSeconds)
      ? Math.max(1, this.agentTimeoutSeconds)
      : OPENCLAW_AGENT_TIMEOUT_SECONDS;
    const timeoutMs = (timeoutSeconds * 1000)
      + OpenClawRuntimeAdapter.CLIENT_TIMEOUT_GRACE_MS;
    let pending!: PendingBtwRun;
    const timeoutTimer = setTimeout(() => {
      this.failPendingBtwRun(
        pending,
        t('coworkBtwTimeout'),
        'timeout',
      );
    }, timeoutMs);
    pending = {
      ...input,
      gatewayRunIds: new Set([input.clientRunId]),
      createdAt: Date.now(),
      timeoutTimer,
      stopRequested: false,
    };
    this.terminalBtwRunIds.delete(input.clientRunId);
    this.pendingBtwRuns.set(input.clientRunId, pending);
    this.pendingBtwRunBySessionId.set(input.sessionId, pending);
    return pending;
  }

  private addPendingBtwRunAlias(pending: PendingBtwRun, runId: string): boolean {
    const normalizedRunId = runId.trim();
    if (!normalizedRunId) return false;
    if (this.pendingBtwRunBySessionId.get(pending.sessionId) !== pending) {
      if (this.isTerminalBtwRunId(pending.clientRunId)) {
        this.rememberTerminalBtwRunId(normalizedRunId);
      }
      return true;
    }
    if (this.sessionIdByRunId.has(normalizedRunId)) {
      this.failPendingBtwRun(
        pending,
        t('coworkBtwInvalidResult'),
        'gateway run id collided with a main run',
      );
      return false;
    }
    const existing = this.pendingBtwRuns.get(normalizedRunId);
    if (existing && existing !== pending) {
      console.warn(
        '[CoworkBtw] refused duplicate gateway run id alias.',
        `Run ${normalizedRunId}.`,
        `Session ${pending.sessionId}.`,
      );
      this.failPendingBtwRun(
        pending,
        t('coworkBtwInvalidResult'),
        'duplicate gateway run id alias',
      );
      return false;
    }
    pending.gatewayRunIds.add(normalizedRunId);
    this.pendingBtwRuns.set(normalizedRunId, pending);
    return true;
  }

  private cleanupPendingBtwRun(pending: PendingBtwRun): void {
    clearTimeout(pending.timeoutTimer);
    for (const gatewayRunId of pending.gatewayRunIds) {
      if (this.pendingBtwRuns.get(gatewayRunId) === pending) {
        this.pendingBtwRuns.delete(gatewayRunId);
      }
      this.rememberTerminalBtwRunId(gatewayRunId);
    }
    if (this.pendingBtwRunBySessionId.get(pending.sessionId) === pending) {
      this.pendingBtwRunBySessionId.delete(pending.sessionId);
    }
  }

  private finishPendingBtwRun(
    pending: PendingBtwRun,
    result: { answer?: string; error?: string },
  ): void {
    if (this.pendingBtwRunBySessionId.get(pending.sessionId) !== pending) return;
    this.cleanupPendingBtwRun(pending);
    const completedAt = Date.now();
    const entry: CoworkBtwEntry = result.error
      ? {
          runId: pending.clientRunId,
          sessionId: pending.sessionId,
          question: pending.question,
          status: CoworkBtwStatus.Failed,
          error: result.error,
          createdAt: pending.createdAt,
          completedAt,
        }
      : {
          runId: pending.clientRunId,
          sessionId: pending.sessionId,
          question: pending.question,
          status: CoworkBtwStatus.Answered,
          answer: result.answer ?? '',
          createdAt: pending.createdAt,
          completedAt,
        };
    this.emit('btwResult', pending.sessionId, entry);
  }

  private failPendingBtwRun(
    pending: PendingBtwRun,
    error: string,
    reason: string,
  ): void {
    if (this.pendingBtwRunBySessionId.get(pending.sessionId) !== pending) return;
    const normalizedError = error.trim() || t('coworkBtwFailed');
    console.warn(
      '[CoworkBtw] side question failed.',
      `Session ${pending.sessionId}.`,
      `Run ${pending.clientRunId}.`,
      `Reason ${reason}.`,
    );
    this.finishPendingBtwRun(pending, { error: normalizedError });
  }

  private stopPendingBtwRun(pending: PendingBtwRun, reason: string): void {
    if (this.pendingBtwRunBySessionId.get(pending.sessionId) !== pending) return;
    this.cleanupPendingBtwRun(pending);
    console.log(
      '[CoworkBtw] side question stopped.',
      `Session ${pending.sessionId}.`,
      `Run ${pending.clientRunId}.`,
      `Reason ${reason}.`,
    );
    this.emit('btwResult', pending.sessionId, {
      runId: pending.clientRunId,
      sessionId: pending.sessionId,
      question: pending.question,
      status: CoworkBtwStatus.Stopped,
      createdAt: pending.createdAt,
      completedAt: Date.now(),
    } satisfies CoworkBtwEntry);
  }

  private failAllPendingBtwRuns(error: string, reason: string): void {
    const pendingRuns = Array.from(new Set(this.pendingBtwRunBySessionId.values()));
    for (const pending of pendingRuns) {
      this.failPendingBtwRun(pending, error, reason);
    }
  }

  private discardPendingBtwRunsForSession(sessionId: string): void {
    const pending = this.pendingBtwRunBySessionId.get(sessionId);
    if (!pending) return;
    this.cleanupPendingBtwRun(pending);
  }

  private pruneTerminalBtwRunIds(now = Date.now()): void {
    for (const [runId, expiresAt] of this.terminalBtwRunIds.entries()) {
      if (expiresAt <= now) {
        this.terminalBtwRunIds.delete(runId);
      }
    }
    while (this.terminalBtwRunIds.size > OpenClawRuntimeAdapter.TERMINAL_BTW_RUN_ID_LIMIT) {
      const oldestRunId = this.terminalBtwRunIds.keys().next().value as string | undefined;
      if (!oldestRunId) return;
      this.terminalBtwRunIds.delete(oldestRunId);
    }
  }

  private rememberTerminalBtwRunId(runId: string): void {
    const normalizedRunId = runId.trim();
    if (!normalizedRunId) return;
    const now = Date.now();
    this.terminalBtwRunIds.delete(normalizedRunId);
    this.terminalBtwRunIds.set(
      normalizedRunId,
      now + OpenClawRuntimeAdapter.TERMINAL_BTW_RUN_ID_TTL_MS,
    );
    this.pruneTerminalBtwRunIds(now);
  }

  private isTerminalBtwRunId(runId: string): boolean {
    const normalizedRunId = runId.trim();
    if (!normalizedRunId) return false;
    const expiresAt = this.terminalBtwRunIds.get(normalizedRunId);
    if (!expiresAt) return false;
    if (expiresAt <= Date.now()) {
      this.terminalBtwRunIds.delete(normalizedRunId);
      return false;
    }
    return true;
  }

  private pruneRecentlyClosedRunIds(now = Date.now()): void {
    for (const [runId, info] of this.recentlyClosedRunIds.entries()) {
      if (info.expiresAt <= now) {
        this.recentlyClosedRunIds.delete(runId);
      }
    }

    while (this.recentlyClosedRunIds.size > OpenClawRuntimeAdapter.RECENTLY_CLOSED_RUN_ID_LIMIT) {
      const oldestRunId = this.recentlyClosedRunIds.keys().next().value as string | undefined;
      if (!oldestRunId) return;
      this.recentlyClosedRunIds.delete(oldestRunId);
    }
  }

  /**
   * 预热 ping 轮的守卫。app 侧预热已于 2026-09-24 停用，本闸保留作防御
   * （停用经过见 main.ts 同一段的说明与 docs/NextWork引擎升级补充测试问题
   * 清单-开发反馈版-2026-09-23.md 的 ISSUE-03）。
   *
   * ── 契约：「零可见」出口清单 ─────────────────────────────────────────
   * ping 轮唯一允许的效果是"让引擎把冷缓存热起来"，除此之外一律不许碰 store
   * 和 renderer。这些出口都装了闸，缺一不可：
   *   1. runTurn 开头置 running ············ options.isPrewarmTurn
   *   2. resolveAssistantSegmentText ······· turn.isPrewarmTurn（三条回复路径）
   *   3. thinking controller sync/finalize · turn.isPrewarmTurn
   *   4. handleChatFinal（正常收尾 / heartbeat 分支）
   *   5. finalizeDeferredCompletion ········ turn.isPrewarmTurn
   *   6. waitForRecoverableOpenClawRetry（含 emitContextMaintenance）
   *   7. postponeChatFinalCompletion / cancelChatFinalCompletion
   *   8. context compaction phase === 'start'
   *   9. abort guard（轮询式退休）
   * 遗漏任何一处的症状都一样：左侧列表某个对话冒绿点、updated_at 被刷成
   * 「刚刚」、看起来像"另一个对话自己执行了"（2026-09-24 反复反馈）。
   * 新增任何写会话状态 / 推消息的出口时，照此过闸。
   *
   * ── 为什么源头摘了闸还留着 ───────────────────────────────────────────
   * 停用掉 prewarmGatewayTurn 之后，没有任何路径再产出 isPrewarmTurn=true 的
   * turn，这些闸恒为放行、对真实对话零影响。保留它们是因为：(a) 出口清单本身
   * 就是"哪些出口会写会话状态"的索引；(b) 以后若按文档做出**不在会话列表里**
   * 的隔离探针会话再恢复预热，闸不必重装。
   *
   * 退休（retirePrewarmPingTurn）曾是主闸，但 ping 的 turn 注册发生在
   * continueSession 的准备阶段之后，注册前 / 退休后都可能还有事件在飞，
   * 所以每个会写会话状态的出口都再过一道这个闸。
   */
  private isPrewarmTurnActive(turn: ActiveTurn | undefined | null): boolean {
    return turn?.isPrewarmTurn === true;
  }

  /**
   * Displace an in-flight prewarm ping turn so a real user turn can take the
   * session slot (2026-09-15). The ping is best-effort and always loses the
   * slot: settle its completion promise (its runTurn continuation then just
   * returns), mark every runId it knows as recently-closed (late gateway
   * events and re-binds get dropped client-side), and free the slot. No
   * session-level stop — stopSession would set the manually-stopped flag and
   * suppress the displacing real turn's own events.
   */
  private retirePrewarmPingTurn(
    sessionId: string,
    pingTurn: ActiveTurn,
    reason: 'displaced' | 'abort-guard' = 'displaced',
  ): void {
    for (const knownRunId of pingTurn.knownRunIds) {
      this.rememberRecentlyClosedRunId(knownRunId, {
        sessionId,
        sessionKey: pingTurn.sessionKey,
      });
      this.sessionIdByRunId.delete(knownRunId);
    }
    if (pingTurn.timeoutTimer) {
      clearTimeout(pingTurn.timeoutTimer);
    }
    this.activeTurns.delete(sessionId);
    const pending = this.pendingTurns.get(sessionId);
    this.pendingTurns.delete(sessionId);
    pending?.resolve();
    console.log(
      `[OpenClawRuntime] ${reason === 'abort-guard'
        ? 'prewarm abort guard retired the ping'
        : 'real turn displaced the prewarm ping'} on session ${sessionId} `
      + `(ping run ${pingTurn.runId}).`,
    );
  }

  private rememberRecentlyClosedRunId(
    runId: string,
    options: { sessionId?: string; sessionKey?: string; allowRetryReopen?: boolean } = {},
  ): void {
    const normalizedRunId = runId.trim();
    if (!normalizedRunId) return;
    const now = Date.now();
    this.recentlyClosedRunIds.set(normalizedRunId, {
      closedAt: now,
      expiresAt: now + OpenClawRuntimeAdapter.RECENTLY_CLOSED_RUN_ID_TTL_MS,
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options.sessionKey ? { sessionKey: options.sessionKey } : {}),
      ...(options.allowRetryReopen ? { allowRetryReopen: true } : {}),
    });
    this.pruneRecentlyClosedRunIds(now);
  }

  private getRecentlyClosedRunInfo(runId: string): RecentlyClosedRunInfo | null {
    const normalizedRunId = runId.trim();
    if (!normalizedRunId) return null;
    const info = this.recentlyClosedRunIds.get(normalizedRunId);
    if (!info) return null;
    if (info.expiresAt <= Date.now()) {
      this.recentlyClosedRunIds.delete(normalizedRunId);
      return null;
    }
    return info;
  }

  private isRecentlyClosedRunId(runId: string): boolean {
    return this.getRecentlyClosedRunInfo(runId) !== null;
  }

  private canReopenRecentlyClosedRunForRetry(
    runId: string,
    sessionId: string,
    sessionKey: string,
  ): boolean {
    const info = this.getRecentlyClosedRunInfo(runId);
    if (!info?.allowRetryReopen) {
      return false;
    }
    if (info.sessionId && info.sessionId !== sessionId) {
      return false;
    }
    if (info.sessionKey && info.sessionKey !== sessionKey) {
      return false;
    }
    if (this.terminatedRunIds.has(runId)) {
      return false;
    }
    if (this.isSessionInStopCooldown(sessionId)) {
      return false;
    }
    if (this.manuallyStoppedSessions.has(sessionId) && isManagedSessionKey(sessionKey)) {
      return false;
    }
    return true;
  }

  private reopenRecentlyClosedRunForRetry(sessionId: string, sessionKey: string, runId: string): boolean {
    const normalizedRunId = runId.trim();
    if (!normalizedRunId || !this.canReopenRecentlyClosedRunForRetry(normalizedRunId, sessionId, sessionKey)) {
      return false;
    }

    this.recentlyClosedRunIds.delete(normalizedRunId);
    this.lastChatSeqByRunId.delete(normalizedRunId);
    this.lastAgentSeqByRunId.delete(normalizedRunId);
    this.pendingAgentEventsByRunId.delete(normalizedRunId);
    this.ensureActiveTurn(sessionId, sessionKey, normalizedRunId);

    const turn = this.activeTurns.get(sessionId);
    if (!turn) {
      return false;
    }
    turn.pendingRecoverableFollowup = true;
    turn.pendingOpenClawRetry = true;
    turn.reopenedFromClosedRun = true;
    this.bindRunIdToTurn(sessionId, normalizedRunId);
    console.log(`[OpenClawRuntime] reopened recently closed run ${normalizedRunId} for a same-run retry in session ${sessionId}.`);
    return true;
  }

  private cancelGatewayReconnect(): void {
    if (this.gatewayReconnectTimer) {
      clearTimeout(this.gatewayReconnectTimer);
      this.gatewayReconnectTimer = null;
    }
  }

  /**
   * Throttled emit for messageUpdate during streaming.
   * OpenClaw sends full-replacement deltas, so intermediate updates can be safely skipped.
   * Uses leading + trailing pattern: emit immediately if enough time has passed,
   * otherwise schedule a trailing emit to deliver the latest content.
   */
  private throttledEmitMessageUpdate(sessionId: string, messageId: string, content: string): void {
    const now = Date.now();
    const lastEmit = this.lastMessageUpdateEmitTime.get(messageId) ?? 0;
    const elapsed = now - lastEmit;

    if (elapsed >= OpenClawRuntimeAdapter.MESSAGE_UPDATE_THROTTLE_MS) {
      this.clearPendingMessageUpdate(messageId);
      this.lastMessageUpdateEmitTime.set(messageId, now);
      this.emit('messageUpdate', sessionId, messageId, content);
      return;
    }

    // Schedule a trailing emit to ensure the latest content is delivered
    this.clearPendingMessageUpdate(messageId);
    this.pendingMessageUpdateTimer.set(messageId, setTimeout(() => {
      this.pendingMessageUpdateTimer.delete(messageId);
      this.lastMessageUpdateEmitTime.set(messageId, Date.now());
      this.emit('messageUpdate', sessionId, messageId, content);
    }, OpenClawRuntimeAdapter.MESSAGE_UPDATE_THROTTLE_MS - elapsed));
  }

  private clearPendingMessageUpdate(messageId: string): void {
    const timer = this.pendingMessageUpdateTimer.get(messageId);
    if (timer) {
      clearTimeout(timer);
      this.pendingMessageUpdateTimer.delete(messageId);
    }
  }

  /**
   * Throttled SQLite store write for streaming message updates.
   * Uses leading + trailing pattern identical to throttledEmitMessageUpdate.
   * Final correctness is guaranteed by syncFinalAssistantWithHistory.
   */
  private throttledStoreUpdateMessage(
    sessionId: string,
    messageId: string,
    content: string,
    metadata: { isStreaming: boolean; isFinal: boolean; isThinking?: boolean },
  ): void {
    const now = Date.now();
    const lastUpdate = this.lastStoreUpdateTime.get(messageId) ?? 0;
    const elapsed = now - lastUpdate;

    if (elapsed >= OpenClawRuntimeAdapter.STORE_UPDATE_THROTTLE_MS) {
      this.clearPendingStoreUpdate(messageId);
      this.lastStoreUpdateTime.set(messageId, now);
      this.store.updateMessage(sessionId, messageId, { content, metadata });
      return;
    }

    // Schedule a trailing write to ensure the latest content is persisted
    this.clearPendingStoreUpdate(messageId);
    this.pendingStoreUpdateTimer.set(messageId, setTimeout(() => {
      this.pendingStoreUpdateTimer.delete(messageId);
      this.lastStoreUpdateTime.set(messageId, Date.now());
      // Guard: skip write if the session turn has already been cleaned up
      const activeTurn = this.activeTurns.get(sessionId);
      if (activeTurn?.assistantMessageId === messageId || activeTurn?.thinking.messageId === messageId) {
        this.store.updateMessage(sessionId, messageId, { content, metadata });
      }
    }, OpenClawRuntimeAdapter.STORE_UPDATE_THROTTLE_MS - elapsed));
  }

  private clearPendingStoreUpdate(messageId: string): void {
    const timer = this.pendingStoreUpdateTimer.get(messageId);
    if (timer) {
      clearTimeout(timer);
      this.pendingStoreUpdateTimer.delete(messageId);
    }
  }

  /**
   * Some provider transports buffer final-answer text until chat.final. Keep
   * that fallback visibly progressive without changing normal live streams.
   */
  private async emitFallbackAssistantStream(
    sessionId: string,
    turn: ActiveTurn,
    content: string,
    timestamp?: number,
    existingMessageId?: string | null,
  ): Promise<void> {
    const characters = Array.from(content);
    if (characters.length === 0 || turn.assistantMessageId) return;

    const maxChunks = Math.max(
      1,
      Math.floor(
        OpenClawRuntimeAdapter.FALLBACK_STREAM_MAX_DURATION_MS
          / OpenClawRuntimeAdapter.FALLBACK_STREAM_INTERVAL_MS,
      ),
    );
    const chunkSize = Math.max(1, Math.ceil(characters.length / maxChunks));
    const firstContent = characters.slice(0, chunkSize).join('');
    const messageId = existingMessageId || this.store.addMessage(sessionId, {
      type: 'assistant',
      content: firstContent,
      metadata: { isStreaming: true, isFinal: false, ...(turn.model ? { model: turn.model } : {}) },
    }, timestamp).id;
    turn.assistantMessageId = messageId;
    turn.currentAssistantSegmentText = firstContent;
    turn.currentText = firstContent;
    if (existingMessageId) {
      this.store.updateMessage(sessionId, messageId, {
        content: firstContent,
        metadata: { isStreaming: true, isFinal: false, ...(turn.model ? { model: turn.model } : {}) },
      });
      this.emit('messageUpdate', sessionId, messageId, firstContent, {
        isStreaming: true,
        isFinal: false,
        ...(turn.model ? { model: turn.model } : {}),
      });
    } else {
      const message = this.store.getSession(sessionId)?.messages.find(item => item.id === messageId);
      if (message) this.emit('message', sessionId, message);
    }

    for (let offset = chunkSize; offset < characters.length; offset += chunkSize) {
      await new Promise<void>(resolve => setTimeout(resolve, OpenClawRuntimeAdapter.FALLBACK_STREAM_INTERVAL_MS));
      if (this.activeTurns.get(sessionId) !== turn || turn.stopRequested) return;
      const nextContent = characters.slice(0, Math.min(offset + chunkSize, characters.length)).join('');
      turn.currentAssistantSegmentText = nextContent;
      turn.currentText = nextContent;
      this.store.updateMessage(sessionId, messageId, {
        content: nextContent,
        metadata: { isStreaming: true, isFinal: false, ...(turn.model ? { model: turn.model } : {}) },
      });
      this.emit('messageUpdate', sessionId, messageId, nextContent, {
        isStreaming: true,
        isFinal: false,
        ...(turn.model ? { model: turn.model } : {}),
      });
    }

    if (this.activeTurns.get(sessionId) !== turn || turn.stopRequested) return;
    const finalMetadata = this.buildFinalAssistantMetadata(
      sessionId,
      messageId,
      turn.model || this.resolveCurrentModelForSession(sessionId),
    );
    this.store.updateMessage(sessionId, messageId, {
      content,
      metadata: finalMetadata,
    });
    this.emit('messageUpdate', sessionId, messageId, content, finalMetadata);
  }

  private resolveCurrentModelForSession(sessionId: string): string {
    const session = this.store.getSession(sessionId);
    if (session?.modelOverride) {
      return session.modelOverride;
    }
    const agent = session?.agentId ? this.store.getAgent(session.agentId) : null;
    const rawCurrentModel = agent?.model || '';
    if (!rawCurrentModel) return '';
    return this.normalizeModelRef(rawCurrentModel);
  }

  /**
   * 【1112】turn 起飞时该写进 `turn.model` 的模型 —— 也就是这一轮**实际跑的**
   * 那个模型，消息末尾标签 / 报错卡片「模型: xxx」都从这里取。
   *
   * 定时任务会话（`session.scheduledTaskId` 非空）由引擎按 job 的
   * `payload.model` 起跑，与「会话 modelOverride || agent 默认模型」是两条不相干
   * 的取值链。此前一律走 `resolveCurrentModelForSession`，于是：
   *   - turn 起飞时把 agent 默认模型写进消息（kimi-k3.1-pro）；
   *   - 收尾后 `cron-history-reconcile` 又用引擎 chat.history 里的真值覆盖
   *     同一个 `metadata.model`（qwen3.6-plus）。
   * 同一轮两个模型名（1112 钉钉私聊报障：结构 qwen3.6-plus、结尾
   * kimi-k3.1-pro）。用户口径：「如果冲突也不应该展示不同的模型啊？直接按照
   * 换挡的模型就行了」。
   *
   * `payload.model` 是模型标签的权威来源（2026-11-12 起自动换挡已删，任务模型
   * 只由用户自己改）。
   *
   * 任务没钉模型（payload.model 为空）时回落到 agent 默认，与修复前一致。
   * 非 cron 会话完全不受影响。
   */
  private resolveTurnStartModel(sessionId: string): string {
    const session = this.store.getSession(sessionId);
    const jobId = session?.scheduledTaskId?.trim();
    if (jobId) {
      const jobModel = this.options.getCronJobModelRef?.(jobId)?.trim() ?? '';
      if (jobModel) return this.normalizeModelRef(jobModel);
    }
    return this.resolveCurrentModelForSession(sessionId);
  }

  /** Builds the persisted error detail, annotated with the failing model's LobsterAI source. */
  private buildTurnErrorDetail(
    sessionId: string,
    turn: ActiveTurn | undefined,
    rawErrorMessage: string,
    displayMessage: string,
    metadata: OpenClawSafeRuntimeErrorMetadata | undefined,
  ): CoworkErrorDetail | undefined {
    let fallbackModelRef = turn?.model?.trim() || '';
    if (!fallbackModelRef) {
      try {
        fallbackModelRef = this.resolveCurrentModelForSession(sessionId);
      } catch {
        fallbackModelRef = '';
      }
    }
    // 2026-09-29 已知问题（用户反馈包 25de0e0b，暂未改，等定方向）：这条 turn 的
    // errorDetail 落库后**只剩两行** ——
    //   {"model":"deepseek-v4-pro-0813","rawErrorMessage":"LLM request failed."}
    // 服务商、HTTP 状态码、failoverReason、providerRuntimeFailureKind 一个都没有，
    // 用户展开「技术详情」等于什么都没看到，而这正是他排查时唯一能拿的东西。
    //
    // 两层原因，都不是本函数能修的：
    //   1. 引擎发来的 metadata 里**就只有 model**
    //      （normalizeOpenClawSafeRuntimeErrorMetadata 保留了 13 个字段，不是这里
    //      过滤掉的 —— 它没丢东西，是上游本来就没给）。
    //      2026-09-29 补充实证：这是「原始错误被吞掉」的结果，不是丢字段 ——
    //      引擎 formatUserFacingAssistantErrorText 对**未被任何规则归类**的错误
    //      （rawPassthrough && !schemaFriendlyError）刻意回落到 GENERIC
    //      "LLM request failed."；而 failoverReason / httpCode / provider 本来就由
    //      同一段 raw 反推，这段 raw 恰无特征，于是全空。抑制是**有意**的：原文会
    //      流向 IM 渠道，embedded-agent-subscribe.handlers.lifecycle.test.ts:234
    //      用 SECRET_CANARY 断言其不得外泄，所以**不能简单把原文放回**（已试并否决）。
    //      完整定位与可行方向见 docs/error/2026-09-29-收尾轮失败吞掉原始错误.md
    //   2. 本该兜底的 fallbackModelRef 这次也空：它同时来自 turn.model 与
    //      resolveCurrentModelForSession，两个都没给出 `provider/model` 形态的引用，
    //      于是 buildOpenClawRuntimeErrorDetail 里 provider 无来源，连带
    //      providerDisplayName / modelSource 一起缺失。
    //      待查「为什么空」——落到这条出口时 turn 是否已被 cleanup、还是
    //      resolveCurrentModelForSession 当场返回了空串，两者都还没实证。
    //
    // 未改的理由：把 provider 补全只是让详情多一行，改变不了「引擎没给原因」这个
    // 事实；真正缺的信息（上游 HTTP 码、引擎的 failover 归类）在引擎侧，本仓补不出来。
    // 先记录，别在这里硬编一个看起来像原因的值。

    // 翻案之后，技术摘要（错误条副标题那行 `模型 | 错误描述`）也要跟着换成
    // **上游那句原文** —— 只改主文案会留下这个现场（2026-09-28 15:59 用户截图）：
    //   第一行「当前内容未通过模型服务的安全审核，请调整内容后重试。」（翻案结果；
    //   ⚠️ 录的是**当时**那句话，文案已于 2026-10-21 改成不引导重试的版本；
    //   2026-10-27 起这条错误照常给重试按钮，见 coworkActiveError 的 contentFiltered）
    //   第二行「deepseek-v4-flash-0731 | LLM 请求失败: provider rejected the request
    //          schema or tool payload.」（引擎合成的模板）
    // 两句并排是**互相矛盾**的：一个说内容有问题，一个说请求格式有问题。副标题的
    // 原料是 detailRawErrorMessage（引擎原文），而引擎那条 400 的原文里上游一个字
    // 都没剩（推导见 resolveOpenClawRuntimeError 里翻案那段注释）。既然引擎原文对
    // 用户毫无用处、还会把人带偏，这里换成 token proxy 抓到的上游原文 ——
    // `<400> ***.***.DataInspectionFailed: Input text data may contain inappropriate
    // content.`，它才解释得通「为什么被拦」。
    //
    // 判据用「**已经翻案成功的文案**」而不是在这里重新分类：分类结果就是
    // displayMessage，整张规则表里只有 ContentFiltered 这一个文案需要换原料，
    // 其余错误照旧用引擎原文（那才是诊断要看的真东西）。再带一次 peek 是为了
    // 兜住另一条路：ERROR_RULES 里的 ContentFiltered **宽规则**命中了上游原文的
    // 场合，proxy 里未必有这次失败的证据，那就别拿一条不相关的证据去替换。
    //
    // 截 300 字符：证据本体是整段 JSON（proxy 侧按日志上限截到 2000），原样铺在
    // 副标题上太长；这里要的只是那句能读懂判词的文本。
    let detailRawErrorMessage = rawErrorMessage;
    if (displayMessage === resolveCoworkErrorCopy(CoworkErrorI18nKey.ContentFiltered)) {
      const rejected = peekRecentOpenClawTokenProxyContentInspectionError();
      if (rejected) detailRawErrorMessage = rejected.message.slice(0, 300);
    }

    const errorDetail = buildOpenClawRuntimeErrorDetail(detailRawErrorMessage, displayMessage, metadata, {
      fallbackModelRef: fallbackModelRef || undefined,
      resolveModelSource: resolveModelSourceForOpenClawProvider,
    });

    // 2026-09-29 用户要求「加个日志，方便下次报错信息回收，快速定位」。
    //
    // 为什么落在这里：本函数是 turn 失败**落库的唯一汇聚点** —— 上面 4 处调用
    // （11587 / 12889 / 13316 / 14396，覆盖 chat 终态、incomplete-turn、cron、
    // resume 各条路）全都经过它，一处打点即全覆盖，不会有哪条路径漏记。
    //
    // 收什么：这一次失败**手里到底有什么**。上面那段注释记的「errorDetail 只剩
    // model + rawErrorMessage」在用户反馈包里只能从技术详情反推，日志里没有痕迹；
    // 补上后下次回收就能直接对出：
    //   - raw：引擎原文（是不是被安全策略吞成了 GENERIC "LLM request failed."）；
    //   - display：我们自己归类出来的文案（哪条规则命中的）；
    //   - metadata：引擎发来的原始字段（failoverReason / httpCode / provider 到底
    //     有没有 —— 这是判「引擎没给」还是「我们丢了」的唯一凭据）；
    //   - fallbackModelRef：上面 §2 那个「待查为什么空」的悬案，日志能就地取证；
    //   - detail：最后真正落库的东西，也就是用户点开「技术详情」看到的那几行。
    //
    // 级别 warn（不是 log）：这是失败路径，warn 在日志文件里必然落盘（实测
    // main-YYYY-MM-DD.log 连 debug 都收），而它本来就是排查入口。
    // 频率 = 每次 turn 失败一次，不会刷屏。
    const serializeForLog = (value: unknown): string => {
      try {
        return JSON.stringify(value) ?? 'null';
      } catch {
        return '<unserializable>';
      }
    };
    console.warn(
      '[OpenClawRuntime] turn error detail'
      + ` | session=${sessionId}`
      + ` | runId=${turn?.runId ?? 'none'}`
      + ` | model=${turn?.model ?? 'none'}`
      + ` | fallbackModelRef=${fallbackModelRef || 'none'}`
      // 这一轮的产出形态（2026-10-20 复盘新增）—— 「思考烧完、正文一字未出」
      // 这类 incomplete turn 的唯一就地凭据。
      //
      // 那次的现场：SSE 流推了 452 秒后连接被中间层清掉，模型 thinking 累积到
      // 28693 字、visible 停在 0 字，引擎按 `stopReason=error` 判定该 attempt 不计入
      // `finalAssistantVisibleText`，于是抛 incomplete-turn，客户端报「模型这一轮
      // 没有生成回复」。**但这一行原本只有引擎原文与归类文案，形态完全看不到** ——
      // 我最后是解压诊断包、写脚本翻 messages.jsonl 里 `isThinking:true /
      // isFinal:false` 才确认的。有了这三个计数，下次 grep 这一行就够：
      //   thinking 很大 + visible=0  → 思考被切断（本次这种）
      //   thinking=0 + visible=0     → 真的什么都没出，另一条线
      + ` | turnOutput=thinking:${turn?.thinking?.currentText?.length ?? 0}`
      + ` visible:${turn?.currentText?.length ?? 0}`
      + ` segment:${turn?.currentAssistantSegmentText?.length ?? 0}`
      + ` elapsedMs:${turn ? Date.now() - turn.startedAtMs : -1}`
      + ` | display="${displayMessage}"`
      + ` | raw="${rawErrorMessage}"`
      + ` | metadata=${serializeForLog(metadata ?? null)}`
      + ` | detail=${serializeForLog(errorDetail ?? null)}`,
    );

    return errorDetail;
  }

  /**
   * The runtime can end a critically tool-loop-intervened run with its generic
   * incomplete-turn copy, which reads like a model failure. When this turn saw
   * a loop intervention, surface an honest localized message instead and keep
   * the reason in the technical detail for diagnosis.
   */
  private resolveTurnErrorMessageWithToolLoopContext(
    turn: ActiveTurn | undefined,
    rawErrorMessage: string,
    metadata: OpenClawSafeRuntimeErrorMetadata | undefined,
  ): {
    resolvedError: ResolvedOpenClawRuntimeError;
    detailRawErrorMessage: string;
  } {
    const override = resolveOpenClawToolLoopErrorOverride(turn?.toolLoopBlockReason, rawErrorMessage);
    if (override) {
      return {
        resolvedError: buildResolvedRuntimeError(override.errorMessage),
        detailRawErrorMessage: override.detailRawErrorMessage,
      };
    }
    return {
      resolvedError: resolveOpenClawRuntimeError(rawErrorMessage, metadata),
      detailRawErrorMessage: rawErrorMessage,
    };
  }

  /**
   * Assistant-message model-label trace (2026-09-22, user report "一开始是
   * deepseek，后来又变成了 kimi" — log it instead of theorising).
   *
   * Every writer of `metadata.model` reports here with the value the message
   * carried just BEFORE its write, so the log alone yields an ordered timeline
   * of who wrote which label. All label writers in this adapter call it:
   * turn registration, chat.final (update / new message), usage events,
   * history reconcile, stopped-stream finalize and the segment-creation path.
   * Launch the app, reproduce once, grep `[CoworkModelLabel]` in main-*.log.
   */
  private logAssistantModelLabel(
    source: string,
    sessionId: string,
    messageId: string | null | undefined,
    before: string | null | undefined,
    after: string | null | undefined,
    extra?: string,
  ): void {
    console.log(
      `[CoworkModelLabel] ${source} session=${sessionId} message=${messageId ?? 'pending'} `
      + `before=${before || 'none'} after=${after || 'none'}${extra ? ` ${extra}` : ''}`,
    );
  }

  private finalizeStoppedStreamingMessage(
    sessionId: string,
    messageId: string | null,
    content: string,
    model: string,
  ): void {
    if (!messageId) return;

    this.clearPendingStoreUpdate(messageId);
    this.clearPendingMessageUpdate(messageId);
    this.lastStoreUpdateTime.delete(messageId);
    this.lastMessageUpdateEmitTime.delete(messageId);

    const session = this.store.getSession(sessionId);
    const message = session?.messages.find((item) => item.id === messageId);
    if (!message) return;

    const finalContent = content || message.content;
    const existingModel = typeof message.metadata?.model === 'string' && message.metadata.model.trim()
      ? message.metadata.model
      : '';
    // 与 buildFinalAssistantMetadata 同理：剥掉残留空串再 spread，别让流式阶段的
    // `model: ''` 穿过守卫活到终态。
    const { model: _staleEmptyModel, ...existingMetadata } = message.metadata ?? {};
    const metadata: CoworkMessageMetadata = {
      ...existingMetadata,
      isStreaming: false,
      isFinal: true,
      ...(existingModel ? { model: existingModel } : model ? { model } : {}),
    };

    this.logAssistantModelLabel(
      'stopped-stream-finalize',
      sessionId,
      messageId,
      existingModel,
      typeof metadata.model === 'string' ? metadata.model : undefined,
      `fallbackModel=${model || 'none'}`,
    );
    this.store.updateMessage(sessionId, messageId, {
      content: finalContent,
      metadata,
    });
    console.debug(
      `[OpenClawRuntime] finalized stopped streaming message for session ${sessionId}.`,
      `Message ${messageId}.`,
      `Model ${metadata.model ?? 'none'}.`,
    );
    this.emit('messageUpdate', sessionId, messageId, finalContent, metadata);
  }

  private finalizeStoppedStreamingMessages(sessionId: string, turn: ActiveTurn): void {
    const model = turn.model || this.resolveCurrentModelForSession(sessionId);
    this.finalizeStoppedStreamingMessage(
      sessionId,
      turn.thinking.messageId,
      turn.thinking.currentText,
      model,
    );
    this.finalizeStoppedStreamingMessage(
      sessionId,
      turn.assistantMessageId,
      turn.currentAssistantSegmentText || turn.currentText,
      model,
    );
  }

  private syncToolResultsFromHistory(
    sessionId: string,
    turn: ActiveTurn,
    historyMessages: unknown[],
  ): void {
    collectGeneratedSkillCatalogReadIds(historyMessages).forEach(toolCallId => (
      turn.generatedSkillCatalogReadToolCallIds.add(toolCallId)
    ));
    this.syncVisibleToolUsesFromHistory(sessionId, turn, historyMessages);
    this.syncBackfillableToolsFromHistory(sessionId, turn, historyMessages);

    for (const msg of historyMessages) {
      if (!isRecord(msg)) continue;

      const msgRole = typeof msg.role === 'string' ? msg.role.trim() : '';
      if (!isHistoryToolResultRole(msgRole)) {
        continue;
      }

      const msgToolCallId = getHistoryToolCallId(msg);
      if (!msgToolCallId) continue;
      if (turn.generatedSkillCatalogReadToolCallIds.has(msgToolCallId)) continue;

      const text = extractMessageText(msg);
      if (!text.trim()) continue;

      const existingResultMsgId = turn.toolResultMessageIdByToolCallId.get(msgToolCallId);
      const hasKnownToolUse = turn.toolUseMessageIdByToolCallId.has(msgToolCallId);
      if (!hasKnownToolUse && !existingResultMsgId) {
        console.debug(
          '[OpenClawRuntime] skipped a tool result from chat history because it is not part of the current turn and was not backfillable.',
          `sessionId=${sessionId}`,
          `toolCallId=${msgToolCallId}`,
          `toolName=${getHistoryToolName(msg) || 'unknown'}`,
          `role=${msgRole}`,
          `len=${text.length}`,
        );
        continue;
      }

      const existingText = turn.toolResultTextByToolCallId.get(msgToolCallId) ?? '';
      if (text.length <= existingText.length) continue;

      const isError = Boolean(msg.isError);
      const metadata = {
        toolResult: text,
        toolUseId: msgToolCallId,
        isError,
        isStreaming: false,
        isFinal: true,
      };

      if (existingResultMsgId) {
        this.store.updateMessage(sessionId, existingResultMsgId, {
          content: text,
          metadata,
        });
        turn.toolResultTextByToolCallId.set(msgToolCallId, text);
        this.emit('messageUpdate', sessionId, existingResultMsgId, text);
      } else {
        const resultMessage = this.store.addMessage(sessionId, {
          type: 'tool_result',
          content: text,
          metadata,
        });
        turn.toolResultMessageIdByToolCallId.set(msgToolCallId, resultMessage.id);
        turn.toolResultTextByToolCallId.set(msgToolCallId, text);
        this.emit('message', sessionId, resultMessage);
      }

      console.debug(
        '[OpenClawRuntime] backfilled a tool result from chat history.',
        `sessionId=${sessionId}`,
        `toolCallId=${msgToolCallId}`,
        `len=${text.length}`,
        `prevLen=${existingText.length}`,
      );
    }
  }

  private syncVisibleToolUsesFromHistory(
    sessionId: string,
    turn: ActiveTurn,
    historyMessages: unknown[],
  ): void {
    const calls = collectCurrentTurnHistoryToolCalls(historyMessages);
    if (calls.length === 0) return;

    const session = this.store.getSession(sessionId);
    const existingToolUseIds = new Map<string, string>();
    for (const message of session?.messages ?? []) {
      if (message.type !== 'tool_use' || !isRecord(message.metadata)) continue;
      const toolUseId = typeof message.metadata.toolUseId === 'string'
        ? message.metadata.toolUseId.trim()
        : '';
      if (toolUseId) existingToolUseIds.set(toolUseId, message.id);
    }

    for (const call of calls) {
      if (turn.generatedSkillCatalogReadToolCallIds.has(call.toolCallId)) continue;
      if (isContextMaintenanceToolEvent({ name: call.toolName, args: call.args })) {
        turn.contextMaintenanceToolCallIds.add(call.toolCallId);
        continue;
      }
      if (turn.planMode && shouldSuppressPlanModeToolEvent(call.toolName, call.args)) {
        (turn.planModeSuppressedToolCallIds ??= new Set()).add(call.toolCallId);
        continue;
      }

      const knownMessageId = turn.toolUseMessageIdByToolCallId.get(call.toolCallId)
        ?? existingToolUseIds.get(call.toolCallId);
      if (knownMessageId) {
        turn.toolUseMessageIdByToolCallId.set(call.toolCallId, knownMessageId);
        continue;
      }

      const toolUseMessage = this.store.addMessage(sessionId, {
        type: 'tool_use',
        content: `Using tool: ${call.toolName}`,
        metadata: {
          toolName: call.toolName,
          toolInput: toToolInputRecord(call.args),
          toolUseId: call.toolCallId,
          isStreaming: false,
          isFinal: true,
        },
      });
      turn.toolUseMessageIdByToolCallId.set(call.toolCallId, toolUseMessage.id);
      existingToolUseIds.set(call.toolCallId, toolUseMessage.id);
      this.emit('message', sessionId, toolUseMessage);
      console.debug(
        '[OpenClawRuntime] backfilled a missing visible tool call from chat history.',
        `sessionId=${sessionId}`,
        `toolCallId=${call.toolCallId}`,
        `toolName=${call.toolName}`,
      );
    }
  }

  private syncBackfillableToolsFromHistory(
    sessionId: string,
    turn: ActiveTurn,
    historyMessages: unknown[],
  ): void {
    const entries = collectBackfillableHistoryToolEntries(historyMessages);
    if (entries.length === 0) return;

    const session = this.store.getSession(sessionId);
    const existingToolUseIds = new Map<string, string>();
    const existingToolResultIds = new Map<string, { messageId: string; text: string }>();
    for (const message of session?.messages ?? []) {
      if (!isRecord(message)) continue;
      const metadata = isRecord(message.metadata) ? message.metadata : {};
      const toolUseId = typeof metadata.toolUseId === 'string' ? metadata.toolUseId.trim() : '';
      if (!toolUseId) continue;
      if (message.type === 'tool_use') {
        existingToolUseIds.set(toolUseId, message.id);
      } else if (message.type === 'tool_result') {
        existingToolResultIds.set(toolUseId, {
          messageId: message.id,
          text: typeof message.content === 'string' ? message.content : '',
        });
      }
    }

    let materializedToolUses = 0;
    let materializedToolResults = 0;
    let trackerUpdates = 0;

    for (const entry of entries) {
      if (turn.generatedSkillCatalogReadToolCallIds.has(entry.toolCallId)) continue;
      const existingToolUseMessageId = existingToolUseIds.get(entry.toolCallId);
      if (!turn.toolUseMessageIdByToolCallId.has(entry.toolCallId) && existingToolUseMessageId) {
        turn.toolUseMessageIdByToolCallId.set(entry.toolCallId, existingToolUseMessageId);
      }

      if (!turn.toolUseMessageIdByToolCallId.has(entry.toolCallId) && !existingToolUseMessageId) {
        const toolUseMessage = this.store.addMessage(sessionId, {
          type: 'tool_use',
          content: `Using tool: ${entry.toolName}`,
          metadata: {
            toolName: entry.toolName,
            toolInput: entry.args,
            toolUseId: entry.toolCallId,
            isStreaming: false,
            isFinal: true,
          },
        });
        turn.toolUseMessageIdByToolCallId.set(entry.toolCallId, toolUseMessage.id);
        existingToolUseIds.set(entry.toolCallId, toolUseMessage.id);
        materializedToolUses++;
        this.emit('message', sessionId, toolUseMessage);
      }

      const existingToolResult = existingToolResultIds.get(entry.toolCallId);
      if (!turn.toolResultMessageIdByToolCallId.has(entry.toolCallId) && existingToolResult) {
        turn.toolResultMessageIdByToolCallId.set(entry.toolCallId, existingToolResult.messageId);
        turn.toolResultTextByToolCallId.set(entry.toolCallId, existingToolResult.text);
      }

      if (!turn.toolResultMessageIdByToolCallId.has(entry.toolCallId) && !existingToolResult) {
        const resultMessage = this.store.addMessage(sessionId, {
          type: 'tool_result',
          content: entry.resultText,
          metadata: {
            toolResult: entry.resultText,
            toolUseId: entry.toolCallId,
            isError: entry.resultIsError,
            isStreaming: false,
            isFinal: true,
          },
        });
        turn.toolResultMessageIdByToolCallId.set(entry.toolCallId, resultMessage.id);
        turn.toolResultTextByToolCallId.set(entry.toolCallId, entry.resultText);
        existingToolResultIds.set(entry.toolCallId, {
          messageId: resultMessage.id,
          text: entry.resultText,
        });
        materializedToolResults++;
        this.emit('message', sessionId, resultMessage);
      }

      if (entry.toolName === 'sessions_spawn') {
        this.subagentTracker.onHistorySpawnResult({
          toolCallId: entry.toolCallId,
          args: entry.args,
          resultText: entry.resultText,
          parentSessionId: sessionId,
          createdAt: entry.resultTimestamp,
        });
        trackerUpdates++;
      } else if (entry.toolName === 'sessions_resume' || entry.toolName === 'sessions_read') {
        this.subagentTracker.onResumeOrReadResult(entry.args);
        trackerUpdates++;
      }
    }

    if (materializedToolUses > 0 || materializedToolResults > 0 || trackerUpdates > 0) {
      console.log(
        '[OpenClawRuntime] synced backfillable tools from chat.history',
        `sessionId=${sessionId}`,
        `entries=${entries.length}`,
        `toolUses=${materializedToolUses}`,
        `toolResults=${materializedToolResults}`,
        `trackerUpdates=${trackerUpdates}`,
        `tools=${entries.map((entry) => `${entry.toolName}:${entry.toolCallId}`).join(',')}`,
      );
    }
  }

  /** Flush any pending throttled store write immediately (e.g. before segment split or final sync). */
  private flushPendingStoreUpdate(sessionId: string, messageId: string): void {
    const timer = this.pendingStoreUpdateTimer.get(messageId);
    if (!timer) return;
    clearTimeout(timer);
    this.pendingStoreUpdateTimer.delete(messageId);
    this.lastStoreUpdateTime.set(messageId, Date.now());
    // Persist the latest in-memory content only; caller is responsible for metadata.
    const turn = this.activeTurns.get(sessionId);
    if (turn?.assistantMessageId === messageId && turn.currentAssistantSegmentText) {
      this.store.updateMessage(sessionId, messageId, {
        content: turn.currentAssistantSegmentText,
      });
    }
  }

  // ─── Incremental Tool Result Backfill ─────────────────────────────────────────

  /**
   * Apply one history response to thinking blocks and incomplete local tool results.
   */
  private handleIncrementalBackfillHistory(sessionId: string, messages: unknown[]): void {
    const turn = this.activeTurns.get(sessionId);
    if (!turn) return;

    logThinkingDiagnostic(
      'history-incremental-backfill',
      `sessionId=${sessionId}`,
      `messages=${messages.length}`,
      summarizeCurrentTurnThinkingHistoryForDiagnostics(messages),
    );
    collectGeneratedSkillCatalogReadIds(messages).forEach(toolCallId => (
      turn.generatedSkillCatalogReadToolCallIds.add(toolCallId)
    ));
    this.thinkingController.reconcile(
      sessionId,
      turn,
      sanitizeGeneratedSkillCatalogThinkingHistory(messages) as unknown[],
      false,
    );

    for (const message of messages) {
      if (!isRecord(message)) continue;
      const role = typeof message.role === 'string' ? message.role : '';
      const toolCallId = typeof message.toolCallId === 'string' ? message.toolCallId.trim()
        : typeof message.tool_call_id === 'string' ? (message.tool_call_id as string).trim()
          : '';
      if (!toolCallId || turn.generatedSkillCatalogReadToolCallIds.has(toolCallId)
        || (role !== 'toolResult' && role !== 'tool')) continue;

      const text = extractMessageText(message);
      const resultMessageId = turn.toolResultMessageIdByToolCallId.get(toolCallId);
      const previousText = turn.toolResultTextByToolCallId.get(toolCallId) ?? '';
      if (!text.trim() || text.length <= previousText.length || !resultMessageId) continue;

      this.store.updateMessage(sessionId, resultMessageId, {
        content: text,
        metadata: {
          toolResult: text,
          toolUseId: toolCallId,
          isError: Boolean(message.isError),
          isStreaming: false,
          isFinal: true,
        },
      });
      turn.toolResultTextByToolCallId.set(toolCallId, text);
      this.emit('messageUpdate', sessionId, resultMessageId, text);
      this.subagentTracker.onBackfillResult(toolCallId, text);
      console.log(
        '[OpenClawRuntime] incremental backfill from chat.history',
        `toolCallId=${toolCallId}`,
        `len=${text.length}`,
        `prevLen=${previousText.length}`,
      );
    }
  }

  private startTickWatchdog(): void {
    this.stopTickWatchdog();
    console.log('[TickWatchdog] started');
    this.tickWatchdogTimer = setInterval(() => {
      this.checkTickHealth();
    }, OpenClawRuntimeAdapter.TICK_WATCHDOG_INTERVAL_MS);
  }

  private stopTickWatchdog(): void {
    if (this.tickWatchdogTimer) {
      clearInterval(this.tickWatchdogTimer);
      this.tickWatchdogTimer = null;
    }
  }

  private checkTickHealth(): void {
    if (this.lastTickTimestamp <= 0) return;
    const elapsed = Date.now() - this.lastTickTimestamp;
    if (elapsed <= OpenClawRuntimeAdapter.TICK_TIMEOUT_MS) return;

    // 刀1：先验尸再拆线。tick 饿死最常见的原因是重工具/子任务风暴把引擎
    // 事件循环堵住了（进程活着、turn 还在跑），直接拆线是误杀。进程已死才
    // 无悬念；进程活着就消耗一次宽限（最多 2 次，tick 恢复即清零）。
    const gatewayPid = typeof this.engineManager?.getGatewayProcessPid === 'function'
      ? this.engineManager.getGatewayProcessPid()
      : null;
    if (
      !OpenClawRuntimeAdapter.TICK_WATCHDOG_GRACE_DISABLED
      && gatewayPid != null
      && this.tickWatchdogGraceUsed < OpenClawRuntimeAdapter.TICK_WATCHDOG_GRACE_MAX
    ) {
      this.tickWatchdogGraceUsed++;
      recordGatewayConnectionEvent('tick-watchdog-grace', {
        elapsedMs: elapsed,
        graceUsed: this.tickWatchdogGraceUsed,
        graceMax: OpenClawRuntimeAdapter.TICK_WATCHDOG_GRACE_MAX,
        gatewayPid,
        activeTurns: this.activeTurns.size,
      });
      console.warn(
        `[TickWatchdog] no tick for ${Math.round(elapsed / 1000)}s but gateway process (pid=${gatewayPid}) is alive — treating as busy, grace ${this.tickWatchdogGraceUsed}/${OpenClawRuntimeAdapter.TICK_WATCHDOG_GRACE_MAX}`,
      );
      return;
    }

    console.warn(`[TickWatchdog] no tick received for ${Math.round(elapsed / 1000)}s (threshold: ${OpenClawRuntimeAdapter.TICK_TIMEOUT_MS / 1000}s) — connection is likely dead, triggering reconnect`);
    recordGatewayConnectionEvent('tick-watchdog-timeout', {
      elapsedMs: elapsed,
      graceUsed: this.tickWatchdogGraceUsed,
      graceExhausted: this.tickWatchdogGraceUsed >= OpenClawRuntimeAdapter.TICK_WATCHDOG_GRACE_MAX,
      graceDisabled: OpenClawRuntimeAdapter.TICK_WATCHDOG_GRACE_DISABLED,
      gatewayPid,
    });
    this.cancelGatewayReconnect();
    this.stopGatewayClient();
    this.gatewayReconnectAttempt = 0;
    this.scheduleGatewayReconnect();
  }

  // ── 刀2：容忍式断连 ─────────────────────────────────────────────────────

  /**
   * Whether a WS close is eligible for tolerant handling: transient close code,
   * gateway process still alive, feature not disabled by env.
   */
  private canTolerateDisconnect(code: number): boolean {
    if (OpenClawRuntimeAdapter.TOLERANT_DISCONNECT_DISABLED) {
      console.log(
        '[TolerantDisconnect] close NOT tolerated — kill-switch LOBSTERAI_DISABLE_TOLERANT_DISCONNECT is set, using legacy destructive path',
      );
      return false;
    }
    if (!OpenClawRuntimeAdapter.TRANSIENT_CLOSE_CODES.has(code)) {
      console.log(
        `[TolerantDisconnect] close NOT tolerated — code=${code} is not in the transient set (${[...OpenClawRuntimeAdapter.TRANSIENT_CLOSE_CODES].join('/')}), using legacy destructive path`,
      );
      return false;
    }
    const gatewayPid = typeof this.engineManager?.getGatewayProcessPid === 'function'
      ? this.engineManager.getGatewayProcessPid()
      : null;
    if (gatewayPid == null) {
      console.log(
        `[TolerantDisconnect] close NOT tolerated — gateway process is gone (pid=null) for code=${code}, using legacy destructive path`,
      );
      return false;
    }
    return true;
  }

  /**
   * Enter tolerant mode: keep the engine client (its own infinite reconnect),
   * keep active turns alive, arm the fallback timer. The old destructive path
   * runs only if the window expires without a fresh handshake.
   */
  private enterTolerantDisconnect(code: number, reason: string): void {
    this.tolerantDisconnectStartedAt = Date.now();
    this.tolerantDisconnectCloseCode = code;
    const gatewayPid = typeof this.engineManager?.getGatewayProcessPid === 'function'
      ? this.engineManager.getGatewayProcessPid()
      : null;
    recordGatewayConnectionEvent('tolerant-close-enter', {
      code,
      reason,
      gatewayPid,
      activeTurns: this.activeTurns.size,
      windowMs: OpenClawRuntimeAdapter.TOLERANT_RECONNECT_WINDOW_MS,
    });
    console.warn(
      `[TolerantDisconnect] transient close (code=${code}) with gateway process alive — keeping ${this.activeTurns.size} active turn(s) and letting the engine client reconnect; fallback in ${OpenClawRuntimeAdapter.TOLERANT_RECONNECT_WINDOW_MS / 1000}s`,
    );
    this.clearTolerantFallbackTimer();
    // 关键：把 readiness 重新挂成 pending —— 否则 `ensureGatewayClientReady()`
    // 会 await 到断连前那份**早已 resolve** 的 promise，误判「已就绪」立即返回，
    // 紧接着的 sessions.patch 打到没 open 的 socket 上被 0ms 拒绝为
    // `gateway not connected`（手选模型时整轮 0 产出，2026-10-31 现场）。
    this.rearmGatewayReadyPromiseForTolerantWindow();
    this.tolerantFallbackTimer = setTimeout(() => {
      this.tolerantFallbackTimer = null;
      if (this.tolerantDisconnectStartedAt == null) return;
      // Window expired without a fresh handshake — fall back to the
      // destructive path with the last known close info.
      this.fallbackFromTolerantDisconnect();
    }, OpenClawRuntimeAdapter.TOLERANT_RECONNECT_WINDOW_MS);
  }

  /**
   * 容忍模式进入时把 `gatewayReadyPromise` 重新挂成 pending。
   *
   * 为什么非挂不可：断连前那份 promise 早已 resolve，而 `gatewayClient` 在容忍
   * 期间被刻意保留（不 stop、不置空）。两个条件叠在一起，`ensureGatewayClientReady`
   * 的 `!needsNewClient && this.gatewayReadyPromise` 分支就会 await 到那份**旧的已
   * resolved** promise，0ms 返回并打出「gateway client ready」—— 可 socket 根本没
   * open。随后 `sessions.patch` 被引擎客户端的 `!socket?.isOpen()` 同步拒绝成
   * `gateway not connected`；手选模型（source=SessionOverride）时该错误直接 throw，
   * 整轮 0 assistant 产出（2026-10-31 诊断包 bcbe9a26 实证）。
   *
   * 新 promise 的结局：重新握手（onHelloOk → recoverFromTolerantDisconnect）resolve；
   * 窗口耗尽（fallback）或被 stopGatewayClient 拆掉时 reject。
   */
  private rearmGatewayReadyPromiseForTolerantWindow(): void {
    // 窗口内再次断开（断一次又断一次）会走到这里。**仍然是同一份**就复用：
    // 等待者该等的是「最终握手成功」，不能因为中间又断一次就被提前放行或拒绝。
    // 判据用 promise 身份而不是「resolver 非空」—— createGatewayClient 换过一份
    // 新 promise 时（老的还在窗口里就重建了客户端），老 resolver 已成孤儿。
    if (this.tolerantReadyPromise && this.gatewayReadyPromise === this.tolerantReadyPromise) return;
    this.tolerantReadyResolve = null;
    this.tolerantReadyReject = null;
    const promise = new Promise<void>((resolve, reject) => {
      this.tolerantReadyResolve = resolve;
      this.tolerantReadyReject = reject;
    });
    promise.catch(() => {
      // 没人正等它时也会因为兜底/停止而 reject，抑制 unhandled rejection。
    });
    this.tolerantReadyPromise = promise;
    this.gatewayReadyPromise = promise;
  }

  /** 结算容忍窗口挂起的那份 readiness（resolve = 重连成功；否则 reject）。 */
  private settleTolerantReady(succeeded: boolean, error?: Error): void {
    const resolveFn = this.tolerantReadyResolve;
    const rejectFn = this.tolerantReadyReject;
    this.tolerantReadyResolve = null;
    this.tolerantReadyReject = null;
    this.tolerantReadyPromise = null;
    if (succeeded) {
      resolveFn?.();
      return;
    }
    rejectFn?.(error ?? new Error('OpenClaw gateway client disconnected before reconnecting.'));
  }

  /**
   * Recovered: a fresh handshake (onHelloOk) arrived within the window. Clear
   * tolerant state, then reconcile every active turn's recent events from
   * chat.history so the gap left by the disconnect is backfilled.
   */
  private recoverFromTolerantDisconnect(): void {
    if (this.tolerantDisconnectStartedAt == null) return;
    const startedAt = this.tolerantDisconnectStartedAt;
    this.clearTolerantFallbackTimer();
    this.tolerantDisconnectStartedAt = null;
    this.tolerantDisconnectCloseCode = null;
    // 重连握手已到，容忍期间挂起的等待者可以继续了（见 rearm…）。
    this.settleTolerantReady(true);
    recordGatewayConnectionEvent('tolerant-close-recovered', {
      recoveredAfterMs: Date.now() - startedAt,
      activeTurns: this.activeTurns.size,
      pendingChatSendReflush: this.pendingChatSendReflush.size,
    });
    console.log(
      `[TolerantDisconnect] recovered after ${Math.round((Date.now() - startedAt) / 1000)}s — backfilling ${this.activeTurns.size} active turn(s) from chat.history`,
    );
    // Backfill event gaps for each surviving turn (the reconcile helper is
    // already generation-safe and no-ops for closed turns).
    for (const sessionId of this.activeTurns.keys()) {
      void this.reconcileTurnFromHistoryAfterRecovery(sessionId);
    }
  }

  /**
   * Re-check a session's turn against chat.history after a tolerant-mode
   * recovery: events lost during the disconnect are picked up by the
   * incremental backfill the reconcile pass already performs.
   */
  private async reconcileTurnFromHistoryAfterRecovery(sessionId: string): Promise<void> {
    const turn = this.activeTurns.get(sessionId);
    if (!turn?.sessionKey) {
      console.log(
        `[TolerantDisconnect] skipping history reconciliation for session ${sessionId} — turn already closed`,
      );
      return;
    }
    try {
      await this.reconcileWithHistory(sessionId, turn.sessionKey, {});
      console.log(
        `[TolerantDisconnect] chat.history reconciliation completed for session ${sessionId}`,
      );
    } catch (error) {
      recordGatewayConnectionEvent('tolerant-reconcile-failed', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      console.warn(
        `[TolerantDisconnect] history reconciliation failed for session ${sessionId}:`,
        error,
      );
    }
  }

  /**
   * The fallback (destructive) path from tolerant mode: window expired with no
   * handshake. Behaves exactly like the legacy unexpected-disconnect handler.
   */
  private fallbackFromTolerantDisconnect(): void {
    if (this.tolerantDisconnectStartedAt == null) return;
    const startedAt = this.tolerantDisconnectStartedAt;
    const code = this.tolerantDisconnectCloseCode;
    this.clearTolerantFallbackTimer();
    this.tolerantDisconnectStartedAt = null;
    this.tolerantDisconnectCloseCode = null;
    const flushedChatSends = Array.from(this.pendingChatSendReflush.keys());
    this.pendingChatSendReflush.clear();
    recordGatewayConnectionEvent('tolerant-close-fallback', {
      code,
      waitedMs: Date.now() - startedAt,
      activeTurns: this.activeTurns.size,
      flushedChatSends,
    });
    console.warn(
      `[TolerantDisconnect] no handshake within ${OpenClawRuntimeAdapter.TOLERANT_RECONNECT_WINDOW_MS / 1000}s — falling back to destructive disconnect handling`,
    );
    // Reject all surviving turns with a clear message, mirror the legacy path.
    const error = new Error('OpenClaw gateway client disconnected (tolerant window expired)');
    const activeSessionIds = Array.from(this.activeTurns.keys());
    activeSessionIds.forEach((sessionId) => {
      console.warn(
        `[TolerantDisconnect] fallback: rejecting turn for session ${sessionId} (code=${code}, waited ${Math.round((Date.now() - startedAt) / 1000)}s)`,
      );
      this.store.updateSession(sessionId, { status: 'error' });
      this.emit('error', sessionId, error.message);
      this.cleanupSessionTurn(sessionId);
      this.rejectTurn(sessionId, error);
    });
    // 容忍期间被 rearm 的那份 readiness 在这里一并 reject：它的 resolver 不在
    // `gatewayReadyReject` 上（那份属于 createGatewayClient），漏了会让正在
    // await 的调用方一直悬挂到自己的超时。必须在 stopGatewayClient 之前结算——
    // 后者会顺手把 gatewayReadyPromise 置空、并用自己的错误消息兜一次。
    this.settleTolerantReady(false, error);
    this.stopGatewayClient();
    this.gatewayReadyPromise = Promise.reject(error);
    this.gatewayReadyPromise.catch(() => {
      // suppress unhandled rejection noise; auto-reconnect will re-establish
    });
    this.scheduleGatewayReconnect();
  }

  private clearTolerantFallbackTimer(): void {
    if (this.tolerantFallbackTimer) {
      clearTimeout(this.tolerantFallbackTimer);
      this.tolerantFallbackTimer = null;
    }
  }

  /**
   * 网关端口漂移后的立即重建（onConnectError 收到 ECONNREFUSED 且 url 已变时调用）。
   *
   * 为什么不等容忍窗口（60s）兜底：引擎客户端的内置重连只认**建客户端时的 url**，
   * 对已漂移的死端口重连到天亮也不会成；窗口是给「同端口抖动自愈」设计的，
   * 对被拒端口是纯空转（2026-11-11 登录慢 198–218s 的放大器）。
   *
   * 路径：容忍态则先走 fallback 的破坏性收尾（结算 turns、清定时器、停旧客户端），
   * 再立刻 attemptGatewayReconnect —— connectGatewayIfNeeded / needsNewClient 都已
   * 带 url 比对，会用新 url 重建客户端。不在容忍态时客户端由 needsNewClient 停。
   */
  private async rebuildGatewayClientAfterPortDrift(): Promise<void> {
    if (this.gatewayClientRebuildPending) {
      console.debug('[ChannelSync] port-drift rebuild already queued, skipping duplicate trigger');
      return;
    }
    this.gatewayClientRebuildPending = true;
    try {
      if (this.tolerantDisconnectStartedAt != null) {
        this.fallbackFromTolerantDisconnect();
      }
      // fallback 排的重连带退避；端口漂移是确定性事实，不值得等退避。
      this.cancelGatewayReconnect();
      this.gatewayReconnectAttempt = 0;
      await this.attemptGatewayReconnect();
      console.log('[ChannelSync] gateway client rebuilt after port drift');
    } catch (error) {
      console.warn('[ChannelSync] gateway client rebuild after port drift failed:', error);
      // 退回常规重连节奏兜底。
      this.scheduleGatewayReconnect();
    } finally {
      this.gatewayClientRebuildPending = false;
    }
  }

  /**
   * Whether the chat.send catch path should hold the turn for re-sending after
   * a tolerant-mode recovery instead of failing it immediately.
   */
  private shouldHoldChatSendForTolerantReflush(): boolean {
    return this.tolerantDisconnectStartedAt != null;
  }

  /**
   * Called when a chat.send in flight was flushed by the disconnect while in
   * tolerant mode. The turn stays alive; after the recovery handshake we check
   * chat.history: run exists → stream continues; run missing → re-send with
   * the same runId (server has no dedup, but history proved absence, so no
   * double-run); window expired → legacy error path already ran.
   */
  private holdChatSendForTolerantReflush(
    sessionId: string,
    chatSendParams: Record<string, unknown>,
  ): void {
    if (!this.pendingChatSendReflush.has(sessionId)) {
      this.pendingChatSendReflush.set(sessionId, chatSendParams);
      recordGatewayConnectionEvent('chat-send-reflush-held', {
        sessionId,
        runId: typeof chatSendParams.idempotencyKey === 'string' ? chatSendParams.idempotencyKey : null,
      });
      console.log(
        `[TolerantDisconnect] chat.send flushed mid-disconnect for session ${sessionId}; holding turn for re-send after reconnect`,
      );
    }
  }

  /**
   * After recovery, process any held chat.send: check chat.history for the
   * runId; if absent, re-send once with the same idempotencyKey.
   */
  private async replayHeldChatSends(): Promise<void> {
    const held = Array.from(this.pendingChatSendReflush.entries());
    this.pendingChatSendReflush.clear();
    if (held.length === 0) return;
    console.log(
      `[TolerantDisconnect] replaying ${held.length} held chat.send(s) after reconnect — each will be checked against chat.history before any re-send`,
    );
    for (const [sessionId, params] of held) {
      const turn = this.activeTurns.get(sessionId);
      if (!turn) {
        recordGatewayConnectionEvent('chat-send-reflush-drop', { sessionId, cause: 'turn-closed' });
        console.log(
          `[TolerantDisconnect] held chat.send for session ${sessionId} dropped — turn already closed`,
        );
        continue;
      }
      const runId = typeof params.idempotencyKey === 'string' ? params.idempotencyKey : '';
      if (!runId) {
        recordGatewayConnectionEvent('chat-send-reflush-drop', { sessionId, cause: 'missing-run-id' });
        console.warn(
          `[TolerantDisconnect] held chat.send for session ${sessionId} has no idempotencyKey — cannot prove run absence, dropping (turn will surface its own error)`,
        );
        continue;
      }
      let runKnown: boolean;
      try {
        runKnown = await this.chatHistoryContainsRun(sessionId, runId);
      } catch (error) {
        // History check failed — run state is UNKNOWN. The server has no runId
        // dedup, so re-sending here risks a duplicate run; a stalled turn is
        // recoverable (timeout watchdog) while a double run is not. Hold off.
        recordGatewayConnectionEvent('chat-send-reflush-history-unknown', {
          sessionId,
          runId,
          error: error instanceof Error ? error.message : String(error),
        });
        console.warn(
          `[TolerantDisconnect] chat.history check failed for session ${sessionId} (run ${runId}) — NOT re-sending to avoid a duplicate run; turn waits for its timeout watchdog`,
          error,
        );
        continue;
      }
      if (runKnown) {
        recordGatewayConnectionEvent('chat-send-reflush-continue', { sessionId, runId });
        console.log(
          `[TolerantDisconnect] run ${runId} already exists server-side after reconnect — continuing event stream for session ${sessionId}`,
        );
        continue;
      }
      const client = this.gatewayClient;
      if (!client) {
        recordGatewayConnectionEvent('chat-send-reflush-drop', { sessionId, runId, cause: 'no-client' });
        console.warn(
          `[TolerantDisconnect] gateway client gone before re-send for session ${sessionId} (run ${runId}) — dropping held chat.send`,
        );
        continue;
      }
      recordGatewayConnectionEvent('chat-send-reflush-resend', { sessionId, runId });
      console.log(
        `[TolerantDisconnect] run ${runId} missing after reconnect — re-sending chat.send for session ${sessionId} with the same runId`,
      );
      try {
        await client.request<Record<string, unknown>>(
          OpenClawGatewayMethod.ChatSend,
          params,
          { timeoutMs: 90_000 },
        );
      } catch (error) {
        recordGatewayConnectionEvent('chat-send-reflush-resend-failed', {
          sessionId,
          runId,
          error: error instanceof Error ? error.message : String(error),
        });
        console.warn(
          `[TolerantDisconnect] re-send failed for session ${sessionId} (run ${runId}):`,
          error,
        );
      }
    }
  }

  /**
   * Check chat.history for evidence that a run exists (any messages for it).
   * Throws on transport failure — callers must treat "unknown" differently
   * from "absent" (re-sending on unknown risks a duplicate run).
   */
  private async chatHistoryContainsRun(sessionId: string, runId: string): Promise<boolean> {
    const client = this.gatewayClient;
    if (!client) throw new Error('gateway client unavailable');
    const turn = this.activeTurns.get(sessionId);
    const sessionKey = turn?.sessionKey;
    if (!sessionKey) throw new Error(`turn missing sessionKey for session ${sessionId}`);
    const history = await client.request<{ messages?: Array<{ runId?: string }> }>(
      OpenClawGatewayMethod.ChatHistory,
      // 2026-11-16 修复：这里此前误发 `{ key: sessionKey }`，网关 schema 只认
      // `sessionKey`（必须属性）——每次对账都被 INVALID_REQUEST 拒回，被
      // replayHeldChatSends 当成「run 状态未知」按保守策略放弃重发。而 chat.send
      // 被断线吞掉的那轮消息其实从未送达引擎，防重复闸就此变成吞消息闸，
      // 轮次挂到 1 小时 agent 超时（客户现场 18m57s 截图即此形态）。
      // 同文件其余 11 处 chat.history 调用全部用 `sessionKey`，唯独此处笔误。
      { sessionKey, limit: 50 },
      { timeoutMs: 30_000 },
    );
    const found = (history?.messages ?? []).some((m) => m?.runId === runId);
    console.log(
      `[TolerantDisconnect] chat.history run check: session=${sessionId} run=${runId} found=${found} messages=${history?.messages?.length ?? 0}`,
    );
    return found;
  }

  /**
   * Called when the system resumes from sleep/suspend.
   * Resets the reconnect counter and triggers an immediate reconnect or health check.
   */
  onSystemResume(): void {
    if (this.gatewayReconnectSuppressed) {
      console.log('[GatewayReconnect] skipped system resume reconnect because gateway reconnect is suppressed');
      return;
    }
    console.log('[GatewayReconnect] system resumed from sleep');
    this.cancelGatewayReconnect();
    this.gatewayReconnectAttempt = 0;
    if (!this.gatewayClient) {
      void this.attemptGatewayReconnect();
    } else {
      this.checkTickHealth();
    }
  }

  /**
   * Schedule an automatic gateway WS reconnection attempt with exponential backoff.
   * Called from onClose when the connection drops unexpectedly after a successful handshake.
   */
  private scheduleGatewayReconnect(): void {
    if (this.gatewayReconnectSuppressed) {
      console.log('[GatewayReconnect] skipped reconnect scheduling because gateway reconnect is suppressed');
      return;
    }
    if (this.gatewayReconnectAttempt >= OpenClawRuntimeAdapter.GATEWAY_RECONNECT_MAX_ATTEMPTS) {
      console.error('[GatewayReconnect] max attempts reached (' + OpenClawRuntimeAdapter.GATEWAY_RECONNECT_MAX_ATTEMPTS + '), giving up. Restart the app to reconnect.');
      return;
    }

    const delays = OpenClawRuntimeAdapter.GATEWAY_RECONNECT_DELAYS;
    const delay = delays[Math.min(this.gatewayReconnectAttempt, delays.length - 1)];
    this.gatewayReconnectAttempt++;

    console.log(`[GatewayReconnect] scheduling reconnect attempt ${this.gatewayReconnectAttempt}/${OpenClawRuntimeAdapter.GATEWAY_RECONNECT_MAX_ATTEMPTS} in ${delay}ms`);

    this.gatewayReconnectTimer = setTimeout(() => {
      this.gatewayReconnectTimer = null;
      void this.attemptGatewayReconnect();
    }, delay);
  }

  private async attemptGatewayReconnect(): Promise<void> {
    if (this.gatewayReconnectSuppressed) {
      console.log('[GatewayReconnect] skipped reconnect attempt because gateway reconnect is suppressed');
      return;
    }
    console.log(`[GatewayReconnect] attempting reconnect (attempt ${this.gatewayReconnectAttempt})`);
    try {
      // connectGatewayIfNeeded checks if client already exists, so safe to call
      await this.connectGatewayIfNeeded();
      console.log('[GatewayReconnect] reconnected successfully');
      this.gatewayReconnectAttempt = 0; // reset counter on success
    } catch (error) {
      console.warn('[GatewayReconnect] reconnect failed:', error);
      this.scheduleGatewayReconnect(); // retry with next backoff
    }
  }

  private async loadGatewayClientCtor(clientEntryPath: string): Promise<GatewayClientCtor> {
    // Use require() with file path directly. TypeScript's CJS output downgrades
    // dynamic import() to require(), which doesn't support file:// URLs.
    const loaded = require(clientEntryPath) as Record<string, unknown>;
    const direct = loaded.GatewayClient;
    if (typeof direct === 'function') {
      return direct as GatewayClientCtor;
    }

    const exportedValues = Object.values(loaded);
    for (const candidate of exportedValues) {
      if (typeof candidate !== 'function') {
        continue;
      }
      const maybeCtor = candidate as {
        name?: string;
        prototype?: {
          start?: unknown;
          stop?: unknown;
          request?: unknown;
        };
      };
      if (maybeCtor.name === 'GatewayClient') {
        return candidate as GatewayClientCtor;
      }
      const proto = maybeCtor.prototype;
      if (proto
        && typeof proto.start === 'function'
        && typeof proto.stop === 'function'
        && typeof proto.request === 'function') {
        return candidate as GatewayClientCtor;
      }
    }

    const exportKeysPreview = Object.keys(loaded).slice(0, 20).join(', ');
    throw new Error(
      `Invalid OpenClaw gateway client module: ${clientEntryPath} (exports: ${exportKeysPreview || 'none'})`,
    );
  }

  private normalizeBtwSideResultPayload(payload: unknown): OpenClawBtwSideResultPayload | null {
    if (!isRecord(payload) || payload.kind !== 'btw') return null;
    const runId = typeof payload.runId === 'string' ? payload.runId.trim() : '';
    const sessionKey = typeof payload.sessionKey === 'string' ? payload.sessionKey.trim() : '';
    const agentId = typeof payload.agentId === 'string' ? payload.agentId.trim() : undefined;
    const question = typeof payload.question === 'string'
      ? normalizeCoworkBtwQuestion(payload.question)
      : '';
    const text = typeof payload.text === 'string'
      ? truncateBtwResultText(payload.text)
      : '';
    const ts = typeof payload.ts === 'number' && Number.isFinite(payload.ts) ? payload.ts : NaN;
    if (
      !runId
      || !sessionKey
      || !question
      || runId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
      || sessionKey.length > OPENCLAW_BTW_SESSION_KEY_MAX_CHARS
      || (agentId?.length ?? 0) > COWORK_BTW_IDENTIFIER_MAX_CHARS
      || /[\r\n]/.test(question)
      || !Number.isFinite(ts)
    ) {
      return null;
    }
    return {
      kind: 'btw',
      runId,
      sessionKey,
      ...(agentId ? { agentId } : {}),
      question,
      text,
      ...(payload.isError === true ? { isError: true } : {}),
      ts,
      ...(typeof payload.seq === 'number' && Number.isFinite(payload.seq)
        ? { seq: payload.seq }
        : {}),
    };
  }

  private handleBtwSideResult(payload: unknown): void {
    const result = this.normalizeBtwSideResultPayload(payload);
    if (!result) {
      const rawRunId = isRecord(payload) && typeof payload.runId === 'string'
        ? payload.runId.trim()
        : '';
      const malformedRunId = rawRunId.length <= COWORK_BTW_IDENTIFIER_MAX_CHARS
        ? rawRunId
        : '';
      const pending = malformedRunId ? this.pendingBtwRuns.get(malformedRunId) : undefined;
      if (pending) {
        this.failPendingBtwRun(
          pending,
          t('coworkBtwInvalidResult'),
          'malformed side result',
        );
      }
      console.warn('[CoworkBtw] dropped malformed chat.side_result payload.');
      return;
    }

    const pending = this.pendingBtwRuns.get(result.runId);
    if (!pending) {
      if (this.isTerminalBtwRunId(result.runId)) {
        console.debug(
          '[CoworkBtw] ignored duplicate terminal side result.',
          `Run ${result.runId}.`,
        );
        return;
      }
      console.warn(
        '[CoworkBtw] dropped side result without a pending request.',
        `Run ${result.runId}.`,
        `OpenClaw key ${result.sessionKey}.`,
      );
      return;
    }

    const mappedSessionId = this.resolveSessionIdBySessionKey(result.sessionKey);
    if (
      result.sessionKey !== pending.sessionKey
      || (result.agentId && result.agentId !== pending.agentId)
      || (mappedSessionId && mappedSessionId !== pending.sessionId)
    ) {
      console.warn(
        '[CoworkBtw] dropped side result because session or agent routing did not match.',
        `Run ${result.runId}.`,
        `Expected session ${pending.sessionId}.`,
        `Mapped session ${mappedSessionId ?? 'none'}.`,
      );
      return;
    }
    if (result.question !== pending.question) {
      console.debug(
        '[CoworkBtw] accepted side result with a runtime-normalized question.',
        `Run ${result.runId}.`,
        `Submitted chars ${pending.question.length}.`,
        `Returned chars ${result.question.length}.`,
      );
    }

    if (!this.addPendingBtwRunAlias(pending, result.runId)) {
      return;
    }
    console.log(
      '[CoworkBtw] received side result.',
      `Session ${pending.sessionId}.`,
      `Run ${result.runId}.`,
      `Answer chars ${result.text.length}.`,
      `Error ${result.isError ? 'yes' : 'no'}.`,
    );
    if (result.isError && pending.stopRequested) {
      this.stopPendingBtwRun(pending, 'gateway returned an error after stop');
      return;
    }
    if (result.isError) {
      this.finishPendingBtwRun(pending, {
        error: result.text.trim() || t('coworkBtwFailed'),
      });
      return;
    }
    this.finishPendingBtwRun(pending, { answer: result.text });
  }

  private handleBtwChatEvent(payload: unknown): boolean {
    if (!isRecord(payload)) return false;
    const runId = typeof payload.runId === 'string' ? payload.runId.trim() : '';
    if (!runId) return false;
    const pending = this.pendingBtwRuns.get(runId);
    if (!pending && !this.isTerminalBtwRunId(runId)) {
      return false;
    }

    const state = typeof payload.state === 'string' ? payload.state : '';
    if (pending && (state === 'aborted' || state === 'error')) {
      if (pending.stopRequested) {
        this.stopPendingBtwRun(pending, `chat ${state}`);
      } else {
        const error = typeof payload.errorMessage === 'string' && payload.errorMessage.trim()
          ? payload.errorMessage.trim()
          : t('coworkBtwFailed');
        this.failPendingBtwRun(pending, error, `chat ${state}`);
      }
    }
    console.debug(
      '[CoworkBtw] suppressed chat event for side-question run.',
      `Run ${runId}.`,
      `State ${state || 'unknown'}.`,
    );
    return true;
  }

  private isBtwAgentEvent(payload: unknown): boolean {
    if (!isRecord(payload)) return false;
    const runId = typeof payload.runId === 'string' ? payload.runId.trim() : '';
    return Boolean(
      runId
      && (this.pendingBtwRuns.has(runId) || this.isTerminalBtwRunId(runId)),
    );
  }

  private parseNativeQuestion(payload: unknown): PendingNativeQuestion | null {
    if (!isRecord(payload)) return null;

    const requestId = typeof payload.id === 'string' ? payload.id.trim() : '';
    const sessionKey = typeof payload.sessionKey === 'string' ? payload.sessionKey.trim() : '';
    const runId = typeof payload.runId === 'string' ? payload.runId.trim() : '';
    const rawQuestions = Array.isArray(payload.questions) ? payload.questions : [];
    if (!requestId || rawQuestions.length === 0) return null;

    const questions = rawQuestions.flatMap((rawQuestion): NativeQuestionItem[] => {
      if (!isRecord(rawQuestion)) return [];
      const questionIdRaw = typeof rawQuestion.questionId === 'string'
        ? rawQuestion.questionId
        : typeof rawQuestion.id === 'string'
          ? rawQuestion.id
          : '';
      const questionId = questionIdRaw.trim();
      const question = typeof rawQuestion.question === 'string' ? rawQuestion.question.trim() : '';
      if (!questionId || !question) return [];

      const options = Array.isArray(rawQuestion.options)
        ? rawQuestion.options.flatMap((rawOption): NativeQuestionItem['options'] => {
            if (!isRecord(rawOption) || typeof rawOption.label !== 'string') return [];
            const label = rawOption.label.trim();
            if (!label) return [];
            return [{
              label,
              ...(typeof rawOption.description === 'string' && rawOption.description.trim()
                ? { description: rawOption.description.trim() }
                : {}),
            }];
          })
        : [];

      return [{
        questionId,
        question,
        options,
        ...(typeof rawQuestion.header === 'string' && rawQuestion.header.trim()
          ? { header: rawQuestion.header.trim() }
          : {}),
        ...(rawQuestion.multiSelect === true ? { multiSelect: true } : {}),
        ...(typeof rawQuestion.isOther === 'boolean' ? { isOther: rawQuestion.isOther } : {}),
        ...(rawQuestion.isSecret === true ? { isSecret: true } : {}),
        ...(isRecord(rawQuestion.secretStore) && typeof rawQuestion.secretStore.name === 'string'
          ? {
              secretStore: {
                name: rawQuestion.secretStore.name,
                ...(Array.isArray(rawQuestion.secretStore.allowedHosts)
                  ? {
                      allowedHosts: rawQuestion.secretStore.allowedHosts.filter(
                        (host): host is string => typeof host === 'string' && Boolean(host.trim()),
                      ),
                    }
                  : {}),
                ...(typeof rawQuestion.secretStore.reason === 'string'
                  && rawQuestion.secretStore.reason.trim()
                  ? { reason: rawQuestion.secretStore.reason.trim() }
                  : {}),
              },
            }
          : {}),
      }];
    });
    if (questions.length === 0) return null;

    const sessionId = (runId ? this.sessionIdByRunId.get(runId) : undefined)
      ?? (sessionKey ? this.resolveApprovalSessionId(sessionKey) : undefined);
    if (!sessionId) {
      console.warn('[OpenClawRuntime] ignored native question without a mapped session:', requestId);
      return null;
    }

    return { requestId, sessionId, questions };
  }

  private handleNativeQuestionRequested(payload: unknown): void {
    const pending = this.parseNativeQuestion(payload);
    if (!pending) return;

    this.pendingNativeQuestions.set(pending.requestId, pending);
    this.emit('permissionRequest', pending.sessionId, {
      requestId: pending.requestId,
      toolName: ASK_USER_QUESTION_TOOL_NAME,
      toolInput: {
        questions: pending.questions.map(question => ({
          id: question.questionId,
          question: question.question,
          options: question.options,
          ...(question.header ? { header: question.header } : {}),
          ...(question.multiSelect ? { multiSelect: true } : {}),
          ...(typeof question.isOther === 'boolean' ? { isOther: question.isOther } : {}),
          ...(question.isSecret ? { isSecret: true } : {}),
          ...(question.secretStore ? { secretStore: question.secretStore } : {}),
        })),
      },
    });
  }

  private handleNativeQuestionResolved(payload: unknown): void {
    if (!isRecord(payload) || typeof payload.id !== 'string') return;
    const requestId = payload.id.trim();
    const pending = this.pendingNativeQuestions.get(requestId);
    if (!requestId || !pending) return;

    this.pendingNativeQuestions.delete(requestId);
    this.emit('permissionResolved', pending.sessionId, requestId);
  }

  private async resolveNativeQuestion(
    pending: PendingNativeQuestion,
    result: PermissionResult,
  ): Promise<void> {
    const client = this.gatewayClient;
    if (!client) {
      throw new Error('OpenClaw gateway is not connected.');
    }

    let params: Record<string, unknown>;
    if (result.behavior === 'allow') {
      const rawAnswers = isRecord(result.updatedInput)
        && isRecord(result.updatedInput.answers)
        ? result.updatedInput.answers
        : {};
      const answers: Record<string, string[]> = {};
      for (const question of pending.questions) {
        const rawValue = rawAnswers[question.questionId];
        const values = Array.isArray(rawValue)
          ? rawValue.filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
          : typeof rawValue === 'string'
            ? question.isSecret
              ? (rawValue.trim() ? [rawValue] : [])
              : rawValue.split('|||').map(value => value.trim()).filter(Boolean)
            : [];
        if (values.length === 0) {
          throw new Error(`Question ${question.questionId} requires an answer.`);
        }
        answers[question.questionId] = values;
      }
      const secretStoreAllowedHosts = isRecord(result.updatedInput)
        && Array.isArray(result.updatedInput.secretStoreAllowedHosts)
        ? result.updatedInput.secretStoreAllowedHosts.filter(
            (host): host is string => typeof host === 'string' && Boolean(host.trim()),
          )
        : undefined;
      params = {
        id: pending.requestId,
        answers: { answers },
        ...(secretStoreAllowedHosts ? { secretStoreAllowedHosts } : {}),
      };
    } else {
      params = { id: pending.requestId, cancel: true };
    }

    try {
      await client.request(OpenClawGatewayMethod.QuestionResolve, params);
    } catch (error) {
      // 引擎侧这道提问已经不在了：超时（expired）、被别处取消（cancelled），或引擎
      // 重启后 manager 换了新记录。此时卡片上任何回执都送不出去，而渲染层只有在
      // 收到成功回执时才会把卡片撤下 —— 于是卡片永久挂在输入框上，用户看到的是
      // 「关不掉」。按「已结算」处理：清掉本地挂起、通知界面收卡片。
      // 网络类失败不在此列（网关掉线等），照旧抛出去，卡片留着让用户重试。
      const message = error instanceof Error ? error.message : String(error ?? '');
      const code = isRecord(error) && typeof error.code === 'string' ? error.code : '';
      const alreadySettled = /was not found|is already (answered|cancelled|expired)|QUESTION_NOT_FOUND|ALREADY_TERMINAL/i
        .test(`${code} ${message}`);
      if (!alreadySettled) {
        throw error;
      }
      console.warn(
        '[OpenClawRuntime] native question was already settled engine-side; dropping the local card.',
        `Request ${pending.requestId}.`,
        `Reason ${message || code}.`,
      );
    }
    this.handleNativeQuestionResolved({ id: pending.requestId });
  }

  /**
   * 模型把 `ask_user` 写成正文文本时，把那几个问题接回来当卡片弹。
   *
   * 现场见 extractAskUserCallFromAssistantText 的注释。只在 chat.final 这一条路上调，
   * 一轮一次；requestId 由 assistantMessageId 派生，同一轮重复进入不会弹两张卡片。
   *
   * 正文那一段**照旧会被剥掉**（resolveAssistantSegmentText 收口），这里只是顺手把
   * 内容捞出来给渲染层用 —— 剥与捞互不影响。
   */
  private recoverAskUserCallFromAssistantText(
    sessionId: string,
    turn: ActiveTurn,
    rawText: string,
  ): void {
    const questions = extractAskUserCallFromAssistantText(rawText);
    if (!questions) return;
    const messageKey = turn.assistantMessageId ?? `started-${turn.startedAtMs}`;
    const requestId = `recovered-ask-user:${sessionId}:${messageKey}`;
    if (this.recoveredAskUserCalls.has(requestId)) return;

    this.recoveredAskUserCalls.set(requestId, { requestId, sessionId, questions });
    console.warn(
      '[OpenClawRuntime] recovered an ask_user call that the model emitted as plain text; surfacing it as a question card.',
      `sessionId=${sessionId}`,
      `questions=${questions.length}`,
    );
    this.emit('permissionRequest', sessionId, {
      requestId,
      toolName: ASK_USER_QUESTION_TOOL_NAME,
      toolInput: { questions },
    });
  }

  /**
   * 恢复出来的提问收到回执了。
   *
   * 引擎那侧没有待答记录（它没把这段当工具调用），所以答案**回不到工具里** ——
   * 拼成一段用户消息接着往下跑，上下文才不会断在「我需要确认几个关键点：」后面。
   *
   * 用户关掉卡片（deny）时什么都不做：这一轮本来就结束了，没有非补不可的东西。
   */
  private resolveRecoveredAskUserCall(
    pending: RecoveredAskUserCall,
    result: PermissionResult,
  ): void {
    this.recoveredAskUserCalls.delete(pending.requestId);
    this.emit('permissionResolved', pending.sessionId, pending.requestId);
    if (result.behavior !== 'allow') return;

    const rawAnswers = isRecord(result.updatedInput) && isRecord(result.updatedInput.answers)
      ? result.updatedInput.answers
      : {};
    const lines: string[] = [];
    for (const question of pending.questions) {
      // 与渲染层取答案的键**逐字**一致：CoworkQuestionWizard 的
      // `getAnswerKey = question.id ?? question.question`。刻意不对 id 做「非空才用」
      // 的收窄 —— id 是空串时渲染层会拿空串当 key，两边判据一旦不同，用户明明答了、
      // 续轮的正文里却没有这一条。
      const answerKey = typeof question.id === 'string'
        ? question.id
        : (typeof question.question === 'string' ? question.question : '');
      const answer = answerKey ? readRecoveredAskUserAnswer(rawAnswers[answerKey]) : '';
      if (!answer) continue;
      const title = typeof question.question === 'string' && question.question.trim()
        ? question.question.trim()
        : answerKey;
      lines.push(`- ${title} → ${answer}`);
    }
    if (lines.length === 0) return;

    this.startRecoveredAskUserContinuation(
      pending.sessionId,
      `（回答你刚才的提问）\n${lines.join('\n')}`,
    );
  }

  /**
   * 续轮起跑，**不等它跑完**。
   *
   * 回执这条链一路都是 await 的（coworkEngineRouter → main.ts 的
   * `cowork:permission:respond` → respondToPermission → 这里），而 continueSession
   * 末了要 `await completionPromise` —— 也就是**等到整轮结束**才 resolve（见 runTurn
   * 倒数第二行）。在这里 await 的话，IPC 会一直挂到新一轮跑完（几十秒到几分钟），
   * 而渲染层是在拿到 success 回执时才 `dequeuePendingPermission` 撤卡片的
   * （services/cowork.ts），卡片就白挂在输入框上 —— 正是「回答完了卡片不消失」。
   *
   * 引擎原生的提问不带这个问题：resolveNativeQuestion 只发一条 QuestionResolve RPC，
   * 续轮由引擎自己负责，所以它 await 得起。这条恢复出来的提问引擎侧没有待答记录，
   * 续轮只能 app 侧发，也就只能发后即忘。
   *
   * 唯一会撞的时序缝隙：上一轮的 chat.final 收尾与 activeTurns 清空之间用户就点了提交，
   * 起跑会抛 `Session … is still running`。隔一拍补一次就够（那时上一轮必然已经收尾）；
   * 再失败只记账 —— 用户重新发一条消息也能接上。
   */
  private startRecoveredAskUserContinuation(
    sessionId: string,
    prompt: string,
    attempt = 0,
  ): void {
    void this.continueSession(sessionId, prompt).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error ?? '');
      if (attempt < 1 && /still running/i.test(message)) {
        setTimeout(() => {
          this.startRecoveredAskUserContinuation(sessionId, prompt, attempt + 1);
        }, RECOVERED_ASK_USER_CONTINUE_RETRY_MS);
        return;
      }
      console.warn(
        '[OpenClawRuntime] failed to continue the session with recovered ask_user answers:',
        error,
      );
    });
  }

  private async syncPendingNativeQuestions(client: GatewayClientLike): Promise<void> {
    const localRequestIdsAtStart = new Set(this.pendingNativeQuestions.keys());
    try {
      const result = await client.request<{ questions?: unknown[] }>(
        OpenClawGatewayMethod.QuestionList,
        {},
        { timeoutMs: 5_000 },
      );
      const remotePendingRequestIds = new Set<string>();
      for (const question of result.questions ?? []) {
        if (isRecord(question) && question.status === 'pending') {
          if (typeof question.id === 'string' && question.id.trim()) {
            remotePendingRequestIds.add(question.id.trim());
          }
          this.handleNativeQuestionRequested(question);
        }
      }
      for (const requestId of localRequestIdsAtStart) {
        if (!remotePendingRequestIds.has(requestId)) {
          this.handleNativeQuestionResolved({ id: requestId });
        }
      }
    } catch (error) {
      console.debug('[OpenClawRuntime] native question recovery is unavailable:', error);
    }
  }

  /**
   * [C1a/P-32] cron 事件缺口后的对账：拉 cron.list 全量比对本地投影。
   * 丢帧后的状态变更（finished/error/delivered）靠这次对账补齐，
   * 不再依赖 3660s age-out 假错误兜底。
   */
  private async reconcileCronAfterGap(): Promise<void> {
    const client = this.gatewayClient;
    if (!client) return;
    try {
      const result = await client.request<{ jobs?: unknown[] }>('cron.list', {
        includeDisabled: true,
        limit: 200,
      });
      const jobs = Array.isArray(result?.jobs) ? result.jobs : [];
      if (jobs.length === 0) return;
      console.log(
        '[OpenClawRuntime] cron gap reconciliation: fetched',
        jobs.length,
        'jobs for state diff',
      );
      // 触发 CronJobService 的 pollOnce 做全量对账（复用既有基础设施）
      this.options.onGatewayClientReady?.();
    } catch (error) {
      console.warn('[OpenClawRuntime] cron gap reconciliation failed:', error);
    }
  }

  private handleGatewayEvent(event: GatewayEventFrame): void {
    // Any event from the gateway proves the connection is alive.
    // Previously only 'tick' updated this timestamp, but during heavy exec
    // streaming the gateway's tick timer gets starved by I/O while other
    // events (agent, tool updates) keep flowing — causing false-positive
    // disconnect from the TickWatchdog.
    this.lastTickTimestamp = Date.now();
    // 刀1：事件恢复 = 引擎不忙了，清空验尸宽限计数，下一轮饿死重新计 2 次。
    this.tickWatchdogGraceUsed = 0;

    if (event.event === 'tick') {
      return;
    }

    if (event.event === OpenClawGatewayEvent.SessionsChanged) {
      try {
        this.handleChannelSessionLifecycleEvent(event.payload);
        this.scheduleChannelSessionReconciliation();
      } catch (error) {
        // Channel parsing and mapping may touch plugin-provided identifiers and
        // local persistence. Keep a malformed event isolated from the gateway
        // client's event loop; polling remains the fallback.
        console.warn('[ChannelSync] failed to process gateway session lifecycle event:', error);
      }
      return;
    }

    if (event.event === OpenClawGatewayEvent.ChatSideResult) {
      this.handleBtwSideResult(event.payload);
      return;
    }

    if (event.event === OpenClawGatewayEvent.QuestionRequested) {
      this.handleNativeQuestionRequested(event.payload);
      return;
    }

    if (event.event === OpenClawGatewayEvent.QuestionResolved) {
      this.handleNativeQuestionResolved(event.payload);
      return;
    }

    if (event.event === 'chat') {
      if (this.handleBtwChatEvent(event.payload)) {
        return;
      }
      this.handleChatEvent(event.payload, event.seq);
      return;
    }

    if (event.event === 'agent') {
      if (this.isBtwAgentEvent(event.payload)) {
        return;
      }
      const diagnostic = summarizeAgentEventForThinkingDiagnostics(event.payload, event.seq);
      if (diagnostic) {
        logThinkingDiagnostic(diagnostic);
      }
      this.handleAgentEvent(event.payload, event.seq);
      return;
    }

    if (event.event === 'exec.approval.requested') {
      this.approvalController.handleExecApprovalRequested(event.payload);
      return;
    }

    if (event.event === 'exec.approval.resolved') {
      this.approvalController.handleExecApprovalResolved(event.payload);
      return;
    }

    if (event.event === 'plugin.approval.requested') {
      this.approvalController.handlePluginApprovalRequested(event.payload);
      return;
    }

    if (event.event === 'plugin.approval.resolved') {
      this.approvalController.handlePluginApprovalResolved(event.payload);
    }

    if (event.event === 'cron') {
      console.debug('[OpenClawRuntime] received cron event:', JSON.stringify(event));
      this.rememberSystemOwnedCronJob(event.payload);
      this.markCronSessionRunning(event.payload);
      this.markCronSessionFinished(event.payload);
      this.scheduleImConversationSyncAfterCronDelivery(event.payload);
      this.scheduleCronSessionSyncAfterFinish(event.payload);
      // 摘归属钉必须排在最后：markCronSessionFinished（收口结算）与
      // scheduleCronSessionSyncAfterFinish（收尾 history sync 的会话解析）都要
      // 先按钉子找到 run 起飞的会话，读完才能摘（见 forgetCronRunOwnerOnFinished）。
      this.forgetCronRunOwnerOnFinished(event.payload);
      this.notifySkillHistoryScanFinished(event.payload);
    }
  }

  /**
   * 【2026-10-31】引擎 cron 的技能历史扫描跑完 → 广播给渲染层，让工坊列表强制校准。
   *
   * 背景（2026-10-31 17:27~17:31 真机现场）：引擎侧周期扫描产出新提案后，客户端**没有
   * 任何刷新路径**——`skills.proposals.list` 只有「进页挂载 / 写操作后 / 引擎 ready 预热」
   * 三个时机，工坊页开着也停在旧快照上（用户在页面上等了 4 分钟，成语提案 17:30:39 就
   * 落库了，界面纹丝不动，网关日志里 17:27 之后零 list 请求）。
   *
   * 事件就在手边：本文件上面那个 cron 分支本来就在收引擎推的
   * `action=finished & declarationKey=skill-history-scan:<agentId>`，这里只是把它转出去。
   * 渲染层收到后各自决定怎么刷（WorkshopView 挂载时 loadList，App 常驻 prefetch 预热缓存）。
   *
   * 注意判据用 `startsWith('skill-history-scan')` 而不是全等：declarationKey 是
   * `skill-history-scan:<agentId>`，多 agent 配置下每个空间一份，全等会把其他空间的
   * 扫描漏掉。payload 不带扫描结果（审了几个/出了几条提案），渲染层拿到事件自己拉
   * 列表即可——引擎热着时 list 只有 ~50ms。
   */
  private notifySkillHistoryScanFinished(payload: unknown): void {
    if (!isRecord(payload) || payload.action !== 'finished') return;
    const job = isRecord(payload.job) ? payload.job : null;
    const declarationKey = typeof job?.declarationKey === 'string' ? job.declarationKey : '';
    if (!declarationKey.startsWith('skill-history-scan')) return;
    const agentId = typeof job?.agentId === 'string' ? job.agentId.trim() : '';
    const scanPayload = agentId ? { agentId } : {};
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(SkillWorkshopIpcChannel.HistoryScanFinished, scanPayload);
      }
    }
  }

  private handleChannelSessionLifecycleEvent(payload: unknown): void {
    if (!this.channelSessionSync || !isRecord(payload)) return;

    const sessionKey = typeof payload.sessionKey === 'string' ? payload.sessionKey.trim() : '';
    const phase = normalizeAgentLifecyclePhase(payload.phase);
    if (
      !sessionKey
      || !parseChannelSessionKey(sessionKey)
      || !this.channelSessionSync.isCurrentBindingKey(sessionKey)
      || (
        phase !== AgentLifecyclePhase.Start
        && phase !== AgentLifecyclePhase.End
        && phase !== AgentLifecyclePhase.Error
      )
    ) {
      return;
    }

    // A deleted conversation may only be re-created by a genuine new IM run,
    // never by a delayed terminal event from the run that was deleted.
    const deletedChannelKey = this.getDeletedChannelKey(sessionKey);
    if (this.deletedChannelKeys.has(deletedChannelKey) && phase !== AgentLifecyclePhase.Start) {
      return;
    }

    const runId = typeof payload.runId === 'string' ? payload.runId.trim() : '';
    const trackedRun = this.getFreshChannelLifecycleRun(sessionKey);
    if (
      phase !== AgentLifecyclePhase.Start
      && trackedRun?.runId
      && runId
      && trackedRun.runId !== runId
    ) {
      console.debug('[ChannelSync] ignored stale IM lifecycle terminal event for a superseded run.');
      return;
    }

    const sessionId = this.resolveSessionIdBySessionKey(sessionKey)
      ?? this.channelSessionSync.resolveOrCreateSession(sessionKey);
    if (!sessionId) return;

    const activeTurn = this.activeTurns.get(sessionId);
    if (
      phase !== AgentLifecyclePhase.Start
      && activeTurn
      && runId
      && activeTurn.runId !== runId
      && !activeTurn.knownRunIds.has(runId)
    ) {
      console.debug('[ChannelSync] ignored IM lifecycle terminal event for a non-current local turn.');
      return;
    }

    if (phase === AgentLifecyclePhase.Start) {
      if (!this.isSessionInStopCooldown(sessionId)) {
        this.configRestartImWorkloads.start(sessionKey, sessionId, runId);
      }
      this.channelLifecycleRunBySessionKey.set(sessionKey, {
        runId,
        observedAtMs: Date.now(),
      });
      if (activeTurn && runId) {
        activeTurn.knownRunIds.add(runId);
        this.sessionIdByRunId.set(runId, sessionId);
      }
      if (this.deletedChannelKeys.delete(deletedChannelKey)) {
        this.fullySyncedSessions.add(sessionId);
        this.reCreatedChannelSessionIds.add(sessionId);
      }
    } else {
      this.configRestartImWorkloads.end(sessionKey, runId);
      this.channelLifecycleRunBySessionKey.delete(sessionKey);
    }

    this.rememberSessionKey(sessionId, sessionKey);
    // lifecycle 到达说明该渠道会话正在跑 run —— 立刻补订阅，不等下一轮轮询。
    this.ensureChannelMessageSubscription(sessionKey);
    const isNewlyKnownSession = !this.knownChannelSessionIds.has(sessionId);
    // Leave discovery ownership to pollChannelSessions. Marking the session as
    // known here would prevent that poll from scheduling its initial full
    // history sync for a conversation first seen through this lifecycle event.

    const session = this.store.getSession(sessionId);
    if (!session) return;
    const rawStatus = typeof payload.status === 'string' ? payload.status.trim().toLowerCase() : '';
    const nextStatus: CoworkSessionStatus = phase === AgentLifecyclePhase.Start
      ? 'running'
      : phase === AgentLifecyclePhase.Error
        ? 'error'
        : resolveChannelSessionNextStatus({
          hasActiveRun: false,
          rawStatus,
          currentStatus: session.status,
        }) ?? 'completed';

    // lifecycle Start = IM 入站的用户轮起跑（完整案例见 userTurnStartedAtMs
    // 字段注释）。这里也登记一份启动时间，轮询的 cron 归属分支就能在这一轮
    // activeTurns 尚未登记时认出「这是用户轮，不是丢了终态的 cron run」。
    if (nextStatus === 'running') {
      this.userTurnStartedAtMs.set(sessionId, Date.now());
    }
    // 终态事件没资格把已结算的 error 翻成 completed（与 syncChannelSessionRunStatus
    // 的轮询闸同一条纪律，2026-11-06 钉钉私聊现场 b5cf3031 定案）。
    //
    // 那一处的翻转来自 10s 轮询拿的会话行；这一处的翻转来自 `sessions.changed` 的
    // End 事件里的 `payload.status` —— 两者都可能带「上一轮」的终态：End 只说明
    // **某个** run 结束了，payload.status 是引擎给这个 key 落的状态，而本地刚由
    // chat.error / cron 失败结算写下的 error 是事件路径的权威结算。
    //
    // 现场形状：IM 入站轮失败 → 本地置 error、错误条亮起 → 随后一个 `phase=end,
    // status=done` 到达 → 这里算出 completed → 侧边栏那一行从红色告警退回钉钉/微信
    // 平台图标，用户看不出这一轮报过错（这正是用户报的「私聊左侧不显示报错图标」）。
    //
    // 不去动 nextStatus 的计算：`phase=error` 照旧结算 error，真正成功的 run 走
    // Start(running) → End(completed)，那时 currentStatus 是 running 而不是 error，
    // 不受这条闸影响；error 状态只允许由新的 Start、或下一次明确的失败/成功事件翻案。
    if (session.status === 'error' && nextStatus === 'completed') {
      console.debug(
        '[ChannelSync] kept the settled error status — the lifecycle end does not clear it.',
        `Session ${sessionId}.`,
        `Phase ${phase}.`,
        `Raw status ${rawStatus || 'none'}.`,
      );
    } else if (session.status !== nextStatus) {
      const previousStatus = session.status;
      this.store.updateSession(sessionId, { status: nextStatus });
      this.emitSessionStatus(sessionId, nextStatus);
      console.debug(
        '[ChannelSync] synced IM session lifecycle status.',
        `Session ${sessionId}.`,
        `Status ${previousStatus} -> ${nextStatus}.`,
        `Phase ${phase}.`,
      );
    }
    if (isNewlyKnownSession) {
      this.notifySessionsChanged(sessionId);
    }
    // 这里原本还有一次渠道会话埋点上报（reportChannelPromptSubmit）。该埋点连同
    // 它依赖的 PromptAnalyticsConversationState 一起被删除，调用点此前漏删，
    // 导致 tsc 报 TS2339 挡住整个 compile:electron。整块一并去掉。
    // 渠道会话在 app 侧没有实时流：引擎把该 run 的事件发给 connector 自己，不向本地
    // 客户端广播，所以助手的回复只能靠历史同步补。此前唯一的补偿是每
    // CHANNEL_POLL_INTERVAL_MS 一轮的轮询，turn 一结束就得等下一轮才可能上屏。
    // 这里在 lifecycle 收尾时立刻补一次，把「整轮跑完才一次性冒出」的窗口压到最短。
    if (phase === AgentLifecyclePhase.End || phase === AgentLifecyclePhase.Error) {
      this.syncChannelAfterTurn(sessionId, sessionKey);
    }
  }

  /**
   * Surfaces a cron run as 执行中 the moment the gateway reports it started.
   *
   * Cron runs are invisible to the real-time `sessions.changed` path — their
   * session keys are cron keys, not IM channel keys — so the sidebar used to
   * learn about a run only from the 10s polling fallback, and on a job's first
   * run it also had to wait for session creation plus a warm delivery cache.
   * The gateway broadcasts a `cron` event with `action: "started"` at run
   * admission, which is the earliest reliable signal; this turns it into the
   * local running state right away and leaves polling as the recovery path.
   */
  /**
   * Remember a gateway-owned job so no other path (agent events, polling) can
   * create a local "[定时]" session for it either — those paths only see the
   * session key, not the job payload the judgement needs.
   */
  private rememberSystemOwnedCronJob(payload: unknown): void {
    if (!isRecord(payload) || !isSystemOwnedCronJob(payload)) return;
    const job = isRecord(payload.job) ? payload.job : null;
    const jobId = typeof payload.jobId === 'string' && payload.jobId.trim()
      ? payload.jobId.trim()
      : typeof job?.id === 'string'
        ? job.id.trim()
        : '';
    if (jobId) this.systemOwnedCronJobIds.add(jobId);
  }

  /** Whether a cron session key belongs to one of the gateway's own jobs. */
  private isSystemOwnedCronSessionKey(sessionKey: string): boolean {
    const cronKey = parseOpenClawCronSessionKey(sessionKey);
    return Boolean(cronKey && this.systemOwnedCronJobIds.has(cronKey.scheduledTaskId));
  }

  /**
   * 登记一个刚起飞的 cron run（activeCronRunsByRunKey，见字段注释）。
   * runKey 解析不出（事件没带 run 级标识）时不登记 —— 这种 run 的 pending
   * 写入（surfaceCronRunTaskMessage）也拿不到 runKey，两边一致地走旧语义。
   */
  private rememberActiveCronRun(sessionKey: string, payload: unknown): void {
    const runKey = resolveOpenClawCronRunHistoryKey(
      sessionKey,
      isRecord(payload) && typeof payload.runId === 'string' ? payload.runId : undefined,
    );
    if (!runKey) return;
    this.activeCronRunsByRunKey.set(runKey, Date.now());
  }

  /**
   * 收口一个已 finished 的 cron run。run 级 key 解析不出时按 jobId 前缀兜底
   * 清（`cron:<jobId>:run:*`）—— finished 事件的 sessionKey 常是 legacy
   * `cron:<jobId>` 写法，不带 runId；同一个 job 的 lane 是串行的，前缀清
   * 不会误伤别的 run。两招都落空才靠 ACTIVE_CRON_RUN_STALE_MS 过期。
   */
  private forgetActiveCronRun(sessionKey: string, payload: unknown): void {
    const explicitRunKey = resolveOpenClawCronRunHistoryKey(
      sessionKey,
      isRecord(payload) && typeof payload.runId === 'string' ? payload.runId : undefined,
    );
    if (explicitRunKey) {
      this.activeCronRunsByRunKey.delete(explicitRunKey);
      return;
    }
    const cronKey = parseOpenClawCronSessionKey(sessionKey);
    if (!cronKey) return;
    const prefix = `${cronKey.cacheKey}:run:`;
    for (const key of this.activeCronRunsByRunKey.keys()) {
      if (key.startsWith(prefix)) this.activeCronRunsByRunKey.delete(key);
    }
  }

  /**
   * 登记归属钉（started 路径，markCronSessionRunning 在解析出本地会话后调用）。
   *
   * job 级键覆盖式写入；同 job 旧的 run 级钉先前缀清一遍 —— job 的 lane 串行，
   * 新一轮起飞即旧一轮已终结，残钉只会把旧轮的迟到事件引去别处。
   */
  private pinCronRunOwner(sessionId: string, sessionKey: string, payload: unknown): void {
    const cronKey = parseOpenClawCronSessionKey(sessionKey);
    if (!cronKey) return;
    this.cronRunOwnerByJobId.set(cronKey.scheduledTaskId, { sessionId, startedAt: Date.now() });
    const runPrefix = `${cronKey.cacheKey}:run:`;
    for (const key of [...this.cronRunOwnerByRunKey.keys()]) {
      if (key.startsWith(runPrefix)) this.cronRunOwnerByRunKey.delete(key);
    }
    const runKey = resolveOpenClawCronRunHistoryKey(
      sessionKey,
      isRecord(payload) && typeof payload.runId === 'string' ? payload.runId : undefined,
    );
    if (runKey) this.cronRunOwnerByRunKey.set(runKey, sessionId);
  }

  /**
   * job 级归属钉的保鲜读取。过期 = finished 丢了：摘钉，并把钉住的旧会话按
   * 「run 丢了终态」收口（error + dropped-run 通知，与 syncChannelSessionRunStatus
   * 的 cron 分支同一套收口）。这层兜底必须有：投递改向后，旧会话不再是任何轮询
   * 行的解析目标，sweep 的丢终态路径永远走不到它，没有这里它就永挂「执行中」。
   */
  private freshCronRunOwnerForJob(jobId: string): string | null {
    const pin = this.cronRunOwnerByJobId.get(jobId);
    if (!pin) return null;
    if (Date.now() - pin.startedAt <= this.cronRunInFlightMaxAgeMs()) {
      if (this.store.getSession(pin.sessionId)) return pin.sessionId;
      // 会话没了（被回收/删除）：钉子作废。
      this.cronRunOwnerByJobId.delete(jobId);
      return null;
    }
    this.cronRunOwnerByJobId.delete(jobId);
    const startedAtMs = this.cronRunsInFlight.get(pin.sessionId);
    const session = this.store.getSession(pin.sessionId);
    console.warn(
      '[CronRunStatus] pinned cron run owner expired without a finish event — settling the run-away session.',
      `Session ${pin.sessionId}.`,
      `Job ${jobId}.`,
    );
    if (session && session.status === 'running' && !this.isCronRunInFlight(pin.sessionId)) {
      this.store.updateSession(pin.sessionId, { status: 'error' });
      this.emitSessionStatus(pin.sessionId, 'error');
      this.surfaceDroppedCronRunNotice(pin.sessionId, startedAtMs, jobId);
    }
    this.cronRunsInFlight.delete(pin.sessionId);
    return null;
  }

  /**
   * 查归属钉（事件路由 / finished 收口用）。run 级键优先 —— 它唯一、且专属于
   * 那一轮（job 级钉可能已被更新一轮的 started 覆盖）；job 级键走保鲜读取。
   * run 级钉不做时间过期：那把钥匙只服务于同一轮的事件，迟到终态事件本就该
   * 落回起飞会话；它的清理靠 finished 摘除 + 新一轮 started 的前缀清 +
   * clearChannelSessionCache。
   */
  private lookupPinnedCronRunOwner(sessionKey: string, runId?: unknown): string | null {
    const normalizedSessionKey = sessionKey.trim();
    if (!normalizedSessionKey) return null;
    const explicitRunId = typeof runId === 'string' && runId.trim() ? runId : undefined;
    const runKey = resolveOpenClawCronRunHistoryKey(normalizedSessionKey, explicitRunId);
    if (runKey) {
      const owner = this.cronRunOwnerByRunKey.get(runKey);
      if (owner && this.store.getSession(owner)) return owner;
    }
    const cronKey = parseOpenClawCronSessionKey(normalizedSessionKey);
    if (!cronKey) return null;
    return this.freshCronRunOwnerForJob(cronKey.scheduledTaskId);
  }

  /**
   * finished 收口时摘归属钉。放在 handleGatewayEvent cron 分支的**最后**一个
   * 调用（markCronSessionFinished 与 scheduleCronSessionSyncAfterFinish 都要先
   * 读钉，读完才能摘）。run 级键解不出时按 job 前缀兜底清（与
   * forgetActiveCronRun 同一对形态）。
   */
  private forgetCronRunOwnerOnFinished(payload: unknown): void {
    if (!isRecord(payload) || payload.action !== 'finished') return;
    const sessionKey = extractCronRunSessionKey(payload);
    const cronKey = sessionKey ? parseOpenClawCronSessionKey(sessionKey) : null;
    if (!sessionKey || !cronKey) return;

    const explicitRunKey = resolveOpenClawCronRunHistoryKey(
      sessionKey,
      typeof payload.runId === 'string' ? payload.runId : undefined,
    );
    if (explicitRunKey) {
      this.cronRunOwnerByRunKey.delete(explicitRunKey);
    } else {
      const prefix = `${cronKey.cacheKey}:run:`;
      for (const key of [...this.cronRunOwnerByRunKey.keys()]) {
        if (key.startsWith(prefix)) this.cronRunOwnerByRunKey.delete(key);
      }
    }
    this.cronRunOwnerByJobId.delete(cronKey.scheduledTaskId);
  }

  /**
   * mergePending 插回判据：这条 pending 的 run 还在飞吗（含 stale 兜底）。
   *
   * **runKey 缺席是常态**（2026-11-11 本机现场定案）：引擎的 cron `started` 事件
   * 不带 runId，sessionKey 又常是 legacy `cron:<jobId>` 写法（没有 `:run:` 段），
   * `resolveOpenClawCronRunHistoryKey` 两条路都拿不到 runId —— 这一轮的 pending
   * 条 metadata 里就没有 `openclawCronRunSessionKey`。旧实现 `if (!runKey) return
   * false` 会把这条**正在飞的**唤醒条判成僵尸，run 中途任何一次 full replace 都
   * 把它抹掉；随后 reconcile 闸③ 报 `no wake message in the run window`，
   * 失败播报一个字都落不进去（18:31:46 现场：started 3 秒后唤醒条就没了）。
   *
   * 现在补会话级兜底：runKey 拿不到时，改看**该会话**这一轮 run 是否在飞
   * （cronRunsInFlight，started 登记、finished 收口、超时兜底），且这条 pending
   * 不早于起跑时刻（timestamp 是落库时刻，早于起跑的一定是历史遗留条）。
   * 按会话判活跃在这里是安全的：本方法只服务「IM 播报镜像会话里由 cron 写的
   * pending 条」，而 cronRunsInFlight 的键正是这个会话 id。
   *
   * @param runKey pending 条 metadata 里的 run 级 key（可能为 null）。
   * @param sessionId 该 pending 条所在的本地会话（runKey 缺席时用它兜底）。
   * @param timestamp pending 条的落库时刻（用于排除历史遗留条）。
   */
  private isCronRunActive(
    runKey: string | null,
    sessionId?: string,
    timestamp?: number,
  ): boolean {
    if (runKey) {
      const startedAt = this.activeCronRunsByRunKey.get(runKey);
      if (startedAt == null) return false;
      if (Date.now() - startedAt > OpenClawRuntimeAdapter.ACTIVE_CRON_RUN_STALE_MS) {
        this.activeCronRunsByRunKey.delete(runKey);
        return false;
      }
      return true;
    }

    // runKey 缺席：按会话兜底（见方法头注释）。判不出会话就当不活跃 ——
    // 宁可少插一条也不养僵尸。
    if (!sessionId) return false;
    // 复用同一套 stale 兜底：cronRunsInFlight 里的起跑时刻过期即视为收口。
    if (!this.isCronRunInFlight(sessionId)) return false;
    const startedAtMs = this.cronRunsInFlight.get(sessionId);
    if (startedAtMs === undefined) return false;
    // 早于起跑时刻的条是上一轮遗留，不许借这一轮的活跃位复活。
    if (typeof timestamp === 'number' && Number.isFinite(timestamp)) {
      // 留 5 秒容差：唤醒条与 cronRunsInFlight.set 在同一处、但落库时刻由
      // store 打点，时钟精度与事务提交顺序都可能让 timestamp 略早于起跑时刻。
      return timestamp >= startedAtMs - 5_000;
    }
    return true;
  }

  private markCronSessionRunning(payload: unknown): void {
    if (!this.channelSessionSync) return;

    // Both handlers are fed every cron event (see the `cron` branch in
    // handleGatewayEvent), and extractCronRunSessionKey accepts started *and*
    // finished — so without this guard a single event would run the run-raise
    // and the run-settle pass back to back. That is what made 执行中 invisible:
    // a payload raised the session to running and the very next statement
    // settled it to completed (2ms apart, measured 2026-09-27).
    if (!isRecord(payload) || payload.action !== 'started') return;

    // The gateway's own jobs (heartbeat monitor, skill collection review) are
    // not scheduled tasks the user ever created: showing them as "[定时]" rows
    // that spin on every internal wake would be pure noise.
    if (isSystemOwnedCronJob(payload)) return;

    const sessionKey = extractCronRunSessionKey(payload);
    if (!sessionKey || !isCronSessionKey(sessionKey)) return;

    // run 起飞：登记 pending 条的生死锚（见 activeCronRunsByRunKey 的注释）。
    // 放在所有早退之后 —— 系统任务不 surface pending，不该占活跃位。
    this.rememberActiveCronRun(sessionKey, payload);
    // [2026-11-18] 空跑补跑预算的「每轮重置」判据③：补跑受理之后第一条同 job 的
    // started 事件就是本轮 spawn 的补跑轮，先分类再落唤醒条（判据见
    // cronEmptyRunRetryAwaitingChild 字段注释）。刻意放在会话解析之前 —— 分类是
    // job 级的，会话解析失败（缓存冷建不出会话）不该连带丢掉 child 识别。
    this.classifyCronEmptyRunRetryChild(
      isRecord(payload) && typeof payload.jobId === 'string' ? payload.jobId : null,
      resolveOpenClawCronRunHistoryKey(
        sessionKey,
        isRecord(payload) && typeof payload.runId === 'string' ? payload.runId : undefined,
      ),
    );

    // A local session that already exists in the sidebar keeps reporting its run
    // status. Delivery routing no longer enters into it: every scheduled task
    // owns a local "[定时]" session, IM-announcing jobs included (2026-10-13,
    // see OpenClawChannelSessionSync.resolveOrCreateCronSession).
    let sessionId = this.channelSessionSync.findExistingCronSessionId(sessionKey);

    // [#59] 2026-10-21：复用已有会话时纠正标题——任务名可能晚于首次创建才可用
    // （冷缓存首建顶着 jobId 前 8 位），此后每次 run 都检查一遍。
    if (sessionId) {
      this.channelSessionSync.updateCronSessionTitleIfNeeded?.(sessionId, (isRecord(payload) && typeof payload.jobId === "string") ? payload.jobId : "", extractCronJobName(payload));
    }
    if (!sessionId) {
      sessionId = this.channelSessionSync.resolveOrCreateCronSession(sessionKey, payload);
    }
    if (!sessionId) return;

    this.rememberSessionKey(sessionId, sessionKey);
    // 归属钉：run 在这个会话起飞，后续一切事件与收口就钉在这个会话上 ——
    // run 中途改投递目标不再把在飞事件引去新归属（见 cronRunOwnerByJobId 注释）。
    this.pinCronRunOwner(sessionId, sessionKey, payload);
    // 上一轮失败被挂起、这一轮又跑起来了 —— 就是引擎/调度器在重载窗口过后把
    // 它补跑回来。那条错误属于中间态，整项丢掉，永不展示（见
    // holdSelfHealingCronFailure）。
    this.dropPendingSelfHealingCronFailure(sessionId, sessionKey);
    this.cronRunsInFlight.set(sessionId, Date.now());
    // 让任务在界面上立刻可见：run 一开始就把任务提示词写进目标会话。
    this.surfaceCronRunTaskMessage(sessionId, payload, resolveOpenClawCronRunHistoryKey(
      sessionKey,
      isRecord(payload) && typeof payload.runId === 'string' ? payload.runId : undefined,
    ));

    const session = this.store.getSession(sessionId);
    if (!session || session.status === 'running') return;

    this.store.updateSession(sessionId, { status: 'running' });
    console.log(
      '[CronRunStatus] cron run started, surfacing running state.',
      `Session ${sessionId}.`,
      `SessionKey ${sessionKey}.`,
      `Status ${session.status} -> running.`,
    );
    this.emitSessionStatus(sessionId, 'running');
    this.notifySessionsChanged(sessionId);
  }

  /**
   * Settles a scheduled-task session when its run reports back, so the sidebar
   * leaves 执行中 instead of waiting for the polling fallback to notice — and so
   * a run that announces into an IM conversation still releases the local
   * session it owns. Tracked through the run's own key, not the delivery-aware
   * history key.
   */
  /**
   * Writes the scheduled task's own prompt into the target conversation the
   * moment its run starts.
   *
   * The engine runs a job in its own run-scoped session and only mirrors the
   * result into the delivery conversation, so until the run finishes that
   * conversation is completely silent — the task looked like it produced an
   * answer out of nowhere. Surfacing the prompt up front makes a scheduled run
   * read like any other turn: the request first, then the answer.
   *
   * Marked with PENDING_SCHEDULED_TASK_RUN_FLAG: the engine's transcript has no
   * counterpart for this entry (the task was never sent in this conversation),
   * so reconciliation would otherwise drop it on the first replace after the
   * run settles.
   *
   * 尾部判重（同文案跳过）只认两种「真重复」形状：同一 run key 的重复广播，
   * 或 key 缺席但尾部条是刚落下的（60s 窗口）。旧一轮遗留的同文案尾部（上一
   * 轮没跑完就退出/被打断，终态永远没来）不再吞掉新一轮的唤醒条 —— 完整
   * 现场与判据演进见方法体内 2026-11-11 的注释。
   */
  private surfaceCronRunTaskMessage(
    sessionId: string,
    payload: unknown,
    runKey: string | null,
  ): void {
    if (!isRecord(payload)) return;
    const job = isRecord(payload.job) ? payload.job : null;
    const jobPayload = job && isRecord(job.payload) ? job.payload : null;
    const message = typeof jobPayload?.message === 'string' ? jobPayload.message.trim() : '';
    if (!message) return;

    const jobId = typeof payload.jobId === 'string' ? payload.jobId : '';

    // 只按「尾部是不是已经就是这条任务消息」去重，不再按 runKey
    // （sessionId + jobId + runAtMs）短路。runAtMs 是调度槽位时间，而同一个槽位会被
    // 重复使用（手动运行，以及引擎 preserve 语义下不消费槽位的强制 run），所以一旦某一轮
    // 落过一次，后面每一轮都会被永久跳过。2026-09-27 实测：21:36:12 那次失败之后，
    // 21:48:51 的下一轮 run 没有落 user 消息，成功的成语回复和上一轮的错误消息就被 UI
    // 归进同一个 turn —— 耗时算成 13m9s，「已完成」和错误条同时显示。
    // 尾部检查本身就挡得住同一轮的重复广播：引擎对同一次 run 重复广播 started 事件时，
    // 两次广播之间不会有新消息插进来，尾部仍然是刚才落下的那条 user 消息。
    // 另外这条 user 消息可能已经由别的路径写进去了，落库前再看一眼尾部，避免同一条任务
    // 消息出现两次 —— 引擎回灌的那条带 `[cron:<id> <name>]` 包装和时间块，也要按提示词
    // 本体认出来。
    //
    // 必须读**含 system** 的尾部（getRecentSessionMessages），不能用
    // getRecentConversationMessages：后者按设计只取 user/assistant。上一轮若以静默完成
    // 收尾（只落一条 system），过滤型读法看到的尾部仍是上一轮那条同文案的 user 提示词，
    // 于是这一轮的唤醒条被当成重复而跳过 —— 该轮在落库和 UI 里彻底没有 runId 锚点，
    // 运行历史只能按时间戳就近兜底，串到上一轮的内容上。2026-11-06 15:15/15:25/15:35/
    // 15:45/15:55 五轮全是这个形状（main 日志无 surfaced 行，messages 里无对应 run key）。
    const last = this.store.getRecentSessionMessages(sessionId, 1)[0];
    if (
      last
      && last.type === 'user'
      && (last.content.trim() === message || isCronPromptCoveredBy(last.content, message))
    ) {
      // [2026-11-11 会话 058d3126 / job 9792846d 实锤] 尾部同文案 ≠ 本轮已经落过。
      // 上一轮（11-10 20:00）唤醒条刚落，app 就退出了，失败播报死在退出窗口 ——
      // 会话尾部从此永远停在它身上（终态一条都没补，billing 失败不在 interrupted
      // 对账范围，reconcile 也不管）；18 小时后下一轮（11-11 14:04）started 撞上
      // 同文案，被这里当成重复跳过 —— 本轮没有自己的唤醒条，收尾回灌只好把上一
      // 轮那条原地认领（内容换成本轮的、timestamp 仍停在 20:00），回复被拼进
      // 18h 前的 turn，turn 头显示「已完成 · 18h 04m」（真实 run 只有 22 秒）。
      // 真正的「重复」只有两种形状，命中其一才跳过：
      // ① 尾部条与本轮是同一个 run key —— 引擎对同一次 run 重复广播 started；
      // ② 没有 key 可比时，尾部条是**本轮刚落下的**（同轮重复广播间隔秒级，而
      //    任意两轮之间至少隔一个调度周期，分钟级）。旧的按 runAtMs 槽位短路
      //    曾被槽位复用坑过（2026-09-27），所以 key 缺席时只认时间不认 key。
      // 旧轮遗留的同文案尾部（key 不同 / key 缺席且时间久远）照常落库。
      const lastMetadata = isRecord(last.metadata) ? last.metadata : {};
      const lastRunKeyValue = lastMetadata[OpenClawCronRunMetadataKey.SessionKey];
      const lastRunKey = typeof lastRunKeyValue === 'string' ? lastRunKeyValue : null;
      const sameRunKey = lastRunKey !== null && runKey !== null && lastRunKey === runKey;
      const tailJustNow = typeof last.timestamp === 'number'
        && Number.isFinite(last.timestamp)
        && Date.now() - last.timestamp <= CRON_WAKE_TAIL_DEDUPE_WINDOW_MS;
      if (sameRunKey || (lastRunKey === null && tailJustNow)) return;
    }

    // [2026-11-17 成语现场 e6cc2599 / job d0eb3a45] 空跑补跑合流：尾部那条同文案
    // 唤醒条属于**被空跑接管隐掉的上一轮**（runId 在 cronEmptyRunSupersededRunIds
    // 里）时，删旧条、落本轮的新条 —— 补跑不另起一条一模一样的任务指令。
    //
    // 为什么改：空跑+补跑是两个引擎 run，各自 started 都写一条唤醒条 → 用户在
    // 对话里看到两条一模一样的「每日发送3个成语给我」中间夹着零产出，读成
    // 「新建了个对话重跑」（用户原话）。合流后一条唤醒条 + 补跑产出，观感就是
    // 「这一轮直接重新执行」——也正是空跑补跑的本意。
    //
    // 为什么敢删旧条：空跑轮已被 superseded 集合从运行历史里隐掉（无交付行），
    // 它的唤醒条留在会话里只会当孤儿锚点——历史同步按 runKey 找锚，删掉反而
    // 一致。删旧落新（而不是原地改写 metadata）：store 没有 updateMessage，
    // 而新条自带本轮 runKey，收口（finished）/mergePending 都按它定位 pending，
    // 走的是与正常调度完全相同的路径。
    //
    // 判据刻意向 superseded 集合收窄（不按「尾部同文案+刚落下」宽判）：手动
    // 连点「立即运行」的两轮、正常调度的相邻两轮，尾部同样是刚落下的同文案
    // 唤醒条，宽判会把第一轮的 run 锚点删掉、历史切片串轮（1109 runkey-drift
    // 前科）。superseded 集合只有空跑接管这一条写入路径，零误伤。
    if (
      last
      && last.type === 'user'
      && (last.content.trim() === message || isCronPromptCoveredBy(last.content, message))
    ) {
      const supersededLastMetadata = isRecord(last.metadata) ? last.metadata : {};
      const supersededLastRunKey = supersededLastMetadata[OpenClawCronRunMetadataKey.SessionKey];
      const supersededLastRunId = typeof supersededLastRunKey === 'string'
        ? extractOpenClawCronRunIdFromSessionKey(supersededLastRunKey)
        : null;
      if (
        supersededLastRunId
        && supersededLastRunId !== (runKey ? extractOpenClawCronRunIdFromSessionKey(runKey) : null)
        && this.cronEmptyRunSupersededRunIds.has(supersededLastRunId)
      ) {
        this.store.deleteMessage(sessionId, last.id);
        this.notifySessionsChanged(sessionId);
        console.log(
          '[CronRunStatus] merged the wake message of a superseded empty run into the re-run.',
          `Session ${sessionId}.`,
          `Superseded run ${supersededLastRunId}.`,
        );
      }
    }

    this.store.addMessage(sessionId, {
      type: 'user',
      content: message,
      metadata: {
        [PENDING_SCHEDULED_TASK_RUN_FLAG]: true,
        // run 级 key 一起写进去：收口（finished）与 mergePending 的插回判据
        // 都按它定位这条 pending。此前这里只写 flag，runKey 靠收尾的
        // syncCronRunHistory match=local 补写 —— 事件链没走到那条时 pending
        // 就成了无主条，收口删不掉、判活跃判不了（2026-11-06 僵尸风暴成因之一）。
        ...(runKey ? { [OpenClawCronRunMetadataKey.SessionKey]: runKey } : {}),
      },
    });
    console.log(
      '[CronRunStatus] surfaced cron task message up front.',
      `Session ${sessionId}.`,
      `Job ${jobId}.`,
      `Chars ${message.length}.`,
    );
  }

  /**
   * 收口一次 cron run 的终态（引擎的 `cron` finished 事件）。
   *
   * @param payload 引擎 `cron` 事件的原始载荷（`unknown`，本函数自己做类型收窄；
   *   调用方 handleGatewayEvent 的 cron 分支原样透传）。本函数只读这几个字段：
   *   - `action`：必须是 `'finished'`，started 事件由 markCronSessionRunning 处理；
   *   - `jobId` / `job` / `sessionKey` / `runAtMs`：交给 extractCronRunSessionKey 和
   *     resolveOrCreateCronSession 解析本地会话，本函数不直接解释；
   *   - `status`：引擎 CronRunStatus，`'ok' | 'error' | 'skipped'`；
   *   - `error`：失败时的引擎原文（引擎在 ops-run.ts / ops-lifecycle.ts 的
   *     finished emit 里带上的 `error` 字段）。`status === 'error'` 且它非空算一次
   *     失败；**`status === 'skipped'` 且它归到 CronModelPreflightSkipped 也算**
   *     （2026-10-13 补：那一类不是「没跑成」，是「压根没开始跑」，成因见下面判据
   *     处的注释）。
   *
   * @returns 无（`void`）。以下情况提前返回、不做任何结算：
   *   - 没有 channelSessionSync；
   *   - payload 不是对象，或 `action !== 'finished'`；
   *   - 解析不出 cron 会话 key，或本地没有/建不出对应会话。
   *   正常路径的终态：
   *   - 失败但属于「引擎自己会补跑」的那类（`RuntimeReloaded`）→ **挂起**，
   *     既不置状态也不写错误消息，等持有窗口的结果（见
   *     holdSelfHealingCronFailure），然后 return；
   *   - 其它失败 → 会话状态置 `error` + 写一条错误消息（供输入框上方的错误条
   *     渲染），然后 return（不再走下面的 completed 分支）；
   *   - 其它 → 仅当会话当前是 `running` 才置 `completed`，否则原样不动
   *     （避免把后来者的状态结算掉）。
   */
  private markCronSessionFinished(payload: unknown): void {
    if (!this.channelSessionSync) return;
    if (!isRecord(payload) || payload.action !== 'finished') return;

    const sessionKey = extractCronRunSessionKey(payload);
    if (!sessionKey || !isCronSessionKey(sessionKey)) return;

    // run 收口：摘掉这个 run 的 pending 生死锚。放在所有早退之后不太行 ——
    // IM 投递 job 有可能在 resolveOrCreateCronSession 上早退（缓存冷时建不出
    // 会话），但 pending 早已 surface 进了 IM 会话，收口不能跟着丢。所以这里
    // 只要求 sessionKey 是 cron key 就收口，与会话解析解耦。
    this.forgetActiveCronRun(sessionKey, payload);

    // Resolve the same way the run's start did, so 执行中 settles on the very
    // session that raised it (the polling fallback deliberately stands down
    // while the in-flight marker is held).
    // 归属钉优先（2026-11-11 微信 51a2fb47）：run 中途改投递目标后，下面的
    // 动态归属会解析到**新**会话 —— 钉子保证这轮 run 的终态落回起飞会话，把
    // 它的 running 收掉。钉子本体由 handleGatewayEvent cron 分支末尾的
    // forgetCronRunOwnerOnFinished 摘（scheduleCronSessionSyncAfterFinish 还要读）。
    const pinnedOwnerSessionId = this.lookupPinnedCronRunOwner(
      sessionKey,
      isRecord(payload) && typeof payload.runId === 'string' ? payload.runId : undefined,
    );
    const sessionId = pinnedOwnerSessionId
      ?? this.channelSessionSync.findExistingCronSessionId(sessionKey)
      ?? this.channelSessionSync.resolveOrCreateCronSession(sessionKey, payload);
    if (!sessionId) return;

    this.cronRunsInFlight.delete(sessionId);

    const session = this.store.getSession(sessionId);
    if (!session) return;

    // 引擎在 finished 事件里给了这一轮的终态，之前这里一律当成功结算。
    // 后果是「准备阶段就被拒」的失败在界面上完全消失：引擎还没发起 chat 就被
    // 拒掉（例如 PreparedModelRuntimeOwnerNotPublishedError —— 插件世代在准备
    // 模型期间被换掉），gateway 从没产生 chat 消息，所以
    // ① lifecycle phase=error 的兜底等不到（它依赖 activeTurns，这条路径根本没
    //    建立过 turn）；
    // ② 这里又无条件写成 completed；
    // ③ 随后的 CronHistorySync 拿到空历史（[CronHistorySync] empty history）。
    // 三者叠加 = 会话里只剩开头那条任务提示词，输入框上方的错误条没有任何数据源，
    // 用户看到「任务失败了但啥报错也没有」（2026-09-27 21:04 实机，用户连问三次）。
    const runError = typeof payload.error === 'string' ? payload.error.trim() : '';
    // 引擎对「这一轮没跑成」有两种报法（2026-10-13 补第二种）：
    //   - `status:'error'` + error —— 真失败，照旧走下面这个分支；
    //   - `status:'skipped'` + error —— **本轮在发起模型调用之前就被放弃了**。
    //     唯一实证来路是本地模型代理 preflight 失败（run-prepare.ts 返回
    //     `status: "skipped", error: preflight.reason`）。这一种原先掉进下面的
    //     completed 分支：界面「已完成」、会话一个字没有、用户看不到任何原因。
    //     客户机实测（14:56:17 与 15:00:00 两批共 4 个任务）：95ms 秒退 +
    //     `[CronHistorySync] empty history`，用户连问三次「为啥没结果也没报错」。
    // 判据用**归类结果**而不是裸 status：skipped 另有正常来路（并发闸门让路、
    // 批次定时器取消等），一律当失败报会把「按设计跳过」说成故障。
    const skippedPreflightFailure =
      payload.status === 'skipped'
      && runError.length > 0
      && classifyErrorKey(runError) === CoworkErrorI18nKey.CronModelPreflightSkipped;
    if ((payload.status === 'error' || skippedPreflightFailure) && runError) {
      // 「引擎自己会补跑」的那类失败先挂起：不置 error 状态、不落错误消息，
      // 让界面上这一轮维持「执行中」= 事实上的「还在自动重试」。用户要的是
      // 「加载过程中不要展示刚才的异常，除非报错停止了」，正常失败仍然照下面
      // 立刻报（见 holdSelfHealingCronFailure）。
      if (this.isSelfHealingCronRunError(runError)) {
        this.holdSelfHealingCronFailure(sessionId, runError, payload);
        return;
      }
      // 「操作者亲手把任务停用了」（CoworkErrorI18nKey.CronRunDisabledByOperator）
      // 这条决策翻转过四轮，当前形态是 2026-11-12 的：
      //   - 2026-10-10：静默结算（不落消息、不置 error）；
      //   - 2026-10-12：收回静默 —— 与其它 cron 失败同路（置 error + 错误条消息），
      //     因为会话里要留痕迹、要与详情页对上；
      //   - 2026-11-07：痕迹保留，但**不按故障表达**（落不带 error metadata 的
      //     中性通知、灰提示卡、不进错误条）；
      //   - **2026-11-12 用户拍板翻案**（原话「我要求这块的报错走 warning」）：
      //     暂停那一轮也上抬输入框上方的 warning 组件，落库带 metadata.error。
      //     会话状态仍置 completed（不是故障），文案与详情页一字不差。
      if (classifyErrorKey(runError) === CoworkErrorI18nKey.CronRunDisabledByOperator) {
        const jobId = typeof payload.jobId === 'string' && payload.jobId ? payload.jobId : null;
        this.settleCronRunDisabledByOperator(sessionId, sessionKey, jobId);
        return;
      }
      if (session.status !== 'error') {
        this.store.updateSession(sessionId, { status: 'error' });
        this.emitSessionStatus(sessionId, 'error');
      }
      this.surfaceCronRunFailureMessage(sessionId, runError, payload);
      this.notifySessionsChanged(sessionId);
      // 这一轮也必须在这里收尾 —— 上面那段注释假设的「有 turn 的失败由 lifecycle
      // phase=error 兜底」对 cron 注入的轮**不成立**：引擎把 run 挂在 cron 私有
      // sessionKey 上，abort 后的 state 事件只报那个 key，客户端挂在 IM 会话上的
      // turn 收不到任何终态，它的 timeout watchdog 会在 3630s 后补一条假「任务
      // 超时」（2026-10-10 16:46:01 实机，messages.jsonl seq=443）。详见
      // settleCronTurnForRun 的注释。
      this.settleCronTurnForRun(sessionId, sessionKey);
      return;
    }

    if (session.status !== 'running') {
      // 会话已经不是 running —— 多数是这一轮的失败（chat.error 或 cron failed 事件）
      // 先一步把它置成了 error。原先这里**静默返回**，于是「同一个 run 的两条终态
      // 谁先到」这件事在日志里完全看不见。
      //
      // 2026-10-15 排查定时任务那一轮就是卡在这里：界面同时挂着错误条与「已完成」，
      // 判据全在两条事件到达的先后上，日志里只有第一条（chat.error），第二条一个字
      // 都没留。打出来，下次一眼能对上。
      console.warn(
        '[CronRunStatus] cron run finished but the session is no longer running — '
        + `leaving the earlier state untouched. Session ${sessionId}. SessionKey ${sessionKey}. `
        + `Status ${session.status}.`,
      );
      return;
    }

    this.store.updateSession(sessionId, { status: 'completed' });
    console.log(
      '[CronRunStatus] cron run finished, settling session state.',
      `Session ${sessionId}.`,
      `SessionKey ${sessionKey}.`,
      'Status running -> completed.',
    );
    this.emitSessionStatus(sessionId, 'completed');
    this.notifySessionsChanged(sessionId);
    // Retrying 收口（2026-11-06，配套 holdSelfHealingCronFailure 的 Retrying 广播）：
    // 自愈补跑这轮成功跑完，把时间线终态落成 Completed —— 组件对「Completed 且无
    // 后台子代理」直接不渲染，状态行（含那条「正在重试…」）就此消失。cron 会话
    // 平时不发 activity，这条只在需要盖掉 Retrying 时才有意义，发了也无害（对没
    // 有时间线的会话是 no-op）。
    this.emitActivity(sessionId, CoworkActivityStage.Completed);
  }

  /**
   * 「操作者亲手把任务停用」的那一轮：按**正常收尾**结算，落一条暂停通知。
   *
   * 决策史（三次翻转）：
   *   - 2026-10-10：静默收尾，什么都不说；
   *   - 2026-10-12：落错误条，用户读成「任务出故障了」；
   *   - 2026-11-07：第三态 —— 落不带 `metadata.error` / `isError` 的中性通知，
   *     错误条不点亮、卡片走灰色提示样式（只留在对话流里）；
   *   - **2026-11-12 用户拍板翻案**：暂停那一轮**也走输入框上方的 warning
   *     组件**（`CoworkModelErrorNotice`）。用户口径是「我要求这块的报错走
   *     warning」—— 1107 / 1111 两次「中性通知不上抬」的定案就此作废。落库改成
   *     带 `metadata.error`（内容同 content）的 error-bearing 形态，渲染侧
   *     `CONVERSATION_ONLY_ERROR_KEYS` 同步把暂停 key 移出。
   *   - **2026-11-17 用户拍板（第五轮）**：暂停那一轮**按报错处理**，会话状态
   *     直接置 `error` —— 左侧任务列表的红色告警图标只认 `status === 'error'`
   *     （见 AgentTaskRow 的 showErrorStatus），置 completed 时那一行什么都看不见，
   *     用户原话「定时任务暂停的时候，按照报错处理，任务列表左侧展示这个（红叉）」。
   *     ⚠️ 只改**状态**：`emit('error')` 仍然不发（那是错误条事件，会另落一条
   *     错误消息、同一轮说两遍），轮头文案仍由 `isCronPausedTurn` 优先说「已暂停」，
   *     活动时间线终态仍是 Completed（这轮确实结束了，不是没跑完）。
   *
   * 两条调用点：
   *   - markCronSessionFinished 的暂停分叉（cron 终态出口，先到）；
   *   - handleChatError 的暂停分叉（chat.error 出口，晚到或不来 —— 防御性的：
   *     若不拦，它会自己置 error 并另落一条错误消息，同一轮说两遍）。
   * 同一 run 两条出口各来一次，靠 findAlreadySurfacedError 按**同句文案 + 同轮
   * 窗口**去重（两条出口共用一句文案，窗口判据同源）。
   *
   * ⚠️ 刻意不 emit('error')：那条事件的消费者（main.ts 的 runtime.on('error')）
   * 会再置一次 error 并补落一条错误消息 —— 同一轮说两遍。
   * 界面流式标记的清理由 emitSessionStatus('completed') 这条 sessionStatus 事件
   * 承担（与 handleChatError 里 2026-09-28 的教训同源：终态必须推给 renderer，
   * 不能只在「新落了一条消息」的分支里推）。
   *
   * @param sessionId 本地会话 id（markCronSessionFinished 已解析、handleChatError
   *   由 chat 事件路由好）。会话不存在的极端形态下只收 turn（防 3630s 假超时）。
   * @param sessionKey cron 会话 key。两种写法都得能对上 turn（带 run / 不带 run，
   *   见 markCronSessionFinished 那条测试的注释），settleCronTurnForRun 按 cacheKey
   *   匹配，天然兼容。
   * @param jobId 定时任务 id（render 侧诊断与一致性用；chat.error 出口从
   *   turn.sessionKey 提取，cron 终态出口取 payload.jobId）。拿不到传 null。
   */
  private settleCronRunDisabledByOperator(
    sessionId: string,
    sessionKey: string,
    jobId: string | null,
  ): void {
    const session = this.store.getSession(sessionId);
    if (!session) {
      this.settleCronTurnForRun(sessionId, sessionKey);
      return;
    }

    const content = t(CoworkErrorI18nKey.CronRunDisabledByOperator);
    if (!this.findAlreadySurfacedError(sessionId, content)) {
      const noticeMessage = this.store.addMessage(sessionId, {
        type: 'system',
        content,
        // 2026-11-12 用户拍板翻案：暂停的那一轮**也走输入框上方的 warning 组件**
        // （原 2026-11-07 口径是「中性通知、只留在对话流」，见下方方法头注释的
        // 决策史）。warning 的唯一数据源是转录里 isCoworkErrorBearingMessage 为真
        // 的 system 消息，所以这里必须带 metadata.error（与 writeRateLimitExhaustedNotice
        // 的参考形态一致：带 error 文案，不带 isError）。
        // errorKey 照旧保留：渲染侧的结构化识别（如 settleCronRunWithoutOutput 的
        // 暂停排除、轮头「已暂停 · Xs」）靠它，不靠整句文案比对。
        metadata: {
          error: content,
          errorKey: CoworkErrorI18nKey.CronRunDisabledByOperator,
          ...(jobId ? { cronJobId: jobId } : {}),
        },
      });
      console.log(
        '[CronRunStatus] cron run cancelled by the operator; surfacing the pause notice.',
        `Session ${sessionId}.`,
        `SessionKey ${sessionKey}.`,
        `Job ${jobId ?? '(unknown)'}.`,
      );
      this.emit('message', sessionId, noticeMessage);
    }

    // 状态：**按报错处理**（2026-11-17 用户拍板）—— 左侧任务列表的红色告警图标
    // 只认 `status === 'error'`（AgentTaskRow 的 showErrorStatus），置 completed
    // 时那一行什么都看不见，用户读成「这个任务没出过事」。
    // 仍然只在 running 时写：已完成 / 已错误属于更早轮次的结论，不该被这条盖掉
    //（与上方正常收尾分支的护栏同一纪律）。
    // ⚠️ 刻意不 emit('error')：那条事件的消费者（main.ts 的 runtime.on('error')）
    // 会再置一次 error 并补落一条错误消息 —— 同一轮说两遍。红叉只认 sessionStatus
    // 事件，所以下面那条广播必须发。
    if (session.status === 'running') {
      this.store.updateSession(sessionId, { status: 'error' });
      this.emitSessionStatus(sessionId, 'error');
      this.notifySessionsChanged(sessionId);
      // 2026-11-10 修复（诊断包 e3f78708「娱乐新闻」15:21 暂停实锤）：活动时间线的
      // 终态必须照发。正常收尾分支（上方 markCronSessionFinished 尾）与渲染侧手动
      // 停止（stopSessionRuntime）都补了同款 Completed，唯独这条暂停出口漏了 ——
      // 渲染侧时间线末条停在 Thinking/Generating，RuntimeActivityTimeline 就一直
      // 转着「正在思考…」秒数递增（与会话已 completed、详情页已暂停同屏矛盾）。
      // 终态发 Completed 而不是 Failed：这轮是**正常结束**的（操作者主动停），
      // 状态行「已暂停 · Xs」由轮头的 isCronPausedTurn 负责，与 status 是两回事。
      this.emitActivity(sessionId, CoworkActivityStage.Completed);
    }

    // turn 收尾照做（防 3630s 假超时，判据与理由见 settleCronTurnForRun）。
    this.settleCronTurnForRun(sessionId, sessionKey);
  }

  /**
   * 会话尾部（最近 5 条）有没有「任务已暂停」的收尾通知 —— 判据是结构化的
   * errorKey 而不是文案比对。
   *
   * ⚠️ 2026-11-12 用户拍板翻案后，暂停通知**也带** `metadata.error`（走输入框
   * 上方的 warning 组件，见 settleCronRunDisabledByOperator）—— 旧判据里
   * 「不带 error / 不带 isError」那两条必须撤掉，否则本方法永远返回 false。
   * 现在还认「暂停 key」本身的唯一性就够：这个 key 只会由暂停出口落，别的出口
   * 不会写它（`isError` 那条也一并不需要了，落库形态本来就是 system 消息）。
   *
   * 唯一调用点是 settleCronRunWithoutOutput 的暂停排除：暂停收的轮拉回空历史
   * （取消的副作用，不是故障）不能按「跑完了没产出」再翻成一条 error —— 那会
   * 把同一轮的暂停通知盖成「没有产出」的失败判词。调用窗口就在暂停后几秒
   * （cron finished 的收尾同步），用户消息插不进来，不必再做轮次窗口判定。
   */
  private sessionTailHasCronDisabledNotice(sessionId: string): boolean {
    const recent = this.store.getRecentSessionMessages(sessionId, 5);
    for (let index = recent.length - 1; index >= 0; index -= 1) {
      const message = recent[index];
      if (
        message.type === 'system'
        && message.metadata?.errorKey === CoworkErrorI18nKey.CronRunDisabledByOperator
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * 把 cron run 的失败写进会话 —— 输入框上方错误条的唯一数据源就是转录里的错误
   * 消息（见 coworkActiveError 的文件头注释），没有这条消息，一次「准备阶段就被
   * 拒」的失败在会话里只剩开头那条任务提示词，用户看到的是「任务失败了但报错呢」。
   *
   * 只管**错误消息**这一件事：置状态 / abort / turn 收尾都由 markCronSessionFinished
   * 的失败分支负责（turn 收尾见 settleCronTurnForRun）。这里若也置状态就是重复。
   *
   * ⚠️ 本条注释原先（2026-09-27）写的是「只管从没建立过 turn 的失败：有 turn 的失败
   * 由 lifecycle phase=error 的兜底写」—— **那个前提对 cron 注入的轮不成立**，
   * 2026-10-10 实机证伪：引擎把 run 挂在 cron 私有 sessionKey
   * （`agent:main:cron:<jobId>:run:<runId>`）上，lifecycle / chat 终态只报那个 key，
   * 客户端挂在 IM 会话上的 turn 一个都收不到。所以「有 turn 的失败」同样会走到这里，
   * 同一次失败出两条报错的防线只剩下面按**归类文案**做的去重（alreadySurfaced）。
   * 那段去重本身仍然有效，别因为前提变了就删掉。
   *
   * @param sessionId 本地会话 id，由 markCronSessionFinished 解析好后传入（已确认
   *   该会话存在）。错误消息写进这个会话。
   * @param rawError 引擎给的失败原文，已 trim 且非空。典型形如
   *   `prepared model runtime plugin generation was superseded for <agentDir>`。
   *   本函数不解析它的含义，只负责归类 + 落库。
   * @param payload 同一个 cron finished 事件载荷，**仅用于日志**（取其中的
   *   `jobId` 便于排查是哪次 run）。不参与任何判定。
   *
   * @returns 无（`void`）。两种情况什么都不写：
   *   - 会话尾部最后一条已经是**落库文案相同**的 `system` 错误消息（有 turn 的失败已由
   *     lifecycle 兜底写过，去重靠这一条 —— 比的是归类后的 content 而不是 rawError）；
   *   - 归类后文案为空、addMessage 没落成（不会发生，保留兜底语义）。
   *   正常路径副作用：往会话追加一条 `type: 'system'` 消息，metadata 带
   *   `error`（友好文案）与可选 `errorDetail`（技术详情），并 emit `message` /
   *   `error` 两个事件 —— 错误条就靠这条消息点亮。
   *
   * 2026-10-19 返回值收成 void：唯一读它的是那天的一次性调试面板（它要看「是被去重
   * 挡了、还是根本没落成」），面板已随调试资产一起删掉；生产两个调用点本来就都是
   *「发出去就不管」。留着 `CoworkMessage | null` 只会让人以为还有人在读它。
   */
  private surfaceCronRunFailureMessage(
    sessionId: string,
    rawError: string,
    payload: Record<string, unknown>,
  ): void {
    // [W1-3 取证读点③] 引擎给了失败原文的浮出路径（含 RuntimeReloaded
    // 「AI 引擎重启了一下」——1111 报障的真正落点，A1 host-thaw 场景就从这里
    // 出文案）。与前两个 reconcile 读点同款：纯日志、fail-open、单条目去重。
    this.logExpectedInterruptionHitIfAny();
    // 与所有其它错误出口同构：归类出友好文案 + 技术详情，错误条据此渲染。
    // 引擎的 cron 终态只给一个 error 字符串（没有 provider/model 前缀），直接
    // 交给归类器即可 —— 新增的「模型运行时世代被取代」规则在 main 侧同样生效。
    let resolvedError = resolveOpenClawRuntimeError(rawError);

    // 2026-11-04：先过**定时任务专属报错表**再落通用表。此前这里只有通用
    // ERROR_RULES，同一句引擎原文在对话流错误卡（本出口，落「访问流量太密集啦…」
    // /「模型请求失败…」）与渲染侧错误条、任务详情页、运行历史（它们都先过
    // resolveScheduledTaskOnlyErrorKey，落「当前任务模型暂不可用…」）说成两句
    // 话 —— 2026-10-15 客户机实证（娱乐新闻 e533d1f0，job 833bc376 撞限流：
    // `⚠️ API rate limit reached. Please try again later.`，对话卡「访问流量
    // 太密集啦」、任务侧「当前任务模型暂不可用」并排出现）。统一方向沿用
    // 2026-10-10 用户拍板的「以详情页为准」。判据与渲染侧**同源同参**（不带
    // quota evidence —— 渲染侧也没有，单方面带证据会判出不同的面别、又造出
    // 两句话），文案与 renderer/i18n 一字不差（isNamedCauseCopy 整句比对）。
    const ownKey = resolveScheduledTaskOnlyErrorKey(rawError);
    if (ownKey) {
      resolvedError = { ...resolvedError, message: t(ownKey), errorKey: ownKey };
    }

    // 2026-11-04（学习总结 71b61898，job 2306c101，run 906f1142）：引擎的
    // critical-loop 刹车把 run 终止后，cron finished 事件的 error 字段已被引擎
    // 洗成 GENERIC `LLM request failed.`（真实判词 `The engine stopped this run
    // because tool-loop recovery encountered another critical loop…` 只作为
    // assistant 消息进了转录，带 openclawCronRunSessionKey）。上面 ownKey=null、
    // 归类落到兜底 ModelRequestFailed「模型请求失败。可以点「重试」…」—— 与事实
    // 相反：模型没失败，是它连调同一工具 20+ 次同结果被引擎终止（那个任务当天
    // exec 218 次，此前 10-17/10-29/11-02 已三次同款死循环）。这里回捞转录尾部
    // 的判词 assistant（按本次 runId 锚定，不会捞到别轮的），命中就改用
    // ToolLoopBlocked 的文案与 errorKey —— 判据是转录证据不是猜测，与 BUG-004
    // 超时改写同一纪律：说对成因，不动证据链（rawError 原文照旧留在 errorDetail）。
    const toolLoopRunId = extractCronRunIdFromSessionKey(payload.sessionKey);
    if (toolLoopRunId && this.sessionSawToolLoopRecoveryTermination(sessionId, toolLoopRunId)) {
      resolvedError = {
        ...resolvedError,
        message: t(CoworkErrorI18nKey.ToolLoopBlocked),
        errorKey: CoworkErrorI18nKey.ToolLoopBlocked,
      };
    }

    // BUG-004（2026-11-03）：超时被引擎在 chat / cron 出口**洗掉原文** —— run 到点
    // 被墙钟 abort（transport 报 `LLM request timed out`），客户端拿到的却是
    // `⚠️ Agent couldn't generate a response`，归类成 NoVisibleReply 后界面说
    // 「思考已完成，但没有输出内容」，与事实相反（模型一轮一个字都没吐）。
    // 判据用 finished 事件自带的 durationMs（贴着超时上限）+ job payload 的
    // timeoutSeconds（见 timeoutFailure.ts 文件头的两种现场形态）。
    // 命中且归类恰是那两个误导键时，改用超时文案；原始错误原文照旧留在
    // errorDetail（技术详情）里 —— 判超时靠的是证据不是猜测，文案只把「成因」
    // 说对，证据链不动。
    const timeoutSeconds = (() => {
      const jobPayload = (payload.job as Record<string, unknown> | undefined)?.payload;
      const agentTurn = jobPayload as { kind?: string; timeoutSeconds?: unknown } | undefined;
      return agentTurn?.kind === 'agentTurn' && typeof agentTurn.timeoutSeconds === 'number'
        ? agentTurn.timeoutSeconds
        : null;
    })();
    const timedOut = isScheduledTaskTimeoutFailure({
      lastError: rawError,
      durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : null,
      timeoutSeconds,
    });
    if (timedOut) {
      const key = classifyErrorKey(rawError);
      if (key === CoworkErrorI18nKey.ModelNoVisibleReply
        || key === CoworkErrorI18nKey.ModelRequestFailed
        || key === null) {
        // errorKey 一起带上（渲染侧形态判定认 key 不认文案，见
        // buildRuntimeErrorMetadata 的说明）—— 反推虽也能命中，但那是猜的。
        resolvedError = {
          ...resolvedError,
          message: t(CoworkErrorI18nKey.ModelResponseTimeout),
          errorKey: CoworkErrorI18nKey.ModelResponseTimeout,
        };
      }
    }

    // 2026-11-06 兜底分叉统一：同一句 classify 认不出的引擎原文，main 侧最后
    // 兜底（resolveOpenClawRuntimeError 收尾的 ModelRequestFailed）把对话流错误
    // 卡写成「模型请求失败。可以点「重试」…」，而详情页/运行历史
    // （formatScheduledTaskLastError 收尾的兜底）写「任务执行出错。可以点「重
    // 试」…」—— 同一次失败两句话（用户现场：每日英语对话 3.5s 失败，对话卡
    // 「模型请求失败」、详情页/运行历史「任务执行出错」并排出现）。统一方向
    // 沿用「以详情页为准」：这条 cron 出口把兜底形态改写成 Unknown 文案。
    // ⚠️ 窄判据 `classifyErrorKey(rawError) === null`：规则**命中**的
    // ModelRequestFailed（如 `LLM request failed.`）不改 —— 详情页那边命中同
    // 一条规则显示「模型请求失败」，两边本来就统一，改了反而反向分叉。
    // handleChatError 的 cron 会话轮有同款改写（同一 run 的第二条出口，
    // findAlreadySurfacedError 按落库文案去重，两处必须同句才能挡住重复）。
    if (
      resolvedError.errorKey === CoworkErrorI18nKey.ModelRequestFailed
      && classifyErrorKey(rawError) === null
    ) {
      resolvedError = {
        ...resolvedError,
        message: t(CoworkErrorI18nKey.Unknown),
        errorKey: CoworkErrorI18nKey.Unknown,
      };
    }

    // 2026-11-07 治本收敛（用户拍板「不要按文案去重，先执行完一个」）：同一 run
    // 的失败有两条播报出口（本函数 = cron 终态，先到；handleChatError = chat.error
    // 终态，晚十几秒）。此前两边互相靠 findAlreadySurfacedError 按「最近 5 条同
    // 文案 + 其后无 user 消息」挡 —— 那是 2026-09-28 实机把同一句读了两遍之后打
    // 的补丁：两出口的文案改写链路不同（本函数过 resolveScheduledTaskOnlyErrorKey /
    // tool-loop 回捞 / 超时改写，handleChatError 不过前两者），按文案比天然对不
    // 齐；定时会话里每轮都落唤醒 user 消息，「其后无 user」很快被顶穿；最糟的是
    // 它会把「新一轮撞同一堵墙」的正常报文误吞。现在换成 run 身份互斥闸
    // （surfacedCronFailureRuns）：先到的出口落条并登记，后到的只把独有增量合并
    // 进那条，不再新增一条。跨轮报文不受闸影响 —— 那是新的失败，照实报。
    //
    // 拿不到 runId 的 cron 失败（held self-healing 的手工 `{ jobId }` 载荷、
    // finished 事件没带 sessionKey 的老形态）闸不生效，单独靠下面对
    // findAlreadySurfacedError 的回落 —— 宁可偶尔重报也不能吞。
    const ownRunKey = extractCronRunIdFromSessionKey(payload.sessionKey);
    if (ownRunKey) {
      const prior = this.surfacedCronFailureRuns.get(ownRunKey);
      // 同一会话才合并；不同会话（IM 投递归属切换等）宁可重报也不吞。
      if (prior && prior.sessionId === sessionId) {
        // chat.error 先落了条（2026-10-14 形态：引擎还在同一 runId 里跑自己的
        // 恢复，chat.error 先到、cron 终态后到）。补本出口独有的增量：cronJobId ——
        // 渲染侧错误条据此把按钮动作换成「重跑那个任务」。合并而非覆盖
        //（updateMessage 是整体替换 metadata）。
        const jobId = typeof payload.jobId === 'string' && payload.jobId ? payload.jobId : null;
        const priorMetadata = isRecord(prior.message.metadata) ? prior.message.metadata : {};
        if (jobId && !priorMetadata.cronJobId) {
          const mergedMetadata: CoworkMessageMetadata = { ...priorMetadata, cronJobId: jobId };
          this.store.updateMessage(sessionId, prior.message.id, { metadata: mergedMetadata });
          this.emit('messageUpdate', sessionId, prior.message.id, prior.message.content, mergedMetadata);
        }
        return;
      }
    }
    if (!ownRunKey && this.findAlreadySurfacedError(sessionId, resolvedError.message)) return;

    const errorMsg = this.store.addMessage(sessionId, {
      type: 'system',
      content: resolvedError.message,
      // 带上 jobId：渲染侧的错误条据此把按钮的动作从「重发上一条用户消息」换成
      // 「重跑那个任务」。⚠️ 文案一律是「重试」（2026-10-19 统一，原「重新运行该任务」），
      // 差别只在动作 —— 重发走的是普通对话轮（continueSession），没有 job 上下文，
      // 引擎不会按 `delivery.mode = announce` 再投一次钉钉——2026-10-13 用户现场问题②③。
      metadata: {
        ...buildRuntimeErrorMetadata(resolvedError),
        ...(typeof payload.jobId === 'string' && payload.jobId
          ? { cronJobId: payload.jobId }
          : {}),
      },
    });
    console.log(
      '[CronRunStatus] cron run failed, surfacing error message.',
      `Session ${sessionId}.`,
      `Job ${typeof payload.jobId === 'string' ? payload.jobId : '(unknown)'}.`,
      `Error ${rawError.slice(0, 200)}`,
    );
    // 落条即登记闸：同一 run 的第二条出口（chat.error，通常晚十几秒）据此只补
    // errorDetail，不再新增一条。
    if (ownRunKey) this.rememberSurfacedCronFailureRun(ownRunKey, sessionId, errorMsg);
    this.emit('message', sessionId, errorMsg);
    this.emit('error', sessionId, resolvedError.message);
  }

  /**
   * [W1-3 预期中断取证] 中断 run 的兜底路径（surfaceDroppedCronRunNotice /
   * reconcileUnsurfacedInterruptedCronRun）开头打一行：这轮失败是否落在最近一次
   * 「应用主动杀网关」的窗口内（expectedInterruptionLedger，单槽 kv，写点在
   * runAppCleanup 头部 / config-sync 硬重启第一行）。纯日志，不改变任何落条与
   * 状态决策——下次 1111 类「引擎重启了一下」报障，这一行直接回答「这次中断
   * 是不是我们自己干的、是哪条退出路径干的」。shouldLogExpectedInterruptionHit
   * 做同条目单次去重（reconcile 是高频轮询路径）。读取 fail-open：台账异常时
   * 静默跳过，主路径行为与现状逐字节一致。
   */
  private logExpectedInterruptionHitIfAny(): void {
    try {
      const entry = readExpectedInterruption(this.store.getDatabase());
      if (!shouldLogExpectedInterruptionHit(entry, Date.now())) return;
      console.log(
        `[CronRunStatus] expected-interruption window hit: cause=${entry!.cause}, trigger=${entry!.trigger}, killedAt=${new Date(entry!.atMs).toISOString()}, gatewaySpawnedAt=${entry!.gatewaySpawnedAtMs != null ? new Date(entry!.gatewaySpawnedAtMs).toISOString() : 'none'}`,
      );
    } catch {
      // 取证日志绝不允许影响兜底路径本体。
    }
  }

  /**
   * 把「这一轮定时任务从未回报过结果」写进会话。
   *
   * 为什么必须写（2026-10-12 客户机实证，会话 da7f4b16「[定时] 查询北京天气」）：
   * 21:35 那轮日志里有 `cron action=started`、任务提示词、`embedded run start`，
   * 之后再无任何 cron 终态。客户端等满追踪窗口（agentTimeoutSeconds 3600 + 宽限
   * 60s = 3660s）后由 isCronRunInFlight 清掉标记，syncChannelSessionRunStatus 随即
   * 把会话从 执行中 静默改回 completed —— 全程一个字都没落到会话里，而输入框上方
   * 错误条的唯一数据源就是转录里的错误消息（见 coworkActiveError 的文件头注释）。
   * 用户守了一个半小时，界面上既没有结果、也没有报错、连「执行中」都自己消失了，
   * 原话：「没有执行中也没有任何返回的正文结果，哪怕是报错也行阿？」
   *
   * 与 surfaceCronRunFailureMessage 的分工：那条处理「引擎给了失败原文」的情况，
   * 走 ERROR_RULES 归类出文案；这条处理**引擎连终态都没给**的情况 —— 没有原文可
   * 归类，所以文案直接取 coworkErrorCronRunNoResult，并显式带上 errorKey：渲染侧
   * hasNamedCause 首行读它，不依赖两份 i18n 表之间的整句比对。
   *
   * 去重沿用 findAlreadySurfacedError：标记在 isCronRunInFlight 里已经被删，这条
   * 路径每个会话至多走到一次；万一别的出口先报过同一句，也不会重复落。
   *
   * @param sessionId 本地会话 id（调用方已确认存在）。
   * @param startedAtMs 这一轮 cron run 开始的时间戳。进程重启丢标记的那种
   *   （cronRunsInFlight 是内存 Map）拿不到，传 undefined —— 此时改为从会话尾部
   *   反查最后一条带 `openclawCronRunSessionKey` 的消息，用它的时间戳当起跑时刻。
   * @param fallbackJobId 归属降级提示。[2026-11-10 会话 5f7d9d94 实锤] 被重启
   *   打断的轮，唤醒条只有 pendingScheduledTaskRun flag、永远等不到回灌补写
   *   runKey，上面的窗口/尾部反查必失败 —— 兜底条从此连 cronJobId 都标不出。
   *   反查失败时改用它：reconcile 路径闸③已用「jobId→会话 + 时间窗 + pending
   *   flag」三条件锁定这一轮的归属；channel-sync 路径解析自手头的 sessionKey。
   *   反查成功时它不参与（反查结果带 run 级信息，更精确）。
   */
  private surfaceDroppedCronRunNotice(
    sessionId: string,
    startedAtMs: number | undefined,
    fallbackJobId?: string | null,
  ): void {
    this.logExpectedInterruptionHitIfAny();
    const content = t(CoworkErrorI18nKey.CronRunNoResult);
    if (this.findAlreadySurfacedError(sessionId, content)) return;

    // [2026-11-07「照杀但补记录」] 先反查这一轮属于哪个 job/run：run 起飞时
    // surfaceCronRunTaskMessage 已把带 openclawCronRunSessionKey 的唤醒 user
    // 消息写进会话（startedAtMs 前后几秒内），从这里能解析出 jobId + runId。
    // 拿到后做两件事：
    //   ① metadata 补 cronJobId —— 渲染侧错误归属（resolveCronJobId 第一优先级
    //      读它）、1106 报障时这条消息连「属于哪个任务」都标不出来；
    //   ② 写 kv 台账（droppedRunLedger）—— CronJobService.listRuns 据此合成
    //      error run 行并进运行历史。被网关重启硬杀的 run 在引擎侧 cron.runs
    //      永远缺行（1106 现场：17:15 那轮 8ae855e6 从未出现），用户翻运行历史
    //      只见 17:01 → 17:30 凭空缺一格。
    //
    // [2026-11-07 补] 「进程重启丢追踪标记」那条路原先维持旧行为（无归属、无台账），
    // 可它恰恰是用户报障的**主要**场景（cronRunsInFlight 是内存 Map，退出应用即清空，
    // syncChannelSessionRunStatus 拿到的 startedAtMs 是 undefined）。1106 现场三个任务
    // 全部走这条路，于是兜底消息不带 cronJobId、台账一行都没写 —— 运行历史里继续缺格。
    // 现在换成从会话**尾部**反查：run 起飞那刻写进会话的唤醒消息还在，取最后一条带
    // openclawCronRunSessionKey 的即可，它的时间戳就是这一轮的起跑时刻，顺带回填给
    // 台账（droppedRunLedger 的 startedAtMs 恒有值）。
    let cronJobId: string | null = null;
    let cronRunId: string | null = null;
    let resolvedStartedAtMs =
      typeof startedAtMs === 'number' && Number.isFinite(startedAtMs) ? startedAtMs : undefined;
    try {
      let hit: { runKey: string; timestamp: number } | null = null;
      if (resolvedStartedAtMs !== undefined) {
        const runKey = this.store.getCronRunKeyFromSessionWindow(
          sessionId,
          resolvedStartedAtMs - 5_000,
          resolvedStartedAtMs + 60_000,
        );
        if (runKey) hit = { runKey, timestamp: resolvedStartedAtMs };
      } else {
        hit = this.store.getLatestCronRunFromSessionTail(sessionId);
      }
      const cronKey = hit ? parseOpenClawCronSessionKey(hit.runKey) : null;
      if (hit && cronKey) {
        cronJobId = cronKey.scheduledTaskId;
        cronRunId = hit.runKey.match(/:run:([^:]+)$/)?.[1] ?? null;
        resolvedStartedAtMs = hit.timestamp;
      }
    } catch {
      // 反查失败不拦兜底消息本身：告知用户「这轮没结果」比归属标签更重要。
    }
    // [2026-11-10] 反查落空且调用方给了归属提示 → 降级采用（见签名注释）。
    // cronRunId 保持 null：台账按 startedAtMs 比对（reconcile 闸④同口径）。
    if (cronJobId === null && fallbackJobId) {
      cronJobId = fallbackJobId;
      console.log(
        '[CronRunStatus] dropped-run notice: run key backfill never happened; attributing by the caller-provided job id.',
        `Session ${sessionId}.`,
        `Job ${cronJobId}.`,
      );
    }

    const errorMsg = this.store.addMessage(sessionId, {
      type: 'system',
      content,
      metadata: {
        error: content,
        errorKey: CoworkErrorI18nKey.CronRunNoResult,
        ...(cronJobId ? { cronJobId } : {}),
      },
    });
    console.log(
      '[CronRunStatus] cron run never reported back; surfacing a dropped-run notice.',
      `Session ${sessionId}.`,
      `Job ${cronJobId ?? '(unknown)'}.`,
      `Run ${cronRunId ?? '(unknown)'}.`,
      `Started ${resolvedStartedAtMs === undefined ? 'unknown' : new Date(resolvedStartedAtMs).toISOString()}.`,
    );
    if (cronJobId && resolvedStartedAtMs !== undefined) {
      try {
        writeDroppedRun(this.store.getDatabase(), {
          jobId: cronJobId,
          runId: cronRunId,
          sessionId,
          startedAtMs: resolvedStartedAtMs,
          errorKey: CoworkErrorI18nKey.CronRunNoResult,
          errorText: content,
        });
        console.log(
          '[CronRunStatus] dropped run recorded into the local run-history ledger.',
          `Job ${cronJobId}.`,
          `Run ${cronRunId ?? '(unknown)'}.`,
        );
      } catch (error) {
        console.warn(
          '[CronRunStatus] failed to record the dropped run into the ledger:',
          cronJobId,
          error,
        );
      }
    }
    this.emit('message', sessionId, errorMsg);
    this.emit('error', sessionId, content);
  }

  /**
   * [2026-11-09] 重启后对账：把「应用退出/重启打断的那轮 cron run」丢掉的失败
   * 播报补回会话。入口是 CronJobService 轮询（deps.onInterruptedRunUnsurfaced，
   * main.ts 装配时指到这里）。
   *
   * 为什么需要它（1109 现场，fengyan Mac，job da45b58e「科技早报」，会话
   * 4c19dcba）：09:47:41 run 起飞 → 09:47:46 用户退出应用（runAppCleanupAndExit
   * → gateway SIGTERM 硬杀，run 无终态、零产出，退出流程把会话置回 idle）→
   * 11:37:18.63 新进程的引擎 startup repair（markInterruptedStartupRun）把该轮标
   * error 并 emitInterruptedRun —— **事件在引擎 bootstrap 阶段发出，早于任何 ws
   * 握手**（客户端 11:37:19.49 才握上），丢了没有任何重放。job.state 是
   * cron.list 拉的（详情页/运行历史看得到「失败 09:47」），会话转录是推的（一个
   * 字没有）—— 测试原话「测试问这个定时任务报错，对话里面怎么没对应显示」。
   *
   * 与相邻三条出口的分工（前两条都不经过本方法也能落条，本方法只补「事件先于
   * ws 连接发出、必丢」这一个洞）：
   *   - surfaceCronRunFailureMessage：cron 终态事件**收到**时（ws 在场）；
   *   - surfaceDroppedCronRunNotice：会话还挂着 执行中 的丢终态兜底（轮询发现
   *     run never reported back）。跨重启场景不成立 —— 退出流程已把会话置回
   *     idle、cronRunsInFlight（内存 Map）也清空了；
   *   - 本方法：会话侧全静默，靠 job.state（拉的）反推这轮失败没报过。
   *
   * 幂等/守卫闸五层，任何一层命中都静默返回（宁可不补也不能重报/谎报）：
   *   ① jobId 找不到现存本地会话（IM 播报任务、会话已回收）—— 不建会话，与
   *      surfaceCronRateLimitRetriesExhausted 同取舍；
   *   ② 会话正在 running —— 可能有新一轮在跑或失败挂在自愈窗口，别抢答；
   *   ③ [lastRunAtMs-5s, +60s] 窗口反查不到该轮的唤醒消息 —— 无法归属
   *      job/run（运行历史仍有失败行，只是不落会话条）；
   *   ④ 已报过：进程内 surfacedCronFailureRuns 互斥闸（同 runId）+ kv
   *      droppedRunLedger（跨进程持久，surfaceDroppedCronRunNotice 落条时写）；
   *   ⑤ 唤醒消息之后已有错误 system 条（事件其实收到了 —— 那条走的是
   *      surfaceCronRunFailureMessage，文案不同但同样是报过）→ 不补；assistant
   *      有正文（run 被杀前已吐过字）→ **改落 CronRunInterruptedByRestart 中断条
   *      而非 CronRunNoResult**（2026-11-11 用户拍板「执行中被退出就要报」；那句
   *      「也没有任何结果」在正文已在眼前的场景是谎话，见
   *      surfaceCronRunInterruptedNotice 的注释）。
   *
   * 落条复用 surfaceDroppedCronRunNotice(sessionId, lastRunAtMs)：CronRunNoResult
   * 文案（与详情页/运行历史 1107 统一口径一字不差）、metadata.cronJobId 归属、
   * kv 台账、emit 全在那一处。会话状态这里置 error（对齐 dropped-run 路径的调用
   * 方 syncChannelSessionRunStatus：状态 + 消息 + 广播三件套）。
   */
  reconcileUnsurfacedInterruptedCronRun(jobId: string, lastRunAtMs: number): void {
    this.logExpectedInterruptionHitIfAny();
    if (!jobId || !Number.isFinite(lastRunAtMs)) return;
    if (!this.channelSessionSync) return;

    // ① jobId → 现存本地会话（不建）。
    const sessionId = this.channelSessionSync.findCronSessionIdByJobId(jobId);
    if (!sessionId) {
      console.log(
        '[CronRunStatus] interrupted-run reconcile: no local session for the job; skipping.',
        `Job ${jobId}.`,
      );
      return;
    }

    // ② 会话还在跑（或失败挂在自愈窗口）→ 别抢答。
    const session = this.store.getSession(sessionId);
    if (!session) return;
    if (session.status === 'running') {
      console.log(
        '[CronRunStatus] interrupted-run reconcile: the session is currently running; skipping.',
        `Session ${sessionId}.`,
        `Job ${jobId}.`,
      );
      return;
    }

    // ③ 窗口反查该轮的唤醒消息，拿 run 身份。
    const runKey = this.store.getCronRunKeyFromSessionWindow(
      sessionId,
      lastRunAtMs - 5_000,
      lastRunAtMs + 60_000,
    );
    let runId: string | null = null;
    if (runKey) {
      runId = runKey.match(/:run:([^:]+)$/)?.[1] ?? null;
    } else {
      // [2026-11-10 会话 5f7d9d94 实锤] 引擎 cron started 事件不带 runId，
      // resolveOpenClawCronRunHistoryKey 造不出 run 级 key —— run 起飞那一刻
      // surfaceCronRunTaskMessage 写进会话的唤醒条就只有 pendingScheduledTaskRun
      // flag；runKey 全靠**收尾后的** chat.history 回灌补写（match=local）。
      // 被重启打断的轮收尾从未发生，回灌一次也不会跑，唤醒条永远无 key，
      // 这层闸对它必拦 —— 823f06617 的补偿在「退出再重进」场景整体失效。
      // 降级：窗口内改认 pending 唤醒条。归属安全性足够 —— jobId → 本地会话
      // 已由 ① 锁定，时间窗 + flag 双条件定位这一轮；runId 缺席时 ④ 层台账按
      // startedAtMs 兜底比对（代码已支持），⑤ 层判据不依赖 key。窗口内连
      // pending 唤醒条都没有才维持不补（宁缺勿错，那说明这轮不属于此会话）。
      const windowMessages = this.store.getSessionMessagesFrom(sessionId, lastRunAtMs - 5_000);
      const hasPendingWakeInWindow = (windowMessages ?? []).some(
        message => message.timestamp <= lastRunAtMs + 60_000
          && message.type === 'user'
          && isRecord(message.metadata)
          && message.metadata[PENDING_SCHEDULED_TASK_RUN_FLAG] === true,
      );
      if (!hasPendingWakeInWindow) {
        console.log(
          '[CronRunStatus] interrupted-run reconcile: no wake message in the run window; skipping.',
          `Session ${sessionId}.`,
          `Job ${jobId}.`,
          `Started ${new Date(lastRunAtMs).toISOString()}.`,
        );
        return;
      }
      console.log(
        '[CronRunStatus] interrupted-run reconcile: wake message has no run key (run interrupted before backfill); using the pending wake as the anchor.',
        `Session ${sessionId}.`,
        `Job ${jobId}.`,
        `Started ${new Date(lastRunAtMs).toISOString()}.`,
      );
    }

    // ④ 已报过：进程内闸 + kv 台账（跨进程）。
    if (runId && this.surfacedCronFailureRuns.get(runId)) {
      console.log(
        '[CronRunStatus] interrupted-run reconcile: this run already surfaced in-process; skipping.',
        `Session ${sessionId}.`,
        `Job ${jobId}.`,
        `Run ${runId}.`,
      );
      return;
    }
    try {
      const ledgerHasRun = listDroppedRuns(this.store.getDatabase(), jobId)
        .some(entry => (runId ? entry.runId === runId : entry.startedAtMs === lastRunAtMs));
      if (ledgerHasRun) {
        console.log(
          '[CronRunStatus] interrupted-run reconcile: this run already recorded in the dropped-run ledger; skipping.',
          `Session ${sessionId}.`,
          `Job ${jobId}.`,
          `Run ${runId ?? '(unknown)'}.`,
        );
        return;
      }
    } catch {
      // 台账读不了（库异常）不拦补偿本身 —— 后面还有第 ⑤ 层守卫。
    }

    // ⑤ 唤醒消息之后已报过（错误条）或已吐过字（半截产出）→ 不补。
    const messagesAfterWake = this.store.getSessionMessagesFrom(sessionId, lastRunAtMs - 5_000);
    if (messagesAfterWake) {
      const hasErrorNotice = messagesAfterWake.some(message => {
        if (message.type !== 'system') return false;
        const metadata = isRecord(message.metadata) ? message.metadata : {};
        return typeof metadata.error === 'string' && metadata.error.trim() !== ''
          || typeof metadata.errorKey === 'string' && metadata.errorKey.trim() !== '';
      });
      if (hasErrorNotice) {
        console.log(
          '[CronRunStatus] interrupted-run reconcile: an error notice already follows the wake message; skipping.',
          `Session ${sessionId}.`,
          `Job ${jobId}.`,
        );
        return;
      }
      const hasAssistantOutput = messagesAfterWake.some(
        message => message.type === 'assistant' && message.content.trim() !== '',
      );
      if (hasAssistantOutput) {
        // [2026-11-11 用户拍板] 「执行中被退出」必须报，不能因为有半截产出就静默
        // （1111 现场会话 64d252ae / job 955dccb3：run 起飞 6 秒、模型流式吐了字、
        // 退出硬杀，重进后这条分支静默 —— 会话里只有 turn 头的「已完成 · 4s」，
        // 用户原话「属于还在执行中，我退出了，这块定时任务就要报错」）。
        // 但不能落 CronRunNoResult（surfaceDroppedCronRunNotice 那句「也没有任何
        // 结果」在正文已在眼前的场景是谎话）—— 改落 CronRunInterruptedByRestart：
        // 文案如实（被重启中断、需重跑）、key 现成（i18n / 渲染侧 / RESTART_WINDOW
        // 判据全部复用）。幂等：落条后下一轮 reconcile 的 hasErrorNotice 检查（本
        // 方法同层前半，system 行可见性 2026-11-11 已修）会拦下，不重报。
        console.log(
          '[CronRunStatus] interrupted-run reconcile: the interrupted run had partial output; surfacing the restart-interrupted notice (NoResult copy would lie about the output).',
          `Session ${sessionId}.`,
          `Job ${jobId}.`,
        );
        this.surfaceCronRunInterruptedNotice(sessionId, jobId);
        return;
      }
    }

    console.log(
      '[CronRunStatus] interrupted-run reconcile: the failure broadcast was lost before the ws handshake; surfacing it now.',
      `Session ${sessionId}.`,
      `Job ${jobId}.`,
      `Run ${runId ?? '(unknown)'}.`,
      `Started ${new Date(lastRunAtMs).toISOString()}.`,
    );
    this.store.updateSession(sessionId, { status: 'error' });
    this.emitSessionStatus(sessionId, 'error');
    // fallbackJobId：见 surfaceDroppedCronRunNotice 签名注释 —— 被打断轮的唤醒条
    // 没有 runKey 可反查（回灌从未发生），闸①/③已锁定归属，直接把 jobId 传下去。
    this.surfaceDroppedCronRunNotice(sessionId, lastRunAtMs, jobId);
    this.notifySessionsChanged(sessionId);
  }

  /**
   * [2026-11-11 用户拍板] 「执行中被退出」的半截产出场景专用：reconcile 闸⑤ 后半
   * 检出 assistant 有字时调这里落一条中断报错条，替代原先的静默跳过。
   *
   * 为什么不落 CronRunNoResult（surfaceDroppedCronRunNotice）：那句「也没有任何
   * 结果」在正文已落库的场景是谎话；也不复用 surfaceCronRunFailureMessage：这里
   * 没有引擎失败原文可归类（事件早于 ws 握手必丢，reconcile 靠 job.state 反推），
   * 文案/成因我们自己都知道 —— 被重启打断 —— 直接用 CronRunInterruptedByRestart
   * 的现成文案与 key（i18n、渲染侧错误条、RESTART_WINDOW 判据全复用）。
   *
   * 与本文件其它出口的幂等关系：落条后，同轮再进 reconcile 时闸⑤ 前半的
   * hasErrorNotice（system 行可见性 2026-11-11 修好）能看见这条 system 而拦下；
   * 本方法自己再过一道 findAlreadySurfacedError（防止与 ws 在场那侧出口的
   * surfaceCronRunFailureMessage 同轮重复 —— 那条文案与本条一字不差）。
   * 不写 kv droppedRunLedger：引擎 startup repair 已给该 run 落了 receipt
   * （status=interrupted），运行历史不缺行，合成会双记。
   *
   * @param sessionId 本地会话 id（调用方已确认存在且非 running）。
   * @param cronJobId 归属任务（reconcile 闸① 拿到的 jobId）；渲染侧错误条据此把
   *                  按钮动作换成「重跑那个任务」。
   */
  private surfaceCronRunInterruptedNotice(sessionId: string, cronJobId: string | null): void {
    const content = t(CoworkErrorI18nKey.CronRunInterruptedByRestart);
    if (this.findAlreadySurfacedError(sessionId, content)) return;

    const errorMsg = this.store.addMessage(sessionId, {
      type: 'system',
      content,
      metadata: {
        error: content,
        errorKey: CoworkErrorI18nKey.CronRunInterruptedByRestart,
        ...(cronJobId ? { cronJobId } : {}),
      },
    });
    console.log(
      '[CronRunStatus] interrupted run had partial output; surfacing the restart-interrupted notice.',
      `Session ${sessionId}.`,
      `Job ${cronJobId ?? '(unknown)'}.`,
    );
    this.store.updateSession(sessionId, { status: 'error' });
    this.emitSessionStatus(sessionId, 'error');
    this.emit('message', sessionId, errorMsg);
    this.emit('error', sessionId, content);
    this.notifySessionsChanged(sessionId);
  }

  /**
   * 这一轮 cron run **跑完了、引擎报 ok**，客户端也已经按成功结算成 completed ——
   * 但延迟同步历史回来发现一个字的产出都没有。把状态改回 error 并说清原因，
   * 不让界面上留一个「已完成」却空空如也的会话。
   *
   * 为什么必须在**这里**补（2026-10-15 用户报障，会话 d9d12f67，job 7a8de524
   * 「科技早报」）：
   *   11:08:27.582 [CronRunStatus] cron run finished … Status running -> completed.
   *   11:09:11.557 [CronHistorySync] empty history - sessionId: d9d12f67…
   * 定时任务页写「已完成 · 22s」，会话里没有正文。用户原话：「任务你说完成，
   * 应该有结果，但是现在没返回结果懂么？」
   *
   * 成因是**结算顺序**，不是某个分支写错了：finished 事件一到，markCronSessionFinished
   * 就立刻写 completed（那是唯一能拿到 cron 终态的时机，等不了），而「这一轮到底吐没吐字」
   * 只有拉过 gateway 的 chat.history 才知道 —— 两者隔着 CRON_DELIVERY_SYNC_DELAY_MS 的
   * 延迟。拉到空的时候状态早落地了，此前没有任何代码回头改。
   *
   * 为什么判据是「拉不到产出」而不是引擎的 status：引擎报的是 `status:'ok'`，它只看这一轮
   * 跑没跑完、不看模型吐了几个字；用户的口径是后者。引擎那条 ok 已经在
   * markCronSessionFinished 里用于结算，这里只负责补上它看不到的那一半。
   *
   * 与相邻两条出口的分工（三条都归 CoworkErrorI18nKey，各管一段）：
   *   - surfaceCronRunFailureMessage：引擎给了失败原文 → 归类出文案；
   *   - surfaceDroppedCronRunNotice：引擎连终态都没给 → 等满追踪窗口后补判「没跑完」；
   *   - 本条：终态有了、引擎说成功了，**跑完了但没有结果**。
   *
   * 只接管**这一轮刚被标成 completed** 的会话：error / running 各有其主 —— 尤其 running，
   * 说明用户已经在里面又发了一轮，抢它的状态会把新那轮结算掉。这同时天然幂等：同一次 run
   * 可能同步多次（cursor 每轮都重拉），第二次进来时状态已经是 error，直接返回，不会重复落消息。
   *
   * @param sessionId 本地会话 id（调用方已确认存在）。
   * @param sessionKey 本轮 cron 的 sessionKey，仅用于日志。
   * @param source 哪个判据先发现的（`empty-history` / `no-run-entries`），仅用于日志。
   */
  private settleCronRunWithoutOutput(
    sessionId: string,
    sessionKey: string,
    source: 'empty-history' | 'no-run-entries',
  ): void {
    const session = this.store.getSession(sessionId);
    if (!session) return;
    if (session.status !== 'completed') return;

    // 暂停收的轮不按「没产出」报（2026-11-07，与 settleCronRunDisabledByOperator
    // 配套）：操作者停用任务 → run 被取消 → 引擎转录里这轮常常拉不回条目 ——
    // 空历史是**取消的副作用**，不是故障。再翻成 error + 落一条「没有产出」，
    // 等于给同一轮装两个失败判词。
    // 判据见 sessionTailHasCronDisabledNotice（结构化 errorKey，非文案比对）。
    // ⚠️ 2026-11-17 起暂停出口写 error（左侧列表红叉），新数据在上面
    // `status !== 'completed'` 就早退了；这条排除继续服务**存量**会话（1117 之前
    // 落成 completed + 暂停通知的历史数据）。别因为「新数据走不到」就删。
    if (this.sessionTailHasCronDisabledNotice(sessionId)) return;

    const content = t(CoworkErrorI18nKey.CronRunNoOutput);
    if (this.findAlreadySurfacedError(sessionId, content)) return;

    this.store.updateSession(sessionId, { status: 'error' });
    const errorMsg = this.store.addMessage(sessionId, {
      type: 'system',
      content,
      metadata: { error: content, errorKey: CoworkErrorI18nKey.CronRunNoOutput },
    });
    console.log(
      '[CronRunStatus] cron run produced no output; completed -> error.',
      `Session ${sessionId}.`,
      `SessionKey ${sessionKey}.`,
      `Source ${source}.`,
    );
    this.emitSessionStatus(sessionId, 'error');
    this.emit('message', sessionId, errorMsg);
    this.emit('error', sessionId, content);
    this.notifySessionsChanged(sessionId);
  }

  /**
   * 定时任务撞上游限流、**自动重试额度已用尽** → 往会话写一条「请换模型」的提示。
   *
   * 为什么要有这条（2026-10-19 客户机现场，会话里的 kimi-k2.6「[定时] 今天的科技动态」）：
   * 任务钉的是用户**自己选的**模型，客户端不会替他换（纪律见
   * cronJobService.maybeScheduleRateLimitRetry 的文件注释），所以那条链路的兜底只有
   * 「等 5 分钟原样重跑，最多 3 次」。三次都撞在同一堵墙上之后，原先只
   * `console.warn` 一句就交回调度周期 —— 每次重试失败写下的都是
   * `coworkErrorRateLimit`（「访问流量太密集啦，短暂等待后重试，或者切换其他模型」）。
   * 用户读到的最后一句话是在劝他**再试一次**，可那正是刚刚自动做过三遍、且已知不灵的
   * 那件事。用户口径（原话）：「先自动重试3次，失败再友好提示」，提示要「说清状况 +
   * 建议换模型」。
   *
   * 与另外三条 cron 失败出口的分工（都在本文件）：
   *   - surfaceCronRunFailureMessage：引擎给了失败原文 → ERROR_RULES 归类出文案；
   *   - surfaceDroppedCronRunNotice：引擎连终态都没给 → 补一条「这一轮丢了」；
   *   - settleCronRunWithoutOutput：跑完了但一个字产出都没有；
   *   - 本条：**客户端自己那条重试链路走完了**，引擎那边其实每轮都正常报过失败
   *     （所以会话里早有 `coworkErrorRateLimit` 的条），这条是补一个结论。
   *
   * 入口只有 CronJobService 的 deps.onRateLimitRetriesExhausted —— 它是重试账本
   *（rateLimitRetries）唯一的持有者，也就只有它知道「额度真的用完了」。三处判定条件
   * 缺一不可：① 这一轮确实是限流失败；② 账上已经用掉 3 次；③ 本方法是**已结算**的
   *（countedRunAtMs 挡住 15s 轮询的重复观察），所以这里不必再做「同一次失败只写一条」
   * 的账 —— findAlreadySurfacedError 那层去重只是防线，不是主判据。
   *
   * 会话从哪来：**没有 sessionKey 可用**（这一刻不在处理任何 cron 事件），所以走
   * channelSessionSync.findCronSessionIdByJobId 按 jobId 找现存的本地会话；播报到 IM
   * 的任务、或本地会话已被回收的任务，该方法返回 null，本条静默跳过 —— 不建会话、
   * 不碰 IM。
   *
   * 为什么**不**顺带把会话状态改成 error：这一轮失败早就由限流那条出口结算过了
   *（会话状态、定时任务页的失败计数都在那条路上），这里只是补一句人能读懂的话；
   * 再动一次状态会把「重试期间」的中间态覆盖成终态。同理也不带 errorDetail ——
   * 模型、HTTP 码那些技术细节在限流那条条目的「技术详情」里已经全有了。
   */
  surfaceCronRateLimitRetriesExhausted(jobId: string): void {
    const normalizedJobId = jobId.trim();
    if (!normalizedJobId) return;

    const sessionId = this.channelSessionSync.findCronSessionIdByJobId(normalizedJobId);
    if (!sessionId) return;

    this.writeRateLimitExhaustedNotice(sessionId, normalizedJobId);
  }

  /**
   * BUG-004（2026-11-03）：超时自动重试额度用尽 → 往该任务的会话里补一条说清状况的
   * 中性提示。与 surfaceCronRateLimitRetriesExhausted **完全同构**（形态、理由、取舍
   * 全抄那条，见其注释）：CronJobService 的超时账本（timeoutRetryAttempts）是唯一
   * 知道「额度真的用完了」的地方，它经 deps.onTimeoutRetriesExhausted 唤起本方法；
   * 会话按 jobId 找，播报 IM 的任务 / 本地会话已回收的任务静默跳过。
   *
   * 这条是**补一个结论**，不是报错：重试期间每一轮的失败早由各自的出口落过
   * （超时文案见 surfaceCronRunFailureMessage 的 BUG-004 分支），任务状态、运行
   * 历史、失败计数都在那条路上 —— 这里只说「客户端这边能做的都做完了」。
   * 会话 status 与 IM 都刻意不动，理由与限流那条一字不差。
   */
  surfaceCronTimeoutRetriesExhausted(jobId: string): void {
    const normalizedJobId = jobId.trim();
    if (!normalizedJobId) return;

    const sessionId = this.channelSessionSync.findCronSessionIdByJobId(normalizedJobId);
    if (!sessionId) return;

    this.writeTimeoutExhaustedNotice(sessionId, normalizedJobId);
  }

  /** 超时重试用尽那条的落库（形态抄 writeRateLimitExhaustedNotice，理由同源）。 */
  private writeTimeoutExhaustedNotice(
    sessionId: string,
    cronJobId: string,
  ): void {
    const content = t(CoworkErrorI18nKey.CronTimeoutRetriesExhausted);
    if (this.findAlreadySurfacedError(sessionId, content)) return;

    const errorMsg = this.store.addMessage(sessionId, {
      type: 'system',
      content,
      metadata: {
        error: content,
        errorKey: CoworkErrorI18nKey.CronTimeoutRetriesExhausted,
        cronJobId,
      },
    });
    console.log(
      '[CronRunStatus] timeout retry budget exhausted, surfacing the final notice.',
      `Session ${sessionId}.`,
      `Job ${cronJobId}.`,
    );
    this.emit('message', sessionId, errorMsg);
    this.emit('error', sessionId, content);
    this.notifySessionsChanged(sessionId);
  }

  /**
   * [2026-11-16] Auto 兜底介入 → 往该任务的会话里补一条中性提示。与
   * surfaceCronTimeoutRetriesExhausted 完全同构（形态、理由、取舍全抄那条，见其
   * 注释）：CronJobService 的失败跳变观察是唯一知道「连续失败真的到了 3 次」的
   * 地方，它经 deps.onAutoFallbackEngaged 唤起本方法；会话按 jobId 找，播报
   * IM 的任务 / 本地会话已回收的任务静默跳过。
   *
   * 这条是**说一个转变**（从下一轮起自动换模型跑、成功换回），不是报错：三次
   * 失败各有出口，任务状态 / 错误条 / 运行历史 / 失败计数都在那条路上。会话
   * status 与 IM 刻意不动，理由与超时那条一字不差。
   */
  surfaceCronAutoFallbackEngaged(jobId: string): void {
    const normalizedJobId = jobId.trim();
    if (!normalizedJobId) return;

    const sessionId = this.channelSessionSync.findCronSessionIdByJobId(normalizedJobId);
    if (!sessionId) return;

    this.writeAutoFallbackEngagedNotice(sessionId, normalizedJobId);
  }

  /** Auto 兜底介入那条的落库（形态抄 writeTimeoutExhaustedNotice，理由同源）。 */
  private writeAutoFallbackEngagedNotice(
    sessionId: string,
    cronJobId: string,
  ): void {
    const content = t(CoworkErrorI18nKey.CronAutoFallbackEngaged);
    if (this.findAlreadySurfacedError(sessionId, content)) return;

    const noticeMsg = this.store.addMessage(sessionId, {
      type: 'system',
      content,
      metadata: {
        error: content,
        errorKey: CoworkErrorI18nKey.CronAutoFallbackEngaged,
        cronJobId,
      },
    });
    console.log(
      '[CronRunStatus] auto model fallback engaged, surfacing the notice.',
      `Session ${sessionId}.`,
      `Job ${cronJobId}.`,
    );
    this.emit('message', sessionId, noticeMsg);
    this.emit('error', sessionId, content);
    this.notifySessionsChanged(sessionId);
  }

  /**
   * [2026-11-16] Auto 兜底也没救回来（6 连败，任务开关已由 CronJobService 拨到
   * 关闭）→ 往会话补一条结论。与 surfaceCronTimeoutRetriesExhausted 同构：只补
   * 结论、不动状态（六轮失败各有出口），会话按 jobId 找，找不到静默跳过。
   */
  surfaceCronAutoFallbackExhausted(jobId: string): void {
    const normalizedJobId = jobId.trim();
    if (!normalizedJobId) return;

    const sessionId = this.channelSessionSync.findCronSessionIdByJobId(normalizedJobId);
    if (!sessionId) return;

    this.writeAutoFallbackExhaustedNotice(sessionId, normalizedJobId);
  }

  /** Auto 兜底用尽那条的落库（形态同上，理由同源）。 */
  private writeAutoFallbackExhaustedNotice(
    sessionId: string,
    cronJobId: string,
  ): void {
    const content = t(CoworkErrorI18nKey.CronAutoFallbackExhausted);
    if (this.findAlreadySurfacedError(sessionId, content)) return;

    const noticeMsg = this.store.addMessage(sessionId, {
      type: 'system',
      content,
      metadata: {
        error: content,
        errorKey: CoworkErrorI18nKey.CronAutoFallbackExhausted,
        cronJobId,
      },
    });
    console.log(
      '[CronRunStatus] auto model fallback exhausted (task disabled), surfacing the final notice.',
      `Session ${sessionId}.`,
      `Job ${cronJobId}.`,
    );
    this.emit('message', sessionId, noticeMsg);
    this.emit('error', sessionId, content);
    this.notifySessionsChanged(sessionId);
  }

  /**
   * BUG-007（2026-11-03）：按时间窗查某次 cron run 实际用的模型（本地会话消息侧）。
   *
   * 背景：引擎 run entry 的 `model` 只在正路 finalize 写入，重试轮 / 恢复轮可以缺；
   * 而本地会话消息的模型标签是全的（`chat.final-persist` / `usage-event` /
   * `cron-history-reconcile` 三个写入方都收敛到「实际产出模型优先」——见
   * syncUsageMetadata 里「The reported model wins on purpose」的注释）。运行历史
   * 的「模型列」为空时由 CronJobService 用本方法回填，窗口两侧的容差在那里定
   * （RUN_MODEL_WINDOW_LEAD/LAG_MS）。
   *
   * 取窗口内**最后一条**带模型标签的 assistant 消息（从后往前找）——一轮 run 的
   * final 消息在最尾；中间被工具轮换过模型的话，最后一次写入的就是实际生效的。
   * 窗口内一条都找不到 / 会话不存在 → null（调用方宁缺勿错）。
   */
  getCronRunModelFromSessionWindow(
    sessionId: string,
    startedAtMs: number,
    finishedAtMs: number,
  ): string | null {
    if (!sessionId || !Number.isFinite(startedAtMs) || !Number.isFinite(finishedAtMs)) return null;
    let messages;
    try {
      // 全量读，走与 cron-history 对账同一条链（getAllConversationMessages），
      // 不受 30 条内存页窗口的影响。
      messages = this.store.getAllConversationMessages(sessionId);
    } catch {
      return null;
    }
    if (!Array.isArray(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (!message || message.type !== 'assistant') continue;
      if (message.timestamp < startedAtMs || message.timestamp > finishedAtMs) continue;
      const model = (message.metadata as Record<string, unknown> | undefined)?.model;
      if (typeof model === 'string' && model.trim()) return model;
    }
    return null;
  }

  /**
   * [2026-11-16] 空产出补跑已接管的 cron run runId（读侧过滤用，语义见
   * cronEmptyRunSupersededRunIds 字段注释）。注入给 CronJobService 的
   * listRuns/listAllRuns：这些主轮不进历史列表——补跑轮才是这轮任务的交付行。
   */
  getCronEmptyRunSupersededRunIds(): ReadonlySet<string> {
    return this.cronEmptyRunSupersededRunIds;
  }

  /**
   * 往指定会话写「额度用尽」那条。
   *
   * 2026-10-19 返回值收成 void：唯一读它的是开发构建那个调试面板，面板已随那一轮调试
   * 一起删掉；生产调用点本来就是「发出去就不管」。留着那个结构只会让人以为还有人在读。
   * `cronJobId` 随之变成必填 —— 生产这条路上**一定**知道是哪个任务（它就是被 jobId
   * 找过来的），原来那个「可能是 null」的口子只服务于调试面板。
   */
  private writeRateLimitExhaustedNotice(
    sessionId: string,
    cronJobId: string,
  ): void {
    const content = t(CoworkErrorI18nKey.CronRateLimitExhausted);
    if (this.findAlreadySurfacedError(sessionId, content)) return;

    const errorMsg = this.store.addMessage(sessionId, {
      type: 'system',
      content,
      // cronJobId 眼下**没有消费方** —— 这条消息被 coworkActiveError 的
      // CONVERSATION_ONLY_ERROR_KEYS 挡在错误条之外（2026-10-19 用户要的格式是
      // 对话流里那张卡片），而它原本的用途就是错误条上那个「重跑任务」的按钮
      //（文案是「重试」）。
      // 留着是为了这条消息哪天回到错误条上时还认得出是哪个任务。
      metadata: {
        error: content,
        errorKey: CoworkErrorI18nKey.CronRateLimitExhausted,
        cronJobId,
      },
    });
    console.log(
      '[CronRunStatus] rate-limit retry budget exhausted, surfacing switch-model notice.',
      `Session ${sessionId}.`,
      `Job ${cronJobId}.`,
    );
    this.emit('message', sessionId, errorMsg);
    this.emit('error', sessionId, content);
    this.notifySessionsChanged(sessionId);
  }

  /**
   * cron 无人值守 run 判成静默完成（模型交白卷、引擎报成功）→ 同模型原样补跑一轮。
   *
   * 2026-11-12 用户拍板（灰度包「英语学习」报障，大白话原话「没出结果，补跑啊？」）：
   * 内容型任务每轮都该有产出，空产出大概率是模型当轮把「没有新内容」误套到了内容
   * 任务上——静默提示只做事后解说，补跑一轮才是对症处置。补跑走的是
   * cronEmptyRunRetryDelegate → main.ts 的 runJob（与超时重试 BUG-004 同一入口、
   * 同语义：**不换模型**，2026-11-12 换模型链路已整体删除）。
   *
   * 预算（CRON_EMPTY_RUN_RETRY_MAX_ATTEMPTS = 1）：连续空产出只补 1 次。补跑那轮
   * 还空（模型铁了心不干活）就别无限刷——落静默提示、等下个调度周期。某轮真有产出
   * 时账本清零（handleChatFinal 尾部，与 timeoutRetryAttempts 的成功清零同构）。
   *
   * 返回 true = 已受理补跑（调用方不落静默提示；新一轮 started/final 会自己写内容
   * 进会话）；false = 不补（委托未接线 / jobId 解析不出 / 预算已耗尽 / 受理失败），
   * 调用方回落原有静默提示。受理失败不扣预算——引擎没起时 runJob 抛错，这一轮空
   * 产出还没被「补跑过」，下次该照样有机会。
   */
  private maybeAutoRetrySilentCronRun(sessionId: string, sessionKey: string, runId?: string): boolean {
    const delegate = this.cronEmptyRunRetryDelegate;
    if (!delegate) return false;
    const jobId = parseUnattendedCronRunSessionKey(sessionKey)?.jobId;
    if (!jobId) return false;
    // [2026-11-18] runId 以参数为准、sessionKey 的 `:run:` 后缀兜底（chat.final 的
    // turn.runId 与 run key 同源；两者都缺席时按「同一轮」保守处理，不重置）。
    // 后缀提取两形态通吃（agent:…:cron:…:run:x / cron:…:run:x）。
    const sessionKeyRunSuffix = sessionKey.includes(':run:')
      ? (sessionKey.split(':run:').pop()?.trim() || null)
      : null;
    const effectiveRunId = runId ?? sessionKeyRunSuffix ?? null;

    // [2026-11-18] 预算按 run 重置（判据三件套见字段注释）：预算已花、但这次空跑的
    // 是**另一条** run（下一个调度槽位，不是花掉预算的那条、也不是我们 spawn 的
    // 补跑轮）→ 重置。死锁现场：job d0eb3a45 早上花掉预算后，08:00–08:35 连续 8 个
    // 整点槽位零补跑零投递（「被吃了」）；旧语义预算只在「有产出」时清零，而预算
    // 耗尽恰恰导致永远没有补跑去产出。每轮只补 1 次的语义不变（补跑轮自己空跑
    // 不重置，防无限链）。
    const spentRunId = this.cronEmptyRunRetrySpentRunIds.get(jobId) ?? null;
    const isOwnRetryChild = effectiveRunId != null
      && this.cronEmptyRunRetryChildRunIds.has(effectiveRunId);
    if (
      (this.cronEmptyRunRetryAttempts.get(jobId) ?? 0) > 0
      && !isOwnRetryChild
      && effectiveRunId !== spentRunId
    ) {
      this.cronEmptyRunRetryAttempts.delete(jobId);
      console.debug(
        '[OpenClawRuntime] a new scheduled cron run came up empty; resetting the empty-run retry budget for this run.',
        `jobId=${jobId}`,
        `runId=${effectiveRunId ?? 'unknown'}`,
        `previousSpentRun=${spentRunId ?? 'unknown'}`,
      );
    }

    const attempts = this.cronEmptyRunRetryAttempts.get(jobId) ?? 0;
    if (attempts >= OpenClawRuntimeAdapter.CRON_EMPTY_RUN_RETRY_MAX_ATTEMPTS) {
      console.debug(
        '[OpenClawRuntime] silent cron run retry budget already spent; surfacing the notice as before.',
        `jobId=${jobId}`,
        `runId=${runId ?? 'unknown'}`,
        `attempts=${attempts}`,
      );
      return false;
    }

    const attempt = attempts + 1;
    this.cronEmptyRunRetryAttempts.set(jobId, attempt);
    // [2026-11-18] 记下花掉预算的 run（重置判据①）与补跑轮识别标记（判据③）：
    // 下一个同 job 的 started 事件在窗内到达即被认作本轮的补跑轮（见
    // classifyCronEmptyRunRetryChild）。
    if (effectiveRunId) {
      this.cronEmptyRunRetrySpentRunIds.set(jobId, effectiveRunId);
    }
    this.cronEmptyRunRetryAwaitingChild = { jobId, atMs: Date.now() };
    // [2026-11-16] 记下被接管的主轮 runId：运行历史把这一行隐掉，补跑轮作为
    // 这轮任务的唯一交付行（见 cronEmptyRunSupersededRunIds 的注释）。
    if (runId) {
      this.cronEmptyRunSupersededRunIds.add(runId);
    }
    // 会话置回 running：补跑轮的 started 事件未必到得了（归属解析/事件竞态都有
    // 先例），别让侧边栏在「已完成→running」之间闪一个错误中间态。补跑失败时
    // surfaceSilentCronCompletion 那条出口自己会把状态收回 completed。
    // 2026-11-13 18:30 实测补的广播：updateSession 只改主进程 store，renderer
    // 的会话状态全靠 sessionStatus 事件驱动。原先这里置了 running 却不广播，
    // 而随后补跑轮 started 事件到 markCronSessionRunning 时又因「本地已 running」
    // 早退（不重复广播）——renderer 在整个补跑窗口（本次 16s）都停在第一轮的
    // 「已完成 · 5s 啥都没有」上，直到补跑产出落库才被动刷出来。置回 running 必须
    // 连带把状态推出去，和 markCronSessionRunning 的三件套对齐。
    this.store.updateSession(sessionId, { status: 'running' });
    this.emitSessionStatus(sessionId, 'running');
    this.notifySessionsChanged(sessionId);
    console.log(
      '[OpenClawRuntime] a silent unattended cron run produced nothing; re-running the job on the same model.',
      `sessionId=${sessionId}`,
      `jobId=${jobId}`,
      `runId=${runId ?? 'unknown'}`,
      `attempt=${attempt}/${OpenClawRuntimeAdapter.CRON_EMPTY_RUN_RETRY_MAX_ATTEMPTS}`,
    );
    void delegate(jobId).then(accepted => {
      if (!accepted) {
        console.warn(
          '[OpenClawRuntime] silent cron run re-run was not accepted by the job service; falling back to the silent-completion notice.',
          `sessionId=${sessionId}`,
          `jobId=${jobId}`,
        );
        // 受理失败：不扣预算（这笔没花出去），这一轮回落静默提示。主轮也从
        // 「被接管」集合里摘出来——它要重新作为历史里的一行（带静默提示）。
        this.cronEmptyRunSupersededRunIds.delete(runId ?? '');
        this.cronEmptyRunRetryAttempts.set(jobId, attempts);
        // [2026-11-18] 花费记录与补跑轮识别标记一并回滚（没 spawn 出去就没有
        // child 可认；spent 记录留着会让下一轮的「新 run」判据失真）。
        this.cronEmptyRunRetrySpentRunIds.delete(jobId);
        if (this.cronEmptyRunRetryAwaitingChild?.jobId === jobId) {
          this.cronEmptyRunRetryAwaitingChild = null;
        }
        if (this.store.getSession(sessionId)) {
          this.store.updateSession(sessionId, { status: 'completed' });
          // 回摆同样要广播（与上面置 running 的修复同因）：不推 sessionStatus，
          // renderer 会永远停在 running。
          this.emitSessionStatus(sessionId, 'completed');
          this.surfaceSilentCronCompletion(sessionId, sessionKey, runId);
        }
      }
    }).catch(error => {
      console.warn('[OpenClawRuntime] silent cron run re-run delegate threw:', jobId, error);
      // 同 then 分支的受理失败：主轮不被接管，回静默提示、历史恢复成行。
      this.cronEmptyRunSupersededRunIds.delete(runId ?? '');
      this.cronEmptyRunRetryAttempts.set(jobId, attempts);
      this.cronEmptyRunRetrySpentRunIds.delete(jobId);
      if (this.cronEmptyRunRetryAwaitingChild?.jobId === jobId) {
        this.cronEmptyRunRetryAwaitingChild = null;
      }
      if (this.store.getSession(sessionId)) {
        this.store.updateSession(sessionId, { status: 'completed' });
        // 同上：回摆 completed 必须广播，renderer 才能跟上。
        this.emitSessionStatus(sessionId, 'completed');
        this.surfaceSilentCronCompletion(sessionId, sessionKey, runId);
      }
    });
    return true;
  }

  /**
   * [2026-11-18] 把「补跑受理之后第一条同 job 的 started 事件」认作本轮 spawn 的
   * 补跑轮，记下它的 runId（判据③，见 cronEmptyRunRetryAwaitingChild 字段注释）。
   * 补跑轮自己的空跑不重置预算（防「补跑空→再补」的无限链）。调用点是
   * markCronSessionRunning —— started 事件一到这里、surface 唤醒条之后立刻分类。
   *
   * 惰性清理：childRunIds 只保留最近 1 小时的记录（每个补跑轮一条，量级极小）。
   */
  private classifyCronEmptyRunRetryChild(jobId: string | null, runKey: string | null): void {
    const awaiting = this.cronEmptyRunRetryAwaitingChild;
    if (!awaiting || awaiting.jobId !== jobId) return;
    this.cronEmptyRunRetryAwaitingChild = null;
    if (Date.now() - awaiting.atMs > OpenClawRuntimeAdapter.CRON_EMPTY_RUN_RETRY_CHILD_WINDOW_MS) {
      return;
    }
    // runId 提取不能走 extractOpenClawCronRunIdFromSessionKey —— 它只认
    // `agent:<agent>:cron:<job>:run:<id>` 形态，而 resolveOpenClawCronRunHistoryKey
    // 产出的 run 级 key 是规范 cacheKey 形态（`cron:<job>:run:<id>`，agent 段被
    // 归一掉了）。直接取 `:run:` 后缀，两形态通吃。
    const childRunId = runKey ? (runKey.split(':run:').pop()?.trim() || null) : null;
    if (!childRunId || childRunId === runKey) return;
    const now = Date.now();
    for (const [id, atMs] of this.cronEmptyRunRetryChildRunIds) {
      if (now - atMs > 60 * 60_000) this.cronEmptyRunRetryChildRunIds.delete(id);
    }
    this.cronEmptyRunRetryChildRunIds.set(childRunId, now);
    console.debug(
      '[OpenClawRuntime] classified the freshly started cron run as an empty-run retry child.',
      `jobId=${jobId}`,
      `runId=${childRunId}`,
    );
  }

  /**
   * cron 无人值守 run **正常地什么都没说**（模型回了 NO_REPLY）→ 往会话里补一句说明。
   *
   * 为什么要有这条（2026-10-16 客户机诊断包
   * `发送定时任务消息后无回复内容展示-6bb38eed-20261016-181738.zip`，会话「[定时] 1」，
   * job 11cdc30b，任务提示词是「你好」/「hi」/`sdvtsxbrb` 这类没有交付物的词）：
   * 前言允许「没有需要做的事就只回复 NO_REPLY」→ 模型照做 → 引擎的 silent-reply cleanup
   * 把这一轮从 transcript 抹掉 → 客户端按会话键判成静默完成。走完整条链，界面上只剩
   * 绿勾「已完成 · 4s」和一个空的正文区 —— 与**真失败**长得一模一样（结算状态与会话
   * 实际状态两条链各走各的，见 docs/2026-10-19-定时任务改动连锁问题汇总.md 第五节第 7 点）。
   * 2026-10-19 用户拍板「现在修，界面留痕」。
   *
   * 与相邻三条 cron 出口的分工（都在本文件）：
   *   - settleCronRunWithoutOutput：终态有了、引擎说成功，**跑完了但该有产出却没有** →
   *     会话改 error，文案让用户重跑。本条与它**必须分开**：这一轮本来就没有要交付的
   *     东西，重跑多少次都是同一个结果，把状态改成 error 等于替引擎宣布一次失败；
   *   - surfaceCronRunFailureMessage / surfaceDroppedCronRunNotice：各自有失败原文 / 没终态；
   *   - writeRateLimitExhaustedNotice：客户端自己那条重试链路走完了。
   *
   * 落库形态刻意是「`type:'system'` + 只带 errorKey、**不带 `metadata.error`**」：
   * `isCoworkErrorBearingMessage` 认的是 type 加上（`isError` 或 `metadata.error`），
   * **不看 errorKey**，所以这条消息永远进不了错误组、错误条与失败计数，只会渲染成
   * 对话流里一条中性的提示条（渲染侧 `renderSystemMessage` 在无 error 时用提示图标）。
   * 带 errorKey 是为了让渲染侧不必从文案反推 —— 见 getSystemMessageErrorKey 的注释。
   *
   * 去重用 findAlreadySurfacedError：它只在「同一条用户消息之后」命中，所以**跨轮不会
   * 误吞** —— 每轮 cron 任务消息之间隔着 user 消息，第 N 轮的静默各留各的说明。
   *
   * @param sessionId 本地会话 id（本方法内再确认存在）。
   * @param sessionKey 本轮的 sessionKey —— 既用来解出 jobId 打日志，也是判据的一环。
   * @param runId 本轮的 runId，仅用于日志（拿不到时打 unknown）。
   */
  private surfaceSilentCronCompletion(sessionId: string, sessionKey: string, runId?: string): void {
    if (!this.store.getSession(sessionId)) return;

    const content = t(CoworkErrorI18nKey.CronSilentCompletion);
    if (this.findAlreadySurfacedError(sessionId, content)) return;

    const noticeMessage = this.store.addMessage(sessionId, {
      type: 'system',
      content,
      metadata: { errorKey: CoworkErrorI18nKey.CronSilentCompletion },
    });
    // 四个 id 一行打齐，后续只看日志就能对到具体哪次 run —— 不必再翻诊断包（诊断包
    // 的日志会被 7 天保留 + 单文件 crop 吃掉，见 docs/2026-10-19-修复留痕与判据索引.md
    // 第 9 条）。形状与上面那条判决行对齐（`sessionId=… runId=…`），grep 一次两个都出来。
    // jobId 走与判据同一个解析函数，别在这儿另抄正则。
    const jobId = parseUnattendedCronRunSessionKey(sessionKey)?.jobId ?? 'unknown';
    console.debug(
      '[OpenClawRuntime] surfaced a silent-completion notice for an unattended cron run.',
      `sessionId=${sessionId}`,
      `jobId=${jobId}`,
      `runId=${runId ?? 'unknown'}`,
      `sessionKey=${sessionKey}`,
    );
    this.emit('message', sessionId, noticeMessage);
    this.notifySessionsChanged(sessionId);
  }

  /**
   * 「这一轮没推进到用户要的结果」的自动续写预算用尽 → 往会话里补一条**中性提示**。
   *
   * 目前有两个入口（**同一套预算、同一句文案**，只是形态不同）：
   *   - `stalledWithoutToolCall`（2026-10-22）：只承诺、不执行 —— 末跳以「让我…／先…」
   *     收尾、同轮零 tool call，模型把规划当成了交付；
   *   - `unbackedFileWriteClaim`（2026-10-29）：谎称已落盘 —— 正文宣告「文件已保存至 X」，
   *     而这一轮一个写盘工具都没跑，产物根本不存在。
   *
   * 为什么必须有这一条（2026-10-22 线上会话 f64a3efe，50 页 PPT）：这条链路与别的失败
   * 出口**根本不同** —— 引擎报 `isError=false` / `stopReason=stop`，会话里一条错误都
   * 没有，界面上是正常的「已完成」。所以预算烧完后如果什么都不写，用户看到的就是
   * 「它说要开始做，然后就没有然后了」，只能自己猜着再发一遍「继续」（现场两次都是）。
   * 前一种形态如此，后一种更糟：用户会一直以为那份文件就在磁盘上。
   *
   * 与相邻两条的分工：
   *   - surfaceSilentCronCompletion：cron 无人值守 run 正常静默（NO_REPLY）；
   *   - writeRateLimitExhaustedNotice：cron 撞限流、重试额度用尽；
   *   - 本条：普通对话里模型把「规划 / 宣告」当成交付，客户端的重试预算用尽。
   * 三条同构（`type:'system'` + 只带 errorKey），**都刻意不动会话 status** —— 理由同
   * writeRateLimitExhaustedNotice 那段：这一轮失败/成功早由各自的出口结算过，这里只是
   * 补一句人能读懂的话。
   *
   * ⚠️ 只带 errorKey、**不带 `metadata.error`**：`isCoworkErrorBearingMessage` 判据是
   * `type` +（`isError` 或 `metadata.error`），所以这条永远不会进错误组、错误条、失败
   * 计数，只渲染成对话流里一条中性提示条 —— 这一轮在引擎那边是成功的，渲染成红色待办
   * 会误导用户去点那颗「重试」（它重跑的是整个任务）。
   *
   * `reason` / `form` 只用来写日志与去重：线上要能分辨「会话总步数硬闸用尽」与「手选态
   * 不许换模型」，也要能分辨是哪一种形态触发的 —— 对用户是同一句话，对排查是两回事。
   */
  private surfaceStalledTurnRetriesExhausted(
    sessionId: string,
    reason: 'total-budget' | 'switch-not-allowed',
    form: 'deferred-promise' | 'unbacked-write-claim' = 'deferred-promise',
  ): void {
    if (!this.store.getSession(sessionId)) return;

    const content = t(CoworkErrorI18nKey.TurnRetriesExhausted);
    if (this.findAlreadySurfacedError(sessionId, content)) return;

    const noticeMessage = this.store.addMessage(sessionId, {
      type: 'system',
      content,
      metadata: { errorKey: CoworkErrorI18nKey.TurnRetriesExhausted },
    });
    console.warn(
      '[OpenClawRuntime] turn auto-retry budget exhausted on an unfulfilled turn; surfacing a notice.',
      `sessionId=${sessionId}`,
      `reason=${reason}`,
      `form=${form}`,
    );
    this.emit('message', sessionId, noticeMessage);
    this.notifySessionsChanged(sessionId);
  }

  /**
   * 这一轮里是否已经报过同一条错误（同一次失败的多条出口合并）。
   *
   * 判据两层：
   *   1. 最近 5 条消息里有一条**落库文案相同**的 `system` 错误 —— 比的是归类后的
   *      content，不是引擎原文：同一次失败的两条出口拿到的原文形态本来就不同
   *      （cron 终态只给一个 error 字符串、chat.error 那条带完整 errorDetail），
   *      比原文永远不相等（2026-09-27 踩过，见 surfaceCronRunFailureMessage 的注释）；
   *   2. 那条错误**之后没有新的用户消息** —— 有就说明这是用户又发起的一轮撞了同一堵
   *      墙，不是同一次失败的第二条出口。
   *
   * 第 2 层是 2026-10-12 补的，之前只有第 1 层，缺了它**跨轮**的同文案失败会被整条
   * 吞掉：余额不足的第一轮落了一条 system 错误 → 用户点「重试」（renderer 同时把这条
   * 错误记进 dismissed，错误条和对话流里的报错卡片一起收起）→ 新一轮以同样方式失败 →
   * 这里命中「5 条内同文案」→ 不落消息、不 emit message / error → 界面上既没有错误条
   *（旧的被 dismissed 压着）也没有新消息，用户看到的是「点了重试，什么反应都没有」。
   * 2026-10-12 下午把三处欠费文案统一成同一句（QuotaExhausted / FreeQuotaExhausted /
   * EnterpriseInsufficientBalance），这条去重的命中率从「几乎不会」变成「必然」，
   * 当天就撞上了这个形态。
   *
   * 同一次失败的多条出口之间**不会有用户消息**（最多夹一条 assistant 兜底，2026-09-28
   * 实机 seq 145(system) / 146(assistant) / 147(system)），所以第 2 层并不削弱去重本身，
   * 它只把「新一轮撞同样的墙」从重复里摘出来。
   */
  private findAlreadySurfacedError(
    sessionId: string,
    displayMessage: string,
  ): CoworkMessage | null {
    const target = displayMessage.trim();
    if (!target) return null;
    const recent = this.store.getRecentSessionMessages(sessionId, 5);
    // 从尾部倒着找最近的那条同文案 —— 更早的同文案必然在它前面、且必然也隔着用户消息，
    // 判定与它一致，不必再看。
    for (let index = recent.length - 1; index >= 0; index -= 1) {
      const message = recent[index];
      if (message.type !== 'system' || message.content.trim() !== target) continue;
      const sameTurn = !recent.slice(index + 1).some(later => later.type === 'user');
      if (sameTurn) return message;
      console.log(
        '[OpenClawRuntime] the same error copy is already in this session but a newer user message follows it; treating this failure as a new turn.',
        `Session ${sessionId}.`,
        `Message ${message.id}.`,
      );
      return null;
    }
    return null;
  }

  /**
   * 登记互斥闸：本次 cron run 的失败已由某条出口落条（见 surfacedCronFailureRuns
   * 的注释）。顺手做惰性过期 —— 两条出口都在进程内、间隔十几秒，30 分钟的兜底
   * 足够，也防长驻进程里 Map 无界增长。
   */
  private rememberSurfacedCronFailureRun(runId: string, sessionId: string, message: CoworkMessage): void {
    const now = Date.now();
    for (const [key, entry] of this.surfacedCronFailureRuns) {
      if (now - entry.at > OpenClawRuntimeAdapter.ACTIVE_CRON_RUN_STALE_MS) {
        this.surfacedCronFailureRuns.delete(key);
      }
    }
    this.surfacedCronFailureRuns.set(runId, { sessionId, message, at: now });
  }

  /**
   * 本次 cron run 的转录里有没有引擎 tool-loop recovery 的终止判词。
   *
   * 判据（2026-11-04 现场，学习总结 71b61898）：引擎终止这类 run 时把判词作为
   * assistant 消息发进 chat 流（`isStreaming:true`、永不 finalize），metadata 带
   * `openclawCronRunSessionKey`（`cron:<jobId>:run:<runId>`）—— 而同一失败的
   * cron finished 事件 error 字段已被洗成 GENERIC `LLM request failed.`。回捞只认
   * **本次 runId** 锚定的判词条目（同一任务历史上多次死循环、判词在转录里多次
   * 出现，不锚 runId 会把上一轮的判词误配到这一轮）。
   *
   * 窗口取 12 条：判词 assistant 紧贴错误卡落库点之前（现场 seq 60/61 相邻），
   * 但与去重 5 条窗不同——这里要容得下「判词 + 表面条 + 若干中间消息」，放宽到
   * 12 仍有 runId 锚定兜底，不会误配。
   */
  private sessionSawToolLoopRecoveryTermination(sessionId: string, runId: string): boolean {
    try {
      const recent = this.store.getRecentSessionMessages(sessionId, 12);
      for (const message of recent) {
        if (message.type !== 'assistant') continue;
        if (typeof message.content !== 'string') continue;
        if (!isOpenClawToolLoopRecoveryTerminatedText(message.content)) continue;
        const metadata = message.metadata;
        if (!metadata || typeof metadata !== 'object') continue;
        const runSessionKey = (metadata as Record<string, unknown>).openclawCronRunSessionKey;
        if (typeof runSessionKey !== 'string') continue;
        if (runSessionKey.toLowerCase().endsWith(`:run:${runId.toLowerCase()}`)) return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  /**
   * 这类 cron 失败是不是「引擎自己会补跑」的
   *（见 CoworkErrorI18nKey.RuntimeReloaded / CoworkErrorI18nKey.AuthMissing）。
   *
   * 判据取**归类结果**，不匹配引擎原文措辞 —— 原文随引擎版本变，而归类规则
   * 集中在 coworkErrorClassify 的 ERROR_RULES 里（同一条规则也管普通对话，
   * 语义经 2026-09-27 实机校准过）。
   *
   * 收两条：
   *   - RuntimeReloaded：插件世代在准备模型期间被换掉（配置同步、装/卸插件、
   *     引擎重载都会触发）。2026-09-28 实测 12:59:31 失败 → 13:02:29 引擎补跑。
   *   - AuthMissing（引擎原文 `No API key found for provider "lobsterai-server"`）：
   *     lobsterai-server 的 token 由 token proxy 托管，**不再作为环境变量注入**
   *     （见 claudeSettings.ts 的 resolveAllProviderApiKeys 注释），所以这条错误的
   *     成因只有一种 —— 凭证还没送到引擎手上，而它**必然会被送到**（proxy 就绪即
   *     换好）。纯瞬态。2026-09-28 实机会话 1b57f2c2：13:53:35 落下这条错误，
   *     15 秒后（13:53:50）同一任务又起了一轮，那轮凭证已就绪、直接跑进业务逻辑
   *     （下一层报的是余额不足）。不挂起的话，用户看到的是「模型凭证未同步成功，
   *     请重启应用或重新登录后再试。」——一句把他支去重启 app 的误导，而且约 20 秒
   *     后就被下一轮的判词整组顶掉（用户原话：「执行过程中有个报错的啥？
   *     一瞬间又没了？」）。
   *
   * ⚠️ 只收这两条。CronRunInterruptedByRestart
   *（「本次定时任务运行失败：这一轮没有跑完，也没有任何结果。常见原因是运行
   *   过程中应用退出或被重启。」，2026-11-11 起与 CronRunNoResult 同句）看着像
   * 同类，其实是**终态** —— 没有任何东西会替用户补跑，必须立刻报出来。
   * 别把这条也并进来，那样用户重启 app 打断的任务会既没结果也不报错。
   */
  private isSelfHealingCronRunError(rawError: string): boolean {
    const key = classifyErrorKey(rawError);
    return key === CoworkErrorI18nKey.RuntimeReloaded
      || key === CoworkErrorI18nKey.AuthMissing;
  }

  /**
   * 收尾一次 cron run 在客户端留下的 turn（清 timeout watchdog）。
   *
   * 为什么 cron 的失败路径必须自己收尾，不能指望 lifecycle 兜底：
   * turn 的 sessionKey **就是**引擎给这次 run 的 cron 私有 sessionKey
   * （`agent:main:cron:<jobId>:run:<runId>` —— 见建 turn 时的
   * `[Debug:ensureActiveTurn] creating turn` 日志，2026-10-10 15:45:31.159），
   * 而这个 run 的 state / chat 事件引擎也只报给那个 key。客户端挂在 IM 会话上的
   * turn 因此收不到任何终态，两条兜底都等不到：
   *   - `handleChatEvent` 按 sessionId 找 turn，cron 的 chat 事件根本不发这个 id；
   *   - lifecycle phase=error 同理。
   * 不清它，`startTurnTimeoutWatchdog` 会原地等满
   * `agentTimeoutSeconds + CLIENT_TIMEOUT_GRACE_MS`（默认 3600s + 30s = 60.5 分钟）
   * 后误判「网关没发 abort」，补一条假的「任务超时」。
   *
   * 现场（2026-10-10 客户诊断包 b5cf3031）：15:45:42 操作者停用任务中止了 run
   * `fa5d5fe2`，客户端 turn 留在 activeTurns 里，16:46:01.167 watchdog 收到
   * `[AbortDiag] client-side timeout watchdog fired … elapsed=3630.0s … gateway did
   * not deliver abort event`，用户在场外一小时后又收到一条假超时
   * （messages.jsonl seq=443，metadata.isTimeout=true）。
   *
   * 判据用 **cacheKey**（`cron:<jobId>`，同一个 job 的身份），**不能**比 sessionKey 相等：
   * 引擎对同一个 job 同时用两种写法广播事件（见 openclawCronSessionKey.ts 的注释）——
   * finish/settle 路径给的是**不带 run** 的 `cron:<jobId>` / `agent:<id>:cron:<jobId>`，
   * 而客户端 turn 的 sessionKey 来自 agent 事件流，是**带 run** 的
   * `agent:<id>:cron:<jobId>:run:<runId>`。直接比 sessionKey 两边永远不相等，这条修复
   * 会静默失效（2026-10-10 第一版就是这么写错的）。cacheKey 剥掉 agentId 与 runId、
   * 只留 jobId，两种写法才对得上。
   *
   * 判据本身不能省：`cleanupSessionTurn` 是**无条件** `activeTurns.delete(sessionId)`
   * 的（见其实现末尾），不比一下会把用户在这个会话里新起的那一轮也删掉。非 cron 轮
   * （`agent:main:lobsterai:<id>`）解析不出 cronKey，天然被挡在外面。
   *
   * 清完之后如果 lifecycle / chat 事件**还是**到了，是安全的降级（不是竞态）：
   * `handleChatEvent` 打 `no active turn` 直接丢，lifecycle phase=error 的兜底拿不到
   * turn 直接 return，phase=end 全程走可选链。handleChatAborted 早就在做同一件事
   * （它清完 turn 之后同样要面对迟到的终态），先例见其实现。
   */
  private settleCronTurnForRun(sessionId: string, sessionKey: string): void {
    const activeTurn = this.activeTurns.get(sessionId);
    if (!activeTurn) return;
    const turnCronKey = parseOpenClawCronSessionKey(activeTurn.sessionKey);
    const runCronKey = parseOpenClawCronSessionKey(sessionKey);
    if (!turnCronKey || !runCronKey || turnCronKey.cacheKey !== runCronKey.cacheKey) return;
    this.cleanupSessionTurn(sessionId);
    // resolveTurn 对引擎事件建起来的 cron 轮通常是 no-op（它不在 pendingTurns 里），
    // 但万一有哪条路径 await 了这一轮，这里负责把它放行。函数本身幂等。
    this.resolveTurn(sessionId);
  }

  /**
   * 挂起一次「自愈中」的定时任务失败，而不是立刻落成错误。
   *
   * 为什么必须挂起：这类失败的共同点是**引擎/调度器还会替用户再跑一轮**，当场落错误
   * 只会把一条属于中间态的异常摆到用户面前。
   *   - RuntimeReloaded 的文案自己就写着「稍后会自动重试」，引擎确实会补跑 ——
   *     2026-09-28 本机实测，12:59:31 这一轮失败于插件世代切换窗口
   *    （`prepared model runtime plugin generation was superseded`），13:02:29 引擎
   *     重启完成后同一任务自动补跑（`Status error -> running`），间隔 178 秒。
   *   - AuthMissing（`No API key found for provider "lobsterai-server"`）是凭证送达
   *     引擎之前的瞬态，文案却是「请重启应用或重新登录」——把用户支去干一件没用的事。
   *     它的实测证据、为什么必然自愈、以及为什么只收这两条，见
   *     isSelfHealingCronRunError 的注释。
   * 旧行为把这条失败当场落成错误条 + 红色状态，用户看到的是「已取消，稍后会自动
   * 重试」和下面「模型仍在响应，请耐心等待… 2m 2s」并排 —— 两条属于**不同 run**
   * 的相反结论堆在一起，用户的判词是「我模型正常，上来就报错」「这块加载过程怎么
   * 还展示报错了」。
   *
   * 挂起期间：不落错误消息、不置 error 状态、并**重新打上** cronRunsInFlight
   *（markCronSessionFinished 在上面已经删过一次），让轮询兜底不结算 —— 会话维持
   * 「执行中」，也就是事实上的「还在自动重试」。之后两条出路：
   *   - 同会话新一轮 started 到达 → dropPendingSelfHealingCronFailure 整项丢弃；
   *   - 持有窗口走完仍无新一轮 → flushPendingSelfHealingCronFailure 落回常规失败。
   *
   * 只管 cron 路径（本函数只被 markCronSessionFinished 调用）。普通对话里引擎
   * 重载打断一轮**不会**有任何自动补跑，那条链路必须立刻报错 —— 否则用户永远
   * 不知道这一轮没了。
   *
   * 已知缺口：挂起表只在内存里，窗口内 app 重启会把挂起项丢掉（那次失败就不再
   * 补报）。重启后引擎自己也会重来一轮，用户看到的是新一轮在跑，不会卡住。
   */
  private holdSelfHealingCronFailure(
    sessionId: string,
    rawError: string,
    payload: Record<string, unknown>,
  ): void {
    const jobId = typeof payload.jobId === 'string' ? payload.jobId : '';

    // 同会话可能连续挂起（重载窗口里失败两次、两次都该被补跑）：整项重置，
    // 持有窗口从**最近一次**失败起算，免得旧定时器提前把这轮判死。
    const existing = this.pendingSelfHealingCronFailures.get(sessionId);
    if (existing) {
      clearTimeout(existing.timer);
    }

    const timer = setTimeout(() => {
      this.flushPendingSelfHealingCronFailure(sessionId);
    }, OpenClawRuntimeAdapter.CRON_SELF_HEALING_FAILURE_HOLD_MS);
    // 挂起项不该拖住主进程退出（app 关闭时还挂着项是正常状态）。
    timer.unref?.();

    this.pendingSelfHealingCronFailures.set(sessionId, { rawError, jobId, timer });
    this.cronRunsInFlight.set(sessionId, Date.now());

    // 公共重试状态（2026-11-06）：挂起的这 5 分钟就是「还在自动重试」，广播 Retrying
    // 让状态行显示「正在重试…」——cron 会话的活动时间线平时没有条目（轮次不走
    // cowork 活动事件通道），这条就是它唯一的「重试中」信号；setActivity 的终态守卫
    // 对空时间线不拦。新一轮 run 补跑时 markCronSessionRunning 置 running、后续阶段
    // 自然接手；窗口走完（flushPendingSelfHealingCronFailure 落 error）时状态行随
    // sessionStatus=error 收掉，无需手动清除。
    this.emitActivity(sessionId, CoworkActivityStage.Retrying);

    console.log(
      '[CronRunStatus] cron run failed inside a runtime reload window; holding the error until the automatic retry window closes.',
      `Session ${sessionId}.`,
      `Job ${jobId || '(unknown)'}.`,
      `HoldMs ${OpenClawRuntimeAdapter.CRON_SELF_HEALING_FAILURE_HOLD_MS}.`,
      `Error ${rawError.slice(0, 200)}`,
    );
  }

  /**
   * 新一轮 run 起来了 = 上一轮那条「自愈中」的失败确实自愈了，整项丢弃 ——
   * 它不会变成用户看到的错误。由 markCronSessionRunning 在 run 起始处调用。
   */
  private dropPendingSelfHealingCronFailure(sessionId: string, sessionKey: string): void {
    const pending = this.pendingSelfHealingCronFailures.get(sessionId);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pendingSelfHealingCronFailures.delete(sessionId);
    console.log(
      '[CronRunStatus] cron run retried after a held runtime-reload failure; the earlier error stays hidden.',
      `Session ${sessionId}.`,
      `SessionKey ${sessionKey}.`,
    );
  }

  /**
   * 持有窗口走完仍没有新一轮 run：判定它真的停了，落回常规失败路径
   *（置 error + 写错误消息）—— 用户这才该看到报错（「除非报错停止了」）。
   */
  private flushPendingSelfHealingCronFailure(sessionId: string): void {
    const pending = this.pendingSelfHealingCronFailures.get(sessionId);
    if (!pending) return;
    this.pendingSelfHealingCronFailures.delete(sessionId);

    const session = this.store.getSession(sessionId);
    // 会话已在挂起期间被删：没什么可报的，把 in-flight 标记收掉即可。
    if (!session) {
      this.cronRunsInFlight.delete(sessionId);
      return;
    }

    // 挂起期间会话可能已被别的路径翻篇（用户手动跑了一轮、IM 渠道来了新消息…）。
    // 那就别再补一条迟到的报错 —— 它说的那次失败早就不代表当前状态了。
    // 正常情况这里一定是 running（挂起时刻意没动状态，in-flight 标记也挡住了
    // 轮询兜底），能走到这个分支说明有人抢先把会话结算了。
    if (session.status !== 'running') {
      this.cronRunsInFlight.delete(sessionId);
      console.log(
        '[CronRunStatus] held runtime-reload failure dropped; the session moved on before the hold window closed.',
        `Session ${sessionId}.`,
        `Status ${session.status}.`,
      );
      return;
    }

    this.cronRunsInFlight.delete(sessionId);
    this.store.updateSession(sessionId, { status: 'error' });
    this.emitSessionStatus(sessionId, 'error');
    // Retrying 收口（2026-11-06，配套 holdSelfHealingCronFailure 的 Retrying 广播）：
    // 补跑最终没来，把时间线终态落成 Failed —— 状态行从「正在重试…」切回诚实的
    // 「任务执行失败」，与会话 error 状态一致（对话侧的 Failed 由 showStreamFailure
    // 落，cron 挂起这条没有 stream:error，只能在这里补）。
    this.emitActivity(sessionId, CoworkActivityStage.Failed);
    this.surfaceCronRunFailureMessage(sessionId, pending.rawError, { jobId: pending.jobId });
    this.notifySessionsChanged(sessionId);
    console.log(
      '[CronRunStatus] no automatic retry followed the held failure; surfacing it now.',
      `Session ${sessionId}.`,
      `Job ${pending.jobId || '(unknown)'}.`,
      `Error ${pending.rawError.slice(0, 200)}`,
    );
  }

  /**
   * 丢弃全部挂起项（引擎缓存被清、app 关闭等）。意愿是「不再补报」：这些失败
   * 早已被新一轮 run 或重启翻篇，迟到几分钟的报错只会误导。
   */
  private clearPendingSelfHealingCronFailures(): void {
    for (const pending of this.pendingSelfHealingCronFailures.values()) {
      clearTimeout(pending.timer);
    }
    this.pendingSelfHealingCronFailures.clear();
  }

  /**
   * Cron announce deliveries mirror into the target conversation's gateway
   * transcript without bumping the session's activity timestamp, so the
   * active-window incremental poll never picks them up. Pull the mirrored
   * message into the mapped IM conversation record right after a delivered
   * run instead.
   *
   * 2026-10-13 二次反转：这条路径在当晚 18:10 被整体下线过（改因是它每 10 秒触发
   * 一次 `[Reconcile] full replace`，把用户点重试产出的内容抹掉），但下线同时把
   * 「任务结果归属回机器人对话渠道」也一并砍了 —— 客户机上就成了「选了钉钉机器人，
   * 结果只落本地『[定时]』会话，机器人对话渠道里一条都没有」（客户原话：「我选择了
   * 机器人，按道理应该到对应的机器人对话渠道里面，结果成了定时任务普通对话」）。
   *
   * 客户要的是「客户端执行 + 机器人执行」两边都有，而不是用砍掉一边来避免重复。
   * 因此本路径恢复，抹内容那件事改由 reconcileWithHistory 正面解决（见那里的
   * 「本地独有尾部」保护）。
   */
  private scheduleImConversationSyncAfterCronDelivery(payload: unknown): void {
    const target = extractCronDeliveredTarget(payload);
    if (!target || !this.channelSessionSync) return;
    let conversation: { sessionId: string; sessionKey: string } | null;
    try {
      conversation = this.channelSessionSync.resolveOrCreateConversationForDeliveryMirror(
        target.channel,
        target.to,
        target.accountId,
        target.agentId,
      );
    } catch (error) {
      console.warn('[ChannelSync] failed to resolve IM conversation after cron delivery:', error);
      return;
    }
    if (!conversation) {
      console.debug(
        '[ChannelSync] no local conversation mapped for cron delivery target:',
        target.channel,
        target.to,
      );
      return;
    }
    // Delay so the gateway finishes flushing the delivery mirror into the
    // transcript before we reconcile against chat.history.
    setTimeout(() => {
      void this.syncSessionHistoryFromGateway(conversation.sessionId, conversation.sessionKey)
        .then(() => {
          // The delivered mirror is assistant-only and message writes
          // deliberately never advance updated_at (streaming reorder guard),
          // so surface the fresh delivery in the session list explicitly.
          this.store.updateSession(conversation.sessionId, {}, { touchUpdatedAt: true });
          this.notifySessionsChanged(conversation.sessionId);
          console.log(
            '[ChannelSync] synced IM conversation after cron delivery.',
            `Session ${conversation.sessionId}.`,
            `SessionKey ${conversation.sessionKey}.`,
            `Channel ${target.channel}.`,
          );
        })
        .catch((error) => {
          console.warn('[ChannelSync] failed to sync IM conversation after cron delivery:', error);
        });
    }, OpenClawRuntimeAdapter.CRON_DELIVERY_SYNC_DELAY_MS);
  }

  private scheduleCronSessionSyncAfterFinish(payload: unknown): void {
    const sessionKey = extractCronFinishedSessionKey(payload);
    if (!sessionKey) return;

    const managedSession = parseManagedSessionKey(sessionKey);
    let sessionId = managedSession?.sessionId ?? null;
    if (sessionId && !this.store.getSession(sessionId)) {
      sessionId = null;
    }
    if (!sessionId && isCronSessionKey(sessionKey) && this.channelSessionSync) {
      // 归属钉优先（同 markCronSessionFinished）：收尾 history sync 也把这一轮的
      // 转录同步回 run 起飞的会话，别按改后的投递目标把同一轮正文再灌一份进新会话。
      sessionId = this.lookupPinnedCronRunOwner(
        sessionKey,
        isRecord(payload) && typeof payload.runId === 'string' ? payload.runId : undefined,
      );
    }
    if (!sessionId && isCronSessionKey(sessionKey) && this.channelSessionSync) {
      // Hand over the event's job snapshot: this is the path that runs when a
      // finished run needs its "[定时]" session, and it is the one that used to
      // create a session for an IM-announcing job — and title it with the job
      // id's first 8 characters — whenever the polling caches were still cold
      // after a restart (2026-09-24, restart 15:38:52 / run finished 15:39:26).
      sessionId = this.channelSessionSync.resolveOrCreateCronSession(sessionKey, payload);
    }
    if (!sessionId) {
      console.debug('[CronHistorySync] no local session resolved for finished cron run:', sessionKey);
      return;
    }

    const resolvedSessionId = sessionId;
    this.rememberSessionKey(resolvedSessionId, sessionKey);
    setTimeout(() => {
      // isCronRunFinish：把「这是 cron 跑完后的收尾同步」带进去。只有这一趟的意义是
      // 「校验这一轮到底有没有产出」—— 拉空了就说明 markCronSessionFinished 已经把
      // 一个空轮结算成 completed，需要回头改（见 settleCronRunWithoutOutput）。
      void this.syncSessionHistoryFromGateway(resolvedSessionId, sessionKey, { isCronRunFinish: true })
        .then(() => {
          this.store.updateSession(resolvedSessionId, {}, { touchUpdatedAt: true });
          this.notifySessionsChanged(resolvedSessionId);
          console.log(
            '[CronHistorySync] synced local session after cron finish.',
            `Session ${resolvedSessionId}.`,
            `SessionKey ${sessionKey}.`,
          );
        })
        .catch((error) => {
          console.warn('[CronHistorySync] failed to sync finished cron session:', error);
        });
    }, OpenClawRuntimeAdapter.CRON_DELIVERY_SYNC_DELAY_MS);
  }

  /**
   * 把「turn / run 已经结算之后才到达」的子会话工具事件交给 tracker。
   *
   * 场景（2026-10-21 定位）：主 agent 连发多个 sessions_spawn 后立刻 sessions_yield ——
   * turn 随之结束，cleanupSessionTurn 把该 runId 记进 recentlyClosedRunIds 并删掉它的事件
   * 队列。但 spawn 的 tool result 往往在这之后才回来（**同一个 runId**），于是在
   * handleAgentEvent 入口被当成 late event 丢弃。真丢掉的话 tracker 永远学不到子会话的
   * session key，子会话的 terminal 事件就会被判为未知会话一并丢弃，面板上的 run 永远停在
   * running（`dropping terminal ... no sessionId resolved` 就是它的下游症状）。
   *
   * 这里**只交信息、不恢复常规处理** —— 让这些事件重新参与正常的 turn 流程会造出 ghost
   * turn，正是 recentlyClosedRunIds 这个闸门存在的理由。
   *
   * 判据：`[SubagentTracker] committed spawn result:` 是否出现。本机对照日志（2026-10-19
   * 跑 21 次 spawn 全部成功、10-20 跑 9 次成功 8 次）说明正常日这条会打；报告现场一次都
   * 没有，说明确实全被这一路吞了。
   */
  private deliverSubagentToolEventToTracker(sessionId: string, stream: string, data: unknown): void {
    if (!sessionId) return;
    if (stream !== 'tool' && stream !== 'tools') return;
    if (!isRecord(data)) return;

    const toolCallId = typeof data.toolCallId === 'string' ? data.toolCallId.trim() : '';
    if (!toolCallId) return;
    const rawPhase = typeof data.phase === 'string' ? data.phase.trim() : '';
    const phase = rawPhase === 'end' ? 'result' : rawPhase;
    const toolName = (typeof data.name === 'string' ? data.name.trim() : '').toLowerCase();
    const args = toToolInputRecord(data.args);

    if (phase === 'start' && toolName === 'sessions_spawn') {
      this.subagentTracker.onToolStart(toolCallId, args, sessionId);
      return;
    }
    if (phase !== 'result') return;
    if (toolName === 'sessions_spawn') {
      const content = extractToolText(data.result);
      if (content.trim()) {
        this.subagentTracker.onSpawnResult(toolCallId, content, args);
      }
      return;
    }
    if (toolName === 'sessions_resume' || toolName === 'sessions_read') {
      this.subagentTracker.onResumeOrReadResult(args);
    }
  }

  private handleAgentEvent(payload: unknown, seq?: number): void {
    if (!isRecord(payload)) return;
    const agentPayload = payload as AgentEventPayload;
    const runId = typeof agentPayload.runId === 'string' ? agentPayload.runId.trim() : '';
    const sessionKey = typeof agentPayload.sessionKey === 'string' ? agentPayload.sessionKey.trim() : '';
    const stream = typeof agentPayload.stream === 'string' ? agentPayload.stream.trim() : '';
    const lifecyclePhase = stream === 'lifecycle' ? getAgentLifecyclePhase(agentPayload.data) : '';
    let reopenedSessionId: string | undefined;

    if (runId && this.isRecentlyClosedRunId(runId)) {
      if (stream !== 'lifecycle' || lifecyclePhase !== AgentLifecyclePhase.Start || !sessionKey) {
        // 关掉的 run 还在往外吐事件，说明**引擎没停**（这一轮它还在跑自己的恢复）。
        // 2026-10-15 定时任务那轮就是这么被查出来的：客户端 33s 判死、引擎 84.6s
        // 才真正失败，中间四十秒的压缩重试事件全被这一行吞掉，日志里只剩 debug
        // 级别的一串「dropped」，翻日志才知道有东西被丢了。保持 debug 级别（正常
        // 收尾后的尾巴事件也走这里，升 warn 会刷屏），但把身份与流名带上 ——
        // 「被丢的都是哪一类」才是排查时要看的。
        //
        // 2026-10-21 补一个例外：sessions_spawn / sessions_resume / sessions_read 的结果
        // 被丢之前必须先交给 tracker（见 deliverSubagentToolEventToTracker 的方法注释）。
        // 被丢的这几类里，只有它们丢了会留下永久后果。
        this.deliverSubagentToolEventToTracker(
          this.getRecentlyClosedRunInfo(runId)?.sessionId ?? '',
          stream,
          agentPayload.data,
        );
        console.debug(
          '[OpenClawRuntime] dropped late agent event for a closed run: '
          + `runId=${runId}, stream=${stream || 'unknown'}, phase=${lifecyclePhase || 'none'}.`,
        );
        return;
      }
      const retrySessionId = this.resolveSessionIdBySessionKey(sessionKey);
      if (!retrySessionId || !this.reopenRecentlyClosedRunForRetry(retrySessionId, sessionKey, runId)) {
        // 引擎在同一 runId 内**重新起了这一轮**（lifecycle start），客户端却已经把这
        // 个 run 结算掉了 —— 这正是「谁对谁错」的分岔点，必须是 warn：它意味着引擎
        // 的恢复动作（重试 / 重压上下文）已经发生，但客户端不会再收它的结果。
        console.warn(
          '[OpenClawRuntime] dropped closed run lifecycle start because it was not a valid retry '
          + `(the engine is restarting this run but the client already settled it). `
          + `runId=${runId}, sessionKey=${sessionKey}, sessionId=${retrySessionId ?? 'none'}.`,
        );
        return;
      }
      reopenedSessionId = retrySessionId;
    }

    if (lifecyclePhase === AgentLifecyclePhase.Fallback) {
      console.debug('[OpenClawRuntime] ignored agent lifecycle fallback event.');
      return;
    }

    if (stream === 'lifecycle'
      && (lifecyclePhase === AgentLifecyclePhase.End || lifecyclePhase === AgentLifecyclePhase.Error)) {
      const sessionIdByRunIdForLog = runId ? this.sessionIdByRunId.get(runId) : undefined;
      const sessionIdBySessionKeyForLog = sessionKey ? this.resolveSessionIdBySessionKey(sessionKey) ?? undefined : undefined;
      console.log(
        '[OpenClawRuntime] terminal agent lifecycle received:',
        `phase=${lifecyclePhase}`,
        `runId=${runId || 'unknown'}`,
        `sessionKey=${sessionKey || 'unknown'}`,
        `sessionIdByRunId=${sessionIdByRunIdForLog ?? 'none'}`,
        `sessionIdBySessionKey=${sessionIdBySessionKeyForLog ?? 'none'}`,
        `activeByRunId=${sessionIdByRunIdForLog ? this.activeTurns.has(sessionIdByRunIdForLog) : false}`,
        `activeBySessionKey=${sessionIdBySessionKeyForLog ? this.activeTurns.has(sessionIdBySessionKeyForLog) : false}`,
        `isSubagentSessionKey=${isSubagentSessionKey(sessionKey)}`,
      );
    }

    if (stream === 'lifecycle'
      && (lifecyclePhase === AgentLifecyclePhase.End || lifecyclePhase === AgentLifecyclePhase.Error)
      && sessionKey
      && this.subagentTracker.tryMarkTerminalFromSessionKey(
        sessionKey,
        lifecyclePhase === AgentLifecyclePhase.Error ? 'error' : 'done',
      )) {
      this.subagentSessionMaterializer.finalizePassive(
        sessionKey,
        lifecyclePhase === AgentLifecyclePhase.Error ? 'error' : 'done',
      );
      return;
    }

    const sessionIdByRunId = runId ? this.sessionIdByRunId.get(runId) : undefined;
    const sessionIdBySessionKey = sessionKey ? this.resolveSessionIdBySessionKey(sessionKey) ?? undefined : undefined;
    let sessionId = reopenedSessionId ?? sessionIdByRunId ?? sessionIdBySessionKey;

    // Re-create ActiveTurn for channel session follow-up turns.
    // Exclude stream=error events (e.g. seq gap notifications) — they are diagnostic alerts,
    // not new run events, and must not create a ghost ActiveTurn that blocks the next user turn.
    // Also exclude runIds that have already been terminated (lifecycle phase=error received),
    // which prevents gateway retries from spawning new turns and surfacing duplicate errors.
    if (sessionId && !this.activeTurns.has(sessionId) && sessionKey && stream !== 'error' && !this.terminatedRunIds.has(runId)) {
      // Desktop sessions (lobsterai:*) that were manually stopped must not be
      // re-activated by late-arriving gateway events (e.g. MCP tool results that
      // arrive after the user clicked Stop).  Only channel/cron sessions are
      // allowed to re-create turns after the stop cooldown expires.
      if (this.manuallyStoppedSessions.has(sessionId) && isManagedSessionKey(sessionKey)) {
        console.log('[Debug:handleAgentEvent] suppressed — desktop session was manually stopped, sessionId:', sessionId);
        return;
      }
      console.log('[Debug:handleAgentEvent] re-creating ActiveTurn for follow-up turn, sessionId:', sessionId);
      this.ensureActiveTurn(sessionId, sessionKey, runId);
    }

    // Try to resolve channel-originated sessions (e.g. Telegram via OpenClaw)
    if (!sessionId && sessionKey && this.channelSessionSync) {
      const channelSessionId = this.resolveOrCreateChannelSession(sessionKey);
      console.log('[Debug:handleAgentEvent] channel resolve — channelSessionId:', channelSessionId);
      if (channelSessionId) {
        // If this key was previously deleted, allow re-creation but skip history sync
        const deletedChannelKey = this.getDeletedChannelKey(sessionKey);
        if (this.deletedChannelKeys.delete(deletedChannelKey)) {
          this.fullySyncedSessions.add(channelSessionId);
          this.reCreatedChannelSessionIds.add(channelSessionId);
          console.log('[Debug:handleAgentEvent] re-created after delete, skipping history sync for:', sessionKey);
        }
        this.rememberSessionKey(channelSessionId, sessionKey);
        sessionId = channelSessionId;
        this.ensureActiveTurn(channelSessionId, sessionKey, runId);
      }
    }

    if (!sessionId) {
      if (stream === 'lifecycle'
        && (lifecyclePhase === AgentLifecyclePhase.End || lifecyclePhase === AgentLifecyclePhase.Error)) {
        console.warn(
          '[OpenClawRuntime] dropping terminal agent lifecycle event because no sessionId resolved',
          `phase=${lifecyclePhase}`,
          `runId=${runId || 'unknown'}`,
          `sessionKey=${sessionKey || 'unknown'}`,
        );
      }
      console.log('[Debug:handleAgentEvent] no sessionId, dropping event. runId:', runId, 'sessionKey:', sessionKey);
      if (runId) {
        this.enqueuePendingAgentEvent(runId, agentPayload, seq);
      }
      return;
    }
    if (sessionIdByRunId && sessionIdBySessionKey && sessionIdByRunId !== sessionIdBySessionKey) {
      console.log('[Debug:handleAgentEvent] sessionId mismatch, dropping. byRunId:', sessionIdByRunId, 'bySessionKey:', sessionIdBySessionKey);
      return;
    }

    const turn = this.activeTurns.get(sessionId);
    if (!turn) {
      if (stream === 'lifecycle'
        && (lifecyclePhase === AgentLifecyclePhase.End || lifecyclePhase === AgentLifecyclePhase.Error)) {
        console.warn(
          '[OpenClawRuntime] dropping terminal agent lifecycle event because no active turn exists',
          `phase=${lifecyclePhase}`,
          `sessionId=${sessionId}`,
          `runId=${runId || 'unknown'}`,
          `sessionKey=${sessionKey || 'unknown'}`,
        );
      }
      console.log('[Debug:handleAgentEvent] no active turn for sessionId:', sessionId);
      return;
    }

    if (sessionKey && !runId && turn.sessionKey !== sessionKey) {
      console.log('[Debug:handleAgentEvent] sessionKey mismatch, dropping. event:', sessionKey, 'turn:', turn.sessionKey);
      return;
    }

    if (runId) {
      const mappedSessionId = this.sessionIdByRunId.get(runId);
      if (mappedSessionId && mappedSessionId !== sessionId) {
        console.log('[Debug:handleAgentEvent] runId mapped to different session, dropping. mapped:', mappedSessionId, 'current:', sessionId);
        return;
      }
      this.bindRunIdToTurn(sessionId, runId);
    }

    // Buffer agent events while user messages are being prefetched for channel sessions.
    // Must be checked BEFORE seq dedup so that replayed events are not dropped.
    if (turn.pendingUserSync) {
      console.log('[Debug:handleAgentEvent] buffering agent event (pendingUserSync), sessionId:', sessionId, 'buffered:', turn.bufferedAgentPayloads.length + 1);
      turn.bufferedAgentPayloads.push({ payload: agentPayload, seq, bufferedAt: Date.now() });
      return;
    }

    // Sequence-based dedup (placed after buffer check to match handleChatEvent pattern)
    if (typeof seq === 'number' && Number.isFinite(seq) && runId) {
      const lastSeq = this.lastAgentSeqByRunId.get(runId);
      if (lastSeq !== undefined && seq <= lastSeq) {
        return;
      }
      this.lastAgentSeqByRunId.set(runId, seq);
    }

    // Resolve the turn before processing assistant text. Processing this in
    // handleGatewayEvent (before the run/session mapping above) can drop the
    // first delta when the gateway's run id arrives before the session mapping.
    // The assistant branch below is the single processing point for each event.
    if (stream === 'assistant') {
      this.processAgentAssistantText(agentPayload);
    }

    if (stream !== 'lifecycle' || lifecyclePhase !== AgentLifecyclePhase.End) {
      this.cancelLifecycleEndFallback(sessionId, turn, 'agent stream continued');
    }

    // Fast-path: skip assistant-stream events — they carry the same text as
    // chat deltas and dispatchAgentEvent() has no handler for stream=assistant.
    if (stream === 'assistant') {
      const dataField = isRecord(agentPayload.data) ? agentPayload.data as Record<string, unknown> : {};
      const assistantText = extractOpenClawAssistantStreamText(dataField) || extractOpenClawAssistantStreamText(agentPayload);
      if (!isHeartbeatAckText(assistantText) && !isSilentReplyText(assistantText) && !isSilentReplyPrefixText(assistantText)) {
        this.postponeChatFinalCompletion(sessionId, turn, 'assistant stream continued');
      }
      return;
    }

    const shouldKeepRunningAfterFinal = stream === 'tool'
      || stream === 'tools'
      || stream === 'thinking'
      || stream === 'compaction'
      || (!stream && isRecord(agentPayload.data) && typeof agentPayload.data.toolCallId === 'string')
      || (stream === 'lifecycle' && getAgentLifecyclePhase(agentPayload.data) !== AgentLifecyclePhase.End);
    if (shouldKeepRunningAfterFinal) {
      this.cancelChatFinalCompletion(sessionId, turn, 'agent stream continued');
    }

    this.dispatchAgentEvent(sessionId, turn, {
      ...agentPayload,
      ...(typeof seq === 'number' && Number.isFinite(seq) ? { seq } : {}),
    });
  }

  private dispatchAgentEvent(sessionId: string, turn: ActiveTurn, agentPayload: AgentEventPayload): void {
    const stream = typeof agentPayload.stream === 'string' ? agentPayload.stream.trim() : '';
    const hasToolShape = isRecord(agentPayload.data) && typeof agentPayload.data.toolCallId === 'string';
    if (stream === 'tool' || stream === 'tools' || (!stream && hasToolShape)) {
      if (Array.isArray(agentPayload.data)) {
        for (const entry of agentPayload.data) {
          this.handleAgentToolEvent(sessionId, turn, entry);
        }
      } else {
        this.handleAgentToolEvent(sessionId, turn, agentPayload.data);
      }
      return;
    }
    if (stream === 'lifecycle') {
      // Mark runId as terminated immediately on phase=error so that subsequent retries
      // (which reuse the same runId) are blocked from re-creating an ActiveTurn.
      const lifecycleData = agentPayload.data;
      const lifecycleRunId = typeof agentPayload.runId === 'string' ? agentPayload.runId.trim() : '';
      if (getAgentLifecyclePhase(lifecycleData) === AgentLifecyclePhase.Error && lifecycleRunId) {
        this.terminatedRunIds.add(lifecycleRunId);
      }
      this.handleAgentLifecycleEvent(sessionId, agentPayload.data, lifecycleRunId || undefined);
      return;
    }
    if (stream === 'compaction') {
      const compactionData = isRecord(agentPayload.data) ? agentPayload.data : {};
      const phase = typeof compactionData.phase === 'string' && compactionData.phase.trim()
        ? compactionData.phase.trim()
        : 'unknown';
      const runId = typeof agentPayload.runId === 'string' && agentPayload.runId.trim()
        ? agentPayload.runId.trim()
        : 'unknown';
      console.log(`[OpenClawRuntime] received a compaction stream event for session ${sessionId}, run ${runId}, phase ${phase}.`);
      this.handleAgentCompactionEvent(sessionId, agentPayload.data);
      return;
    }
    if (stream === 'thinking') {
      const thinkingData = isRecord(agentPayload.data) ? { ...agentPayload.data } : agentPayload.data;
      if (isRecord(thinkingData)) {
        if (typeof thinkingData.text === 'string') {
          thinkingData.text = sanitizeThinkingText(thinkingData.text);
        }
        if (typeof thinkingData.delta === 'string') {
          thinkingData.delta = sanitizeThinkingText(thinkingData.delta);
        }
      }
      this.thinkingController.handleStream(sessionId, turn, thinkingData);
      return;
    }
  }

  private enqueuePendingAgentEvent(runId: string, payload: AgentEventPayload, seq?: number): void {
    const normalizedRunId = runId.trim();
    if (!normalizedRunId) return;
    if (this.isRecentlyClosedRunId(normalizedRunId)) return;

    const stream = typeof payload.stream === 'string' ? payload.stream.trim() : '';
    if (stream === 'lifecycle' && getAgentLifecyclePhase(payload.data) === AgentLifecyclePhase.Fallback) {
      return;
    }
    const hasToolShape = isRecord(payload.data) && typeof payload.data.toolCallId === 'string';
    const isSupportedStream = stream === 'tool'
      || stream === 'tools'
      || stream === 'thinking'
      || stream === 'lifecycle'
      || stream === 'compaction'
      || (!stream && hasToolShape);
    if (!isSupportedStream) return;

    const queued = this.pendingAgentEventsByRunId.get(normalizedRunId) ?? [];
    queued.push({
      runId: normalizedRunId,
      sessionKey: payload.sessionKey,
      stream: payload.stream,
      data: payload.data,
      ...(typeof seq === 'number' && Number.isFinite(seq) ? { seq } : {}),
    });
    if (queued.length > 240) {
      queued.shift();
    }
    this.pendingAgentEventsByRunId.set(normalizedRunId, queued);

    if (this.pendingAgentEventsByRunId.size > 400) {
      const oldestRunId = this.pendingAgentEventsByRunId.keys().next().value as string | undefined;
      if (oldestRunId) {
        this.pendingAgentEventsByRunId.delete(oldestRunId);
      }
    }
  }

  private flushPendingAgentEvents(sessionId: string, runId: string): void {
    const normalizedRunId = runId.trim();
    if (!normalizedRunId) return;

    const queued = this.pendingAgentEventsByRunId.get(normalizedRunId);
    if (!queued || queued.length === 0) return;
    this.pendingAgentEventsByRunId.delete(normalizedRunId);

    const turn = this.activeTurns.get(sessionId);
    if (!turn) {
      // turn 已结算（如 sessions_yield 之后）而队列还在：这批事件马上就要被丢弃，丢弃前先
      // 把子会话的 spawn / resume / read 结果交给 tracker，理由同
      // deliverSubagentToolEventToTracker 的方法注释。
      for (const event of queued) {
        if (!isRecord(event)) continue;
        const queuedStream = typeof event.stream === 'string' ? event.stream.trim() : '';
        this.deliverSubagentToolEventToTracker(sessionId, queuedStream, event.data);
      }
      return;
    }

    for (const event of queued) {
      this.dispatchAgentEvent(sessionId, turn, event);
    }
  }

  private resolveInteractiveSessionKey(
    sessionId: string,
    options: { requirePersistedChannelKey?: boolean } = {},
  ): string | null {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) return null;

    const session = this.store.getSession(normalizedSessionId);
    if (!session) return null;

    const activeTurnSessionKey = this.activeTurns.get(normalizedSessionId)?.sessionKey?.trim();
    if (activeTurnSessionKey) {
      return activeTurnSessionKey;
    }

    const managedSessionKey = this.toSessionKey(normalizedSessionId, session.agentId || 'main');
    if (session.scheduledTaskId?.trim()) {
      return managedSessionKey;
    }

    const rememberedSessionKey = this.getSessionKeysForSession(normalizedSessionId)
      .find((key) => !isManagedSessionKey(key));
    if (rememberedSessionKey) {
      return rememberedSessionKey;
    }

    const persistedChannelSession = this.channelSessionSync
      ?.getOpenClawSessionKeyForCoworkSession(normalizedSessionId);
    const persistedChannelSessionKey = persistedChannelSession?.sessionKey?.trim() ?? '';
    if (persistedChannelSessionKey && !isManagedSessionKey(persistedChannelSessionKey)) {
      return persistedChannelSessionKey;
    }
    if (options.requirePersistedChannelKey && persistedChannelSession?.isChannelSession) {
      throw new Error('Cannot patch IM channel session because the OpenClaw session key is missing.');
    }

    return managedSessionKey;
  }

  private rememberSessionKey(sessionId: string, sessionKey: string): void {
    const normalizedSessionKey = sessionKey.trim();
    if (!normalizedSessionKey) return;
    const cronKey = parseOpenClawCronSessionKey(normalizedSessionKey);
    if (cronKey) {
      const previousRawKey = this.latestCronSessionKeyByCacheKey.get(cronKey.cacheKey);
      if (previousRawKey && previousRawKey !== normalizedSessionKey) {
        this.sessionIdBySessionKey.delete(previousRawKey);
      }
      this.latestCronSessionKeyByCacheKey.set(cronKey.cacheKey, normalizedSessionKey);
    }
    this.sessionIdBySessionKey.set(normalizedSessionKey, sessionId);
  }

  /**
   * 把某个定时任务的会话绑定换到另一条本地会话上（超限卡片「新建对话」那条路）。
   *
   * 绑定一共三层，这是引擎事件那一层；另外两层是 `channelSessionSync` 的
   * `cron:<jobId>` 缓存与 store 里 `cowork_sessions.scheduled_task_id` 列 ——
   * main 侧在同一个同步回合里把三层一起换掉（见 ForkSession 的 rebindScheduledTask）。
   * 少换任何一层，那个时机就会把事件引回旧会话：缓存热时走内存、缓存冷时走库，
   * 同一轮事件在两处解析出不同会话，handleAgentEvent 的防串台闸会**逐条丢弃**。
   *
   * 这里**改指向、不删条目**：删掉的话 `resolveSessionIdBySessionKey` 会落到下面那串
   * 回落（claude_session_id → managed key → gateway key）上，那几个回落都认不出
   *「这个 job 现在归谁」，结果不可控。直接把每条写法都指到新会话，三条解析路一致。
   */
  rebindCronSession(jobId: string, newSessionId: string): void {
    const normalizedJobId = jobId.trim();
    const normalizedSessionId = newSessionId.trim();
    if (!normalizedJobId || !normalizedSessionId) return;

    this.channelSessionSync?.rebindCronSession(normalizedJobId, normalizedSessionId);

    const canonicalKey = buildOpenClawCronCacheKey(normalizedJobId);
    let reboundKeys = 0;
    for (const [sessionKey, sessionId] of [...this.sessionIdBySessionKey.entries()]) {
      if (parseOpenClawCronSessionKey(sessionKey)?.cacheKey !== canonicalKey) continue;
      if (sessionId === normalizedSessionId) continue;
      this.sessionIdBySessionKey.set(sessionKey, normalizedSessionId);
      reboundKeys += 1;
    }
    console.log('[OpenClawRuntime] rebound cron session binding:', {
      jobId: normalizedJobId,
      sessionId: normalizedSessionId,
      reboundKeys,
    });
  }

  private getDeletedChannelKey(sessionKey: string): string {
    const normalizedSessionKey = sessionKey.trim();
    return parseOpenClawCronSessionKey(normalizedSessionKey)?.cacheKey ?? normalizedSessionKey;
  }

  private resolveOrCreateChannelSession(sessionKey: string): string | null {
    if (!this.channelSessionSync) return null;
    this.emptyPolledMainSessionSignatures.delete(sessionKey);
    if (isCronSessionKey(sessionKey)) {
      if (this.isSystemOwnedCronSessionKey(sessionKey)) return null;
      return this.channelSessionSync.resolveOrCreateCronSession(sessionKey) ?? null;
    }
    return this.channelSessionSync.resolveOrCreateSession(sessionKey)
      ?? (!this.heartbeatSessionKeys.has(sessionKey)
        ? this.channelSessionSync.resolveOrCreateMainAgentSession(sessionKey)
        : null)
      ?? null;
  }

  private resolveSessionIdBySessionKey(sessionKey: string): string | null {
    const normalizedSessionKey = sessionKey.trim();
    if (!normalizedSessionKey) return null;

    const cronKey = parseOpenClawCronSessionKey(normalizedSessionKey);
    // 在飞 cron run 的归属钉优先于一切动态归属（2026-11-11 微信 51a2fb47 实证）：
    // run 中途改投递目标后，轮询会把 job 级 key 重指到新会话、latest 映射跟着
    // 换向 —— 钉子保证在飞的 agent/chat 事件流仍落回 run 起飞的会话，收口与
    // 起飞才对得上。run 不在飞（钉已摘/过期）时此处返回 null，回落到原有链路。
    if (cronKey) {
      const pinnedOwner = this.lookupPinnedCronRunOwner(normalizedSessionKey);
      if (pinnedOwner) {
        return pinnedOwner;
      }
    }
    const latestCronSessionKey = cronKey
      ? this.latestCronSessionKeyByCacheKey.get(cronKey.cacheKey)
      : undefined;
    const mappedSessionId = this.sessionIdBySessionKey.get(normalizedSessionKey)
      ?? (latestCronSessionKey
        ? this.sessionIdBySessionKey.get(latestCronSessionKey)
        : undefined);
    if (mappedSessionId) {
      return mappedSessionId;
    }

    const persistedSessionId = typeof this.store.getSessionIdByClaudeSessionId === 'function'
      ? this.store.getSessionIdByClaudeSessionId(normalizedSessionKey)
      : null;
    if (persistedSessionId) {
      this.rememberSessionKey(persistedSessionId, normalizedSessionKey);
      return persistedSessionId;
    }

    const parsedManagedSession = parseManagedSessionKey(normalizedSessionKey);
    if (!parsedManagedSession) {
      return this.resolveLocalSessionIdFromGatewaySessionKey(normalizedSessionKey);
    }

    const session = this.store.getSession(parsedManagedSession.sessionId);
    if (!session) {
      return null;
    }

    this.rememberSessionKey(session.id, normalizedSessionKey);
    this.rememberSessionKey(session.id, this.toSessionKey(session.id, session.agentId));
    return session.id;
  }

  private resolveLocalSessionIdFromGatewaySessionKey(sessionKey: string): string | null {
    const match = /^agent:([^:]+):([^:]+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(sessionKey);
    if (!match) {
      return null;
    }

    const [, agentId, source, candidateSessionId] = match;
    const session = this.store.getSession(candidateSessionId);
    if (!session) {
      console.debug(
        '[OpenClawRuntime] ignored gateway session key with unknown local session id',
        `sessionKey=${sessionKey}`,
        `agentId=${agentId}`,
        `source=${source}`,
      );
      return null;
    }
    const localAgentId = typeof session.agentId === 'string' && session.agentId.trim()
      ? session.agentId.trim()
      : 'main';
    if (agentId !== localAgentId) {
      console.debug(
        '[OpenClawRuntime] ignored gateway session key with mismatched local agent id',
        `sessionId=${candidateSessionId}`,
        `sessionKeyAgentId=${agentId}`,
        `localAgentId=${localAgentId}`,
        `source=${source}`,
      );
      return null;
    }

    this.rememberSessionKey(session.id, sessionKey);
    this.rememberSessionKey(session.id, this.toSessionKey(session.id, session.agentId));
    console.warn(
      '[OpenClawRuntime] resolved non-managed gateway session key to local session by id fallback',
      `sessionId=${session.id}`,
      `agentId=${agentId}`,
      `source=${source}`,
    );
    return session.id;
  }

  private nextTurnToken(sessionId: string): number {
    const nextToken = (this.latestTurnTokenBySession.get(sessionId) ?? 0) + 1;
    this.latestTurnTokenBySession.set(sessionId, nextToken);
    return nextToken;
  }

  private isCurrentTurnToken(sessionId: string, turnToken: number): boolean {
    return (this.latestTurnTokenBySession.get(sessionId) ?? 0) === turnToken;
  }

  private ensureFirstResponseTiming(turn: ActiveTurn): FirstResponseTiming {
    if (!turn.firstResponseTiming) {
      turn.firstResponseTiming = { turnStartedAtMs: turn.startedAtMs || Date.now() };
    }
    return turn.firstResponseTiming;
  }

  private logFirstResponseTiming(
    sessionId: string,
    turn: ActiveTurn,
    source: 'agent' | 'chat',
    visibleTextLength: number,
  ): void {
    const timing = this.ensureFirstResponseTiming(turn);
    if (timing.firstVisibleAssistantAtMs) {
      return;
    }

    const now = Date.now();
    timing.firstVisibleAssistantAtMs = now;
    timing.firstVisibleAssistantSource = source;
    this.emitActivity(sessionId, CoworkActivityStage.Generating, turn.runId);
    console.log(
      '[OpenClawRuntimeTiming] first visible assistant content received.',
      `Session ${sessionId}.`,
      `Run ${turn.runId}.`,
      `Source ${source}.`,
      `Visible text length ${visibleTextLength}.`,
      `Total ${formatTimingOffset(timing.turnStartedAtMs, now)}.`,
      `Gateway ready ${formatTimingDuration(timing.gatewayReadyStartedAtMs, timing.gatewayReadyEndedAtMs)}.`,
      `Model patch ${formatTimingDuration(timing.modelPatchStartedAtMs, timing.modelPatchEndedAtMs)}.`,
      `Prompt build ${formatTimingDuration(timing.promptBuildStartedAtMs, timing.promptBuildEndedAtMs)}.`,
      `History probe ${formatTimingDuration(timing.chatHistoryStartedAtMs, timing.chatHistoryEndedAtMs)}.`,
      `Chat send ack ${formatTimingDuration(timing.chatSendStartedAtMs, timing.chatSendAckAtMs)}.`,
      `Ack to lifecycle ${formatTimingDuration(timing.chatSendAckAtMs, timing.lifecycleStartedAtMs)}.`,
      `Lifecycle to first content ${formatTimingDuration(timing.lifecycleStartedAtMs, now)}.`,
      `Ack to first content ${formatTimingDuration(timing.chatSendAckAtMs, now)}.`,
    );
  }

  /**
   * Build the metadata for an assistant message that is being finalized.
   *
   * `updateMessage` replaces metadata wholesale, so writing a bare
   * `{isStreaming,isFinal}` clobbers everything the streaming path or a usage
   * event already persisted — most visibly `metadata.model`, which is the ONLY
   * source of the model name shown under the bubble (AssistantTurnBlock →
   * AssistantMessageMeta → getMessageModelLabel). Reported 2026-09-15 (auto mode)
   * and again 2026-09-24 (a turn the engine ended from a terminated tool batch:
   * that message carried no model at all). Every finalize path routes through
   * here; the model-label writers are indexed at logAssistantModelLabel.
   *
   * Label rule matches chat.final (see the comment there): a model already on the
   * message wins over the caller's fallback, because a usage event may have
   * reported the model that actually ran this turn.
   */
  private buildFinalAssistantMetadata(
    sessionId: string,
    messageId: string | null | undefined,
    fallbackModel?: string | null,
  ): CoworkMessageMetadata {
    const existing = (messageId ? this.store.getMessageMetadata?.(sessionId, messageId) : null) ?? {};
    const existingModel = typeof existing.model === 'string' && existing.model.trim() ? existing.model : '';
    const model = existingModel || fallbackModel || '';
    // 剥掉 existing 里可能残留的空串 model 再 spread（孪生 agent 的流式阶段会写下
    // `model: ''`），否则空串跟着 spread 存活，`...(model ? …)` 的守卫形同虚设。
    const { model: _staleEmptyModel, ...existingWithoutModel } = existing;
    return {
      ...existingWithoutModel,
      isStreaming: false,
      isFinal: true,
      ...(model ? { model } : {}),
    };
  }

  private reuseFinalAssistantMessage(
    sessionId: string,
    content: string,
    fallbackModel?: string | null,
  ): string | null {
    const session = this.store.getSession(sessionId);
    const messages = session?.messages ?? [];
    const messageId = findReusableFinalAssistantMessageId(messages, content);
    if (!messageId) {
      return null;
    }

    const finalMetadata = this.buildFinalAssistantMetadata(sessionId, messageId, fallbackModel);
    this.store.updateMessage(sessionId, messageId, {
      content,
      metadata: finalMetadata,
    });
    return messageId;
  }

  private reuseCommittedAssistantMessage(
    sessionId: string,
    turn: ActiveTurn,
    content: string,
  ): string | null {
    const session = this.store.getSession(sessionId);
    const messageId = findReusableCommittedAssistantMessageId(
      session?.messages ?? [],
      turn.lastCommittedAssistantMessageId,
      content,
    );
    if (!messageId) {
      return null;
    }

    const finalMetadata = this.buildFinalAssistantMetadata(sessionId, messageId, turn.model);
    this.store.updateMessage(sessionId, messageId, {
      content,
      metadata: finalMetadata,
    });
    this.emit('messageUpdate', sessionId, messageId, content, finalMetadata);
    return messageId;
  }

  private removeRedundantFinalPrefixSegment(
    sessionId: string,
    finalMessageId: string | null | undefined,
    finalText: string,
  ): void {
    const session = this.store.getSession(sessionId);
    const messages = session?.messages ?? [];
    const redundantMessageId = findRedundantFinalPrefixMessageId(messages, finalMessageId, finalText);
    if (!redundantMessageId) {
      return;
    }

    console.debug(
      '[OpenClawRuntime] removing redundant assistant prefix segment before final.',
      `sessionId=${sessionId}`,
      `messageId=${redundantMessageId}`,
      `finalMessageId=${finalMessageId ?? 'pending'}`,
    );
    this.deleteAssistantMessage(sessionId, redundantMessageId);
  }

  private resolveAssistantMessageIdForUsage(sessionId: string, preferredMessageId?: string | null): string | undefined {
    const session = this.store.getSession(sessionId);
    if (!session) {
      return undefined;
    }
    const isVisibleAssistant = (message: CoworkMessage): boolean =>
      message.type === 'assistant' && !isSilentReplyText(message.content);
    if (
      preferredMessageId
      && session.messages.some((message) => message.id === preferredMessageId && isVisibleAssistant(message))
    ) {
      return preferredMessageId;
    }
    for (let i = session.messages.length - 1; i >= 0; i--) {
      if (isVisibleAssistant(session.messages[i])) {
        return session.messages[i].id;
      }
    }
    return undefined;
  }

  /**
   * 记下「这个 run 发过 lifecycle error」。同一个 runId 稍后若再收到 lifecycle
   * `start`，说明引擎没有终结它 —— 见 lifecycleErroredRunIdAtMs 的字段注释。
   */
  private noteLifecycleErrorForRun(runId: string | null | undefined): void {
    if (!runId) return;
    const now = Date.now();
    for (const [trackedRunId, atMs] of this.lifecycleErroredRunIdAtMs) {
      if (now - atMs > OpenClawRuntimeAdapter.LIFECYCLE_ERROR_RESTART_TTL_MS) {
        this.lifecycleErroredRunIdAtMs.delete(trackedRunId);
      }
    }
    for (const [trackedRunId, atMs] of this.lifecycleRestartedRunIdAtMs) {
      if (now - atMs > OpenClawRuntimeAdapter.LIFECYCLE_ERROR_RESTART_TTL_MS) {
        this.lifecycleRestartedRunIdAtMs.delete(trackedRunId);
      }
    }
    this.lifecycleErroredRunIdAtMs.set(runId, now);
  }

  /**
   * 同一个 runId 在 error 之后又收到 lifecycle `start`：那条 error 不再是终态，
   * 兜底窗口开火时必须丢弃它，否则会把正在恢复的会话判死。
   */
  private noteLifecycleRunRestartAfterError(runId: string | null | undefined): void {
    if (!runId) return;
    if (!this.lifecycleErroredRunIdAtMs.delete(runId)) return;
    this.lifecycleRestartedRunIdAtMs.set(runId, Date.now());
    console.log(
      `[OpenClawRuntime] run ${runId} restarted after a lifecycle error; the pending error fallback will be discarded.`,
    );
  }

  private handleAgentLifecycleEvent(sessionId: string, data: unknown, eventRunId?: string): void {
    if (!isRecord(data)) return;
    const phase = getAgentLifecyclePhase(data);
    if (phase === AgentLifecyclePhase.Fallback) {
      return;
    }
    if (phase === AgentLifecyclePhase.Start) {
      this.noteLifecycleRunRestartAfterError(eventRunId);
      const startingTurn = this.activeTurns.get(sessionId);
      // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
      if (!this.isPrewarmTurnActive(startingTurn)) {
        this.store.updateSession(sessionId, { status: 'running' });
        this.emitSessionStatus(sessionId, 'running');
      }
      if (startingTurn) {
        this.emitActivity(sessionId, CoworkActivityStage.Thinking, startingTurn.runId);
        const timing = this.ensureFirstResponseTiming(startingTurn);
        if (timing.lifecycleStartedAtMs) {
          return;
        }
        timing.lifecycleStartedAtMs = Date.now();
        console.log(
          '[OpenClawRuntimeTiming] agent lifecycle started.',
          `Session ${sessionId}.`,
          `Run ${eventRunId ?? startingTurn.runId}.`,
          `Total ${formatTimingOffset(timing.turnStartedAtMs, timing.lifecycleStartedAtMs)}.`,
          `Ack to lifecycle ${formatTimingDuration(timing.chatSendAckAtMs, timing.lifecycleStartedAtMs)}.`,
        );
      }
    }
    if (phase === AgentLifecyclePhase.End) {
      // Detect announce completion — mark subagent done and skip parent turn
      // lifecycle handling (announce is an embedded run, not the parent's end).
      if (eventRunId && this.subagentTracker.tryMarkDoneFromAnnounceRunId(eventRunId)) {
        return;
      }
      const endingTurn = this.activeTurns.get(sessionId);
      if (endingTurn) {
        endingTurn.lastAttemptEndedAtMs = Date.now();
      }
      const endingRunId = eventRunId
        ?? endingTurn?.runId
        ?? (isRecord(data) && typeof data.runId === 'string' ? data.runId : null);
      if (
        endingTurn?.planMode
        && endingTurn.planModeSafetyRecoveryPending
        && (!endingRunId || !endingTurn.planModeSafetyRecoveryAbortedRunId || endingRunId === endingTurn.planModeSafetyRecoveryAbortedRunId)
      ) {
        this.schedulePlanModeSafetyRecovery(
          sessionId,
          endingTurn,
          OpenClawRuntimeAdapter.PLAN_MODE_SAFETY_RECOVERY_AFTER_LIFECYCLE_END_MS,
          'aborted run lifecycle ended',
        );
        return;
      }
      if (endingTurn && this.isWaitingForRecoverableFollowup(endingTurn)) {
        this.scheduleLifecycleEndFallback(
          sessionId,
          endingTurn,
          endingRunId ?? undefined,
          OpenClawRuntimeAdapter.TOOL_USE_FINAL_LIFECYCLE_END_GRACE_MS,
        );
        return;
      }
      if (
        endingTurn?.finalCompletionTimer &&
        endingTurn.finalCompletionFlushOnLifecycleEnd !== false &&
        (!endingRunId || endingTurn.knownRunIds.has(endingRunId))
      ) {
        void this.completeDeferredChatFinalNow(
          sessionId,
          endingTurn,
          endingRunId ?? endingTurn.finalCompletionRunId ?? endingTurn.runId,
        );
        return;
      }
      if (endingTurn?.finalCompletionTimer && endingTurn.finalCompletionFlushOnLifecycleEnd === false) {
        // Silent memory-maintenance turns intentionally outlive the maintenance
        // run's lifecycle=end so the original user request can continue in the
        // follow-up run. Completing here would mark that follow-up run as closed.
        return;
      }
      // Deferred completion fallback: the gateway should send a `chat state=final`
      // event that triggers handleChatFinal(). But after the OpenClaw upgrade, this
      // event may not arrive reliably for IM channel sessions.  The agent lifecycle
      // `phase=end` event IS reliable.  Wait a short window for handleChatFinal() to
      // run; if the turn is still active after that, complete it ourselves.
      const fallbackDelayMs = endingTurn?.lastToolUseChatFinalAtMs
        ? OpenClawRuntimeAdapter.TOOL_USE_FINAL_LIFECYCLE_END_GRACE_MS
        : OpenClawRuntimeAdapter.CHAT_FINAL_COMPLETION_GRACE_MS;
      this.scheduleLifecycleEndFallback(sessionId, endingTurn, endingRunId ?? undefined, fallbackDelayMs);
    }

    if (phase === AgentLifecyclePhase.Error) {
      // Deferred error fallback: the gateway should also send a `chat state=error`
      // event that triggers handleChatError().  But after the OpenClaw upgrade, this
      // event may not arrive reliably — similar to the phase=end / chat final gap.
      // Wait for the gateway chat error or retry/compaction path to settle first;
      // if the turn is still active after that, surface the error ourselves.
      const rawErrorMessage = typeof data.error === 'string' ? data.error.trim() : 'OpenClaw run failed';
      const errorMetadata = normalizeOpenClawSafeRuntimeErrorMetadata(data);
      const errorTurn = this.activeTurns.get(sessionId);
      const errorRunId = eventRunId
        ?? errorTurn?.runId
        ?? (typeof data.runId === 'string' ? data.runId : null);
      this.noteLifecycleErrorForRun(errorRunId);
      // 失败的终态在 lifecycle phase=error 这一刻就已经确定，但下面的兜底窗口要等到
      // gateway 的 chat error（或 20s 超时）才落状态。这段窗口里任务调度侧的结算
      // 还会把会话刷成 completed（见 markCronSessionFinished），侧边栏因此长时间显示
      // 「已完成」——2026-09-27 实测定时任务失败后 15s 图标才变红。
      // 这里只提前状态位：错误消息、chat.abort、turn 清理仍留在兜底窗口里，语义不变。
      if (errorTurn && !this.isPrewarmTurnActive(errorTurn)) {
        // 2026-11-06「会话闪烁」根治点（诊断包 307a8485）：提前翻转**必须先过自愈
        // 判定**。CoworkTurnRecovery 的三条硬约束之一就是「重试/换模型期间不落
        // error、界面维持正在思考」——但这条提前翻转是 2026-09-27 加的，早于
        // 2026-10-14 的统一自愈入口，没有任何重试闸：phase=error 先把会话刷成
        // error，1~4s 退避后 performTurnRecoveryReDrive 又翻回 running，同一次失败
        // 循环 8 轮 = 界面上 error/running 各闪 14 次（输入框解锁再上锁、扫光停了
        // 再走）。自愈接管（返回 true）就不翻 error、让会话停在 running —— 用户
        // 看到的是稳定的「正在重试…」（Retrying stage 已由 reDrive/switch 排定时
        // 广播）。
        //
        // 幂等性由 maybeAutoRetryTurn 自己保证：turnRecoveryInFlight 直通返回 true
        // 不再扣预算；从这里排定后，chat.error（handleChatError）与 20s 兜底窗口
        // 的两处同款调用都会被它原样接管。cron/IM 轮没有重发载荷，在这里返回
        // false → 提前翻转照走，2026-09-27 修复的「15s 变红」行为不翻案。
        //
        // ⚠️ 接管时**不 return**：下面的 20s 兜底窗口（引擎原地重跑同一 runId 的
        // 丢弃、迟到终态的 chat.abort）必须照排 —— 兜底回调里的同款调用会因
        // turnRecoveryInFlight 直通而变 no-op，重驱起跑后新 turn 的 knownRunIds
        // 检查也会让它早退。跳过兜底等于把「引擎自己重启了这个 run」的场景暴露
        // 给并发重发。
        const recoveryScheduled = this.maybeAutoRetryTurn(
          sessionId,
          errorTurn,
          { errorMessage: rawErrorMessage, errorMetadata },
        );
        if (!recoveryScheduled) {
          const failingSession = this.store.getSession(sessionId);
          if (failingSession && failingSession.status !== 'error') {
            this.store.updateSession(sessionId, { status: 'error' });
            this.emitSessionStatus(sessionId, 'error');
            this.notifySessionsChanged(sessionId);
          }
        }
      }
      setTimeout(() => {
        // 同一个 runId 在 error 之后又收到过 lifecycle start：引擎没有终结这个 run
        // （原地重跑），这条 error 已被它自己推翻，丢弃即可——不置状态、不发错误条、
        // 不 abort。会话停在 running，让引擎自己跑完。
        if (errorRunId && this.lifecycleRestartedRunIdAtMs.delete(errorRunId)) {
          console.log(
            `[OpenClawRuntime] discarded a stale lifecycle error for session ${sessionId}: run ${errorRunId} restarted after the error.`,
          );
          return;
        }
        const turn = this.activeTurns.get(sessionId);
        if (!turn) return; // Already handled by handleChatError
        // If a different run started while the fallback was pending, leave it alone.
        if (errorRunId && !turn.knownRunIds.has(errorRunId)) return;
        // 2026-10-14 统一自愈入口 2/4：lifecycle error 兜底杀 run 前先过重试
        // 预算（同模型 3 次 → 换候选）——能自愈就不用 abort + 终态。
        if (this.maybeAutoRetryTurn(sessionId, turn, { errorMessage: rawErrorMessage, errorMetadata })) {
          return;
        }
        const resolved = this.resolveTurnErrorMessageWithToolLoopContext(turn, rawErrorMessage, errorMetadata);
        const resolvedError = resolved.resolvedError;
        const errorMessage = resolvedError.message;
        const errorDetail = this.buildTurnErrorDetail(sessionId, turn, resolved.detailRawErrorMessage, errorMessage, errorMetadata);
        console.log(`[OpenClawRuntime] lifecycle error fallback surfaced an error after waiting for the gateway chat error event in session ${sessionId}: ${errorMessage}`);
        // Abort the retrying run on the gateway so the session is freed for new messages.
        // Without this, the gateway continues retrying indefinitely and rejects subsequent chat.send requests.
        const client = this.gatewayClient;
        if (client) {
          console.log(`[OpenClawRuntime] lifecycle error fallback is aborting gateway run ${turn.runId} after the retry grace window for ${turn.sessionKey}.`);
          void client.request('chat.abort', {
            sessionKey: turn.sessionKey,
            runId: turn.runId,
          }).catch((err) => {
            console.warn('[OpenClawRuntime] lifecycle error fallback: chat.abort failed:', err);
          });
        }
        const erroredSessionKey = turn.sessionKey;
        // 同 chat.error 出口：退化输出的 assistant 消息已在流式阶段落库，这里清掉
        //（判据与现场见 deleteRepetitiveAssistantMessages）。
        this.deleteRepetitiveAssistantMessages(sessionId);
        this.store.updateSession(sessionId, { status: 'error' });
        const errorMsg = this.store.addMessage(sessionId, {
          type: 'system',
          content: errorMessage,
          metadata: buildRuntimeErrorMetadata({
            ...resolvedError,
            ...(errorDetail ? { errorDetail } : {}),
          }),
        });
        this.emit('message', sessionId, errorMsg);
        this.emit('error', sessionId, errorMessage);
        this.cleanupSessionTurn(sessionId);
        this.rejectTurn(sessionId, new Error(errorMessage));
        void this.syncSessionHistoryFromGateway(sessionId, erroredSessionKey);
      }, OpenClawRuntimeAdapter.LIFECYCLE_ERROR_FALLBACK_DELAY_MS);
    }
  }

  private getContextCompactionContent(status: ContextCompactionStatus): string {
    switch (status) {
      case ContextCompactionStatus.Running:
        return 'Context compaction in progress';
      case ContextCompactionStatus.Retrying:
        return 'Context compaction completed, continuing task';
      case ContextCompactionStatus.Failed:
        return 'Context compaction did not complete';
      case ContextCompactionStatus.Completed:
      default:
        return 'Context compaction completed';
    }
  }

  private getSessionMessage(sessionId: string, messageId: string | undefined): CoworkMessage | null {
    if (!messageId) return null;
    const session = this.store.getSession(sessionId);
    return session?.messages.find((message) => message.id === messageId) ?? null;
  }

  private buildContextCompactionMetadata(
    turn: ActiveTurn,
    status: ContextCompactionStatus,
    timestamp: number,
  ): CoworkMessageMetadata {
    return {
      kind: CoworkSystemMessageKind.ContextCompaction,
      mode: ContextCompactionMode.Auto,
      status,
      runId: turn.runId,
      startedAt: turn.contextCompactionStartedAt ?? timestamp,
      ...(status !== ContextCompactionStatus.Running ? { completedAt: timestamp } : {}),
    };
  }

  private createContextCompactionMessage(sessionId: string, turn: ActiveTurn, timestamp: number): void {
    turn.contextCompactionStartedAt = timestamp;
    const metadata = this.buildContextCompactionMetadata(turn, ContextCompactionStatus.Running, timestamp);
    const message = this.store.addMessage(sessionId, {
      type: 'system',
      content: this.getContextCompactionContent(ContextCompactionStatus.Running),
      metadata,
    }, timestamp);
    turn.contextCompactionMessageId = message.id;
    this.emit('message', sessionId, message);
  }

  private markContextCompactionRunning(sessionId: string, turn: ActiveTurn, timestamp: number): void {
    const existingMessage = this.getSessionMessage(sessionId, turn.contextCompactionMessageId);
    if (existingMessage?.metadata?.status !== ContextCompactionStatus.Running) {
      this.createContextCompactionMessage(sessionId, turn, timestamp);
      return;
    }

    const metadata = this.buildContextCompactionMetadata(turn, ContextCompactionStatus.Running, timestamp);
    const content = this.getContextCompactionContent(ContextCompactionStatus.Running);
    this.store.updateMessage(sessionId, existingMessage.id, {
      content,
      metadata,
    });
    this.emit('messageUpdate', sessionId, existingMessage.id, content, metadata);
  }

  private updateContextCompactionMessage(
    sessionId: string,
    turn: ActiveTurn,
    status: ContextCompactionStatus,
    timestamp: number,
  ): void {
    const existingMessage = this.getSessionMessage(sessionId, turn.contextCompactionMessageId);
    if (!existingMessage) {
      return;
    }

    const metadata = this.buildContextCompactionMetadata(turn, status, timestamp);
    const content = this.getContextCompactionContent(status);
    this.store.updateMessage(sessionId, existingMessage.id, {
      content,
      metadata,
    });
    this.emit('messageUpdate', sessionId, existingMessage.id, content, metadata);
  }

  private handleAgentCompactionEvent(sessionId: string, data: unknown): void {
    if (!isRecord(data)) {
      console.warn(`[OpenClawRuntime] ignored a context compaction event for session ${sessionId} because the payload was invalid.`);
      return;
    }
    const phase = typeof data.phase === 'string' ? data.phase.trim() : '';
    const turn = this.activeTurns.get(sessionId);
    if (phase === 'start') {
      if (turn) {
        turn.hasContextCompactionEvent = true;
        this.markContextCompactionRunning(sessionId, turn, Date.now());
      }
      // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
      if (!this.isPrewarmTurnActive(turn)) {
        this.store.updateSession(sessionId, { status: 'running' });
        this.emitSessionStatus(sessionId, 'running');
        this.emitContextMaintenance(sessionId, true);
      }
      this.refreshContinuityCapsule(sessionId, ContinuityCapsuleSource.PreCompaction);
      console.log(`[OpenClawRuntime] context compaction started for session ${sessionId}.`);
      return;
    }
    if (phase !== 'end') {
      console.debug(`[OpenClawRuntime] ignored a context compaction event for session ${sessionId} because phase ${phase || 'unknown'} is unsupported.`);
      return;
    }

    if (turn) {
      turn.hasContextCompactionEvent = false;
    }
    // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
    if (!this.isPrewarmTurnActive(turn)) {
      this.store.updateSession(sessionId, { status: 'running' });
      this.emitSessionStatus(sessionId, 'running');
    }
    const completed = data.completed === true;
    const willRetry = data.willRetry === true;
    let compactionStatus: ContextCompactionStatus = ContextCompactionStatus.Failed;
    if (willRetry) {
      compactionStatus = ContextCompactionStatus.Retrying;
    } else if (completed) {
      compactionStatus = ContextCompactionStatus.Completed;
    }
    if (turn) {
      this.updateContextCompactionMessage(sessionId, turn, compactionStatus, Date.now());
    }
    if (turn && willRetry) {
      this.waitForRecoverableOpenClawRetry(sessionId, turn, turn.runId, {
        reason: 'context compaction requested retry',
        graceMs: OpenClawRuntimeAdapter.VISIBLE_FINAL_CONTINUATION_GRACE_MS,
      });
    } else {
      this.emitContextMaintenance(sessionId, false);
    }
    console.log(`[OpenClawRuntime] context compaction ended for session ${sessionId}, completed=${completed}, willRetry=${willRetry}.`);
    if (completed) {
      this.refreshContinuityCapsule(sessionId, ContinuityCapsuleSource.PostCompaction, {
        compactedAt: Date.now(),
      });
      void this.logContextCompactionDiagnostic({
        sessionId,
        mode: 'auto',
        compacted: true,
      });
      this.refreshAndEmitContextUsage(sessionId);
      setTimeout(() => {
        this.refreshAndEmitContextUsage(sessionId);
      }, 1500);
    }
  }

  private refreshAndEmitContextUsage(sessionId: string): void {
    void this.getContextUsage(sessionId).then((usage) => {
      if (usage) {
        this.emit('contextUsageUpdate', sessionId, usage);
      }
    }).catch((error) => {
      console.warn('[OpenClawRuntime] context usage refresh after compaction failed:', error);
    });
  }

  private scheduleLifecycleEndFallback(
    sessionId: string,
    turn: ActiveTurn | undefined,
    endingRunId: string | undefined,
    delayMs: number,
  ): void {
    if (!turn) return;
    if (turn.lifecycleEndFallbackTimer) {
      clearTimeout(turn.lifecycleEndFallbackTimer);
    }
    const turnToken = turn.turnToken;
    turn.lifecycleEndFallbackTimer = setTimeout(() => {
      const currentTurn = this.activeTurns.get(sessionId);
      if (!currentTurn || currentTurn.turnToken !== turnToken) return;
      currentTurn.lifecycleEndFallbackTimer = undefined;
      if (endingRunId && !currentTurn.knownRunIds.has(endingRunId)) return;
      if (this.isWaitingForRecoverableFollowup(currentTurn) || currentTurn.finalCompletionTimer) {
        console.debug('[OpenClawRuntime] lifecycle end fallback stayed open while waiting for retry follow-up.');
        return;
      }
      console.log('[OpenClawRuntime] agent lifecycle end fallback completed a turn that missed chat final.');
      void this.completeChannelTurnFallback(sessionId, currentTurn);
    }, delayMs);
    console.debug('[OpenClawRuntime] scheduled lifecycle end fallback for missing chat.final.');
  }

  private cancelLifecycleEndFallback(sessionId: string, turn: ActiveTurn, reason: string): void {
    if (!turn.lifecycleEndFallbackTimer) return;
    clearTimeout(turn.lifecycleEndFallbackTimer);
    turn.lifecycleEndFallbackTimer = undefined;
    // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
    if (!this.isPrewarmTurnActive(turn)) {
      this.store.updateSession(sessionId, { status: 'running' });
      this.emitSessionStatus(sessionId, 'running');
    }
    console.debug(`[OpenClawRuntime] canceled lifecycle end fallback because ${reason}.`);
  }

  /**
   * Fallback completion for turns that never received a `chat state=final`
   * event. Called from handleAgentLifecycleEvent after a delay to give the normal
   * handleChatFinal path time to run first.
   */
  private async completeChannelTurnFallback(sessionId: string, turn: ActiveTurn): Promise<void> {
    if (!this.activeTurns.has(sessionId)) return;

    try {
      if (isManagedSessionKey(turn.sessionKey)) {
        await this.syncFinalAssistantWithHistory(sessionId, turn);
      } else {
        await this.syncSessionHistoryFromGateway(sessionId, turn.sessionKey);
      }
    } catch (error) {
      console.warn('[OpenClawRuntime] fallback final sync failed:', error);
    }

    // Re-check after async final sync — handleChatFinal may have run in the meantime
    if (!this.activeTurns.has(sessionId)) return;
    if (this.isWaitingForRecoverableFollowup(turn) || turn.finalCompletionTimer) return;

    const fallbackContinuation = this.shouldWaitForLifecycleFallbackContinuation(sessionId, turn);
    if (fallbackContinuation.wait) {
      this.waitForRecoverableOpenClawRetry(sessionId, turn, turn.runId, {
        reason: fallbackContinuation.reason,
        graceMs: fallbackContinuation.graceMs,
        pendingThinkingOnlyHint: fallbackContinuation.pendingThinkingOnlyHint,
        pendingVisibleFinalContinuation: fallbackContinuation.pendingVisibleFinalContinuation,
      });
      console.debug(
        '[OpenClawRuntime] lifecycle fallback stayed open after history sync because a retry may follow.',
        `sessionId=${sessionId}`,
        `runId=${turn.runId}`,
        `reason=${fallbackContinuation.reason}`,
        `toolResultChars=${fallbackContinuation.toolResultChars}`,
        `visibleTextLen=${fallbackContinuation.visibleTextLen}`,
      );
      return;
    }

    // Sync usage metadata (same logic as handleChatFinal)
    if (turn.sessionKey) {
      const targetMessageId = this.resolveAssistantMessageIdForUsage(sessionId, turn.assistantMessageId);
      if (targetMessageId) {
        void this.syncUsageMetadata(sessionId, turn.sessionKey, targetMessageId);
      }
    }

    if (this.hasTurnToolWork(sessionId, turn)) {
      turn.allowRecentlyClosedRunRetryReopenOnCleanup = true;
    }

    // 同上：预热 ping 轮不碰会话状态、不推完成事件，否则 updated_at 被刷新，
    // 左侧列表无端把它顶到「刚刚」。
    if (!turn.isPrewarmTurn) {
      this.store.updateSession(sessionId, { status: 'completed' });
    }
    coworkTrace(sessionId, 'engine.complete', `runId=${turn.runId}`);
    finishCoworkTurn(sessionId);
    if (!turn.isPrewarmTurn) {
      this.emit('complete', sessionId, turn.runId);
    }
    this.cleanupSessionTurn(sessionId);
    this.resolveTurn(sessionId);
  }

  /**
   * 引擎在模型还在写文件类工具调用的参数时（phase: input_delta）流式发
   * `+N/-M` 行数计数。OpenClaw 的实时计数器让一段最长的静默——生成大
   * 文件——变成屏幕上可见的、跳动的数字。此时调用还没带真实输入；匹配的
   * `start` 事件会填进来。抄自上游 LobsterAI handleToolInputDelta。
   */
  private handleToolInputDelta(
    sessionId: string,
    turn: ActiveTurn,
    toolCallId: string,
    toolName: string,
    data: Record<string, unknown>,
  ): void {
    if (turn.planMode) return;
    const liveEditDiff = readLiveEditDiff(data.diff);
    if (!liveEditDiff) return;
    const content = `Using tool: ${toolName}`;
    const metadata: CoworkMessageMetadata = {
      toolName,
      toolInput: {},
      toolUseId: toolCallId,
      isGenerating: true,
      liveEditDiff,
    };
    const existingMessageId = turn.toolUseMessageIdByToolCallId.get(toolCallId);
    if (existingMessageId) {
      // 只有这里创建的占位才能被刷新；已经 start 的步骤带真实输入，
      // 迟到的 delta 不能抹掉它。
      if (!turn.generatingToolCallIds?.has(toolCallId)) return;
      this.store.updateMessage(sessionId, existingMessageId, { metadata });
      this.emit('messageUpdate', sessionId, existingMessageId, content, metadata);
      return;
    }
    this.splitAssistantSegmentBeforeTool(sessionId, turn, toolCallId);
    turn.agentAssistantTextLength = 0;
    const toolUseMessage = this.store.addMessage(sessionId, { type: 'tool_use', content, metadata });
    turn.toolUseMessageIdByToolCallId.set(toolCallId, toolUseMessage.id);
    (turn.generatingToolCallIds ??= new Set()).add(toolCallId);
    this.emit('message', sessionId, toolUseMessage);
    this.turnHistorySync.scheduleThinking(sessionId, toolCallId);
  }

  private handleAgentToolEvent(sessionId: string, turn: ActiveTurn, data: unknown): void {
    if (!isRecord(data)) return;

    const rawPhase = typeof data.phase === 'string' ? data.phase.trim() : '';
    const phase = rawPhase === 'end' ? 'result' : rawPhase;
    const toolCallId = typeof data.toolCallId === 'string' ? data.toolCallId.trim() : '';

    if (isContextMaintenanceToolEvent(data)) {
      turn.hasContextMaintenanceTool = true;
      if (toolCallId) {
        turn.contextMaintenanceToolCallIds.add(toolCallId);
      }
      // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
      if (!this.isPrewarmTurnActive(turn)) {
        this.store.updateSession(sessionId, { status: 'running' });
        this.emitSessionStatus(sessionId, 'running');
        this.emitContextMaintenance(sessionId, true);
      }
      return;
    }
    if (toolCallId && turn.contextMaintenanceToolCallIds.has(toolCallId)) {
      return;
    }
    if (toolCallId && turn.planModeSuppressedToolCallIds?.has(toolCallId)) {
      return;
    }

    if (!toolCallId) return;

    const toolNameRaw = typeof data.name === 'string' ? data.name.trim() : '';
    const toolName = toolNameRaw || 'Tool';

    // 引擎在模型还在写文件类工具参数时（phase: input_delta）流式发 +N/-N 行数
    // 计数。此时调用还没开始执行——按上游做法落一条带实时计数的占位步骤，
    // 把一大段最长的静默（生成大文件）变成屏幕上跳动的数字。抄自上游
    // LobsterAI handleToolInputDelta。
    if (phase === OPENCLAW_TOOL_INPUT_DELTA_PHASE) {
      this.handleToolInputDelta(sessionId, turn, toolCallId, toolName, data);
      return;
    }
    if (phase !== 'start' && phase !== 'update' && phase !== 'result') return;

    // start 是唯一携带 args 的相位；缓存下来供 result 时的同参数重发闸回填
    // （见 ActiveTurn.toolArgsByToolCallId 注释）。result 拿不到也不在此造数
    // —— 重发闸对 undefined 的处理是「无判据、不计数」。
    if (phase === 'start' && data.args !== undefined && data.args !== null) {
      (turn.toolArgsByToolCallId ??= new Map()).set(toolCallId, data.args);
    }

    if (phase === 'start' && isGeneratedSkillCatalogRead(toolNameRaw, data.args)) {
      turn.generatedSkillCatalogReadToolCallIds.add(toolCallId);
      return;
    }
    if (turn.generatedSkillCatalogReadToolCallIds.has(toolCallId)) return;
    logThinkingDiagnostic(
      'tool-event',
      `sessionId=${sessionId}`,
      `phase=${phase}`,
      `tool=${toolName}`,
      `toolCall=${toolCallId.slice(-12)}`,
      `assistantMessage=${turn.assistantMessageId ?? '-'}`,
      `thinkingMessage=${turn.thinking.messageId ?? '-'}`,
      `thinkingChars=${turn.thinking.currentText.length}`,
    );

    if (phase === 'start' && turn.planMode) {
      const blockedReason = getPlanModeBlockedToolReason(toolNameRaw, data.args);
      if (blockedReason) {
        console.warn(
          `[OpenClawRuntime] blocked ${toolName} in plan mode for session ${sessionId}: ${blockedReason}.`,
        );
        (turn.planModeSuppressedToolCallIds ??= new Set()).add(toolCallId);
        if (turn.planModeRecoveryAttempted || turn.planModeSafetyRecoveryPending) {
          console.warn(
            `[OpenClawRuntime] stopped plan mode session ${sessionId} after a repeated blocked tool call.`,
          );
          this.stopSession(sessionId);
          return;
        }
        turn.planModeRecoveryAttempted = true;
        turn.planModeSafetyRecoveryPending = true;
        turn.planModeSafetyRecoveryAbortedRunId = turn.runId;
        void Promise.resolve().then(() => this.requireGatewayClient().request('chat.abort', {
          sessionKey: turn.sessionKey,
          runId: turn.runId,
        })).catch((error) => {
          if (this.activeTurns.get(sessionId) !== turn || !turn.planModeSafetyRecoveryPending) return;
          turn.planModeSafetyRecoveryPending = false;
          console.error(
            `[OpenClawRuntime] failed to abort a blocked plan mode tool for session ${sessionId}:`,
            error,
          );
          this.stopSession(sessionId);
        });
        return;
      }
      if (shouldSuppressPlanModeToolEvent(toolNameRaw, data.args)) {
        (turn.planModeSuppressedToolCallIds ??= new Set()).add(toolCallId);
        console.debug(
          `[OpenClawRuntime] suppressed a read-only ${toolName} event from the plan mode transcript for session ${sessionId}.`,
        );
        return;
      }
    }

    if (toolNameRaw.toLowerCase() === 'browser') {
      const isError = resolveToolEventIsError(data);
      const browserArgs = isRecord(data.args) ? data.args : {};
      const browserResult = isRecord(data.result) ? data.result : {};
      const browserResultDetails = isRecord(browserResult.details) ? browserResult.details : {};
      const readBrowserEventString = (value: unknown): string | undefined => (
        typeof value === 'string' && value.trim() ? value.trim() : undefined
      );
      const browserAction = readBrowserEventString(browserArgs.action);
      const browserProfile = readBrowserEventString(browserArgs.profile);
      const browserTargetId = readBrowserEventString(browserResultDetails.targetId)
        ?? readBrowserEventString(browserResult.targetId)
        ?? readBrowserEventString(browserArgs.targetId);
      try {
        this.options.onBrowserToolEvent?.({
          sessionId,
          phase,
          ...(browserAction ? { action: browserAction } : {}),
          ...(browserProfile ? { profile: browserProfile } : {}),
          ...(browserTargetId ? { targetId: browserTargetId } : {}),
          ...(phase === AgentBrowserToolPhase.Result ? { isError } : {}),
        });
      } catch (error) {
        console.warn('[OpenClawRuntime] Browser observation callback failed.', error);
      }
      const browserEventSummary = `[OpenClawRuntime] browser tool event: phase=${phase}`
        + ` action=${browserAction ?? 'unknown'} toolCallId=${toolCallId}`
        + (browserTargetId ? ` targetId=${browserTargetId}` : '');
      if (phase === AgentBrowserToolPhase.Result && isError) {
        console.warn(`${browserEventSummary} failed.`);
      } else {
        console.debug(browserEventSummary);
      }
    }

    if (!turn.toolUseMessageIdByToolCallId.has(toolCallId)) {
      // Absolute backstop only. Legitimate long tasks (build a deck, render
      // thumbnails, poll a media task) fire hundreds of tool calls, so a flat
      // cap this low used to kill successful work mid-flight (2026-09-21
      // mid-autumn PPT case). The real runaway signal — a dead external
      // service making the engine retry forever — is handled by the
      // consecutive-failure breaker in the result branch below; this counter
      // just bounds a genuinely infinite loop.
      const maxToolCalls = resolveMaxToolCallsPerTurn();
      if (turn.toolUseMessageIdByToolCallId.size >= maxToolCalls) {
        console.warn(
          `[OpenClawRuntime] runaway tool loop: session ${sessionId} hit ${turn.toolUseMessageIdByToolCallId.size} distinct tool calls (cap ${maxToolCalls}); stopping the turn.`,
        );
        const runawayMessage = this.store.addMessage(sessionId, {
          type: 'assistant',
          content: `已自动停止：本次对话的工具调用次数超过上限（${maxToolCalls} 次系统上限）。建议把任务拆成几个更小的步骤再试。`,
        });
        this.emit('message', sessionId, runawayMessage);
        this.stopSession(sessionId);
        return;
      }
      this.splitAssistantSegmentBeforeTool(sessionId, turn, toolCallId);
      turn.agentAssistantTextLength = 0;

      const toolUseMessage = this.store.addMessage(sessionId, {
        type: 'tool_use',
        content: `Using tool: ${toolName}`,
        metadata: {
          toolName,
          toolInput: toToolInputRecord(data.args),
          toolUseId: toolCallId,
        },
      });
      turn.toolUseMessageIdByToolCallId.set(toolCallId, toolUseMessage.id);
      this.emit('message', sessionId, toolUseMessage);
      this.turnHistorySync.scheduleThinking(sessionId, toolCallId);

      // Track sessions_spawn tool calls for subagent visualization
      if (toolNameRaw.toLowerCase() === 'sessions_spawn') {
        this.subagentTracker.onToolStart(toolCallId, toToolInputRecord(data.args), sessionId);
      }
    } else if (phase === 'start' && turn.generatingToolCallIds?.delete(toolCallId)) {
      // 这一步在模型流式写参数时就已上屏（占位带实时计数）；真正的 start
      // 到来时用真实输入覆盖占位、实时计数退役。抄自上游 LobsterAI。
      const toolUseMessageId = turn.toolUseMessageIdByToolCallId.get(toolCallId);
      if (toolUseMessageId) {
        const startedMetadata = {
          toolName,
          toolInput: toToolInputRecord(data.args),
          toolUseId: toolCallId,
          isGenerating: false,
        };
        this.store.updateMessage(sessionId, toolUseMessageId, { metadata: startedMetadata });
        this.emit('messageUpdate', sessionId, toolUseMessageId, `Using tool: ${toolName}`, startedMetadata);
      }
    }

    if (phase === 'update') {
      const incoming = extractToolText(data.partialResult);
      const updateDetails = resolveMediaStatusToolDetails(
        turn,
        toolCallId,
        toolName,
        data.args,
        data.partialResult,
        'update',
        incoming,
      );
      if (!incoming.trim() && !updateDetails) return;

      const previous = turn.toolResultTextByToolCallId.get(toolCallId) ?? '';
      let merged = previous;
      if (incoming.trim()) {
        merged = updateDetails
          ? incoming
          : mergeStreamingText(previous, incoming, 'unknown').text;
      }

      const existingResultMessageId = turn.toolResultMessageIdByToolCallId.get(toolCallId);
      const updateMetadata = {
        toolResult: merged,
        toolUseId: toolCallId,
        isError: false,
        isStreaming: true,
        isFinal: false,
        ...(updateDetails ? { toolResultDetails: updateDetails } : {}),
      };
      if (!existingResultMessageId) {
        const resultMessage = this.store.addMessage(sessionId, {
          type: 'tool_result',
          content: merged,
          metadata: updateMetadata,
        });
        turn.toolResultMessageIdByToolCallId.set(toolCallId, resultMessage.id);
        turn.toolResultTextByToolCallId.set(toolCallId, merged);
        this.emit('message', sessionId, resultMessage);
        return;
      }

      if (merged !== previous || updateDetails) {
        this.store.updateMessage(sessionId, existingResultMessageId, {
          content: merged,
          metadata: updateMetadata,
        });
        turn.toolResultTextByToolCallId.set(toolCallId, merged);
        this.emit('messageUpdate', sessionId, existingResultMessageId, merged, updateMetadata);
      }
      return;
    }

    if (phase === 'result') {
      const incoming = extractToolText(data.result);
      const toolDetails = resolveMediaStatusToolDetails(
        turn,
        toolCallId,
        toolName,
        data.args,
        data.result,
        'result',
        incoming,
      );
      const previous = turn.toolResultTextByToolCallId.get(toolCallId) ?? '';
      const isError = resolveToolEventIsError(data);
      const finalContent = incoming.trim() ? incoming : previous;
      if (isOpenClawToolLoopBlockedResultText(finalContent)) {
        turn.toolLoopBlockReason = finalContent.trim().slice(0, 400);
      }
      this.recordToolFailure(
        sessionId,
        turn,
        toolCallId,
        toolNameRaw,
        this.resolveToolEventArgs(turn, toolCallId, data.args),
        data.result,
        finalContent,
        isError,
      );

      const finalError = isError ? (finalContent || 'Tool execution failed') : undefined;
      const existingResultMessageId = turn.toolResultMessageIdByToolCallId.get(toolCallId);
      const finalMetadata = {
        toolResult: finalContent,
        toolUseId: toolCallId,
        error: finalError,
        isError,
        isStreaming: false,
        isFinal: true,
        ...(toolDetails ? { toolResultDetails: toolDetails } : {}),
      };

      if (existingResultMessageId) {
        this.store.updateMessage(sessionId, existingResultMessageId, {
          content: finalContent,
          metadata: finalMetadata,
        });
        this.emit('messageUpdate', sessionId, existingResultMessageId, finalContent, finalMetadata);
      } else {
        const resultMessage = this.store.addMessage(sessionId, {
          type: 'tool_result',
          content: finalContent,
          metadata: finalMetadata,
        });
        turn.toolResultMessageIdByToolCallId.set(toolCallId, resultMessage.id);
        this.emit('message', sessionId, resultMessage);
      }
      turn.toolResultTextByToolCallId.set(toolCallId, finalContent);
      this.emitActivity(sessionId, CoworkActivityStage.ProcessingToolResult, turn.runId);

      // Track subagent session keys from sessions_spawn results
      if (toolNameRaw.toLowerCase() === 'sessions_spawn' && finalContent) {
        this.subagentTracker.onSpawnResult(toolCallId, finalContent, toToolInputRecord(data.args));
      }

      // sessions_yield 返回＝主会话转入引擎内部的 settle 消化窗口（announce run）。
      // 该窗口 agent-events 不广播到 session 事件流，工具步骤全靠轮询 chat.history
      // 增量物化（2026-11-09 6m42s 任务：4 分钟消化期主进程零工具事件、终态才
      // 批量 backfill 24 条）。轮询按 turn 存活自停，chat.final 即结束。
      if (toolNameRaw.toLowerCase() === 'sessions_yield') {
        this.turnHistorySync.startSettleBackfillPolling(sessionId);
      }

      // Mark subagent as done when parent retrieves result via sessions_resume/sessions_read
      if (toolNameRaw.toLowerCase() === 'sessions_resume' || toolNameRaw.toLowerCase() === 'sessions_read') {
        this.subagentTracker.onResumeOrReadResult(toToolInputRecord(data.args));
      }

      // Schedule incremental backfill if the result text is empty (gateway stripped it).
      // The authoritative text will be fetched from chat.history after a debounce window.
      if (!finalContent.trim()) {
        this.turnHistorySync.scheduleToolResultBackfill(sessionId, toolCallId);
      }
      if (turn.consecutiveToolErrorCount >= resolveMaxConsecutiveToolErrors()) {
        // Phase ① 只读观测（2026-10-03）：先把「此刻若升档会升到谁」写进日志，
        // **不改变行为** —— 下一行照旧停轮。观测 3~5 天后据此决定是否接线
        // （方案 §四 ②）。接线时这个调用点原样保留，它会变成真正的分流点。
        this.observeMidTurnUpgrade(sessionId, turn);
        this.stopTurnOnConsecutiveToolErrors(sessionId, turn);
        return;
      }
    }
  }

  /**
   * Stop a turn whose tools keep failing back to back. This replaces the old
   * flat "60 tool calls per turn" cap as the primary runaway guard: the failure
   * mode we actually hit (a dead external service making the engine retry on
   * its own — 2026-09-14 weather case) shows up as an unbroken streak of failed
   * results, not as a large call count. Because any success clears the streak,
   * a long task that keeps making progress is never cut off here.
   *
   * 2026-10-21: the same streak also comes from a malformed call the model keeps
   * repeating — a wrapped `parameters` payload reached the media tool as an empty
   * input, upstream answered 400 twelve times. That kind never recovers on retry,
   * so the user-facing copy must not blame the external service: all this guard
   * actually did was stop the loop.
   */
  private stopTurnOnConsecutiveToolErrors(sessionId: string, turn: ActiveTurn): void {
    const cap = resolveMaxConsecutiveToolErrors();
    console.warn(
      `[OpenClawRuntime] runaway tool loop: session ${sessionId} hit ${turn.consecutiveToolErrorCount} consecutive failed tool calls (cap ${cap}); stopping the turn.`,
    );
    const runawayMessage = this.store.addMessage(sessionId, {
      type: 'assistant',
      content: `已自动停止：连续 ${turn.consecutiveToolErrorCount} 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。`,
    });
    this.emit('message', sessionId, runawayMessage);
    this.stopSession(sessionId);
  }

  /**
   * Record one tool outcome and, once the SAME failure has come back
   * `resolveMaxIdenticalToolFailures()` times in a row, steer the model away
   * from it with a short diagnosis.
   *
   * Why steering rather than the tool result: this adapter neither runs the
   * tools nor builds the model's request. The engine's own agent loop executes
   * every call, writes the result into ITS transcript and sends the next request
   * straight to the provider, so anything written into our store is only a
   * mirror of that transcript for the UI — text appended there never reaches the
   * model. `submitSteer` (`chat.send` + `queueMode: steer` → engine
   * `queueMessage`) is the channel this repo already uses to put text in front
   * of a running turn, so the diagnosis rides on that instead.
   *
   * Two counts are kept per turn, because they answer different questions. The
   * wide one (`buildToolFailureSignature`, tool + normalized failure text) is what
   * decides to speak: a model that keeps changing its arguments while landing on
   * the same error is the case it most needs telling about, and a call-only count
   * would miss it entirely. The strict one (`buildToolArgsSignature`, tool +
   * arguments) exists so the steer can say which situation the model is in —
   * "you are replaying the same call" and "you are already varying it and it still
   * fails" call for different next moves. Only the wide count gates the steer; the
   * strict count is passed along as wording. Both normalizers share one path
   * policy (`normalizeSignatureString`), since a temp-dir suffix erased on one side
   * and kept on the other would make the two counts disagree.
   *
   * Nothing here stops the turn: the design leaves the choice (retry with
   * different arguments, switch tools, report the step failed) to the model, and
   * the failure mode we actually hit is a blind re-issue rather than an
   * inability to decide. The hard stops stay where they were:
   * `resolveMaxConsecutiveToolErrors()` (12 failures in a row of any kind) and
   * the engine's own no-progress breaker (30 identical outcomes).
   *
   * Accounting is idempotent per tool call id, because results can be delivered
   * more than once (streaming update, gateway backfill) and a later delivery
   * would otherwise steer the same failure twice.
   */
  private recordToolFailure(
    sessionId: string,
    turn: ActiveTurn,
    toolCallId: string,
    toolNameRaw: string,
    args: unknown,
    result: unknown,
    resultText: string,
    isError: boolean,
  ): void {
    if (turn.toolResultFinalizedToolCallIds.has(toolCallId)) {
      return;
    }
    turn.toolResultFinalizedToolCallIds.add(toolCallId);

    // 同参数重复这一路**成功失败都算**，所以必须先于下面那个成功早退处理 ——
    // 现场那 27 次全是成功的，一旦从早退那儿出去，就再没有机会记它了。
    // 返回 true = 这一轮已经因为原样重发被停掉：stopSession 之后 turn 的后续状态
    // 不值得再依赖，就地退出比接着往下写更安全。
    if (this.handleIdenticalToolCallRepeat(sessionId, turn, toolCallId, toolNameRaw, args, resultText)) {
      return;
    }

    if (!isError && !isStructuredToolFailure(result)) {
      turn.consecutiveToolErrorCount = 0;
      turn.lastToolFailureSignature = undefined;
      turn.lastToolFailureCount = 0;
      turn.lastToolArgsSignature = undefined;
      turn.lastToolArgsFailureCount = 0;
      return;
    }

    turn.consecutiveToolErrorCount += 1;

    // Wide track first, strict track second. Both are always counted: the wide one
    // decides whether to speak up, the strict one decides what to say. Dropping
    // either would lose something — without the wide track a model that changes its
    // arguments while hitting the same broken prerequisite gets no warning at all;
    // without the strict track the model is told "you are repeating yourself" when
    // it is not, and would go looking in the wrong place.
    const signature = buildToolFailureSignature(
      toolNameRaw,
      isError ? 'error' : 'structured',
      resultText,
    );
    turn.lastToolFailureCount =
      turn.lastToolFailureSignature === signature ? turn.lastToolFailureCount + 1 : 1;
    turn.lastToolFailureSignature = signature;

    const argsSignature = buildToolArgsSignature(toolNameRaw, args);
    turn.lastToolArgsFailureCount =
      turn.lastToolArgsSignature === argsSignature ? turn.lastToolArgsFailureCount + 1 : 1;
    turn.lastToolArgsSignature = argsSignature;

    if (turn.lastToolFailureCount < resolveMaxIdenticalToolFailures()) {
      return;
    }
    if (turn.steeredToolFailureSignature === signature) {
      return;
    }
    turn.steeredToolFailureSignature = signature;
    console.warn(
      `[OpenClawRuntime] repeated tool failure: session ${sessionId} tool ${toolNameRaw} failed`
      + ` ${turn.lastToolFailureCount} times in a row with the same result`
      + ` (${turn.lastToolArgsFailureCount} of them with identical arguments); steering the model away from it.`,
    );
    // Fire-and-forget: this runs inside the tool-result handler, and the steer
    // request awaits the gateway. Blocking here would stall the very event
    // stream the run is waiting on.
    void this.submitSteer(
      sessionId,
      buildRepeatedToolFailureFeedback(
        toolNameRaw,
        turn.lastToolFailureCount,
        turn.lastToolArgsFailureCount,
        resultText,
      ),
      `tool-failure-${toolCallId}`,
    ).then(steerResult => {
      if (!steerResult.success) {
        console.warn(
          `[OpenClawRuntime] repeated tool failure: steer not accepted for session ${sessionId} tool ${toolNameRaw} (${steerResult.reason ?? 'unknown'}).`,
        );
      }
    }).catch(error => {
      console.warn(
        `[OpenClawRuntime] repeated tool failure: steer failed for session ${sessionId} tool ${toolNameRaw}.`,
        error,
      );
    });
  }

  /**
   * result 相位取真实 args：事件自带优先（未来引擎若改为 result 也携带，
   * 此处自动跟随），缺了回 start 时缓存的值（`toolArgsByToolCallId`）。
   * 两条都没有时返回 undefined —— 调用方（同参数重发闸）以 undefined 为
   * 「无判据、不计数」的信号：undefined 的签名是常量，把它当判据必然把
   * 一批同名不同参的调用误判成重发。
   */
  private resolveToolEventArgs(turn: ActiveTurn, toolCallId: string, eventArgs: unknown): unknown {
    if (eventArgs !== undefined && eventArgs !== null) return eventArgs;
    return turn.toolArgsByToolCallId?.get(toolCallId);
  }

  /**
   * 处置「同一个调用被原样重发」—— 与 `recordToolFailure` 的根本区别是**成功也算**
   *（判据与来由见 `ActiveTurn.lastToolArgsRepeatSignature` 那段注释）。
   * 返回值 = 这一轮是不是已经因为原样重发被停掉了，调用方据此决定还落不落这条结果。
   *
   * 两档动作，与既有设计同向（先把模型看不见的判词递过去，它不听才硬停）：
   *   1. 到 `resolveMaxIdenticalToolRepeats()`（8）—— 一次性 steer。「我刚刚已经用
   *      一模一样的参数发过一次」这件事**模型自己看不到**（它每轮都以为自己是在第一次
   *      做这件事），这句判词是它唯一的信息来源；
   *   2. 到 `resolveMaxIdenticalToolRepeatStop()`（20）—— 停这一轮，并按
   *      `stopTurnOnConsecutiveToolErrors` 的样子在对话里留一条话给用户。
   *
   * 为什么硬闸也设在这儿：现场那次一圈约 30 秒、连着转了 14.5 分钟、真金白银生成了
   * 27 张图，最后是被**上游**拒掉的 —— 停在本地无论如何比停在上游便宜，而且上游拒绝
   * 的同时也把这一轮彻底判死了。
   *
   * 提示词只陈述**可验证**的事实（同一个工具、同样的参数、连续多少次），不替模型
   * 断言「结果没有变化」：现场每次结果的**文件名**都在变（工具自己加的去重后缀），
   * 说「结果一样」是句假话，而模型很容易发现这一点，一旦发现就整句都不信了。
   */
  private handleIdenticalToolCallRepeat(
    sessionId: string,
    turn: ActiveTurn,
    toolCallId: string,
    toolNameRaw: string,
    args: unknown,
    resultText: string,
  ): boolean {
    // 2026-11-12 会话 4e068519 定案：引擎 tool 事件只在 phase=start 携带 args，
    // result 恒不带 —— 修复前这里在 result 上拿 undefined 算签名，同名的每个
    // 结果签名全相同：10 个不同 workDate 的并行考勤查询被数成「byte-identical
    // 重发 8 次」误触 steer，注入的 steer 又让引擎把后续两批调用全部按
    // 「Skipped due to queued user message.」跳过，跳过结果继续喂计数涨破 20
    // 的停闸。拿不到真实参数就没有同参数判据：一律不计数。宁可漏报 —— 真
    // 重发还有引擎 no-progress（30 次同结果）与上游重复检测两道兜底；误报的
    // 代价是整轮被搅死，本单即现场。
    if (args === undefined || args === null) {
      return false;
    }
    const argsSignature = buildToolArgsSignature(toolNameRaw, args);
    turn.lastToolArgsRepeatCount =
      turn.lastToolArgsRepeatSignature === argsSignature ? turn.lastToolArgsRepeatCount + 1 : 1;
    turn.lastToolArgsRepeatSignature = argsSignature;

    if (turn.lastToolArgsRepeatCount >= resolveMaxIdenticalToolRepeatStop()) {
      // 2026-11-11 线上客户端反馈（用户原话「这块调用 20 次停了，重试然后使用大模型
      // 进行判断，加个条件呗」）：硬闸之前先交给**统一自愈链**。
      //
      // 为什么不直接停：停轮那句话只写给用户看，模型那一侧什么都没得到 —— 它看不见
      // 「我刚刚已经用一模一样的参数发过一次」，下一轮照样重来。自愈链重发的是
      // buildTurnRecoveryPrompt 包出来的「继续 + 你已经用相同参数调用了 N 次」，
      // 模型才第一次拿到这条判据，也才有机会换一条路（或确认这步已经做完了）。
      //
      // 调用位置**必须**在 stopSession 之前：stopSession 会写
      // manuallyStoppedSessions（:8103），而 maybeAutoRetryTurn 的 user-stopped
      // 护栏读的正是这把刀 —— 先停再问，等于永远问不出「可以重试」。
      //
      // 返回 true = 自愈链已接管（重发已发起或已排队）：不落停轮文案、不停轮，
      // 与既有「这一轮已被接管」的返回值语义一致（调用方就地 return）。
      //
      // 接管不了的情形一律回落原停轮逻辑，一条都不能少：cron/IM 轮没有重发载荷、
      // 会话预算用尽、用户已主动停止、媒体轮（重发会重复生成/计费）、
      // COWORK_TURN_RECOVERY=0 一键回退、手选态换不动模型（同模型 3 次仍照走）。
      const loopEvidence = {
        toolName: toolNameRaw,
        repeats: turn.lastToolArgsRepeatCount,
      };
      if (this.maybeAutoRetryTurn(sessionId, turn, { identicalToolCallLoop: loopEvidence })) {
        console.warn(
          `[OpenClawRuntime] identical tool call loop: session ${sessionId} tool ${toolNameRaw}`
          + ` issued ${turn.lastToolArgsRepeatCount} times in a row with byte-identical arguments;`
          + ' handing the turn to the auto-retry chain instead of stopping it.',
        );
        return true;
      }
      console.warn(
        `[OpenClawRuntime] identical tool call loop: session ${sessionId} tool ${toolNameRaw}`
        + ` issued ${turn.lastToolArgsRepeatCount} times in a row with byte-identical arguments`
        + ` (stop cap ${resolveMaxIdenticalToolRepeatStop()}); stopping the turn.`,
      );
      const runawayMessage = this.store.addMessage(sessionId, {
        type: 'assistant',
        content: `已自动停止：同一个工具调用被用完全相同的参数重复了 ${turn.lastToolArgsRepeatCount} 次，任务没有继续推进。请确认这一步是不是已经做完了，或调整需求后再试。`,
      });
      this.emit('message', sessionId, runawayMessage);
      this.stopSession(sessionId);
      return true;
    }

    if (turn.lastToolArgsRepeatCount < resolveMaxIdenticalToolRepeats()) {
      return false;
    }
    if (turn.steeredToolArgsRepeatSignature === argsSignature) {
      return false;
    }
    turn.steeredToolArgsRepeatSignature = argsSignature;
    console.warn(
      `[OpenClawRuntime] identical tool call repeat: session ${sessionId} tool ${toolNameRaw}`
      + ` issued ${turn.lastToolArgsRepeatCount} times in a row with byte-identical arguments;`
      + ' steering the model away from it.',
    );
    // Fire-and-forget，理由同 recordToolFailure：这里在工具结果处理链上，阻塞会把
    // run 正等着的那条事件流一起卡住。
    void this.submitSteer(
      sessionId,
      buildIdenticalToolCallRepeatFeedback(toolNameRaw, turn.lastToolArgsRepeatCount, resultText),
      `tool-repeat-${toolCallId}`,
    ).then(steerResult => {
      if (!steerResult.success) {
        console.warn(
          `[OpenClawRuntime] identical tool call repeat: steer not accepted for session ${sessionId} tool ${toolNameRaw} (${steerResult.reason ?? 'unknown'}).`,
        );
      }
    }).catch(error => {
      console.warn(
        `[OpenClawRuntime] identical tool call repeat: steer failed for session ${sessionId} tool ${toolNameRaw}.`,
        error,
      );
    });
    return false;
  }

  /**
   * Phase ① 只读观测（2026-10-03）：执行中升档的决策快照，**不改变任何行为**。
   *
   * 触发条件本期只接信号 A（`consecutiveToolErrorCount` 达阈值，默认 12）。
   * 引擎侧还有信号 B（`toolLoopBlockReason` —— 引擎 tool-loop-detection 的
   * critical 干预，「无进展的重复」语义最贴「模型陷进去了」）与信号 C（输出
   * 反复截断），按方案 §四 先做最小面，B/C 留到 ③ 评估是否接。
   *
   * 为什么只出日志、不写台账：台账是 per-turn append-only（每条 = 一轮分类，
   * 写入点在技能 await 之前），执行中的事件没有可写入的时序位置；硬塞一条会
   * 破坏「一条 = 一轮」的语义，统计靠 grep 这一行即可。
   *
   * 为什么包 try/catch：观测是旁路，**永远不能影响主流程** —— 决策函数内部
   * 若因清单缺失等原因抛出，代价必须是「少一条日志」，绝不能是「这轮不停了」。
   */
  private observeMidTurnUpgrade(sessionId: string, turn: ActiveTurn): void {
    try {
      const currentModel = turn.model || '';
      const target = resolveMidTurnUpgrade({
        currentModel,
        triedModels: turn.autoFailover?.triedModels,
        dimension: turn.routingDimension,
        availableModelIds: this.options.getAutoFailoverAvailableModelIds?.() ?? null,
      });
      console.warn(
        `[CoworkMidTurnUpgrade][readonly] session=${sessionId} `
        + `signal=consecutive-tool-errors(${turn.consecutiveToolErrorCount}) `
        + `current=${currentModel || 'none'} tier=${resolveTierForModel(currentModel)} `
        + `dim=${turn.routingDimension ?? 'none'} wouldUpgradeTo=${target ?? 'none'}`,
      );
    } catch (error) {
      console.warn('[CoworkMidTurnUpgrade][readonly] observation failed:', error);
    }
  }

  private handleChatEvent(payload: unknown, seq?: number): void {
    if (!isRecord(payload)) return;
    const chatPayload = payload as ChatEventPayload;
    const state = chatPayload.state;
    if (!state) return;
    const runId = typeof chatPayload.runId === 'string' ? chatPayload.runId.trim() : '';
    logThinkingDiagnostic(
      'chat-event',
      `seq=${seq ?? '-'}`,
      `state=${state}`,
      `run=${runId ? runId.slice(-12) : '-'}`,
      `stopReason=${chatPayload.stopReason ?? '-'}`,
      summarizeThinkingMessageForDiagnostics(chatPayload.message),
    );
    console.debug(
      '[OpenClawRuntime] handleChatEvent:',
      `state=${state}`,
      `runId=${typeof chatPayload.runId === 'string' ? chatPayload.runId : ''}`,
      `sessionKey=${typeof chatPayload.sessionKey === 'string' ? chatPayload.sessionKey : ''}`,
      `message=${summarizeGatewayMessageShape(chatPayload.message)}`
    );

    if (runId && this.isRecentlyClosedRunId(runId)) {
      console.debug('[OpenClawRuntime] dropped late chat event for a closed run.');
      return;
    }

    // 合成 steer 消息的终态不是主 turn 的终态（2026-11-09 会话 106234cb 定位）：
    // submitSteer 走 chat.send（queueMode=steer）注入的内部消息，引擎按独立消息
    // 处理（「reason=active_run_injected」）后会广播**自己的** chat 事件流，其
    // runId 就是调用方给的 idempotencyKey —— 三种形态：`steer-<ts>-<rand>`（用户
    // 手动 steer）、`tool-repeat-<toolCallId>`（同参数闸 steer）、`tool-failure-
    // <toolCallId>`（工具连续失败 steer）。这些消息的 state=final 只代表「注入
    // 消息本身处理完了」，不代表主 run 跑完。此前 final 分支不校验 runId 归属，
    // 任何 final 都会结算 active turn —— 现场：同参数闸触发的 tool-repeat steer
    // 在 10:46:44 把还要再跑 2 分钟的主 run 提前结算成 completed，真实 run 随即
    // 进 recentlyClosedRunIds，最终总结与 PPT 交付事件全被当迟到事件丢弃，界面
    // loading（蓝点）消失、只留一句中间播报。这里对合成 runId 的 terminal 事件
    // 直接丢弃；delta 不拦（引擎不会为注入消息广播 delta，日志里只有 terminal）。
    if (
      (state === 'final' || state === 'aborted' || state === 'error')
      && runId
      && isSyntheticSteerRunId(runId)
    ) {
      console.debug(
        '[OpenClawRuntime] ignored terminal chat event from a synthetic steer message: '
        + `runId=${runId}, state=${state}, sessionKey=${typeof chatPayload.sessionKey === 'string' ? chatPayload.sessionKey : 'unknown'}.`,
      );
      return;
    }

    const sessionKey = typeof chatPayload.sessionKey === 'string' ? chatPayload.sessionKey.trim() : '';
    const sessionId = this.resolveSessionIdFromChatPayload(chatPayload);
    if (state === 'final' || state === 'aborted' || state === 'error') {
      console.log(
        '[OpenClawRuntime] terminal chat received:',
        `state=${state}`,
        `runId=${runId || 'unknown'}`,
        `sessionKey=${sessionKey || 'unknown'}`,
        `sessionId=${sessionId ?? 'none'}`,
        `active=${sessionId ? this.activeTurns.has(sessionId) : false}`,
        `isSubagentSessionKey=${isSubagentSessionKey(sessionKey)}`,
        `message=${summarizeGatewayMessageShape(chatPayload.message)}`,
      );
    }
    if (!sessionId) {
      if ((state === 'final' || state === 'aborted' || state === 'error')
        && sessionKey
        && this.subagentTracker.tryMarkTerminalFromSessionKey(
          sessionKey,
          state === 'final' ? 'done' : 'error',
        )) {
        this.subagentSessionMaterializer.finalizePassive(
          sessionKey,
          state === 'final' ? 'done' : 'error',
        );
        return;
      }
      if (state === 'final' || state === 'aborted' || state === 'error') {
        console.warn(
          '[OpenClawRuntime] dropping terminal chat event because no sessionId resolved',
          `state=${state}`,
          `runId=${runId || 'unknown'}`,
          `sessionKey=${typeof chatPayload.sessionKey === 'string' ? chatPayload.sessionKey : 'unknown'}`,
          `message=${summarizeGatewayMessageShape(chatPayload.message)}`,
        );
      }
      console.debug('[OpenClawRuntime] handleChatEvent — no sessionId resolved, dropping event');
      return;
    }

    if (
      !this.activeTurns.has(sessionId)
      && sessionKey
      && runId
      && isSubagentSessionKey(sessionKey)
      && state !== 'final'
      && state !== 'aborted'
      && state !== 'error'
    ) {
      this.ensureActiveTurn(sessionId, sessionKey, runId);
    }

    const turn = this.activeTurns.get(sessionId);
    if (!turn) {
      if ((state === 'final' || state === 'aborted' || state === 'error')
        && sessionKey
        && this.subagentTracker.tryMarkTerminalFromSessionKey(
          sessionKey,
          state === 'final' ? 'done' : 'error',
        )) {
        this.subagentSessionMaterializer.finalizePassive(
          sessionKey,
          state === 'final' ? 'done' : 'error',
        );
        return;
      }
      console.debug('[OpenClawRuntime] handleChatEvent — no active turn for sessionId:', sessionId);
      return;
    }

    // Buffer chat events while user messages are being prefetched for channel sessions
    if (turn.pendingUserSync) {
      console.debug('[OpenClawRuntime] handleChatEvent — buffering (pendingUserSync), sessionId:', sessionId);
      turn.bufferedChatPayloads.push({ payload, seq, bufferedAt: Date.now() });
      return;
    }

    if (typeof seq === 'number' && Number.isFinite(seq) && runId) {
      const lastSeq = this.lastChatSeqByRunId.get(runId);
      if (lastSeq !== undefined && seq <= lastSeq) {
        return;
      }
      this.lastChatSeqByRunId.set(runId, seq);
    }

    if (state === 'delta') {
      const deltaText = extractGatewayMessageText(chatPayload.message).trim();
      if (!isHeartbeatAckText(deltaText) && !isSilentReplyText(deltaText) && !isSilentReplyPrefixText(deltaText)) {
        this.cancelLifecycleEndFallback(sessionId, turn, 'chat delta continued');
        this.postponeChatFinalCompletion(sessionId, turn, 'chat delta continued');
      }
      this.handleChatDelta(sessionId, turn, chatPayload);
      return;
    }

    if (state === 'final') {
      this.cancelLifecycleEndFallback(sessionId, turn, 'chat final arrived');
      // Detect announce chat final — mark subagent done as backup
      if (runId) {
        this.subagentTracker.tryMarkDoneFromAnnounceRunId(runId);
      }
      this.handleChatFinal(sessionId, turn, chatPayload);
      return;
    }

    if (state === 'aborted') {
      const elapsedSec = ((Date.now() - turn.startedAtMs) / 1000).toFixed(1);
      console.warn(
        `[AbortDiag] chat aborted event received`,
        `sessionId=${sessionId}`,
        `runId=${turn.runId}`,
        `sessionKey=${turn.sessionKey}`,
        `elapsed=${elapsedSec}s`,
        `stopReason=${(chatPayload as Record<string, unknown>).stopReason ?? 'unknown'}`,
        `stopRequested=${turn.stopRequested}`,
        `manuallyStoppedSession=${this.manuallyStoppedSessions.has(sessionId)}`,
        `payload=${JSON.stringify(chatPayload).slice(0, 500)}`,
      );
      this.handleChatAborted(sessionId, turn);
      return;
    }

    if (state === 'error') {
      if (this.completeDeferredFinalOnStaleChatError(sessionId, turn, chatPayload)) {
        return;
      }
      this.handleChatError(sessionId, turn, chatPayload);
    }
  }

  private updateTurnTextState(
    turn: ActiveTurn,
    message: unknown,
    options: { protectBoundaryDrops?: boolean; forceReplace?: boolean } = {},
  ): void {
    const contentText = extractMessageText(message).trim();
    const { textBlocks, thinkingText, sawNonTextContentBlocks } = extractTextBlocksAndSignals(message);

    // Update thinking text on the turn
    if (thinkingText) {
      const previousThinkingText = turn.thinking.currentText;
      logThinkingDiagnostic(
        'chat-thinking-snapshot',
        `sessionId=${turn.sessionId}`,
        `previousChars=${previousThinkingText.length}`,
        `nextChars=${thinkingText.length}`,
        `extendsPrevious=${Boolean(previousThinkingText && thinkingText.startsWith(previousThinkingText))}`,
        summarizeThinkingMessageForDiagnostics(message),
      );
      turn.thinking.currentText = sanitizeThinkingText(thinkingText);
    }

    if (contentText) {
      const nextContentBlocks = textBlocks.length > 0 ? textBlocks : [contentText];
      const shouldProtectBoundaryDrop = Boolean(
        options.protectBoundaryDrops
        && (turn.sawNonTextContentBlocks || sawNonTextContentBlocks)
        && isDroppedBoundaryTextBlockSubset(turn.currentContentBlocks, nextContentBlocks),
      );
      if (!shouldProtectBoundaryDrop) {
        if (options.forceReplace) {
          turn.currentContentText = contentText;
          turn.currentContentBlocks = nextContentBlocks;
          turn.textStreamMode = 'snapshot';
        } else {
          const merged = mergeStreamingText(turn.currentContentText, contentText, turn.textStreamMode);
          turn.currentContentText = merged.text;
          turn.textStreamMode = merged.mode;
          if (merged.mode === 'snapshot') {
            turn.currentContentBlocks = nextContentBlocks;
          } else {
            const mergedText = merged.text.trim();
            if (mergedText) {
              turn.currentContentBlocks = [mergedText];
            }
          }
        }
      }
    }

    if (sawNonTextContentBlocks) {
      turn.sawNonTextContentBlocks = true;
    }
    turn.currentText = turn.currentContentText.trim();
  }

  private resolveFinalTurnText(turn: ActiveTurn, message: unknown): string {
    const streamedText = turn.currentText.trim();
    const streamedTextBlocks = [...turn.currentContentBlocks];
    const streamedSawNonTextContentBlocks = turn.sawNonTextContentBlocks;

    this.updateTurnTextState(turn, message, { forceReplace: true });
    const finalText = turn.currentText.trim();

    if (!finalText) {
      return streamedText;
    }

    const shouldFallbackToStreamedText = streamedSawNonTextContentBlocks
      && isDroppedBoundaryTextBlockSubset(streamedTextBlocks, turn.currentContentBlocks);
    if (shouldFallbackToStreamedText && streamedText) {
      turn.currentContentText = streamedText;
      turn.currentContentBlocks = streamedTextBlocks;
      turn.currentText = streamedText;
      return streamedText;
    }

    return finalText;
  }

  private resolveAssistantSegmentText(turn: ActiveTurn, fullText: string): string {
    // 预热轮对 store / renderer 必须零可见，见 isPrewarmTurnActive 的契约注释。
    // skipInitialUserMessage 只挡住了用户侧；模型若在 4s abort guard 之前答完
    // （实测常见，会回一句 "pong ..."），回复照样沿 agent 流 / chat.delta /
    // chat.final 三条路径落库并推给 UI，用户就会在对话末尾看到一句莫名其妙的话
    // （2026-09-23 反馈）。三条路径都以「segmentText 为空」作为跳过条件，这里统一
    // 返回空串即可全部短路，turn 状态机仍照常收尾。
    if (turn.isPrewarmTurn) {
      return '';
    }
    // 模型把工具调用写成正文 XML（`<invoke>…</invoke></minimax:tool_call>`）时，
    // 引擎的显示投影会剥掉它，但客户端落库的正文有**四条**来路 —— agent 流式
    // （processAgentAssistantText）、chat.delta、chat.final、以及 final 为空时翻
    // chat.history 的兜底。四条都汇到本函数，只要有一条不剥，`</minimax:tool_call>`
    // 残渣就会跟着正文落库、一路漏到界面上。
    //
    // 2026-10-12 的第一版只补在兜底那一条（canonicalText），实机复现没挡住：客户机
    // 2026-10-13 00:12/00:13/00:17 三轮 chat.final 的 finalLen 是 763/600/2444，全都
    // 不是 0 —— 压根没走兜底，补丁一次都没触发。改为在这里收口，四条路一起盖。
    //
    // 这一层只管「流式四条来路」；**第五条来路**是纯 chat.history 回灌（定时任务
    // syncCronRunHistory、子代理、渠道对账），它压根不走本函数 —— 收口点在对侧的
    // openclawHistory.extractGatewayMessageText，见那里的注释。
    //
    // 放在前缀裁剪之前：committedAssistantText 是从 store 里已落库的内容累积的
    // （见 splitAssistantSegmentBeforeTool），落库时已经剥过，两边一致，前缀比对不受影响。
    const normalizedFullText = stripToolCallXmlFromAssistantText(fullText).trim();
    const committed = turn.committedAssistantText;
    if (!normalizedFullText) {
      return '';
    }
    if (!committed) {
      return normalizedFullText;
    }
    if (normalizedFullText.startsWith(committed)) {
      return normalizedFullText.slice(committed.length).trimStart();
    }
    return normalizedFullText;
  }

  private deleteAssistantMessage(sessionId: string, messageId: string): void {
    this.clearPendingStoreUpdate(messageId);
    this.clearPendingMessageUpdate(messageId);
    this.store.deleteMessage(sessionId, messageId);
    this.notifySessionsChanged(sessionId);
  }

  private deleteSilentAssistantMessages(sessionId: string): void {
    const session = this.store.getSession(sessionId);
    if (!session) return;
    const silentAssistantIds = session.messages
      .filter((message) => message.type === 'assistant' && isSilentReplyText(message.content))
      .map((message) => message.id);
    for (const messageId of silentAssistantIds) {
      this.deleteAssistantMessage(sessionId, messageId);
    }
  }

  /**
   * 清掉本轮因模型输出退化而落库的 assistant 消息（正文退化成一长串重复字符）。
   *
   * 为什么必须在客户端删：引擎侧 `repetitive-output-recovery.ts` 只**替换 transcript**
   * 里那一轮的正文，重试耗尽后落 incomplete-turn 终态文案 —— 但退化文本在终态到达
   * 之前就已经通过 agent 流式 / chat.delta / chat.final 三条路写进了本地 store。
   * 2026-11-12 客户机 a4b51ff0 现场（kimi-k2.6，run 5c8d4038）：
   *   - 第一次退化 251 个「!」→ 引擎检测到并重试（`retrying 1/1`）；
   *   - 重试仍然退化 251 个「!」→ 引擎报 `continuations exhausted`，落终态错误；
   *   - 界面上那两条 `isCommentary:true` 的 assistant 消息（外加一条 `isStreaming:true`
   *     的中间态残留）原样留在会话里，用户看到的就是两三行感叹号。
   *
   * ⚠️ 判据的**窗口**是「最后一条 user 消息之后的全部 assistant 消息」，不是
   * `turn.assistantMessageId`：退化的那几段在工具调用前就被 `splitAssistantSegmentBeforeTool`
   * 切成 commentary 段并置空了 `assistantMessageId`，而自动重试又会换一个新的 turn
   * （见 performTurnRecoveryReDrive 的 cleanupSessionTurn + resolveTurn），拿 turn 上
   * 的 id 只删得掉最后一次，前几次退化的会留下来。
   *
   * ⚠️ 只清**本轮**（最后一条 user 之后）：历史轮里用户自己发的「!!!」、上一条正常
   * 回答里的分隔线都在这条线之前，不能碰。
   *
   * 渠道 / IM 会话的边界：这类会话在终态后还会 `syncSessionHistoryFromGateway` 从
   * gateway 回灌，而引擎的 transcript 里退化 assistant 消息仍在（引擎只换了终态
   * 文案），回灌会把它们捞回来。主窗口（managed）会话不走回灌，是本次现场修复的
   * 目标形态；渠道侧的过滤等有实证再补，别在这里猜。
   */
  private deleteRepetitiveAssistantMessages(sessionId: string): number {
    const recent = this.store.getRecentSessionMessages(
      sessionId,
      OpenClawRuntimeAdapter.REPETITIVE_OUTPUT_SCAN_LIMIT,
    );
    if (recent.length === 0) return 0;
    // 本轮起点 = 最后一条 user 消息的下一条。
    let turnStartIndex = 0;
    for (let index = recent.length - 1; index >= 0; index -= 1) {
      if (recent[index].type === 'user') {
        turnStartIndex = index + 1;
        break;
      }
    }
    const degenerate = recent
      .slice(turnStartIndex)
      .filter((message) => (
        message.type === 'assistant' && isRepetitiveAssistantText(message.content)
      ));
    for (const message of degenerate) {
      this.deleteAssistantMessage(sessionId, message.id);
    }
    if (degenerate.length > 0) {
      console.warn(
        '[OpenClawRuntime] removed assistant messages whose visible answer degenerated to a repeated character run.',
        `sessionId=${sessionId}`,
        `removed=${degenerate.length}`,
        `lengths=${degenerate.map((message) => message.content.trim().length).join(',')}`,
      );
    }
    return degenerate.length;
  }

  /**
   * Process agent assistant-stream text directly from handleGatewayEvent.
   * This bypasses handleAgentEvent's session resolution (which may enqueue events),
   * ensuring text updates and reset detection always work.
   */
  private processAgentAssistantText(payload: unknown): void {
    if (!isRecord(payload)) return;
    const p = payload as Record<string, unknown>;
    if (p.stream !== 'assistant') return;

    const dataField = isRecord(p.data) ? p.data as Record<string, unknown> : p;

    const parts = extractOpenClawAssistantStreamParts(dataField);
    if (!parts.text && !parts.thinking) {
      const fallback = extractOpenClawAssistantStreamParts(p);
      parts.text = parts.text || fallback.text;
      parts.thinking = parts.thinking || fallback.thinking;
    }
    const rawDelta = extractOpenClawAssistantStreamDelta(dataField)
      || extractOpenClawAssistantStreamDelta(p);

    const runId = typeof p.runId === 'string' ? p.runId.trim() : '';
    const sessionKey = typeof p.sessionKey === 'string' ? p.sessionKey.trim() : '';
    if (runId && this.isRecentlyClosedRunId(runId)) {
      console.debug('[OpenClawRuntime] dropped late assistant text for a closed run.');
      return;
    }
    let sessionId = runId ? this.sessionIdByRunId.get(runId) : undefined;
    if (!sessionId && sessionKey) {
      sessionId = this.resolveSessionIdBySessionKey(sessionKey) ?? undefined;
      if (!sessionId && this.channelSessionSync) {
        sessionId = this.resolveOrCreateChannelSession(sessionKey) ?? undefined;
        if (sessionId) {
          this.rememberSessionKey(sessionId, sessionKey);
        }
      }
      if (sessionId && !this.activeTurns.has(sessionId)) {
        this.ensureActiveTurn(sessionId, sessionKey, runId);
      }
      if (sessionId && runId) {
        this.bindRunIdToTurn(sessionId, runId);
      }
    }
    const turn = sessionId ? this.activeTurns.get(sessionId) : undefined;

    let text = parts.text || extractOpenClawAssistantStreamText(p);
    if (turn) {
      if (text) {
        turn.agentAssistantRawText = typeof dataField.text === 'string'
          ? dataField.text
          : text;
      } else if (rawDelta) {
        turn.agentAssistantRawText += rawDelta;
        const accumulated = extractOpenClawAssistantStreamParts({ text: turn.agentAssistantRawText });
        text = accumulated.text;
        parts.thinking = parts.thinking || accumulated.thinking;
      }
    }

    // Sync thinking message if thinking content is available
    if (parts.thinking && turn && sessionId) {
      const sanitizedThinking = sanitizeThinkingText(parts.thinking);
      if (sanitizedThinking !== turn.thinking.currentText) {
        turn.thinking.currentText = sanitizedThinking;
        this.thinkingController.sync(sessionId, turn);
      }
    }

    if (!text || !turn || !sessionId) {
      if (text) {
        console.debug(
          '[Debug:processAssistant] skipped: text.len:',
          text.length,
          'runId:',
          runId.slice(0, 8),
          'sessionKey:',
          sessionKey,
          'sid:',
          !!sessionId,
          'turn:',
          !!turn
        );
      }
      return;
    }
    if (isHeartbeatAckText(text) || isSilentReplyText(text)) {
      turn.currentText = text;
      turn.currentAssistantSegmentText = '';
      turn.agentAssistantRawText = '';
      if (turn.assistantMessageId) {
        this.deleteAssistantMessage(sessionId, turn.assistantMessageId);
        turn.assistantMessageId = null;
      }
      return;
    }
    if (isSilentReplyPrefixText(text)) {
      turn.currentText = text;
      turn.currentAssistantSegmentText = '';
      turn.agentAssistantRawText = '';
      if (turn.assistantMessageId) {
        this.deleteAssistantMessage(sessionId, turn.assistantMessageId);
        turn.assistantMessageId = null;
      }
      return;
    }
    if (this.isWaitingForRecoverableFollowup(turn)) {
      turn.hasRecoverableContinuationText = true;
    }
    this.postponeChatFinalCompletion(sessionId, turn, 'assistant text continued');
    this.clearContextMaintenanceState(sessionId, turn, 'assistant text continued');

    // Detect text reset: new model call starts → text length drops significantly.
    // Only trigger when hwm is meaningful (> 5 chars) to avoid false positives
    // from early chat delta / agent event interleaving.
    if (isSignificantAssistantStreamReset(turn.agentAssistantTextLength, text.length)
        && turn.assistantMessageId) {
      console.debug('[Debug:textReset] detected:', turn.agentAssistantTextLength, '->',
        text.length, 'splitting. prevText:', turn.currentText.slice(0, 80));
      this.splitAssistantSegmentBeforeTool(sessionId, turn);
      turn.agentAssistantTextLength = 0;
    }

    // Track high-water mark.
    turn.agentAssistantTextLength = Math.max(turn.agentAssistantTextLength, text.length);

    if (text.trim().length > 0) {
      turn.hasSeenAgentAssistantStream = true;
    }

    // Update turn text state and push to store.
    turn.currentText = text;
    const displayText = stripTrailingSilentReplyTail(text);
    turn.currentAssistantSegmentText = this.resolveAssistantSegmentText(turn, displayText);
    if (turn.currentAssistantSegmentText) {
      this.logFirstResponseTiming(sessionId, turn, 'agent', turn.currentAssistantSegmentText.length);
    }

    if (!turn.assistantMessageId && turn.currentAssistantSegmentText) {
      // Create a new message for the new text segment (after split).
      const msgTimestamp = isRecord(payload.message) && typeof (payload.message as Record<string, unknown>).timestamp === 'number'
        ? (payload.message as Record<string, unknown>).timestamp as number : undefined;
      const assistantMessage = this.store.addMessage(sessionId, {
        type: 'assistant',
        content: turn.currentAssistantSegmentText,
        metadata: { isStreaming: true, isFinal: false },
      }, msgTimestamp);
      turn.assistantMessageId = assistantMessage.id;
      // No model is written on segment creation (deliberate: the label comes
      // from chat.final / the usage event). Logged so a label that is briefly
      // ABSENT is never mistaken for a wrong value.
      this.logAssistantModelLabel(
        'segment-create',
        sessionId,
        assistantMessage.id,
        undefined,
        undefined,
        `path=agent-stream noModelWritten=true turnModel=${turn.model || 'none'}`,
      );
      this.emit('message', sessionId, assistantMessage);
    } else if (turn.assistantMessageId && turn.currentAssistantSegmentText) {
      this.throttledStoreUpdateMessage(sessionId, turn.assistantMessageId,
        turn.currentAssistantSegmentText, { isStreaming: true, isFinal: false });
      this.throttledEmitMessageUpdate(sessionId, turn.assistantMessageId, turn.currentAssistantSegmentText);
    }
  }

  private splitAssistantSegmentBeforeTool(
    sessionId: string,
    turn: ActiveTurn,
    toolCallId?: string,
  ): void {
    this.thinkingController.finalizeBeforeTool(sessionId, turn, toolCallId);
    if (!turn.assistantMessageId) return;
    const messageId = turn.assistantMessageId;

    // Flush pending throttled updates so store content is current before reading.
    this.flushPendingStoreUpdate(sessionId, messageId);
    this.clearPendingMessageUpdate(messageId);

    // Committed text: use agentAssistantTextLength as the reliable segment length,
    // since currentText/currentAssistantSegmentText may be overwritten by chat deltas.
    // Read the actual content from the store (which was updated by processAgentAssistantText).
    const session = this.store.getSession(sessionId);
    const currentMsg = session?.messages.find((m) => m.id === messageId);
    const storeContent = currentMsg?.content?.trim() || '';

    if (storeContent) {
      turn.committedAssistantText = `${turn.committedAssistantText}${storeContent}`;
      turn.lastCommittedAssistantMessageId = messageId;
    }

    // Commentary segments close the pre-tool text of this turn. Route through the
    // shared builder so the model label (and anything else the streaming path or a
    // usage event already persisted) survives — 2026-09-24: this segment is what
    // the user sees under a turn that ends right after a tool call.
    const finalMetadata: CoworkMessageMetadata = {
      ...this.buildFinalAssistantMetadata(sessionId, messageId, turn.model),
      isCommentary: true,
    };
    this.store.updateMessage(sessionId, messageId, {
      metadata: finalMetadata,
    });
    if (storeContent) {
      this.emit('messageUpdate', sessionId, messageId, storeContent, finalMetadata);
    }

    turn.assistantMessageId = null;
    turn.currentAssistantSegmentText = '';
    turn.agentAssistantRawText = '';
    turn.hasSeenAgentAssistantStream = false;
    turn.chatDeltaOverwriteSkipLogged = false;

  }

  private handleChatDelta(sessionId: string, turn: ActiveTurn, payload: ChatEventPayload): void {
    const previousText = turn.currentText;
    const previousContentText = turn.currentContentText;
    const previousContentBlocks = [...turn.currentContentBlocks];
    const previousSawNonTextContentBlocks = turn.sawNonTextContentBlocks;
    const previousTextStreamMode = turn.textStreamMode;
    const previousSegmentText = turn.currentAssistantSegmentText;

    this.updateTurnTextState(turn, payload.message, { protectBoundaryDrops: true });

    // Handle thinking message independently of regular text flow
    this.thinkingController.sync(sessionId, turn);

    const streamedText = turn.currentText;
    if (previousText && streamedText && streamedText.length < previousText.length) {
      console.warn(
        '[handleChatDelta:revert]',
        `sessionId=${sessionId}`,
        `lostChars=${previousText.length - streamedText.length}`,
        `mode=${previousTextStreamMode}->${turn.textStreamMode}`,
        `prevTail="${previousText.slice(-80)}"`,
        `newTail="${streamedText.slice(-80)}"`,
      );
      turn.currentText = previousText;
      turn.currentContentText = previousContentText;
      turn.currentContentBlocks = previousContentBlocks;
      turn.sawNonTextContentBlocks = previousSawNonTextContentBlocks;
      turn.textStreamMode = previousTextStreamMode;
      return;
    }

    if (!streamedText) return;
    if (isHeartbeatAckText(streamedText) || isSilentReplyText(streamedText)) {
      turn.currentAssistantSegmentText = '';
      if (turn.assistantMessageId) {
        this.deleteAssistantMessage(sessionId, turn.assistantMessageId);
        turn.assistantMessageId = null;
      }
      return;
    }
    if (isSilentReplyPrefixText(streamedText)) {
      turn.currentAssistantSegmentText = '';
      if (turn.assistantMessageId) {
        this.deleteAssistantMessage(sessionId, turn.assistantMessageId);
        turn.assistantMessageId = null;
      }
      return;
    }
    if (this.isWaitingForRecoverableFollowup(turn)) {
      turn.hasRecoverableContinuationText = true;
    }
    this.clearContextMaintenanceState(sessionId, turn, 'chat delta continued');
    const displayStreamedText = stripTrailingSilentReplyTail(streamedText);
    const segmentText = this.resolveAssistantSegmentText(turn, displayStreamedText);
    if (!segmentText) return;
    if (segmentText === previousSegmentText && streamedText === previousText) return;
    this.logFirstResponseTiming(sessionId, turn, 'chat', segmentText.length);

    if (!turn.assistantMessageId) {
      const msgTimestamp = isRecord(payload.message) && typeof (payload.message as Record<string, unknown>).timestamp === 'number'
        ? (payload.message as Record<string, unknown>).timestamp as number : undefined;
      const assistantMessage = this.store.addMessage(sessionId, {
        type: 'assistant',
        content: segmentText,
        metadata: {
          isStreaming: true,
          isFinal: false,
        },
      }, msgTimestamp);
      turn.assistantMessageId = assistantMessage.id;
      turn.currentAssistantSegmentText = segmentText;
      this.logAssistantModelLabel(
        'segment-create',
        sessionId,
        assistantMessage.id,
        undefined,
        undefined,
        `path=chat-delta noModelWritten=true turnModel=${turn.model || 'none'}`,
      );
      this.emit('message', sessionId, assistantMessage);
      return;
    }

    if (turn.assistantMessageId && segmentText !== previousSegmentText) {
      // Only update segment text from chat delta if this segment has NOT yet received
      // agent assistant stream text. Agent stream preserves formatting; chat delta uses
      // extractGatewayMessageText (multi-block trim/join), which can break GFM tables.
      // hasSeenAgentAssistantStream stays true across agentAssistantTextLength resets
      // (e.g. split before tool) until a new assistant segment begins.
      if (!turn.hasSeenAgentAssistantStream) {
        turn.currentAssistantSegmentText = segmentText;
        this.throttledStoreUpdateMessage(
          sessionId,
          turn.assistantMessageId,
          segmentText,
          { isStreaming: true, isFinal: false },
        );
        this.throttledEmitMessageUpdate(sessionId, turn.assistantMessageId, segmentText);
      } else if (!turn.chatDeltaOverwriteSkipLogged) {
        turn.chatDeltaOverwriteSkipLogged = true;
        console.debug('[OpenClawRuntime] skipping further chat.delta segment overwrite; agent stream owns this assistant segment until split');
      }
    }
  }

  private async handleChatFinal(sessionId: string, turn: ActiveTurn, payload: ChatEventPayload): Promise<void> {
    const previousText = turn.currentText;
    const previousSegmentText = turn.currentAssistantSegmentText;
    const wasWaitingForRecoverableFinal = this.isWaitingForRecoverableFollowup(turn);
    const rawFinalText = this.resolveFinalTurnText(turn, payload.message);
    const messageRecord = isRecord(payload.message) ? payload.message : null;
    const stopReason = payload.stopReason
      ?? (messageRecord && typeof messageRecord.stopReason === 'string' ? messageRecord.stopReason : undefined);
    const errorMessageFromMessage = messageRecord && typeof messageRecord.errorMessage === 'string'
      ? messageRecord.errorMessage
      : undefined;
    const stoppedByToolUse = isToolUseStopReason(stopReason) || messageHasToolCallBlock(messageRecord);
    const stoppedByIncomplete = isIncompleteStopReason(stopReason);
    const stoppedByError = stopReason === GatewayStopReason.Error;
    const rawVisibleFinalText = stripTrailingSilentReplyToken(rawFinalText);
    const finalTextIsOpenClawFailure = isOpenClawFailureFinalText(rawVisibleFinalText);
    const finalText = turn.planMode && !stoppedByToolUse && !stoppedByIncomplete && !finalTextIsOpenClawFailure
      ? ensurePlanModeProposedPlanBlock(rawVisibleFinalText)
      : rawVisibleFinalText;
    console.debug(
      '[OpenClawRuntime] handleChatFinal:',
      `sessionId=${sessionId}`,
      `runId=${payload.runId ?? turn.runId}`,
      `message=${summarizeGatewayMessageShape(payload.message)}`,
      `previousTextLen=${previousText.length}`,
      `finalTextLen=${finalText.length}`
    );
    // Diagnostic: detect character loss in final message vs streamed text
    if (previousText && finalText && finalText.length < previousText.length && finalText.length > 0) {
      console.warn(
        '[handleChatFinal:charLoss]',
        `sessionId=${sessionId}`,
        `lostChars=${previousText.length - finalText.length}`,
        `prevTail="${previousText.slice(-120)}"`,
        `finalTail="${finalText.slice(-120)}"`,
      );
    }
    if (!stoppedByError && !stoppedByIncomplete && isHeartbeatAckText(finalText)) {
      turn.currentText = finalText;
      turn.currentAssistantSegmentText = '';
      if (turn.assistantMessageId) {
        this.deleteAssistantMessage(sessionId, turn.assistantMessageId);
        turn.assistantMessageId = null;
      }
      this.thinkingController.finalize(sessionId, turn);
      // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
      if (!this.isPrewarmTurnActive(turn)) {
        this.store.updateSession(sessionId, { status: 'completed' });
        this.emit('complete', sessionId, payload.runId ?? turn.runId);
      }
      this.cleanupSessionTurn(sessionId);
      this.resolveTurn(sessionId);
      return;
    }
    if (!stoppedByError && !stoppedByIncomplete && (isSilentReplyText(finalText) || isSilentReplyPrefixText(finalText))) {
      turn.currentText = finalText;
      turn.currentAssistantSegmentText = '';
      if (turn.assistantMessageId) {
        this.deleteAssistantMessage(sessionId, turn.assistantMessageId);
        turn.assistantMessageId = null;
      }
      this.deleteSilentAssistantMessages(sessionId);
      if (!turn.hasContextMaintenanceTool) {
        await this.syncFinalAssistantWithHistory(sessionId, turn);
      }
      // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
      if (turn.hasContextMaintenanceTool && !this.isPrewarmTurnActive(turn)) {
        this.store.updateSession(sessionId, { status: 'running' });
        this.emitSessionStatus(sessionId, 'running');
        this.emitContextMaintenance(sessionId, true);
        this.deferChatFinalCompletion(sessionId, turn, payload.runId ?? turn.runId, {
          graceMs: OpenClawRuntimeAdapter.SILENT_MAINTENANCE_FOLLOWUP_GRACE_MS,
          flushOnLifecycleEnd: false,
          allowLateContinuation: true,
        });
        return;
      }
      // 预热 ping 轮在这里必须整段跳过：连 history 都不能回灌 ——
      // syncSessionHistoryFromGateway 会把 gateway 侧的 ping/pong 拉回 store，
      // 等于换个入口把回复落库（契约与出口清单见 isPrewarmTurnActive）。
      if (this.isPrewarmTurnActive(turn)) {
        this.cleanupSessionTurn(sessionId);
        this.resolveTurn(sessionId);
        return;
      }
      await this.syncSessionHistoryFromGateway(sessionId, turn.sessionKey);
      this.store.updateSession(sessionId, { status: 'completed' });
      this.emit('complete', sessionId, payload.runId ?? turn.runId);
      this.cleanupSessionTurn(sessionId);
      this.resolveTurn(sessionId);
      return;
    }
    if (finalTextIsOpenClawFailure) {
      const rawErrorMessage = finalText.trim() || 'OpenClaw run failed';
      const errorMetadata = normalizeOpenClawSafeRuntimeErrorMetadata(payload);
      const resolved = this.resolveTurnErrorMessageWithToolLoopContext(turn, rawErrorMessage, errorMetadata);
      const resolvedError = resolved.resolvedError;
      const errorMessage = resolvedError.message;
      const errorDetail = this.buildTurnErrorDetail(sessionId, turn, resolved.detailRawErrorMessage, errorMessage, errorMetadata);
      const erroredSessionKey = turn.sessionKey;
      this.store.updateSession(sessionId, { status: 'error' });
      const errorMsg = this.store.addMessage(sessionId, {
        type: 'system',
        content: errorMessage,
        metadata: buildRuntimeErrorMetadata({
          ...resolvedError,
          ...(errorDetail ? { errorDetail } : {}),
        }),
      });
      this.emit('message', sessionId, errorMsg);
      this.emit('error', sessionId, errorMessage);
      this.cleanupSessionTurn(sessionId);
      this.rejectTurn(sessionId, new Error(errorMessage));
      void this.syncSessionHistoryFromGateway(sessionId, erroredSessionKey);
      return;
    }
    turn.currentText = finalText;
    if (wasWaitingForRecoverableFinal && finalText.trim()) {
      turn.hasRecoverableContinuationText = true;
    }
    if (finalText && turn.currentContentBlocks.length === 0) {
      turn.currentContentText = finalText;
      turn.currentContentBlocks = [finalText];
    }
    const finalSegmentText = this.resolveAssistantSegmentText(turn, finalText);
    turn.currentAssistantSegmentText = finalSegmentText;
    if (finalSegmentText) {
      this.logFirstResponseTiming(sessionId, turn, 'chat', finalSegmentText.length);
    }
    // 取**未剥的**原文：那段工具调用文本马上要被 resolveAssistantSegmentText 剥干净，
    // 剥完正文就只剩「我需要确认几个关键点：」后面一片空白。在这里把问题捞走，
    // 转成一张真卡片，用户才答得上话。
    this.recoverAskUserCallFromAssistantText(sessionId, turn, finalText);

    // Collect media URLs and backfill tool result text from chat.history.
    // The agent tool event does not carry the result text (gateway strips it),
    // so we fetch it from the authoritative transcript via chat.history.
    if (turn.toolUseMessageIdByToolCallId.size > 0
        && turn.sessionKey
        && this.gatewayClient) {
      try {
        const history = await this.gatewayClient.request<{ messages?: unknown[] }>('chat.history', {
          sessionKey: turn.sessionKey,
          limit: 20,
          maxChars: CHAT_HISTORY_TEXT_MAX_CHARS,
        }, { timeoutMs: 5_000 });
        if (Array.isArray(history?.messages)) {
          this.syncToolResultsFromHistory(sessionId, turn, history.messages);
          logThinkingDiagnostic(
            'history-chat-final-tool-backfill',
            `sessionId=${sessionId}`,
            `messages=${history.messages.length}`,
            summarizeCurrentTurnThinkingHistoryForDiagnostics(history.messages),
          );
        }
      } catch (err) {
        console.warn('[OpenClawRuntime] chat history tool result backfill failed:', err);
      }
    }

    if (turn.assistantMessageId) {
      // Flush any pending throttled updates so store content is current.
      this.flushPendingStoreUpdate(sessionId, turn.assistantMessageId);
      this.clearPendingMessageUpdate(turn.assistantMessageId);

      const { content: persistedSegmentText, reason: persistPickReason } = pickPersistedAssistantSegment(
        previousSegmentText,
        finalSegmentText,
        turn.hasSeenAgentAssistantStream,
      );
      if (persistedSegmentText) {
        // Preserve model/usage already persisted by usage events and record
        // the turn's model: updateMessage replaces metadata wholesale, so a
        // bare {isStreaming,isFinal} here would clobber the model label the
        // message meta row displays (2026-09-15: auto-mode messages showed
        // no model under the bubble).
        //
        // Label rule (2026-09-20, tightened 2026-09-22): a model already on the
        // message wins over turn.model, because a usage event may have reported
        // the model that actually ran the turn. Since turn.model now carries the
        // ROUTED model for this turn (see the activeTurns.set call: routing has
        // already resolved tier / vision / failover by then), the two agree and
        // the label no longer flips on the usage-event write.
        const existingFinalMetadata = this.store.getMessageMetadata?.(sessionId, turn.assistantMessageId) ?? {};
        // 空值不落键（2026-11-09 客户机 TWT 会话 9d7b7f9e 实锤）：孪生 agent 的
        // agent.model 为空串 → turn.model 为空串 → 这里曾把 `model: ''` 整键写进
        // metadata。下游 usage 事件随后超时失守时，这条空串就是用户看到的
        // 「底部没有模型名」。守卫后保持键不存在（undefined），与 buildFinalAssistantMetadata
        // 的写法对齐；真正的模型名由 syncUsageMetadata 从 chat.history 补上。
        const finalTurnModel = existingFinalMetadata.model || turn.model;
        const { model: _droppedEmptyModel, ...existingWithoutModel } = existingFinalMetadata;
        const finalMetadata: CoworkMessageMetadata = {
          ...existingWithoutModel,
          isStreaming: false,
          isFinal: true,
          ...(finalTurnModel ? { model: finalTurnModel } : {}),
        };
        console.debug(
          '[OpenClawRuntime] persisting assistant segment at chat.final',
          `sessionId=${sessionId}`,
          `messageId=${turn.assistantMessageId}`,
          `reason=${persistPickReason}`,
          `previousLen=${previousSegmentText.length}`,
          `finalLen=${finalSegmentText.length}`,
          `persistedLen=${persistedSegmentText.length}`,
          `hadAgentStreamAuthority=${turn.hasSeenAgentAssistantStream}`,
        );
        this.logAssistantModelLabel(
          'chat.final-persist',
          sessionId,
          turn.assistantMessageId,
          typeof existingFinalMetadata.model === 'string' ? existingFinalMetadata.model : undefined,
          finalMetadata.model,
          `turnModel=${turn.model || 'none'} reason=${persistPickReason}`,
        );
        this.store.updateMessage(sessionId, turn.assistantMessageId, {
          content: persistedSegmentText,
          metadata: finalMetadata,
        });
        this.emit('messageUpdate', sessionId, turn.assistantMessageId, persistedSegmentText, finalMetadata);
      }
    } else if (finalSegmentText) {
      const msgTimestamp = isRecord(payload.message) && typeof (payload.message as Record<string, unknown>).timestamp === 'number'
        ? (payload.message as Record<string, unknown>).timestamp as number : undefined;
      const shouldUseFallbackStream = finalSegmentText.length >= 80
          && !turn.hasSeenAgentAssistantStream
          && !previousSegmentText
          && !stoppedByToolUse
          && !stoppedByIncomplete
          && !stoppedByError
          && !turn.hasContextMaintenanceTool
          && turn.toolUseMessageIdByToolCallId.size === 0;
      if (shouldUseFallbackStream) {
        const reusableMessageId = findReusableFinalAssistantMessageId(
          this.store.getSession(sessionId)?.messages ?? [],
          finalSegmentText,
        );
        await this.emitFallbackAssistantStream(
          sessionId,
          turn,
          finalSegmentText,
          msgTimestamp,
          reusableMessageId,
        );
      } else {
        const reusedMessageId = this.reuseFinalAssistantMessage(sessionId, finalSegmentText, turn.model);
        if (reusedMessageId) {
          turn.assistantMessageId = reusedMessageId;
        } else {
          const assistantMessage = this.store.addMessage(sessionId, {
            type: 'assistant',
            content: finalSegmentText,
            metadata: this.buildFinalAssistantMetadata(
              sessionId,
              null,
              turn.model || this.resolveCurrentModelForSession(sessionId),
            ),
          }, msgTimestamp);
          this.logAssistantModelLabel(
            'chat.final-new-message',
            sessionId,
            assistantMessage.id,
            null,
            turn.model,
          );
          turn.assistantMessageId = assistantMessage.id;
          this.emit('message', sessionId, assistantMessage);
        }
      }
    }

    if (stoppedByIncomplete) {
      // A length stop is still a terminal gateway snapshot. Reconcile the
      // bounded authoritative tail before finalizing local state so reasoning
      // and tool work that arrived only in chat.history are not lost. The
      // helper is best-effort and preserves the already-persisted local
      // partial when history is unavailable.
      await this.syncFinalAssistantWithHistory(sessionId, turn, {
        requireActiveTurn: true,
        suppressPlanModeWrapping: true,
      });
      if (
        this.activeTurns.get(sessionId) !== turn
        || turn.stopRequested
      ) {
        console.debug(
          '[OpenClawRuntime] ignored length final after the turn was stopped or superseded.',
          `sessionId=${sessionId}`,
        );
        return;
      }

      // Flush/finalize thinking before applying truncation metadata. Otherwise a
      // pending thinking write can overwrite the incomplete marker.
      this.thinkingController.finalize(sessionId, turn);
      const truncatedMessageId = this.resolveAssistantMessageIdForUsage(
        sessionId,
        turn.assistantMessageId,
      );
      // 取一次、两处共用：① 下面打截断标记；② 再下面判「这一轮是不是几乎没有
      // 可见输出」—— 那是输出额度被夹到极小的现场（isOutputLimitNoSpaceVisibleText）。
      const truncatedMessage = truncatedMessageId
        ? this.store.getSession(sessionId)?.messages.find((message) => message.id === truncatedMessageId)
        : undefined;
      if (truncatedMessageId && truncatedMessage) {
        const truncatedMetadata = {
          ...(truncatedMessage.metadata ?? {}),
          isStreaming: false,
          isFinal: true,
          isTruncated: true,
          stopReason: GatewayStopReason.Length,
        };
        this.store.updateMessage(sessionId, truncatedMessageId, {
          metadata: truncatedMetadata,
        });
        this.emit(
          'messageUpdate',
          sessionId,
          truncatedMessageId,
          truncatedMessage.content,
          truncatedMetadata,
        );
      }

      // 输出长度上限原先用的是最初导入的通用兜底文案（taskOutputTruncated：
      // 「部分结果已保留，但任务未确认完成」）—— 它只说「没做完」，没说用户
      // 该做什么。而 chat.error 那条出口（handleChatError，15031 行）已经换成
      // resolveOpenClawOutputLimitErrorMessage 分叉出来的解释文案。同一件事从
      // 哪条出口被撞上，看到的必须是同一句话，这里跟着统一。
      //
      // modelSource 的取法与 buildTurnErrorDetail 同源（turn.model → provider →
      // resolveModelSourceForOpenClawProvider）：取不到 provider 时给 undefined，
      // 函数会退到不提「最大输出 Token」的那条 —— 平台模型没有这个设置项。
      let outputLimitModelRef = turn.model?.trim() || '';
      if (!outputLimitModelRef) {
        try {
          outputLimitModelRef = this.resolveCurrentModelForSession(sessionId);
        } catch {
          outputLimitModelRef = '';
        }
      }
      const outputLimitProvider = splitModelRef(outputLimitModelRef).provider;
      const outputLimitModelSource = outputLimitProvider
        ? resolveModelSourceForOpenClawProvider(outputLimitProvider)?.source
        : undefined;
      // 这条出口原先**认不出**「窗口写满」那种形态：它只认 stopReason=length，而
      // 那条判据（引擎原文 "Agent couldn't generate a response."）只出现在 chat.error
      // 那条路上。可夹额度的现场并不总是「一个字都没吐」—— 模型常常先吐 1 个 token
      // 再撞 length，终态于是走 chat.final 而不是 chat.error，落到这里被判成「模型话
      // 太多写不完」→ 卡片只给「继续」；而继续发出去的还是那份顶穿窗口的上下文，
      // 点一次撞一次。
      //
      //   2026-10-14 诊断包 7edb406b（定时任务会话）就是这个形态：三轮
      //   `clamp_max_tokens … output=1`，模型各吐「这是一个」「用户」「用户」，
      //   界面「继续」点了两次、每轮都原地弹回同一张卡。
      //
      // 所以这里补一条**不依赖引擎原文**的判据：stopReason=length 且本轮可见输出
      // 几乎没有（见 isOutputLimitNoSpaceVisibleText 的阈值依据）。
      //
      // 判据与「取不到那条消息就不猜」的理由都在 isOutputLimitNoSpaceTurn 上。
      const outputLimitNoSpace = isOutputLimitNoSpaceTurn(truncatedMessage);

      // 2026-11-03（客户机 95223，用户口径原话「哪怕是继续也是咱自己重试懂么」——
      // 不让用户看到「点继续」的报错再自己救）：有实质部分输出的 length 截断先接进
      // 统一自愈预算，重发「已完成的部分不要重复，从中断处继续」（部分输出已由上方
      // syncFinalAssistantWithHistory 落到本地、引擎 transcript 也持有，模型看得到
      // 自己断在哪）。线上会话 e4e6a3d1 用户手动发「重新生成」后模型正是改分块写盘
      // 交付 1.06MB 报告的 —— 续写这一跳是有效的，只是原先要用户手动触发。
      //
      // 2026-10-19「不做纯『继续』补发」那条拍板针对的是 renderer 端裸补一句
      // 「继续」的形态；这里走的是主进程统一自愈入口（与 1022 承诺句重驱同一条链
      // 路、同一套预算），IM 之外的会话形态一致。预算用尽才落下面的诚实终态 ——
      // 那时用户看到的「点继续」提示是 3 次自动尝试之后的最后手段。
      //
      // noSpace 形态刻意排除（上面 outputLimitNoSpace 的现场注释）：窗口写满、输出
      // 额度被夹到 1 时重发同一份顶穿窗口的上下文必然再撞一次，那种该走诚实终态，
      // 由 midTurnPrecheck 的压缩链路在源头解决。引擎发起的轮次（cron/IM，无
      // resendPayload）在 maybeAutoRetryTurn 里自会留痕返回 false，由各自钩子兜底。
      if (
        !outputLimitNoSpace
        && !turn.stopRequested
        && this.maybeAutoRetryTurn(sessionId, turn, {
          stopReason: stopReason ?? GatewayStopReason.Length,
          outputLengthTruncated: true,
        })
      ) {
        return;
      }

      // 文案与 key 同源取出，key 一并落库 —— 渲染侧的形态判定认的是 key（见
      // resolveOpenClawOutputLimitErrorKey 与 buildRuntimeErrorMetadata 的说明）。
      const outputLimitErrorKey = resolveOpenClawOutputLimitErrorKey(
        stopReason,
        outputLimitModelSource,
        { noVisibleReply: outputLimitNoSpace },
      );
      const incompleteMessage = outputLimitErrorKey
        ? t(outputLimitErrorKey)
        : t('taskOutputTruncated');
      this.store.updateSession(sessionId, { status: 'error' });
      const systemMessage = this.store.addMessage(sessionId, {
        type: 'system',
        content: incompleteMessage,
        metadata: {
          error: incompleteMessage,
          ...(outputLimitErrorKey ? { errorKey: outputLimitErrorKey } : {}),
          isFinal: true,
          isIncomplete: true,
          isTruncated: true,
          stopReason: GatewayStopReason.Length,
        },
      });
      this.emit('message', sessionId, systemMessage);
      this.emit('error', sessionId, incompleteMessage);
      console.warn(
        '[OpenClawRuntime] preserved a partial response after the model reached its output limit.',
        `sessionId=${sessionId}`,
        `runId=${payload.runId ?? turn.runId}`,
      );
      this.cleanupSessionTurn(sessionId);
      this.rejectTurn(sessionId, new Error(incompleteMessage));
      return;
    }

    if (!stoppedByError && !finalText.trim()) {
      console.debug(
        '[OpenClawRuntime] handleChatFinal: final payload had no text, falling back to chat.history sync',
        `sessionId=${sessionId}`,
        `runId=${payload.runId ?? turn.runId}`
      );
      await this.syncFinalAssistantWithHistory(sessionId, turn);
      const syncedVisibleText = turn.currentAssistantSegmentText.trim() || turn.currentText.trim();
      // cron 无人值守 run 的静默完成（0927）：前言明确允许「没有需要做的事时
      // 就只回复 NO_REPLY」，模型照做之后，引擎的 silent-reply cleanup 会把这一
      // 轮的 NO_REPLY 从 transcript 里抹掉——chat.final 不带 message、chat.history
      // 只剩 user 一条，于是 app 手上没有任何字符可判，只能落到「空回复故障」，
      // 给用户推一条假的失败告警。心跳 ack 与字面 NO_REPLY 各有出口（见上方
      // isHeartbeatAckText / isSilentReplyText 两个分支），这里补的是第三条路径：
      // 文本已被引擎抹掉、连字面量都拿不到的那种静默。
      if (!syncedVisibleText && isUnattendedCronRunSessionKey(turn.sessionKey)) {
        // 两种「我们没拿到东西」都不能当成静默完成：
        //   ① 兜底那次 chat.history 请求自己失败了 —— 根本不知道引擎那边有没有产出；
        //   ② 历史里本轮确有 assistant 原文，剥掉工具调用 XML 之后一无所剩 —— 引擎
        //      判它不可见是对的，但「已完成 · 空正文」一样是骗人的。
        // 只有真静默（历史里连 assistant 消息都没有，NO_REPLY 被引擎从 transcript
        // 抹掉、只剩 user 一条）才走下面那条路。
        if (turn.finalHistorySyncErrored || turn.finalHistorySawAssistantText) {
          console.warn(
            '[OpenClawRuntime] empty cron final cannot be resolved to visible text; reporting an empty response instead of a silent completion.',
            `sessionId=${sessionId}`,
            `runId=${payload.runId ?? turn.runId}`,
            `historySyncErrored=${Boolean(turn.finalHistorySyncErrored)}`,
            `historyHadToolCallOnlyText=${Boolean(turn.finalHistorySawAssistantText)}`,
          );
          // 2026-10-14 统一自愈入口 4/4：先过重试预算（空响应 → 换模型），
          // 预算用尽才落诚实终态。
          if (!this.maybeAutoRetryTurn(sessionId, turn, { emptyResponse: true })) {
            this.failPureEmptyResponse(sessionId, turn);
          }
          return;
        }
        turn.currentText = '';
        turn.currentAssistantSegmentText = '';
        if (turn.assistantMessageId) {
          this.deleteAssistantMessage(sessionId, turn.assistantMessageId);
          turn.assistantMessageId = null;
        }
        this.deleteSilentAssistantMessages(sessionId);
        console.debug(
          '[OpenClawRuntime] treated an empty unattended cron run as a silent completion.',
          `sessionId=${sessionId}`,
          `runId=${payload.runId ?? turn.runId}`,
        );
        // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
        if (!this.isPrewarmTurnActive(turn)) {
          this.store.updateSession(sessionId, { status: 'completed' });
          this.emit('complete', sessionId, payload.runId ?? turn.runId);
          // 2026-11-12 用户拍板「没出结果，补跑」：内容型任务（每轮都该有产出）的
          // 空产出大概率是模型当轮误判「无需回复」——静默提示对它是事后解说，补跑
          // 一轮（同模型，复用超时重试的 runJob 通道）才是对症处置。预算语义与超时
          // 重试对齐：连续空产出只补 1 次，补跑仍空 / 预算已耗尽才走 10-19 那条
          // 「界面留痕」的静默提示；某轮真有产出时账本清零（见 handleChatFinal 尾部）。
          // 委托未接线（测试替身）/ jobId 解析不出时保持原行为，不补也不挡提示。
          // 注意不在这里 return：后面的 cleanupSessionTurn/resolveTurn 对补跑轮同样
          // 必需——旧 turn 不清，新一轮的事件会被 stale turn 的 token 闸挡掉。
          if (!this.maybeAutoRetrySilentCronRun(sessionId, turn.sessionKey, payload.runId ?? turn.runId)) {
            // 2026-10-19 用户拍板「现在修，界面留痕」：静默仍然静默（状态照旧是
            // completed、不进错误链路），但别再让绿色「已完成」孤零零地对着空白正文。
            // 落点写在结算之后，与另外两条 cron 补录出口（settleCronRunWithoutOutput /
            // writeRateLimitExhaustedNotice）保持一致 —— 这条只解说，不改状态。
            this.surfaceSilentCronCompletion(sessionId, turn.sessionKey, payload.runId ?? turn.runId);
          }
        }
        this.cleanupSessionTurn(sessionId);
        this.resolveTurn(sessionId);
        return;
      }
      if (this.hasTurnToolWork(sessionId, turn)) {
        // 2026-11-11 定时任务诊断（d53675a8）：yield 挂起轮的空终局是引擎的
        // 预期产物——不进恢复等待、不武装 thinking-only 提示，保持 turn 打开等
        // settle-wake 的 announce 轮用自己的 chat.final 走正常完成（顺带保住
        // turn 的去重映射，杜绝 announce 恢复后的历史重放重复）。
        // runId 限定（评审加固）：挂起只归属「产出 yield 的那个引擎轮」自己的
        // 终局（bindRunIdToTurn 不会改写 turn.runId，所以 yield 轮的终局
        // payload.runId === turn.runId，而 attach 进来的 announce 轮不是）——
        // 否则 announce 轮自己的空终局会再次挂起、没有任何唤醒方，会话锁死到
        // 看门狗超时（runTurn 在 turn 存活期间拒绝新消息）。
        if (
          !syncedVisibleText
          && (payload.runId ?? turn.runId) === turn.runId
          && this.areSubagentAwareCompletionGuardsEnabled()
          && this.isYieldParkedTurn(sessionId, turn)
        ) {
          console.log(
            '[OpenClawRuntime] empty final after sessions_yield is an intentional park; keeping the turn open for the settle-wake announce run.',
            `sessionId=${sessionId}`,
            `runId=${payload.runId ?? turn.runId}`,
          );
          return;
        }
        const visibleRetryRisk = this.shouldWaitForVisibleFinalContinuation(
          sessionId,
          turn,
          syncedVisibleText,
          { forceForEmptyFinal: Boolean(syncedVisibleText) },
        );
        this.waitForRecoverableOpenClawRetry(sessionId, turn, payload.runId ?? turn.runId, {
          reason: syncedVisibleText
            ? visibleRetryRisk.reason
            : 'empty final after tool work',
          graceMs: syncedVisibleText
            ? visibleRetryRisk.graceMs
            : OpenClawRuntimeAdapter.SILENT_MAINTENANCE_FOLLOWUP_GRACE_MS,
          pendingThinkingOnlyHint: !syncedVisibleText,
          pendingVisibleFinalContinuation: Boolean(syncedVisibleText),
        });
        return;
      }
      if (turn.hasContextMaintenanceTool && !turn.currentAssistantSegmentText.trim()) {
        this.waitForRecoverableOpenClawRetry(sessionId, turn, payload.runId ?? turn.runId, {
          reason: 'context maintenance history tail',
          graceMs: OpenClawRuntimeAdapter.SILENT_MAINTENANCE_FOLLOWUP_GRACE_MS,
        });
        return;
      }
    }

    if (stoppedByToolUse) {
      turn.lastToolUseChatFinalAtMs = Date.now();
      this.cancelChatFinalCompletion(sessionId, turn, 'chat final requested tool work');
      // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
      if (!this.isPrewarmTurnActive(turn)) {
        this.store.updateSession(sessionId, { status: 'running' });
        this.emitSessionStatus(sessionId, 'running');
      }
      console.debug(
        '[OpenClawRuntime] kept session running after tool-use chat.final.',
        `sessionId=${sessionId}`,
        `runId=${payload.runId ?? turn.runId}`,
      );
      return;
    }

    if (stoppedByError) {
      const rawErrorMessage = payload.errorMessage?.trim()
        || errorMessageFromMessage?.trim()
        || 'OpenClaw run failed';
      const errorMetadata = normalizeOpenClawSafeRuntimeErrorMetadata(payload);
      // 2026-10-14 统一自愈入口（原「failover 换模型 + 同模型重试」两层合并）。
      // auto 会话说先把这一轮在本模型上重试（3 次，带退避），用尽再换下一个候选；
      // 手选 / 媒体轮 / 用户停止 / prewarm 一律不参与。判据、预算与护栏清单见
      // coworkTurnRecovery.ts 的文件头。返回 true = 已接管（重发中），调用方必须
      // return —— 这条路**不落 error、不给用户看见**。
      if (this.maybeAutoRetryTurn(sessionId, turn, {
        errorMessage: rawErrorMessage,
        stopReason: payload.stopReason,
        errorMetadata,
      })) {
        return;
      }
      const resolved = this.resolveTurnErrorMessageWithToolLoopContext(
        turn,
        rawErrorMessage,
        errorMetadata,
      );
      const resolvedError = resolved.resolvedError;
      const errorMessage = resolvedError.message;
      const errorDetail = this.buildTurnErrorDetail(
        sessionId,
        turn,
        resolved.detailRawErrorMessage,
        errorMessage,
        errorMetadata,
      );
      const erroredSessionKey = turn.sessionKey;
      // 模型输出退化成一长串重复字符时，流式那几条 assistant 消息已经落了库 ——
      // 引擎只替换 transcript，界面上那几行「!!!」得在这里清掉（判据与现场见
      // deleteRepetitiveAssistantMessages）。
      this.deleteRepetitiveAssistantMessages(sessionId);
      this.store.updateSession(sessionId, { status: 'error' });
      const errorMsg = this.store.addMessage(sessionId, {
        type: 'system',
        content: errorMessage,
        metadata: buildRuntimeErrorMetadata({
          ...resolvedError,
          ...(errorDetail ? { errorDetail } : {}),
        }),
      });
      this.emit('message', sessionId, errorMsg);
      this.emit('error', sessionId, errorMessage);
      this.cleanupSessionTurn(sessionId);
      this.rejectTurn(sessionId, new Error(errorMessage));
      // Reconcile even on error so the UI shows messages already delivered.
      void this.syncSessionHistoryFromGateway(sessionId, erroredSessionKey);
      return;
    }

    // Reconcile local messages with authoritative gateway history.
    // Managed sessions keep local tool messages as the source of truth, but the
    // final assistant text should still be corrected from chat.history because
    // streaming merge heuristics can lose repeated boundary characters.
    // 走到这里 = 非错误、非工具续跑、final 带可见文本 —— 无人值守 cron run 真有产出的
    // 那一刻。空产出补跑账本在此清零（语义同超时重试的成功清零）：下一次空产出
    // 重新从满预算开始，连续静默的「补一次就认」只约束同一串空轮。
    if (
      isUnattendedCronRunSessionKey(turn.sessionKey)
      && (finalText.trim() || turn.currentText.trim() || turn.currentAssistantSegmentText.trim())
    ) {
      const succeededJobId = parseUnattendedCronRunSessionKey(turn.sessionKey)?.jobId;
      if (succeededJobId && this.cronEmptyRunRetryAttempts.delete(succeededJobId)) {
        // [2026-11-18] 花费记录一并清（预算已回满，重置判据不再需要它）。
        this.cronEmptyRunRetrySpentRunIds.delete(succeededJobId);
        console.debug(
          '[OpenClawRuntime] cron run produced output; cleared the empty-run retry budget.',
          `jobId=${succeededJobId}`,
          `runId=${payload.runId ?? turn.runId}`,
        );
      }
    }
    if (isManagedSessionKey(turn.sessionKey)) {
      await this.syncFinalAssistantWithHistory(sessionId, turn);
    } else {
      // Awaited so that IM handlers reading from the store see reconciled data.
      await this.syncSessionHistoryFromGateway(sessionId, turn.sessionKey);
    }

    const reconciledPlanText = turn.currentAssistantSegmentText.trim()
      || turn.currentText.trim()
      || rawFinalText;
    if (await this.retryIncompletePlanModeResponse(sessionId, turn, reconciledPlanText)) {
      return;
    }
    if (
      turn.planMode
      && turn.planModeRecoveryAttempted
      && !isPlanModeResponseComplete(reconciledPlanText)
    ) {
      this.waitForRecoverableOpenClawRetry(sessionId, turn, payload.runId ?? turn.runId, {
        reason: 'plan mode recovery returned an incomplete final response',
        graceMs: OpenClawRuntimeAdapter.PLAN_MODE_RECOVERY_FOLLOWUP_GRACE_MS,
        pendingThinkingOnlyHint: !reconciledPlanText.trim(),
        pendingVisibleFinalContinuation: Boolean(reconciledPlanText.trim()),
      });
      console.warn(
        `[OpenClawRuntime] kept plan mode recovery open for an automatic continuation in session ${sessionId}.`,
      );
      return;
    }

    // Finalize thinking message at end of turn
    this.thinkingController.finalize(sessionId, turn);

    // Detect thinking-only response: the last API call returned no visible text
    // (only a thinking block), causing the run to complete silently without output.
    // This happens with qwen3.5-plus under very large context (~380K tokens).
    // Signal: turn.currentText is empty AND there was at least one tool call in THIS turn.
    // Scoped to the current turn to avoid false positives when previous turns had tool calls
    // but the current turn returned empty (e.g. session busy, network error).
    const sessionAfterReconcile = this.store.getSession(sessionId);
    if (sessionAfterReconcile) {
      const hadToolCall = this.hasTurnToolWork(sessionId, turn);
      const lastApiResponseHadNoText = !turn.currentText.trim();
      console.debug('[OpenClawRuntime] run end diagnostics, sessionId:', sessionId,
        'turn.currentText:', JSON.stringify(turn.currentText?.slice(0, 100)),
        'turn.committedAssistantText:', JSON.stringify(turn.committedAssistantText?.slice(0, 100)),
        'hadToolCall:', hadToolCall,
        'lastApiResponseHadNoText:', lastApiResponseHadNoText);
      if (hadToolCall && lastApiResponseHadNoText) {
        this.waitForRecoverableOpenClawRetry(sessionId, turn, payload.runId ?? turn.runId, {
          reason: 'thinking-only tool final',
          graceMs: OpenClawRuntimeAdapter.SILENT_MAINTENANCE_FOLLOWUP_GRACE_MS,
          pendingThinkingOnlyHint: true,
        });
        console.debug(`[OpenClawRuntime] delayed empty tool final while waiting for a recoverable follow-up in session ${sessionId}.`);
        return;
      }
    }

    // Sync usage metadata to the latest assistant message. Reconciliation can replace
    // message IDs even for managed sessions, so resolve against the current store.
    if (turn.sessionKey) {
      const targetMessageId = this.resolveAssistantMessageIdForUsage(sessionId, turn.assistantMessageId);
      if (targetMessageId) {
        // Extract usage/model directly from the chat.final payload to avoid race condition
        // (chat.history may not yet have usage for the just-completed message).
        const finalUsageRecord = messageRecord && isRecord(messageRecord.usage)
          ? messageRecord.usage as Record<string, unknown> : null;
        const finalModel = messageRecord && typeof messageRecord.model === 'string'
          ? messageRecord.model : undefined;
        const finalInputTokens = finalUsageRecord
          ? (typeof finalUsageRecord.input === 'number' ? finalUsageRecord.input
            : typeof finalUsageRecord.inputTokens === 'number' ? finalUsageRecord.inputTokens
            : undefined)
          : undefined;
        const finalOutputTokens = finalUsageRecord
          ? (typeof finalUsageRecord.output === 'number' ? finalUsageRecord.output
            : typeof finalUsageRecord.outputTokens === 'number' ? finalUsageRecord.outputTokens
            : undefined)
          : undefined;
        const finalTotalTokens = finalUsageRecord && typeof finalUsageRecord.totalTokens === 'number'
          ? finalUsageRecord.totalTokens : undefined;
        const finalCacheReadTokens = finalUsageRecord
          ? (typeof finalUsageRecord.cacheRead === 'number' ? finalUsageRecord.cacheRead
            : typeof finalUsageRecord.cacheReadTokens === 'number' ? finalUsageRecord.cacheReadTokens
            : undefined)
          : undefined;

        if (finalInputTokens != null || finalOutputTokens != null || finalModel) {
          void this.applyUsageMetadataFromFinal(
            sessionId, turn.sessionKey, targetMessageId,
            finalInputTokens, finalOutputTokens, finalModel,
            finalTotalTokens, finalCacheReadTokens,
          );
        } else {
          // Fallback: fetch from chat.history after a delay to give gateway time
          // to commit usage data for the just-completed message.
          const sk = turn.sessionKey;
          const mid = targetMessageId;
          setTimeout(() => {
            void this.syncUsageMetadata(sessionId, sk, mid);
          }, 2000);
        }
      }
      void this.logPromptMetrics(turn.sessionKey, payload.runId ?? turn.runId);
    }

    const visibleFinalTextForDecision = turn.currentText.trim() ? turn.currentText : finalText;
    const visibleFinalContinuation = this.shouldWaitForVisibleFinalContinuation(
      sessionId,
      turn,
      visibleFinalTextForDecision,
    );
    if (visibleFinalContinuation.wait) {
      this.waitForRecoverableOpenClawRetry(sessionId, turn, payload.runId ?? turn.runId, {
        reason: visibleFinalContinuation.reason,
        graceMs: visibleFinalContinuation.graceMs,
        pendingVisibleFinalContinuation: true,
      });
      console.debug(
        '[OpenClawRuntime] delayed visible tool final while waiting for a recoverable continuation.',
        `sessionId=${sessionId}`,
        `runId=${payload.runId ?? turn.runId}`,
        `reason=${visibleFinalContinuation.reason}`,
        `toolResultChars=${visibleFinalContinuation.toolResultChars}`,
        `visibleTextLen=${visibleFinalTextForDecision.trim().length}`,
      );
      return;
    }

    // 2026-10-22（线上 50 页 PPT 现场）：本轮有工具工作，模型却以「让我…／先…」这类
    // 将来时承诺收尾、同轮零 tool call —— 它把规划当成了交付。引擎报 isError=false，
    // 所以自愈链原先在 classifyTurnRetryFailure 那一步就判它「形态未知」（返回 null），
    // 一个字都不做，整轮静默收工；现场用户两次都是自己猜着发「继续」才推动的，
    // 而「继续」恰恰是有效的。这里把它接进既有预算 —— 重发的是
    // buildTurnRecoveryPrompt 包出来的「从中断处继续」，不是重放（依据同 10-20 那条注释）。
    //
    // 2026-11-03（客户机 95223，会话 3b8380f3）：整轮**零工具**也会以同一形态死掉 ——
    // 新 turn 第一跳即死，8018 字符分析中途戛然而止，stopReason=stop（上游收流丢了
    // finish_reason，openai-stop-reason 把 null 映射成 stop）、无错误文本、无 system 提示，
    // 用户看到「对话自动断开」。上面 hasTurnToolWork 那道与条件会把这种轮直接放过去
    // （1022/1029 两道防线都只认「本轮有工具工作」）。放行方式：零工具时改看**文本长度**
    // （≥ ZERO_TOOL_DEFERRED_PROMISE_MIN_CHARS，含误伤分析见常量注释），有工具时维持
    // 原判据。无论死因是上游掐流还是思考泄漏后自终止，「最终可见文本是进行时分析、
    // 无 tool call、无结论」形态下重发「从中断处继续」都有效（1022 现场实测同理）。
    if (
      !turn.stopRequested
      && (this.hasTurnToolWork(sessionId, turn)
        || visibleFinalTextForDecision.trim().length
          >= OpenClawRuntimeAdapter.ZERO_TOOL_DEFERRED_PROMISE_MIN_CHARS)
      && looksLikeDeferredExecutionPromise(visibleFinalTextForDecision)
    ) {
      if (this.maybeAutoRetryTurn(sessionId, turn, { stalledWithoutToolCall: true })) {
        return;
      }
      console.warn(
        '[OpenClawRuntime] a turn ended on a deferred-execution promise but no auto-retry took over; '
        + 'completing it as-is.',
        `sessionId=${sessionId}`,
        `runId=${payload.runId ?? turn.runId}`,
        `visibleTextLen=${visibleFinalTextForDecision.trim().length}`,
      );
    }

    // 2026-11-04（客户机 pleec，会话 3d5a3f6a，kimi-k3）：上面那条 1103 防线拦不到的
    // 形态 —— 零工具轮的可见文本停在**半句**（现场 91 / 27 字符，分别断在
    // 「…这些是 LAP 没有」「…现在立即产出。写渠道」），stopReason=stop、isError=false、
    // 无错误文本，上游流中途断流却干净收流（token proxy 记
    // late_completion_after_downstream_close），整轮以「正常完成」静默收工。用户看到
    // 「聊着聊着不说话了 / 任务结束了」。判据、误伤闸与取舍见
    // coworkTurnRecovery 的 looksLikeMidSentenceTruncation —— 只配零工具轮（有工具
    // 的轮已有 1022/1029 两道防线管，别把判据叠上去自找误伤），重发走的还是
    // buildTurnRecoveryPrompt 的「从中断处继续」。
    if (
      !turn.stopRequested
      && !turn.planMode
      && !this.hasTurnToolWork(sessionId, turn)
      && visibleFinalTextForDecision.trim().length
        >= OpenClawRuntimeAdapter.ZERO_TOOL_MID_SENTENCE_MIN_CHARS
      && looksLikeMidSentenceTruncation(visibleFinalTextForDecision)
    ) {
      if (this.maybeAutoRetryTurn(sessionId, turn, { stalledWithoutToolCall: true })) {
        return;
      }
      console.warn(
        '[OpenClawRuntime] a zero-tool turn ended mid-sentence but no auto-retry took over; '
        + 'completing it as-is.',
        `sessionId=${sessionId}`,
        `runId=${payload.runId ?? turn.runId}`,
        `visibleTextLen=${visibleFinalTextForDecision.trim().length}`,
      );
    }

    // 2026-10-29（客户机 23265 现场）：模型在收尾里宣告「文件已保存至 X:\…\某文件.md」，
    // 而这一轮**一个写盘工具都没跑**（只 web_search / web_fetch）—— 引擎照旧报
    // isError=false，整轮当成正常收工，产物根本不存在。用户不追问就永远拿不到交付物：
    // 现场是 16:07:53 用户问「文件放哪里了，为啥没有」，模型下一条 thinking 才自认
    // 「I didn't actually write the file to disk」，16:09:01 补了一次 write 才真的落盘。
    //
    // 与上面那条承诺句分流**不同形态、同一后果**：那条是「说要做却没做」（将来时），
    // 这条是「说做完了其实没做」（完成态谎报）。所以判据另立
    // （coworkTurnRecovery 的 looksLikeUnbackedFileWriteClaim —— 不能复用承诺句判据，
    // 它的完成态排除表刻意含 `已保存`），但**复用同一条重驱链路与同一套预算**：
    // 重发的是 buildTurnRecoveryPrompt 包出来的「从中断处继续」，模型看到自己上一跳
    // 宣告过已保存、工具记录里却没有 write，会去补那次写盘（现场自愈正是这么发生的）。
    //
    // 与：文本命中 ∧ 本轮**零**具备写盘能力的工具调用。两个条件缺一不可 —— 只看文本
    // 会误伤「上一轮写的文件、这一轮复述路径」的正常收尾（那是最常见的形态）。
    if (
      !turn.stopRequested
      && looksLikeUnbackedFileWriteClaim(visibleFinalTextForDecision)
      && !this.hasTurnDiskWriteCapableToolCall(sessionId)
    ) {
      if (this.maybeAutoRetryTurn(sessionId, turn, { unbackedFileWriteClaim: true })) {
        return;
      }
      console.warn(
        '[OpenClawRuntime] a turn claimed a file was written but no disk-write tool ran in it; '
        + 'completing it as-is.',
        `sessionId=${sessionId}`,
        `runId=${payload.runId ?? turn.runId}`,
        `visibleTextLen=${visibleFinalTextForDecision.trim().length}`,
      );
    }

    this.deferChatFinalCompletion(sessionId, turn, payload.runId ?? turn.runId);
  }

  private async retryIncompletePlanModeResponse(
    sessionId: string,
    turn: ActiveTurn,
    rawFinalText: string,
  ): Promise<boolean> {
    if (!turn.planMode || turn.planModeRecoveryAttempted || isPlanModeResponseComplete(rawFinalText)) {
      return false;
    }

    turn.planModeRecoveryAttempted = true;
    const recoveryRunId = randomUUID();
    const previousRunId = turn.runId;
    const previousState = {
      currentText: turn.currentText,
      currentAssistantSegmentText: turn.currentAssistantSegmentText,
      currentContentText: turn.currentContentText,
      currentContentBlocks: [...turn.currentContentBlocks],
      sawNonTextContentBlocks: turn.sawNonTextContentBlocks,
      textStreamMode: turn.textStreamMode,
      agentAssistantTextLength: turn.agentAssistantTextLength,
      hasSeenAgentAssistantStream: turn.hasSeenAgentAssistantStream,
      currentThinkingText: turn.thinking.currentText,
    };
    const recoveryPrompt = [
      '[Plan Mode recovery instruction]',
      'Your previous visible response was incomplete and ended after a short preface.',
      'Do not call any tools and do not repeat environment exploration.',
      'Output the complete plan now in the same language as the original user request.',
      'Wrap it in <proposed_plan> and </proposed_plan>.',
      'Include Summary, Implementation Approach, Key Changes, Validation, and Assumptions or Questions.',
      'Use at least 8 concrete bullets or short paragraphs; do not output introductory text outside the tags.',
    ].join('\n');
    const session = this.store.getSession(sessionId);
    const runCwd = session?.cwd?.trim() ? path.resolve(session.cwd.trim()) : undefined;
    const chatSendParams = {
      sessionKey: turn.sessionKey,
      message: recoveryPrompt,
      deliver: false,
      idempotencyKey: recoveryRunId,
      toolsAllow: [] as string[],
      ...(!this.usesOpenClaw831ConfigSchema() && runCwd ? { cwd: runCwd } : {}),
    };

    turn.runId = recoveryRunId;
    turn.currentText = '';
    turn.currentAssistantSegmentText = '';
    turn.currentContentText = '';
    turn.currentContentBlocks = [];
    turn.sawNonTextContentBlocks = false;
    turn.textStreamMode = 'unknown';
    turn.agentAssistantTextLength = 0;
    turn.hasSeenAgentAssistantStream = false;
    turn.chatDeltaOverwriteSkipLogged = false;
    turn.thinking.currentText = '';
    turn.pendingRecoverableFollowup = true;
    turn.pendingOpenClawRetry = true;
    this.bindRunIdToTurn(sessionId, recoveryRunId);
    // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
    if (!this.isPrewarmTurnActive(turn)) {
      this.store.updateSession(sessionId, { status: 'running' });
      this.emitSessionStatus(sessionId, 'running');
    }
    console.warn(
      `[OpenClawRuntime] requested one plan mode recovery for incomplete output in session ${sessionId}.`,
    );

    try {
      assertOpenClawChatSendPayloadWithinLimit(sessionId, chatSendParams);
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (this.activeTurns.get(sessionId) !== turn || turn.stopRequested) {
        return true;
      }
      const sendResult = await this.requireGatewayClient().request<Record<string, unknown>>(
        'chat.send',
        chatSendParams,
        { timeoutMs: 90_000 },
      );
      const returnedRunId = typeof sendResult?.runId === 'string' ? sendResult.runId.trim() : '';
      if (returnedRunId) this.bindRunIdToTurn(sessionId, returnedRunId);
      return true;
    } catch (error) {
      this.sessionIdByRunId.delete(recoveryRunId);
      turn.knownRunIds.delete(recoveryRunId);
      turn.runId = previousRunId;
      turn.currentText = previousState.currentText;
      turn.currentAssistantSegmentText = previousState.currentAssistantSegmentText;
      turn.currentContentText = previousState.currentContentText;
      turn.currentContentBlocks = previousState.currentContentBlocks;
      turn.sawNonTextContentBlocks = previousState.sawNonTextContentBlocks;
      turn.textStreamMode = previousState.textStreamMode;
      turn.agentAssistantTextLength = previousState.agentAssistantTextLength;
      turn.hasSeenAgentAssistantStream = previousState.hasSeenAgentAssistantStream;
      turn.thinking.currentText = previousState.currentThinkingText;
      this.clearContextMaintenanceState(sessionId, turn, 'plan mode recovery request failed');
      console.warn(
        `[OpenClawRuntime] plan mode recovery request failed for session ${sessionId}; using the original response.`,
        error,
      );
      return false;
    }
  }

  private postponeChatFinalCompletion(sessionId: string, turn: ActiveTurn, reason: string): void {
    if (!turn.finalCompletionTimer) return;
    const runId = turn.finalCompletionRunId ?? turn.runId;
    const isSilentMaintenanceWait = turn.finalCompletionFlushOnLifecycleEnd === false;
    clearTimeout(turn.finalCompletionTimer);
    turn.finalCompletionTimer = undefined;
    turn.finalCompletionRunId = undefined;
    turn.finalCompletionKnownRunIds = undefined;
    turn.finalCompletionFlushOnLifecycleEnd = undefined;
    turn.finalCompletionAllowLateContinuation = undefined;
    // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
    if (!this.isPrewarmTurnActive(turn)) {
      this.store.updateSession(sessionId, { status: 'running' });
      this.emitSessionStatus(sessionId, 'running');
    }
    if (isSilentMaintenanceWait) {
      this.clearContextMaintenanceState(sessionId, turn, reason);
      console.debug(`[OpenClawRuntime] canceled silent maintenance completion because ${reason}.`);
      return;
    }
    this.clearContextMaintenanceState(sessionId, turn, reason);
    this.deferChatFinalCompletion(sessionId, turn, runId);
    console.debug(`[OpenClawRuntime] postponed deferred chat.final completion because ${reason}.`);
  }

  private cancelChatFinalCompletion(sessionId: string, turn: ActiveTurn, reason: string): void {
    if (!turn.finalCompletionTimer) return;
    clearTimeout(turn.finalCompletionTimer);
    turn.finalCompletionTimer = undefined;
    turn.finalCompletionRunId = undefined;
    turn.finalCompletionKnownRunIds = undefined;
    turn.finalCompletionFlushOnLifecycleEnd = undefined;
    turn.finalCompletionAllowLateContinuation = undefined;
    // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
    if (!this.isPrewarmTurnActive(turn)) {
      this.store.updateSession(sessionId, { status: 'running' });
      this.emitSessionStatus(sessionId, 'running');
    }
    this.clearContextMaintenanceState(sessionId, turn, reason);
    console.debug(`[OpenClawRuntime] canceled deferred chat.final completion because ${reason}.`);
  }

  private deferChatFinalCompletion(
    sessionId: string,
    turn: ActiveTurn,
    runId: string,
    options: { graceMs?: number; flushOnLifecycleEnd?: boolean; allowLateContinuation?: boolean } = {},
  ): void {
    if (turn.finalCompletionTimer) {
      clearTimeout(turn.finalCompletionTimer);
    }
    const graceMs = options.graceMs ?? OpenClawRuntimeAdapter.CHAT_FINAL_COMPLETION_GRACE_MS;
    const turnToken = turn.turnToken;
    turn.finalCompletionRunId = runId;
    // 2026-11-11 定时任务诊断（d53675a8）：武装时刻的 run 集合快照——兜底守卫
    // 用「快照之后新收编的 run」判定后续轮，避免重试/恢复流程武装前就绑定的
    // 历史 runId 被误当成后续轮、永久拦掉 thinking-only 提示。
    turn.finalCompletionKnownRunIds = new Set(turn.knownRunIds);
    turn.finalCompletionFlushOnLifecycleEnd = options.flushOnLifecycleEnd;
    turn.finalCompletionAllowLateContinuation = options.allowLateContinuation;
    turn.finalCompletionTimer = setTimeout(() => {
      const currentTurn = this.activeTurns.get(sessionId);
      if (!currentTurn || currentTurn.turnToken !== turnToken) return;
      void this.completeDeferredChatFinalNow(sessionId, currentTurn, runId);
    }, graceMs);
    console.debug('[OpenClawRuntime] deferred chat.final completion to allow retry or compaction follow-up.');
  }

  private async completeDeferredChatFinalNow(sessionId: string, turn: ActiveTurn, runId: string): Promise<void> {
    if (turn.finalCompletionTimer) {
      clearTimeout(turn.finalCompletionTimer);
      turn.finalCompletionTimer = undefined;
    }
    const currentPlanText = turn.currentAssistantSegmentText.trim() || turn.currentText.trim();
    if (turn.planMode && !isPlanModeResponseComplete(currentPlanText)) {
      await this.syncFinalAssistantWithHistory(sessionId, turn);
      if (this.activeTurns.get(sessionId) !== turn) {
        return;
      }
      console.debug(
        `[OpenClawRuntime] synchronized plan mode recovery from history before completing session ${sessionId}.`,
      );
    }
    if (turn.pendingThinkingOnlyHint && !turn.currentText.trim()) {
      await this.syncFinalAssistantWithHistory(sessionId, turn);
      if (this.activeTurns.get(sessionId) !== turn) {
        return;
      }
      if (!turn.currentText.trim()) {
        // 2026-11-11 定时任务诊断（d53675a8）兜底：分类点漏判（例如未来出现
        // 新的挂起类工具）时，也不允许在「子代理仍在跑 / announce 轮已收编」
        // 的窗口里插入误报提示。
        if (this.shouldDeferThinkingOnlyHintForSubagents(sessionId, turn, runId)) {
          return;
        }
        const hintMessage = this.store.addMessage(sessionId, {
          type: 'system',
          content: t('taskThinkingOnly'),
        });
        this.emit('message', sessionId, hintMessage);
        console.warn(`[OpenClawRuntime] thinking-only response detected after waiting for follow-up in session ${sessionId}.`);
      }
    }
    if (
      !turn.planMode
      && !turn.currentText.trim()
      && !turn.currentAssistantSegmentText.trim()
      && !this.hasTurnToolWork(sessionId, turn)
      && !turn.hasContextMaintenanceTool
      && !turn.hasContextCompactionEvent
      && !turn.pendingRecoverableFollowup
      && !turn.pendingOpenClawRetry
    ) {
      // The gateway can commit chat.history shortly after chat.final. Recheck
      // once at the end of the grace window before starting a fresh run.
      await this.syncFinalAssistantWithHistory(sessionId, turn, { requireActiveTurn: true });
      if (this.activeTurns.get(sessionId) !== turn || turn.stopRequested) return;

      const recoveredText = turn.currentAssistantSegmentText.trim() || turn.currentText.trim();
      if (
        !recoveredText
        && !this.hasTurnToolWork(sessionId, turn)
        && !turn.hasContextMaintenanceTool
        && !turn.hasContextCompactionEvent
        && !turn.pendingRecoverableFollowup
        && !turn.pendingOpenClawRetry
      ) {
        // 2026-10-14 统一自愈入口 3/4：终态无可见内容也算「这一轮没拿到结果」，
        // 走同一条重试预算（空响应按 D5 直接换模型）。**无感是硬要求** —— 只有
        // 预算用尽才落到 failPureEmptyResponse 那条诚实终态。
        if (this.maybeAutoRetryTurn(sessionId, turn, { emptyResponse: true })) return;
        this.failPureEmptyResponse(sessionId, turn);
        return;
      }
    }
    if (turn.finalCompletionAllowLateContinuation) {
      turn.allowRecentlyClosedRunRetryReopenOnCleanup = true;
    }
    turn.finalCompletionRunId = undefined;
    turn.finalCompletionKnownRunIds = undefined;
    turn.finalCompletionFlushOnLifecycleEnd = undefined;
    turn.finalCompletionAllowLateContinuation = undefined;
    this.clearContextMaintenanceState(sessionId, turn, 'deferred completion finished');
    // 同上：预热 ping 轮不改会话状态、不推完成事件。
    if (!turn.isPrewarmTurn) {
      this.store.updateSession(sessionId, { status: 'completed' });
      this.emit('complete', sessionId, runId);
    }
    this.cleanupSessionTurn(sessionId);
    this.resolveTurn(sessionId);
  }

  /**
   * 2026-11-11 定时任务诊断（d53675a8）：判定本轮是否经由 sessions_yield 有意
   * 挂起。引擎侧 yield 的语义是「结束本轮，等所有派生子任务 settle 后由
   * announce 轮唤醒」——yield 之后本轮不可能再执行工具，所以 turn 映射里存在
   * 一个结果为 status:"yielded" 的 sessions_yield 调用，即等价于「本轮以挂起收
   * 尾」。刻意不用「最后一个 tool_use 行」的位置判定：分类点之前跑的
   * syncFinalAssistantWithHistory 可能把更早的缺失工具行以新序号回填到尾部，
   * 位置判定会被遮蔽；按 toolCallId 查映射 + 按 id 找行则对序号洗牌免疫。
   * 任何异常按「非挂起」处理（回退原行为）。
   */
  private isYieldParkedTurn(sessionId: string, turn: ActiveTurn): boolean {
    try {
      // 评审加固：默认 30 行页窗口在长轮上会静默漏判（预同步的回填行可把 yield
      // 行挤出窗口 → 回落旧的误报行为）——这里显式取 500 行页；yield 行是本轮
      // 最后的工具调用、其后至多跟几行结果，500 行余量充分。
      const recentMessages = this.store.getSession(sessionId, 500)?.messages ?? [];
      for (const [toolCallId, messageId] of turn.toolUseMessageIdByToolCallId) {
        const toolUseMessage = recentMessages.find((message) => message.id === messageId);
        if (!toolUseMessage || toolUseMessage.type !== 'tool_use') continue;
        const metadata = (toolUseMessage.metadata ?? {}) as Record<string, unknown>;
        const toolName = typeof metadata.toolName === 'string' ? metadata.toolName : '';
        const isYieldTool = toolName.toLowerCase() === 'sessions_yield'
          || toolUseMessage.content === 'Using tool: sessions_yield';
        if (!isYieldTool) continue;
        let yieldResultText = turn.toolResultTextByToolCallId.get(toolCallId) ?? '';
        if (!yieldResultText.trim()) {
          for (let index = recentMessages.length - 1; index >= 0; index -= 1) {
            const message = recentMessages[index];
            if (!message || message.type !== 'tool_result') continue;
            const resultMetadata = (message.metadata ?? {}) as Record<string, unknown>;
            if (resultMetadata.toolUseId !== toolCallId) continue;
            yieldResultText = typeof message.content === 'string' ? message.content : '';
            break;
          }
        }
        if (/"status"\s*:\s*"yielded"/.test(yieldResultText)) {
          return true;
        }
      }
      return false;
    } catch (error) {
      console.warn(
        '[OpenClawRuntime] failed to classify a possible sessions_yield park; treating it as a regular empty final.',
        error,
      );
      return false;
    }
  }

  /**
   * 2026-11-11 定时任务诊断（d53675a8）兜底守卫：thinking-only 提示插入前确认
   * ① 没有已收编的后续引擎 run（announce 轮已附着本 turn，其 chat.final 才是
   *    完成的归属方——此时插提示会在恢复轮刚起步时误报，对应诊断里 37 秒的
   *    「子任务全部结束 → 首段可见文本」空窗）；
   * ② 没有仍在运行的派生子任务（挂起等待是正常的，重挂宽限窗口等 settle）。
   * 任何异常按「不延迟」处理（回退原行为）。
   */
  private shouldDeferThinkingOnlyHintForSubagents(
    sessionId: string,
    turn: ActiveTurn,
    armedRunId: string,
  ): boolean {
    if (!this.areSubagentAwareCompletionGuardsEnabled()) return false;
    try {
      // 快照存在时按「武装后新收编的 run」判定后续轮（immune to 武装前的历史
      // 绑定——重试/恢复链会在武装前绑过 runId）；快照缺失（直接调用路径）退
      // 回「非 turn.runId 且非武装 runId」的旧判定。
      const armedKnownRunIds = turn.finalCompletionKnownRunIds;
      const hasFollowUpRun = armedKnownRunIds
        ? Array.from(turn.knownRunIds).some((knownRunId) => !armedKnownRunIds.has(knownRunId))
        : Array.from(turn.knownRunIds).some(
          (knownRunId) => knownRunId !== turn.runId && knownRunId !== armedRunId,
        );
      if (hasFollowUpRun) {
        console.debug(
          '[OpenClawRuntime] skipped the thinking-only hint because a follow-up run owns the turn.',
          `sessionId=${sessionId}`,
        );
        return true;
      }
      const hasRunningChild = this.subagentTracker.listSubagentRuns(sessionId).some(
        (run) => run.status === 'running',
      );
      if (hasRunningChild) {
        // 评审加固：重挂透传原武装的 defer 选项（flushOnLifecycleEnd:false /
        // allowLateContinuation:true，waitForRecoverableOpenClawRetry 传入）——
        // 丢弃它们会让生命周期 End 在重挂窗口里提前冲刷完成、且诚实终态后
        // allowRecentlyClosedRunRetryReopenOnCleanup 不再置位。
        this.deferChatFinalCompletion(sessionId, turn, armedRunId, {
          graceMs: OpenClawRuntimeAdapter.SILENT_MAINTENANCE_FOLLOWUP_GRACE_MS,
          ...(turn.finalCompletionFlushOnLifecycleEnd !== undefined
            ? { flushOnLifecycleEnd: turn.finalCompletionFlushOnLifecycleEnd }
            : {}),
          ...(turn.finalCompletionAllowLateContinuation !== undefined
            ? { allowLateContinuation: turn.finalCompletionAllowLateContinuation }
            : {}),
        });
        console.debug(
          '[OpenClawRuntime] deferred the thinking-only hint while spawned subagent runs are still active.',
          `sessionId=${sessionId}`,
        );
        return true;
      }
    } catch (error) {
      console.warn(
        '[OpenClawRuntime] failed to inspect subagent runs before the thinking-only hint; falling back to the original behavior.',
        error,
      );
    }
    return false;
  }

  /**
   * 终态空响应的**诚实收尾** —— 只在重试预算用尽（或形态不可自愈）时才走到这里，
   * 由 maybeAutoRetryTurn（入口 3/4）负责把关。
   *
   * 2026-10-14 之前这里还有一层「同模型重试 1 次」（retryPureEmptyResponse +
   * EMPTY_RESPONSE_RETRY_LIMIT），已并入统一预算：空响应现在直接换模型（D5），
   * 预算耗尽再落这条终态。**落 error 是唯一一次让用户看见**。
   */
  private failPureEmptyResponse(sessionId: string, turn: ActiveTurn): void {
    const emptyResponseMessage = t('taskEmptyModelResponse');
    console.warn(
      '[OpenClawRuntime] terminal model response remained empty and cannot be retried.',
      `sessionId=${sessionId}`,
      `runId=${turn.runId}`,
      `retryAttempt=${turn.turnRetrySameModelAttempts ?? 0}`,
    );
    this.store.updateSession(sessionId, { status: 'error' });
    const errorMessage = this.store.addMessage(sessionId, {
      type: 'system',
      content: emptyResponseMessage,
      metadata: {
        error: emptyResponseMessage,
        reason: 'empty_model_response',
        retryAttempt: turn.turnRetrySameModelAttempts ?? 0,
      },
    });
    this.emit('message', sessionId, errorMessage);
    this.emit('error', sessionId, emptyResponseMessage);
    this.cleanupSessionTurn(sessionId);
    this.rejectTurn(sessionId, new Error(emptyResponseMessage));
  }

  private async recoverPlanModeAfterSafetyAbort(sessionId: string, turn: ActiveTurn): Promise<void> {
    if (this.activeTurns.get(sessionId) !== turn || turn.stopRequested) return;

    if (turn.planModeSafetyRecoveryTimer) {
      clearTimeout(turn.planModeSafetyRecoveryTimer);
      turn.planModeSafetyRecoveryTimer = undefined;
    }
    turn.planModeSafetyRecoveryPending = false;
    turn.planModeSafetyRecoveryAbortedRunId = undefined;
    const recoveryRunId = randomUUID();
    const session = this.store.getSession(sessionId);
    const runCwd = session?.cwd?.trim() ? path.resolve(session.cwd.trim()) : undefined;
    const chatSendParams = {
      sessionKey: turn.sessionKey,
      message: [
        '[Plan Mode safety recovery instruction]',
        'A mutating tool call was blocked and the previous run was stopped.',
        'Do not call any tools. Use only the read-only context already gathered in this conversation.',
        'Output the complete plan now in the same language as the original user request.',
        'Wrap it in <proposed_plan> and </proposed_plan>.',
        'Include Summary, Implementation Approach, Key Changes, Validation, and Assumptions or Questions.',
        'Use at least 8 concrete bullets or short paragraphs; do not output introductory text outside the tags.',
      ].join('\n'),
      deliver: false,
      idempotencyKey: recoveryRunId,
      toolsAllow: [] as string[],
      ...(!this.usesOpenClaw831ConfigSchema() && runCwd ? { cwd: runCwd } : {}),
    };

    turn.runId = recoveryRunId;
    turn.currentText = '';
    turn.currentAssistantSegmentText = '';
    turn.currentContentText = '';
    turn.currentContentBlocks = [];
    turn.sawNonTextContentBlocks = false;
    turn.textStreamMode = 'unknown';
    turn.agentAssistantTextLength = 0;
    turn.hasSeenAgentAssistantStream = false;
    turn.chatDeltaOverwriteSkipLogged = false;
    turn.thinking.currentText = '';
    turn.pendingRecoverableFollowup = true;
    turn.pendingOpenClawRetry = true;
    this.bindRunIdToTurn(sessionId, recoveryRunId);
    // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
    if (!this.isPrewarmTurnActive(turn)) {
      this.store.updateSession(sessionId, { status: 'running' });
      this.emitSessionStatus(sessionId, 'running');
    }

    try {
      assertOpenClawChatSendPayloadWithinLimit(sessionId, chatSendParams);
      const sendResult = await this.requireGatewayClient().request<Record<string, unknown>>(
        'chat.send',
        chatSendParams,
        { timeoutMs: 90_000 },
      );
      const returnedRunId = typeof sendResult?.runId === 'string' ? sendResult.runId.trim() : '';
      if (returnedRunId) this.bindRunIdToTurn(sessionId, returnedRunId);
      console.warn(
        `[OpenClawRuntime] resumed plan generation without tools after a safety abort in session ${sessionId}.`,
      );
    } catch (error) {
      this.sessionIdByRunId.delete(recoveryRunId);
      turn.knownRunIds.delete(recoveryRunId);
      console.error(
        `[OpenClawRuntime] failed to resume plan generation after a safety abort in session ${sessionId}:`,
        error,
      );
      // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
      if (!this.isPrewarmTurnActive(turn)) {
        this.store.updateSession(sessionId, { status: 'idle' });
        this.emit('complete', sessionId, recoveryRunId);
      }
      this.cleanupSessionTurn(sessionId);
      this.resolveTurn(sessionId);
    }
  }

  private schedulePlanModeSafetyRecovery(
    sessionId: string,
    turn: ActiveTurn,
    delayMs: number,
    reason: string,
  ): void {
    if (this.activeTurns.get(sessionId) !== turn || !turn.planModeSafetyRecoveryPending) return;
    if (turn.planModeSafetyRecoveryTimer) {
      clearTimeout(turn.planModeSafetyRecoveryTimer);
    }
    const turnToken = turn.turnToken;
    turn.planModeSafetyRecoveryTimer = setTimeout(() => {
      const currentTurn = this.activeTurns.get(sessionId);
      if (!currentTurn || currentTurn.turnToken !== turnToken || !currentTurn.planModeSafetyRecoveryPending) return;
      currentTurn.planModeSafetyRecoveryTimer = undefined;
      void this.recoverPlanModeAfterSafetyAbort(sessionId, currentTurn);
    }, delayMs);
    console.debug(
      `[OpenClawRuntime] scheduled plan mode safety recovery after ${delayMs}ms because ${reason} for session ${sessionId}.`,
    );
  }

  private handleChatAborted(sessionId: string, turn: ActiveTurn): void {
    if (turn.planMode && turn.planModeSafetyRecoveryPending) {
      console.warn(
        `[OpenClawRuntime] received the expected safety abort for plan mode session ${sessionId}.`,
      );
      this.schedulePlanModeSafetyRecovery(
        sessionId,
        turn,
        OpenClawRuntimeAdapter.PLAN_MODE_SAFETY_RECOVERY_AFTER_ABORT_FALLBACK_MS,
        'waiting for aborted run lifecycle end',
      );
      return;
    }
    const elapsedSec = ((Date.now() - turn.startedAtMs) / 1000).toFixed(1);
    // 预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）：ping 被 abort
    // 时既不能把会话标 idle，更不能冒出一条「任务超时」提示 —— 用户根本没发过
    // 东西，却在另一条对话里看到一句超时说明，比冒个绿点更吓人。
    if (!this.isPrewarmTurnActive(turn)) {
      this.store.updateSession(sessionId, { status: 'idle' });
    }
    if (!this.isPrewarmTurnActive(turn) && !turn.stopRequested && !this.manuallyStoppedSessions.has(sessionId)) {
      // The run was aborted without user request — most likely a timeout.
      // Add a visible hint so the user knows the task was interrupted.
      console.warn(
        `[AbortDiag] showing timeout hint to user`,
        `sessionId=${sessionId}`,
        `runId=${turn.runId}`,
        `elapsed=${elapsedSec}s`,
        `turnToken=${turn.turnToken}`,
      );
      const hintMessage = this.store.addMessage(sessionId, {
        type: 'assistant',
        content: t('taskTimedOut'),
        metadata: { isTimeout: true },
      });
      this.emit('message', sessionId, hintMessage);
      this.emit('complete', sessionId, turn.runId);
    }
    const abortedSessionKey = turn.sessionKey;
    this.cleanupSessionTurn(sessionId);
    this.resolveTurn(sessionId);
    // ping 轮同样不回灌 history（见上面那条注释）。
    if (!this.isPrewarmTurnActive(turn)) {
      void this.syncSessionHistoryFromGateway(sessionId, abortedSessionKey);
    }
  }

  /**
   * Fetch the last assistant message from chat.history to extract usage metadata
   * (inputTokens, outputTokens, contextPercent, model) and update the local message.
   */
  private async syncUsageMetadata(
    sessionId: string,
    sessionKey: string,
    assistantMessageId: string,
    retryAttempt = 0,
  ): Promise<void> {
    const client = this.gatewayClient;
    // 2026-11-12 客户机 TWT（孪生会话 d7529973）实锤：这段早退**在 try 之外**，
    // 于是 1130 加的 10s/30s/60s 退避一次都用不上。现场是 config-sync 的
    // `reason=server-models-restored` 硬重启把 gatewayClient 置 null 达 58 秒
    // （14:10:51.868 拆 → 14:11:50.454 重建），恰好盖住 chat.final 之后 2 秒
    // 那次唯一的补写时机：模型名整块丢失，且全程零日志。这里把「拿不到客户端」
    // 与非空判据一样送进退避队列，等客户端重建后再补。
    if (!client) {
      this.scheduleUsageSyncRetry({
        sessionId,
        sessionKey,
        assistantMessageId,
        retryAttempt,
        reason: 'gateway client unavailable',
        registerBackfill: true,
      });
      return;
    }

    try {
      const history = await client.request<{ messages?: unknown[] }>('chat.history', {
        sessionKey,
        limit: 10,
      }, { timeoutMs: 8_000 });

      if (!Array.isArray(history?.messages) || history.messages.length === 0) return;

      // Find the LAST assistant message (must be the most recent one).
      // Only use its usage if present — never fall back to an earlier message's usage,
      // which would cause metadata to appear on the wrong message.
      let usageMsg: Record<string, unknown> | null = null;
      for (let i = history.messages.length - 1; i >= 0; i--) {
        const msg = history.messages[i];
        if (isRecord(msg) && msg.role === 'assistant') {
          const text = extractGatewayMessageText(msg).trim();
          if (!text || shouldSuppressHeartbeatText('assistant', text)) {
            return;
          }
          if (isRecord(msg.usage)) {
            usageMsg = msg as Record<string, unknown>;
          }
          break;
        }
      }
      if (!usageMsg) return;

      const usage = usageMsg.usage as Record<string, unknown>;
      const inputTokens = (typeof usage.input === 'number' ? usage.input : undefined)
        ?? (typeof usage.inputTokens === 'number' ? usage.inputTokens : undefined);
      const outputTokens = (typeof usage.output === 'number' ? usage.output : undefined)
        ?? (typeof usage.outputTokens === 'number' ? usage.outputTokens : undefined);
      const cacheReadTokens = (typeof usage.cacheRead === 'number' ? usage.cacheRead : undefined)
        ?? (typeof usage.cacheReadTokens === 'number' ? usage.cacheReadTokens : undefined)
        ?? (typeof (usage as any).cache_read_input_tokens === 'number' ? (usage as any).cache_read_input_tokens : undefined);
      const model = typeof usageMsg.model === 'string' ? usageMsg.model : undefined;

      // Compute contextPercent: input / contextTokens (matches OpenClaw web UI)
      // Primary source: sessions.list contextTokens (authoritative, matches gateway resolution)
      // Fallback: local models.json contextWindow cache
      let contextPercent: number | undefined;
      if (typeof inputTokens === 'number' && inputTokens > 0) {
        let contextTokens = this.sessionContextTokensCache.get(sessionKey);
        if (!contextTokens) {
          contextTokens = await this.refreshSessionContextTokens(sessionKey);
        }
        if (!contextTokens) {
          contextTokens = this.getContextWindowForModel(model ?? '');
        }
        if (contextTokens && contextTokens > 0) {
          contextPercent = Math.min(Math.round((inputTokens / contextTokens) * 100), 100);
        }
      }

      // Extract agent name from sessionKey
      const agentName = extractAgentNameFromSessionKey(sessionKey);

      if (inputTokens == null && outputTokens == null && !model) return;

      const targetMessageId = this.resolveAssistantMessageIdForUsage(sessionId, assistantMessageId);
      if (!targetMessageId) return;

      // updateMessage replaces metadata wholesale, so this event has to carry
      // the model label itself or it wipes the one chat.final persisted
      // (2026-09-15). When the engine reports no model, fall back to the label
      // already on the message rather than dropping it.
      //
      // The reported model wins on purpose (2026-09-20): complexity routing can
      // swap the session onto a stronger model before the turn runs, so the meta
      // row must show the model that actually produced the answer, not the one
      // the user picked in the composer. Both writers therefore converge on
      // "actual model first, selected model as fallback" regardless of which
      // event lands first.
      const existingModel = this.store.getMessageMetadata?.(sessionId, targetMessageId)?.model;
      const resolvedModel = model ?? (typeof existingModel === 'string' ? existingModel : undefined);

      const usageMetadata: Record<string, unknown> = {
        isStreaming: false,
        isFinal: true,
        ...(inputTokens != null || outputTokens != null || cacheReadTokens != null ? {
          usage: {
            ...(inputTokens != null && { inputTokens }),
            ...(outputTokens != null && { outputTokens }),
            ...(cacheReadTokens != null && { cacheReadTokens }),
          },
        } : {}),
        ...(contextPercent != null && { contextPercent }),
        ...(resolvedModel && { model: resolvedModel }),
        ...(agentName && { agentName }),
      };

      this.logAssistantModelLabel(
        'usage-event',
        sessionId,
        targetMessageId,
        typeof existingModel === 'string' ? existingModel : undefined,
        resolvedModel,
        `engineReported=${model ?? 'none'}`,
      );
      this.store.updateMessage(sessionId, targetMessageId, {
        metadata: usageMetadata as CoworkMessageMetadata,
      });
      // 补上了就撤掉待补偿登记，避免 onHelloOk 重复跑一遍。
      this.pendingUsageSyncBackfill.delete(`${sessionId}:${targetMessageId}`);

      console.debug('[OpenClawRuntime] syncUsageMetadata success:', sessionId, resolvedModel ?? 'unknown-model', `in=${inputTokens ?? '-'} out=${outputTokens ?? '-'} ctx=${contextPercent ?? '-'}% cacheRead=${cacheReadTokens ?? '-'} agent=${agentName ?? '-'}`);

      // Notify renderer to re-render the message with usage data
      const session = this.store.getSession(sessionId);
      if (session) {
        const msg = session.messages.find(m => m.id === targetMessageId);
        if (msg) {
          this.emit('messageUpdate', sessionId, targetMessageId, msg.content, usageMetadata);
        }
      }
    } catch (error) {
      // 退避重试（2026-11-09 客户机 TWT 会话 9d7b7f9e 实锤）：chat.history 单次
      // 超时就永久放弃，恰逢 gateway 高负载降级窗（8s 超时 + sessions.list 同时
      // degraded），本轮唯一能落模型名的路径就此断流——孪生 agent 的 turn.model
      // 本来就是空的，结果消息底部「模型名」整块消失。10s/30s/60s 三次退避覆盖
      // 常见的抖动窗；会话/消息可能已被清理，重试内部各处都有判空，天然幂等。
      this.scheduleUsageSyncRetry({
        sessionId,
        sessionKey,
        assistantMessageId,
        retryAttempt,
        reason: 'chat.history request failed',
        detail: error,
      });
    }
  }

  /**
   * 把一次「没拿到模型名」的同步失败排进退避队列。
   *
   * 两条触发路径共用（2026-11-12 客户机 TWT 会话 d7529973 定案）：
   *   - `gatewayClient` 为 null——config-sync 硬重启的空窗，本次 58 秒；
   *   - `chat.history` 请求抛错——gateway 高负载降级窗。
   * 两者对「补模型名」的后果完全一样：这一轮唯一的数据来源断流。此前只有后者
   * 进重试，前者在 try 之外静默 return，模型名就此永久丢失。
   */
  private scheduleUsageSyncRetry(options: {
    sessionId: string;
    sessionKey: string;
    assistantMessageId: string;
    retryAttempt: number;
    reason: string;
    /** 客户端为空时登记「重建后补偿」，见 pendingUsageSyncBackfill。 */
    registerBackfill?: boolean;
    detail?: unknown;
  }): void {
    const { sessionId, sessionKey, assistantMessageId, retryAttempt, reason, detail } = options;
    const delays = OpenClawRuntimeAdapter.USAGE_SYNC_RETRY_DELAYS_MS;
    if (retryAttempt >= delays.length) {
      console.debug(
        '[OpenClawRuntime] syncUsageMetadata gave up after retries:',
        `sessionId=${sessionId}`,
        `attempts=${retryAttempt}`,
        `reason=${reason}`,
        detail,
      );
      return;
    }
    const delayMs = delays[retryAttempt];
    // 客户端为空时登记补偿：退避重试可能全部落在重启空窗里，客户端重建
    // （onHelloOk）才是确定能补上的时机。两条路并存，谁先成谁落库。
    if (options.registerBackfill) {
      this.pendingUsageSyncBackfill.set(`${sessionId}:${assistantMessageId}`, {
        sessionId,
        sessionKey,
        assistantMessageId,
      });
    }
    console.debug(
      '[OpenClawRuntime] syncUsageMetadata failed, will retry:',
      `sessionId=${sessionId}`,
      `attempt=${retryAttempt + 1}/${delays.length}`,
      `delayMs=${delayMs}`,
      `reason=${reason}`,
      detail,
    );
    setTimeout(() => {
      void this.syncUsageMetadata(sessionId, sessionKey, assistantMessageId, retryAttempt + 1);
    }, delayMs);
  }

  /**
   * 客户端重建后，把重启空窗里没补上模型名的消息一次性补回。
   *
   * 与退避重试是两条并行的路：退避掐时间（10s/30s/60s 累计 100s），这条认信号
   * （onHelloOk）。重启短于 100s 时两条都可能先到，所以：
   *   - 写入前先看消息 metadata 是否已有 model，有就当作已完成、直接销账；
   *   - key 是 `sessionId:messageId`，重复登记天然去重；
   *   - `syncUsageMetadata` 成功后会自己删除对应登记项。
   * 三者叠加后这里可以无条件重入，不会写出重复或错误的标签。
   *
   * 单条失败不影响其余条目：整个循环放在 try 里，异常只记日志。
   */
  private async backfillPendingUsageSyncs(): Promise<void> {
    if (this.pendingUsageSyncBackfill.size === 0) return;
    const pending = Array.from(this.pendingUsageSyncBackfill.values());
    this.pendingUsageSyncBackfill.clear();
    console.log(
      `[OpenClawRuntime] gateway client ready — backfilling model labels for ${pending.length} message(s)`,
    );
    for (const entry of pending) {
      try {
        const metadata = this.store.getMessageMetadata?.(entry.sessionId, entry.assistantMessageId);
        const existingModel = typeof metadata?.model === 'string' ? metadata.model.trim() : '';
        if (existingModel) continue; // 退避那条路已经补上了
        await this.syncUsageMetadata(entry.sessionId, entry.sessionKey, entry.assistantMessageId);
      } catch (error) {
        console.warn(
          '[OpenClawRuntime] model label backfill failed after gateway reconnect:',
          `sessionId=${entry.sessionId}`,
          `messageId=${entry.assistantMessageId}`,
          error,
        );
      }
    }
  }

  private async logPromptMetrics(
    sessionKey: string,
    runId: string,
  ): Promise<void> {
    let stateDir = '';
    try {
      stateDir = this.engineManager.getStateDir();
    } catch {
      return;
    }
    const agentId = extractAgentIdFromKey(sessionKey) ?? 'main';
    if (!stateDir || !/^[a-zA-Z0-9_-]+$/.test(agentId)) return;

    const legacySessionStorePath = path.join(
      stateDir,
      'agents',
      agentId,
      'sessions',
      'sessions.json',
    );

    try {
      let entry: Record<string, unknown> | null = null;
      try {
        const store = JSON.parse(
          await fs.promises.readFile(legacySessionStorePath, 'utf8'),
        ) as unknown;
        if (isRecord(store) && isRecord(store[sessionKey])) {
          entry = store[sessionKey];
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
      }

      if (!entry) {
        const agentDbPath = path.join(
          stateDir,
          'agents',
          agentId,
          'agent',
          'openclaw-agent.sqlite',
        );
        let db: Database.Database | null = null;
        try {
          db = new Database(agentDbPath, { readonly: true, fileMustExist: true });
          const row = db.prepare(
            'SELECT entry_json FROM session_nodes WHERE session_key = ? LIMIT 1',
          ).get(sessionKey) as { entry_json?: unknown } | undefined;
          if (typeof row?.entry_json === 'string') {
            const parsed = JSON.parse(row.entry_json) as unknown;
            if (isRecord(parsed)) entry = parsed;
          }
        } finally {
          db?.close();
        }
      }

      if (!entry) return;
      const report = isRecord(entry.systemPromptReport) ? entry.systemPromptReport : null;
      const systemPrompt = report && isRecord(report.systemPrompt) ? report.systemPrompt : null;
      const skills = report && isRecord(report.skills) ? report.skills : null;
      const tools = report && isRecord(report.tools) ? report.tools : null;
      const currentTurn = report && isRecord(report.currentTurn) ? report.currentTurn : null;
      const contextBudget = isRecord(entry.contextBudgetStatus) ? entry.contextBudgetStatus : null;

      const systemPromptChars = systemPrompt?.chars;
      const projectContextChars = systemPrompt?.projectContextChars;
      const skillsPromptChars = skills?.promptChars;
      const toolsSchemaChars = tools?.schemaChars;
      const promptChars = currentTurn?.promptChars;
      const estimatedPromptTokens = contextBudget?.estimatedPromptTokens;
      if (
        ![systemPromptChars, projectContextChars, skillsPromptChars, toolsSchemaChars, promptChars]
          .some(value => typeof value === 'number')
        && typeof estimatedPromptTokens !== 'number'
      ) {
        return;
      }

      console.log('[PromptMetrics]', {
        sessionKey,
        runId,
        systemPromptChars: typeof systemPromptChars === 'number' ? systemPromptChars : null,
        projectContextChars: typeof projectContextChars === 'number' ? projectContextChars : null,
        'skills.promptChars': typeof skillsPromptChars === 'number' ? skillsPromptChars : null,
        'tools.schemaChars': typeof toolsSchemaChars === 'number' ? toolsSchemaChars : null,
        promptChars: typeof promptChars === 'number' ? promptChars : null,
        estimatedPromptTokens:
          typeof estimatedPromptTokens === 'number' ? estimatedPromptTokens : null,
        promptCharsScope: 'current-turn',
        estimatedPromptTokensSource: 'openclaw-pre-prompt-estimate',
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        console.debug('[PromptMetrics] unable to read OpenClaw session metrics:', error);
      }
    }
  }

  private async applyUsageMetadataFromFinal(
    sessionId: string,
    sessionKey: string,
    assistantMessageId: string,
    inputTokens: number | undefined,
    outputTokens: number | undefined,
    model: string | undefined,
    totalTokens?: number | undefined,
    cacheReadTokens?: number | undefined,
  ): Promise<void> {
    let contextPercent: number | undefined;
    if (typeof inputTokens === 'number' && inputTokens > 0) {
      let contextTokens = this.sessionContextTokensCache.get(sessionKey);
      if (!contextTokens) {
        contextTokens = await this.refreshSessionContextTokens(sessionKey);
      }
      if (!contextTokens) {
        contextTokens = this.getContextWindowForModel(model ?? '');
      }
      if (contextTokens && contextTokens > 0) {
        contextPercent = Math.min(Math.round((inputTokens / contextTokens) * 100), 100);
      }
    }

    const agentName = extractAgentNameFromSessionKey(sessionKey);

    const targetMessageId = this.resolveAssistantMessageIdForUsage(sessionId, assistantMessageId);
    if (!targetMessageId) return;

    // The reported model wins, but a payload that omits it must not erase the
    // label already on the message: this write replaces metadata wholesale.
    const existingModel = this.store.getMessageMetadata?.(sessionId, targetMessageId)?.model;
    const resolvedModel = model ?? (typeof existingModel === 'string' ? existingModel : undefined);

    const usageMetadata: Record<string, unknown> = {
      isStreaming: false,
      isFinal: true,
      ...(inputTokens != null || outputTokens != null || cacheReadTokens != null ? {
        usage: {
          ...(inputTokens != null && { inputTokens }),
          ...(outputTokens != null && { outputTokens }),
          ...(cacheReadTokens != null && { cacheReadTokens }),
        },
      } : {}),
      ...(contextPercent != null && { contextPercent }),
      ...(resolvedModel && { model: resolvedModel }),
      ...(agentName && { agentName }),
    };

    this.logAssistantModelLabel(
      'usage-from-final',
      sessionId,
      targetMessageId,
      typeof existingModel === 'string' ? existingModel : undefined,
      resolvedModel,
      `payloadModel=${model ?? 'none'}`,
    );
    this.store.updateMessage(sessionId, targetMessageId, {
      metadata: usageMetadata as CoworkMessageMetadata,
    });

    console.debug('[OpenClawRuntime] applyUsageMetadataFromFinal:', sessionId, model ?? 'unknown-model', `in=${inputTokens ?? '-'} out=${outputTokens ?? '-'} ctx=${contextPercent ?? '-'}% cacheRead=${cacheReadTokens ?? '-'} agent=${agentName ?? '-'}`);

    const session = this.store.getSession(sessionId);
    if (session) {
      const msg = session.messages.find(m => m.id === targetMessageId);
      if (msg) {
        this.emit('messageUpdate', sessionId, targetMessageId, msg.content, usageMetadata);
      }
    }
  }

  /**
   * OpenClaw's reply resolver can flush an earlier tool-failure notice as a late
   * `state=error` chat event after the run already finished successfully — the
   * successful chat.final is persisted and only its deferred completion is
   * pending. Surfacing that stale notice would flip a successful turn into a
   * session error, so complete the deferred final instead.
   *
   * Exception: OpenClaw's surface_error failover (e.g. LLM idle timeout after a
   * partial reply) ends the lifecycle with isError=false and delivers the real
   * failure through this same late chat-error path, so it never reaches
   * terminatedRunIds. Those provider-runtime failures must surface — swallowing
   * them makes a dead run look completed.
   */
  private completeDeferredFinalOnStaleChatError(
    sessionId: string,
    turn: ActiveTurn,
    payload: ChatEventPayload,
  ): boolean {
    if (!turn.finalCompletionTimer) return false;
    // Silent maintenance/retry waits intentionally outlive their run; a
    // follow-up error there is a real outcome, not a stale flush.
    if (turn.finalCompletionFlushOnLifecycleEnd === false) return false;
    const errorRunId = typeof payload.runId === 'string' ? payload.runId.trim() : '';
    if (errorRunId && !turn.knownRunIds.has(errorRunId)) return false;
    for (const knownRunId of turn.knownRunIds) {
      if (this.terminatedRunIds.has(knownRunId)) return false;
    }
    const staleErrorText = payload.errorMessage?.trim()
      || extractGatewayMessageText(payload.message).trim();
    if (this.isProviderRuntimeFailureChatError(payload, staleErrorText)) {
      console.warn(
        '[OpenClawRuntime] surfacing a provider runtime failure that arrived as a late chat error despite a pending deferred final.',
        `Session ${sessionId}.`,
        `Run ${errorRunId || turn.finalCompletionRunId || turn.runId}.`,
        `Error ${staleErrorText.slice(0, 200) || 'unknown'}.`,
      );
      return false;
    }
    console.warn(
      '[OpenClawRuntime] ignored a stale chat error after a successful final; completing the deferred final instead.',
      `Session ${sessionId}.`,
      `Run ${errorRunId || turn.finalCompletionRunId || turn.runId}.`,
      `Error ${staleErrorText.slice(0, 200) || 'unknown'}.`,
    );
    void this.completeDeferredChatFinalNow(
      sessionId,
      turn,
      turn.finalCompletionRunId ?? turn.runId,
    );
    return true;
  }

  /**
   * True when a late chat error carries evidence of a real provider/LLM runtime
   * failure rather than a stale tool-failure notice. The lifecycle-error
   * forwarding path attaches structured observation fields; the webchat reply
   * path (broadcastChatError) sends text only, so also match the model-timeout
   * wording OpenClaw uses for surfaced LLM failures. Tool-failure notices carry
   * neither: broader text classes such as network errors ("request timed out")
   * overlap with tool error output and must stay swallowed here.
   */
  private isProviderRuntimeFailureChatError(payload: ChatEventPayload, errorText: string): boolean {
    const metadata = normalizeOpenClawSafeRuntimeErrorMetadata(payload);
    if (
      metadata?.providerRuntimeFailureKind
      || metadata?.failoverReason
      || metadata?.httpCode
      || metadata?.providerErrorType
    ) {
      return true;
    }
    if (!errorText) return false;
    return classifyErrorKey(errorText) === CoworkErrorI18nKey.ModelResponseTimeout;
  }

  /**
   * 会话终态失败的**统一自愈入口**。
   *
   * 口径演进（改动前先读完，别照旧注释改回去）：
   *   - 2026-09-22：模型自动切换只属于 auto 模式（手选态不换模型）。
   *   - 2026-10-14：加预算状态机（同一模型先重试 3 次带退避，用尽再换候选），
   *     并把手选态扩到「连重试也一并退出，报错原样展示」。
   *   - 2026-10-20：手选态改为「同模型重试 3 次照走、用尽即报错」。用户原话
   *     「非 auto 的时候，报错。改下，3 次自动重试，超过了还是显示异常」。
   *     2026-09-22 那条核心（**手选态绝不换模型**）不变，仍由 switchAllowed 关掉。
   *   - **2026-11-10（当前口径）：auto 态任何报错形态（含 timeout）用尽后一律换候选**。
   *     用户原话「auto 模式，只要是报错：重试 3 次，+ 自动换其他下发的模型」。
   *     旧纪律「timeout 不换模型」被 2026-11-09 现场推翻（无可用渠道 503 被引擎
   *     归成 timeout，deepseek-v4-flash 渠道下线 12 连挂，auto 3 次重试后
   *     switch-not-allowed 放弃，路由链形同虚设）。改点就一处：switchAllowed
   *     不再对 timeout 传 false（isEngineWatchdogOwnedTimeout 已删）。
   *
   * 这条链路把原先分开的两层合并成一条带预算的状态机，并把顺序**倒过来**：
   * 先在本模型重试（3 次，带退避），用尽再换下一个候选。旧形态是 failover
   * 一击即换、同模型重试垫底（auto 会话几乎轮不到那条限流等待逻辑）。判据、
   * 预算与归属纪律全部收在 coworkTurnRecovery.ts 的文件头，本方法只管接线与护栏。
   *
   * 入口四处，语义一致（chat.final+stoppedByError / chat.error / lifecycle error
   * fallback / 终态空响应）—— 四处护栏相同，差别只在传进来的错误形态（空响应那条
   * 没有 errorMessage，走 `emptyResponse: true`）。
   *
   * **用户无感知是硬要求**：这条路不落 error、不写 system 消息、不发
   * emit('error')，界面停在既有「正在思考」状态上。只有预算用尽（或形态明确不可
   * 自愈）才返回 false，让调用方走原来的诚实终态 —— 那次是唯一一次让用户看见。
   *
   * 返回 true = 已接管（重发已发起或已排队），调用方必须立刻 return。
   */
  private maybeAutoRetryTurn(
    sessionId: string,
    turn: ActiveTurn,
    input: {
      errorMessage?: string | null;
      stopReason?: string | null;
      emptyResponse?: boolean;
      /**
       * 承诺句收尾（2026-10-22 线上）：本轮有工具工作，模型却以「让我…／先…」这类
       * 将来时承诺结束、同轮零 tool call。引擎报 isError=false，所以既没有错误文本、
       * stopReason 也不是 error —— 不传这一位，分类会把它判成「形态未知」而不重试。
       * 判据与取窄的理由见 coworkTurnRecovery 的 looksLikeDeferredExecutionPromise。
       */
      stalledWithoutToolCall?: boolean;
      /**
       * 谎称已落盘（2026-10-29 客户机 23265 现场）：本轮正文宣告「文件已保存至 X」，
       * 而这一轮**没有任何具备写盘能力的工具调用** —— 产物实际上并不存在。
       *
       * 与 `stalledWithoutToolCall` 是同族不同形态：那条是「说要做却没做」（将来时），
       * 这条是「说做完了其实没做」（完成态谎报）。引擎两种都报 isError=false，
       * 所以同样只能由客户端自己判定（判据见 coworkTurnRecovery 的
       * looksLikeUnbackedFileWriteClaim，与调用点的
       * hasTurnDiskWriteCapableToolCall 配成与）。
       */
      unbackedFileWriteClaim?: boolean;
      /**
       * 输出长度上限截断（2026-11-03 客户机 95223 现场，用户口径「哪怕是继续也是
       * 咱自己重试」）：stopReason=length 且本轮有实质部分输出。判据、限定与
       * noSpace 排除的理由见 coworkTurnRecovery 的 TurnRetryEligibilityInput 同名字段。
       */
      outputLengthTruncated?: boolean;
      /** chat 载荷里的结构化失败字段（failoverReason / 403 / failureKind / stopReason）
       *  —— 归类优先看它。用本文件的 OpenClawSafeRuntimeErrorMetadata：它比
       *  coworkAutoFailover 的结构子集多带 stopReason，调用点直接传归一化结果即可。 */
      errorMetadata?: OpenClawSafeRuntimeErrorMetadata | null;
      /**
       * 同参数工具调用死循环（2026-11-11 线上客户端反馈）。
       *
       * 与上面几位同族但**方向相反**：那几位是「引擎报成功、这一轮没拿到结果」，
       * 这条是「引擎每次调用都成功，但这一轮在原地打转」—— 所以同样拿不到任何
       * 错误文本（没有 errorMessage、stopReason 也不是 error），不传这一位，
       * 分类层会判「形态未知」而交出终态。
       *
       * 为什么必须走重发而不是直接停（用户原话「这块调用 20 次停了，重试然后
       * 使用大模型进行判断，加个条件呗」）：模型**看不见**自己刚刚用一模一样的
       * 参数发过一次（它每轮都以为自己是在第一次做这件事）。停轮只是把这件事写给
       * 用户看，模型那一侧什么都没得到；重发时 `buildTurnRecoveryPrompt` 会把
       * 「工具 X 被相同参数调用了 N 次」这条可验证的事实带进上下文，那是模型唯一
       * 的信息来源，也是它换一条路的唯一机会。
       *
       * 传的是**取证**而不是布尔：重发判词必须点名是哪把工具、重复了几次。
       */
      identicalToolCallLoop?: { toolName: string; repeats: number };
    },
  ): boolean {
    /**
     * 自愈链每个「不动手」的出口都必须留痕（2026-10-20 客户机复盘新增）。
     *
     * 那次的现场：用户手选 glm-5.3 的会话，长任务思考到 28693 字时连接被中间层
     * 清掉（proxy 记 `upstream SSE outcome=transport_error terminal=none
     * downstreamClosedAfterMs=none`），客户端报「模型这一轮没有生成回复（思考
     * 已完成，但没有输出内容）」。**整份日志里一条 `CoworkTurnRetry` 都没有** ——
     * 它其实是在 `isSessionModelUserPicked` 那道护栏上静默返回的。定位时只能靠
     * 「日志里没有 X」反推，绕了整整好几轮。
     *
     * 下面统一成 `not auto-retrying (reason=…)`，与 plan.action='give-up' 那条
     * 同款前缀 —— 一次 grep 就能拿全「为什么没自愈」的全部决策点。
     */
    const notRetrying = (reason: string, detail?: string): false => {
      console.warn(
        `[CoworkTurnRetry] session=${sessionId} not auto-retrying (reason=${reason})`
        + `${detail ? `; ${detail}` : ''}; surfacing the terminal state.`,
      );
      return false;
    };

    // 同一次失败的第二条终态出口（字段注释里有实测经过）：第一遍已经把自愈排定，
    // 这里原样接管 —— 返回 true 让调用点别再走终态，且**不再扣预算、不再排定时器**。
    if (turn.turnRecoveryInFlight) return true;

    // 两个既有回退开关各管一半：COWORK_TURN_RECOVERY=0 关「同模型重试」，
    // COWORK_AUTO_FAILOVER=0 关「换模型」。
    const retryEnabled = isTurnRecoveryEnabled();
    const switchEnabled = isAutoFailoverEnabled() && isEngineRouteTierEnabled();
    if (!retryEnabled && !switchEnabled) {
      return notRetrying(
        'recovery-and-failover-disabled',
        'COWORK_TURN_RECOVERY and COWORK_AUTO_FAILOVER are both off',
      );
    }

    // ── 护栏（一条都不能少；出处见 coworkAutoFailover.ts 文件头的《必读》）──
    if (turn.isPrewarmTurn) return notRetrying('prewarm-turn');
    if (this.stoppedSessions.has(sessionId) || this.manuallyStoppedSessions.has(sessionId)) {
      return notRetrying(
        'user-stopped',
        this.manuallyStoppedSessions.has(sessionId) ? 'stopped by user' : 'session stopped',
      );
    }
    // 媒体轮：一个字都不动（2026-10-10 纪律，本次未改）—— 重发这一轮等于把生图 /
    // 生视频再跑一遍，会重复生成、重复扣费，与「模型输出被中断」这条自愈的语义无关。
    if (turn.mediaGenerationTurn) {
      return notRetrying(
        'media-generation-turn',
        're-driving a media turn would regenerate and re-bill the asset',
      );
    }
    const session = this.store.getSession(sessionId);
    if (!session) return notRetrying('session-missing');

    // 内容安全审核拒绝：**重试必然被同样拦下，一次都不值得发**（2026-10-21 上线）。
    //
    // 线上现场（deptId 187 / glm-5.3，10-21 09:57 起）：输入侧先被 400
    // DataInspectionFailed 拒了一次，随后 6 次全部被输出侧 content_filter 拦下，
    // 客户端每次在 1~4s 后原样重发 —— 十分钟里白烧 6 次请求和一个完整的会话预算
    // （日志实测 input tokens 从 207k 一路涨到 270k，因为每次失败留下的拒答文本
    // 又进了下一轮上下文），而用户最后拿到的还是那句「可以点重试再发一次」。
    //
    // 审核是**确定性**的：同一份上下文重发多少次都过不去，唯一能改的是内容本身。
    // 所以这里不落「同模型重试」，也不落「换模型」—— 换模型同样会把这份上下文
    // 再送一遍审核，而「换模型必解」那档（switch-now）的语义是「模型被拿走 /
    // 下游结构性失败」，与本形态无关。
    //
    // 判据走 proxy 的取证（引擎把上游判词降级成了通用的 `LLM request failed.`，
    // 推导见 openclawTokenProxy 里 recordContentFilterEvidenceIfAny 的注释），
    // 且只认「引擎降级模板 + 新鲜证据」，避免误伤无关失败 —— 见
    // resolveContentInspectionEvidence 的注释。
    const inspectionEvidence = this.resolveContentInspectionEvidence(input);
    if (inspectionEvidence) {
      return notRetrying(
        'content-inspection',
        `the provider blocked this request on content safety (evidence="${inspectionEvidence}"); `
        + 're-sending the same content hits the same block',
      );
    }

    // 上游把这个模型的 endpoint 关掉了（2026-11-05 客户机诊断包 058d3126，
    // 定时任务「菜品学习」15:00/15:15/15:30 三轮）。判据、窗口与三重收窄见
    // resolveEndpointClosedEvidence 的注释；结论只有一个 —— 这个模型的这条路
    // 对**这一轮**是关死的，同模型重试与「再试一次」全都白烧，换模型才是解。
    // 所以它归 classifyTurnRetryFailure 的 switch-now（直接换、零重试），
    // 与 model not allowed / 已下架同档。
    const endpointClosedEvidence = this.resolveEndpointClosedEvidence(input);

    /**
     * 手选态（非 auto）：**只关掉「换模型」那一半，同模型重试照走**
     * （2026-10-20 用户改判，推翻 2026-10-14 的「一个字都不动」）。
     *
     * 旧规则要求手选态连重试也退出，理由是「用户选了啥就展示啥」。但线上那次
     * （客户机手选 glm-5.3、思考到 28693 字时连接被中间层清掉）暴露了这条的代价：
     * 一次纯粹的传输抖动就能把整轮长任务打死，用户只能自己再打一遍「继续」——
     * 而「继续」恰恰是有效的（同会话实测，打完之后一次产出 32542 字符）。
     *
     * 可以放开的依据有两条，缺一不可：
     *   1) 引擎侧 replaySafe=no 那道闸门本就拦着「重放已执行过工具的轮次」；
     *   2) 这条链路重发的不是原始 prompt，而是 buildTurnRecoveryPrompt 包出来的
     *      「已完成的部分不要重复，从中断处继续」—— 语义是**继续**，不是重放。
     * 两条合起来，「重试会重复执行工具」的顾虑不成立。
     *
     * **不变的仍是 2026-09-22 那条核心纪律：手选态绝不换模型**（由下面的
     * switchAllowed 关掉）。3 次同模型重试用尽即落 give-up(switch-not-allowed)，
     * 把引擎原始报错如实交出去，改不改模型由用户自己定。
     *
     * 手选两把刀必须双判：`turn.manualModelSelection` 是渲染层按会话判出的模式，
     * `isSessionModelUserPicked` 是数据层判据 —— 陈旧的 override（系统自己写的、
     * 短 id 又与 agent 默认不等）会被后者误判成手选，两把都留着才不漏。
     */
    const userPickedModel = turn.manualModelSelection || this.isSessionModelUserPicked(session);
    if (userPickedModel) {
      // 这里的 detail 是 2026-10-20 那次定位的命门：判据是
      // `modelOverride !== agentDefault`，光看「手选」两个字分不清是用户真手选
      // 还是系统写的陈旧 override。把两个值都打出来，一眼就能定性 —— 日志里出现
      // `stored=manual` / `user-requested session patch` 佐证的就是真手选。
      //
      // ⚠️ 注意这是 info 不是 notRetrying：手选态**仍会自愈**（同模型重试），
      // 只是不换模型。别把它读成「没动手」。
      console.info(
        `[CoworkTurnRetry] session=${sessionId} hand-picked model: same-model retry allowed, `
        + `model switching suppressed (manualModelSelection=${turn.manualModelSelection === true}, `
        + `modelOverride=${session.modelOverride ?? '(empty)'}, `
        + `agentDefault=${this.resolveAgentDefaultModelRef(session) ?? '(unresolved)'})`,
      );
    }
    const resendPayload = turn.autoFailover;
    if (!resendPayload) {
      // ⚠️ 这条出口原先**完全静默**，是 2026-10-15「定时任务失败了为什么没有自动
      // 重试」排查里最耗时的一环：日志里既没有 `model retry N/3`、也没有
      // `not auto-retrying (reason=…)`，看起来像整条自愈链失效，实际是它在更早的
      // 护栏上就返回了。
      //
      // resendPayload 只在 runTurn 里装配（客户端**自己发消息**的那种轮次）；引擎
      // 主动发起的 run（cron 定时任务、IM 渠道轮，走 ensureActiveTurn）没有它 ——
      // 客户端不知道这一轮的 prompt，也就无从「重发」。判据看 sessionKey：cron run
      // 是 `agent:main:cron:<jobId>:run:<runId>`。
      //
      // 这不代表这类失败没有兜底：定时任务那半边由 CronJobService 的失败钩子负责
      //（见其 logAutoRetryDecision 的汇总日志，那里能直接看到谁接手了）。
      console.warn(
        '[CoworkTurnRetry] no auto-retry for this turn: it was started by the engine '
        + `(no re-send payload), session=${sessionId}, sessionKey=${turn.sessionKey}. `
        + 'Cron/IM runs are retried by CronJobService hooks instead.',
      );
      return false;
    }

    // ── 断网闸门（2026-10-28，诊断包 b2b0956d 断网测试现场）────────────────
    //
    // 现场：整机断网后，失败文本是
    // `HTTP 503: Token proxy upstream error: ERR_NAME_NOT_RESOLVED`，
    // 自愈链当成瞬时抖动处理 —— 同模型 1s/2s/4s 重试 3 次、换一个模型又 2 次，
    // **6 步会话预算在 7 秒内烧光**，最后 give-up reason=total-budget。网卡回来
    // 之前这条路根本不通，重试与换模型走的是同一条死路；而 `totalStepsUsed` 是
    // 会话级累计、成功不清零的，用户接回网再发一条，一上来就是「预算用尽」，
    // 一次都不再试。
    //
    // 位置两处都刻意：
    //   ① 在 `resendPayload` 判空**之后** —— 上面那条出口是 cron/IM 轮「引擎
    //      发起的轮次没有重发载荷」的唯一痕迹，不能因为断网就被这里先拦走；
    //   ② 在算 `failure` / `plan` **之前** —— 闸门要的是「一步预算都不烧」，
    //      进了 plan 就随时可能被扣 step。
    //
    // 判据**不认**引擎的 `stopReason:"timeout"`：本现场那一轮引擎给的就是
    // errorKind/stopReason = timeout（对引擎来说「没在窗口内拿到响应」就是 timeout），
    // 照它判会把一次 DNS 失败说成模型超时，落「模型响应超时」文案并照旧重试满 6 步。
    // 所以这里只读原文的**确定性链路码** + 结构化的 dns/proxy，判据与理由全在
    // isOfflineNetworkFailure 的注释里。
    //
    // ⚠️ 判据是「链路码自证」，**不看 `isOnline()`**（2026-10-28 第二版）：真机短路
    // 验证证明「只挂 DNS」时 `isOnline()` 恒为 true，第一版的两步与闸门一次都没生效
    //（日志 `reason=total-budget` 而非 `reason=offline`）。`isOnline()===false` 只是
    // 一条**加强路径**（放宽到整张网络表），别把它改回成前置门槛。
    if (
      isOfflineNetworkFailure(
        {
          errorMessage: input.errorMessage,
          providerRuntimeFailureKind: input.errorMetadata?.providerRuntimeFailureKind,
        },
        net.isOnline(),
      )
    ) {
      return notRetrying(
        'offline',
        'this failure is a deterministic link failure (DNS / no link / unreachable route); '
        + 'retrying or switching models would burn the session budget on a dead route',
      );
    }

    // 引擎的结构化字段比调用点手传的更全（normalize 保留 13 个字段，含 stopReason），
    // 所以 stopReason 缺省时从 metadata 里取 —— 调用点不必每处都抄一遍。
    const stopReason = input.stopReason ?? input.errorMetadata?.stopReason ?? null;
    const failure = input.emptyResponse === true
      ? 'retryable' as const
      : classifyTurnRetryFailure({
        errorMessage: input.errorMessage,
        stopReason,
        // 结构化字段优先于文本：`providerRuntimeFailureKind=empty_response`
        // 这类形态根本没有可读错误文本，只看文本会掉进「不盲重试」。
        failoverReason: input.errorMetadata?.failoverReason,
        providerRuntimeFailureKind: input.errorMetadata?.providerRuntimeFailureKind,
        provider: input.errorMetadata?.provider,
        httpCode: input.errorMetadata?.httpCode,
        stalledWithoutToolCall: input.stalledWithoutToolCall === true,
        unbackedFileWriteClaim: input.unbackedFileWriteClaim === true,
        outputLengthTruncated: input.outputLengthTruncated === true,
        // 同参数死循环（2026-11-11）：同样「引擎报成功」，判据由调用方从工具事件
        // 流的重复计数给出。
        identicalToolCallLoop: input.identicalToolCallLoop !== undefined,
        // 端点关闭是「换模型必解」的一档（switch-now），判据来自 proxy 证据。
        endpointClosed: endpointClosedEvidence !== null,
      });
    const plan = resolveTurnRetryPlan({
      errorMessage: input.errorMessage,
      stopReason,
      failure,
      sameModelAttempts: turn.turnRetrySameModelAttempts ?? 0,
      totalStepsUsed: this.turnRecoveryStepCounters.get(sessionId) ?? 0,
      // 2026-11-10 用户改判（推翻「timeout 一类不换模型」的旧纪律，原话「auto
      // 模式，只要是报错：重试 3 次，+ 自动换其他下发的模型」）：auto 态下任何
      // 报错形态——含 timeout——同模型重试用尽后一律换下一个候选。旧判据把
      // 「无可用渠道」503 被引擎归成的 timeout 关在 switchAllowed 之外，
      // 2026-11-09 现场 deepseek-v4-flash 渠道下线 12 连挂、auto 只会 3 次同模
      // 重试后放弃（日志 reason=switch-not-allowed），路由链形同虚设。真网络
      // 断链仍由上面的 isOfflineNetworkFailure 先拦（不烧预算），欠费/账号类由
      // classifyTurnRetryFailure 判 account 停手 —— 放开的只有「引擎报错」这半边。
      // 手选态那一刀保留（2026-09-22 纪律，见上面 userPickedModel 的注释）：
      // 换模型这一半关死，同模型重试那 3 次照走。
      switchAllowed: !userPickedModel,
      // ⚠️ 「空响应直接换、不走同模型重试」（D5）的前提是**换得动**。手选态换不动
      // （switchAllowed=false），D5 就退化成「零重试直接放弃」—— 而线上那次事故
      // （coworkErrorModelNoVisibleReply：思考跑完 28693 字、没出可见文本，正是
      // 「终态空响应」这条入口）走的恰好是这一形态。不收起这一刀的话，用户要的
      // 「3 次自动重试」在手选态下等于一次都没做。
      emptyResponse: input.emptyResponse === true && !userPickedModel,
    });

    if (plan.action === 'give-up') {
      // `not-eligible` 原先**静默**：它表示「这个失败形态不在可自愈集合里」，
      // 恰恰是排查时最需要知道的一种形态分类（2026-10-20 复盘里同类的盲区）。
      // 调用频次 = 失败轮次数，不是热路径，不值得为省日志而丢掉这条判据。
      console.warn(
        `[CoworkTurnRetry] session=${sessionId} not auto-retrying (reason=${plan.reason}); `
        + 'surfacing the terminal state.',
      );
      // 承诺句收尾那条链路（2026-10-22）**引擎认为这一轮成功**，会话里没有任何错误条 ——
      // 预算烧完之后原本什么都不留下：界面照常「已完成」，用户只能自己猜着发「继续」
      //（现场两次都是这么推动的）。所以这里补一条对话流里的中性提示，与用户 2026-10-19
      // 定的口径一致（「先自动重试3次，失败再友好提示」）。
      //
      // 只认**真预算用尽**这两类：`not-eligible` / `account` 不该出现在这条链路上，
      // `retry-disabled` / `switch-disabled` 走的是 notRetrying 那条（根本到不了这里），
      // 而它们本来就该静默 —— COWORK_TURN_RECOVERY=0 必须能一键回退到「改了跟没改一样」。
      //
      // 2026-10-29 起这条提示同时覆盖**谎称已落盘**（`unbackedFileWriteClaim`）：那条链路
      // 与承诺句同族 —— 引擎报成功、会话里没有错误条，预算烧完若什么都不留，用户会一直
      // 以为文件在磁盘上。**刻意不新增一条专用文案**：多一条 key 就要同步三处（枚举 /
      // 两份 i18n / 渲染侧整句比对），而这条链路的重试预算与承诺句完全共享，用户看到的
      // 状况也确实是「这一轮没推进到你要的结果」；现有文案不含任何关于「做了什么」的
      // 断言（2026-10-28 已把「没真正往下做」删掉），对两种现场都成立。
      if (
        (input.stalledWithoutToolCall === true || input.unbackedFileWriteClaim === true)
        && (plan.reason === 'total-budget' || plan.reason === 'switch-not-allowed')
      ) {
        this.surfaceStalledTurnRetriesExhausted(
          sessionId,
          plan.reason,
          input.unbackedFileWriteClaim === true ? 'unbacked-write-claim' : 'deferred-promise',
        );
      }
      return false;
    }

    if (plan.action === 'switch-model') {
      if (!switchEnabled) {
        return notRetrying(
          'switch-disabled',
          `plan asked to switch model (reason=${plan.reason}) but COWORK_AUTO_FAILOVER / route tier is off`,
        );
      }
      return this.switchFailedTurnModel(
        sessionId,
        turn,
        resendPayload,
        plan.reason,
        input.errorMessage,
      );
    }

    if (!retryEnabled) {
      // 注意：`retry-same-model` 这个联合分支上**没有** `reason` 字段
      // （只有 action/attempt/maxAttempts/delayMs），别照抄 switch-model 那处的写法。
      return notRetrying(
        'retry-disabled',
        `plan asked for a same-model retry (attempt ${plan.attempt}/${plan.maxAttempts}) `
        + 'but COWORK_TURN_RECOVERY is off',
      );
    }
    return this.reDriveFailedTurnOnSameModel(sessionId, turn, resendPayload, plan, input);
  }

  /**
   * 该错误文本是不是「模型响应超时」那一类（引擎的 stream idle watchdog 掐的）。
   *
   * 名字里的 "engine-owned" 只表示**换模型对这类错误没意义**（切了只会抖），
   * **不表示引擎替我们兜了**（2026-10-14 复盘改）：引擎侧的同模型 idle 重试有
   * `canRestartForLiveSwitch` 门槛 —— 要求本次 attempt 零工具调用、零文本输出 ——
   * 长工具链跑完再收尾超时的形态不满足；而抬升它的
   * `models.providers.<id>.timeoutSeconds` 链路要 2026.8.1 起才有，老引擎一律 120s。
   * 所以本函数只用来关掉「换模型」这一半，同模型重试照走。
   *
   * 文本判据与 isProviderRuntimeFailureChatError 的兜底那一条完全相同（同一条规则表）。
   */
  /**
   * 这次失败是不是「上游内容安全审核拒绝」—— 供自愈链判断「重试还有没有意义」。
   *
   * 命中就返回证据判词，否则 null。**只认引擎那两条降级模板**，别的失败一概不认：
   * 本条判据的落点是「不要白重试」，判宽了就会把一次本来能自愈的失败掐死在终态，
   * 那比多试几次更糟。
   *
   * 两条模板的窗口强度不同（宽窗口 / 60s 窄窗口）及各自动机，见
   * peekFreshOpenClawTokenProxyContentInspectionError 的注释。
   *
   * 为什么不复用 resolveOpenClawRuntimeError 的翻案结果：那条路是**展示**用的，
   * 读的是 metadata 里已经落好的 key；这里判的是**还没落库**的实时错误文本，
   * 两者入口不同，共用会把时序搅在一起。
   */
  private resolveContentInspectionEvidence(input: {
    errorMessage?: string | null;
  }): string | null {
    const text = input.errorMessage?.trim();
    if (!text) return null;
    const key = classifyErrorKey(text);
    if (key === CoworkErrorI18nKey.RequestParameterInvalid) {
      return peekRecentOpenClawTokenProxyContentInspectionError()?.message ?? null;
    }
    if (key === CoworkErrorI18nKey.ModelRequestFailed) {
      return peekFreshOpenClawTokenProxyContentInspectionError()?.message ?? null;
    }
    return null;
  }

  /**
   * 这次失败是不是「上游把这个模型的 endpoint 关了」—— 供自愈链判断「重试还有没有
   * 意义」。命中返回 proxy 侧的上游判词，否则 null。
   *
   * 现场（2026-11-05 客户机诊断包 058d3126，定时任务「菜品学习」）：请求模型
   * `lobsterai-server/doubao-seed-2-0-lite-260215` 的上游直回
   *   400 {"error":{"code":"InvalidEndpoint.ClosedEndpoint","message":"The request
   *   targeted an endpoint that is currently closed or temporarily unavailable.",
   *   "type":"Bad Request"}}
   * 引擎的 failover 层把 400 一律判成 `failoverReason=format`、`next=none`，
   * 客户端拿到的只有 `LLM request failed: provider rejected the request schema or
   * tool payload.` —— 上游原文一个字都没留下来。同账号其它模型同一分钟全正常
   *（proxy 15:00:00 三路并发只有这一路 400），所以既不是账号也不是网络。
   *
   * ── 判据三重收窄（与 resolveContentInspectionEvidence 逐条对应，别放宽）────
   *   1. error 先要归成 RequestParameterInvalid —— 引擎只在 400/schema 类失败上
   *      给这个 key，等价于「这次失败确实来自上游 400」；
   *   2. proxy 在保鲜窗口内确实收到过 `InvalidEndpoint.ClosedEndpoint`
   *     （见 peekFreshOpenClawTokenProxyEndpointClosedError 的窗口论证）；
   *   3. 不看裸文本 —— 引擎那句合成模板在别的 400 上也长这样。
   *
   * 判宽了的代价：一次真正的「请求体有问题」（几百轮都难得一见）会被判成
   * 「换模型必解」，用户被支去换模型、原有的上下文白丢一轮。判窄了的代价：
   * 又回到同模型重试满 3 次 + 换同族模型再撞一次的顺序白烧。
   * 现在的取法是「判窄」，因为 400/schema 这个 key 本身已经把范围收得很紧。
   */
  private resolveEndpointClosedEvidence(input: {
    errorMessage?: string | null;
  }): string | null {
    const text = input.errorMessage?.trim();
    if (!text) return null;
    if (classifyErrorKey(text) !== CoworkErrorI18nKey.RequestParameterInvalid) return null;
    return peekFreshOpenClawTokenProxyEndpointClosedError()?.message ?? null;
  }

  /**
   * 换模型重发（原 autoFailover 分支，2026-10-14 并入统一入口）。
   *
   * 候选**只**从 resolveNextAutoFailoverModel 取：档位链按序、跳过已试过的、按实时
   * 清单滤掉已下架的、跳过能力证伪的（AUTO_FAILOVER_UNFIT_MODELS）；图轮的候选池
   * 换成可读图清单（换到读不了图的候选等于白跑一轮）。**自造候选或循环重发都是
   * 禁止的** —— 选不出候选就返回 false，回诚实终态。
   */
  private switchFailedTurnModel(
    sessionId: string,
    turn: ActiveTurn,
    resendPayload: { prompt: string; options: RunTurnOptions; triedModels: string[] },
    reason: string,
    errorMessage: string | null | undefined,
  ): boolean {
    const failedModel = turn.model || '';
    const triedModels = [...resendPayload.triedModels, failedModel].filter(Boolean);
    // 图轮的候选池与 runTurn 的 failover 段同判据：带图的轮次不许把候选落到读不了图
    // 的模型上。这里判的是「还有没有下一轮可发」，若仍用全量清单，一个读不了图的候选
    // 会让本分支误判「链没耗尽」而多发一轮 —— 入口拿到它重算时又会按可读图清单否掉它，
    // 于是白跑一轮同模型重试，还把「链耗尽」这个诚实结论盖掉。拿不到清单就传空集，
    // resolveNextAutoFailoverModel 选不出候选 → 回诚实终态。
    const failoverTurnImageCount = resendPayload.options?.imageAttachments?.length ?? 0;
    const failoverVisionIds = failoverTurnImageCount > 0
      ? this.options.getVisionCapableModelIds?.() ?? null
      : null;
    const failoverAvailableModelIds = failoverTurnImageCount > 0
      ? new Set(
          (failoverVisionIds ?? [])
            .map(id => normalizeModelIdForFailover(id))
            .filter(Boolean),
        )
      : this.options.getAutoFailoverAvailableModelIds?.() ?? null;
    const nextModel = resolveNextAutoFailoverModel({
      tier: resolveTierForModel(failedModel),
      triedModels,
      availableModelIds: failoverAvailableModelIds,
    });
    if (!nextModel) {
      console.warn(
        `[CoworkAutoFailover] session=${sessionId} model "${failedModel}" failed `
        + `(reason=${reason}), but no untried candidate is left `
        + `(tried: ${triedModels.map(normalizeModelIdForFailover).join(', ')}); surfacing the error.`,
      );
      return false;
    }

    const usedSteps = this.turnRecoveryStepCounters.get(sessionId) ?? 0;
    this.turnRecoveryStepCounters.set(sessionId, usedSteps + 1);
    console.warn(
      `[CoworkAutoFailover] session=${sessionId} model "${failedModel}" failed `
      + `(reason=${reason}); re-sending the turn on "${nextModel}" `
      + `(retry step ${usedSteps + 1}/${resolveTurnRecoveryMaxSteps()}; `
      + `error=${String(errorMessage ?? '').slice(0, 120)}; `
      + `tried: ${triedModels.map(normalizeModelIdForFailover).join(', ')}).`,
    );
    this.cleanupSessionTurn(sessionId);
    this.resolveTurn(sessionId);
    // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
    // 这里本来就被上面的 !turn.isPrewarmTurn 条件挡住，守卫是防御性的。
    if (!this.isPrewarmTurnActive(turn)) {
      // 公共重试状态（2026-11-06）：换模型重发同款广播（见 reDriveFailedTurnOnSameModel
      // 处的同名注释）。runTurn 起跑后 PreparingSession 会以新 runId 重置时间线。
      this.emitActivity(sessionId, CoworkActivityStage.Retrying, turn.runId);
      this.store.updateSession(sessionId, { status: 'running' });
      this.emitSessionStatus(sessionId, 'running');
    }
    void this.runTurn(sessionId, resendPayload.prompt, {
      ...resendPayload.options,
      // The user message is already persisted from the first attempt.
      skipInitialUserMessage: true,
      autoFailoverTriedModels: triedModels,
      // 换模型 = 新的一次机会：本模型的重试计数归零（每个模型独立 3 次）。
      turnRetrySameModelAttempts: 0,
    }).catch(retryError => {
      const retryMessage = retryError instanceof Error ? retryError.message : String(retryError);
      console.error(
        `[CoworkAutoFailover] re-send failed for session ${sessionId}:`,
        retryError,
      );
      this.store.updateSession(sessionId, { status: 'error' });
      this.emit('error', sessionId, retryMessage);
    });
    return true;
  }

  /**
   * 同模型重发（原 maybeTurnRecovery 的下半段）。
   *
   * 恢复 prompt 用 buildTurnRecoveryPrompt 包一层「从中断处继续」—— 引擎 session
   * 历史还在，原样重发会让模型把整个任务重做一遍（重复工具调用）。重发形态与换模型
   * 那条一致：cleanup → resolve → status running → runTurn skipInitialUserMessage
   * （用户消息已持久化）。
   */
  private reDriveFailedTurnOnSameModel(
    sessionId: string,
    turn: ActiveTurn,
    resendPayload: { prompt: string; options: RunTurnOptions; triedModels: string[] },
    plan: { attempt: number; maxAttempts: number; delayMs: number },
    input: {
      errorMessage?: string | null;
      stopReason?: string | null;
      /** 同参数死循环的取证（见 maybeAutoRetryTurn 同名字段）—— 重发判词要用它点名。 */
      identicalToolCallLoop?: { toolName: string; repeats: number };
    },
  ): boolean {
    // 预算在这一步**只读不写**：真正扣费落在 performTurnRecoveryReDrive。写在这里会有
    // 两处错 —— ①同一次失败的第二条终态出口会再扣一次（turnRecoveryInFlight 那段注释
    // 里那笔账就是这么错的）；②延迟重驱的定时器可能因为用户点停止/新 turn 顶掉而不执行，
    // 那种情况一步都没发出去，不该白扣。
    const usedSteps = this.turnRecoveryStepCounters.get(sessionId) ?? 0;
    const maxSteps = resolveTurnRecoveryMaxSteps();
    turn.turnRecoveryInFlight = true;
    // 公共重试状态（2026-11-06）：自愈排定的这一刻广播 Retrying —— 含退避等待期
    //（1s/2s/4s 普通退避，限流轮 60s+ 分钟窗口）与立即重驱。renderer 时间线末条
    // 变为 Retrying → 转圈 +「正在重试…」，替代原先这段时间里「最后阶段状态原地
    // 不动」或（提前翻转未拦下时）error↔running 闪烁。runTurn 真正起跑后
    // PreparingSession（新 runId）会把时间线重置回常规阶段，无需手动清除。
    this.emitActivity(sessionId, CoworkActivityStage.Retrying, turn.runId);
    const recoveryPrompt = buildTurnRecoveryPrompt(resendPayload.prompt, {
      // 同参数死循环：把「工具 X 被相同参数调用了 N 次」这条**模型自己观测不到**
      // 的事实写进重发判词。没有它，重发就只是在同一个循环上再烧一次预算。
      identicalToolCallLoop: input.identicalToolCallLoop,
    });
    console.warn(
      `[CoworkTurnRecovery] session=${sessionId} turn failed `
      + `(error=${String(input.errorMessage ?? input.stopReason ?? '').slice(0, 120)}); `
      // ⚠️ 别把 delayMs > 0 一律写成「限流」：它有两个来源 —— 限流的分钟窗口等待
      //（resolveTurnRecoveryDelayMs，默认 60s 起）与普通报错的指数退避
      //（resolveTurnRetryBackoffMs，1s/2s/4s）。本条原先一律打 "upstream rate
      // limit"，2026-10-20 排查时把一次空响应的退避误读成了限流 —— 而那次的整个
      // 诉求就是「日志能一眼定位」。等待秒数本身足以区分两种来源，不必猜。
      + (plan.delayMs > 0
        ? `waiting ~${Math.round(plan.delayMs / 1000)}s before re-driving `
          + `(model retry ${plan.attempt}/${plan.maxAttempts}, session step ${usedSteps + 1}/${maxSteps}).`
        : 'auto re-driving the turn '
          + `(model retry ${plan.attempt}/${plan.maxAttempts}, session step ${usedSteps + 1}/${maxSteps}).`),
    );
    if (plan.delayMs > 0) {
      this.scheduleTurnRecoveryReDrive(
        sessionId,
        turn,
        recoveryPrompt,
        resendPayload.options,
        plan.delayMs,
        plan.attempt,
      );
    } else {
      this.performTurnRecoveryReDrive(
        sessionId,
        turn,
        recoveryPrompt,
        resendPayload.options,
        plan.attempt,
      );
    }
    return true;
  }

  /**
   * 「cleanup → resolve → 置 running → runTurn」原样搬出来，供立即重驱与延迟重驱
   * 共用（2026-10-09 拆分，逻辑与拆分前逐字一致）。
   */
  private performTurnRecoveryReDrive(
    sessionId: string,
    turn: ActiveTurn,
    recoveryPrompt: string,
    options: RunTurnOptions,
    sameModelAttempt: number,
  ): void {
    // 到这里才是「一步真的发出去了」：扣费收口在唯一的重发出口上，与
    // reDriveFailedTurnOnSameModel 那段注释配套（预算只读→只在这里写）。
    this.turnRecoveryStepCounters.set(
      sessionId,
      (this.turnRecoveryStepCounters.get(sessionId) ?? 0) + 1,
    );
    this.cleanupSessionTurn(sessionId);
    this.resolveTurn(sessionId);
    // 同上：预热 ping 轮零可见（契约与出口清单见 isPrewarmTurnActive）。
    // 本函数开头已有 turn.isPrewarmTurn 早退，守卫是防御性的。
    if (!this.isPrewarmTurnActive(turn)) {
      this.store.updateSession(sessionId, { status: 'running' });
      this.emitSessionStatus(sessionId, 'running');
    }
    void this.runTurn(sessionId, recoveryPrompt, {
      ...options,
      // The user message is already persisted from the first attempt.
      skipInitialUserMessage: true,
      // 计数跟着 turn 走：下一轮再失败时才知道这是本模型的第几次重试。
      turnRetrySameModelAttempts: sameModelAttempt,
    }).catch(retryError => {
      const retryMessage = retryError instanceof Error ? retryError.message : String(retryError);
      console.error(
        `[CoworkTurnRecovery] re-drive failed for session ${sessionId}:`,
        retryError,
      );
      this.store.updateSession(sessionId, { status: 'error' });
      this.emit('error', sessionId, retryMessage);
    });
  }

  /**
   * 限流轮的延迟重驱：等待期**保持 turn 与 turnToken 存活**（不 cleanup、不 resolve、
   * 不落 error），到点后走与立即重驱同一条出口。
   *
   * 为什么不落 error 也不加提示：用户要的是「自动补上、无感」—— TPM 窗口过去后这轮
   * 本来就会成功，界面停在既有的「执行中」状态行上就是正确语义；长等待另有
   * RuntimeActivityTimeline 的 30s 提示兜底（MODEL_RESPONSE_WAITING_HINT_DELAY_MS）。
   *
   * 竞态：回调里按 turnToken 复核 —— 用户点停止（stoppedSessions /
   * manuallyStoppedSessions）、新 turn 顶掉（activeTurns 换人）都直接放弃；
   * turn 真被 cleanup 时 cleanupSessionTurn 会 clearTimeout 且置 undefined。
   */
  private scheduleTurnRecoveryReDrive(
    sessionId: string,
    turn: ActiveTurn,
    recoveryPrompt: string,
    options: RunTurnOptions,
    delayMs: number,
    sameModelAttempt: number,
  ): void {
    if (turn.turnRecoveryTimer) {
      clearTimeout(turn.turnRecoveryTimer);
    }
    const turnToken = turn.turnToken;
    turn.turnRecoveryTimer = setTimeout(() => {
      const currentTurn = this.activeTurns.get(sessionId);
      if (!currentTurn || currentTurn.turnToken !== turnToken) return;
      currentTurn.turnRecoveryTimer = undefined;
      if (this.stoppedSessions.has(sessionId) || this.manuallyStoppedSessions.has(sessionId)) {
        return;
      }
      this.performTurnRecoveryReDrive(
        sessionId,
        currentTurn,
        recoveryPrompt,
        options,
        sameModelAttempt,
      );
    }, delayMs);
  }

  private handleChatError(sessionId: string, turn: ActiveTurn, payload: ChatEventPayload): void {
    console.log('[OpenClawRuntime] handleChatError payload:', JSON.stringify(payload).slice(0, 1000));
    const rawErrorMessage = payload.errorMessage?.trim() || 'OpenClaw run failed';
    const errorMetadata = normalizeOpenClawSafeRuntimeErrorMetadata(payload);
    const resolved = this.resolveTurnErrorMessageWithToolLoopContext(turn, rawErrorMessage, errorMetadata);
    let resolvedError = resolved.resolvedError;
    // 2026-11-06 兜底分叉统一（与 surfaceCronRunFailureMessage 同款改写）：
    // cron 会话轮上，classify 认不出的原文落到 ModelRequestFailed 兜底时，对话
    // 流错误卡说「模型请求失败」、详情页/运行历史说「任务执行出错」—— 同一次
    // 失败两句话。以详情页为准，这里也改写成 Unknown 文案；两条出口文案一致，
    // findAlreadySurfacedError 才能按落库文案挡住同一 run 的重复错误条。窄判据
    // `classifyErrorKey === null`：规则命中的 ModelRequestFailed 两边本来就统一，
    // 不改。手动对话轮不动 —— 那边没有详情页兜底，「模型请求失败」语义仍准。
    if (
      isCronSessionKey(turn.sessionKey)
      && resolvedError.errorKey === CoworkErrorI18nKey.ModelRequestFailed
      && classifyErrorKey(rawErrorMessage) === null
    ) {
      resolvedError = {
        ...resolvedError,
        message: t(CoworkErrorI18nKey.Unknown),
        errorKey: CoworkErrorI18nKey.Unknown,
      };
    }
    let errorMessage = resolvedError.message;

    // Detect model API errors that are likely caused by unsupported image content
    // in tool results (e.g., Read tool returning image blocks for non-vision models).
    // Only match 400 Bad Request — other 4xx codes (403 forbidden, 429 rate limit, etc.)
    // have unrelated causes and should show their original error message.
    if (/^400\b/.test(errorMessage)) {
      errorMessage += '\n\n[Hint: If the model attempted to read an image file, this may be because the model does not support image input. Consider using a vision-capable model or avoid sending image files.]';
    }
    let errorDetail = this.buildTurnErrorDetail(sessionId, turn, resolved.detailRawErrorMessage, errorMessage, errorMetadata);
    // 输出上限（stopReason=length）在引擎侧是**通用**失败：它和「跑了一半没产出」
    // 共用同一句兜底文案，用户看不出该做什么。换成专门解释后，三个前置条件缺一不可：
    //   ① detailRawErrorMessage === rawErrorMessage —— 文案没被别处替换过。工具循环
    //      否决（resolveTurnErrorMessageWithToolLoopContext）会换掉它，那种情况该显示
    //      否决原因，不是输出上限。
    //   ② !enterpriseQuotaError —— 欠费/配额是独立终态，优先于输出上限，指去「调大
    //      max tokens」会把用户带偏。
    //   ③ 替换文案后把 detail.rawErrorMessage 归一为真正的 payload 原文，
    //      技术详情里仍能看到引擎原话。
    //
    // 2026-10-10 起，替换出来的文案本身按**引擎原文**再分一次叉：原文归类成
    // ModelNoVisibleReply（"Agent couldn't generate a response."）说明这一轮一个字
    // 都没吐出来 —— 那是上下文窗口写满、输出额度被夹到 1，处置是「新建对话」而不是
    // 「继续」。判定收在 resolveOpenClawOutputLimitErrorMessage 内部，这里只负责把
    // 引擎原文递过去。
    // A tool-loop veto has already replaced the copy; its detail carries the veto reason.
    const outputLimitMessage = resolved.detailRawErrorMessage === rawErrorMessage && !resolvedError.enterpriseQuotaError
      ? resolveOpenClawOutputLimitErrorMessage(errorMetadata.stopReason, errorDetail?.modelSource, {
          noVisibleReply: classifyErrorKey(rawErrorMessage) === CoworkErrorI18nKey.ModelNoVisibleReply,
        })
      : null;
    if (outputLimitMessage) {
      errorMessage = outputLimitMessage;
      errorDetail = { ...errorDetail, rawErrorMessage };
    }

    const erroredSessionKey = turn.sessionKey;
    // 「操作者停用任务」从 chat.error 出口到达的形态（cron 终态晚到或不来；判据与
    // markCronSessionFinished 的暂停分叉同源 = classifyErrorKey 归类结果）：这轮按
    // 正常收尾结算成中性通知，不走下面的错误终态 —— 那会把刚摘掉的 error 状态 +
    // 错误条（含把已落的中性通知合并成带 metadata.error 的形态）原样装回去。
    // 分叉放在 maybeAutoRetryTurn **之前**：暂停是用户意图，自动重试等于背着用户
    // 重跑一个刚被停掉的任务（cron 轮没有 resendPayload，自愈本来就排不上，但
    // 早退可以少走一整段恢复链的判定与日志）。
    if (
      isCronSessionKey(turn.sessionKey)
      && classifyErrorKey(rawErrorMessage) === CoworkErrorI18nKey.CronRunDisabledByOperator
    ) {
      const pausedJobId = extractCronJobIdFromSessionKey(turn.sessionKey);
      this.settleCronRunDisabledByOperator(sessionId, turn.sessionKey, pausedJobId);
      this.clearContextMaintenanceState(sessionId, turn, 'chat error (job disabled by operator)');
      // turn 收尾已由 settleCronRunDisabledByOperator 完成（settleCronTurnForRun：
      // cleanupSessionTurn + resolveTurn，幂等）。history 同步不带 isCronRunFinish
      // 标记 —— 空历史不该触发 settleCronRunWithoutOutput 的翻状态（那边另有
      // 暂停排除，这里从源头也不给它这个机会）。
      void this.syncSessionHistoryFromGateway(sessionId, erroredSessionKey);
      return;
    }
    // 模型输出退化成一长串重复字符时，流式那几条 assistant 消息在终态到达**之前**
    // 就已经落了库（引擎侧的替换只作用于 transcript）—— 界面上那两三行「!!!」得在
    // 这里清掉，否则用户看到的是感叹号而不是下面那条「模型这一轮没有生成回复」的
    // 提示（判据、窗口与 2026-11-12 现场见 deleteRepetitiveAssistantMessages）。
    //
    // ⚠️ 位置在 maybeAutoRetryTurn **之前**：自动重试接管时那一轮还没结束，但退化
    // 文本同样没有任何信息量，留着只会让用户在重试期间继续盯着感叹号。放在暂停
    // 早退（settleCronRunDisabledByOperator）之后 —— 那种轮次落的是中性通知，正文
    // 同样不该留。
    this.deleteRepetitiveAssistantMessages(sessionId);
    // 2026-10-14 统一自愈入口 1/4：chat.error 终态先过重试预算（同模型 3 次 →
    // 换候选），恢复不了再走原终态（行为与现状一致）。
    if (this.maybeAutoRetryTurn(sessionId, turn, { errorMessage: rawErrorMessage, errorMetadata })) {
      return;
    }
    // 走到这里 = 客户端**这就把这一轮结算成终态**了。对定时任务那一类轮次（引擎
    // 自己发起的 cron run），这一笔必须留下痕迹：引擎常常还在同一个 runId 里跑
    // 它自己的恢复（重压上下文 / 重试），客户端一关门，那些事件就全被
    // handleAgentEvent 当成「closed run 的迟到事件」丢掉。
    //
    // 2026-10-15 排查实录（job 7a8de524，会话 97eccf36）：13:46:54 这一行结算出错
    // 误条、界面显示「已完成 · 33s」；引擎其实跑到 13:47:54 才 exhausted、13:48:09
    // 才发真正的终态 error —— 中间三次 auto-compaction 重试（13:47:17 / 39 / 47）
    // 一个字都没进客户端日志。当时没有任何一条日志说明「客户端关早了」，只能靠
    // 时间戳把两个进程的日志拼起来看。
    // ⚠️ 这条 warn 是「客户端关早了」唯一的客户端侧痕迹，而且它同时是一个**能力
    // 上限的提示**：从这里往下，这一轮的失败只剩两条出口，谁都没接住的那些就成了
    // 「任务失败了，没有任何自动重试，也没人解释为什么」。2026-10-19 客户机实证
    //（任务「热门的AI项目」/ job 97ac8c7c / 会话 ef6c5f96）：09:36:01 走到这里、
    // 界面错误条亮起，而 CronJobService 的限流重试账本一直没动静 —— 因为它等的
    // 是 job.state 跳变到 Error，而引擎还在同一个 runId 里跑自己的恢复，job.state
    // 全程 running（完整判据见 cronJobService 的 maybeScheduleRateLimitRetry 注释）。
    //
    // 这里之所以是**将来要修那种形态的首选落点**：本分支是三处里唯一同时握着
    // jobId（藏在 sessionKey 里，形如 `agent:main:cron:<jobId>:run:<runId>`）、
    // errorKey 和 runId 的地方 —— surfaceCronRunFailureMessage 只有 cron 终态才走，
    // 而那一轮压根没有 cron 终态。要接的话就在这个 if 里通知 CronJobService 记账，
    // 别去 pollOnce 里加轮询：状态没跳变就是没跳变。
    //
    // 注意 **不是**在这里直接排重试：重试的记账、冷却、三次额度、成功后清零全在
    // CronJobService 的账本里，这里再算一遍必然对不上（同一轮会被两条路各记一次）。
    if (isCronSessionKey(turn.sessionKey)) {
      console.warn(
        '[CronRunStatus] cron run surfaced a chat error — the client settles this turn as '
        + 'terminal now; any retry the engine starts inside the same runId will be dropped. '
        + `session=${sessionId}, runId=${turn.runId}, sessionKey=${turn.sessionKey}, `
        + `errorKey=${classifyErrorKey(rawErrorMessage) ?? 'none'}, `
        + `raw="${rawErrorMessage.replace(/\s+/g, ' ').slice(0, 200)}"`,
      );
    }
    this.clearContextMaintenanceState(sessionId, turn, 'chat error');
    this.store.updateSession(sessionId, { status: 'error' });
    // ⚠️ 置 error 的同时**必须**把终态推给 renderer，而且与「这次是不是新落了
    // 一条错误消息」无关 —— 所以挂在去重判断**之前**，两个分支都走到。
    //
    // 2026-09-28 用户实证「只要报错，换任何模型都没办法继续」的根因就是这里漏了
    // 通知：清掉界面流式标记的出口是 renderer 的 showStreamFailure（挂在
    // stream:error 上）与 sessionStatus 事件，而这两个原先**只在下头的 else 分支**
    // 里发。用户点重试 → 引擎以同样方式失败 → 文案与上一条完全相同 → 命中
    // alreadySurfaced → 两个事件都不再发 → 界面上的 isStreaming 永远停在 true：
    // 重试按钮恒灰、发送始终「正在准备请求中」。换任何模型当然都没用 ——
    // 卡住的是本地状态，跟模型没有关系。
    //
    // 别把它挪回 else 分支：判据是「这一轮结束了」，不是「这条消息新不新」。
    this.emitSessionStatus(sessionId, 'error');

    // 落库之前先看这条错误**是不是已经有人落过了**。
    //
    // 同一次 run 的失败会从两条出口各来一遍，中间隔十几秒：
    //   1. cron 终态 —— surfaceCronRunFailureMessage（引擎的 cron 事件先到）；
    //   2. 本函数 —— chat.error 终态（引擎过一会儿才补发 chat 事件）。
    // 2026-09-28 15:59 实机（会话 f1195055，定时任务「科技早报」）：
    //   15:59:37.963 → seq 145，(system)「当前内容未通过模型服务的安全审核…」，
    //                  metadata 只有 `{error}`；
    //   15:59:52.225 → seq 147，**同一句话**，这次带 errorDetail。
    // 用户在错误条上把同一句话读了两遍（截图里那两行就是这么来的）。
    //
    // ⚠️ 不能照抄 surfaceCronRunFailureMessage 的「只看最后一条」：这两条之间还
    // 插着一条 assistant 消息（seq 146「The agent run failed before producing a
    // reply.」，chat.final 兜底落的），尾条永远是它，比不中。所以取最近 5 条找。
    //
    // 比的是**归类后的文案**（errorMessage），不是引擎原文，而且只在**这一轮**里找
    //（其后还有新的用户消息就是新的一轮，那属于「又撞了一次同样的墙」，必须照实报）
    // —— 判据与理由都收在 findAlreadySurfacedError 里，别在这里重写一遍。
    // 超时 / 突然断开这两类不落错误条，改落一条中性提示（2026-10-22 用户拍板，判据与理由
    // 见 FRIENDLY_NOTICE_KEY_BY_ERROR_KEY）。
    //
    // ⚠️ 判据取 `resolvedError.errorKey`（归类出口自己带下来的那个 key），**不是**再从
    // `errorMessage` 反推文案 —— 反推在多条 key 共用同一句译文时按枚举顺序裁决，正是
    // ResolvedOpenClawRuntimeError.errorKey 当初被加出来的原因。
    //
    // ⚠️ cron 会话轮排除在外：定时任务的失败要带 jobId 才能把错误条那颗按钮的动作换成
    // 「重跑那个任务」，落成中性提示会把唯一的重跑入口摘掉。
    const friendlyNoticeKey = resolveFriendlyNoticeKey(
      resolvedError.errorKey,
      isCronSessionKey(turn.sessionKey),
    );

    // 2026-11-07 run 身份互斥闸（见 surfacedCronFailureRuns 的注释）：cron 轮的
    // 同一次失败通常已由 cron 终态（surfaceCronRunFailureMessage，先到十几秒）
    // 落过条 —— 那条只有 `{error}`，provider / model 等 errorDetail 全在本函数
    // 手里。命中闸就不再新增 system 错误条，只走下面的合并分支补 errorDetail。
    // 闸键从 turn.sessionKey 提取（`agent:<id>:cron:<jobId>:run:<runId>`，见
    // 上面 2026-10-14 注释）—— 文案判据只留给非 cron 轮（手动对话的 chat.error
    // 与 lifecycle 兜底互见）和拿不到 runId 的 cron 形态；跨轮的新失败永远照实
    // 报，不会被这条闸吞掉。
    const cronRunKey = isCronSessionKey(turn.sessionKey)
      ? extractCronRunIdFromSessionKey(turn.sessionKey)
      : null;
    const gatedPrior = cronRunKey ? this.surfacedCronFailureRuns.get(cronRunKey) ?? null : null;
    const alreadySurfaced = gatedPrior && gatedPrior.sessionId === sessionId
      ? gatedPrior.message
      : this.findAlreadySurfacedError(sessionId, errorMessage);

    if (alreadySurfaced) {
      // 已经有同文案的错误条：**不再新增一条**，只把这次才拿到的技术详情补上去
      //（cron 终态那条只有 `{error}`，provider / model / failoverReason 全在这次的
      // errorDetail 里，补上用户点「技术详情」才看得到东西）。
      // 合并而不是覆盖：updateMessage 是**整体替换** metadata 的，直接塞新的会把
      // 原有的 error 字段冲掉。
      if (errorDetail) {
        const mergedMetadata: CoworkMessageMetadata = {
          ...(isRecord(alreadySurfaced.metadata) ? alreadySurfaced.metadata : {}),
          ...buildRuntimeErrorMetadata({
            ...resolvedError,
            message: errorMessage, ...(errorDetail ? { errorDetail } : {}),
          }),
        };
        this.store.updateMessage(sessionId, alreadySurfaced.id, { metadata: mergedMetadata });
        this.emit('messageUpdate', sessionId, alreadySurfaced.id, alreadySurfaced.content, mergedMetadata);
      }
    } else if (friendlyNoticeKey) {
      // 中性提示：只带 errorKey、**不带 `metadata.error`**（与 surfaceStalledTurnRetriesExhausted
      // 同构）—— 于是不进错误组、错误条、失败计数，也**不会出现那颗「重试」按钮**，只渲染成
      // 对话流里一条中性提示条。这一轮确实失败了，但唯一的出路不是重发整轮。
      //
      // 刻意**不 emit('error')**：错误条的判据是转录里带 error 的消息（见 coworkActiveError
      // 的文件头注释），这里本来就不该有错误条；界面流式标记的清除走上面那句
      // emitSessionStatus(sessionId, 'error')，与这条消息无关。
      // 刻意**不**在这一支里改 `emit('error')` 的行为：错误条的判据是转录里**带 error 的
      // 消息**（见 coworkActiveError 的文件头注释），这条提示不带那个字段，所以不会长出
      // 错误条；而 'error' 事件本身是另一路信号 —— main.ts 转发给 renderer 清流式标记、
      // coworkEngineRouter 清 sessionEngine 映射、imCoworkHandler 发 IM 回执。少了它界面
      // 会停在「正在思考」（2026-09-28 那条实测教训，见上面 emitSessionStatus 的注释）。
      const noticeContent = t(friendlyNoticeKey);
      const noticeMessage = this.store.addMessage(sessionId, {
        type: 'system',
        content: noticeContent,
        metadata: { errorKey: friendlyNoticeKey },
      });
      console.log(
        '[OpenClawRuntime] surfacing a neutral notice instead of an error bar.',
        `sessionId=${sessionId}`,
        `errorKey=${resolvedError.errorKey}`,
        `noticeKey=${friendlyNoticeKey}`,
      );
      this.emit('message', sessionId, noticeMessage);
      this.emit('error', sessionId, noticeContent);
    } else {
      // Persist error message to SQLite so it survives session switches
      // 2026-11-07：chat.error 先到的形态（引擎还在同一 runId 里跑恢复，cron 终态
      // 迟到甚至不来）里，本函数是唯一落条出口 —— 落完即登记闸，并从
      // turn.sessionKey 提取 jobId 带上：错误条按钮的「重跑那个任务」动作不能等
      // 第二条出口来补（它可能永远不来）。
      const cronJobId = cronRunKey ? extractCronJobIdFromSessionKey(turn.sessionKey) : null;
      const errorMsg = this.store.addMessage(sessionId, {
        type: 'system',
        content: errorMessage,
        metadata: {
          ...buildRuntimeErrorMetadata({
            ...resolvedError,
            message: errorMessage, ...(errorDetail ? { errorDetail } : {}),
          }),
          ...(cronJobId ? { cronJobId } : {}),
        },
      });
      if (cronRunKey) this.rememberSurfacedCronFailureRun(cronRunKey, sessionId, errorMsg);
      this.emit('message', sessionId, errorMsg);
      this.emit('error', sessionId, errorMessage);
    }

    // ⚠️ 收尾一律照做，**不要因为上面去重命中就提前 return**：cleanupSessionTurn
    // 与 rejectTurn 缺了会让这一轮永远不结算（会话卡在 running、后续消息发不出去）。
    this.cleanupSessionTurn(sessionId);
    this.rejectTurn(sessionId, new Error(errorMessage));
    void this.syncSessionHistoryFromGateway(sessionId, erroredSessionKey);
  }

  private resolveApprovalSessionId(sessionKey: string): string | undefined {
    let sessionId = sessionKey ? this.resolveSessionIdBySessionKey(sessionKey) ?? undefined : undefined;

    // Try to resolve channel-originated sessions for approval requests
    if (!sessionId && sessionKey && this.channelSessionSync) {
      const channelSessionId = this.resolveOrCreateChannelSession(sessionKey);
      if (channelSessionId) {
        this.rememberSessionKey(channelSessionId, sessionKey);
        sessionId = channelSessionId;
      }
    }

    return sessionId;
  }

  private resolveSessionIdFromChatPayload(payload: ChatEventPayload): string | null {
    const runId = typeof payload.runId === 'string' ? payload.runId.trim() : '';
    if (runId && this.sessionIdByRunId.has(runId)) {
      const sid = this.sessionIdByRunId.get(runId) ?? null;
      return sid;
    }

    const sessionKey = typeof payload.sessionKey === 'string' ? payload.sessionKey.trim() : '';
    if (sessionKey) {
      const sessionId = this.resolveSessionIdBySessionKey(sessionKey);
      if (sessionId) {
        // Re-create ActiveTurn for channel session follow-up turns
        this.ensureActiveTurn(sessionId, sessionKey, runId);
        if (runId) {
          this.bindRunIdToTurn(sessionId, runId);
        }
        return sessionId;
      }
    }

    // Try to resolve channel-originated sessions
    if (sessionKey && this.channelSessionSync) {
      const channelSessionId = this.resolveOrCreateChannelSession(sessionKey);
      if (channelSessionId) {
        // If this key was previously deleted, allow re-creation but skip history sync
        const deletedChannelKey = this.getDeletedChannelKey(sessionKey);
        if (this.deletedChannelKeys.delete(deletedChannelKey)) {
          this.fullySyncedSessions.add(channelSessionId);
          this.reCreatedChannelSessionIds.add(channelSessionId);
          console.debug('[resolveSessionId] re-created after delete, skipping history sync for:', sessionKey);
        }
        this.rememberSessionKey(channelSessionId, sessionKey);
        this.ensureActiveTurn(channelSessionId, sessionKey, runId);
        if (runId) {
          this.bindRunIdToTurn(channelSessionId, runId);
        }
        return channelSessionId;
      }
    }

    console.warn('[resolveSessionId] failed — runId:', runId, 'sessionKey:', sessionKey);
    return null;
  }

  private syncSystemMessagesFromHistory(
    sessionId: string,
    historyMessages: unknown[],
    options: {
      previousCountKnown: boolean;
      previousCount: number;
      recordSessionHistoryCount?: boolean;
    },
  ): void {
    const recordSessionHistoryCount = options.recordSessionHistoryCount !== false;
    if (historyMessages.length === 0) {
      if (recordSessionHistoryCount) {
        this.gatewayHistoryCountBySession.set(sessionId, 0);
      }
      return;
    }

    const canUseCursor = options.previousCountKnown
      && options.previousCount >= 0
      && options.previousCount <= historyMessages.length;
    const entries = extractGatewayHistoryEntries(
      canUseCursor ? historyMessages.slice(options.previousCount) : historyMessages,
    );
    if (recordSessionHistoryCount) {
      this.gatewayHistoryCountBySession.set(sessionId, historyMessages.length);
    }

    const systemEntries = entries.filter((entry) => entry.role === 'system');
    if (systemEntries.length === 0) {
      return;
    }

    const session = this.store.getSession(sessionId);
    const existingSystemTexts = new Set(
      (session?.messages ?? [])
        .filter((message) => message.type === 'system')
        .map((message) => message.content.trim())
        .filter(Boolean),
    );

    for (const entry of systemEntries) {
      if (isHeartbeatAckText(entry.text) || isSilentReplyText(entry.text)) {
        continue;
      }
      if (existingSystemTexts.has(entry.text)) {
        continue;
      }

      const systemMessage = this.store.addMessage(sessionId, {
        type: 'system',
        content: entry.text,
        metadata: {},
      });
      existingSystemTexts.add(entry.text);
      this.emit('message', sessionId, systemMessage);
    }
  }

  /**
   * Channel history prefetch/full-sync intentionally skips historical system entries.
   * Seed the raw gateway history cursor so those older reminders are not replayed
   * under the next assistant reply during final-history sync.
   */
  private markGatewayHistoryWindowConsumed(sessionId: string, historyMessages: unknown[]): void {
    if (historyMessages.length === 0) {
      return;
    }
    this.gatewayHistoryCountBySession.set(sessionId, historyMessages.length);
  }

  private async syncSessionHistoryFromGateway(
    sessionId: string,
    sessionKey: string,
    options?: { isFullSync?: boolean; isCronRunFinish?: boolean },
  ): Promise<void> {
    if (isSubagentSessionKey(sessionKey)) {
      await this.syncSubagentChildHistory(sessionId, sessionKey, options);
      return;
    }

    if (isCronSessionKey(sessionKey)) {
      await this.syncCronRunHistory(sessionId, sessionKey, options);
      return;
    }

    await this.reconcileWithHistory(sessionId, sessionKey, options);
  }

  private async syncSubagentChildHistory(
    sessionId: string,
    sessionKey: string,
    options?: { isFullSync?: boolean },
  ): Promise<void> {
    const client = this.gatewayClient;
    if (!client) {
      console.log('[SubagentHistorySync] no gateway client, skipping - sessionId:', sessionId);
      return;
    }

    const limit = options?.isFullSync
      ? OpenClawRuntimeAdapter.FULL_HISTORY_SYNC_LIMIT
      : FINAL_HISTORY_SYNC_LIMIT;

    try {
      const history = await client.request<{ messages?: unknown[] }>('chat.history', {
        sessionKey,
        limit,
        maxChars: CHAT_HISTORY_TEXT_MAX_CHARS,
      }, { timeoutMs: 10_000 });
      if (!Array.isArray(history?.messages) || history.messages.length === 0) {
        this.channelSyncCursor.set(sessionId, 0);
        return;
      }

      const previousHistoryCountKnown = this.gatewayHistoryCountBySession.has(sessionId);
      const previousHistoryCount = this.gatewayHistoryCountBySession.get(sessionId) ?? 0;
      this.gatewayHistoryCountBySession.set(sessionId, history.messages.length);
      this.syncSystemMessagesFromHistory(sessionId, history.messages, {
        previousCountKnown: previousHistoryCountKnown,
        previousCount: previousHistoryCount,
      });

      const session = this.store.getSession(sessionId);
      if (!session) return;

      const plan = buildSubagentChildHistorySyncPlan(session.messages, history.messages);
      if (plan.entriesToStore.length === 0) {
        this.channelSyncCursor.set(sessionId, 0);
        return;
      }

      if (!plan.changed) {
        this.channelSyncCursor.set(sessionId, plan.cursor);
        return;
      }

      this.store.replaceSessionMessages(
        sessionId,
        plan.entriesToStore,
      );
      this.channelSyncCursor.set(sessionId, plan.cursor);

      this.notifySessionsChanged(sessionId);
    } catch (error) {
      console.warn('[SubagentHistorySync] failed - sessionId:', sessionId, 'error:', error);
    }
  }

  /**
   * Cron run sessions are not a stable full-conversation source of truth:
   * each run-scoped sessionKey only describes one execution, while the local
   * Cowork session can later contain user follow-up turns under a managed key.
   * Sync cron history non-destructively so missed run output can be backfilled
   * without deleting follow-up messages from the local conversation.
   */
  private async syncCronRunHistory(
    sessionId: string,
    sessionKey: string,
    options?: { isFullSync?: boolean; isCronRunFinish?: boolean },
  ): Promise<void> {
    const client = this.gatewayClient;
    if (!client) {
      console.log('[CronHistorySync] no gateway client, skipping - sessionId:', sessionId);
      return;
    }

    try {
      const history = await client.request<{ sessionId?: string; messages?: unknown[] }>('chat.history', {
        sessionKey,
        limit: FINAL_HISTORY_SYNC_LIMIT,
        maxChars: CHAT_HISTORY_TEXT_MAX_CHARS,
      }, { timeoutMs: 10_000 });
      const runHistoryKey = resolveOpenClawCronRunHistoryKey(sessionKey, history?.sessionId);
      if (!runHistoryKey) {
        console.debug('[CronHistorySync] awaiting transcript identity - sessionKey:', sessionKey);
        return;
      }
      if (!Array.isArray(history?.messages) || history.messages.length === 0) {
        console.log('[CronHistorySync] empty history - sessionId:', sessionId);
        this.cronHistoryCursorBySession.set(sessionId, { runHistoryKey, count: 0 });
        this.channelSyncCursor.set(sessionId, 0);
        // 这一趟是 cron run 的收尾同步，却一个字都没拉到 —— 而 markCronSessionFinished
        // 早在 finished 事件那一刻就把会话写成 completed 了。回头把状态改回来。
        if (options?.isCronRunFinish) {
          this.settleCronRunWithoutOutput(sessionId, sessionKey, 'empty-history');
        }
        return;
      }

      const previousCursor = this.cronHistoryCursorBySession.get(sessionId);
      const previousHistoryCountKnown = previousCursor?.runHistoryKey === runHistoryKey;
      const previousHistoryCount = previousHistoryCountKnown && previousCursor ? previousCursor.count : 0;
      // 引擎降级过正文（单条 UTF-8 > 128KB，见 historyHasDegradedAssistant）时
      // 这一窗 history 是残缺的：权威条目会缺一条，对齐整体错位，往下走要么
      // full replace 抹掉本地已正确落库的正文，要么把占位符原样写进去。
      // 直接放弃这一趟 —— 本地已有的内容是上一趟同步写好的，不动它就是对的。
      if (historyHasDegradedAssistant(history.messages)) {
        console.warn(
          '[CronHistorySync] gateway history contains a degraded (oversized) message; skipping this sync to preserve local content.',
          `sessionId=${sessionId}`,
        );
        return;
      }
      this.cronHistoryCursorBySession.set(sessionId, { runHistoryKey, count: history.messages.length });
      this.syncSystemMessagesFromHistory(sessionId, history.messages, {
        previousCountKnown: previousHistoryCountKnown,
        previousCount: previousHistoryCount,
        recordSessionHistoryCount: false,
      });

      const authoritativeEntries = buildCronRunHistoryEntries(history.messages, runHistoryKey);
      if (authoritativeEntries.length === 0) {
        console.log('[CronHistorySync] no user/assistant entries in history - sessionId:', sessionId);
        this.channelSyncCursor.set(sessionId, 0);
        // 同 'empty-history'：历史里全是我们不认的条目，等于这一趟没产出。
        if (options?.isCronRunFinish) {
          this.settleCronRunWithoutOutput(sessionId, sessionKey, 'no-run-entries');
        }
        return;
      }

      // 对账基准走 getAllConversationMessages（全量 user/assistant 转录）。
      // 不能退回 getSession(sessionId).messages：那是渲染用的 30 条内存页
      // （COWORK_MESSAGE_PAGE_SIZE），老消息一旦滚出窗口，下面的匹配器就认不出
      // 「早已同步过」，会把同一次 run 的消息整对重插——2026-11-01 实锤：用户在
      // cron 会话里连聊 5 轮天气（每轮 ~6 条）就把早上投递的成语对挤出窗口，
      // 空档期的 sweep 重新对账时整对补发，界面凭空重发一份「今日成语」。
      if (!this.store.getSession(sessionId, 0)) return;

      const localEntries = buildCronRunLocalHistoryEntries(
        this.store.getAllConversationMessages(sessionId),
      );

      // 这个会话是不是「IM 播报镜像」——即用户在钉钉/微信里实际盯着的那个对话。
      // 引擎 cron 会话历史里的 user 条目是任务指令本体（[cron:…] 前缀的整段包装
      // 指令）。[定时] 会话里它是设计内容（run 启动时 app 先落一条 pending 裸提示词，
      // 上面的宽松匹配把它和回灌指令合并成一条）；IM 镜像会话里**从来不写 pending**，
      // 指令条在本地没有任何合法载体。历史上它落不进来只是因为 poll 的 full sync
      // 常常赶在 run 转录合并进 job 会话之前拉空 —— 2026-11-11 实锤（钉钉私聊
      // 「输出后又跟着指令」）：引擎重启后 poll 恢复，job 会话转录已合并完成，
      // entry 0 无载体走到 addMessage 兜底，整段原指令被追加到刚送达的输出之后
      // 17 秒处。IM 会话只该收到产出：user 指令条不再走兜底追加。
      const isImMirrorSession = Boolean(
        this.channelSessionSync?.getOpenClawSessionKeyForCoworkSession(sessionId).isChannelSession,
      );

      // IM 镜像会话的对账/替换基准同样滤掉指令条：full replace（本地为空的重建
      // 会话）若不过滤，entry 0 会随整批权威条目一起写回，把刚修掉的口子从另一条
      // 路径再开一遍。滤完一条不剩（历史里只有指令、没有产出）就什么都不做——
      // 不能拿空数组去 replace，那会把整个会话清空。
      const entriesToReconcile = isImMirrorSession
        ? authoritativeEntries.filter((entry) => entry.role !== 'user')
        : authoritativeEntries;
      if (entriesToReconcile.length === 0) {
        this.channelSyncCursor.set(sessionId, authoritativeEntries.length);
        return;
      }

      if (shouldReplaceLocalConversationWithCronHistory(localEntries, entriesToReconcile, runHistoryKey)) {
        this.store.replaceConversationMessages(
          sessionId,
          applyLocalTimestampsToEntries(entriesToReconcile, localEntries),
        );
        this.channelSyncCursor.set(sessionId, authoritativeEntries.length);
        this.notifySessionsChanged(sessionId);
        return;
      }

      const usedLocalMessageIds = new Set<string>();
      let didWrite = false;
      for (const authoritative of entriesToReconcile) {
        const indexedLocal = findCronRunHistoryLocalIndexMatch(
          authoritative,
          localEntries,
          usedLocalMessageIds,
          runHistoryKey,
        );
        if (indexedLocal) {
          usedLocalMessageIds.add(indexedLocal.id);
          const nextMetadata = {
            ...(indexedLocal.metadata ?? {}),
            ...(authoritative.metadata ?? {}),
          };
          if (
            indexedLocal.text !== authoritative.text
            || JSON.stringify(indexedLocal.metadata ?? {}) !== JSON.stringify(nextMetadata)
          ) {
            this.logAssistantModelLabel(
              'cron-history-reconcile',
              sessionId,
              indexedLocal.id,
              indexedLocal.metadata?.model as string | undefined,
              (authoritative.metadata as Record<string, unknown> | undefined)?.model as string | undefined
                ?? indexedLocal.metadata?.model as string | undefined,
              'match=indexed',
            );
            this.store.updateMessage(sessionId, indexedLocal.id, {
              content: authoritative.text,
              metadata: nextMetadata,
            });
            didWrite = true;
          }
          continue;
        }

        const matchingLocal = findCronRunHistoryLocalMatch(
          authoritative,
          localEntries,
          usedLocalMessageIds,
          runHistoryKey,
        );

        if (matchingLocal) {
          usedLocalMessageIds.add(matchingLocal.id);
          const nextMetadata = {
            ...(matchingLocal.metadata ?? {}),
            ...(authoritative.metadata ?? {}),
          };
          // pending 条被权威回灌条消费，flag 就地摘除：findCronRunHistoryLocalMatch
          // 匹配上 pending 意味着这一轮 run 的转录已经拿到，正文保留裸提示词、
          // runKey/entryIndex 从权威并进来 —— flag 再留着就是永生僵尸
          // （2026-11-06 钉钉 PC 端整日抖动的根因，见 activeCronRunsByRunKey
          // 的注释）。下次同步这条会走 match=indexed（runKey+entryIndex 已在），
          // 不再依赖 pending 支路。
          if (isPendingScheduledTaskRunEntry(matchingLocal)) {
            delete nextMetadata[PENDING_SCHEDULED_TASK_RUN_FLAG];
          }
          if (JSON.stringify(matchingLocal.metadata ?? {}) !== JSON.stringify(nextMetadata)) {
            this.logAssistantModelLabel(
              'cron-history-reconcile',
              sessionId,
              matchingLocal.id,
              matchingLocal.metadata?.model as string | undefined,
              (authoritative.metadata as Record<string, unknown> | undefined)?.model as string | undefined
                ?? matchingLocal.metadata?.model as string | undefined,
              'match=local',
            );
            this.store.updateMessage(sessionId, matchingLocal.id, {
              metadata: nextMetadata,
            });
            didWrite = true;
          }
          continue;
        }

        this.store.addMessage(sessionId, {
          type: authoritative.role,
          content: authoritative.text,
          metadata: {
            isStreaming: false,
            isFinal: true,
            ...(authoritative.metadata ?? {}),
          },
        });
        didWrite = true;
      }

      this.channelSyncCursor.set(sessionId, authoritativeEntries.length);
      if (didWrite) {
        this.notifySessionsChanged(sessionId);
      }
    } catch (error) {
      console.warn('[CronHistorySync] failed - sessionId:', sessionId, 'error:', error);
    }
  }

  /**
   * Reconcile local session messages with the authoritative gateway chat.history.
   *
   * This is the single source-of-truth sync method: after a turn completes,
   * it aligns the bounded OpenClaw history window with local user/assistant
   * messages, preserving any older local prefix outside that window. Tool
   * messages (tool_use, tool_result, system) are kept as-is because the
   * gateway does not expose them in chat.history.
   *
   * The reconciliation is idempotent — calling it multiple times produces
   * the same result.
   */
  private async reconcileWithHistory(
    sessionId: string,
    sessionKey: string,
    options?: { isFullSync?: boolean },
  ): Promise<void> {
    const client = this.gatewayClient;
    if (!client) {
      console.log('[Reconcile] no gateway client, skipping — sessionId:', sessionId);
      return;
    }

    // Skip reconciliation for main-window (managed) sessions — local store is
    // the source of truth; only channel/IM sessions need gateway reconciliation.
    if (isManagedSessionKey(sessionKey)) {
      return;
    }

    const limit = options?.isFullSync
      ? OpenClawRuntimeAdapter.FULL_HISTORY_SYNC_LIMIT
      : FINAL_HISTORY_SYNC_LIMIT;

    try {
      const history = await client.request<{ messages?: unknown[] }>('chat.history', {
        sessionKey,
        limit,
        maxChars: CHAT_HISTORY_TEXT_MAX_CHARS,
      }, { timeoutMs: 10_000 });
      if (!Array.isArray(history?.messages) || history.messages.length === 0) {
        console.log('[Reconcile] empty history — sessionId:', sessionId);
        this.channelSyncCursor.set(sessionId, 0);
        return;
      }

      // Update gateway history cursor for system message tracking
      this.gatewayHistoryCountBySession.set(sessionId, history.messages.length);

      // 同 syncCronRunHistory：这一窗 history 里有被引擎降级成占位符的消息时，
      // 权威条目缺失会让 tail alignment 错位，进而走 full replace 抹掉本地已正确
      // 落库的正文。整趟跳过，本地内容原样保留。
      if (historyHasDegradedAssistant(history.messages)) {
        console.warn(
          '[Reconcile] gateway history contains a degraded (oversized) message; skipping this sync to preserve local content.',
          `sessionId=${sessionId}`,
        );
        return;
      }

      // Sync system messages (reminders etc.)
      const previousHistoryCountKnown = this.gatewayHistoryCountBySession.has(sessionId);
      const previousHistoryCount = this.gatewayHistoryCountBySession.get(sessionId) ?? 0;
      this.syncSystemMessagesFromHistory(sessionId, history.messages, {
        previousCountKnown: previousHistoryCountKnown,
        previousCount: previousHistoryCount,
      });

      // Determine if this is a channel session (for Discord/QQ text normalization)
      const isChannel = this.channelSessionSync
        && !isManagedSessionKey(sessionKey)
        && this.channelSessionSync.isChannelSessionKey(sessionKey);
      const isDiscord = sessionKey.includes(':discord:');
      const isQQ = sessionKey.includes(':qqbot:');
      const isPopo = sessionKey.includes(':moltbot-popo:');
      const isFeishu = sessionKey.includes(':feishu:');

      // Platform flags for text normalization (shared by auth + local)
      const platformFlags: PlatformFlags = { isDiscord, isQQ, isPopo, isFeishu };

      if (isChannel) {
        this.syncChannelSessionModelOverride({
          coworkSessionId: sessionId,
          openClawSessionKey: sessionKey,
          state: extractChannelSessionModelStateFromHistory(history.messages),
        });
      }

      // Extract authoritative user/assistant entries from gateway history
      const authoritativeEntries: ReconciledConversationEntry[] = [];
      // **同一轮**里最近一条带真模型名的 assistant。
      //
      // 为什么要它：引擎的记账行（`model` 字段是 `delivery-mirror` /
      // `gateway-injected` 这类标记，不是模型名）在入口就被拦成 `model` 缺席，
      // 只留 `modelIsBookkeeping`（见 openclawHistory.ts 的 GatewayHistoryEntry）。
      // 若就此放过，这条 assistant 落库时 metadata 只有 usage 没有 model ——
      // 界面上的模型名整块不渲染（getMessageModelLabel 返回 null）。
      // 2026-11-13 钉钉私聊 0007ba52 现场：定时任务用 `message` 工具把结果投到
      // 钉钉，引擎侧落的正是记账行；同窗 13 条权威 assistant 里只有 entry=2 带
      // 真名，其余靠 applyReusableLocalModel 按**正文精确匹配**回填，那一条正文
      // 对不上（重插后正文也变过）就永久空白。
      //
      // 记账行与它前一条 assistant 属于同一个 run，模型必然相同 —— 借最近的真名
      // 是这一轮唯一可靠的来源。**遇到 user 条即重置**：跨轮借会把上一轮的模型名
      // 安到这一轮头上，显示错的比不显示更糟。
      let lastAssistantModel: string | undefined;
      for (const entry of extractGatewayHistoryEntries(history.messages)) {
        const role = entry.role;
        if (role !== 'user' && role !== 'assistant') continue;
        const text = normalizeEntryText(role, entry.text, platformFlags);
        const mediaMetadata = role === 'user' ? buildGatewayMediaMetadata(entry) : undefined;
        if ((!text && !mediaMetadata) || shouldSuppressHeartbeatText(role, text)) continue;
        if (role === 'user') {
          lastAssistantModel = undefined;
        }
        // Carry usage/model metadata for assistant messages and local media refs for user messages.
        let metadata: Record<string, unknown> | undefined;
        if (role === 'user') {
          metadata = mediaMetadata;
        } else if (
          role === 'assistant'
          && (entry.usage || entry.model || entry.modelIsBookkeeping)
        ) {
          metadata = {};
          if (entry.usage) {
            metadata.usage = {
              ...(entry.usage.input != null && { inputTokens: entry.usage.input }),
              ...(entry.usage.output != null && { outputTokens: entry.usage.output }),
            };
          }
          if (entry.model) {
            metadata.model = entry.model;
            lastAssistantModel = entry.model;
            this.logAssistantModelLabel(
              'history-reconcile',
              sessionId,
              null,
              undefined,
              entry.model,
              `entry=${authoritativeEntries.length + 1} gatewayHistory=${history.messages.length}`,
            );
          } else if (entry.modelIsBookkeeping && lastAssistantModel) {
            // 记账行：模型名被入口拦掉了，借同轮最近的真名。
            // 判据只认 `modelIsBookkeeping` —— 「引擎压根没给 model」是另一回事
            //（可能压根不是模型产出的行），不能凭空造一个名字出来。
            metadata.model = lastAssistantModel;
            this.logAssistantModelLabel(
              'history-reconcile',
              sessionId,
              null,
              undefined,
              lastAssistantModel,
              `entry=${authoritativeEntries.length + 1} gatewayHistory=${history.messages.length} reason=neighbor-assistant-model`,
            );
          }
        }
        authoritativeEntries.push({
          role: role as 'user' | 'assistant',
          text,
          ...(metadata && { metadata }),
          ...(entry.timestamp != null && { timestamp: entry.timestamp }),
        });
      }

      // For channel sessions, append file paths from "message" tool calls
      if (isChannel && authoritativeEntries.length > 0) {
        const sentFilePaths = extractSentFilePathsFromHistory(history.messages);
        if (sentFilePaths.length > 0) {
          const lastAssistantIdx = authoritativeEntries.findLastIndex(e => e.role === 'assistant');
          if (lastAssistantIdx >= 0) {
            const fileLinks = sentFilePaths
              .map((fp) => `[${path.basename(fp)}](${fp})`)
              .join('\n');
            authoritativeEntries[lastAssistantIdx] = {
              ...authoritativeEntries[lastAssistantIdx],
              text: `${authoritativeEntries[lastAssistantIdx].text}\n\n${fileLinks}`,
            };
          }
        }
      }

      if (authoritativeEntries.length === 0) {
        console.log('[Reconcile] no user/assistant entries in history — sessionId:', sessionId);
        this.channelSyncCursor.set(sessionId, 0);
        return;
      }

      // Collect local user/assistant messages for comparison
      // Apply the same normalization as authoritativeEntries so alignment
      // works even when local messages still carry raw platform prefixes.
      let localMessages = this.store.getRecentConversationMessages(sessionId, limit);
      let localEntries = buildLocalReconciledEntries(localMessages, platformFlags);

      // Fast path: if already in sync, skip. 「已同步」的判据必须认 cron 包装
      // 等价（本地裸提示词 pending 条 ≡ 引擎 `[cron:…]` 回灌条），否则带定时
      // 任务消息的 channel 会话永远判不同步，每轮都重写整段历史并触发一次
      // renderer 重载 —— 见 isSameReconciledEntryWithCronWrapper 的注释。
      // 这里刻意不再额外比一次 role/text：等价判据本身就包含「role+text 相等」，
      // 再要求字面相等等于把 cron 包装等价整个抵消掉。
      const isInSync = localEntries.length === authoritativeEntries.length
        && localEntries.every((entry, idx) =>
          isSameReconciledEntryWithCronWrapper(entry, authoritativeEntries[idx]),
        );

      // 方案 A（2026-11-12）：IM 播报型 cron 镜像会话里，本地恒比权威多出
      // 唤醒条（app 自己 surface 的任务提示词，引擎 IM transcript 里永远没有
      // 对应项）与本地独有尾部（半截 thinking/streaming 条等）。旧判据对这种
      // **结构性**差异永远判不同步，每次对账都 full replace 整窗重写：唤醒条
      // 被洗掉后 assistant/system 失去 user 分轮、堆成一块（钉钉私聊 b697a64e
      // 现场 local 100 → auth 43），独有尾巴再让此后每 10 秒刮一次重写风暴。
      // 「滤掉唤醒条 + 剥掉独有尾部后与权威逐条全等」= 权威内容已全部在本地，
      // 本地多出来的只是被认可的差异 —— 判稳跳过，库原样不动。
      // 判据细节见 isInSyncToleratingCronWakeAndLocalTail 的注释。
      const isInSyncToleratingDifferences = isInSyncToleratingCronWakeAndLocalTail(
        localEntries,
        authoritativeEntries,
      );

      if (isInSync || isInSyncToleratingDifferences) {
        console.log(
          '[Reconcile] already in sync — sessionId:', sessionId,
          'entries:', localEntries.length,
          isInSyncToleratingDifferences && !isInSync ? '(tolerating wake/local-only tail)' : '',
        );
        this.channelSyncCursor.set(sessionId, authoritativeEntries.length);
        return;
      }

      // Tail-alignment: find where the gateway window overlaps local history.
      let alignment = findTailAlignment(localEntries, authoritativeEntries);
      let tailState = getReconciliationTailState(localEntries, authoritativeEntries, alignment);

      // A bounded tail is enough for every steady-state poll. Only expand the
      // local transcript when a replacement is already necessary, otherwise a
      // gateway window of `limit` entries could truncate an older local prefix.
      if (!tailState?.isInSync && localMessages.length === limit) {
        const allLocalMessages = this.store.getAllConversationMessages(sessionId);
        if (allLocalMessages.length > localMessages.length) {
          console.debug(
            '[Reconcile] expanding local history before replacement — sessionId:', sessionId,
            'recent:', localMessages.length, 'all:', allLocalMessages.length,
          );
          localMessages = allLocalMessages;
          localEntries = buildLocalReconciledEntries(localMessages, platformFlags);
          alignment = findTailAlignment(localEntries, authoritativeEntries);
          tailState = getReconciliationTailState(localEntries, authoritativeEntries, alignment);
          // 展开成全量本地视图后重判一次稳态：bounded 视图可能恰好把唤醒条 /
          // 本地独有尾巴截在窗口外，看起来「多余」，展开后才能看到它们都是
          // 被认可的结构性差异（见 isInSyncToleratingCronWakeAndLocalTail）。
          if (isInSyncToleratingCronWakeAndLocalTail(localEntries, authoritativeEntries)) {
            console.log(
              '[Reconcile] already in sync (expanded view, tolerating wake/local-only tail) — sessionId:',
              sessionId, 'entries:', localEntries.length,
            );
            this.channelSyncCursor.set(sessionId, authoritativeEntries.length);
            return;
          }
        }
      }

      let entriesToStore: ReconciledConversationEntry[];

      if (tailState?.isInSync && alignment) {
        console.log(
          '[Reconcile] tail in sync — sessionId:', sessionId,
          'preserved:', alignment.localIdx, 'tail:', tailState.localTail.length,
          'authSkipped:', alignment.authIdx,
        );
        this.channelSyncCursor.set(sessionId, authoritativeEntries.length);
        return;
      }

      if (tailState && alignment) {
        // Gateway covers only the tail — preserve older local messages
        // Concat preserved prefix with authoritative tail
        entriesToStore = [
          ...localEntries.slice(0, alignment.localIdx),
          ...tailState.authoritativeTail,
        ];
        console.log(
          '[Reconcile] tail replace — sessionId:', sessionId,
          'preserved:', alignment.localIdx, 'auth:', tailState.authoritativeTail.length,
          'authSkipped:', alignment.authIdx,
          'total:', entriesToStore.length,
        );
      } else {
        // alignment.localIdx === 0 (gateway covers full range) or no overlap
        // In both cases: full replace to ensure dashboard consistency —— 但本地
        // 独有的**尾部**必须保住：它可能刚从另一条通道写进来、还来不及进 gateway
        // 的 history（2026-10-13 客户机实证：同一会话点「重试」走的是
        // `lobsterai: webchat` 通道，永远不在钉钉 session 的 gateway history 里，
        // 全量替换把刚出现的内容几秒后抹回一小时前 —— 判据与边界见
        // collectLocalOnlyTailEntries）。
        const localOnlyTail = collectLocalOnlyTailEntries(authoritativeEntries, localEntries);
        entriesToStore = localOnlyTail.length > 0
          ? [...authoritativeEntries, ...localOnlyTail]
          : authoritativeEntries;
        console.log(
          '[Reconcile] full replace — sessionId:', sessionId,
          'local:', localEntries.length, '→ auth:', authoritativeEntries.length,
          'alignIdx:', alignment?.localIdx ?? -1,
          'preservedLocalTail:', localOnlyTail.length,
        );
      }

      // Neither branch above can see the「定时任务已发起」message the app wrote
      // itself: the engine's transcript has no counterpart for it (the task was
      // not sent in this conversation — the delivery mirror only carries the
      // result), so tail alignment never matches it and both branches drop it.
      // Merge it back so the task message the user just watched appear does not
      // vanish the moment the run settles.
      //
      // isRunActive：只插回「run 还在飞」的 pending（见 activeCronRunsByRunKey
      // 的注释）。2026-11-06 之前这里无条件插回，早已 finished 的僵尸 pending
      // （本地恒比权威多 13 条）让对齐点恒 -1，每 10 秒一次 full replace +
      // renderer reloadActive，钉钉 PC 端整日抖动 —— 手机端不走本地渲染链，
      // 所以只有 PC 抖。
      entriesToStore = mergePendingScheduledTaskRunEntries(entriesToStore, localEntries, {
        isRunActive: (runKey, timestamp) => this.isCronRunActive(runKey, sessionId, timestamp),
      });

      this.store.replaceConversationMessages(sessionId, applyLocalTimestampsToEntries(entriesToStore, localEntries));
      this.channelSyncCursor.set(sessionId, authoritativeEntries.length);

      // Notify renderer to refresh
      this.notifySessionsChanged(sessionId);
    } catch (error) {
      console.warn('[Reconcile] failed — sessionId:', sessionId, 'error:', error);
    }
  }

  private async syncLatestChannelUserMessage(sessionId: string, sessionKey: string): Promise<void> {
    const client = this.gatewayClient;
    if (!client) {
      console.log('[ChannelSync] no gateway client, skipping latest channel user sync');
      return;
    }

    const history = await client.request<{ messages?: unknown[] }>('chat.history', {
      sessionKey,
      limit: FINAL_HISTORY_SYNC_LIMIT,
      maxChars: CHAT_HISTORY_TEXT_MAX_CHARS,
    }, { timeoutMs: 10_000 });
    if (!Array.isArray(history?.messages) || history.messages.length === 0) {
      this.channelSyncCursor.set(sessionId, 0);
      return;
    }

    this.markGatewayHistoryWindowConsumed(sessionId, history.messages);
    this.syncChannelUserMessages(
      sessionId,
      history.messages,
      true,
      sessionKey.includes(':discord:'),
      sessionKey.includes(':qqbot:'),
      sessionKey.includes(':moltbot-popo:'),
      sessionKey.includes(':feishu:'),
    );
  }

  private async syncFinalAssistantWithHistory(
    sessionId: string,
    turn: ActiveTurn,
    options: {
      requireActiveTurn?: boolean;
      suppressPlanModeWrapping?: boolean;
    } = {},
  ): Promise<void> {
    console.debug('[OpenClawRuntime] syncFinalAssistant — sessionId:', sessionId);
    const client = this.gatewayClient;
    if (!client) {
      console.debug('[OpenClawRuntime] syncFinalAssistant — no gateway client, skipping');
      turn.finalHistorySyncErrored = true;
      return;
    }

    try {
      const retryDelaysMs = [0, 120, 250, 500];
      let historyMessages: unknown[] | null = null;
      let canonicalText = '';
      // 本轮正文在引擎侧的真实时刻，落库时回填，别让界面把耗时算成 0（见 helper）。
      let canonicalAssistantTimestamp: number | undefined;
      let isChannel = false;

      for (const delayMs of retryDelaysMs) {
        if (
          options.requireActiveTurn
          && (
            this.activeTurns.get(sessionId) !== turn
            || turn.stopRequested
          )
        ) {
          console.debug('[OpenClawRuntime] syncFinalAssistant — inactive turn, skipping');
          return;
        }
        if (delayMs > 0) {
          await sleep(delayMs);
        }

        const history = await client.request<{ messages?: unknown[] }>('chat.history', {
          sessionKey: turn.sessionKey,
          limit: FINAL_HISTORY_SYNC_LIMIT,
          maxChars: CHAT_HISTORY_TEXT_MAX_CHARS,
        }, { timeoutMs: 8_000 });
        if (
          options.requireActiveTurn
          && (
            this.activeTurns.get(sessionId) !== turn
            || turn.stopRequested
          )
        ) {
          console.debug('[OpenClawRuntime] syncFinalAssistant — turn stopped during history request');
          return;
        }
        const msgCount = Array.isArray(history?.messages) ? history.messages.length : 0;
        console.debug('[OpenClawRuntime] syncFinalAssistant — chat.history returned', msgCount, 'messages');
        if (!Array.isArray(history?.messages) || history.messages.length === 0) {
          this.gatewayHistoryCountBySession.set(sessionId, 0);
          continue;
        }

        historyMessages = history.messages;
        logThinkingDiagnostic(
          'history-final-reconcile',
          `sessionId=${sessionId}`,
          `attemptDelayMs=${delayMs}`,
          `messages=${history.messages.length}`,
          summarizeCurrentTurnThinkingHistoryForDiagnostics(history.messages),
        );
        const previousHistoryCountKnown = this.gatewayHistoryCountBySession.has(sessionId);
        const previousHistoryCount = this.gatewayHistoryCountBySession.get(sessionId) ?? 0;
        this.syncSystemMessagesFromHistory(sessionId, history.messages, {
          previousCountKnown: previousHistoryCountKnown,
          previousCount: previousHistoryCount,
        });

        isChannel = Boolean(
          this.channelSessionSync
          && !isManagedSessionKey(turn.sessionKey)
          && this.channelSessionSync.isChannelSessionKey(turn.sessionKey)
        );
        if (isChannel) {
          const latestOnly = this.reCreatedChannelSessionIds.has(sessionId);
          this.syncChannelUserMessages(sessionId, history.messages, latestOnly, turn.sessionKey.includes(':discord:'), turn.sessionKey.includes(':qqbot:'), turn.sessionKey.includes(':moltbot-popo:'), turn.sessionKey.includes(':feishu:'));
        }

        if (!this.isCurrentTurnToken(sessionId, turn.turnToken)) {
          console.debug('[OpenClawRuntime] syncFinalAssistant — stale turn token, skipping');
          return;
        }

        this.syncToolResultsFromHistory(sessionId, turn, history.messages);
        const historyToolWork = inspectCurrentTurnToolWork(history.messages);
        turn.lastHistoryHadToolWork = historyToolWork.hasToolWork;
        turn.lastHistoryToolResultCharCount = historyToolWork.toolResultChars;

        // Use turn-aware extraction for ALL session types.
        // The previous non-channel backward scan could return stale assistant text
        // from a prior turn when the gateway rejected the current run (empty final).
        const rawCanonicalText = extractCurrentTurnAssistantText(history.messages);
        // 引擎把本轮某条 assistant 降级成占位符（单条 UTF-8 > 128KB，
        // 见 openclawHistory 的 CHAT_HISTORY_DEGRADED_SENTINELS）时，这一轮的
        // history 正文是**残缺**的：拼出来的最多只是后半截。拿它覆盖已落库的
        // 完整正文等于把用户的内容截短，所以整轮放弃 —— 走下面
        // `if (!canonicalText) return` 保住落库原文。2026-11-07 比赛助手实测：
        // kimi-k3 一轮 182632 字符，history 里只剩 41 字符占位符，
        // `updating last segment: 182632 -> 41` 把正文永久改写。
        const turnHistoryDegraded = currentTurnHasDegradedAssistant(history.messages);
        // chat.history 是原始 transcript，模型写成正文的工具调用 XML 还在里面
        // （引擎的显示投影剥掉了它，所以 chat.final 才是空的）。不在这剥一层，
        // `</minimax:tool_call>` 这类残渣会跟着正文落库、一路漏到界面上。
        canonicalText = turnHistoryDegraded
          ? ''
          : stripToolCallXmlFromAssistantText(rawCanonicalText);
        // 降级也算「历史里本轮确有 assistant 原文」：只是正文被引擎顶掉了，
        // 不能当成静默完成（那条路会把已落库的回复删掉）。
        if (rawCanonicalText.trim() || turnHistoryDegraded) {
          turn.finalHistorySawAssistantText = true;
        }

        if (!canonicalText && historyTailLooksLikeContextMaintenance(history.messages)) {
          turn.hasContextMaintenanceTool = true;
          console.debug('[OpenClawRuntime] detected context maintenance from final history tail.');
          break;
        }

        if (canonicalText) {
          canonicalAssistantTimestamp = extractLastAssistantTimestampInTurn(history.messages);
          break;
        }
      }

      if (historyMessages) {
        // 读到历史了 —— 本轮兜底不再是「没跑成」，把失败标志清掉（同一轮里
        // handleChatFinal 与 deferred completion 会各调一次本函数）。
        turn.finalHistorySyncErrored = false;
        // Preserve OpenClaw's assistant/tool ordering instead of collapsing all
        // reasoning from the turn into one trailing message. This also runs for
        // thinking-only turns that have no canonical visible text.
        collectGeneratedSkillCatalogReadIds(historyMessages).forEach(toolCallId => (
          turn.generatedSkillCatalogReadToolCallIds.add(toolCallId)
        ));
        this.thinkingController.reconcile(
          sessionId,
          turn,
          sanitizeGeneratedSkillCatalogThinkingHistory(historyMessages) as unknown[],
          true,
        );
      }

      if (!historyMessages || !canonicalText) {
        console.debug('[OpenClawRuntime] syncFinalAssistant — no canonical text found');
        return;
      }

      // For channel sessions, append file paths from "message" tool calls as clickable links
      if (isChannel) {
        const sentFilePaths = extractSentFilePathsFromHistory(historyMessages);
        if (sentFilePaths.length > 0) {
          console.debug('[OpenClawRuntime] syncFinalAssistant — found sent file paths:', sentFilePaths);
          const fileLinks = sentFilePaths
            .map((fp) => `[${path.basename(fp)}](${fp})`)
            .join('\n');
          canonicalText = `${canonicalText}\n\n${fileLinks}`;
        }
      }

      if (turn.planMode && !options.suppressPlanModeWrapping) {
        canonicalText = ensurePlanModeProposedPlanBlock(canonicalText);
      }

      console.debug('[OpenClawRuntime] syncFinalAssistant — canonicalText.length:', canonicalText.length);

      // For managed sessions: extract the last assistant segment directly from history
      // instead of using committedAssistantText for prefix slicing.
      // committedAssistantText is built from streaming data which may have been corrupted
      // by the gateway's appendUniqueSuffix overlap detection.
      let canonicalSegmentText = isManagedSessionKey(turn.sessionKey)
        ? extractLastAssistantSegmentInTurn(historyMessages!)
        : this.resolveAssistantSegmentText(turn, canonicalText);
      if (turn.planMode && !options.suppressPlanModeWrapping) {
        canonicalSegmentText = ensurePlanModeProposedPlanBlock(canonicalSegmentText);
      }
      console.debug('[Debug:syncFinal] canonicalSegmentText length:', canonicalSegmentText.length,
        'committed.length:', turn.committedAssistantText.length,
        'segment:', canonicalSegmentText.slice(0, 80));
      turn.currentText = canonicalText;
      turn.currentAssistantSegmentText = canonicalSegmentText;

      if (!canonicalSegmentText) {
        return;
      }

      if (!turn.planMode) {
        this.removeRedundantFinalPrefixSegment(sessionId, turn.assistantMessageId, canonicalSegmentText);
      }

      if (!turn.assistantMessageId) {
        const committedMessageId = this.reuseCommittedAssistantMessage(sessionId, turn, canonicalSegmentText);
        if (committedMessageId) {
          turn.assistantMessageId = committedMessageId;
          return;
        }

        const reusedMessageId = this.reuseFinalAssistantMessage(sessionId, canonicalSegmentText, turn.model);
        if (reusedMessageId) {
          turn.assistantMessageId = reusedMessageId;
          return;
        }

        const assistantMessage = this.store.addMessage(sessionId, {
          type: 'assistant',
          content: canonicalSegmentText,
          metadata: this.buildFinalAssistantMetadata(
            sessionId,
            null,
            turn.model || this.resolveCurrentModelForSession(sessionId),
          ),
        }, canonicalAssistantTimestamp);
        turn.assistantMessageId = assistantMessage.id;
        this.emit('message', sessionId, assistantMessage);
        return;
      }

      const session = this.store.getSession(sessionId);
      const currentMessage = session?.messages.find((message) => message.id === turn.assistantMessageId);
      const currentText = currentMessage?.content.trim() ?? '';
      const finalMetadata = this.buildFinalAssistantMetadata(
        sessionId,
        turn.assistantMessageId,
        turn.model || this.resolveCurrentModelForSession(sessionId),
      );
      if (canonicalSegmentText === currentText) {
        // Content matches but renderer may not have received the last throttled update.
        // Force-emit so the UI shows the final text.
        this.store.updateMessage(sessionId, turn.assistantMessageId, {
          metadata: finalMetadata,
        });
        this.emit('messageUpdate', sessionId, turn.assistantMessageId, canonicalSegmentText, finalMetadata);
        return;
      }

      console.debug('[Debug:syncFinal] updating last segment:', currentText.length, '->', canonicalSegmentText.length);
      this.store.updateMessage(sessionId, turn.assistantMessageId, {
        content: canonicalSegmentText,
        metadata: finalMetadata,
      });
      this.emit('messageUpdate', sessionId, turn.assistantMessageId, canonicalSegmentText, finalMetadata);
    } catch (error) {
      console.warn('[OpenClawRuntime] chat.history sync after final failed:', error);
      // 兜底没跑成 —— 调用方据此把「空」判成故障而不是静默完成（见
      // ActiveTurn.finalHistorySyncErrored）。
      turn.finalHistorySyncErrored = true;
    }
  }

  private collectChannelHistoryEntries(
    historyMessages: unknown[],
    isDiscord: boolean,
    isQQ: boolean,
    isPopo: boolean = false,
    isFeishu: boolean = false,
  ): ChannelHistorySyncEntry[] {
    const historyEntries: ChannelHistorySyncEntry[] = [];
    for (const message of historyMessages) {
      const entry = extractGatewayHistoryEntries([message])[0];
      if (!entry) continue;
      const role = entry.role;
      if (role !== 'user' && role !== 'assistant') continue;
      let text = entry.text.trim();
      // POPO's moltbot-popo plugin converts newlines to HTML break tags (<br />),
      // causing raw <br /> to appear in the UI and AI conversation.
      if (isPopo) text = text.replace(/<br\s*\/?>/gi, '\n');
      if (isPopo && role === 'user') text = stripPopoSystemHeader(text);
      if (isDiscord) text = stripDiscordMentions(text);
      if (isQQ && role === 'user') text = stripQQBotSystemPrompt(text);
      if (isFeishu && role === 'user') text = stripFeishuSystemHeader(text);
      const metadata = role === 'user' ? buildGatewayMediaMetadata(entry) : undefined;
      if ((text || metadata) && !shouldSuppressHeartbeatText(role, text)) {
        historyEntries.push({
          role: role as 'user' | 'assistant',
          text,
          ...(typeof entry.timestamp === 'number' ? { timestamp: entry.timestamp } : {}),
          ...(metadata ? { metadata } : {}),
        });
      }
    }
    return historyEntries;
  }

  private collectLocalChannelEntries(sessionId: string): ChannelHistorySyncEntry[] {
    const session = this.store.getSession(sessionId);
    if (!session) return [];

    const localEntries: ChannelHistorySyncEntry[] = [];
    for (const msg of session.messages) {
      if (msg.type !== 'user' && msg.type !== 'assistant') continue;
      const text = msg.content.trim();
      const mediaKey = getLocalMediaAttachmentsKey(msg.metadata);
      if (!text && !mediaKey) continue;
      localEntries.push({ role: msg.type, text, metadata: msg.metadata });
    }
    return localEntries;
  }

  private computeChannelHistoryFirstNewIndex(
    localEntries: ChannelHistorySyncEntry[],
    historyEntries: ChannelHistorySyncEntry[],
    cursor: number,
  ): { firstNewIdx: number; strategy: string } {
    if (localEntries.length === 0) {
      return { firstNewIdx: 0, strategy: 'empty-local' };
    }

    // `chat.history` is byte-bounded in OpenClaw, so the returned window can slide
    // long before it reaches our requested count. Match the local tail against the
    // current history prefix to find the continuation point without trusting length.
    const maxOverlap = Math.min(localEntries.length, historyEntries.length);
    for (let overlap = maxOverlap; overlap > 0; overlap -= 1) {
      let matched = true;
      for (let idx = 0; idx < overlap; idx += 1) {
        const localEntry = localEntries[localEntries.length - overlap + idx];
        const historyEntry = historyEntries[idx];
        if (!isSameChannelHistoryEntry(localEntry, historyEntry)) {
          matched = false;
          break;
        }
      }
      if (matched) {
        return { firstNewIdx: overlap, strategy: 'tail-overlap' };
      }
    }

    let lastLocalUserIdx = -1;
    for (let idx = localEntries.length - 1; idx >= 0; idx -= 1) {
      if (localEntries[idx].role === 'user') {
        lastLocalUserIdx = idx;
        break;
      }
    }

    if (lastLocalUserIdx >= 0) {
      const lastLocalUser = localEntries[lastLocalUserIdx];
      let prevLocalUserText: string | undefined;
      for (let idx = lastLocalUserIdx - 1; idx >= 0; idx -= 1) {
        if (localEntries[idx].role === 'user') {
          prevLocalUserText = localEntries[idx].text;
          break;
        }
      }

      for (let idx = historyEntries.length - 1; idx >= 0; idx -= 1) {
        if (historyEntries[idx].role !== 'user' || historyEntries[idx].text !== lastLocalUser.text) {
          continue;
        }
        if (prevLocalUserText !== undefined && idx > 0) {
          let prevHistUserText: string | undefined;
          for (let histIdx = idx - 1; histIdx >= 0; histIdx -= 1) {
            if (historyEntries[histIdx].role === 'user') {
              prevHistUserText = historyEntries[histIdx].text;
              break;
            }
          }
          if (prevHistUserText !== prevLocalUserText) {
            continue;
          }
        }
        return { firstNewIdx: idx + 1, strategy: 'last-user-anchor' };
      }
    }

    // When cursor > 0, tail-overlap and last-user-anchor (above) are the correct
    // content-based strategies for detecting a sliding history window.  If both
    // failed the mismatch is caused by duplicates in the local store, not by
    // genuinely new gateway messages.  Trust the cursor — it was set to
    // historyEntries.length at the end of the previous sync — instead of falling
    // through to forward-match, which can produce wildly wrong firstNewIdx values
    // when local entries are polluted (causing either an infinite re-sync loop
    // when cursor == historyEntries.length, or a burst of old messages being
    // re-synced when cursor < historyEntries.length).
    //
    // forward-match is still used when cursor == 0 (initial sync / after restart)
    // because there is no cursor history to rely on.
    if (cursor > 0) {
      if (cursor >= historyEntries.length) {
        return { firstNewIdx: historyEntries.length, strategy: 'cursor-stable' };
      }
      return { firstNewIdx: cursor, strategy: 'cursor-fallback' };
    }

    let localIdx = 0;
    let forwardFirstNewIdx = 0;
    for (let idx = 0; idx < historyEntries.length; idx += 1) {
      if (localIdx < localEntries.length && isSameChannelHistoryEntry(historyEntries[idx], localEntries[localIdx])) {
        localIdx += 1;
        forwardFirstNewIdx = idx + 1;
      }
    }
    if (forwardFirstNewIdx > 0) {
      return { firstNewIdx: forwardFirstNewIdx, strategy: 'forward-match' };
    }

    if (historyEntries.length < cursor) {
      return { firstNewIdx: 0, strategy: 'history-rewrite' };
    }

    return {
      firstNewIdx: Math.min(cursor, historyEntries.length),
      strategy: 'cursor-fallback',
    };
  }

  /**
   * Sync user messages from gateway chat.history that haven't been added to the local store yet.
   * Used for channel-originated sessions (e.g. Telegram) where user messages arrive via the
   * gateway rather than the LobsterAI UI.
   *
   * Called at the start of a new turn (via prefetchChannelUserMessages) so that user messages
   * appear before the assistant's streaming response. Both chat and agent events are buffered
   * during prefetch, so the replay order matches direct cowork sessions.
   *
   * Reconciles against the local tail instead of trusting history length/cursor alone,
   * because OpenClaw's `chat.history` window can slide due to byte limits well before
   * the requested message count is reached.
   */
  private syncChannelUserMessages(sessionId: string, historyMessages: unknown[], latestOnly = false, isDiscord = false, isQQ = false, isPopo = false, isFeishu = false): void {
    const historyEntries = this.collectChannelHistoryEntries(historyMessages, isDiscord, isQQ, isPopo, isFeishu);

    const cursor = this.channelSyncCursor.get(sessionId) ?? 0;

    // When latestOnly is true (e.g. session re-created after deletion),
    // only sync the last user message — the one that triggered this turn.
    // Advance cursor to end so subsequent syncs don't replay old history.
    if (latestOnly) {
      if (historyEntries.length > 0) {
        const lastUser = [...historyEntries].reverse().find((entry) => entry.role === 'user');
        if (lastUser) {
          // Dedup: skip if this message already exists locally
          const session = this.store.getSession(sessionId);
          // 引擎把 cron 提示词包成 `[cron:<id> <name>] <prompt>` 再追加时间块与
          // 无人值守前言后才放进 run 的历史，而 app 在 run 一开始就把裸提示词
          // surface 进了同一个会话。精确比对认不出这是同一条，于是每轮 run 都会
          // 并排留下两条 user 消息 —— 渲染层剥掉 `[cron:…]` 前缀后两条长得一模
          // 一样，用户看到的就是「任务消息发了两遍」。按提示词本体认。
          const existingUser = session?.messages.find(
            (m: CoworkMessage) => m.type === 'user'
              && (m.content.trim() === lastUser.text || isCronPromptCoveredBy(lastUser.text, m.content)),
          );
          if (existingUser) {
            if (getLocalMediaAttachmentsKey(existingUser.metadata) !== getLocalMediaAttachmentsKey(lastUser.metadata)) {
              const nextMetadata = {
                ...(existingUser.metadata ?? {}),
                ...(lastUser.metadata ?? {}),
              };
              this.store.updateMessage(sessionId, existingUser.id, { metadata: nextMetadata });
              this.emit('messageUpdate', sessionId, existingUser.id, existingUser.content, nextMetadata);
            }
          } else {
            const userMessage = this.store.addMessage(sessionId, {
              type: 'user',
              content: lastUser.text,
              metadata: lastUser.metadata ?? {},
            }, lastUser.timestamp);
            this.emit('message', sessionId, userMessage);
          }
        }
      }
      this.channelSyncCursor.set(sessionId, historyEntries.length);
      return;
    }

    const localEntries = this.collectLocalChannelEntries(sessionId);
    const { firstNewIdx } = this.computeChannelHistoryFirstNewIndex(localEntries, historyEntries, cursor);

    // Sync user messages from gateway history.
    // Only sync user messages here — assistant messages are already added by the
    // real-time streaming pipeline (handleChatDelta / handleAgentEvent) and by
    // syncFinalAssistantWithHistory's own addMessage/updateMessage logic.
    //
    // When syncing a user message, check whether the corresponding assistant response
    // was already created locally (e.g. due to prefetch timeout where the assistant
    // streamed before user messages were synced). If so, use insertMessageBeforeId
    // to place the user message before the assistant — preserving correct chronological
    // order. This handles the race condition where gateway chat.history lags behind
    // the real-time streaming events.
    // Collect all user message indices that need syncing:
    // 1. Normal: user messages from firstNewIdx onwards (definitely new, no dedup)
    // 2. Repair: user messages before firstNewIdx that are missing locally
    //    (can happen when computeChannelHistoryFirstNewIndex's forward-match
    //    strategy matches the assistant but skips the preceding user message)
    const currentSession = this.store.getSession(sessionId);

    // Build a count-based map of local user texts for the repair range.
    // A simple Set<text> is wrong because users can send the same text
    // multiple times (e.g. "你好" in turn 1 and turn 4) — the Set would
    // dedup the second occurrence.  A count map tracks how many times each
    // text already exists locally so we only add genuinely missing entries.
    const localUserTextCounts = new Map<string, number>();
    if (currentSession) {
      for (const msg of currentSession.messages) {
        if (msg.type === 'user') {
          const text = msg.content.trim();
          localUserTextCounts.set(text, (localUserTextCounts.get(text) ?? 0) + 1);
        }
      }
    }

    const userIndicesToSync: number[] = [];
    // Normal range: from firstNewIdx onwards — these are definitively new messages
    // identified by the reconciliation algorithm, sync unconditionally.
    for (let i = firstNewIdx; i < historyEntries.length; i++) {
      if (historyEntries[i].role === 'user') {
        userIndicesToSync.push(i);
      }
    }
    // Repair range: before firstNewIdx, check for entries missing locally.
    // Use count-based matching: consume one local occurrence per history entry.
    // Entries with no remaining local count are missing and need to be synced.
    const repairCounts = new Map(localUserTextCounts);
    for (let i = 0; i < firstNewIdx; i++) {
      if (historyEntries[i].role !== 'user') continue;
      const remaining = repairCounts.get(historyEntries[i].text) ?? 0;
      if (remaining > 0) {
        repairCounts.set(historyEntries[i].text, remaining - 1);
      } else {
        userIndicesToSync.push(i);
      }
    }

    for (const idx of userIndicesToSync) {
      const entry = historyEntries[idx];

      // Find the next assistant entry in history after this user entry, then
      // look for a matching local assistant message. If found, insert the user
      // message before it to maintain correct chronological order.
      let insertBeforeId: string | null = null;
      if (currentSession) {
        for (let j = idx + 1; j < historyEntries.length; j++) {
          if (historyEntries[j].role !== 'assistant') continue;
          const assistantText = historyEntries[j].text;
          // Match by content prefix — local text may be segmented or truncated
          const matchPrefix = assistantText.slice(0, 100);
          const localMatch = currentSession.messages.find(
            (m: CoworkMessage) => m.type === 'assistant' && m.content.trim().startsWith(matchPrefix),
          );
          if (localMatch) {
            insertBeforeId = localMatch.id;
          }
          break;
        }
      }

      let userMessage;
      if (insertBeforeId) {
        userMessage = this.store.insertMessageBeforeId(sessionId, insertBeforeId, {
          type: 'user',
          content: entry.text,
          metadata: entry.metadata ?? {},
        }, entry.timestamp);
        console.debug('[syncChannelUserMessages] inserted user message before assistant, sessionId:', sessionId);
      } else {
        userMessage = this.store.addMessage(sessionId, {
          type: 'user',
          content: entry.text,
          metadata: entry.metadata ?? {},
        }, entry.timestamp);
      }
      this.emit('message', sessionId, userMessage);
    }

    this.channelSyncCursor.set(sessionId, historyEntries.length);
  }

  private getUserMessageCount(sessionId: string): number {
    const session = this.store.getSession(sessionId);
    if (!session) return 0;
    return session.messages.filter((m: CoworkMessage) => m.type === 'user').length;
  }

  /**
   * Sync full conversation history for a newly discovered channel session.
   * Adds both user and assistant messages to the local CoworkStore in order.
   * Skipped if the session has already been fully synced.
   *
   * Uses position-based matching to avoid false dedup of identical-content messages.
   */

  private async syncFullChannelHistory(sessionId: string, sessionKey: string): Promise<void> {
    if (this.fullySyncedSessions.has(sessionId)) return;
    this.fullySyncedSessions.add(sessionId);

    try {
      await this.syncSessionHistoryFromGateway(sessionId, sessionKey, { isFullSync: true });
    } catch (error) {
      console.error('[ChannelSync] syncFullChannelHistory: error:', error);
      // Remove from synced set so retry is possible
      this.fullySyncedSessions.delete(sessionId);
    }
  }

  /**
   * Incremental sync for an already-known channel session.
   * Delegates to reconcileWithHistory which handles diff and update.
   */
  private async incrementalChannelSync(sessionId: string, sessionKey: string): Promise<void> {
    // 重建会话先补最新一条 user 消息（保持原有意图：不把重建前的历史灌回来），
    // 但**不能就此 return**。该标记只由 cleanupSessionTurn / onSessionDeleted 清除，
    // 而渠道 run 的终态事件不保证到达 app 侧；标记一旦残留，这里就会永久只同步
    // user 消息 —— 助手回复再无增量来路，界面停在上一条 user 消息不动，直到某个
    // 全量路径（如 cron 投递）把整轮一次性补齐。这正是「整轮跑完才一次性冒出」。
    if (this.reCreatedChannelSessionIds.has(sessionId)) {
      // 正常流程下该标记应在 cleanupSessionTurn 里清掉；一旦这里持续命中，
      // 就说明渠道 run 的终态事件没到达 app、标记残留了（本次 bug 的直接证据）。
      console.log('[ChannelSync] incremental sync in re-created session mode — sessionId:', sessionId);
      await this.syncLatestChannelUserMessage(sessionId, sessionKey);
    }

    await this.syncSessionHistoryFromGateway(sessionId, sessionKey);
  }

  /**
   * 给渠道会话注册引擎侧的「会话消息订阅」。
   *
   * 引擎（gateway/server-chat）投递 chat/agent 事件时，投递目标由
   * `deliverySessionKeys.flatMap(k => [...sessionMessageSubscribers.get(k)])` 决定：
   * 没有订阅者的连接拿不到任何实时事件。本地会话是 app 自己发起的 run，走
   * control-ui 可见路径；渠道会话（钉钉等）的 run 由 connector 发起，不在那条
   * 路径上，而 app 历史上从未调用过 sessions.messages.subscribe —— 于是 app 侧
   * 对渠道会话完全没有实时通道，只能等每 CHANNEL_POLL_INTERVAL_MS 一轮的历史
   * 同步。这正是「消息不逐条出现、整轮跑完才一次性冒出、也没有加载中状态」。
   *
   * 幂等：同一 sessionKey 只订阅一次；失败时移出集合，下一轮轮询会重试。
   */
  private ensureChannelMessageSubscription(sessionKey: string): void {
    if (!sessionKey) return;
    if (this.subscribedChannelMessageKeys.has(sessionKey)) return;
    const client = this.gatewayClient;
    if (!client) return;
    this.subscribedChannelMessageKeys.add(sessionKey);
    void client.request('sessions.messages.subscribe', { key: sessionKey }, {
      timeoutMs: OpenClawRuntimeAdapter.GATEWAY_SESSION_SUBSCRIBE_TIMEOUT_MS,
    })
      .then((result) => {
        // 必须检查引擎的确认位：RPC 返回不等于订阅生效（权限、key 不合法等都会
        // 让引擎回 subscribed:false）。不检查就会打出「已订阅」的假成功日志。
        if ((result as { subscribed?: boolean } | undefined)?.subscribed !== true) {
          this.subscribedChannelMessageKeys.delete(sessionKey);
          console.warn(
            '[ChannelSync] channel session message subscription NOT confirmed:',
            sessionKey,
            JSON.stringify(result),
          );
          return;
        }
        console.log('[ChannelSync] subscribed to channel session message events:', sessionKey);
      })
      .catch((error) => {
        this.subscribedChannelMessageKeys.delete(sessionKey);
        console.warn('[ChannelSync] failed to subscribe to channel session message events:', sessionKey, error);
      });
  }

  /**
   * Trigger an immediate incremental sync after a channel session turn completes,
   * so that the renderer sees the latest messages without waiting for the next poll.
   */
  private syncChannelAfterTurn(sessionId: string, sessionKey: string): void {
    if (!this.channelSessionSync || !sessionKey) return;
    if (!this.channelSessionSync.isChannelSessionKey(sessionKey)) return;
    if (!this.fullySyncedSessions.has(sessionId)) return;

    void this.syncSessionHistoryFromGateway(sessionId, sessionKey).catch((err) => {
      console.warn('[ChannelSync] post-turn incremental sync failed for', sessionKey, err);
    });
  }

  private cleanupSessionTurn(sessionId: string): void {
    const turn = this.activeTurns.get(sessionId);
    if (turn) {
      // Clear client-side timeout watchdog
      if (turn.timeoutTimer) {
        clearTimeout(turn.timeoutTimer);
        turn.timeoutTimer = undefined;
      }
      if (turn.lifecycleEndFallbackTimer) {
        clearTimeout(turn.lifecycleEndFallbackTimer);
        turn.lifecycleEndFallbackTimer = undefined;
      }
      if (turn.planModeSafetyRecoveryTimer) {
        clearTimeout(turn.planModeSafetyRecoveryTimer);
        turn.planModeSafetyRecoveryTimer = undefined;
      }
      // 限流轮的延迟重驱定时器（见 scheduleTurnRecoveryReDrive）。走到这里说明
      // turn 已经结束/被顶掉，等待中的那一轮不能复活。
      if (turn.turnRecoveryTimer) {
        clearTimeout(turn.turnRecoveryTimer);
        turn.turnRecoveryTimer = undefined;
      }
      if (turn.finalCompletionTimer) {
        clearTimeout(turn.finalCompletionTimer);
        turn.finalCompletionTimer = undefined;
        turn.finalCompletionRunId = undefined;
        turn.finalCompletionFlushOnLifecycleEnd = undefined;
        turn.finalCompletionAllowLateContinuation = undefined;
      }
      if (turn.hasContextMaintenanceTool || turn.hasContextCompactionEvent || turn.pendingRecoverableFollowup || turn.pendingOpenClawRetry) {
        this.emitContextMaintenance(sessionId, false);
      }
      // The compaction end event can be dropped when the run closes first
      // (late agent events for closed runs are discarded), which would leave
      // the persisted compaction message spinning forever.
      const compactionMessage = this.getSessionMessage(sessionId, turn.contextCompactionMessageId);
      if (compactionMessage?.metadata?.status === ContextCompactionStatus.Running) {
        this.updateContextCompactionMessage(sessionId, turn, ContextCompactionStatus.Failed, Date.now());
        console.warn(
          `[OpenClawRuntime] finalized a running context compaction message as failed during turn cleanup for session ${sessionId}.`,
        );
      }
      // Cancel any pending throttled messageUpdate timer for this turn
      if (turn.assistantMessageId) {
        this.clearPendingMessageUpdate(turn.assistantMessageId);
        this.lastMessageUpdateEmitTime.delete(turn.assistantMessageId);
        this.clearPendingStoreUpdate(turn.assistantMessageId);
        this.lastStoreUpdateTime.delete(turn.assistantMessageId);
      }
      this.turnHistorySync.clearSession(sessionId);
      const shouldRememberClosedRunIds = !turn.suppressRecentlyClosedRunIdsOnCleanup;
      const allowRetryReopen = Boolean(
        turn.allowRecentlyClosedRunRetryReopenOnCleanup
        || turn.suppressRecentlyClosedRunIdsOnCleanup
      );
      turn.knownRunIds.forEach((knownRunId) => {
        if (shouldRememberClosedRunIds || allowRetryReopen) {
          this.rememberRecentlyClosedRunId(knownRunId, {
            sessionId,
            sessionKey: turn.sessionKey,
            allowRetryReopen,
          });
        }
        this.sessionIdByRunId.delete(knownRunId);
        this.pendingAgentEventsByRunId.delete(knownRunId);
        this.lastChatSeqByRunId.delete(knownRunId);
        this.lastAgentSeqByRunId.delete(knownRunId);
      });
    }
    const completedNormally = typeof this.store.getSession === 'function'
      && this.store.getSession(sessionId)?.status === 'completed';
    if (completedNormally) {
      this.refreshContinuityCapsule(sessionId, ContinuityCapsuleSource.PostRun);
    }
    this.activeTurns.delete(sessionId);
    setCoworkProxySessionId(null);
    if (completedNormally) {
      setTimeout(() => this.startPendingGoalContinuation(sessionId), 0);
    } else {
      this.pendingGoalContinuations.delete(sessionId);
    }
    // NOTE: Do NOT clear lastSystemPromptBySession here — it must persist
    // across turns so that the system prompt is only injected on the first
    // turn of a session (or when it actually changes).  Cleanup happens in
    // onSessionDeleted() when the session is removed entirely.
    this.reCreatedChannelSessionIds.delete(sessionId);
  }

  private startPendingGoalContinuation(sessionId: string): void {
    const pending = this.pendingGoalContinuations.get(sessionId);
    if (!pending) return;
    this.pendingGoalContinuations.delete(sessionId);
    const session = this.store.getSession(sessionId);
    if (!session) return;
    if (this.activeTurns.has(sessionId)) {
      this.pendingGoalContinuations.set(sessionId, pending);
      return;
    }
    console.debug(
      '[OpenClawRuntime] starting queued goal continuation after active turn completed.',
      `Session ${sessionId}.`,
      `Action ${pending.action}.`,
    );
    void this.continueSession(sessionId, pending.prompt, {
      skipInitialUserMessage: pending.skipInitialUserMessage,
      systemPrompt: pending.systemPrompt ?? session.systemPrompt,
    }).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[OpenClawRuntime] failed to start queued goal continuation:', error);
      this.store.updateSession(sessionId, { status: 'error' });
      this.emit('error', sessionId, message);
    });
  }

  /**
   * Start a client-side timeout watchdog for a turn.
   * Fires after the server-side timeout + grace period, recovering the UI
   * if the gateway fails to deliver the abort/final event.
   */
  private startTurnTimeoutWatchdog(sessionId: string): void {
    const turn = this.activeTurns.get(sessionId);
    if (!turn) return;
    const timeoutMs = this.agentTimeoutSeconds * 1000
      + OpenClawRuntimeAdapter.CLIENT_TIMEOUT_GRACE_MS;
    turn.timeoutTimer = setTimeout(() => {
      const currentTurn = this.activeTurns.get(sessionId);
      if (!currentTurn || currentTurn.turnToken !== turn.turnToken) return;
      const elapsedSec = ((Date.now() - currentTurn.startedAtMs) / 1000).toFixed(1);
      console.warn(
        `[AbortDiag] client-side timeout watchdog fired`,
        `sessionId=${sessionId}`,
        `runId=${currentTurn.runId}`,
        `elapsed=${elapsedSec}s`,
        `watchdogMs=${timeoutMs}`,
        `— gateway did not deliver abort event`,
      );
      this.handleChatAborted(sessionId, currentTurn);
    }, timeoutMs);
  }

  // ── Subagent public API (delegated to SubagentTracker) ──────────────────

  listSubagentRuns(parentSessionId: string) {
    return this.subagentTracker.listSubagentRuns(parentSessionId);
  }

  listSubagentRunsByAgent(agentId: string, limit: number, offset: number) {
    return this.subagentTracker.listSubagentRunsByAgent(agentId, limit, offset);
  }

  async getSubTaskHistory(
    parentSessionId: string,
    agentId: string,
    sessionKey?: string,
  ) {
    return this.subagentTracker.getSubTaskHistory(parentSessionId, agentId, sessionKey);
  }

  async deleteSubagentSession(parentSessionId: string, runId: string): Promise<boolean> {
    return this.subagentTracker.deleteSubagentRun(parentSessionId, runId);
  }

  /**
   * Called when a session is deleted from the store.
   * Purges all in-memory references so that new channel messages
   * with the same sessionKey can create a fresh session.
   */
  onSessionDeleted(sessionId: string): void {
    this.discardPendingBtwRunsForSession(sessionId);
    this.configRestartImWorkloads.forgetSession(sessionId);
    this.cronHistoryCursorBySession.delete(sessionId);

    // Remove sessionIdBySessionKey entries pointing to this session
    const removedKeys: string[] = [];
    for (const [key, id] of this.sessionIdBySessionKey.entries()) {
      if (id === sessionId) {
        this.sessionIdBySessionKey.delete(key);
        const cronKey = parseOpenClawCronSessionKey(key);
        if (cronKey && this.latestCronSessionKeyByCacheKey.get(cronKey.cacheKey) === key) {
          this.latestCronSessionKeyByCacheKey.delete(cronKey.cacheKey);
        }
        removedKeys.push(key);
      }
    }

    const removedChannelKeys = removedKeys.filter((key) =>
      this.channelSessionSync?.isChannelSessionKey(key) ?? false,
    );

    // Suppress polling re-creation for deleted channel keys.
    // Only real-time events (new IM messages) will re-create the session.
    for (const key of removedChannelKeys) {
      this.deletedChannelKeys.add(this.getDeletedChannelKey(key));
      this.channelLifecycleRunBySessionKey.delete(key);
    }

    if (removedKeys.length > 0) {
      void this.deleteGatewaySessionTranscripts(removedKeys);
    }

    // Allow polling to rediscover channel sessions
    this.knownChannelSessionIds.delete(sessionId);

    // Allow full history re-sync when session is re-created
    this.fullySyncedSessions.delete(sessionId);
    this.channelSyncCursor.delete(sessionId);
    this.reCreatedChannelSessionIds.delete(sessionId);
    this.gatewayHistoryCountBySession.delete(sessionId);
    this.latestTurnTokenBySession.delete(sessionId);
    this.stoppedSessions.delete(sessionId);
    this.goalSnapshotBySessionId.delete(sessionId);

    // Clean up active turn and related run-id mappings
    this.cleanupSessionTurn(sessionId);

    // Clean up pending approvals, bridged state, confirmation mode
    this.approvalController.clearBySession(sessionId);
    this.bridgedSessions.delete(sessionId);
    this.continuityFullBridgeCompactedAtBySession.delete(sessionId);
    this.workspaceRehydrationBridgeCompactedAtBySession.delete(sessionId);
    this.confirmationModeBySession.delete(sessionId);
    this.manuallyStoppedSessions.delete(sessionId);
    this.sessionModelPatchStateBySession.delete(sessionId);
    this.contextUsageInFlightBySession.delete(sessionId);
    this.sessionModelPatchQueue.delete(sessionId);

    // Propagate to channel session sync
    if (this.channelSessionSync) {
      this.channelSessionSync.onSessionDeleted(sessionId);
    }

    // Clean up subagent tracking state and persisted messages
    this.subagentTracker.onSessionDeleted(sessionId);
  }

  private async deleteGatewaySessionTranscripts(sessionKeys: string[]): Promise<void> {
    const client = this.gatewayClient;
    if (!client) {
      console.warn('[OpenClawRuntime] could not delete gateway session transcripts because the gateway client is unavailable');
      return;
    }

    const uniqueKeys = Array.from(new Set(sessionKeys.filter(Boolean)));
    for (const sessionKey of uniqueKeys) {
      try {
        await client.request('sessions.delete', {
          key: sessionKey,
          deleteTranscript: true,
        }, { timeoutMs: OpenClawRuntimeAdapter.GATEWAY_SESSION_DELETE_TIMEOUT_MS });
        console.log(`[OpenClawRuntime] deleted gateway session transcript for ${sessionKey}`);
      } catch (error) {
        console.warn(`[OpenClawRuntime] failed to delete gateway session transcript for ${sessionKey}:`, error);
      }
    }
  }

  /**
   * Ensure an ActiveTurn exists for a session. Used for channel-originated sessions
   * where new turns arrive after the previous turn was cleaned up.
   */
  private isSessionInStopCooldown(sessionId: string): boolean {
    const stoppedAt = this.stoppedSessions.get(sessionId);
    if (stoppedAt === undefined) return false;
    if (Date.now() - stoppedAt < OpenClawRuntimeAdapter.STOP_COOLDOWN_MS) {
      return true;
    }
    // Cooldown expired, remove the entry
    this.stoppedSessions.delete(sessionId);
    return false;
  }

  private ensureActiveTurn(sessionId: string, sessionKey: string, runId: string): void {
    if (this.activeTurns.has(sessionId)) return;
    if (runId && this.isRecentlyClosedRunId(runId)) {
      console.debug('[OpenClawRuntime] suppressed active turn creation for a closed run.');
      return;
    }
    // Suppress automatic turn re-creation for sessions that are still within
    // the stop cooldown window.  This prevents late-arriving OpenClaw events
    // (e.g. from POPO/Telegram) from restarting a stopped session.
    if (this.isSessionInStopCooldown(sessionId)) {
      console.log('[Debug:ensureActiveTurn] suppressed — session in stop cooldown, sessionId:', sessionId);
      return;
    }
    // Once the cooldown has expired, clear the manual-stop marker so that
    // genuinely new channel messages can create a fresh turn.  Without this,
    // `manuallyStoppedSessions` (a permanent Set) would block all future
    // channel events for this session until `runTurn` or `onSessionDeleted`
    // happens to clear it.
    // Only clear for channel/cron sessions.  Desktop sessions (lobsterai:*)
    // must stay suppressed — the gateway may still push late MCP tool results
    // long after the 10s cooldown expires.
    if (this.manuallyStoppedSessions.has(sessionId)) {
      const isChannel = this.channelSessionSync
        && !isManagedSessionKey(sessionKey)
        && this.channelSessionSync.isChannelSessionKey(sessionKey);
      if (isChannel) {
        console.log('[Debug:ensureActiveTurn] cooldown expired, clearing manuallyStoppedSessions for channel re-activation, sessionId:', sessionId);
        this.manuallyStoppedSessions.delete(sessionId);
      } else {
        console.log('[Debug:ensureActiveTurn] suppressed — desktop session was manually stopped, sessionId:', sessionId);
        return;
      }
    }
    const isChannel = this.channelSessionSync
      && !isManagedSessionKey(sessionKey)
      && this.channelSessionSync.isChannelSessionKey(sessionKey);
    const trackedLifecycleRunId = isChannel
      ? this.getFreshChannelLifecycleRun(sessionKey)?.runId.trim() ?? ''
      : '';
    const turnRunId = runId || trackedLifecycleRunId || randomUUID();
    const turnToken = this.nextTurnToken(sessionId);
    console.log('[Debug:ensureActiveTurn] creating turn — sessionId:', sessionId, 'sessionKey:', sessionKey, 'runId:', turnRunId, 'isChannel:', !!isChannel, 'pendingUserSync:', !!isChannel);
    const activeTurn: ActiveTurn = {
      sessionId,
      sessionKey,
      runId: turnRunId,
      // 1112：cron 轮走这里（不走 runTurn，没有 effectiveModel 可用），标签必须
      // 落到「这一轮实际跑的模型」= 任务 payload.model。见 resolveTurnStartModel。
      model: this.resolveTurnStartModel(sessionId),
      turnToken,
      planMode: false,
      knownRunIds: new Set(runId ? [runId] : [turnRunId]),
      assistantMessageId: null,
      committedAssistantText: '',
      currentAssistantSegmentText: '',
      currentText: '',
      agentAssistantRawText: '',
      agentAssistantTextLength: 0,
      hasSeenAgentAssistantStream: false,
      currentContentText: '',
      currentContentBlocks: [],
      sawNonTextContentBlocks: false,
      textStreamMode: 'unknown',
      toolUseMessageIdByToolCallId: new Map(),
      toolArgsByToolCallId: new Map(),
      toolResultMessageIdByToolCallId: new Map(),
      toolResultTextByToolCallId: new Map(),
      toolResultFinalizedToolCallIds: new Set(),
      consecutiveToolErrorCount: 0,
      lastToolFailureCount: 0,
      lastToolArgsFailureCount: 0,
      lastToolArgsRepeatCount: 0,
      mediaStatusPollCountByToolCallId: new Map(),
      mediaStatusPollCountByTaskId: new Map(),
      mediaStatusPollBaseByToolCallId: new Map(),
      contextMaintenanceToolCallIds: new Set(),
      planModeSuppressedToolCallIds: new Set(),
      startedAtMs: Date.now(),
      generatedSkillCatalogReadToolCallIds: new Set(),
      firstResponseTiming: { turnStartedAtMs: Date.now() },
      stopRequested: false,
      thinking: createOpenClawThinkingTurnState(),
      pendingUserSync: !!isChannel,
      bufferedChatPayloads: [],
      bufferedAgentPayloads: [],
    };
    this.activeTurns.set(sessionId, activeTurn);
    if (runId) {
      this.sessionIdByRunId.set(runId, sessionId);
    }
    this.store.updateSession(sessionId, { status: 'running' });
    this.emitSessionStatus(sessionId, 'running');
    this.startTurnTimeoutWatchdog(sessionId);

    // For channel sessions, prefetch user messages before streaming starts
    if (isChannel) {
      void this.prefetchChannelUserMessages(sessionId, sessionKey);
    }
  }

  /**
   * Prefetch user messages from gateway history at the start of a channel session turn.
   * This ensures user messages appear before the assistant's streaming response.
   * Delta/final events are buffered until this completes.
   */
  private async prefetchChannelUserMessages(sessionId: string, sessionKey: string): Promise<void> {
    console.log('[Debug:prefetch] start — sessionId:', sessionId, 'sessionKey:', sessionKey);

    // Use reconcileWithHistory for prefetch — it does an authoritative full
    // comparison against chat.history and replaces local messages on mismatch.
    // This is simpler and more accurate than incremental syncChannelUserMessages:
    // - Handles duplicate user texts correctly (position-based, not text-based)
    // - No cursor drift or dedup heuristic issues
    // - replaceConversationMessages preserves tool_use/tool_result/system messages
    //
    // At turn start the assistant hasn't streamed yet, so full replacement is safe.
    // Final correctness is still ensured by reconcileWithHistory at turn end.
    const MAX_ATTEMPTS = 2;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        const beforeCount = this.getUserMessageCount(sessionId);
        if (this.reCreatedChannelSessionIds.has(sessionId)) {
          await this.syncLatestChannelUserMessage(sessionId, sessionKey);
        } else {
          await this.syncSessionHistoryFromGateway(sessionId, sessionKey);
        }
        const afterCount = this.getUserMessageCount(sessionId);
        const newUserMessages = afterCount - beforeCount;
        console.log('[Debug:prefetch] reconciled (attempt', attempt, ') synced user messages:', newUserMessages, '(before:', beforeCount, 'after:', afterCount, ')');

        // Emit 'message' events for newly added user messages so the active
        // conversation updates immediately while the scoped session refresh
        // reconciles the full persisted view asynchronously.
        if (newUserMessages > 0) {
          const session = this.store.getSession(sessionId);
          if (session) {
            const userMessages = session.messages.filter((m: CoworkMessage) => m.type === 'user');
            const newMsgs = userMessages.slice(-newUserMessages);
            for (const msg of newMsgs) {
              this.emit('message', sessionId, msg);
            }
          }
          break;
        }

        // Retry once if buffered events suggest history hasn't caught up yet
        if (attempt < MAX_ATTEMPTS - 1) {
          const turn = this.activeTurns.get(sessionId);
          if (turn && (turn.bufferedChatPayloads.length > 0 || turn.bufferedAgentPayloads.length > 0)) {
            console.log('[Debug:prefetch] no new user messages but have buffered events, retrying after 500ms...');
            await new Promise((resolve) => setTimeout(resolve, 500));
            continue;
          }
        }
        break;
      } catch (error) {
        console.warn('[OpenClawRuntime] prefetchChannelUserMessages attempt', attempt, 'failed:', error);
        if (attempt < MAX_ATTEMPTS - 1) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    }

    const turn = this.activeTurns.get(sessionId);
    if (!turn) {
      console.log('[Debug:prefetch] turn was removed during prefetch, cannot replay. sessionId:', sessionId);
      return;
    }
    turn.pendingUserSync = false;

    const chatBuffered = turn.bufferedChatPayloads.length;
    const agentBuffered = turn.bufferedAgentPayloads.length;
    console.log('[Debug:prefetch] replaying buffered events — chat:', chatBuffered, 'agent:', agentBuffered);

    // Merge and replay both chat and agent events in sequence order
    // so that tool use/result messages are interleaved with assistant text segments
    // just like in direct cowork sessions.
    const allBuffered: Array<{ type: 'chat' | 'agent'; payload: unknown; seq?: number; bufferedAt: number; idx: number }> = [];
    let bufIdx = 0;
    for (const event of turn.bufferedChatPayloads) {
      allBuffered.push({ type: 'chat', payload: event.payload, seq: event.seq, bufferedAt: event.bufferedAt, idx: bufIdx++ });
    }
    for (const event of turn.bufferedAgentPayloads) {
      allBuffered.push({ type: 'agent', payload: event.payload, seq: event.seq, bufferedAt: event.bufferedAt, idx: bufIdx++ });
    }
    turn.bufferedChatPayloads = [];
    turn.bufferedAgentPayloads = [];

    allBuffered.sort((a, b) => {
      // Primary: sort by seq if both have it
      const hasSeqA = typeof a.seq === 'number';
      const hasSeqB = typeof b.seq === 'number';
      if (hasSeqA && hasSeqB) return a.seq! - b.seq!;
      // Events with seq come before events without
      if (hasSeqA !== hasSeqB) return hasSeqA ? -1 : 1;
      // Fallback: preserve arrival order via bufferedAt, then insertion index
      if (a.bufferedAt !== b.bufferedAt) return a.bufferedAt - b.bufferedAt;
      return a.idx - b.idx;
    });

    for (const event of allBuffered) {
      if (event.type === 'chat') {
        this.handleChatEvent(event.payload, event.seq);
      } else {
        this.handleAgentEvent(event.payload, event.seq);
      }
    }
    console.log('[Debug:prefetch] replay complete, sessionId:', sessionId);
  }

  private bindRunIdToTurn(sessionId: string, runId: string): void {
    const normalizedRunId = runId.trim();
    if (!normalizedRunId) return;
    if (this.isRecentlyClosedRunId(normalizedRunId)) {
      console.debug('[OpenClawRuntime] suppressed run binding for a closed run.');
      return;
    }
    const turn = this.activeTurns.get(sessionId);
    if (!turn) return;
    turn.knownRunIds.add(normalizedRunId);
    this.sessionIdByRunId.set(normalizedRunId, sessionId);
    this.flushPendingAgentEvents(sessionId, normalizedRunId);
  }

  private resolveTurn(sessionId: string): void {
    const pending = this.pendingTurns.get(sessionId);
    if (!pending) return;
    this.pendingTurns.delete(sessionId);
    pending.resolve();
  }

  private rejectTurn(sessionId: string, error: Error): void {
    const pending = this.pendingTurns.get(sessionId);
    if (!pending) return;
    this.pendingTurns.delete(sessionId);
    pending.reject(error);
  }

  private toSessionKey(sessionId: string, agentId?: string): string {
    return buildManagedSessionKey(sessionId, agentId);
  }

  private requireGatewayClient(): GatewayClientLike {
    if (!this.gatewayClient) {
      throw new Error('OpenClaw gateway client is unavailable.');
    }
    return this.gatewayClient;
  }

  /**
   * Return the current gateway client instance, or null if not yet connected.
   * Used by CronJobService to call cron.* APIs on the same gateway.
   */
  getGatewayClient(): GatewayClientLike | null {
    return this.gatewayClient;
  }

  /**
   * Resolve a connected gateway RPC client for config delivery, creating and
   * handshaking one if needed. Resolves to null instead of throwing so callers
   * can degrade to their own fallback path.
   */
  async ensureGatewayRpcClient(): Promise<GatewayClientLike | null> {
    try {
      await this.ensureGatewayClientReady();
    } catch (error) {
      console.warn('[OpenClawRuntime] ensureGatewayRpcClient failed:', error);
      return null;
    }
    return this.gatewayClient;
  }

  /**
   * Current engine status without starting or waiting for anything.
   * Lets IPC handlers report not-ready quickly instead of blocking on
   * gateway startup.
   */
  getEngineStatusSnapshot(): OpenClawEngineStatus {
    return this.engineManager.getStatus();
  }

  getSessionKeysForSession(sessionId: string): string[] {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return [];
    }

    const keys: string[] = [];
    for (const [key, mappedSessionId] of this.sessionIdBySessionKey.entries()) {
      if (mappedSessionId === normalizedSessionId) {
        keys.push(key);
      }
    }

    const session = this.store.getSession(normalizedSessionId);
    const managedKey = this.toSessionKey(normalizedSessionId, session?.agentId);
    if (!keys.includes(managedKey)) {
      keys.push(managedKey);
    }

    keys.sort((left, right) => {
      const leftManaged = isManagedSessionKey(left);
      const rightManaged = isManagedSessionKey(right);
      if (leftManaged !== rightManaged) {
        return leftManaged ? 1 : -1;
      }
      return left.localeCompare(right);
    });

    return keys;
  }

  /**
   * Ensure the gateway client is connected and ready.
   * Resolves when the WebSocket connection is established and authenticated.
   */
  async ensureReady(): Promise<void> {
    await this.ensureGatewayClientReady();
  }
}
