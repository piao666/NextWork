import { createSlice, PayloadAction } from '@reduxjs/toolkit';

import type { CoworkBrowserAnnotationBatch } from '../../../shared/cowork/browserAnnotations';
import {
  COWORK_BTW_EPHEMERAL_THREAD_LIMIT,
  COWORK_BTW_THREAD_CONTENT_MAX_CHARS,
  COWORK_BTW_THREAD_ENTRY_LIMIT,
  type CoworkBtwEntry,
  CoworkBtwStatus,
  type CoworkBtwThread,
} from '../../../shared/cowork/btw';
import {
  type CoworkActivityEvent,
  CoworkActivityStage,
  type CoworkActivityTimelineEntry,
} from '../../../shared/cowork/constants';
import type { CoworkGoal } from '../../../shared/cowork/goal';
import {
  COWORK_RAIL_TOOLTIP_PREVIEW_MAX_LENGTH,
  type CoworkMessageRailIndexItem,
  getCoworkRailPreview,
} from '../../../shared/cowork/rail';
import {
  type CoworkSelectedTextSnippet,
  normalizeCoworkSelectedTextSnippets,
} from '../../../shared/cowork/selectedText';
import {
  type CoworkPendingSteer,
  CoworkSteerStatus,
  type CoworkSteerStatus as CoworkSteerStatusType,
} from '../../../shared/cowork/steer';
import { stripNullChars } from '../../../shared/cowork/text';
import {
  CoworkCollaborationMode,
  type CoworkCollaborationMode as CoworkCollaborationModeType,
  type CoworkConfig,
  type CoworkContextUsage,
  type CoworkMessage,
  type CoworkPermissionRequest,
  type CoworkSession,
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
  type CoworkSessionSummary,
} from '../../types/cowork';
import type { MediaGenerationSelection, MediaModel } from '../../types/mediaGeneration';
import { removeSessionFromState, removeSessionsFromState } from './coworkDeleteState';
import { normalizePersistedSkillKeys } from './skillSlice';

export interface DraftAttachment {
  imageEdit?: import('../../../shared/imageEditing/types').ImageEditRequest;
  path: string;
  name: string;
  isImage?: boolean;
  isDirectory?: boolean;
  dataUrl?: string;
  /**
   * 多页附件的逐页图片（2026-10-12）。
   *
   * 目前只有 PDF 会填：一页一张，按页序排列。为什么要挂在**同一个附件**上而不是
   * 拆成多个附件 —— 附件身份就是 `path`（addDraftAttachment 按 path 去重、卡片
   * 渲染用 key={path}、移除/查找也全按 path），拆开会让同一个 PDF 出现多张卡片、
   * 并让 path 失去唯一性。
   *
   * 单图附件（粘贴、剪贴板、普通图片）继续只用 dataUrl；消费方请统一走
   * getCoworkAttachmentImageDataUrls() 取数组，不要各自判断。
   */
  dataUrls?: string[];
  /** Full text of a large paste shown as a card; path is `pasted:<id>`. */
  pastedText?: string;
  /**
   * 附件预处理进度（0~1）：大文件添加时「读文件 / 渲 PDF 页」耗时数秒到数十秒，
   * 期间先占位落一张灰卡 + 进度条（AttachmentCard 认这个字段），免得用户以为没传上。
   * 生命周期：addDraftAttachment 占位（uploadProgress: 0）→ updateDraftAttachmentProgress
   * 推进 → 完成时 upsertDraftAttachment 升级成正式附件（字段抹掉）。
   * undefined = 附件就绪。draftAttachments 不持久化，无跨重启残留。
   */
  uploadProgress?: number;
}

export const PlanConfirmationState = {
  Awaiting: 'awaiting',
  Handled: 'handled',
} as const;
export type PlanConfirmationState = typeof PlanConfirmationState[keyof typeof PlanConfirmationState];

export interface PlanConfirmationStatus {
  sessionId: string;
  messageId: string;
  planTextHash: string;
  state: PlanConfirmationState;
  updatedAt: number;
}

interface CoworkState {
  sessions: CoworkSessionSummary[];
  /** Whether more sessions exist on the server beyond what is currently loaded. */
  hasMoreSessions: boolean;
  currentSessionId: string | null;
  currentSession: CoworkSession | null;
  /** Target session selected during cross-agent navigation, used only to stabilize presentation. */
  sessionNavigationTargetId: string | null;
  draftPrompts: Record<string, string>;
  /** Keyed by draftKey (sessionId or '__home__'), stores pending attachments */
  draftAttachments: Record<string, DraftAttachment[]>;
  /** Keyed by draftKey, stores selected assistant text excerpts for the next user turn. */
  draftSelectedTextSnippets: Record<string, CoworkSelectedTextSnippet[]>;
  /** Keyed by draftKey; screenshots are referenced by assetId and live in main. */
  draftBrowserAnnotationBatches: Record<string, CoworkBrowserAnnotationBatch[]>;
  /** Keyed by draftKey, stores active kit IDs per draft so they survive view switches */
  draftKitIds: Record<string, string[]>;
  /** Keyed by draftKey, stores active skill IDs per draft so they survive view switches */
  draftSkillIds: Record<string, string[]>;
  /** Keyed by draftKey, stores the active collaboration mode for the draft/session. */
  draftCollaborationModes: Record<string, CoworkCollaborationModeType>;
  /**
   * 首页手选的工作目录，keyed by agentId（2026-11-28 测试反馈：选了目录、没发消息、
   * 切到定时任务菜单再新建对话，选的目录丢了）。
   *
   * 必须放 redux 而不是 CoworkView 的组件状态：App 里各视图是条件渲染，切菜单时
   * CoworkView 整个卸载，组件状态随之丢失。与首页草稿（'__home__'）同一道理。
   */
  draftHomeWorkingDirectories: Record<string, string>;
  /** Keyed by sessionId, stores the latest proposed plan confirmation UI state. */
  planConfirmations: Record<string, PlanConfirmationStatus>;
  /** Keyed by sessionId, stores ephemeral BTW side-chat windows and messages. */
  btwThreadsBySessionId: Record<string, CoworkBtwThread>;
  /** Keyed by sessionId, stores steer drafts separately from normal/Plan/Goal drafts. */
  steerDrafts: Record<string, string>;
  /** Keyed by sessionId, stores follow-up inputs queued while a turn is active. */
  pendingSteers: Record<string, CoworkPendingSteer[]>;
  /** Keyed by sessionId, stores steer requests rejected by the runtime. */
  rejectedSteers: Record<string, CoworkPendingSteer[]>;
  unreadSessionIds: string[];
  /** Keyed by sessionId, completed sessions whose result has not been opened yet. */
  completedUnreadSessionIds: string[];
  /** Keyed by sessionId, messages that arrived live after the loaded window so pagination can re-attach them. */
  detachedTailMessagesBySessionId: Record<string, CoworkMessage[]>;
  isCoworkActive: boolean;
  isStreaming: boolean;
  /** Sessions waiting for an OpenClaw session lock to be released. */
  inputLockedSessionIds: string[];
  contextUsageBySessionId: Record<string, CoworkContextUsage>;
  compactingSessionIds: string[];
  contextMaintenanceSessionIds: string[];
  notifiedCompactionBySessionId: Record<string, number>;
  /**
   * Keyed by sessionId，待用户处理的「开新对话」建议（压缩后占用仍偏高）。
   * 值为触发这次建议的 compactionCount —— 两个按钮都要带着它去写 handled。
   */
  sessionHandoffBySessionId: Record<string, { compactionCount: number }>;
  /**
   * Keyed by sessionId，已经处理过的 compactionCount。同一次压缩不重复弹卡；
   * 引擎再次压缩使 count 递增后重新具备提示资格。启动时从 localStorage 回填。
   */
  sessionHandoffHandledBySessionId: Record<string, number>;
  messageRailIndexBySessionId: Record<string, CoworkMessageRailIndexItem[]>;
  messageRailIndexLoadingBySessionId: Record<string, boolean>;
  remoteManaged: boolean;
  pendingPermissions: CoworkPermissionRequest[];
  config: CoworkConfig;
  /** Media generation models fetched from server */
  mediaModels: { image: MediaModel[]; video: MediaModel[] };
  /** Media generation mode selection per draft key */
  mediaSelection: Record<string, MediaGenerationSelection>;
  pendingMediaStatusUpdates: Record<string, Array<{ toolCallId: string; details: Record<string, unknown> }>>;
  activityBySessionId: Record<string, CoworkActivityEvent>;
  activityTimelineBySessionId: Record<string, CoworkActivityTimelineEntry[]>;
}

const initialState: CoworkState = {
  sessions: [],
  hasMoreSessions: false,
  currentSessionId: null,
  currentSession: null,
  sessionNavigationTargetId: null,
  draftPrompts: {},
  draftAttachments: {},
  draftSelectedTextSnippets: {},
  draftBrowserAnnotationBatches: {},
  draftKitIds: {},
  draftSkillIds: {},
  draftCollaborationModes: {},
  draftHomeWorkingDirectories: {},
  planConfirmations: {},
  btwThreadsBySessionId: {},
  steerDrafts: {},
  pendingSteers: {},
  rejectedSteers: {},
  unreadSessionIds: [],
  completedUnreadSessionIds: [],
  detachedTailMessagesBySessionId: {},
  isCoworkActive: false,
  isStreaming: false,
  inputLockedSessionIds: [],
  contextUsageBySessionId: {},
  compactingSessionIds: [],
  contextMaintenanceSessionIds: [],
  notifiedCompactionBySessionId: {},
  sessionHandoffBySessionId: {},
  sessionHandoffHandledBySessionId: {},
  messageRailIndexBySessionId: {},
  messageRailIndexLoadingBySessionId: {},
  remoteManaged: false,
  pendingPermissions: [],
  config: {
    workingDirectory: '',
    systemPrompt: '',
    executionMode: 'local',
    agentEngine: 'openclaw',
    memoryEnabled: true,
    memoryImplicitUpdateEnabled: true,
    memoryLlmJudgeEnabled: false,
    memoryGuardLevel: 'strict',
    memoryUserMemoriesMaxItems: 12,
    skipMissedJobs: true,
    openClawHeartbeatEnabled: false,
    embeddingEnabled: false,
    embeddingProvider: 'openai',
    embeddingModel: '',
    embeddingLocalModelPath: '',
    embeddingVectorWeight: 0.7,
    embeddingRemoteBaseUrl: '',
    embeddingRemoteApiKey: '',
    dreamingEnabled: false,
    dreamingFrequency: '0 3 * * *',
    dreamingModel: '',
    dreamingTimezone: '',
    openClawSessionPolicy: {
      keepAlive: '30d',
    },
  },
  mediaModels: { image: [], video: [] },
  mediaSelection: {},
  pendingMediaStatusUpdates: {},
  activityBySessionId: {},
  activityTimelineBySessionId: {},
};

export const COWORK_STEER_QUEUE_LIMIT = 20;
const COWORK_STEER_REJECTED_PREVIEW_LIMIT = 20;
// 窗口化分页时被切出窗口的"尾部消息"上限。用户翻看旧窗口期间新到达的消息
// 会落到 detachedTailMessagesBySessionId，由 selectCurrentMessagesWithDetachedTail
// 拼回视图；不设上限会让长会话里这个数组无限增长。
const DETACHED_TAIL_MESSAGE_LIMIT = 100;

const mergeMessagesById = (
  existing: CoworkMessage[],
  incoming: CoworkMessage[],
): CoworkMessage[] => {
  if (existing.length === 0) return incoming.slice(-DETACHED_TAIL_MESSAGE_LIMIT);
  if (incoming.length === 0) return existing.slice(-DETACHED_TAIL_MESSAGE_LIMIT);
  const incomingById = new Map(incoming.map(message => [message.id, message]));
  const existingIds = new Set(existing.map(message => message.id));
  return [
    ...existing.map(message => incomingById.get(message.id) ?? message),
    ...incoming.filter(message => !existingIds.has(message.id)),
  ].slice(-DETACHED_TAIL_MESSAGE_LIMIT);
};

const removeLoadedDetachedTailMessages = (
  state: CoworkState,
  sessionId: string,
  loadedMessages: CoworkMessage[],
): void => {
  const detachedMessages = state.detachedTailMessagesBySessionId[sessionId];
  if (!detachedMessages?.length || loadedMessages.length === 0) return;
  const loadedIds = new Set(loadedMessages.map(message => message.id));
  const remaining = detachedMessages.filter(message => !loadedIds.has(message.id));
  if (remaining.length > 0) {
    state.detachedTailMessagesBySessionId[sessionId] = remaining;
  } else {
    delete state.detachedTailMessagesBySessionId[sessionId];
  }
};

const markSessionRead = (state: CoworkState, sessionId: string | null) => {
  if (!sessionId) return;
  state.unreadSessionIds = state.unreadSessionIds.filter((id) => id !== sessionId);
  state.completedUnreadSessionIds = state.completedUnreadSessionIds.filter((id) => id !== sessionId);
};

const markSessionUnread = (state: CoworkState, sessionId: string) => {
  if (state.currentSessionId === sessionId) return;
  if (state.unreadSessionIds.includes(sessionId)) return;
  state.unreadSessionIds.push(sessionId);
};

const markCompletedSessionUnread = (state: CoworkState, sessionId: string) => {
  if (state.currentSessionId === sessionId) return;
  if (state.completedUnreadSessionIds.includes(sessionId)) return;
  state.completedUnreadSessionIds.push(sessionId);
};

const clearCompletedSessionUnread = (state: CoworkState, sessionId: string) => {
  const index = state.completedUnreadSessionIds.indexOf(sessionId);
  if (index !== -1) {
    state.completedUnreadSessionIds.splice(index, 1);
  }
};

const buildRailIndexItemFromMessage = (
  message: CoworkMessage,
  messageOffset: number,
  fallbackLabelIndex: number,
): CoworkMessageRailIndexItem | null => {
  if ((message.type !== 'user' && message.type !== 'assistant') || !message.content.trim()) {
    return null;
  }

  return {
    messageId: message.id,
    type: message.type,
    sequence: null,
    messageOffset,
    timestamp: message.timestamp,
    preview: getCoworkRailPreview(
      message.content,
      message.type === 'user' ? `Turn ${fallbackLabelIndex + 1}` : 'KoniKoni',
      COWORK_RAIL_TOOLTIP_PREVIEW_MAX_LENGTH,
    ),
    contentLen: message.content.length,
  };
};

const resolveRailMessageOffset = (
  state: CoworkState,
  sessionId: string,
  message: CoworkMessage,
  fallbackOffset: number,
): number => {
  if (state.currentSession?.id !== sessionId) {
    return fallbackOffset;
  }
  const messageIndex = state.currentSession.messages.findIndex(item => item.id === message.id);
  return messageIndex >= 0
    ? state.currentSession.messagesOffset + messageIndex
    : fallbackOffset;
};

const upsertRailIndexItem = (
  state: CoworkState,
  sessionId: string,
  message: CoworkMessage,
): void => {
  const existingItems = state.messageRailIndexBySessionId[sessionId];
  if (!existingItems) return;

  const existingIndex = existingItems.findIndex(item => item.messageId === message.id);
  const existingItem = existingIndex >= 0 ? existingItems[existingIndex] : null;
  const fallbackOffset = existingItem?.messageOffset ?? existingItems.length;
  const messageOffset = resolveRailMessageOffset(state, sessionId, message, fallbackOffset);
  const item = buildRailIndexItemFromMessage(
    message,
    messageOffset,
    existingIndex >= 0 ? existingIndex : existingItems.length,
  );
  if (!item) {
    if (existingIndex >= 0) {
      existingItems.splice(existingIndex, 1);
    }
    return;
  }

  if (existingIndex >= 0) {
    existingItems[existingIndex] = {
      ...existingItems[existingIndex],
      ...item,
      sequence: existingItems[existingIndex].sequence,
      messageOffset: existingItems[existingIndex].messageOffset,
    };
    return;
  }

  existingItems.push(item);
};

const MediaGenerationToolName = {
  Image: 'lobsterai_image_generate',
  Video: 'lobsterai_video_generate',
  NextclawImage: 'nextclaw_image_generate',
  NextclawVideo: 'nextclaw_video_generate',
} as const;

const MediaGenerationActionName = {
  Status: 'status',
} as const;

const readMediaPollCount = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) && value > 1
    ? Math.floor(value)
    : undefined
);

const mergeMediaDetails = (
  existingDetails: Record<string, unknown> | undefined,
  nextDetails: Record<string, unknown>,
): Record<string, unknown> => {
  const existingPollCount = readMediaPollCount(existingDetails?.pollCount);
  const nextPollCount = readMediaPollCount(nextDetails.pollCount);
  const pollCount = existingPollCount == null
    ? nextPollCount
    : nextPollCount == null
      ? existingPollCount
      : Math.max(existingPollCount, nextPollCount);
  const merged = {
    ...(existingDetails ?? {}),
    ...nextDetails,
  };
  delete merged.pollCount;
  if (pollCount != null) {
    merged.pollCount = pollCount;
  }
  return merged;
};

const getMediaDetailTaskIds = (details: Record<string, unknown>): Set<string> => new Set(
  [details.taskId, details.upstreamTaskId]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim()),
);

const isSameRetainedMediaStatusUpdate = (
  existing: { toolCallId: string; details: Record<string, unknown> },
  toolCallId: string,
  details: Record<string, unknown>,
): boolean => {
  if (existing.toolCallId === toolCallId) return true;

  const existingTaskIds = getMediaDetailTaskIds(existing.details);
  if (existingTaskIds.size === 0) return false;

  for (const taskId of getMediaDetailTaskIds(details)) {
    if (existingTaskIds.has(taskId)) return true;
  }
  return false;
};

const retainMediaStatusUpdate = (
  state: CoworkState,
  sessionId: string,
  toolCallId: string,
  details: Record<string, unknown>,
): Record<string, unknown> => {
  const pending = state.pendingMediaStatusUpdates[sessionId] ?? [];
  const existingIndex = pending.findIndex(update => (
    isSameRetainedMediaStatusUpdate(update, toolCallId, details)
  ));

  if (existingIndex >= 0) {
    const mergedDetails = mergeMediaDetails(pending[existingIndex].details, details);
    pending[existingIndex] = { toolCallId, details: mergedDetails };
    state.pendingMediaStatusUpdates[sessionId] = pending;
    return mergedDetails;
  }

  pending.push({ toolCallId, details: mergeMediaDetails(undefined, details) });
  state.pendingMediaStatusUpdates[sessionId] = pending;
  return pending[pending.length - 1].details;
};

const isMediaStatusToolUseMessage = (
  message: CoworkMessage,
  toolCallId: string,
  details: Record<string, unknown>,
): boolean => {
  if (message.type !== 'tool_use') return false;
  if (message.metadata?.toolUseId === toolCallId) return true;

  const toolName = message.metadata?.toolName;
  const isImageTool = toolName === MediaGenerationToolName.Image || toolName === MediaGenerationToolName.NextclawImage;
  const isVideoTool = toolName === MediaGenerationToolName.Video || toolName === MediaGenerationToolName.NextclawVideo;
  if (!isImageTool && !isVideoTool) {
    return false;
  }

  const input = message.metadata?.toolInput as Record<string, unknown> | undefined;
  if (input?.action !== MediaGenerationActionName.Status || typeof input.taskId !== 'string') {
    return false;
  }

  const inputTaskId = input.taskId.trim();
  const detailTaskIds = new Set(
    [details.taskId, details.upstreamTaskId]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map(value => value.trim()),
  );
  return detailTaskIds.has(inputTaskId);
};

const mergeMediaStatusDetailsIntoMessage = (
  message: CoworkMessage,
  details: Record<string, unknown>,
): void => {
  const existingDetails = message.metadata?.mediaStatusDetails as Record<string, unknown> | undefined;
  message.metadata = {
    ...message.metadata,
    mediaStatusDetails: mergeMediaDetails(existingDetails, details),
  };
};

const applyPendingMediaStatusUpdates = (
  state: CoworkState,
  sessionId: string,
  message: CoworkMessage,
): boolean => {
  const pending = state.pendingMediaStatusUpdates[sessionId];
  if (!pending || pending.length === 0) return false;

  let applied = false;
  for (const update of pending) {
    if (!isMediaStatusToolUseMessage(message, update.toolCallId, update.details)) {
      continue;
    }
    mergeMediaStatusDetailsIntoMessage(message, update.details);
    applied = true;
  }
  return applied;
};

const toSessionSummary = (session: CoworkSession): CoworkSessionSummary => ({
  id: session.id,
  title: session.title,
  scheduledTaskId: session.scheduledTaskId ?? null,
  status: session.status,
  pinned: session.pinned ?? false,
  pinOrder: session.pinOrder ?? null,
  agentId: session.agentId,
  parentSessionId: session.parentSessionId ?? null,
  forkedAt: session.forkedAt ?? null,
  forkMode: session.forkMode,
  goal: session.goal ?? null,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
});

const migrateMediaSelectionToSession = (
  state: CoworkState,
  sessionId: string,
): void => {
  if (state.mediaSelection[sessionId]) {
    return;
  }

  const currentSessionId = state.currentSession?.id;
  if (currentSessionId?.startsWith('temp-') && state.mediaSelection[currentSessionId]) {
    state.mediaSelection[sessionId] = state.mediaSelection[currentSessionId];
    return;
  }

  if (state.mediaSelection.__home__) {
    state.mediaSelection[sessionId] = state.mediaSelection.__home__;
  }
};

const pruneCoworkBtwThreads = (
  state: Pick<CoworkState, 'btwThreadsBySessionId'>,
  protectedSessionId?: string,
): void => {
  const threads = Object.values(state.btwThreadsBySessionId);
  if (threads.length <= COWORK_BTW_EPHEMERAL_THREAD_LIMIT) return;
  const removableThreads = threads
    .filter(candidate => (
      candidate.sessionId !== protectedSessionId
      && !candidate.entries.some(entry => entry.status === CoworkBtwStatus.Pending)
    ))
    .sort((left, right) => left.updatedAt - right.updatedAt);
  let threadsToRemove = threads.length - COWORK_BTW_EPHEMERAL_THREAD_LIMIT;
  for (const candidate of removableThreads) {
    if (threadsToRemove <= 0) break;
    delete state.btwThreadsBySessionId[candidate.sessionId];
    threadsToRemove -= 1;
  }
};

const coworkSlice = createSlice({
  name: 'cowork',
  initialState,
  reducers: {
    setCoworkActive(state, action: PayloadAction<boolean>) {
      state.isCoworkActive = action.payload;
    },

    setSessions(state, action: PayloadAction<CoworkSessionSummary[]>) {
      state.sessions = action.payload;
      const validSessionIds = new Set(action.payload.map((session) => session.id));
      state.unreadSessionIds = state.unreadSessionIds.filter((id) => {
        return validSessionIds.has(id) && id !== state.currentSessionId;
      });
    },

    setHasMoreSessions(state, action: PayloadAction<boolean>) {
      state.hasMoreSessions = action.payload;
    },

    appendSessions(state, action: PayloadAction<{ sessions: CoworkSessionSummary[]; hasMore: boolean }>) {
      const { sessions, hasMore } = action.payload;
      const existingIds = new Set(state.sessions.map(s => s.id));
      const newSessions = sessions.filter(s => !existingIds.has(s.id));
      state.sessions = [...state.sessions, ...newSessions];
      state.hasMoreSessions = hasMore;
    },

    setCurrentSessionId(state, action: PayloadAction<string | null>) {
      state.currentSessionId = action.payload;
      markSessionRead(state, action.payload);
    },

    setCurrentSession(state, action: PayloadAction<CoworkSession | null>) {
      const previousSessionId = state.currentSessionId;
      state.sessionNavigationTargetId = null;
      if (action.payload) {
        const session = action.payload;
        migrateMediaSelectionToSession(state, session.id);
        // Ensure pagination fields are always present (guard against stale IPC data).
        state.currentSession = {
          ...session,
          activeSkillIds: normalizePersistedSkillKeys(session.activeSkillIds),
          messagesOffset: session.messagesOffset ?? 0,
          totalMessages: session.totalMessages ?? session.messages.length,
        };
        for (const message of state.currentSession.messages) {
          applyPendingMediaStatusUpdates(state, session.id, message);
        }
      } else {
        state.currentSession = null;
      }
      if (action.payload) {
        state.currentSessionId = action.payload.id;
        if (previousSessionId?.startsWith('temp-') && previousSessionId !== action.payload.id) {
          delete state.activityBySessionId[previousSessionId];
          delete state.activityTimelineBySessionId[previousSessionId];
        }
        if (!action.payload.id.startsWith('temp-')) {
          const summary = toSessionSummary(action.payload);
          const sessionIndex = state.sessions.findIndex((session) => session.id === summary.id);
          if (sessionIndex !== -1) {
            state.sessions[sessionIndex] = {
              ...state.sessions[sessionIndex],
              ...summary,
            };
          } else {
            state.sessions.unshift(summary);
          }
        }
        markSessionRead(state, action.payload.id);
      }
      // isStreaming 是「当前打开的会话」的专属状态（同 updateSessionStatus 里那句
      // 制约），切换会话时必须跟着新会话一起归一化，否则上一个会话的 running 会
      // 残留在新会话上。这条不变量此前只在事件路径上维护，而事件对非当前会话一律
      // 丢弃（见 setCurrentSessionStreaming），loadSession 又有好几条 return 早退会
      // 跳过同步 —— 任一处漏掉，isStreaming 就永久冻结在 true：界面停在「已处理
      // Ns」、过程区摊开、顶上没有展开箭头（2026-10-09 用户报的定时任务会话「已跑完
      // 还显示『已处理』」正是这条残留）。clearCurrentSession 早就清了同一份状态，
      // 这里补齐切换会话这条路。payload 为 null（回到首页）同样归零。
      state.isStreaming = action.payload?.status === CoworkSessionStatusValue.Running;
    },

    finishSessionNavigation(state, action: PayloadAction<string>) {
      if (state.sessionNavigationTargetId === action.payload) {
        state.sessionNavigationTargetId = null;
      }
    },

    setDraftPrompt(state, action: PayloadAction<{ sessionId: string; draft: string }>) {
      const { sessionId, draft } = action.payload;
      if (draft) {
        state.draftPrompts[sessionId] = draft;
      } else {
        delete state.draftPrompts[sessionId];
      }
    },

    setSteerDraft(state, action: PayloadAction<{ sessionId: string; draft: string }>) {
      const { sessionId, draft } = action.payload;
      if (draft) {
        state.steerDrafts[sessionId] = draft;
      } else {
        delete state.steerDrafts[sessionId];
      }
    },

    addPendingSteer(state, action: PayloadAction<CoworkPendingSteer>) {
      const steer = action.payload;
      const pending = state.pendingSteers[steer.sessionId] ?? [];
      const existingIndex = pending.findIndex(item => item.id === steer.id);
      if (existingIndex >= 0) {
        pending[existingIndex] = steer;
      } else {
        if (pending.length >= COWORK_STEER_QUEUE_LIMIT) {
          return;
        }
        pending.push(steer);
      }
      state.pendingSteers[steer.sessionId] = pending;
    },

    updateSteerStatus(
      state,
      action: PayloadAction<{
        sessionId: string;
        steerId: string;
        status: CoworkSteerStatusType;
        error?: string;
        reason?: CoworkPendingSteer['reason'];
      }>,
    ) {
      const { sessionId, steerId, status, error, reason } = action.payload;
      const pending = state.pendingSteers[sessionId] ?? [];
      const pendingIndex = pending.findIndex(item => item.id === steerId);
      const existing = pendingIndex >= 0
        ? pending[pendingIndex]
        : (state.rejectedSteers[sessionId] ?? []).find(item => item.id === steerId);
      if (!existing) return;

      const next: CoworkPendingSteer = {
        ...existing,
        status,
        updatedAt: Date.now(),
        ...(error ? { error } : {}),
        ...(reason ? { reason } : {}),
      };

      if (pendingIndex >= 0) {
        pending.splice(pendingIndex, 1);
        if (pending.length > 0) {
          state.pendingSteers[sessionId] = pending;
        } else {
          delete state.pendingSteers[sessionId];
        }
      }

      if (status === CoworkSteerStatus.Rejected) {
        const rejected = state.rejectedSteers[sessionId] ?? [];
        const rejectedIndex = rejected.findIndex(item => item.id === steerId);
        if (rejectedIndex >= 0) {
          rejected[rejectedIndex] = next;
        } else {
          rejected.push(next);
        }
        state.rejectedSteers[sessionId] = rejected.slice(-COWORK_STEER_REJECTED_PREVIEW_LIMIT);
        return;
      }

      if (status !== CoworkSteerStatus.Pending) {
        const rejected = state.rejectedSteers[sessionId] ?? [];
        state.rejectedSteers[sessionId] = rejected.filter(item => item.id !== steerId);
        if (state.rejectedSteers[sessionId].length === 0) {
          delete state.rejectedSteers[sessionId];
        }
      }
    },

    removePendingSteer(
      state,
      action: PayloadAction<{ sessionId: string; steerId: string }>,
    ) {
      const { sessionId, steerId } = action.payload;
      const pending = state.pendingSteers[sessionId] ?? [];
      const nextPending = pending.filter(item => item.id !== steerId);
      if (nextPending.length > 0) {
        state.pendingSteers[sessionId] = nextPending;
      } else {
        delete state.pendingSteers[sessionId];
      }
    },

    removeRejectedSteer(
      state,
      action: PayloadAction<{ sessionId: string; steerId: string }>,
    ) {
      const { sessionId, steerId } = action.payload;
      const rejected = state.rejectedSteers[sessionId] ?? [];
      const nextRejected = rejected.filter(item => item.id !== steerId);
      if (nextRejected.length > 0) {
        state.rejectedSteers[sessionId] = nextRejected;
      } else {
        delete state.rejectedSteers[sessionId];
      }
    },

    clearSteerQueue(state, action: PayloadAction<string>) {
      delete state.pendingSteers[action.payload];
      delete state.rejectedSteers[action.payload];
    },

    addSession(state, action: PayloadAction<CoworkSession>) {
      const summary = toSessionSummary(action.payload);
      state.sessions.unshift(summary);
      migrateMediaSelectionToSession(state, action.payload.id);
      state.currentSession = {
        ...action.payload,
        messagesOffset: action.payload.messagesOffset ?? 0,
        totalMessages: action.payload.totalMessages ?? action.payload.messages.length,
      };
      state.currentSessionId = action.payload.id;
      markSessionRead(state, action.payload.id);
    },

    /**
     * 只把会话并入左侧列表，**不接管当前视图**。
     *
     * `addSession` 会把 currentSession / currentSessionId 无条件指到这条会话上 ——
     * 那是「用户主动打开一条会话」的语义。可 `coworkService.startSession` 的 await
     * 横跨引擎冷启动（实测十几到二十几秒），返回时用户完全可能已经点了「停止」+
     * 「新建对话」离开了这条会话；那时再切过去就是把用户拽回刚离开的地方
     * （2026-10-10 用户报的「点停止再新建对话，界面还显示刚发的那句话，过一会再点
     * 一次才正常」）。会话本身仍要进列表，否则这条新任务在左侧查无此条。
     */
    addSessionToList(state, action: PayloadAction<CoworkSession>) {
      const summary = toSessionSummary(action.payload);
      const sessionIndex = state.sessions.findIndex(s => s.id === summary.id);
      if (sessionIndex === -1) {
        state.sessions.unshift(summary);
      } else {
        state.sessions[sessionIndex] = summary;
      }
      migrateMediaSelectionToSession(state, action.payload.id);
      markSessionRead(state, action.payload.id);
    },

    updateSessionStatus(state, action: PayloadAction<{ sessionId: string; status: CoworkSessionStatus }>) {
      const { sessionId, status } = action.payload;

      // updatedAt drives session list ordering and only moves on a real
      // transition: stream handlers re-dispatch 'running' on every event, and
      // those no-op writes must not make concurrent runs fight over the top.
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1) {
        if (state.sessions[sessionIndex].status !== status) {
          state.sessions[sessionIndex].updatedAt = Date.now();
        }
        state.sessions[sessionIndex].status = status;
      }

      // Update current session if applicable
      if (state.currentSession?.id === sessionId) {
        if (state.currentSession.status !== status) {
          state.currentSession.updatedAt = Date.now();
        }
        state.currentSession.status = status;
        // Streaming state is tied to the currently opened session only
        state.isStreaming = status === CoworkSessionStatusValue.Running;
      }

      if (status === CoworkSessionStatusValue.Completed) {
        markSessionUnread(state, sessionId);
        markCompletedSessionUnread(state, sessionId);
      } else {
        clearCompletedSessionUnread(state, sessionId);
      }
      if (status !== CoworkSessionStatusValue.Running) {
        state.inputLockedSessionIds = state.inputLockedSessionIds.filter(id => id !== sessionId);
      }
    },

    setSessionInputLocked(state, action: PayloadAction<{ sessionId: string; locked: boolean }>) {
      const { sessionId, locked } = action.payload;
      const hasLock = state.inputLockedSessionIds.includes(sessionId);
      if (locked && !hasLock) state.inputLockedSessionIds.push(sessionId);
      if (!locked && hasLock) {
        state.inputLockedSessionIds = state.inputLockedSessionIds.filter(id => id !== sessionId);
      }
    },

    updateSessionGoal(state, action: PayloadAction<{ sessionId: string; goal: CoworkGoal | null }>) {
      const { sessionId, goal } = action.payload;
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1) {
        state.sessions[sessionIndex].goal = goal;
      }
      if (state.currentSession?.id === sessionId) {
        state.currentSession.goal = goal;
      }
    },

    openBtwThread(
      state,
      action: PayloadAction<{
        sessionId: string;
        prefill?: string;
        selectedTextSnippets?: CoworkSelectedTextSnippet[];
      }>,
    ) {
      const { sessionId } = action.payload;
      const sessionExists = state.currentSession?.id === sessionId
        || state.sessions.some(session => session.id === sessionId);
      if (!sessionExists) return;
      const now = Date.now();
      const thread = state.btwThreadsBySessionId[sessionId] ?? {
        sessionId,
        isOpen: true,
        draft: '',
        selectedTextSnippets: [],
        entries: [],
        createdAt: now,
        updatedAt: now,
      };
      thread.isOpen = true;
      thread.selectedTextSnippets ??= [];
      const prefill = stripNullChars(action.payload.prefill ?? '').trim();
      if (prefill) {
        thread.draft = prefill;
      }
      if (action.payload.selectedTextSnippets !== undefined) {
        const normalized = normalizeCoworkSelectedTextSnippets(
          action.payload.selectedTextSnippets,
        );
        if (normalized.success) {
          thread.selectedTextSnippets = normalized.snippets;
        }
      }
      thread.updatedAt = now;
      state.btwThreadsBySessionId[sessionId] = thread;
      pruneCoworkBtwThreads(state, sessionId);
    },

    closeBtwThread(state, action: PayloadAction<string>) {
      const thread = state.btwThreadsBySessionId[action.payload];
      if (!thread) return;
      thread.isOpen = false;
      thread.updatedAt = Date.now();
    },

    clearBtwEntries(state, action: PayloadAction<string>) {
      const thread = state.btwThreadsBySessionId[action.payload];
      if (!thread || thread.entries.length === 0) return;
      thread.entries = [];
      thread.updatedAt = Date.now();
    },

    setBtwDraft(
      state,
      action: PayloadAction<{ sessionId: string; draft: string }>,
    ) {
      const thread = state.btwThreadsBySessionId[action.payload.sessionId];
      if (!thread) return;
      thread.draft = stripNullChars(action.payload.draft);
      thread.updatedAt = Date.now();
    },

    setBtwSelectedTextSnippets(
      state,
      action: PayloadAction<{
        sessionId: string;
        snippets: CoworkSelectedTextSnippet[];
      }>,
    ) {
      const thread = state.btwThreadsBySessionId[action.payload.sessionId];
      if (!thread) return;
      const normalized = normalizeCoworkSelectedTextSnippets(action.payload.snippets);
      if (!normalized.success) return;
      thread.selectedTextSnippets = normalized.snippets;
      thread.updatedAt = Date.now();
    },

    clearBtwDraftIfUnchanged(
      state,
      action: PayloadAction<{ sessionId: string; expectedDraft: string }>,
    ) {
      const thread = state.btwThreadsBySessionId[action.payload.sessionId];
      if (!thread || thread.draft !== action.payload.expectedDraft) return;
      thread.draft = '';
      thread.updatedAt = Date.now();
    },

    clearBtwComposerIfUnchanged(
      state,
      action: PayloadAction<{
        sessionId: string;
        expectedDraft: string;
        expectedSelectedTextSnippetIds: string[];
      }>,
    ) {
      const thread = state.btwThreadsBySessionId[action.payload.sessionId];
      if (!thread || thread.draft !== action.payload.expectedDraft) return;
      const currentSnippetIds = (thread.selectedTextSnippets ?? []).map(snippet => snippet.id);
      if (
        currentSnippetIds.length !== action.payload.expectedSelectedTextSnippetIds.length
        || currentSnippetIds.some(
          (id, index) => id !== action.payload.expectedSelectedTextSnippetIds[index],
        )
      ) return;
      thread.draft = '';
      thread.selectedTextSnippets = [];
      thread.updatedAt = Date.now();
    },

    appendBtwEntry(state, action: PayloadAction<CoworkBtwEntry>) {
      const entry = action.payload;
      const sessionExists = state.currentSession?.id === entry.sessionId
        || state.sessions.some(session => session.id === entry.sessionId);
      if (!sessionExists) return;
      const now = Date.now();
      const thread = state.btwThreadsBySessionId[entry.sessionId] ?? {
        sessionId: entry.sessionId,
        isOpen: true,
        draft: '',
        selectedTextSnippets: [],
        entries: [],
        createdAt: now,
        updatedAt: now,
      };
      if (!thread.entries.some(candidate => candidate.runId === entry.runId)) {
        thread.entries.push(entry);
      }
      thread.isOpen = true;
      thread.updatedAt = now;
      state.btwThreadsBySessionId[entry.sessionId] = thread;
    },

    settleBtwEntry(
      state,
      action: PayloadAction<CoworkBtwEntry>,
    ) {
      const result = action.payload;
      const thread = state.btwThreadsBySessionId[result.sessionId];
      const entry = thread?.entries.find(candidate => candidate.runId === result.runId);
      if (
        !thread
        || !entry
        || entry.status !== CoworkBtwStatus.Pending
        || result.status === CoworkBtwStatus.Pending
      ) return;
      entry.status = result.status;
      entry.answer = result.answer;
      entry.error = result.error;
      entry.completedAt = result.completedAt ?? Date.now();
      thread.updatedAt = entry.completedAt;

      const getEntryChars = (candidate: CoworkBtwEntry): number => (
        candidate.question.length
        + (candidate.selectedTextSnippets ?? []).reduce(
          (total, snippet) => total + snippet.text.length,
          0,
        )
        + (candidate.answer?.length ?? 0)
        + (candidate.error?.length ?? 0)
      );
      let contentChars = thread.entries.reduce(
        (total, candidate) => total + getEntryChars(candidate),
        0,
      );
      while (
        thread.entries.length > COWORK_BTW_THREAD_ENTRY_LIMIT
        || contentChars > COWORK_BTW_THREAD_CONTENT_MAX_CHARS
      ) {
        const removableIndex = thread.entries.findIndex(
          (candidate, index) => (
            index < thread.entries.length - 1
            && candidate.status !== CoworkBtwStatus.Pending
          ),
        );
        if (removableIndex < 0) break;
        const [removed] = thread.entries.splice(removableIndex, 1);
        contentChars -= getEntryChars(removed);
      }
      pruneCoworkBtwThreads(state, result.sessionId);
    },

    deleteSession(state, action: PayloadAction<string>) {
      removeSessionFromState(state, action.payload);
      delete state.btwThreadsBySessionId[action.payload];
      delete state.planConfirmations[action.payload];
      delete state.steerDrafts[action.payload];
      delete state.pendingSteers[action.payload];
      delete state.rejectedSteers[action.payload];
      delete state.messageRailIndexBySessionId[action.payload];
      delete state.messageRailIndexLoadingBySessionId[action.payload];
      delete state.activityBySessionId[action.payload];
      delete state.activityTimelineBySessionId[action.payload];
    },

    deleteSessions(state, action: PayloadAction<string[]>) {
      removeSessionsFromState(state, action.payload);
      for (const sessionId of action.payload) {
        delete state.btwThreadsBySessionId[sessionId];
        delete state.planConfirmations[sessionId];
        delete state.steerDrafts[sessionId];
        delete state.pendingSteers[sessionId];
        delete state.rejectedSteers[sessionId];
        delete state.messageRailIndexBySessionId[sessionId];
        delete state.messageRailIndexLoadingBySessionId[sessionId];
        delete state.activityBySessionId[sessionId];
        delete state.activityTimelineBySessionId[sessionId];
      }
    },

    setMessageRailIndexLoading(state, action: PayloadAction<{ sessionId: string; loading: boolean }>) {
      const { sessionId, loading } = action.payload;
      if (loading) {
        state.messageRailIndexLoadingBySessionId[sessionId] = true;
      } else {
        delete state.messageRailIndexLoadingBySessionId[sessionId];
      }
    },

    setMessageRailIndex(state, action: PayloadAction<{ sessionId: string; items: CoworkMessageRailIndexItem[] }>) {
      const { sessionId, items } = action.payload;
      state.messageRailIndexBySessionId[sessionId] = items;
      delete state.messageRailIndexLoadingBySessionId[sessionId];
    },

    setMessageWindow(
      state,
      action: PayloadAction<{
        sessionId: string;
        messages: CoworkMessage[];
        messagesOffset: number;
        totalMessages: number;
        /** Keep a newer live total when this window request started before it changed. */
        preserveCurrentTotal?: boolean;
      }>,
    ) {
      const {
        sessionId,
        messages,
        messagesOffset,
        totalMessages,
        preserveCurrentTotal = false,
      } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      const previousSession = state.currentSession;
      const nextTotalMessages = Math.max(
        totalMessages,
        messagesOffset + messages.length,
        preserveCurrentTotal ? previousSession.totalMessages : 0,
      );
      const previousWindowIncludedSessionEnd = previousSession.messagesOffset
        + previousSession.messages.length >= previousSession.totalMessages;
      const nextWindowIncludesSessionEnd = messagesOffset + messages.length >= nextTotalMessages;
      // 从"已含会话尾部"翻到"只含中间一段"时，被切出去的那些尾部消息必须留下来：
      // 配额错误提示等只挂在尾部消息上的信号一旦丢了，用户就再也看不到。
      if (previousWindowIncludedSessionEnd && !nextWindowIncludesSessionEnd) {
        state.detachedTailMessagesBySessionId[sessionId] = mergeMessagesById(
          state.detachedTailMessagesBySessionId[sessionId] ?? [],
          previousSession.messages,
        );
      } else if (nextWindowIncludesSessionEnd) {
        delete state.detachedTailMessagesBySessionId[sessionId];
      }
      state.currentSession.messages = messages;
      state.currentSession.messagesOffset = messagesOffset;
      state.currentSession.totalMessages = nextTotalMessages;
      removeLoadedDetachedTailMessages(state, sessionId, messages);
      for (const message of state.currentSession.messages) {
        applyPendingMediaStatusUpdates(state, sessionId, message);
      }
    },

    addMessage(state, action: PayloadAction<{ sessionId: string; message: CoworkMessage; beforeMessageId?: string }>) {
      const { sessionId, message, beforeMessageId } = action.payload;

      if (state.currentSession?.id === sessionId) {
        const existsInWindow = state.currentSession.messages.some((item) => item.id === message.id);
        const detachedMessages = state.detachedTailMessagesBySessionId[sessionId] ?? [];
        const detachedMessageIndex = detachedMessages.findIndex(item => item.id === message.id);
        if (!existsInWindow && detachedMessageIndex < 0) {
          const hasLoadedSessionEnd = state.currentSession.messagesOffset
            + state.currentSession.messages.length >= state.currentSession.totalMessages;
          // If beforeMessageId is specified, insert before that message to maintain correct order
          // (e.g. thinking block should appear before the assistant text)
          let inserted = false;
          if (beforeMessageId) {
            const targetIndex = state.currentSession.messages.findIndex((item) => item.id === beforeMessageId);
            console.log('[ThinkingOrder] Redux addMessage: beforeMessageId=', beforeMessageId, 'targetIndex=', targetIndex, 'messageId=', message.id, 'totalMessages=', state.currentSession.messages.length);
            if (targetIndex !== -1) {
              state.currentSession.messages.splice(targetIndex, 0, message);
              inserted = true;
            }
          }
          // A message emitted while the user is viewing an older window belongs
          // to the session tail. Keep that window contiguous so its length can
          // continue to serve as the cursor for loading the following page.
          if (!inserted && hasLoadedSessionEnd) {
            state.currentSession.messages.push(message);
            inserted = true;
          }
          if (inserted) {
            applyPendingMediaStatusUpdates(state, sessionId, message);
            removeLoadedDetachedTailMessages(state, sessionId, [message]);
          } else {
            state.detachedTailMessagesBySessionId[sessionId] = mergeMessagesById(
              detachedMessages,
              [message],
            );
            const detachedMessage = state.detachedTailMessagesBySessionId[sessionId]
              .find(item => item.id === message.id);
            if (detachedMessage) {
              applyPendingMediaStatusUpdates(state, sessionId, detachedMessage);
            }
          }
          if (message.type === 'user') {
            state.currentSession.updatedAt = message.timestamp;
          }
          state.currentSession.totalMessages += 1;
        } else if (!existsInWindow && detachedMessageIndex >= 0) {
          detachedMessages[detachedMessageIndex] = message;
          applyPendingMediaStatusUpdates(state, sessionId, detachedMessages[detachedMessageIndex]);
        }
      }
      upsertRailIndexItem(state, sessionId, message);

      // List ordering follows user activity: streamed assistant/tool messages
      // must not move updatedAt or concurrent runs keep swapping positions.
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1 && message.type === 'user') {
        state.sessions[sessionIndex].updatedAt = message.timestamp;
      }

      markSessionUnread(state, sessionId);
    },

    /** Prepend older messages when user scrolls up to load more history. */
    prependMessages(state, action: PayloadAction<{ sessionId: string; messages: CoworkMessage[]; newOffset: number }>) {
      const { sessionId, messages, newOffset } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      if (messages.length === 0) return;
      const existingIds = new Set(state.currentSession.messages.map(m => m.id));
      const toInsert = messages.filter(m => !existingIds.has(m.id));
      state.currentSession.messages = [...toInsert, ...state.currentSession.messages];
      state.currentSession.messagesOffset = newOffset;
      for (const message of toInsert) {
        applyPendingMediaStatusUpdates(state, sessionId, message);
      }
    },

    /**
     * Append newer messages when the user scrolls past the loaded window's bottom
     * (2026-10-12). 对称于 prependMessages：rail 第一条 / 搜索定位会把窗口整个换到
     * 会话前一段（setMessageWindow），那之后往下滚本该继续补消息，但此前从 store 到
     * service 都没有往「更新」方向的入口，用户滚到窗口底部就再也下不去了。
     *
     * 补的是尾部，窗口起点不动 —— 别改 messagesOffset，它不是换窗。
     */
    appendMessages(state, action: PayloadAction<{ sessionId: string; messages: CoworkMessage[] }>) {
      const { sessionId, messages } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      if (messages.length === 0) return;
      const existingIds = new Set(state.currentSession.messages.map(m => m.id));
      const toAppend = messages.filter(m => !existingIds.has(m.id));
      if (toAppend.length === 0) return;
      state.currentSession.messages = [...state.currentSession.messages, ...toAppend];
      for (const message of toAppend) {
        applyPendingMediaStatusUpdates(state, sessionId, message);
      }
    },

    /**
     * 落定一条乐观用户消息（2026-09-26）。
     *
     * 用户按下发送时先在本地画出自己的气泡，主进程把这个 turn 写进对话后在这里
     * 原地换成它回显的那条 —— 位置、时序都保住。此前用户气泡排在
     * `cowork:session:continue` 整个 IPC 之后，而那个 handler 里还压着引擎等待与
     * 模型门（实测 Elapsed 6777ms；冷启动那次 18084ms），期间输入框已清空、转圈
     * 已出现，唯独用户自己刚打的话不见 —— 用户原话「我发的内容要加载半天」。
     *
     * 只在窗口（或游离尾部）里真有这条乐观消息时才替换；找不到就交给调用方走
     * 普通 addMessage，绝不把真实消息吞掉。
     */
    settleOptimisticUserMessage(state, action: PayloadAction<{ sessionId: string; optimisticMessageId: string; message: CoworkMessage }>) {
      const { sessionId, optimisticMessageId, message } = action.payload;
      if (state.currentSession?.id === sessionId) {
        const messageIndex = state.currentSession.messages.findIndex(item => item.id === optimisticMessageId);
        if (messageIndex !== -1) {
          state.currentSession.messages[messageIndex] = message;
          applyPendingMediaStatusUpdates(state, sessionId, state.currentSession.messages[messageIndex]);
          upsertRailIndexItem(state, sessionId, message);
          const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
          if (sessionIndex !== -1) {
            state.sessions[sessionIndex].updatedAt = message.timestamp;
          }
          markSessionUnread(state, sessionId);
          return;
        }
      }
      const detachedMessages = state.detachedTailMessagesBySessionId[sessionId];
      const detachedIndex = detachedMessages?.findIndex(item => item.id === optimisticMessageId) ?? -1;
      if (detachedIndex !== -1 && detachedMessages) {
        detachedMessages[detachedIndex] = message;
        applyPendingMediaStatusUpdates(state, sessionId, detachedMessages[detachedIndex]);
      }
    },

    /**
     * 摘掉一条没有落定的乐观气泡（发送被拒、或根本没到达引擎）。
     *
     * 这一步是必须的：CoworkPromptInput 用「消息数有没有变多」来判断这句话是否
     * 已经进了对话，乐观条会把这个计数抬高一格，于是"提交在到达引擎前就被拒"
     * 的分支不再回填输入框，用户白打的字就丢了。
     */
    removeOptimisticUserMessage(state, action: PayloadAction<{ sessionId: string; optimisticMessageId: string }>) {
      const { sessionId, optimisticMessageId } = action.payload;
      if (state.currentSession?.id === sessionId) {
        const messageIndex = state.currentSession.messages.findIndex(item => item.id === optimisticMessageId);
        if (messageIndex !== -1) {
          state.currentSession.messages.splice(messageIndex, 1);
          state.currentSession.totalMessages = Math.max(0, state.currentSession.totalMessages - 1);
        }
      }
      const detachedMessages = state.detachedTailMessagesBySessionId[sessionId];
      const detachedIndex = detachedMessages?.findIndex(item => item.id === optimisticMessageId) ?? -1;
      if (detachedIndex !== -1 && detachedMessages) {
        detachedMessages.splice(detachedIndex, 1);
      }
    },

    // Runs on every streaming delta, so it intentionally leaves session
    // updatedAt untouched to keep the list order stable during runs.
    updateMessageContent(state, action: PayloadAction<{ sessionId: string; messageId: string; content: string; metadata?: Record<string, unknown> }>) {
      const { sessionId, messageId, content, metadata } = action.payload;

      if (state.currentSession?.id === sessionId) {
        const messageIndex = state.currentSession.messages.findIndex(m => m.id === messageId);
        if (messageIndex !== -1) {
          state.currentSession.messages[messageIndex].content = content;
          if (metadata) {
            const existingMetadata = state.currentSession.messages[messageIndex].metadata;
            const existingToolResultDetails = existingMetadata?.toolResultDetails as Record<string, unknown> | undefined;
            const nextToolResultDetails = metadata.toolResultDetails as Record<string, unknown> | undefined;
            state.currentSession.messages[messageIndex].metadata = {
              ...existingMetadata,
              ...metadata,
              ...(nextToolResultDetails
                ? { toolResultDetails: mergeMediaDetails(existingToolResultDetails, nextToolResultDetails) }
                : {}),
            };
          }
          upsertRailIndexItem(state, sessionId, state.currentSession.messages[messageIndex]);
        }
      }

      markSessionUnread(state, sessionId);
    },

    // High-frequency media polling updates; must not move session updatedAt.
    updateToolUseMediaStatus(state, action: PayloadAction<{ sessionId: string; toolCallId: string; details: Record<string, unknown> }>) {
      const { sessionId, toolCallId, details } = action.payload;
      const retainedDetails = retainMediaStatusUpdate(state, sessionId, toolCallId, details);

      if (state.currentSession?.id === sessionId) {
        const message = state.currentSession.messages.find(item => (
          isMediaStatusToolUseMessage(item, toolCallId, retainedDetails)
        ));
        if (message) {
          mergeMediaStatusDetailsIntoMessage(message, retainedDetails);
        }
      }
    },

    setStreaming(state, action: PayloadAction<boolean>) {
      state.isStreaming = action.payload;
    },

    setActivity(state, action: PayloadAction<CoworkActivityEvent>) {
      const event = action.payload;
      const existingTimeline = state.activityTimelineBySessionId[event.sessionId] ?? [];
      const latestEntry = existingTimeline[existingTimeline.length - 1];
      const startsNewRun = event.stage === CoworkActivityStage.PreparingRequest
        || Boolean(event.runId && latestEntry?.runId && event.runId !== latestEntry.runId);
      const timeline = startsNewRun ? [] : existingTimeline;
      const previousEntry = timeline[timeline.length - 1];
      const previousRunFinished = previousEntry?.stage === CoworkActivityStage.Completed
        || previousEntry?.stage === CoworkActivityStage.Failed;

      if (previousRunFinished && !startsNewRun) {
        return;
      }

      state.activityBySessionId[event.sessionId] = event;
      if (
        previousEntry
        && previousEntry.stage === event.stage
        && (!event.runId || !previousEntry.runId || previousEntry.runId === event.runId)
      ) {
        if (event.runId && !previousEntry.runId) {
          previousEntry.runId = event.runId;
        }
        return;
      }

      if (event.runId) {
        for (const entry of timeline) {
          if (!entry.runId) entry.runId = event.runId;
        }
      }
      if (previousEntry && previousEntry.endedAt === undefined) {
        previousEntry.endedAt = Math.max(previousEntry.timestamp, event.timestamp);
      }
      timeline.push({ ...event });
      state.activityTimelineBySessionId[event.sessionId] = timeline.slice(-32);
    },

    clearActivity(state, action: PayloadAction<string>) {
      delete state.activityBySessionId[action.payload];
      delete state.activityTimelineBySessionId[action.payload];
    },

    setContextUsage(state, action: PayloadAction<CoworkContextUsage>) {
      state.contextUsageBySessionId[action.payload.sessionId] = action.payload;
    },

    setContextCompacting(state, action: PayloadAction<{ sessionId: string; compacting: boolean }>) {
      const { sessionId, compacting } = action.payload;
      const existing = state.compactingSessionIds.includes(sessionId);
      if (compacting && !existing) {
        state.compactingSessionIds.push(sessionId);
      } else if (!compacting && existing) {
        state.compactingSessionIds = state.compactingSessionIds.filter(id => id !== sessionId);
      }
    },

    setContextMaintenance(state, action: PayloadAction<{ sessionId: string; active: boolean }>) {
      const { sessionId, active } = action.payload;
      const existing = state.contextMaintenanceSessionIds.includes(sessionId);
      if (active && !existing) {
        state.contextMaintenanceSessionIds.push(sessionId);
      } else if (!active && existing) {
        state.contextMaintenanceSessionIds = state.contextMaintenanceSessionIds.filter(id => id !== sessionId);
      }
    },

    markCompactionNotified(state, action: PayloadAction<{ sessionId: string; compactionCount: number }>) {
      state.notifiedCompactionBySessionId[action.payload.sessionId] = action.payload.compactionCount;
    },

    /** 压缩后占用仍偏高，出「开新对话」卡片。 */
    suggestSessionHandoff(state, action: PayloadAction<{ sessionId: string; compactionCount: number }>) {
      state.sessionHandoffBySessionId[action.payload.sessionId] = {
        compactionCount: action.payload.compactionCount,
      };
    },

    /**
     * 用户处理了卡片（同意或拒绝都算）：卡片关掉，并记下处理到哪次压缩。
     * 持久化不在这里做 —— slice 只改内存态，落盘由 coworkService 统一负责，
     * 保持 reducer 纯函数。
     */
    dismissSessionHandoff(state, action: PayloadAction<{ sessionId: string; compactionCount: number }>) {
      const { sessionId, compactionCount } = action.payload;
      delete state.sessionHandoffBySessionId[sessionId];
      state.sessionHandoffHandledBySessionId[sessionId] = compactionCount;
    },

    /** 启动时从 localStorage 回填「已处理」表。 */
    setSessionHandoffHandled(state, action: PayloadAction<Record<string, number>>) {
      state.sessionHandoffHandledBySessionId = action.payload;
    },

    setRemoteManaged(state, action: PayloadAction<boolean>) {
      state.remoteManaged = action.payload;
    },

    updateSessionPinned(state, action: PayloadAction<{ sessionId: string; pinned: boolean; pinOrder?: number | null }>) {
      const { sessionId, pinned, pinOrder } = action.payload;
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1) {
        state.sessions[sessionIndex].pinned = pinned;
        state.sessions[sessionIndex].pinOrder = pinned ? (pinOrder ?? state.sessions[sessionIndex].pinOrder ?? null) : null;
      }
      if (state.currentSession?.id === sessionId) {
        state.currentSession.pinned = pinned;
        state.currentSession.pinOrder = pinned ? (pinOrder ?? state.currentSession.pinOrder ?? null) : null;
      }
    },

    updateSessionTitle(state, action: PayloadAction<{ sessionId: string; title: string }>) {
      const { sessionId, title } = action.payload;
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1) {
        state.sessions[sessionIndex].title = title;
      }
      if (state.currentSession?.id === sessionId) {
        state.currentSession.title = title;
      }
    },

    updateSessionCwd(state, action: PayloadAction<{ sessionId: string; cwd: string }>) {
      const { sessionId, cwd } = action.payload;
      if (state.currentSession?.id === sessionId) {
        state.currentSession.cwd = cwd;
      }
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1 && 'cwd' in state.sessions[sessionIndex]) {
        (state.sessions[sessionIndex] as { cwd?: string }).cwd = cwd;
      }
    },

    updateCurrentSessionModelOverride(state, action: PayloadAction<{ sessionId: string; modelOverride: string }>) {
      const { sessionId, modelOverride } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      state.currentSession.modelOverride = modelOverride;
    },

    enqueuePendingPermission(state, action: PayloadAction<CoworkPermissionRequest>) {
      const alreadyQueued = state.pendingPermissions.some(
        (permission) => permission.requestId === action.payload.requestId
      );
      if (alreadyQueued) return;
      state.pendingPermissions.push(action.payload);
    },

    dequeuePendingPermission(state, action: PayloadAction<{ requestId?: string } | undefined>) {
      const requestId = action.payload?.requestId;
      if (!requestId) {
        state.pendingPermissions.shift();
        return;
      }
      state.pendingPermissions = state.pendingPermissions.filter(
        (permission) => permission.requestId !== requestId
      );
    },

    clearPendingPermissions(state) {
      state.pendingPermissions = [];
    },

    setConfig(state, action: PayloadAction<CoworkConfig>) {
      state.config = action.payload;
    },

    updateConfig(state, action: PayloadAction<Partial<CoworkConfig>>) {
      state.config = { ...state.config, ...action.payload };
    },

    clearCurrentSession(
      state,
      action: PayloadAction<{ sessionNavigationTargetId: string } | undefined>,
    ) {
      const previousSessionId = state.currentSessionId;
      state.currentSessionId = null;
      state.currentSession = null;
      state.sessionNavigationTargetId = action.payload?.sessionNavigationTargetId ?? null;
      state.isStreaming = false;
      state.remoteManaged = false;
      if (previousSessionId) {
        delete state.activityBySessionId[previousSessionId];
      }
    },

    setPlanConfirmationAwaiting(
      state,
      action: PayloadAction<{ sessionId: string; messageId: string; planTextHash: string }>,
    ) {
      const { sessionId, messageId, planTextHash } = action.payload;
      const existing = state.planConfirmations[sessionId];
      if (
        existing?.messageId === messageId
        && existing.planTextHash === planTextHash
        && existing.state === PlanConfirmationState.Awaiting
      ) {
        return;
      }
      state.planConfirmations[sessionId] = {
        sessionId,
        messageId,
        planTextHash,
        state: PlanConfirmationState.Awaiting,
        updatedAt: Date.now(),
      };
    },

    setPlanConfirmationHandled(
      state,
      action: PayloadAction<{ sessionId: string; messageId?: string; planTextHash?: string }>,
    ) {
      const { sessionId, messageId, planTextHash } = action.payload;
      const existing = state.planConfirmations[sessionId];
      if (!existing) return;
      if (messageId && existing.messageId !== messageId) return;
      state.planConfirmations[sessionId] = {
        ...existing,
        ...(planTextHash ? { planTextHash } : {}),
        state: PlanConfirmationState.Handled,
        updatedAt: Date.now(),
      };
    },

    clearPlanConfirmation(state, action: PayloadAction<string>) {
      delete state.planConfirmations[action.payload];
    },

    setDraftAttachments(state, action: PayloadAction<{ draftKey: string; attachments: DraftAttachment[] }>) {
      const { draftKey, attachments } = action.payload;
      if (attachments.length === 0) {
        delete state.draftAttachments[draftKey];
      } else {
        state.draftAttachments[draftKey] = attachments;
      }
    },

    addDraftAttachment(state, action: PayloadAction<{ draftKey: string; attachment: DraftAttachment }>) {
      const { draftKey, attachment } = action.payload;
      const existing = state.draftAttachments[draftKey] || [];
      if (existing.some(a => a.path === attachment.path)) return;
      state.draftAttachments[draftKey] = [...existing, attachment];
    },

    /**
     * 按 path 覆盖或追加（2026-10-29）。
     *
     * `addDraftAttachment` 按 path 去重，已存在的附件**永远无法升级** —— 模型不可读图
     * 时添加的图片/PDF 以纯路径落草稿，之后切到可读图模型也没法把 `isImage` 与
     * `dataUrl(s)` 补上去，发送时就只能当普通文件带过去（PDF 更是只有路径，见
     * CoworkPromptInput 的 hydrateVisionAttachments 注释）。这里按 path 就地替换，
     * 附件身份与顺序都不变。
     */
    upsertDraftAttachment(state, action: PayloadAction<{ draftKey: string; attachment: DraftAttachment }>) {
      const { draftKey, attachment } = action.payload;
      const existing = state.draftAttachments[draftKey] || [];
      const index = existing.findIndex(a => a.path === attachment.path);
      if (index === -1) {
        state.draftAttachments[draftKey] = [...existing, attachment];
        return;
      }
      const next = [...existing];
      next[index] = attachment;
      state.draftAttachments[draftKey] = next;
    },

    updateDraftAttachmentProgress(state, action: PayloadAction<{ draftKey: string; path: string; progress: number }>) {
      const { draftKey, path, progress } = action.payload;
      const existing = state.draftAttachments[draftKey];
      if (!existing) return;
      const index = existing.findIndex(a => a.path === path);
      // 找不到 = 用户已删卡或草稿已清：静默忽略，绝不 append（否则会把删掉的占位复活）。
      if (index === -1) return;
      const current = existing[index];
      if (current.uploadProgress === progress) return;
      const next = [...existing];
      next[index] = { ...current, uploadProgress: progress };
      state.draftAttachments[draftKey] = next;
    },

    clearDraftAttachments(state, action: PayloadAction<string>) {
      delete state.draftAttachments[action.payload];
    },

    setDraftSelectedTextSnippets(state, action: PayloadAction<{ draftKey: string; snippets: CoworkSelectedTextSnippet[] }>) {
      const { draftKey, snippets } = action.payload;
      if (snippets.length === 0) {
        delete state.draftSelectedTextSnippets[draftKey];
      } else {
        state.draftSelectedTextSnippets[draftKey] = snippets;
      }
    },

    addDraftSelectedTextSnippet(state, action: PayloadAction<{ draftKey: string; snippet: CoworkSelectedTextSnippet }>) {
      const { draftKey, snippet } = action.payload;
      const existing = state.draftSelectedTextSnippets[draftKey] || [];
      state.draftSelectedTextSnippets[draftKey] = [...existing, snippet];
    },

    removeDraftSelectedTextSnippet(state, action: PayloadAction<{ draftKey: string; snippetId: string }>) {
      const { draftKey, snippetId } = action.payload;
      const snippets = (state.draftSelectedTextSnippets[draftKey] || [])
        .filter(snippet => snippet.id !== snippetId);
      if (snippets.length === 0) {
        delete state.draftSelectedTextSnippets[draftKey];
      } else {
        state.draftSelectedTextSnippets[draftKey] = snippets;
      }
    },

    clearDraftSelectedTextSnippets(state, action: PayloadAction<string>) {
      delete state.draftSelectedTextSnippets[action.payload];
    },

    setDraftBrowserAnnotationBatches(
      state,
      action: PayloadAction<{ draftKey: string; batches: CoworkBrowserAnnotationBatch[] }>,
    ) {
      const { draftKey, batches } = action.payload;
      if (batches.length === 0) delete state.draftBrowserAnnotationBatches[draftKey];
      else state.draftBrowserAnnotationBatches[draftKey] = batches;
    },

    upsertDraftBrowserAnnotationBatch(
      state,
      action: PayloadAction<{ draftKey: string; batch: CoworkBrowserAnnotationBatch }>,
    ) {
      const { draftKey, batch } = action.payload;
      const existing = state.draftBrowserAnnotationBatches[draftKey] || [];
      const index = existing.findIndex(item => item.id === batch.id);
      state.draftBrowserAnnotationBatches[draftKey] = index < 0
        ? [...existing, batch]
        : existing.map(item => item.id === batch.id ? batch : item);
    },

    removeDraftBrowserAnnotationBatch(
      state,
      action: PayloadAction<{ draftKey: string; batchId: string }>,
    ) {
      const { draftKey, batchId } = action.payload;
      const batches = (state.draftBrowserAnnotationBatches[draftKey] || [])
        .filter(batch => batch.id !== batchId);
      if (batches.length === 0) delete state.draftBrowserAnnotationBatches[draftKey];
      else state.draftBrowserAnnotationBatches[draftKey] = batches;
    },

    clearDraftBrowserAnnotationBatches(state, action: PayloadAction<string>) {
      delete state.draftBrowserAnnotationBatches[action.payload];
    },

    setDraftKitIds(state, action: PayloadAction<{ draftKey: string; kitIds: string[] }>) {
      const { draftKey, kitIds } = action.payload;
      if (kitIds.length === 0) {
        delete state.draftKitIds[draftKey];
      } else {
        state.draftKitIds[draftKey] = kitIds;
      }
    },

    setDraftSkillIds(state, action: PayloadAction<{ draftKey: string; skillIds: string[] }>) {
      const { draftKey } = action.payload;
      const skillIds = normalizePersistedSkillKeys(action.payload.skillIds);
      if (skillIds.length === 0) {
        delete state.draftSkillIds[draftKey];
      } else {
        state.draftSkillIds[draftKey] = skillIds;
      }
    },

    setDraftCollaborationMode(state, action: PayloadAction<{ draftKey: string; mode: CoworkCollaborationModeType }>) {
      const { draftKey, mode } = action.payload;
      if (mode === CoworkCollaborationMode.Default) {
        delete state.draftCollaborationModes[draftKey];
      } else {
        state.draftCollaborationModes[draftKey] = mode;
      }
    },

    /**
     * 设置/清除某 agent 在首页手选的工作目录。空串 = 清除。
     * 放 redux 是为了在 CoworkView 因切菜单被卸载后仍然保留（见 state 字段注释）。
     */
    setDraftHomeWorkingDirectory(state, action: PayloadAction<{ agentId: string; workingDirectory: string }>) {
      const agentId = action.payload.agentId?.trim();
      if (!agentId) return;
      const workingDirectory = action.payload.workingDirectory?.trim() ?? '';
      if (!workingDirectory) {
        delete state.draftHomeWorkingDirectories[agentId];
      } else {
        state.draftHomeWorkingDirectories[agentId] = workingDirectory;
      }
    },

    setMediaModels(state, action: PayloadAction<{ image: MediaModel[]; video: MediaModel[] }>) {
      state.mediaModels = action.payload;
    },

    setMediaSelection(state, action: PayloadAction<{ draftKey: string; selection: MediaGenerationSelection }>) {
      const { draftKey, selection } = action.payload;
      if (selection.mode === 'none') {
        delete state.mediaSelection[draftKey];
      } else {
        state.mediaSelection[draftKey] = selection;
      }
    },
  },
});

export const {
  setCoworkActive,
  setSessions,
  setHasMoreSessions,
  appendSessions,
  setCurrentSessionId,
  setCurrentSession,
  finishSessionNavigation,
  setDraftPrompt,
  setSteerDraft,
  addPendingSteer,
  updateSteerStatus,
  removePendingSteer,
  removeRejectedSteer,
  clearSteerQueue,
  setDraftAttachments,
  addDraftAttachment,
  upsertDraftAttachment,
  updateDraftAttachmentProgress,
  clearDraftAttachments,
  setDraftSelectedTextSnippets,
  addDraftSelectedTextSnippet,
  removeDraftSelectedTextSnippet,
  clearDraftSelectedTextSnippets,
  setDraftBrowserAnnotationBatches,
  upsertDraftBrowserAnnotationBatch,
  removeDraftBrowserAnnotationBatch,
  clearDraftBrowserAnnotationBatches,
  addSession,
  addSessionToList,
  updateSessionStatus,
  setSessionInputLocked,
  updateSessionGoal,
  openBtwThread,
  closeBtwThread,
  clearBtwEntries,
  setBtwDraft,
  setBtwSelectedTextSnippets,
  clearBtwDraftIfUnchanged,
  clearBtwComposerIfUnchanged,
  appendBtwEntry,
  settleBtwEntry,
  deleteSession,
  deleteSessions,
  setMessageRailIndexLoading,
  setMessageRailIndex,
  setMessageWindow,
  addMessage,
  settleOptimisticUserMessage,
  removeOptimisticUserMessage,
  prependMessages,
  appendMessages,
  updateMessageContent,
  updateToolUseMediaStatus,
  setStreaming,
  setActivity,
  clearActivity,
  setContextUsage,
  setContextCompacting,
  setContextMaintenance,
  markCompactionNotified,
  suggestSessionHandoff,
  dismissSessionHandoff,
  setSessionHandoffHandled,
  setRemoteManaged,
  updateSessionPinned,
  updateSessionTitle,
  updateSessionCwd,
  updateCurrentSessionModelOverride,
  enqueuePendingPermission,
  dequeuePendingPermission,
  clearPendingPermissions,
  setConfig,
  updateConfig,
  clearCurrentSession,
  setPlanConfirmationAwaiting,
  setPlanConfirmationHandled,
  clearPlanConfirmation,
  setDraftKitIds,
  setDraftHomeWorkingDirectory,
  setDraftSkillIds,
  setDraftCollaborationMode,
  setMediaModels,
  setMediaSelection,
} = coworkSlice.actions;

export default coworkSlice.reducer;
