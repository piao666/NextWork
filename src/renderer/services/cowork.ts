import { classifyErrorKey, CoworkErrorI18nKey, isCoworkErrorI18nKey } from '../../common/coworkErrorClassify';
import {
  ContextCompactionMode,
  ContextCompactionStatus,
  CoworkSystemMessageKind,
} from '../../common/coworkSystemMessages';
import type { OpenClawSessionPatch } from '../../common/openclawSession';
import {
  type CoworkBtwAbortRequest,
  CoworkBtwStatus,
  type CoworkBtwSubmitRequest,
  normalizeCoworkBtwQuestion,
} from '../../shared/cowork/btw';
import {
  COWORK_MESSAGE_PAGE_SIZE,
  COWORK_SESSION_PAGE_SIZE,
  CoworkActivityStage,
  CoworkContextUsageRefreshMode,
  type CoworkContextUsageRefreshMode as CoworkContextUsageRefreshModeType,
  CoworkContextUsageSource,
  CoworkOnboardingMessageKind,
  DIRECT_REPLAY_PROMPT_MARKER,
} from '../../shared/cowork/constants';
import { normalizeCoworkGoal } from '../../shared/cowork/goal';
import { getCoworkImageAttachmentDiagnostics } from '../../shared/cowork/imageAttachments';
import type { CoworkMessageRailIndexItem } from '../../shared/cowork/rail';
import type { CoworkSelectedTextSnippet } from '../../shared/cowork/selectedText';
import {
  type CoworkSteerRequest,
  CoworkSteerStatus,
} from '../../shared/cowork/steer';
import { buildHomeModelContext } from '../components/cowork/agentModelSelection';
import {
  createDirectTypewriter,
  type DirectTypewriter,
} from '../components/cowork/directTypewriter';
import { selectIsPostpaidEnterpriseAccount } from '../features/enterpriseAccount/selectors';
import { store } from '../store';
import {
  addMessage,
  addPendingSteer,
  addSession,
  addSessionToList,
  appendBtwEntry,
  appendMessages,
  appendSessions,
  clearBtwComposerIfUnchanged,
  clearCurrentSession,
  clearPendingPermissions,
  deleteSession as deleteSessionAction,
  deleteSessions as deleteSessionsAction,
  dequeuePendingPermission,
  dismissSessionHandoff,
  enqueuePendingPermission,
  finishSessionNavigation as finishSessionNavigationAction,
  markCompactionNotified,
  openBtwThread,
  prependMessages,
  removeOptimisticUserMessage,
  setActivity,
  setConfig,
  setContextCompacting,
  setContextMaintenance,
  setContextUsage,
  setCurrentSession,
  setCurrentSessionId,
  setHasMoreSessions,
  setMessageRailIndex,
  setMessageRailIndexLoading,
  setMessageWindow,
  setRemoteManaged,
  setSessionHandoffHandled,
  setSessionInputLocked,
  setSessions,
  setStreaming,
  settleBtwEntry,
  settleOptimisticUserMessage,
  suggestSessionHandoff,
  updateCurrentSessionModelOverride,
  updateMessageContent,
  updateSessionCwd,
  updateSessionGoal,
  updateSessionPinned,
  updateSessionStatus,
  updateSessionTitle,
  updateSteerStatus,
  updateToolUseMediaStatus,
} from '../store/slices/coworkSlice';
import { clearActiveSkills, setActiveSkillIds } from '../store/slices/skillSlice';
import type {
  CoworkApiConfig,
  CoworkConfigUpdate,
  CoworkContextUsage,
  CoworkContinueOptions,
  CoworkForkSessionOptions,
  CoworkMemoryStats,
  CoworkPermissionResult,
  CoworkSandboxProgress,
  CoworkSandboxStatus,
  CoworkSession,
  CoworkSessionListResult,
  CoworkStartOptions,
  CoworkUserMemoryEntry,
  OpenClawEngineStatus,
  OpenClawGatewayRepairResult,
  OpenClawSessionPolicyConfig,
} from '../types/cowork';
import { CoworkSessionStatusValue } from '../types/cowork';
import { agentService } from './agent';
import { authService } from './auth';
import { resolveFriendlyCoworkErrorText } from './coworkErrorDisplay';
import { CoworkQueuedFollowUpCoordinator } from './coworkQueuedFollowUpCoordinator';
import {
  getPreservedMessageWindow,
  shouldReloadCurrentSessionForChange,
} from './coworkSessionRefreshPolicy';
import { i18nService } from './i18n';
import {
  forgetSessionModelMode,
  HOME_CONTEXT_KEY,
  type HomeModelContextOptions,
  isManualModelSelectionForSession,
} from './modelModePreference';
import {
  readSessionHandoffHandledMap,
  writeSessionHandoffHandled,
} from './sessionHandoffPreference';

const STREAM_ERROR_DUPLICATE_WINDOW_MS = 10_000;
const ASSISTANT_PRESENTATION_MIN_TOTAL_CHARS = 80;
const ASSISTANT_PRESENTATION_MIN_JUMP_CHARS = 24;
const maybeHandleAuthError = (key: string | null): void => {
  if (key === CoworkErrorI18nKey.AuthInvalid || key === CoworkErrorI18nKey.OAuthInvalid) {
    void authService.forceLogout('登录已过期，请重新登录');
  }
};

/**
 * 一段错误原文对应的 cowork 错误 key —— 传进来的已经是本地化文案时直接认它，
 * 否则交给 ERROR_RULES 归类；认不出返回 null。
 *
 * 同时给「只要译文」的 classifyError 和「译文与 key 都要落库」的失败分支用，
 * 免得同一段文本在两处各归类一次、给出不一致的结论。
 */
const resolveCoworkErrorKey = (error: string): string | null => {
  const normalized = error.trim();
  if (!normalized) return null;
  return isCoworkErrorI18nKey(normalized) ? normalized : classifyErrorKey(normalized);
};

const classifyError = (error: string): string => {
  const normalized = error.trim();
  if (!normalized) return error;

  maybeHandleAuthError(resolveCoworkErrorKey(normalized));
  return resolveFriendlyCoworkErrorText({
    error,
    isPostpaid: selectIsPostpaidEnterpriseAccount(store.getState()),
    localizeUnclassified: true,
  });
};

const normalizeErrorText = (text: string): string => text.trim();

const hasRecentMatchingErrorMessage = (
  session: CoworkSession | null | undefined,
  rawError: string,
  displayError: string,
): boolean => {
  if (!session) return false;

  const expectedTexts = new Set(
    [rawError, displayError]
      .map(normalizeErrorText)
      .filter(Boolean),
  );
  if (expectedTexts.size === 0) return false;

  const duplicateAfter = Date.now() - STREAM_ERROR_DUPLICATE_WINDOW_MS;
  return session.messages.some((message) => {
    const isVisibleErrorMessage =
      message.type === 'system'
      || (message.type === 'assistant' && message.metadata?.isError === true);
    if (!isVisibleErrorMessage || message.timestamp < duplicateAfter) {
      return false;
    }

    const messageTexts = [
      message.content,
      typeof message.metadata?.error === 'string' ? message.metadata.error : '',
    ].map(normalizeErrorText);

    return messageTexts.some((text) => expectedTexts.has(text));
  });
};

const CONTEXT_USAGE_REFRESH_DELAY_MS = 800;
const FINAL_CONTEXT_USAGE_REFRESH_DELAYS_MS = [800, 2500, 6000, 12000] as const;
/**
 * 「压缩后占用仍偏高 → 建议开新对话（继承胶囊精华）」的触发阈值（百分比，0-100）。
 *
 * 取自现有 warning 线（引擎侧 `resolveContextUsageStatus` 用 ≥70 判 warning）前一步，
 * 给用户一步提前量从容换车，而不是等卡死了才动。做成常量便于一处校准：
 * 第一个真实长会话跑完若发现压缩后普遍降到 20% 以下、这里从不命中，
 * 就该改成按 usedTokens 绝对值判定（见 plan 里的「需要实测校准的点」）。
 */
const SESSION_HANDOFF_PERCENT_THRESHOLD = 60;
const CONTEXT_USAGE_AUTO_SUPPRESSION_MS = 5 * 60 * 1000;
const CONTEXT_USAGE_REFRESH_BACKOFF_MS = 30_000;
const MANUAL_CONTEXT_COMPACTION_WATCHDOG_MS = 130_000;
const NEW_USER_WELCOME_STREAM_INTERVAL_MS = 26;
const NEW_USER_WELCOME_STREAM_CHUNK_SIZE = 2;
// 初始化每个阶段（loadConfig / loadSessions / 引擎状态）各自的截止时间。
// 一个卡住的 IPC 不能让 Cowork 视图永远停在加载页。
const COWORK_INIT_STAGE_TIMEOUT_MS = 12_000;
// 引擎回「会话还在跑」时，那个 turn 有可能其实已经卡死：既不发任何流事件，也不
// 结束。静默超过这个时长就按卡死处理（停止它并把失败显示出来），而不是把界面
// 硬撑在运行中。2026-09-21 incident：continue 派发到引擎后 5 分钟零事件，之后每次
// 发送都只拿回 `still running`，界面永远停在「正在准备请求…」且不报任何错。
const STALLED_TURN_SILENCE_MS = 90_000;
// 停掉僵尸 turn 之后，等它经 IPC 广播回来的 idle / Completed 落地再写失败态。
const STALLED_TURN_SETTLE_MS = 500;

const restoreCurrentAgentDefaultSkills = (): void => {
  const state = store.getState();
  const currentAgent = state.agent.agents.find((agent) => agent.id === state.agent.currentAgentId);
  if (currentAgent?.skillIds?.length) {
    store.dispatch(setActiveSkillIds(currentAgent.skillIds));
  } else {
    store.dispatch(clearActiveSkills());
  }
};

/**
 * 手动压缩的结果 —— 两个布尔缺一不可，理由见 compactContext 的说明。
 *
 *   - `ok=false`：这次调用压根没走通（没有 API、引擎报错、超时）。卡片该留着，
 *     用户还能改选「新建对话」。
 *   - `ok=true, compacted=false`：**Noop** —— 引擎跑完了，但没腾出空间。
 *   - `reason`：引擎给的**没压成的原因**（`sessions.compact` 的 `result.reason`）。
 *     2026-10-15 新增。原先这一支不管什么原因都算进上面那条 Noop，界面统一说
 *     「当前上下文无需压缩」——其中 `no sessionId`（引擎里根本没有这个会话，
 *     刚换绑出来的新会话就是这种）**说反了**：它不是「无需压缩」，是「找不到会话」。
 *     带上 reason 才分得开，也才谈得上按原因分流（见 CoworkSessionDetail 的
 *     handleCompactAndContinue：`no sessionId` 直接跳过压缩接着发）。
 */
export type ManualContextCompactionOutcome = {
  ok: boolean;
  compacted: boolean;
  reason?: string;
};

class CoworkService {
  private streamListenerCleanups: Array<() => void> = [];
  private initialized = false;
  private openClawStatus: OpenClawEngineStatus | null = null;
  private openClawStatusListeners = new Set<(status: OpenClawEngineStatus) => void>();
  private openClawEngineListenerAttached = false;
  private latestLoadSessionsRequestId = 0;
  private latestLoadSessionRequestId = 0;
  // —— 会话切换防抖（2026-11-24 卡死案）：侧边栏连点时每一下都会实打实发一次
  // 全量 getSession IPC，90 秒连切 ~17 个会话后主进程被同步重活冻死 107~240s
  // （TickWatchdog 日志可证）。leading+trailing 防抖：首击立即执行（不加迟滞），
  // 窗口内的后续点击合并、只执行最后一次；中间调用方拿同一个最终结果结算。
  private sessionNavigationDebounceMs = 250;
  private sessionNavigationDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionNavigationLastFireAt = 0;
  private sessionNavigationPending: {
    sessionId: string;
    options: { preserveLoadedRange?: boolean };
  } | null = null;
  private sessionNavigationWaiters: Array<(session: CoworkSession | null) => void> = [];
  private contextUsageRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private contextUsageInFlightBySessionId = new Map<string, Promise<CoworkContextUsage | null>>();
  private contextUsageAutoSuppressedUntilBySessionId = new Map<string, number>();
  private contextUsageBackoffUntil = new Map<string, number>();
  private contextCompactionWatchdogs = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Keyed by sessionId：刚压完、还没拿到准确占用的那次 compactionCount。
   *
   * 为什么需要「等下一次」：压缩完成事件到达时引擎上报的用量还是压缩前的读数
   * （真实指标要等引擎侧 1500ms 二次刷新回写，见 openclawRuntimeAdapter 里
   * handleAgentCompactionEvent 之后的 refreshAndEmitContextUsage）。此刻读 percent
   * 必然偏高、会把每一次压缩都判成「仍很高」。所以这里只记下次数，
   * 下一次 handleContextUsageUpdate 到达时消费掉它再判定。
   */
  private pendingHandoffCompactionBySessionId = new Map<string, number>();
  /**
   * 每条会话最后一次收到真实流事件（activity / message / delta / complete）的
   * 时刻。用来区分「真的还在跑」和「引擎以为还在跑、其实早就没动静」的僵尸
   * turn —— 判据见 STALLED_TURN_SILENCE_MS。
   */
  private lastTurnEventAt = new Map<string, number>();
  /**
   * 已经画在界面上、还没等到主进程回显的乐观用户气泡，按会话排队（FIFO）。
   * 发送时先本地渲染，主进程把这条 turn 写进对话后按内容出队、原地落定。
   * 来龙去脉见 coworkSlice 的 settleOptimisticUserMessage。
   */
  private pendingOptimisticUserMessages = new Map<string, Array<{ id: string; content: string }>>();
  private newUserWelcomeAnimationTimer: ReturnType<typeof setInterval> | null = null;
  private assistantPresentationStreams = new Map<string, {
    sessionId: string;
    messageId: string;
    targetContent: string;
    metadata?: Record<string, unknown>;
    typewriter: DirectTypewriter;
  }>();
  private readonly btwAbortRunIds = new Set<string>();
  private readonly queuedFollowUpCoordinator = new CoworkQueuedFollowUpCoordinator({
    getState: () => store.getState(),
    dispatch: store.dispatch,
    continueSession: options => this.continueSession(options),
    stopSession: sessionId => this.stopSessionRuntime(sessionId),
    log: (level, message, error) => {
      this.logDiagnostic(level, `[CoworkSteer] ${message}`, error);
    },
  });

  /**
   * 用户是不是手选模型模式（auto 开关的关闭态）。主进程按它决定"要不要自己换
   * 模型"：auto 态报错自己换、手选态一律不换且如实展示报错。
   *
   * 为什么不能光看数据层：主进程判定 auto failover / 档位路由时靠
   * `session.modelOverride !== agent 默认模型` 认手选，而 UI 手选会把选中的模型
   * 同时写进 agent 默认模型 —— 两者相等，那个判据认不出来，于是手选模型被上游
   * 下架后任务会被悄悄换到别的模型上跑，而不是停下来报错（2026-09-22 用户要求：
   * 非 auto 模式必须第一时间停止并在对话里标注模型不可用）。
   *
   * ⚠️ 这个值要经 renderer → preload → main 各 handler → adapter
   * startSession/continueSession → runTurn 的 `manualModelSelection` 一路透传，
   * **哪一段漏传，那一层就恒为 false** —— 等于把用户的手选当成 auto 去自动换
   * 模型（2026-09-22 实测踩过）。改这条链时逐段确认，别只改一半。
   * 完整纪律见 src/main/libs/agentEngine/coworkAutoFailover.ts 文件头。
   *
   * 模式偏好按会话归属（services/modelModePreference.ts）：调用点必须把它要提交
   * 的那个会话 id 传进来，别再用 app 级单键 —— 否则在新任务里拨一次 auto 会把
   * 所有老对话一起按 auto 处理（2026-09-24 用户实测的"影响其他对话"）。
   */
  private resolveManualModelSelection(sessionId?: string | null): boolean {
    const sid = sessionId?.trim() ?? '';
    // 会话的 override 也要一起交给判定：新建会话不再预填 override（09-29），
    // 「override 明确为空」因此成了「这是新对话、按 auto」的可靠信号 —— 只传 id
    // 的话判定只能回落 app 级预设，新对话的首条消息会被当成手选。
    // 只认 currentSession（带完整字段的那个）：不是它名下的会话就拿不到 override，
    // 传 undefined（＝未知 → 回落 app 级预设），别传空串（＝误判成新会话）。
    const { currentSession } = store.getState().cowork;
    const session = currentSession?.id === sid ? currentSession : undefined;
    // 没有 sessionId 的调用方（新建对话上下文）还得知道"当前数字员工配的是哪个
    // 模型"：2026-10-26 口径 ③ 起，员工的 `model` **非空且能解析**（之四起这个字段
    // 表示"该员工最后一次的档位"，空 = auto）时提交按手选透传，否则界面显示着员工模型、
    // 主进程却按 auto 把它交给复杂度路由换档。主 agent 与"跟随 auto"的员工仍是 auto
    // （口径 ①④）。
    return isManualModelSelectionForSession(sid, session?.modelOverride, this.resolveHomeContextAgentModel());
  }

  /**
   * 新建对话上下文判定要用的「当前数字员工的模型」。
   *
   * 只在没有 sessionId 时被用到（见 isManualModelSelectionForSession 的第三个参数）。
   * 内容由 `buildHomeModelContext` 组装（主 agent 标记 / 员工模型 / 可解析性），
   * 与显示侧（CoworkPromptInput 的 resolveModeForCurrentContext）、建会话侧
   * （CoworkView 的 handleStartSession）**同一份函数**，否则会出现"界面显示模型名、
   * 提交却是 auto"的错位。
   *
   * `resolveHomeContextManualMode` 内部拿 `isModelResolvable` 用当前账号的模型清单判
   * —— 员工模型被上游下架、或清单还没拉回来时判成解析不出来，那条判定就按 auto 走，
   * 交给 auto 的自愈链去修基线，而不是把一个失效引用钉成手选（钉了就是发送前被
   * "模型不可用"闸门拦死）。
   */
  private resolveHomeContextAgentModel(): HomeModelContextOptions {
    const state = store.getState();
    const agent = state.agent.agents.find((item) => item.id === state.agent.currentAgentId);
    return buildHomeModelContext({
      agentId: state.agent.currentAgentId,
      agentIsDefault: agent?.isDefault,
      agentModel: agent?.model ?? '',
      availableModels: state.model.availableModels,
    });
  }

  private logDiagnostic(
    level: 'info' | 'warn' | 'error' | 'debug',
    message: string,
    error?: unknown,
  ): void {
    const formatted = `[CoworkService] ${message}`;
    if (level === 'warn') {
      console.warn(formatted, ...(error === undefined ? [] : [error]));
    } else if (level === 'error') {
      console.error(formatted, ...(error === undefined ? [] : [error]));
    } else if (level === 'debug') {
      console.debug(formatted);
    } else {
      console.log(formatted);
    }
    const persistedMessage = error === undefined
      ? message
      : `${message} error=${error instanceof Error ? error.message : String(error)}`;
    try {
      window.electron?.log?.fromRenderer?.(
        level,
        'CoworkService',
        persistedMessage.replace(/\s+/g, ' ').trim().slice(0, 500),
      );
    } catch {
      // Diagnostics must never interrupt session or queued-follow-up handling.
    }
  }

  /**
   * 记下「这条会话刚有过真实动静」，供 STALLED_TURN_SILENCE_MS 判断那个
   * turn 到底还活不活着。只在收到引擎事件时调用 —— 用户点发送本身不算。
   */
  private markTurnEvent(sessionId: string): void {
    this.lastTurnEventAt.set(sessionId, Date.now());
  }

  private setCurrentSessionStreaming(sessionId: string, isStreaming: boolean, reason: string): void {
    if (!isStreaming) {
      this.stopAssistantPresentations(sessionId, true);
      this.lastTurnEventAt.delete(sessionId);
    }
    const state = store.getState().cowork;
    const currentSessionId = state.currentSession?.id ?? state.currentSessionId;
    if (currentSessionId !== sessionId) {
      this.logDiagnostic(
        'debug',
        `ignored streaming=${isStreaming} for non-current session ${sessionId}; current=${currentSessionId ?? 'none'}; reason=${reason}.`,
      );
      return;
    }
    store.dispatch(setStreaming(isStreaming));
  }

  private assistantPresentationKey(sessionId: string, messageId: string): string {
    return `${sessionId}:${messageId}`;
  }

  private stopAssistantPresentations(sessionId: string, flush = false): void {
    let stoppedCount = 0;
    let bufferedChars = 0;
    for (const [key, entry] of this.assistantPresentationStreams) {
      if (entry.sessionId !== sessionId) continue;
      stoppedCount += 1;
      bufferedChars += Math.max(0, entry.targetContent.length - entry.typewriter.getVisibleText().length);
      entry.typewriter.stop();
      this.assistantPresentationStreams.delete(key);
      if (flush) {
        store.dispatch(updateMessageContent({
          sessionId,
          messageId: entry.messageId,
          content: entry.targetContent,
          metadata: { ...entry.metadata, isStreaming: false },
        }));
      }
    }
    if (stoppedCount > 0) {
      this.logDiagnostic(
        'debug',
        `assistant presentation stopped: session=${sessionId}; messages=${stoppedCount}; bufferedChars=${bufferedChars}; flush=${flush}.`,
      );
    }
  }

  private shouldSmoothAssistantContent(
    content: string,
    metadata?: Record<string, unknown>,
  ): boolean {
    return Array.from(content).length >= ASSISTANT_PRESENTATION_MIN_TOTAL_CHARS
      && metadata?.isFinal !== true
      && metadata?.isStreaming !== false
      && metadata?.isThinking !== true
      && metadata?.isCommentary !== true
      && metadata?.isError !== true;
  }

  private startAssistantPresentation(
    sessionId: string,
    messageId: string,
    initialContent: string,
    targetContent: string,
    metadata?: Record<string, unknown>,
  ): void {
    const key = this.assistantPresentationKey(sessionId, messageId);
    this.assistantPresentationStreams.get(key)?.typewriter.stop();

    const entry = {
      sessionId,
      messageId,
      targetContent,
      metadata,
      typewriter: null as unknown as DirectTypewriter,
    };
    entry.typewriter = createDirectTypewriter((visibleContent) => {
      const activeEntry = this.assistantPresentationStreams.get(key);
      if (activeEntry !== entry) return;
      const completed = visibleContent === entry.targetContent;
      store.dispatch(updateMessageContent({
        sessionId,
        messageId,
        content: visibleContent,
        metadata: completed
          ? entry.metadata
          : { ...entry.metadata, isStreaming: true, isFinal: false },
      }));
      if (completed) {
        entry.typewriter.stop();
        this.assistantPresentationStreams.delete(key);
      }
    }, initialContent);
    this.assistantPresentationStreams.set(key, entry);
    entry.typewriter.push(targetContent);
  }

  private presentAssistantMessageUpdate(
    sessionId: string,
    messageId: string,
    content: string,
    metadata?: Record<string, unknown>,
  ): boolean {
    const key = this.assistantPresentationKey(sessionId, messageId);
    const activeEntry = this.assistantPresentationStreams.get(key);
    const session = store.getState().cowork.currentSession;
    const currentMessage = session?.id === sessionId
      ? session.messages.find(message => message.id === messageId)
      : undefined;
    const mergedMetadata = { ...currentMessage?.metadata, ...activeEntry?.metadata, ...metadata };
    if (
      session?.id !== sessionId
      || session.status !== CoworkSessionStatusValue.Running
      || !this.shouldSmoothAssistantContent(content, mergedMetadata)
      || (currentMessage && !content.startsWith(currentMessage.content))
    ) {
      activeEntry?.typewriter.stop();
      this.assistantPresentationStreams.delete(key);
      return false;
    }
    if (activeEntry) {
      activeEntry.targetContent = content;
      activeEntry.metadata = mergedMetadata;
      activeEntry.typewriter.push(content);
      return true;
    }

    if (
      currentMessage?.type !== 'assistant'
      || Array.from(content.slice(currentMessage.content.length)).length < ASSISTANT_PRESENTATION_MIN_JUMP_CHARS
    ) {
      return false;
    }

    this.startAssistantPresentation(
      sessionId,
      messageId,
      currentMessage.content,
      content,
      mergedMetadata,
    );
    return true;
  }

  async init(): Promise<void> {
    if (this.initialized) return;

    // 「开新对话」卡片的已处理记录从 localStorage 回填。必须早于
    // setupStreamListeners：首屏那批 usage 更新若赶在回填之前到达，会把
    // 已经处理过的会话重新判成「没处理过」而重复弹卡。
    store.dispatch(setSessionHandoffHandled(readSessionHandoffHandledMap()));

    // Attach listeners before reads so a slow initial snapshot cannot miss
    // real-time events. Each snapshot is isolated and bounded: the Cowork view
    // must never remain on a permanent loading screen because one IPC stalls.
    this.setupStreamListeners();
    this.setupOpenClawEngineListeners();

    const runStage = async (label: string, task: () => Promise<unknown>): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          task(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error(`${label} timed out after ${COWORK_INIT_STAGE_TIMEOUT_MS}ms`)),
              COWORK_INIT_STAGE_TIMEOUT_MS,
            );
          }),
        ]);
      } catch (error) {
        this.logDiagnostic('warn', `initialization stage ${label} failed: ${String(error)}`);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    await Promise.all([
      runStage('loadConfig', () => this.loadConfig()),
      runStage('loadSessions', () => this.loadSessions()),
      runStage('loadOpenClawEngineStatus', () => this.loadOpenClawEngineStatus()),
    ]);

    this.initialized = true;
  }

  private setupStreamListeners(): void {
    const cowork = window.electron?.cowork;
    if (!cowork) return;

    // Clean up any existing listeners
    this.cleanupListeners();

    const activityCleanup = cowork.onStreamActivity?.((activity) => {
      this.markTurnEvent(activity.sessionId);
      const stateBeforeActivity = store.getState().cowork;
      const currentSessionId = stateBeforeActivity.currentSessionId;
      if (
        currentSessionId?.startsWith('temp-')
        && currentSessionId !== activity.sessionId
        && !stateBeforeActivity.activityTimelineBySessionId[activity.sessionId]?.length
      ) {
        const pendingActivity = stateBeforeActivity.activityBySessionId[currentSessionId];
        if (pendingActivity) {
          store.dispatch(setActivity({
            ...pendingActivity,
            sessionId: activity.sessionId,
            runId: activity.runId,
          }));
        }
      }
      store.dispatch(setActivity(activity));
      if (currentSessionId?.startsWith('temp-') && currentSessionId !== activity.sessionId) {
        store.dispatch(setActivity({
          ...activity,
          sessionId: currentSessionId,
        }));
      }
    });
    if (activityCleanup) {
      this.streamListenerCleanups.push(activityCleanup);
    }

    // Message listener - also check if session exists (for IM-created sessions)
    const messageCleanup = cowork.onStreamMessage(async ({ sessionId, message, beforeMessageId }) => {
      this.markTurnEvent(sessionId);
      // Debug: log user messages to check if imageAttachments are preserved
      if (message.type === 'user') {
        const meta = message.metadata as Record<string, unknown> | undefined;
        console.log('[CoworkService] onStreamMessage received user message', {
          sessionId,
          messageId: message.id,
          hasMetadata: !!meta,
          metadataKeys: meta ? Object.keys(meta) : [],
          ...getCoworkImageAttachmentDiagnostics(
            Array.isArray(meta?.imageAttachments) ? meta.imageAttachments : undefined,
          ),
        });
      }
      // Check if session exists in current list
      const state = store.getState().cowork;
      const sessionExists = state.sessions.some(s => s.id === sessionId);

      console.log('[CoworkService] onStreamMessage: sessionId=', sessionId, 'type=', message.type, 'sessionExists=', sessionExists, 'totalSessions=', state.sessions.length);
      if (!sessionExists) {
        // Session was created by IM or another source, refresh the session list
        console.log('[CoworkService] onStreamMessage: session NOT found in Redux, calling loadSessions...');
        await this.loadSessions();
        const newState = store.getState().cowork;
        const nowExists = newState.sessions.some(s => s.id === sessionId);
        console.log('[CoworkService] onStreamMessage: after loadSessions, sessionExists=', nowExists, 'totalSessions=', newState.sessions.length);
      }

      // A new user turn means this session is actively running again
      // (especially important for IM-triggered turns that do not call continueSession from renderer).
      const sessionState = store.getState().cowork;
      const session = sessionState.currentSession?.id === sessionId
        ? sessionState.currentSession
        : sessionState.sessions.find(session => session.id === sessionId);
      if (message.type === 'user' || (
        (message.type === 'assistant' || message.type === 'tool_use' || message.type === 'tool_result')
        && message.metadata?.isFinal !== true
        && (!session || session.status === CoworkSessionStatusValue.Running)
      )) {
        store.dispatch(updateSessionStatus({ sessionId, status: 'running' }));
        this.queuedFollowUpCoordinator.handleSessionRunning(sessionId);
      }
      if (beforeMessageId) {
        console.log('[ThinkingOrder] renderer received message with beforeMessageId=', beforeMessageId, 'messageId=', message.id, 'isThinking=', !!(message.metadata as any)?.isThinking);
      }
      // A promoted direct session replays its history to the engine as ONE
      // composed user message (DIRECT_REPLAY_PROMPT_MARKER) so the model keeps
      // context. The engine echoes that composed message back through this
      // stream, but the renderer already migrated the original per-turn
      // bubbles into the session (CoworkView promote) — displaying the
      // composed block too would duplicate the whole exchange as one blob.
      if (message.type === 'user' && typeof message.content === 'string' && message.content.includes(DIRECT_REPLAY_PROMPT_MARKER)) {
        console.log('[CoworkService] skipping composed direct-replay user message for session', sessionId);
        return;
      }
      // 这条 user 消息是不是本地已经乐观画过的那条？是就原地落定（换成主进程
      // 回显的 id 与 metadata），不追加第二条气泡；不是则照常插入 —— 主进程的
      // 回显永远优先，绝不让乐观渲染吞掉一条真实消息。
      if (message.type === 'user' && typeof message.content === 'string') {
        const optimisticMessageId = this.consumeOptimisticUserMessage(sessionId, message.content);
        if (optimisticMessageId && this.optimisticUserMessageExists(sessionId, optimisticMessageId)) {
          store.dispatch(settleOptimisticUserMessage({ sessionId, optimisticMessageId, message }));
          this.logDiagnostic(
            'debug',
            `[CoworkOptimisticUser] settled locally-drawn bubble ${optimisticMessageId} `
            + `with the echoed message ${message.id} for session ${sessionId}.`,
          );
          return;
        }
      }
      const currentSession = store.getState().cowork.currentSession;
      const messageMetadata = message.type === 'assistant' && session && session.status !== CoworkSessionStatusValue.Running
        ? { ...message.metadata, isStreaming: false }
        : message.metadata;
      if (
        message.type === 'assistant'
        && currentSession?.id === sessionId
        && currentSession.messages.some(existing => existing.id === message.id)
      ) {
        if (!this.presentAssistantMessageUpdate(sessionId, message.id, message.content, messageMetadata)) {
          store.dispatch(updateMessageContent({ sessionId, messageId: message.id, content: message.content, metadata: messageMetadata }));
        }
        return;
      }
      if (
        message.type === 'assistant'
        && currentSession?.id === sessionId
        && currentSession.status === CoworkSessionStatusValue.Running
        && this.shouldSmoothAssistantContent(message.content, message.metadata)
      ) {
        const initialContent = Array.from(message.content).slice(0, 2).join('');
        store.dispatch(addMessage({
          sessionId,
          beforeMessageId,
          message: {
            ...message,
            content: initialContent,
            metadata: { ...message.metadata, isStreaming: true, isFinal: false },
          },
        }));
        this.startAssistantPresentation(
          sessionId,
          message.id,
          initialContent,
          message.content,
          message.metadata,
        );
        return;
      }
      store.dispatch(addMessage({ sessionId, message: { ...message, metadata: messageMetadata }, beforeMessageId }));
    });
    this.streamListenerCleanups.push(messageCleanup);

    // Message update listener (for streaming content updates)
    const firstContentBySession = new Set<string>();
    const messageUpdateCleanup = cowork.onStreamMessageUpdate(({ sessionId, messageId, content, metadata }) => {
      this.markTurnEvent(sessionId);
      // Timing diagnostic: the FIRST non-final assistant content delta on a real
      // (non temp-) session bounds the time-to-first-byte the user perceives.
      // The synthetic temp session is replaced on start; keying on sessionId with
      // a per-session one-shot keeps this from double-counting across chunks.
      if (
        !sessionId.startsWith('temp-')
        && !firstContentBySession.has(sessionId)
        && metadata?.isFinal !== true
        && typeof content === 'string'
        && content.trim().length > 0
      ) {
        firstContentBySession.add(sessionId);
        const sendAtMs = (window as { __coworkLastSendAtMs?: number }).__coworkLastSendAtMs ?? null;
        const deltaMs = sendAtMs !== null ? Date.now() - sendAtMs : null;
        this.logDiagnostic(
          'info',
          `[CoworkFirstResponseTiming] first assistant content chunk for session ${sessionId} (content.length=${content.length}${deltaMs !== null ? `, sendToFirstChunkMs=${deltaMs}ms` : ''})`,
        );
      }
      const state = store.getState().cowork;
      const session = state.currentSession?.id === sessionId
        ? state.currentSession
        : state.sessions.find(session => session.id === sessionId);
      if (metadata?.isFinal !== true && (!session || session.status === CoworkSessionStatusValue.Running)) {
        store.dispatch(updateSessionStatus({ sessionId, status: 'running' }));
        this.queuedFollowUpCoordinator.handleSessionRunning(sessionId);
      }
      if (metadata?.isFinal === true && typeof metadata.model === 'string' && metadata.model.trim()) {
        this.logDiagnostic(
          'debug',
          `received final message metadata for session ${sessionId}, message ${messageId}, model ${metadata.model}`,
        );
      }
      const presentationMetadata = session && session.status !== CoworkSessionStatusValue.Running
        ? { ...metadata, isStreaming: false }
        : metadata;
      if (!this.presentAssistantMessageUpdate(sessionId, messageId, content, presentationMetadata)) {
        store.dispatch(updateMessageContent({ sessionId, messageId, content, metadata: presentationMetadata }));
      }
    });
    this.streamListenerCleanups.push(messageUpdateCleanup);

    const mediaStatusPollCleanup = cowork.onMediaStatusPollUpdate?.(({ sessionId, toolCallId, details }) => {
      const session = store.getState().cowork.sessions.find(s => s.id === sessionId);
      if (session?.status !== 'completed') {
        store.dispatch(updateSessionStatus({ sessionId, status: 'running' }));
        this.queuedFollowUpCoordinator.handleSessionRunning(sessionId);
      }
      store.dispatch(updateToolUseMediaStatus({ sessionId, toolCallId, details }));
    });
    if (mediaStatusPollCleanup) {
      this.streamListenerCleanups.push(mediaStatusPollCleanup);
    }

    const sessionStatusCleanup = cowork.onStreamSessionStatus?.(({ sessionId, status, inputLocked }) => {
      const coworkState = store.getState().cowork;
      const previousStatus = coworkState.sessions.find(session => session.id === sessionId)?.status
        ?? (coworkState.currentSession?.id === sessionId ? coworkState.currentSession.status : undefined);
      if (previousStatus !== status) {
        this.logDiagnostic(
          'debug',
          `received session status transition: session=${sessionId}; ${previousStatus ?? 'unknown'} -> ${status}.`,
        );
      }
      this.setCurrentSessionStreaming(sessionId, status === CoworkSessionStatusValue.Running, `stream_status_${status}`);
      store.dispatch(updateSessionStatus({ sessionId, status }));
      if (typeof inputLocked === 'boolean') {
        store.dispatch(setSessionInputLocked({ sessionId, locked: inputLocked }));
      }
      if (status === CoworkSessionStatusValue.Running) {
        this.queuedFollowUpCoordinator.handleSessionRunning(sessionId);
      } else if (status === CoworkSessionStatusValue.Completed) {
        this.queuedFollowUpCoordinator.handleSessionCompleted(sessionId);
      } else if (status === CoworkSessionStatusValue.Error) {
        this.queuedFollowUpCoordinator.handleSessionError(sessionId);
      } else if (status === CoworkSessionStatusValue.Idle) {
        this.queuedFollowUpCoordinator.handleSessionIdle(sessionId);
      }
    });
    if (sessionStatusCleanup) {
      this.streamListenerCleanups.push(sessionStatusCleanup);
    }

    const contextUsageCleanup = cowork.onStreamContextUsage?.(({ usage }) => {
      if (usage) {
        this.handleContextUsageUpdate(usage, true);
      }
    });
    if (contextUsageCleanup) {
      this.streamListenerCleanups.push(contextUsageCleanup);
    }

    const goalCleanup = cowork.onStreamGoal?.(({ sessionId, goal }) => {
      const normalizedGoal = normalizeCoworkGoal(goal);
      console.debug(
        `[CoworkGoal] stream update received for session ${sessionId}: status=${normalizedGoal?.status ?? 'none'}, hasGoal=${normalizedGoal ? 'yes' : 'no'}.`,
      );
      store.dispatch(updateSessionGoal({ sessionId, goal: normalizedGoal }));
    });
    if (goalCleanup) {
      this.streamListenerCleanups.push(goalCleanup);
    }

    const btwResultCleanup = cowork.onStreamBtwResult?.(({ sessionId, result }) => {
      const existing = store.getState().cowork.btwThreadsBySessionId[sessionId]
        ?.entries.find(entry => entry.runId === result.runId);
      if (
        result.sessionId !== sessionId
        || !existing
        || existing.runId !== result.runId
        || existing.status !== CoworkBtwStatus.Pending
      ) {
        this.logDiagnostic(
          'debug',
          `[CoworkBtw] ignored result ${result.runId} without a matching renderer request `
          + `for session ${sessionId}; resultSession=${result.sessionId}; `
          + `current=${existing?.runId ?? 'none'}; status=${existing?.status ?? 'none'}`,
        );
        return;
      }
      store.dispatch(settleBtwEntry(result));
      this.logDiagnostic(
        'debug',
        `[CoworkBtw] received ${result.status} result for session ${sessionId}; run=${result.runId}`,
      );
    });
    if (btwResultCleanup) {
      this.streamListenerCleanups.push(btwResultCleanup);
    }

    const contextMaintenanceCleanup = cowork.onStreamContextMaintenance?.(({ sessionId, active }) => {
      console.log(`[CoworkService] received context maintenance ${active ? 'start' : 'end'} for session ${sessionId}.`);
      store.dispatch(setContextMaintenance({ sessionId, active }));
    });
    if (contextMaintenanceCleanup) {
      this.streamListenerCleanups.push(contextMaintenanceCleanup);
    }

    // Permission request listener
    const permissionCleanup = cowork.onStreamPermission(({ sessionId, request }) => {
      store.dispatch(enqueuePendingPermission({
        sessionId,
        toolName: request.toolName,
        toolInput: request.toolInput,
        requestId: request.requestId,
        toolUseId: request.toolUseId ?? null,
      }));
    });
    this.streamListenerCleanups.push(permissionCleanup);

    // Permission dismiss listener (timeout or server-side resolution)
    const permissionDismissCleanup = cowork.onStreamPermissionDismiss(({ requestId }) => {
      store.dispatch(dequeuePendingPermission({ requestId }));
    });
    this.streamListenerCleanups.push(permissionDismissCleanup);

    // Complete listener
    const completeCleanup = cowork.onStreamComplete(({ sessionId }) => {
      const currentActivity = store.getState().cowork.activityBySessionId[sessionId];
      store.dispatch(setActivity({
        sessionId,
        runId: currentActivity?.runId,
        stage: CoworkActivityStage.Completed,
        timestamp: Date.now(),
      }));
      this.setCurrentSessionStreaming(sessionId, false, 'stream_complete');
      store.dispatch(updateSessionStatus({ sessionId, status: 'completed' }));
      this.scheduleFinalContextUsageRefresh(sessionId, true);
      this.queuedFollowUpCoordinator.handleSessionCompleted(sessionId);
    });
    this.streamListenerCleanups.push(completeCleanup);

    // Error listener
    const errorCleanup = cowork.onStreamError(({ sessionId, error, persisted }) => {
      if (this.isStillRunningError(error)) {
        this.handleStillRunningRejection(sessionId, error);
        return;
      }
      this.showStreamFailure(sessionId, error, undefined, { skipMessage: persisted === true });
    });
    this.streamListenerCleanups.push(errorCleanup);

    const sessionModelOverrideCleanup = cowork.onSessionModelOverrideChanged?.((data) => {
      store.dispatch(updateCurrentSessionModelOverride(data));
    });
    if (sessionModelOverrideCleanup) {
      this.streamListenerCleanups.push(sessionModelOverrideCleanup);
    }

    // Sessions changed listener (new channel sessions discovered by polling,
    // or reconcileWithHistory replaced messages for a channel session)
    const sessionsChangedCleanup = cowork.onSessionsChanged((payload) => {
      void agentService.refreshAgentUsage();
      const beforeState = store.getState().cowork;
      const changedSessionIds = Array.isArray(payload?.sessionIds) ? payload.sessionIds : [];
      const changeScope = changedSessionIds.length > 0
        ? `${changedSessionIds.slice(0, 5).join(',')}${changedSessionIds.length > 5 ? `,+${changedSessionIds.length - 5}` : ''}`
        : 'unscoped';
      this.logDiagnostic(
        'debug',
        `received sessions change; active=${beforeState.currentSessionId ?? 'none'}; changed=${changeScope}.`,
      );
      void this.loadSessions().then(() => {
        const state = store.getState().cowork;

        // The active conversation was deleted out from under the user (e.g. a
        // cron job switched its delivery to an IM channel and the main process
        // reclaimed the local session — 2026-11-09: the "儿歌分享" view kept
        // showing a dead session whose loads all fail with "not found").
        // Leaving the view up strands the user on an unopenable conversation,
        // so navigate away when the change set explicitly includes it and the
        // refreshed list no longer has it.
        const currentId = state.currentSessionId;
        const removedCurrent = Boolean(
          currentId
          && changedSessionIds.includes(currentId)
          && !state.sessions.some(session => session.id === currentId),
        );

        // Reload the active conversation only when that session changed.
        // Preserve any older history the user already paged in so a scoped
        // refresh cannot collapse the view back to the default tail window.
        const shouldReloadCurrent = !removedCurrent
          && shouldReloadCurrentSessionForChange(currentId, payload);
        this.logDiagnostic(
          'debug',
          `processed sessions change; active=${currentId ?? 'none'}; changed=${changeScope}; reloadActive=${shouldReloadCurrent}${removedCurrent ? '; removedActive=true' : ''}.`,
        );
        if (removedCurrent) {
          store.dispatch(setCurrentSessionId(null));
        } else if (currentId && shouldReloadCurrent) {
          void this.loadSession(currentId, { preserveLoadedRange: true }).catch((error: unknown) => {
            this.logDiagnostic(
              'error',
              `failed to refresh changed active session ${currentId}.`,
              error,
            );
          });
        }
      }).catch((err) => {
        this.logDiagnostic('error', 'failed to refresh the session list after a sessions change.', err);
      });
    });
    this.streamListenerCleanups.push(sessionsChangedCleanup);
  }

  private isStillRunningError(error: string): boolean {
    // 两处判据必须与主进程的 isSessionStillRunningErrorMessage（src/main/main.ts）
    // 保持一致：除应用侧 activeTurns 的 `is still running`，还要认引擎 placement
    // 互斥锁的 `already has an active turn claim`（ActiveTurnClaimError，见
    // openclaw/src/gateway/worker-environments/placement-turn-claims.ts）。
    // 2026-10-13 客户机会话 19f4780b：只认旧文案 → 这种情况被当成普通失败，
    // 走错误分类又认不出原文，最终「错误条未弹」且重试必然继续撞锁。
    return /session .* is still running/i.test(error)
      || /session .* already has an active turn claim/i.test(error);
  }

  /**
   * 引擎此刻是否仍在启动。
   *
   * 判据与 CoworkView 直连交接的 pollHandoff 同源：phase 只有 running / ready
   * 才算就绪。引擎没起好时这一轮必然失败，但**原因不是「任务出错」** —— 拿引擎
   * 原文去走错误分类，最后只会兜底成一句「任务执行出错，请重试」（引擎未就绪时
   * 的 error 是 status.message 或 "AI engine is initializing…"，ERROR_RULES 里
   * 一条都认不出）。用户看到的就是「AI 引擎正在启动中」的 toast 和「任务执行
   * 出错」的错误条同时挂在屏幕上，两句说的是相反的事（2026-09-28 用户截图）。
   *
   * 快照为 null（还没收到过任何引擎状态）时**不**判定为未就绪：宁可走原来的
   * 分类链，也不要把一次真实失败洗成「引擎启动中」，那会把真正的病因藏起来。
   */
  private isEngineStillStarting(): boolean {
    return this.openClawStatus?.phase === 'starting';
  }

  /**
   * 把一次运行失败落到界面上：终止 activity、置 error 状态、清流式标记，并在
   * 对话里补一条可见的错误消息。用户明确要求过：报错必须留在对话里看得见，
   * 不能只弹一个 toast（切模型、刷新都不能把它抹掉）。
   *
   * `options.skipMessage`：这次失败已经由主进程落库、并作为一条 stream:message
   * 推了过来（事件上的 `persisted`）。此时只做收尾、不再补消息 —— 同一次失败在
   * 对话里只能有一条报错，二选一靠事件带过来的事实决定，不靠文案比对去重。
   */
  private showStreamFailure(
    sessionId: string,
    rawError: string,
    displayOverride?: string,
    options?: { skipMessage?: boolean },
  ): void {
    const currentActivity = store.getState().cowork.activityBySessionId[sessionId];
    store.dispatch(setActivity({
      sessionId,
      runId: currentActivity?.runId,
      stage: CoworkActivityStage.Failed,
      timestamp: Date.now(),
    }));
    this.setCurrentSessionStreaming(sessionId, false, 'stream_error');
    store.dispatch(updateSessionStatus({ sessionId, status: 'error' }));
    this.queuedFollowUpCoordinator.handleSessionError(sessionId);
    if (options?.skipMessage === true) {
      return;
    }
    if (!rawError && !displayOverride) {
      return;
    }
    // 引擎还在启动时，这一轮要按「等几秒重发」来报，而不是按「任务出错」报 ——
    // 判据与理由见 isEngineStillStarting。文案刻意和 toast 用同一句，两处说的是
    // 同一件事；真实原因仍留在 metadata.error 里，展开技术详情能看到。
    const displayError = displayOverride
      ?? (this.isEngineStillStarting()
        ? i18nService.t('coworkErrorEngineNotReady')
        : classifyError(rawError));
    const currentSession = store.getState().cowork.currentSession;
    const session = currentSession?.id === sessionId ? currentSession : null;
    if (hasRecentMatchingErrorMessage(session, rawError, displayError)) {
      return;
    }
    const errorKey = resolveCoworkErrorKey(rawError);
    store.dispatch(addMessage({
      sessionId,
      message: {
        id: `error-${Date.now()}`,
        type: 'assistant',
        content: displayError,
        timestamp: Date.now(),
        metadata: {
          error: rawError,
          isError: true,
          // 归类结果一并落库。错误条判「引擎到底说没说清原因」优先看这个 key
          //（见 coworkActiveError.hasNamedCause）—— 比对文案那条路要两份 i18n 表
          // 逐字一致，一处措辞分叉就永远比不中，2026-10-19 那条引擎 key 错误
          //（AGENT_SELECTION_REQUIRED）正是这么被判成「说不出原因」静默掉的。
          //
          // displayOverride 在时说这话的不是 rawError 而是那一句覆盖文案（引擎还没
          // 就绪、上一轮卡死），落 rawError 的 key 会让错误条说错话，所以那种情况不落。
          ...(!displayOverride && errorKey ? { errorKey } : {}),
        },
      },
    }));
  }

  /**
   * 引擎拒绝本次发送（「会话还在跑」）时的处理。原逻辑无条件把界面置回运行中
   * 再弹一个 toast 就结束 —— 当那个 turn 其实是僵尸（既不结束也不发事件）时，
   * 用户看到的就是「既不报错也不结束」，永远停在「正在准备请求…」
   * （2026-09-21 实测卡 1m17s）。现在分两种：
   *  - 该会话静默超过 STALLED_TURN_SILENCE_MS → 认定卡死：先停掉引擎侧这个
   *    僵尸 turn（不停的话之后每次发送都会被同样拒绝），再走失败路径把错误
   *    显示出来，用户可以重试。
   *  - 否则（刚刚还有事件在流动，属于引擎拒绝并发发送的正常路径）→ 保留原
   *    运行中语义与排队协调，但把「本次消息未发送」写进对话，不再只靠 toast。
   */
  private handleStillRunningRejection(sessionId: string, error: string): void {
    const lastEventAt = this.lastTurnEventAt.get(sessionId) ?? 0;
    const silentMs = lastEventAt > 0 ? Date.now() - lastEventAt : Number.POSITIVE_INFINITY;
    if (silentMs > STALLED_TURN_SILENCE_MS) {
      this.logDiagnostic(
        'warn',
        `session ${sessionId} is still running but silent for ${Number.isFinite(silentMs) ? `${silentMs}ms` : 'an unknown time'}; `
        + 'stopping the stalled turn and surfacing the failure.',
      );
      this.lastTurnEventAt.delete(sessionId);
      // stop 先落地（清掉 activeTurns 并 abort 网关 run），再展示失败 —— 顺序
      // 反过来 stop 里的 status='idle' / activity=Completed 会覆盖掉失败态，
      // 重试入口和红字就都没了。这两个状态是 stop 经 IPC 广播回来的，会晚于
      // stopSessionRuntime() 的 promise 结算，所以再让一拍等它们落地。
      void this.stopSessionRuntime(sessionId)
        .catch((stopError: unknown) => {
          this.logDiagnostic('warn', `failed to stop the stalled session ${sessionId}.`, stopError);
        })
        .finally(() => {
          setTimeout(() => {
            this.showStreamFailure(sessionId, error, i18nService.t('coworkTurnStalled'));
          }, STALLED_TURN_SETTLE_MS);
        });
      return;
    }

    store.dispatch(updateSessionStatus({ sessionId, status: 'running' }));
    this.setCurrentSessionStreaming(sessionId, true, 'stream_error_still_running');
    this.queuedFollowUpCoordinator.handleSessionRunning(sessionId);
    window.dispatchEvent(new CustomEvent('app:showToast', {
      detail: i18nService.t('coworkSessionStillRunning'),
    }));
    const rejectedNotice = i18nService.t('coworkSendRejectedStillRunning');
    const currentSession = store.getState().cowork.currentSession;
    const session = currentSession?.id === sessionId ? currentSession : null;
    if (hasRecentMatchingErrorMessage(session, error, rejectedNotice)) {
      return;
    }
    store.dispatch(addMessage({
      sessionId,
      message: {
        id: `error-${Date.now()}`,
        type: 'assistant',
        content: rejectedNotice,
        timestamp: Date.now(),
        metadata: {
          error,
          isError: true,
        },
      },
    }));
  }

  private scheduleContextUsageRefresh(
    sessionId: string,
    notifyCompaction: boolean,
    delayMs = CONTEXT_USAGE_REFRESH_DELAY_MS,
    mode: CoworkContextUsageRefreshModeType = CoworkContextUsageRefreshMode.Auto,
  ): void {
    const backoffUntil = this.contextUsageBackoffUntil.get(sessionId) ?? 0;
    if (backoffUntil > Date.now()) {
      return;
    }
    const timerKey = `${sessionId}:${delayMs}:${mode}`;
    const existing = this.contextUsageRefreshTimers.get(timerKey);
    if (existing) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      this.contextUsageRefreshTimers.delete(timerKey);
      void this.refreshContextUsage(sessionId, { notifyCompaction, mode });
    }, delayMs);
    this.contextUsageRefreshTimers.set(timerKey, timer);
  }

  private clearContextUsageRefreshTimers(sessionId: string): void {
    for (const [timerKey, timer] of this.contextUsageRefreshTimers.entries()) {
      if (!timerKey.startsWith(`${sessionId}:`)) {
        continue;
      }
      clearTimeout(timer);
      this.contextUsageRefreshTimers.delete(timerKey);
    }
  }

  private scheduleFinalContextUsageRefresh(sessionId: string, notifyCompaction: boolean): void {
    for (const delayMs of FINAL_CONTEXT_USAGE_REFRESH_DELAYS_MS) {
      this.scheduleContextUsageRefresh(sessionId, notifyCompaction, delayMs, CoworkContextUsageRefreshMode.PostRun);
    }
  }

  private handleContextUsageUpdate(usage: CoworkContextUsage, notifyCompaction: boolean): void {
    const state = store.getState().cowork;
    const previous = state.contextUsageBySessionId[usage.sessionId];
    store.dispatch(setContextUsage(usage));

    const nextCount = usage.compactionCount;
    const previousCount = previous?.compactionCount;
    const alreadyNotified = state.notifiedCompactionBySessionId[usage.sessionId] ?? 0;
    const justCompacted = notifyCompaction
      && typeof nextCount === 'number'
      && nextCount > 0
      && typeof previousCount === 'number'
      && nextCount > previousCount
      && nextCount > alreadyNotified;

    // 顺序不能反：先消费「上一次留下的 pending」（那才是压缩**之后**的准确读数），
    // 再为本次刚压完的压缩记下新的 pending。反过来的话，判定会当场读到压缩前
    // 的读数 —— 它必然偏高，于是每一次压缩都会被判成「仍然很高」。
    this.evaluateSessionHandoff(usage);

    if (justCompacted) {
      store.dispatch(markCompactionNotified({
        sessionId: usage.sessionId,
        compactionCount: nextCount,
      }));
      // 只记下次数，等下一次刷新（含引擎侧 1500ms 二次刷新）再判定要不要换车。
      this.pendingHandoffCompactionBySessionId.set(usage.sessionId, nextCount);
    }
  }

  /**
   * 压缩后占用仍偏高 → 出「开新对话」卡片。
   *
   * 调用点刻意放在 handleContextUsageUpdate 里而不是压缩事件里：这样消费的是
   * 「下一次」刷新的读数，也就是引擎侧二次刷新后的准确值（原因见
   * pendingHandoffCompactionBySessionId 的注释）。没有 pending 的更新直接返回。
   */
  private evaluateSessionHandoff(usage: CoworkContextUsage): void {
    const pendingCount = this.pendingHandoffCompactionBySessionId.get(usage.sessionId);
    if (typeof pendingCount !== 'number') return;
    // 消费即删：只认紧随压缩完成之后的那一次更新，避免 pending 挂到很久以后的
    // 某次手动刷新上（那时 percent 早就不是压缩后的读数，判定会失真）。
    this.pendingHandoffCompactionBySessionId.delete(usage.sessionId);

    if (typeof usage.percent !== 'number' || usage.percent < SESSION_HANDOFF_PERCENT_THRESHOLD) {
      return;
    }

    // 同一次压缩已被用户处理过（点了「开新对话」或「不用了」）就不再弹。
    const handledCount = store.getState().cowork.sessionHandoffHandledBySessionId[usage.sessionId] ?? 0;
    if (handledCount >= pendingCount) return;

    console.log(
      `[SessionHandoff] suggesting a capsule-only handoff for session ${usage.sessionId} `
      + `(percent=${usage.percent}, compactionCount=${pendingCount})`,
    );
    store.dispatch(suggestSessionHandoff({
      sessionId: usage.sessionId,
      compactionCount: pendingCount,
    }));
  }

  private suppressAutomaticContextUsage(sessionId: string): void {
    this.contextUsageAutoSuppressedUntilBySessionId.set(
      sessionId,
      Date.now() + CONTEXT_USAGE_AUTO_SUPPRESSION_MS,
    );
  }

  private clearAutomaticContextUsageSuppression(sessionId: string): void {
    this.contextUsageAutoSuppressedUntilBySessionId.delete(sessionId);
  }

  private enterContextUsageBackoff(sessionId: string): void {
    this.contextUsageBackoffUntil.set(sessionId, Date.now() + CONTEXT_USAGE_REFRESH_BACKOFF_MS);
    this.clearContextUsageRefreshTimers(sessionId);
  }

  async refreshContextUsage(
    sessionId: string,
    options: {
      notifyCompaction?: boolean;
      mode?: CoworkContextUsageRefreshModeType;
    } = {},
  ): Promise<CoworkContextUsage | null> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getContextUsage) return null;
    const mode = options.mode ?? CoworkContextUsageRefreshMode.Manual;
    const notifyCompaction = options.notifyCompaction === true;

    if (mode === CoworkContextUsageRefreshMode.PostRun) {
      this.clearAutomaticContextUsageSuppression(sessionId);
    }

    const backoffUntil = this.contextUsageBackoffUntil.get(sessionId) ?? 0;
    if (mode !== CoworkContextUsageRefreshMode.Manual && backoffUntil > Date.now()) {
      return null;
    }

    if (mode === CoworkContextUsageRefreshMode.Auto) {
      const suppressedUntil = this.contextUsageAutoSuppressedUntilBySessionId.get(sessionId) ?? 0;
      if (Date.now() < suppressedUntil) {
        console.debug(`[CoworkService] automatic context usage refresh skipped for session ${sessionId}.`);
        return null;
      }
    }

    const existing = this.contextUsageInFlightBySessionId.get(sessionId);
    if (existing) {
      const usage = await existing;
      if (usage && options.notifyCompaction === true) {
        this.handleContextUsageUpdate(usage, true);
      }
      return usage;
    }

    let request: Promise<CoworkContextUsage | null>;
    request = (async (): Promise<CoworkContextUsage | null> => {
      try {
        const result = await cowork.getContextUsage(sessionId);
        if (result?.success && result.usage) {
          this.contextUsageBackoffUntil.delete(sessionId);
          this.clearAutomaticContextUsageSuppression(sessionId);
          this.handleContextUsageUpdate(result.usage, notifyCompaction);
          return result.usage;
        }

        if (result?.source === CoworkContextUsageSource.Unavailable) {
          if (mode === CoworkContextUsageRefreshMode.Auto) {
            this.suppressAutomaticContextUsage(sessionId);
          }
          return null;
        }

        if (result && !result.success) {
          this.suppressAutomaticContextUsage(sessionId);
          this.enterContextUsageBackoff(sessionId);
        }
        return null;
      } catch (error) {
        this.suppressAutomaticContextUsage(sessionId);
        console.warn('[CoworkService] context usage refresh failed:', error);
        this.enterContextUsageBackoff(sessionId);
        return null;
      }
    })().finally(() => {
      if (this.contextUsageInFlightBySessionId.get(sessionId) === request) {
        this.contextUsageInFlightBySessionId.delete(sessionId);
      }
    });

    this.contextUsageInFlightBySessionId.set(sessionId, request);
    return request;
  }

  /**
   * 手动压缩的**两种失败**必须分得开，所以返回值不是一个 boolean。
   *
   * 「压缩之后接着做」那条路（超限卡片的主出路）拿到 `ok=true` 就往下发，可
   * `compacted=false` 时引擎压根没腾出空间 —— 发出去的「继续」还是那份顶穿窗口的
   * 上下文，必然原地再撞一次，用户看到的就是「点了没反应、卡片又弹回来」。
   * 2026-10-14 诊断包 7edb406b 的会话 `toolResultReducibleChars=0`，正是压不动的那种。
   */
  async compactContext(sessionId: string): Promise<ManualContextCompactionOutcome> {
    const cowork = window.electron?.cowork;
    if (!cowork?.compactContext) {
      console.warn('[CoworkService] manual context compaction is unavailable.');
      return { ok: false, compacted: false };
    }

    console.log(`[CoworkService] manual context compaction started for session ${sessionId}.`);
    store.dispatch(setContextCompacting({ sessionId, compacting: true }));
    this.clearContextCompactionWatchdog(sessionId);
    this.contextCompactionWatchdogs.set(sessionId, setTimeout(() => {
      console.warn(`[CoworkService] manual context compaction watchdog cleared stale state for session ${sessionId}.`);
      store.dispatch(setContextCompacting({ sessionId, compacting: false }));
      this.contextCompactionWatchdogs.delete(sessionId);
    }, MANUAL_CONTEXT_COMPACTION_WATCHDOG_MS));
    try {
      const result = await cowork.compactContext(sessionId);
      if (result.success) {
        const reason = typeof result.reason === 'string' && result.reason.trim()
          ? result.reason.trim()
          : undefined;
        console.log(`[CoworkService] manual context compaction completed for session ${sessionId}, compacted=${result.compacted === true}, reason=${reason ?? 'none'}.`);
        if (result.usage) {
          this.handleContextUsageUpdate(result.usage, false);
        } else {
          await this.refreshContextUsage(sessionId);
        }
        // 只有**真的压成了**才往对话里写一条。
        //
        // 原先 `compacted=false` 也写「当前上下文无需压缩」，2026-10-15 用户要求不要
        // 再展示它 —— 那句话把两种完全不同的情形说成了一句：① 真 Noop（引擎跑完了、
        // 确实没有可压的）；② 引擎压根不认识这个会话（`reason=no sessionId`，刚换绑
        // 出来的新会话一次都还没跑过）。后者说「无需压缩」是错的，用户点「继续」时
        // 看到它只会更困惑（当天现场：换绑到 63742b5c 后点继续，日志正是
        // `compacted=false, reason=no sessionId`）。
        //
        // 不写这条消息的代价是：尾部那条错误不再被它挤掉，卡片会留着 —— 那正是想要的
        //（用户还能改选「新建对话」，见 CoworkSessionDetail 里 handleCompactAndContinue
        // 上方那段注释）。而 `no sessionId` 那支现在根本走不到这里，调用方会直接跳过
        // 压缩接着发。
        if (result.compacted) {
          store.dispatch(addMessage({
            sessionId,
            message: {
              id: `context-compaction-manual-${sessionId}-${Date.now()}`,
              type: 'system',
              content: i18nService.t('coworkContextManualCompacted'),
              timestamp: Date.now(),
              metadata: {
                kind: CoworkSystemMessageKind.ContextCompaction,
                mode: ContextCompactionMode.Manual,
                status: ContextCompactionStatus.Completed,
                compacted: true,
              },
            },
          }));
        } else {
          console.log(`[CoworkService] manual context compaction was a no-op for session ${sessionId}, reason=${reason ?? 'none'}; not surfacing a system message.`);
        }
        return { ok: true, compacted: result.compacted === true, ...(reason ? { reason } : {}) };
      }
      console.warn(`[CoworkService] manual context compaction failed for session ${sessionId}: ${result.error ?? 'Unknown error'}`);
      if (result.error) {
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: classifyError(result.error),
        }));
      }
      return { ok: false, compacted: false };
    } catch (error) {
      console.warn(`[CoworkService] manual context compaction failed for session ${sessionId}:`, error);
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: error instanceof Error ? classifyError(error.message) : classifyError('Failed to compact context'),
      }));
      return { ok: false, compacted: false };
    } finally {
      this.clearContextCompactionWatchdog(sessionId);
      store.dispatch(setContextCompacting({ sessionId, compacting: false }));
    }
  }

  private clearContextCompactionWatchdog(sessionId: string): void {
    const timer = this.contextCompactionWatchdogs.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    this.contextCompactionWatchdogs.delete(sessionId);
  }

  private setupOpenClawEngineListeners(): void {
    if (this.openClawEngineListenerAttached) return;
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.onProgress) return;

    const statusCleanup = engineApi.onProgress((status) => {
      this.notifyOpenClawStatus(status);
    });
    this.streamListenerCleanups.push(statusCleanup);
    this.openClawEngineListenerAttached = true;
  }

  private notifyOpenClawStatus(status: OpenClawEngineStatus): void {
    this.openClawStatus = status;
    this.openClawStatusListeners.forEach((listener) => {
      listener(status);
    });
  }

  private cleanupListeners(): void {
    this.streamListenerCleanups.forEach(cleanup => cleanup());
    this.streamListenerCleanups = [];
    this.openClawEngineListenerAttached = false;
    this.contextUsageRefreshTimers.forEach(timer => clearTimeout(timer));
    this.contextUsageRefreshTimers.clear();
    this.contextUsageInFlightBySessionId.clear();
    this.contextUsageAutoSuppressedUntilBySessionId.clear();
    this.contextUsageBackoffUntil.clear();
    // 换车判定的半成品状态跟着一起丢：跨会话重放一次旧 pending 会误判。
    this.pendingHandoffCompactionBySessionId.clear();
    this.btwAbortRunIds.clear();
    this.assistantPresentationStreams.forEach(entry => entry.typewriter.stop());
    this.assistantPresentationStreams.clear();
  }

  async loadSessions(agentId?: string): Promise<void> {
    const requestId = ++this.latestLoadSessionsRequestId;
    const result = await window.electron?.cowork?.listSessions({ limit: COWORK_SESSION_PAGE_SIZE, offset: 0, agentId });
    if (result?.success && result.sessions) {
      // High-frequency IM traffic can trigger overlapping list refreshes.
      // Ignore stale responses so an older snapshot does not hide newer sessions.
      if (requestId !== this.latestLoadSessionsRequestId) {
        return;
      }
      store.dispatch(setSessions(result.sessions));
      store.dispatch(setHasMoreSessions(result.hasMore ?? false));
      result.sessions.forEach((session) => {
        if (
          session.status === CoworkSessionStatusValue.Completed
          && (store.getState().cowork.pendingSteers[session.id]?.length ?? 0) > 0
        ) {
          this.queuedFollowUpCoordinator.handleSessionCompleted(session.id);
        }
      });
    }
  }

  private clearNewUserWelcomeAnimation(): void {
    if (this.newUserWelcomeAnimationTimer) {
      clearInterval(this.newUserWelcomeAnimationTimer);
      this.newUserWelcomeAnimationTimer = null;
    }
  }

  private animateNewUserWelcomeMessage(session: CoworkSession, messageId: string, fullContent: string): void {
    this.clearNewUserWelcomeAnimation();
    const characters = Array.from(fullContent);
    let visibleCount = 0;

    this.logDiagnostic(
      'debug',
      `starting new user welcome task stream animation; session=${session.id}; chars=${characters.length}.`,
    );

    this.newUserWelcomeAnimationTimer = setInterval(() => {
      visibleCount = Math.min(
        characters.length,
        visibleCount + NEW_USER_WELCOME_STREAM_CHUNK_SIZE,
      );
      const isFinal = visibleCount >= characters.length;
      store.dispatch(updateMessageContent({
        sessionId: session.id,
        messageId,
        content: characters.slice(0, visibleCount).join(''),
        metadata: {
          kind: CoworkOnboardingMessageKind.NewUserWelcome,
          isStreaming: !isFinal,
          isFinal,
        },
      }));

      if (isFinal) {
        this.clearNewUserWelcomeAnimation();
        this.logDiagnostic(
          'debug',
          `completed new user welcome task stream animation; session=${session.id}.`,
        );
      }
    }, NEW_USER_WELCOME_STREAM_INTERVAL_MS);
  }

  private showSession(session: CoworkSession): void {
    const existsInSessionList = store.getState().cowork.sessions.some(item => item.id === session.id);
    store.dispatch(existsInSessionList ? setCurrentSession(session) : addSession(session));
  }

  async seedNewUserWelcomeTask(): Promise<{ session: CoworkSession | null; created?: boolean; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.seedNewUserWelcomeTask) {
      this.logDiagnostic('warn', 'new user welcome task seed IPC is unavailable.');
      return { session: null, error: 'Cowork seed welcome task API not available' };
    }

    try {
      const result = await cowork.seedNewUserWelcomeTask({
        title: i18nService.t('newUserWelcomeTaskTitle'),
        content: i18nService.t('newUserWelcomeTaskContent'),
      });

      if (!result.success || !result.session) {
        const error = result.error || 'Failed to seed new user welcome task';
        this.logDiagnostic('warn', `new user welcome task seed failed: ${error}`);
        return { session: null, error };
      }

      const welcomeMessage = result.session.messages.find(message => (
        message.type === 'assistant'
        && message.metadata?.kind === CoworkOnboardingMessageKind.NewUserWelcome
      )) ?? result.session.messages.find(message => message.type === 'assistant');

      if (welcomeMessage) {
        const animatedSession = {
          ...result.session,
          messages: result.session.messages.map(message => (
            message.id === welcomeMessage.id
              ? {
                ...message,
                content: '',
                metadata: {
                  ...message.metadata,
                  isStreaming: true,
                  isFinal: false,
                },
              }
              : message
          )),
        };
        this.showSession(animatedSession);
        this.animateNewUserWelcomeMessage(
          result.session,
          welcomeMessage.id,
          welcomeMessage.content,
        );
      } else {
        this.clearNewUserWelcomeAnimation();
        this.showSession(result.session);
      }

      this.logDiagnostic(
        'info',
        `new user welcome task ready; session=${result.session.id}; `
        + `created=${Boolean(result.created)}; animated=${Boolean(welcomeMessage)}.`,
      );
      return { session: result.session, created: result.created === true };
    } catch (error) {
      this.logDiagnostic(
        'warn',
        `new user welcome task seed threw: ${error instanceof Error ? error.message : String(error)}`,
        error,
      );
      return {
        session: null,
        error: error instanceof Error ? error.message : 'Failed to seed new user welcome task',
      };
    }
  }

  async listSessionsForAgentPreview(
    agentId: string,
    limit: number,
    offset: number,
  ): Promise<CoworkSessionListResult> {
    const result = await window.electron?.cowork?.listSessions({ limit, offset, agentId });
    return result ?? { success: false, error: 'Cowork IPC is unavailable' };
  }

  async listSessionsForSearch(
    limit: number,
    offset: number,
    searchQuery?: string,
  ): Promise<CoworkSessionListResult> {
    const trimmedQuery = searchQuery?.trim();
    const startedAt = performance.now();
    console.debug('[CoworkSearch] requesting task sessions for the search modal', {
      hasQuery: !!trimmedQuery,
      queryLength: trimmedQuery?.length ?? 0,
      limit,
      offset,
    });

    try {
      const result = await window.electron?.cowork?.listSessions({
        limit,
        offset,
        ...(trimmedQuery ? { searchQuery: trimmedQuery } : {}),
      });
      const resolved = result ?? { success: false, error: 'Cowork IPC is unavailable' };
      console.debug('[CoworkSearch] task session request finished', {
        success: resolved.success,
        resultCount: resolved.sessions?.length ?? 0,
        hasMore: resolved.hasMore ?? false,
        durationMs: Math.round(performance.now() - startedAt),
      });
      return resolved;
    } catch (error) {
      console.warn('[CoworkSearch] task session request failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to search sessions',
      };
    }
  }

  async loadMoreSessions(): Promise<boolean> {
    const state = store.getState().cowork;
    if (!state.hasMoreSessions) return false;

    const offset = state.sessions.length;
    const result = await window.electron?.cowork?.listSessions({ limit: COWORK_SESSION_PAGE_SIZE, offset });
    if (result?.success && result.sessions) {
      store.dispatch(appendSessions({ sessions: result.sessions, hasMore: result.hasMore ?? false }));
      return true;
    }
    return false;
  }

  async loadConfig(): Promise<void> {
    const [coworkResult, sessionPolicyResult] = await Promise.all([
      window.electron?.cowork?.getConfig(),
      window.electron?.openclaw?.sessionPolicy?.get?.(),
    ]);

    if (coworkResult?.success && coworkResult.config) {
      const cfg = coworkResult.config as unknown as Record<string, unknown>;
      store.dispatch(setConfig({
        ...coworkResult.config,
        dreamingEnabled: (cfg.dreamingEnabled as boolean) ?? false,
        dreamingFrequency: (cfg.dreamingFrequency as string) ?? '0 3 * * *',
        dreamingModel: (cfg.dreamingModel as string) ?? '',
        dreamingTimezone: (cfg.dreamingTimezone as string) ?? '',
        openClawSessionPolicy: sessionPolicyResult?.success && sessionPolicyResult.config
          ? sessionPolicyResult.config
          : { keepAlive: '30d' },
      }));
    }
  }

  async loadOpenClawEngineStatus(): Promise<OpenClawEngineStatus | null> {
    this.setupOpenClawEngineListeners();
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.getStatus) {
      return null;
    }
    const result = await engineApi.getStatus();
    if (result?.success && result.status) {
      this.notifyOpenClawStatus(result.status);
      return result.status;
    }
    return this.openClawStatus;
  }

  async startSession(options: CoworkStartOptions): Promise<{ session: CoworkSession | null; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork) {
      console.error('Cowork API not available');
      return { session: null, error: 'Cowork API not available' };
    }

    store.dispatch(setStreaming(true));
    const pendingSessionId = store.getState().cowork.currentSessionId;
    if (pendingSessionId) {
      store.dispatch(setActivity({
        sessionId: pendingSessionId,
        stage: CoworkActivityStage.PreparingRequest,
        timestamp: Date.now(),
      }));
    }

    const result = await cowork.startSession({
      ...options,
      // 新会话：没有自己的模式记录、override 又是空的（09-29 起不再预填 override）
      // → 判 auto，复杂度路由照常生效；用户在首页手选的会话，发消息时已经把那条
      // 记录迁进来了（CoworkView.handleStartSession），按记录走。见
      // services/modelModePreference.ts 文件头 09-29 段。
      manualModelSelection: this.resolveManualModelSelection(pendingSessionId),
    });
    if (result.success && result.session) {
      // 只用 addSessionToList：**这一层不许接管当前视图**。这个 await 横跨引擎
      // 冷启动（实测十几到二十几秒），返回时用户可能已经点了「停止」+「新建对话」
      // 离开这条会话 —— 那种情况下 addSession 会把 currentSessionId 指回这条会话，
      // 等于把用户拽回刚离开的地方（2026-10-10 用户报的「点停止再新建对话，界面还
      // 显示刚发的那句话，过一会再点一次才正常」）。要不要把 temp 会话换成真会话，
      // 由唯一知道用户意图的调用方判断，见 CoworkView.handleStartSession 里的替换守卫。
      store.dispatch(addSessionToList(result.session));
      return { session: result.session };
    }

    if (result.engineStatus) {
      this.notifyOpenClawStatus(result.engineStatus);
    }

    // 失败但会话已落库（典型：服务端模型 gate 拦下这一轮，主进程已经把用户消息和
    // 一条 system 错误消息都写进了会话）：会话必须进左侧列表，否则「任务报错了」
    // 这件事在界面上只剩一个一闪而过的 toast，历史对话里查无此任务、点进去也看不到
    // 任何报错记录（用户 2026-10-09 实测原话：「历史对话里面，没看到返回结果」）。
    // 主进程那侧的落库见 main.ts startSession handler 里 gate 那一段。
    if (result.session) {
      // 同上：只进列表、不接管视图，理由见上面那个 `addSessionToList` 的注释。
      store.dispatch(addSessionToList(result.session));
    }

    // Show a user-visible error when session start fails
    if (result.error) {
      const errorContent = result.code === 'ENGINE_NOT_READY'
        ? i18nService.t('coworkErrorEngineNotReady')
        : classifyError(result.error);
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: errorContent }));
    }

    store.dispatch(setStreaming(false));
    if (pendingSessionId) {
      store.dispatch(setActivity({
        sessionId: pendingSessionId,
        stage: CoworkActivityStage.Failed,
        timestamp: Date.now(),
      }));
    }
    console.error('Failed to start session:', result.error);
    return { session: result.session ?? null, error: result.error };
  }

  /**
   * 直连会话落库：引擎还在启动窗口期时，这一轮走 token proxy 直连，但会话本身
   * 必须立刻写进库 —— 否则它只活在 renderer 内存里，左侧列表看不到、重启也找
   * 不回来（2026-09-15 用户实测）。不触发引擎，纯落库。
   */
  async createDirectSession(options: {
    prompt: string;
    cwd?: string;
    systemPrompt?: string;
    title?: string;
    agentId?: string;
    modelOverride?: string;
    /** 带显式 title 的非对话用途（进化工坊修订会话）允许空 prompt，见主进程同名注释 */
    allowEmptyPrompt?: boolean;
  }): Promise<CoworkSession | null> {
    const cowork = window.electron?.cowork;
    if (!cowork?.createDirectSession) return null;
    try {
      const result = await cowork.createDirectSession(options);
      if (result?.success && result.session) {
        const session = result.session as CoworkSession;
        store.dispatch(addSession(session));
        return session;
      }
      console.error('[CoworkService] createDirectSession failed:', result?.error);
      return null;
    } catch (error) {
      console.error('[CoworkService] createDirectSession threw:', error);
      return null;
    }
  }

  /** 把直连轮的助手回复写进库，让会话在 promote 之前也是完整的。 */
  async appendDirectReply(sessionId: string, content: string, error?: string): Promise<void> {
    const cowork = window.electron?.cowork;
    if (!cowork?.appendDirectReply) return;
    try {
      await cowork.appendDirectReply({ sessionId, content, ...(error ? { error } : {}) });
    } catch (err) {
      console.error('[CoworkService] appendDirectReply threw:', err);
    }
  }

  /**
   * 发送前先把用户气泡画出来（2026-09-26）。
   *
   * 主进程的 continue handler 里排着引擎等待与模型门（实测 Elapsed 6777ms，
   * 冷启动那次 18084ms），走完才会由 adapter 写这条用户消息并回显。在那之前
   * 用户看到的只有「输入框已空 + 转圈已出 + 自己刚打的话不见」。本地画一条不
   * 等任何 IPC，回显到达时原地换掉，不留第二条气泡。
   */
  private addOptimisticUserMessage(sessionId: string, prompt: string): string {
    const optimisticMessageId = `optimistic-user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    store.dispatch(addMessage({
      sessionId,
      message: {
        id: optimisticMessageId,
        type: 'user',
        content: prompt,
        timestamp: Date.now(),
        metadata: { optimisticPending: true },
      },
    }));
    const queue = this.pendingOptimisticUserMessages.get(sessionId) ?? [];
    queue.push({ id: optimisticMessageId, content: prompt });
    this.pendingOptimisticUserMessages.set(sessionId, queue);
    this.logDiagnostic(
      'debug',
      `[CoworkOptimisticUser] drew user bubble locally for session ${sessionId} `
      + `(id=${optimisticMessageId}, contentLength=${prompt.length}, pending=${queue.length}).`,
    );
    return optimisticMessageId;
  }

  /**
   * 取出一条待落定的乐观气泡，按**最早**（FIFO）的同内容条目匹配。
   *
   * 内容在队列里不是唯一键：用户连发两句一模一样的话是常态（2026-09-26 用户
   * 截图里就有连着两条「测试12334」），先进先出才对得上一一对应。
   */
  private consumeOptimisticUserMessage(sessionId: string, content: string): string | null {
    const queue = this.pendingOptimisticUserMessages.get(sessionId);
    if (!queue?.length) return null;
    const index = queue.findIndex(item => item.content === content);
    if (index === -1) {
      // 队列里还有等待落定的乐观气泡，但这条回显的内容对不上。已知路径里不
      // 该出现（交接轮已在插入前挡掉、天气闸组合后 content 仍是原话），所以
      // 记一笔：真多出一条气泡时，凭这行日志就能定位是哪条对不上。
      // 必须走 logDiagnostic —— renderer 的 console.warn 不会落盘
      // （main.ts 的 console-message 转发只认 error 级别）。
      this.logDiagnostic(
        'warn',
        `[CoworkOptimisticUser] echoed user message for session ${sessionId} matched no pending optimistic bubble `
        + `(contentLength=${content.length}, pending=${queue.length}); keeping the queue intact.`,
      );
      return null;
    }
    const [consumed] = queue.splice(index, 1);
    if (queue.length === 0) {
      this.pendingOptimisticUserMessages.delete(sessionId);
    }
    return consumed.id;
  }

  /** 这条乐观气泡还在界面数据结构里吗（会话可能已经被整体替换过）。 */
  private optimisticUserMessageExists(sessionId: string, optimisticMessageId: string): boolean {
    const state = store.getState().cowork;
    if (state.currentSession?.id === sessionId
      && state.currentSession.messages.some(message => message.id === optimisticMessageId)) {
      return true;
    }
    return (state.detachedTailMessagesBySessionId[sessionId] ?? [])
      .some(message => message.id === optimisticMessageId);
  }

  /** 发送被拒 / 根本没到达引擎：摘掉还没落定的乐观气泡（输入框随后要回填）。 */
  private discardOptimisticUserMessages(sessionId: string): void {
    const queue = this.pendingOptimisticUserMessages.get(sessionId);
    if (!queue?.length) return;
    this.logDiagnostic(
      'info',
      `[CoworkOptimisticUser] dropped ${queue.length} unsettled user bubble(s) for session ${sessionId}.`,
    );
    for (const item of queue) {
      store.dispatch(removeOptimisticUserMessage({ sessionId, optimisticMessageId: item.id }));
    }
    this.pendingOptimisticUserMessages.delete(sessionId);
  }

  async continueSession(options: CoworkContinueOptions): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) {
      console.error('Cowork API not available');
      return false;
    }

    const state = store.getState().cowork;
    if (state.compactingSessionIds.includes(options.sessionId)) {
      console.debug(`[CoworkService] continue was ignored because manual context compaction is running for session ${options.sessionId}.`);
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkContextCompactingSendBlocked'),
      }));
      return false;
    }

    this.setCurrentSessionStreaming(options.sessionId, true, 'continue_session_requested');
    store.dispatch(updateSessionStatus({ sessionId: options.sessionId, status: 'running' }));
    store.dispatch(setActivity({
      sessionId: options.sessionId,
      stage: CoworkActivityStage.PreparingRequest,
      timestamp: Date.now(),
    }));

    // 乐观渲染：用户气泡不等这个 IPC 返回（模型门与引擎等待见
    // addOptimisticUserMessage 的注释）；提交被拒时在下面摘掉。
    // 直连交接轮例外：那条 prompt 是一整段回放，主进程侧会被刻意跳过、永远
    // 不回显（见 onStreamMessage 的 MARKER 分支），插了就没机会落定；而且
    // 交接分支自己已经画好这一轮的用户气泡了。
    if (!options.prompt.includes(DIRECT_REPLAY_PROMPT_MARKER)) {
      this.addOptimisticUserMessage(options.sessionId, options.prompt);
    }

    const result = await cowork.continueSession({
      sessionId: options.sessionId,
      prompt: options.prompt,
      systemPrompt: options.systemPrompt,
      activeSkillIds: options.activeSkillIds,
      skillPlacements: options.skillPlacements,
      runtimeSkillIds: options.runtimeSkillIds,
      allowAutomaticSkillRouting: options.allowAutomaticSkillRouting,
      kitIds: options.kitIds,
      kitReferences: options.kitReferences,
      resolvedKitCapabilities: options.resolvedKitCapabilities,
      imageAttachments: options.imageAttachments,
      mediaSelection: options.mediaSelection,
      mediaReferences: options.mediaReferences,
      selectedTextSnippets: options.selectedTextSnippets,
      browserAnnotations: options.browserAnnotations,
      // 按**这个会话**自己的模式传：别处的开关不再影响它（2026-09-24）。
      manualModelSelection: this.resolveManualModelSelection(options.sessionId),
    });
    if (!result.success) {
      // 这句话没能进对话：先摘掉乐观气泡。留着它的话，CoworkPromptInput 会
      // 因为「消息数变多了」而判定消息已进对话、不再回填输入框，用户白打的
      // 字就丢了（那条判断的来龙去脉见 CoworkPromptInput 的提交被拒分支）。
      this.discardOptimisticUserMessages(options.sessionId);
      const currentActivity = store.getState().cowork.activityBySessionId[options.sessionId];
      store.dispatch(setActivity({
        sessionId: options.sessionId,
        runId: currentActivity?.runId,
        stage: CoworkActivityStage.Failed,
        timestamp: Date.now(),
      }));
      this.setCurrentSessionStreaming(options.sessionId, false, 'continue_session_failed');
      if (result.engineStatus) {
        this.notifyOpenClawStatus(result.engineStatus);
      }
      if (result.code !== 'ENGINE_NOT_READY') {
        store.dispatch(updateSessionStatus({ sessionId: options.sessionId, status: 'error' }));
      }
      if (result.error) {
        const displayError = result.code === 'ENGINE_NOT_READY'
          ? i18nService.t('coworkErrorEngineNotReady')
          : classifyError(result.error);
        store.dispatch(addMessage({
          sessionId: options.sessionId,
          message: {
            id: `error-${Date.now()}`,
            type: 'assistant',
            content: displayError,
            timestamp: Date.now(),
            metadata: {
              error: result.error,
              isError: true,
            },
          },
        }));
      }
      console.error('Failed to continue session:', result.error);
      return false;
    }

    return true;
  }

  async submitSteer(options: CoworkSteerRequest): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.submitSteer) {
      console.error('Cowork steer API not available');
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkSteerUnavailable'),
      }));
      return false;
    }

    const text = options.text.trim();
    if (!text) {
      return false;
    }

    const now = Date.now();
    store.dispatch(addPendingSteer({
      id: options.clientSteerId,
      sessionId: options.sessionId,
      text,
      status: CoworkSteerStatus.Pending,
      createdAt: now,
      updatedAt: now,
    }));

    this.logDiagnostic(
      'debug',
      `submitting steer ${options.clientSteerId} for session ${options.sessionId}; chars=${text.length}`,
    );

    try {
      const result = await cowork.submitSteer({
        ...options,
        text,
      });
      if (result?.success && result.status === CoworkSteerStatus.Accepted) {
        store.dispatch(updateSteerStatus({
          sessionId: options.sessionId,
          steerId: options.clientSteerId,
          status: CoworkSteerStatus.Accepted,
        }));
        this.logDiagnostic(
          'debug',
          `steer ${options.clientSteerId} accepted for session ${options.sessionId}`,
        );
        return true;
      }

      const error = result?.error || i18nService.t('coworkSteerRejected');
      store.dispatch(updateSteerStatus({
        sessionId: options.sessionId,
        steerId: options.clientSteerId,
        status: CoworkSteerStatus.Rejected,
        error,
        reason: result?.reason,
      }));
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: error }));
      this.logDiagnostic(
        'warn',
        `steer ${options.clientSteerId} rejected for session ${options.sessionId}; `
        + `reason=${result?.reason ?? 'unknown'}; error=${error}`,
      );
      return false;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to submit steer input';
      store.dispatch(updateSteerStatus({
        sessionId: options.sessionId,
        steerId: options.clientSteerId,
        status: CoworkSteerStatus.Rejected,
        error: message,
      }));
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
      this.logDiagnostic(
        'error',
        `steer ${options.clientSteerId} failed for session ${options.sessionId}; error=${message}`,
      );
      return false;
    }
  }

  async submitBtw(
    options: CoworkBtwSubmitRequest & {
      displayQuestion?: string;
      selectedTextSnippets?: CoworkSelectedTextSnippet[];
      /**
       * 浮窗 composer 在提交瞬间的快照。问题一旦落进浮窗气泡就据此清空草稿
       * 与胶囊；被拦在气泡之前（API 不可用、重复提交）则原样保留输入。
       */
      composerSnapshot?: {
        draft: string;
        selectedTextSnippetIds: string[];
      };
    },
  ): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.submitBtw || !cowork.onStreamBtwResult) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkBtwUnavailable'),
      }));
      this.logDiagnostic(
        'warn',
        `[CoworkBtw] API unavailable for session ${options.sessionId}`,
      );
      return false;
    }

    const question = normalizeCoworkBtwQuestion(options.question);
    const selectedTextSnippets = (options.selectedTextSnippets ?? []).map(
      snippet => ({ ...snippet }),
    );
    const normalizedDisplayQuestion = normalizeCoworkBtwQuestion(
      options.displayQuestion ?? options.question,
    );
    const displayQuestion = normalizedDisplayQuestion
      || (selectedTextSnippets.length > 0 ? '' : question);
    if (!question) {
      return false;
    }
    const existing = store.getState().cowork.btwThreadsBySessionId[options.sessionId]
      ?.entries.find(entry => entry.status === CoworkBtwStatus.Pending);
    if (existing) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkBtwAlreadyPending'),
      }));
      this.logDiagnostic(
        'debug',
        `[CoworkBtw] ignored duplicate submission for session ${options.sessionId}; pending=${existing.runId}`,
      );
      return false;
    }

    const createdAt = Date.now();
    store.dispatch(openBtwThread({ sessionId: options.sessionId }));
    store.dispatch(appendBtwEntry({
      runId: options.runId,
      sessionId: options.sessionId,
      question: displayQuestion,
      ...(selectedTextSnippets.length > 0 ? { selectedTextSnippets } : {}),
      status: CoworkBtwStatus.Pending,
      createdAt,
    }));
    // 问题已经作为气泡进了浮窗，composer 就该清空 —— 清除不能挂在 IPC 返回
    // 的 accepted 上：引擎侧拒绝（网关未就绪/会话不可用/run 冲突）同样会走到
    // 这里，那时 accepted=false，草稿与胶囊会一直留在输入区，看起来像"发出去了
    // 却没清"。守卫仍会保住用户在等待期间重新输入的内容。
    if (options.composerSnapshot) {
      store.dispatch(clearBtwComposerIfUnchanged({
        sessionId: options.sessionId,
        expectedDraft: options.composerSnapshot.draft,
        expectedSelectedTextSnippetIds: options.composerSnapshot.selectedTextSnippetIds,
      }));
    }
    this.logDiagnostic(
      'debug',
      `[CoworkBtw] submitting run ${options.runId} for session ${options.sessionId}; chars=${question.length}`,
    );

    try {
      const result = await cowork.submitBtw({
        sessionId: options.sessionId,
        runId: options.runId,
        question,
      });
      if (result.success) {
        return true;
      }
      const current = store.getState().cowork.btwThreadsBySessionId[options.sessionId]
        ?.entries.find(entry => entry.runId === options.runId);
      const error = result.error
        ? classifyError(result.error)
        : i18nService.t('coworkBtwFailed');
      if (current?.runId === options.runId && current.status === CoworkBtwStatus.Pending) {
        store.dispatch(settleBtwEntry({
          ...current,
          status: CoworkBtwStatus.Failed,
          error,
          completedAt: Date.now(),
        }));
      }
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: error }));
      this.logDiagnostic(
        'warn',
        `[CoworkBtw] rejected run ${options.runId} for session ${options.sessionId}; errorChars=${error.length}`,
      );
      return false;
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : i18nService.t('coworkBtwFailed');
      const current = store.getState().cowork.btwThreadsBySessionId[options.sessionId]
        ?.entries.find(entry => entry.runId === options.runId);
      if (current?.runId === options.runId && current.status === CoworkBtwStatus.Pending) {
        store.dispatch(settleBtwEntry({
          ...current,
          status: CoworkBtwStatus.Failed,
          error: message,
          completedAt: Date.now(),
        }));
      }
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
      this.logDiagnostic(
        'error',
        `[CoworkBtw] transport failed for run ${options.runId} in session ${options.sessionId}; `
        + `errorType=${error instanceof Error ? error.name : typeof error}; `
        + `errorChars=${message.length}`,
      );
      return false;
    }
  }

  async abortBtw(options: CoworkBtwAbortRequest): Promise<boolean> {
    const abortKey = JSON.stringify([options.sessionId, options.runId]);
    const current = store.getState().cowork.btwThreadsBySessionId[options.sessionId]
      ?.entries.find(entry => entry.runId === options.runId);
    if (!current || current.status !== CoworkBtwStatus.Pending) {
      this.logDiagnostic(
        'debug',
        `[CoworkBtw] ignored stop without a matching pending renderer request; `
        + `session=${options.sessionId}; run=${options.runId}`,
      );
      return false;
    }
    if (this.btwAbortRunIds.has(abortKey)) {
      this.logDiagnostic(
        'debug',
        `[CoworkBtw] ignored duplicate stop; session=${options.sessionId}; run=${options.runId}`,
      );
      return false;
    }

    const cowork = window.electron?.cowork;
    if (!cowork?.abortBtw) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkBtwUnavailable'),
      }));
      this.logDiagnostic(
        'warn',
        `[CoworkBtw] stop API unavailable for session ${options.sessionId}`,
      );
      return false;
    }

    this.btwAbortRunIds.add(abortKey);
    this.logDiagnostic(
      'debug',
      `[CoworkBtw] stopping run ${options.runId} for session ${options.sessionId}`,
    );
    try {
      const result = await cowork.abortBtw(options);
      if (!result.success) {
        const message = result.error
          ? classifyError(result.error)
          : i18nService.t('coworkBtwStopFailed');
        window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
        this.logDiagnostic(
          'warn',
          `[CoworkBtw] stop rejected for run ${options.runId} in session ${options.sessionId}; `
          + `errorChars=${message.length}`,
        );
        return false;
      }

      const pending = store.getState().cowork.btwThreadsBySessionId[options.sessionId]
        ?.entries.find(entry => entry.runId === options.runId);
      if (result.aborted && pending?.status === CoworkBtwStatus.Pending) {
        store.dispatch(settleBtwEntry({
          ...pending,
          status: CoworkBtwStatus.Stopped,
          completedAt: Date.now(),
        }));
      }
      this.logDiagnostic(
        'debug',
        `[CoworkBtw] stop completed for run ${options.runId} in session ${options.sessionId}; `
        + `aborted=${result.aborted ? 'yes' : 'no'}`,
      );
      return true;
    } catch (error) {
      const message = i18nService.t('coworkBtwStopFailed');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
      this.logDiagnostic(
        'error',
        `[CoworkBtw] stop transport failed for run ${options.runId} in session ${options.sessionId}; `
        + `errorType=${error instanceof Error ? error.name : typeof error}`,
      );
      return false;
    } finally {
      this.btwAbortRunIds.delete(abortKey);
    }
  }

  async runGoalCommand(options: { sessionId: string; command: string }): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.runGoalCommand) {
      console.error('Cowork goal command API not available');
      return false;
    }

    const command = options.command.trim();
    const action = command.split(/\s+/, 2)[1] ?? 'status';
    const normalizedAction = action.toLowerCase();
    const mayStartRun =
      normalizedAction === 'start'
      || normalizedAction === 'create'
      || normalizedAction === 'set'
      || normalizedAction === 'resume';
    this.logDiagnostic(
      'debug',
      `running goal command for session ${options.sessionId}, action ${action}`,
    );
    const stateBeforeGoalCommand = store.getState();
    const currentSessionBeforeGoalCommand = stateBeforeGoalCommand.cowork.currentSession?.id === options.sessionId
      ? stateBeforeGoalCommand.cowork.currentSession
      : undefined;
    const listedSessionBeforeGoalCommand = stateBeforeGoalCommand.cowork.sessions.find(
      session => session.id === options.sessionId,
    );
    const previousStatus = currentSessionBeforeGoalCommand?.status ?? listedSessionBeforeGoalCommand?.status;
    if (mayStartRun) {
      this.setCurrentSessionStreaming(options.sessionId, true, 'goal_command_requested');
      store.dispatch(updateSessionStatus({ sessionId: options.sessionId, status: 'running' }));
    }
    const result = await cowork.runGoalCommand({
      sessionId: options.sessionId,
      command,
    });
    if (!result.success) {
      if (mayStartRun) {
        this.setCurrentSessionStreaming(options.sessionId, false, 'goal_command_failed');
        if (previousStatus && previousStatus !== 'running') {
          store.dispatch(updateSessionStatus({ sessionId: options.sessionId, status: previousStatus }));
        }
      }
      const errorContent = classifyError(result.error || 'Failed to run goal command');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: errorContent }));
      console.error('[CoworkGoal] goal command failed:', result.error);
      return false;
    }

    store.dispatch(updateSessionGoal({ sessionId: options.sessionId, goal: result.goal ?? null }));
    return true;
  }

  async stopSession(sessionId: string): Promise<boolean> {
    return this.stopSessionRuntime(sessionId);
  }

  async submitQueuedFollowUp(sessionId: string, steerId: string): Promise<boolean> {
    return this.queuedFollowUpCoordinator.submitSelected(sessionId, steerId);
  }

  async interruptForQueuedFollowUp(sessionId: string, steerId: string): Promise<boolean> {
    return this.queuedFollowUpCoordinator.interruptAndSubmit(sessionId, steerId);
  }

  private async stopSessionRuntime(sessionId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    this.logDiagnostic('info', `stop requested for session ${sessionId}.`);
    const result = await cowork.stopSession(sessionId);
    if (result.success) {
      // 这一轮已被停掉，它多半不会再回显用户消息了（乐观气泡见
      // addOptimisticUserMessage），把还没落定的摘掉；万一回显仍在途中，
      // onStreamMessage 会因为找不到乐观条而走正常插入 —— 真实消息不会丢。
      // 必须排在 handleSessionIdle 之前：跟进队列可能立刻发出下一条 continue，
      // 那时队列里应该只剩它自己新插的那条。
      this.discardOptimisticUserMessages(sessionId);
      this.setCurrentSessionStreaming(sessionId, false, 'stop_session_completed');
      // 终态保护（与 main 侧 stopSession 的 setSessionStatusGuarded 同一条纪律）：
      // 手动停止一个**已失败**的会话不许把红叉抹掉 —— 主进程已保留 error 落库，
      // renderer 这里再无条件派 idle 会在界面上当场把列表行冲回灰、重启后又亮回
      // 红叉，前后不一致。停止一个运行中的会话照旧回落 idle。
      const stoppedStatus = store.getState().cowork.sessions.find(
        session => session.id === sessionId,
      )?.status;
      if (stoppedStatus !== CoworkSessionStatusValue.Error) {
        store.dispatch(updateSessionStatus({ sessionId, status: 'idle' }));
      }
      // Manual stop must also land a terminal activity entry. The main process
      // emits one via the activity channel, but the renderer-side stop IPC can
      // win the race (or the main-process forward can be lost on reload); a
      // lingering Thinking/Generating entry keeps RuntimeActivityTimeline
      // spinning "thinking" with a ticking clock forever.
      const currentActivity = store.getState().cowork.activityBySessionId[sessionId];
      store.dispatch(setActivity({
        sessionId,
        runId: currentActivity?.runId,
        stage: CoworkActivityStage.Completed,
        timestamp: Date.now(),
      }));
      this.queuedFollowUpCoordinator.handleSessionIdle(sessionId);
      this.logDiagnostic('info', `stop completed for session ${sessionId}.`);
      return true;
    }

    this.logDiagnostic('warn', `stop failed for session ${sessionId}: ${result.error ?? 'Unknown error'}.`);
    return false;
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const result = await cowork.deleteSession(sessionId);
    if (result.success) {
      this.queuedFollowUpCoordinator.clearSession(sessionId);
      forgetSessionModelMode(sessionId);
      store.dispatch(deleteSessionAction(sessionId));
      return true;
    }

    console.error('Failed to delete session:', result.error);
    return false;
  }

  async deleteSessions(sessionIds: string[]): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const result = await cowork.deleteSessions(sessionIds);
    if (result.success) {
      sessionIds.forEach(sessionId => this.queuedFollowUpCoordinator.clearSession(sessionId));
      sessionIds.forEach(sessionId => forgetSessionModelMode(sessionId));
      store.dispatch(deleteSessionsAction(sessionIds));
      return true;
    }

    console.error('Failed to batch delete sessions:', result.error);
    return false;
  }

  async deleteSubagentSession(parentSessionId: string, runId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.deleteSubagentSession) return false;

    const result = await cowork.deleteSubagentSession({ parentSessionId, runId });
    if (result.success) {
      return result.deleted ?? true;
    }

    console.error('Failed to delete subagent session:', result.error);
    return false;
  }

  async setSessionPinned(sessionId: string, pinned: boolean): Promise<{ success: boolean; pinOrder: number | null }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.setSessionPinned) return { success: false, pinOrder: null };

    const result = await cowork.setSessionPinned({ sessionId, pinned });
    if (result.success) {
      const pinOrder = result.pinOrder ?? null;
      store.dispatch(updateSessionPinned({ sessionId, pinned, pinOrder }));
      return { success: true, pinOrder };
    }

    console.error('Failed to update session pin:', result.error);
    return { success: false, pinOrder: null };
  }

  async renameSession(sessionId: string, title: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.renameSession) return false;

    const normalizedTitle = title.trim();
    if (!normalizedTitle) return false;

    const result = await cowork.renameSession({ sessionId, title: normalizedTitle });
    if (result.success) {
      store.dispatch(updateSessionTitle({ sessionId, title: normalizedTitle }));
      return true;
    }

    console.error('Failed to rename session:', result.error);
    return false;
  }

  async updateSessionCwd(sessionId: string, cwd: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.updateSessionCwd) return false;

    const normalizedCwd = cwd.trim();
    if (!normalizedCwd) return false;

    const result = await cowork.updateSessionCwd({ sessionId, cwd: normalizedCwd });
    if (result.success) {
      store.dispatch(updateSessionCwd({ sessionId, cwd: normalizedCwd }));
      return true;
    }

    console.error('Failed to update session cwd:', result.error);
    return false;
  }

  async forkSession(options: CoworkForkSessionOptions): Promise<{ session: CoworkSession | null; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.forkSession) {
      console.warn('[CoworkFork] fork API is unavailable in the renderer bridge');
      return { session: null, error: 'Cowork fork API is unavailable' };
    }

    const handoff = options.handoff === true;
    console.log(
      handoff
        ? `[SessionHandoff] requesting a capsule-only handoff session for session ${options.sessionId}`
        : `[CoworkFork] requesting a local conversation fork for session ${options.sessionId}`,
    );
    try {
      const result = await cowork.forkSession(options);
      if (result.success && result.session) {
        store.dispatch(addSession(result.session));
        this.setCurrentSessionStreaming(result.session.id, false, 'fork_session_created');
        console.log(
          handoff
            ? `[SessionHandoff] renderer received handoff session ${result.session.id} successfully`
            : `[CoworkFork] renderer received forked session ${result.session.id} successfully`,
        );
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: i18nService.t(handoff ? 'coworkSessionHandoffCreated' : 'coworkForkCreated'),
        }));
        return { session: result.session };
      }

      const error = result.error || i18nService.t('coworkForkFailed');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: classifyError(error) }));
      console.warn(`[CoworkFork] renderer fork request for session ${options.sessionId} was rejected`);
      return { session: null, error };
    } catch (error) {
      const message = error instanceof Error ? error.message : i18nService.t('coworkForkFailed');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: classifyError(message) }));
      console.error('[CoworkFork] renderer fork request failed:', error);
      return { session: null, error: message };
    }
  }

  /**
   * 交接一个新会话：capsule-only fork + 切过去。
   *
   * **两个入口共用**：长会话「开新对话」卡片（handleSessionHandoff），以及「上下文
   * 写满」那张卡片的第二条出路（CoworkSessionDetail 的 handleOutputLimitNewChat）。
   * 后者是在**没压缩过**的状态下走的，胶囊桥的锚点在 store 侧补齐（见
   * coworkStore.copyContinuityCapsuleToFork 的 anchorBridge）。
   *
   * 返回 null 表示没建成（源会话仍在跑、IPC 不可用、fork 被拒）—— 调用方据此决定
   * 要不要保住那张卡片让用户稍后重试；forkSession 内部已经 toast 过了。
   */
  async startHandoffSession(sessionId: string): Promise<CoworkSession | null> {
    const result = await this.forkSession({ sessionId, handoff: true });
    if (!result.session) return null;
    await this.loadSession(result.session.id);
    return result.session;
  }

  /**
   * 交接一个新会话，并**把定时任务的归属一起换过去**（上下文写满卡片的
   * 「新建对话」在定时任务会话里走这条）。
   *
   * 相比 startHandoffSession，主进程在这个标志下多做两件事，都在 fork 那一个同步
   * 回合里（见 main.ts 的 ForkSession handler）：
   *   1. **先停掉源会话在引擎侧的运行**（`stopSessionForScheduledTaskHandoff`）——
   *      换绑只改「以后往哪写」，拦不住一个已经启动的 run（引擎的 run 创建时就把
   *      sessionKey 绑死了）。超限时刻源会话常恰好有一轮在跑：引擎报错后会在同一个
   *      sessionKey 上自己重试（先自动压缩、再续跑），本地却早已是终态。不停的话
   *      那一轮跑完仍落回源会话 —— 2026-10-15 用户实证：「说了新建继续执行，结果
   *      老的也执行了一次」。
   *   2. 把任务的三层绑定换到新会话上（内存 `cron:<jobId>` 缓存 +
   *      `scheduled_task_id` 列 + 引擎的 sessionIdBySessionKey）。不换的话，用户
   *      明明开了新对话，任务下一次运行还是落回那个已经装不下的旧会话
   *     （2026-10-14 用户报的 bug 3）。
   *
   * 旧会话保留为普通历史（用户拍板），主进程顺手把它标题的 `[定时] ` 前缀摘掉，
   * 并给它补一句「任务已转到新对话」的收尾（调用方写，见 handleOutputLimitNewChat）。
   * 源会话不是定时任务会话时这个标志没有副作用 —— 主进程只在它确实挂着
   * scheduledTaskId 时才动手。
   *
   * 返回 null 表示没建成（源会话仍在跑、IPC 不可用、fork 被拒）—— 调用方据此决定
   * 要不要保住那张卡片让用户稍后重试；forkSession 内部已经 toast 过了。
   */
  async startScheduledTaskHandoff(sessionId: string): Promise<CoworkSession | null> {
    const result = await this.forkSession({
      sessionId,
      handoff: true,
      rebindScheduledTask: true,
    });
    if (!result.session) return null;
    await this.loadSession(result.session.id);
    return result.session;
  }

  /**
   * 处理「开新对话」卡片（长会话换车）。
   *
   * 用户要求「不管同意不同意都要关闭选择」：两个分支都会 dismiss + 落盘，
   * 差别只在 accepted 为真时多创建一次交接会话并切过去。
   *
   * 唯一例外：accepted 为真但 fork **失败**（典型原因是源会话此刻仍在跑，
   * 引擎拒绝 fork）时**不关闭卡片** —— 用户并没有做出有效选择，关掉就再也点不到；
   * forkSession 内部已 toast，这里保留卡片让用户稍后重试。
   */
  async handleSessionHandoff(options: {
    sessionId: string;
    compactionCount: number;
    accepted: boolean;
  }): Promise<void> {
    const { sessionId, compactionCount, accepted } = options;

    if (accepted) {
      const session = await this.startHandoffSession(sessionId);
      if (!session) return;
    }

    store.dispatch(dismissSessionHandoff({ sessionId, compactionCount }));
    writeSessionHandoffHandled(sessionId, compactionCount);
  }

  async exportSessionResultImage(options: {
    rect: { x: number; y: number; width: number; height: number };
    defaultFileName?: string;
  }): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.exportResultImage) {
      return { success: false, error: 'Cowork export API not available' };
    }

    try {
      const result = await cowork.exportResultImage(options);
      return result ?? { success: false, error: 'Failed to export session image' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to export session image',
      };
    }
  }

  async captureSessionImageChunk(options: {
    rect: { x: number; y: number; width: number; height: number };
  }): Promise<{ success: boolean; width?: number; height?: number; pngBase64?: string; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.captureImageChunk) {
      return { success: false, error: 'Cowork capture API not available' };
    }

    try {
      const result = await cowork.captureImageChunk(options);
      return result ?? { success: false, error: 'Failed to capture session image chunk' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to capture session image chunk',
      };
    }
  }

  async saveSessionResultImage(options: {
    pngBase64: string;
    defaultFileName?: string;
  }): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.saveResultImage) {
      return { success: false, error: 'Cowork save image API not available' };
    }

    try {
      const result = await cowork.saveResultImage(options);
      return result ?? { success: false, error: 'Failed to save session image' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save session image',
      };
    }
  }

  async exportSessionDiagnostics(options: {
    sessionId: string;
  }): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.exportSessionDiagnostics) {
      return { success: false, error: 'Cowork diagnostics export API not available' };
    }

    try {
      const result = await cowork.exportSessionDiagnostics(options);
      return result ?? { success: false, error: 'Failed to export session diagnostics' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to export session diagnostics',
      };
    }
  }

  async loadSession(
    sessionId: string,
    options: { preserveLoadedRange?: boolean } = {},
  ): Promise<CoworkSession | null> {
    try {
      const cowork = window.electron?.cowork;
      if (!cowork) return null;
      const requestId = ++this.latestLoadSessionRequestId;
      const previouslyLoadedSession = store.getState().cowork.currentSession;

      const result = await cowork.getSession(sessionId);
      if (result.success && result.session) {
        this.logDiagnostic(
          'info',
          `received session ${sessionId}; returned ${result.session.messages.length} of ${result.session.totalMessages} messages from offset ${result.session.messagesOffset}.`,
        );
        // Keep only the latest session load result to avoid stale async overwrites.
        if (requestId !== this.latestLoadSessionRequestId) {
          this.logDiagnostic('debug', `ignored stale session load result for session ${sessionId}.`);
          return result.session;
        }
        let session = result.session;
        if (
          options.preserveLoadedRange
          && previouslyLoadedSession?.id === sessionId
          && cowork.getSessionMessages
        ) {
          const preservedWindow = getPreservedMessageWindow(
            previouslyLoadedSession.messagesOffset,
            session.messagesOffset,
            session.totalMessages,
          );
          if (preservedWindow) {
            let pageResult;
            try {
              pageResult = await cowork.getSessionMessages({
                sessionId,
                ...preservedWindow,
              });
            } catch (error) {
              this.logDiagnostic(
                'warn',
                `failed to preserve loaded history for session ${sessionId}; keeping the existing view.`,
                error,
              );
              return previouslyLoadedSession;
            }
            if (requestId !== this.latestLoadSessionRequestId) {
              this.logDiagnostic('debug', `ignored stale preserved session load result for session ${sessionId}.`);
              return session;
            }
            if (pageResult.success && pageResult.messages && pageResult.messages.length > 0) {
              const returnedOffset = pageResult.offset ?? preservedWindow.offset;
              const returnedEnd = returnedOffset + pageResult.messages.length;
              const latestLoadedSession = store.getState().cowork.currentSession;
              const latestLoadedEnd = latestLoadedSession
                ? latestLoadedSession.messagesOffset + latestLoadedSession.messages.length
                : 0;
              if (
                latestLoadedSession?.id === sessionId
                && (
                  latestLoadedSession.messagesOffset < returnedOffset
                  || latestLoadedEnd > returnedEnd
                )
              ) {
                this.logDiagnostic(
                  'debug',
                  `kept a newer in-memory history window for session ${sessionId}; loaded offset=${latestLoadedSession.messagesOffset}, count=${latestLoadedSession.messages.length}; refresh offset=${returnedOffset}, count=${pageResult.messages.length}.`,
                );
                return latestLoadedSession;
              }
              session = {
                ...session,
                messages: pageResult.messages,
                messagesOffset: returnedOffset,
                totalMessages: pageResult.total ?? session.totalMessages,
              };
              this.logDiagnostic(
                'debug',
                `preserved loaded history for session ${sessionId}; returned ${session.messages.length} of ${session.totalMessages} messages from offset ${session.messagesOffset}.`,
              );
            } else {
              this.logDiagnostic(
                'warn',
                `failed to preserve loaded history for session ${sessionId}: ${pageResult.error ?? 'empty result'}; keeping the existing view.`,
              );
              return previouslyLoadedSession;
            }
          }
        }
        this.stopAssistantPresentations(sessionId);
        store.dispatch(setCurrentSession(session));
        this.setCurrentSessionStreaming(sessionId, session.status === 'running', 'load_session_completed');
        void this.loadSessionMessageRailIndex(sessionId);
        void cowork.markSessionViewed?.(sessionId).catch((error: unknown) => {
          console.warn('[CoworkService] failed to mark session viewed:', error);
        });

        const imResult = await cowork.remoteManaged(sessionId);
        if (requestId === this.latestLoadSessionRequestId) {
          store.dispatch(setRemoteManaged(imResult?.remoteManaged ?? false));
        }

        return session;
      }

      // result.success 但 session 为空 = 库里没有这一行（内存 temp 会话/已删除/
      // 跨 home 的陈旧 id），与 IPC 失败不同——此时 result.error 是 undefined，
      // 原文案 'Failed to load session: undefined' 毫无信息量。
      if (result.success && !result.session) {
        this.logDiagnostic(
          'warn',
          `session ${sessionId} was not found in the store; keeping the current view.`,
        );
      } else {
        console.error('Failed to load session:', result.error);
      }
      return null;
    } finally {
      this.finishSessionNavigation(sessionId);
    }
  }

  /**
   * 会话切换的防抖入口（给侧边栏点击/快捷键槽位用）。
   *
   * - leading：距上次执行超过窗口时，本次点击立即执行，不增加任何迟滞。
   * - trailing：窗口内的后续点击被合并，窗口到期只执行**最后一次**请求；
   *   被合并的调用方拿到与最终那次相同的结果（调用方只关心「导航完成」，
   *   例如 handleShareTask 仅做非空判断，语义不受影响）。
   * - 与 loadSession 自带的过期结果丢弃（latestLoadSessionRequestId）叠加：
   *   trailing 那次 id 更大必然胜出，不会出现旧结果覆盖新会话。
   */
  loadSessionDebounced(
    sessionId: string,
    options: { preserveLoadedRange?: boolean } = {},
  ): Promise<CoworkSession | null> {
    const sinceLastFire = Date.now() - this.sessionNavigationLastFireAt;
    if (!this.sessionNavigationDebounceTimer && sinceLastFire >= this.sessionNavigationDebounceMs) {
      this.sessionNavigationLastFireAt = Date.now();
      this.scheduleSessionNavigationTrailing();
      this.logDiagnostic(
        'debug',
        `[SessionNavDebounce] leading fire for session ${sessionId}.`,
      );
      return this.loadSession(sessionId, options);
    }

    this.sessionNavigationPending = { sessionId, options };
    this.scheduleSessionNavigationTrailing();
    this.logDiagnostic(
      'debug',
      `[SessionNavDebounce] coalesced a rapid click on session ${sessionId}; deferring to trailing.`,
    );
    return new Promise<CoworkSession | null>((resolve) => {
      this.sessionNavigationWaiters.push(resolve);
    });
  }

  private scheduleSessionNavigationTrailing(): void {
    if (this.sessionNavigationDebounceTimer) return;
    const wait = Math.max(
      0,
      this.sessionNavigationDebounceMs - (Date.now() - this.sessionNavigationLastFireAt),
    );
    this.sessionNavigationDebounceTimer = setTimeout(() => {
      this.sessionNavigationDebounceTimer = null;
      const pending = this.sessionNavigationPending;
      this.sessionNavigationPending = null;
      const waiters = this.sessionNavigationWaiters;
      this.sessionNavigationWaiters = [];
      if (!pending) return;
      // 只有 trailing 真正执行了请求才刷新冷却起点；空转（窗口内没有连点）
      // 不刷，否则 leading 冷却会被拉长到「leading→空转trailing」两段窗口。
      this.sessionNavigationLastFireAt = Date.now();
      void this.loadSession(pending.sessionId, pending.options).then(
        (session) => {
          waiters.forEach((resolve) => resolve(session));
        },
        () => {
          // loadSession 内部已捕获异常返回 null，这里只是兜底；结算 null 保证
          // 被合并的调用方（如 handleShareTask 的非空判断）不会永远挂起。
          waiters.forEach((resolve) => resolve(null));
        },
      );
    }, wait);
  }

  private clearSessionNavigationDebounce(): void {
    if (this.sessionNavigationDebounceTimer) {
      clearTimeout(this.sessionNavigationDebounceTimer);
      this.sessionNavigationDebounceTimer = null;
    }
    this.sessionNavigationPending = null;
    const waiters = this.sessionNavigationWaiters;
    this.sessionNavigationWaiters = [];
    waiters.forEach((resolve) => resolve(null));
  }

  async loadSessionMessageRailIndex(sessionId: string): Promise<CoworkMessageRailIndexItem[]> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionMessageRailIndex) return [];

    const state = store.getState().cowork;
    if (state.messageRailIndexLoadingBySessionId[sessionId]) {
      return state.messageRailIndexBySessionId[sessionId] ?? [];
    }

    store.dispatch(setMessageRailIndexLoading({ sessionId, loading: true }));
    try {
      const result = await cowork.getSessionMessageRailIndex(sessionId);
      if (result.success && result.items) {
        store.dispatch(setMessageRailIndex({ sessionId, items: result.items }));
        this.logDiagnostic(
          'info',
          `loaded message rail index for session ${sessionId}; received ${result.items.length} items.`,
        );
        return result.items;
      }
      this.logDiagnostic('warn', `failed to load message rail index for session ${sessionId}: ${result.error ?? 'unknown error'}`);
    } catch (error) {
      this.logDiagnostic(
        'warn',
        `failed to load message rail index for session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      store.dispatch(setMessageRailIndexLoading({ sessionId, loading: false }));
    }
    return [];
  }

  async loadMessageWindowAroundIndex(sessionId: string, absoluteIndex: number, pageSize = 50): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionMessages) return false;

    const state = store.getState().cowork;
    if (state.currentSession?.id !== sessionId) return false;

    const totalMessages = state.currentSession.totalMessages;
    const safeAbsoluteIndex = Number.isFinite(absoluteIndex) ? Math.max(0, Math.floor(absoluteIndex)) : 0;
    const safePageSize = Number.isFinite(pageSize) ? Math.floor(pageSize) : 50;
    const boundedPageSize = Math.max(COWORK_MESSAGE_PAGE_SIZE, Math.min(100, safePageSize));
    const offset = Math.max(0, Math.min(
      Math.max(0, totalMessages - boundedPageSize),
      safeAbsoluteIndex - Math.floor(boundedPageSize / 2),
    ));

    this.logDiagnostic(
      'info',
      `loading message window for session ${sessionId}; absoluteIndex=${safeAbsoluteIndex}, offset=${offset}, limit=${boundedPageSize}.`,
    );

    const result = await cowork.getSessionMessages({ sessionId, limit: boundedPageSize, offset });
    if (result.success && result.messages && result.messages.length > 0) {
      this.stopAssistantPresentations(sessionId);
      store.dispatch(setMessageWindow({
        sessionId,
        messages: result.messages,
        messagesOffset: result.offset ?? offset,
        totalMessages: result.total ?? totalMessages,
      }));
      return true;
    }

    this.logDiagnostic(
      result.success ? 'info' : 'warn',
      `message window load for session ${sessionId} returned no messages at offset ${offset}: ${result.error ?? 'empty result'}.`,
    );
    return false;
  }

  /** Load older messages for the current session (for scroll-up history). */
  async loadMoreMessages(sessionId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionMessages) return false;

    const state = store.getState().cowork;
    if (state.currentSession?.id !== sessionId) return false;

    const currentOffset = state.currentSession.messagesOffset;
    if (currentOffset <= 0) return false;

    const PAGE_SIZE = 50;
    const newOffset = Math.max(0, currentOffset - PAGE_SIZE);
    const limit = currentOffset - newOffset;
    const currentMessageCount = state.currentSession.messages.length;
    const totalMessages = state.currentSession.totalMessages;

    this.logDiagnostic(
      'info',
      `loading older messages for session ${sessionId}; current view has ${currentMessageCount} of ${totalMessages} messages from offset ${currentOffset}.`,
    );

    const result = await cowork.getSessionMessages({ sessionId, limit, offset: newOffset });
    if (result.success && result.messages && result.messages.length > 0) {
      store.dispatch(prependMessages({ sessionId, messages: result.messages, newOffset }));
      const nextCount = store.getState().cowork.currentSession?.messages.length ?? currentMessageCount;
      this.logDiagnostic(
        'info',
        `prepended older messages for session ${sessionId}; added ${result.messages.length} messages from offset ${newOffset}, and the view now has ${nextCount} of ${result.total ?? totalMessages} messages.`,
      );
      return true;
    }
    if (result.success) {
      this.logDiagnostic('info', `older message page for session ${sessionId} was empty at offset ${newOffset}.`);
    } else {
      this.logDiagnostic('warn', `failed to load older messages for session ${sessionId}: ${result.error ?? 'unknown error'}`);
    }
    return false;
  }

  /**
   * Load newer messages for the current session (scroll-down history).
   *
   * 对称于 loadMoreMessages、方向相反（2026-10-12）。窗口被 setMessageWindow 整个换到
   * 会话前一段之后（rail 第一条 / 搜索定位 / 摘要跳转走的都是 loadMessageWindowAroundIndex），
   * 用户往下滚到底要把后面的消息补回同一个窗口，但此前没有这条路径 ——
   * shouldLoadNewerConversationMessages 写好了却零引用，用户滚到窗口底部就再也下不来。
   *
   * 补的是尾部：窗口起点不动，别动 messagesOffset。
   */
  async loadNewerMessages(sessionId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionMessages) return false;

    const state = store.getState().cowork;
    if (state.currentSession?.id !== sessionId) return false;

    const currentOffset = state.currentSession.messagesOffset;
    const currentMessageCount = state.currentSession.messages.length;
    const totalMessages = state.currentSession.totalMessages;
    const nextOffset = currentOffset + currentMessageCount;
    if (nextOffset >= totalMessages) return false;

    const PAGE_SIZE = 50;
    const limit = Math.min(PAGE_SIZE, totalMessages - nextOffset);

    this.logDiagnostic(
      'info',
      `loading newer messages for session ${sessionId}; current view has ${currentMessageCount} of ${totalMessages} messages from offset ${currentOffset}.`,
    );

    const result = await cowork.getSessionMessages({ sessionId, limit, offset: nextOffset });
    if (result.success && result.messages && result.messages.length > 0) {
      store.dispatch(appendMessages({ sessionId, messages: result.messages }));
      const nextCount = store.getState().cowork.currentSession?.messages.length ?? currentMessageCount;
      this.logDiagnostic(
        'info',
        `appended newer messages for session ${sessionId}; added ${result.messages.length} messages at offset ${nextOffset}, and the view now has ${nextCount} of ${result.total ?? totalMessages} messages.`,
      );
      return true;
    }
    if (result.success) {
      this.logDiagnostic('info', `newer message page for session ${sessionId} was empty at offset ${nextOffset}.`);
    } else {
      this.logDiagnostic('warn', `failed to load newer messages for session ${sessionId}: ${result.error ?? 'unknown error'}`);
    }
    return false;
  }

  /**
   * 引擎正在应用配置（config apply / deferred 重启窗口）时，主进程会拒绝
   * session patch（错误串见 CONFIG_APPLY_BUSY_ERROR 片段）。模型列表一变就会
   * 开这个窗口，实测十几到二十秒（[ConfigSyncGate] hard-restart latch,
   * reason=server-models-updated, heldMs≈21s）。
   *
   * 一拒了之的后果是用户可见的：切模型 / 切 auto 都被回滚，"当前模型已不可用"
   * 一直挂着、发送按钮灰着，用户得在窗口过后再手动点一次（2026-09-22 报障：
   * "后台改模型列表时输入框的内容没办法提交""切换 auto 也不可用"）。
   * 主进程侧已有 15s 有界等待；它等完仍挂着说明窗口更长，这里继续短间隔重试，
   * 让"点一次就一定生效"，而不是把窗口期的失败甩给用户。
   */
  static readonly CONFIG_APPLY_BUSY_ERROR = 'applying MCP configuration';
  static readonly CONFIG_APPLY_RETRY_DELAY_MS = 3000;
  static readonly CONFIG_APPLY_RETRY_MAX_ATTEMPTS = 4;

  async patchSession(sessionId: string, patch: OpenClawSessionPatch): Promise<CoworkSession | null> {
    const sessionApi = window.electron?.openclaw?.session;
    if (!sessionApi?.patch) {
      console.error('OpenClaw session patch API not available');
      return null;
    }

    for (let attempt = 1; ; attempt += 1) {
      const result = await sessionApi.patch({ sessionId, patch });
      if (result.success && result.session) {
        const currentSessionId = store.getState().cowork.currentSessionId;
        if (currentSessionId === sessionId) {
          this.stopAssistantPresentations(sessionId);
          store.dispatch(setCurrentSession(result.session));
          this.setCurrentSessionStreaming(sessionId, result.session.status === 'running', 'patch_session_completed');
          void this.refreshContextUsage(sessionId, { notifyCompaction: false });
        }
        return result.session;
      }

      const busyWindow = typeof result.error === 'string'
        && result.error.includes(CoworkService.CONFIG_APPLY_BUSY_ERROR);
      if (busyWindow && attempt < CoworkService.CONFIG_APPLY_RETRY_MAX_ATTEMPTS) {
        this.logDiagnostic(
          'info',
          `session patch for ${sessionId} deferred by engine config apply; retrying (attempt ${attempt + 1}/${CoworkService.CONFIG_APPLY_RETRY_MAX_ATTEMPTS}).`,
        );
        await new Promise((resolve) => {
          setTimeout(resolve, CoworkService.CONFIG_APPLY_RETRY_DELAY_MS);
        });
        continue;
      }

      console.error('Failed to patch session:', result.error);
      return null;
    }
  }

  async respondToPermission(requestId: string, result: CoworkPermissionResult): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const response = await cowork.respondToPermission({ requestId, result });
    if (response.success) {
      store.dispatch(dequeuePendingPermission({ requestId }));
      return true;
    }

    console.error('Failed to respond to permission:', response.error);
    return false;
  }

  async updateConfig(config: CoworkConfigUpdate): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const currentConfig = store.getState().cowork.config;
    const engineChanged = config.agentEngine !== undefined
      && config.agentEngine !== currentConfig.agentEngine;
    const result = await cowork.setConfig(config);
    if (result.success) {
      store.dispatch(setConfig({ ...currentConfig, ...config }));
      if (engineChanged) {
        store.dispatch(clearPendingPermissions());
        store.dispatch(setStreaming(false));
      }
      return true;
    }

    console.error('Failed to update config:', result.error);
    return false;
  }

  async updateSessionPolicy(config: OpenClawSessionPolicyConfig): Promise<boolean> {
    const sessionPolicyApi = window.electron?.openclaw?.sessionPolicy;
    if (!sessionPolicyApi) return false;

    const currentConfig = store.getState().cowork.config;
    const result = await sessionPolicyApi.set(config);
    if (result.success) {
      store.dispatch(setConfig({
        ...currentConfig,
        openClawSessionPolicy: result.config ?? config,
      }));
      return true;
    }

    console.error('Failed to update OpenClaw session policy:', result.error);
    return false;
  }

  async getApiConfig(): Promise<CoworkApiConfig | null> {
    if (!window.electron?.getApiConfig) {
      return null;
    }
    return window.electron.getApiConfig();
  }

  async checkApiConfig(options?: { probeModel?: boolean }): Promise<{ hasConfig: boolean; config: CoworkApiConfig | null; error?: string } | null> {
    if (!window.electron?.checkApiConfig) {
      return null;
    }
    return window.electron.checkApiConfig(options);
  }

  async saveApiConfig(config: CoworkApiConfig): Promise<{ success: boolean; error?: string } | null> {
    if (!window.electron?.saveApiConfig) {
      return null;
    }
    return window.electron.saveApiConfig(config);
  }

  async listMemoryEntries(input: {
    query?: string;
    limit?: number;
    offset?: number;
  }): Promise<CoworkUserMemoryEntry[]> {
    const api = window.electron?.cowork?.listMemoryEntries;
    if (!api) return [];
    const result = await api(input);
    if (!result?.success || !result.entries) return [];
    return result.entries;
  }

  async createMemoryEntry(input: {
    text: string;
  }): Promise<CoworkUserMemoryEntry | null> {
    const api = window.electron?.cowork?.createMemoryEntry;
    if (!api) return null;
    const result = await api(input);
    if (!result?.success || !result.entry) return null;
    return result.entry;
  }

  async updateMemoryEntry(input: {
    id: string;
    text: string;
  }): Promise<CoworkUserMemoryEntry | null> {
    const api = window.electron?.cowork?.updateMemoryEntry;
    if (!api) return null;
    const result = await api(input);
    if (!result?.success || !result.entry) return null;
    return result.entry;
  }

  async deleteMemoryEntry(input: { id: string }): Promise<boolean> {
    const api = window.electron?.cowork?.deleteMemoryEntry;
    if (!api) return false;
    const result = await api(input);
    return Boolean(result?.success);
  }

  async getMemoryStats(): Promise<CoworkMemoryStats | null> {
    const api = window.electron?.cowork?.getMemoryStats;
    if (!api) return null;
    const result = await api();
    if (!result?.success || !result.stats) return null;
    return result.stats;
  }

  async readMemoryFileRaw(): Promise<string | null> {
    const api = window.electron?.cowork?.readMemoryFileRaw;
    if (!api) return null;
    const result = await api();
    if (!result?.success) return null;
    return result.content ?? '';
  }

  async writeMemoryFileRaw(content: string): Promise<{ success: boolean; error?: string }> {
    const api = window.electron?.cowork?.writeMemoryFileRaw;
    if (!api) return { success: false, error: 'Memory raw API unavailable' };
    const result = await api({ content });
    return result ?? { success: false };
  }

  async readBootstrapFile(filename: string, options?: { agentId?: string }): Promise<string> {
    const api = window.electron?.cowork?.readBootstrapFile;
    if (!api) return '';
    const result = await api(filename, options);
    if (!result?.success) {
      console.warn(`[CoworkService] readBootstrapFile: failed to read ${filename}`, result?.error);
      return '';
    }
    return result.content || '';
  }

  async writeBootstrapFile(filename: string, content: string, options?: { agentId?: string }): Promise<boolean> {
    const api = window.electron?.cowork?.writeBootstrapFile;
    if (!api) return false;
    const result = await api(filename, content, options);
    return Boolean(result?.success);
  }

  onOpenClawEngineStatus(callback: (status: OpenClawEngineStatus) => void): () => void {
    this.setupOpenClawEngineListeners();
    this.openClawStatusListeners.add(callback);
    if (this.openClawStatus) {
      callback(this.openClawStatus);
    }
    return () => {
      this.openClawStatusListeners.delete(callback);
    };
  }

  async getOpenClawEngineStatus(): Promise<OpenClawEngineStatus | null> {
    return this.loadOpenClawEngineStatus();
  }

  async installSandbox(): Promise<{ success: boolean; status: CoworkSandboxStatus }> {
    const current = await this.getSandboxStatus();
    return {
      success: false,
      status: current,
    };
  }

  async getSandboxStatus(): Promise<CoworkSandboxStatus> {
    return {
      supported: false,
      runtimeReady: false,
      imageReady: false,
      downloading: false,
    };
  }

  onSandboxDownloadProgress(callback: (progress: CoworkSandboxProgress) => void): () => void {
    void callback;
    return () => {};
  }

  /** Last known engine status without an IPC round-trip (may be stale/null). */
  getOpenClawEngineStatusSnapshot(): OpenClawEngineStatus | null {
    return this.openClawStatus;
  }

  async installOpenClawEngine(): Promise<OpenClawEngineStatus | null> {
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.install) {
      return null;
    }
    const result = await engineApi.install();
    if (result?.status) {
      this.notifyOpenClawStatus(result.status);
      return result.status;
    }
    return this.openClawStatus;
  }

  async retryOpenClawInstall(): Promise<OpenClawEngineStatus | null> {
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.retryInstall) {
      return null;
    }
    const result = await engineApi.retryInstall();
    if (result?.status) {
      this.notifyOpenClawStatus(result.status);
      return result.status;
    }
    return this.openClawStatus;
  }

  async restartOpenClawGateway(): Promise<OpenClawEngineStatus | null> {
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.restartGateway) {
      return null;
    }
    const result = await engineApi.restartGateway();
    if (result?.status) {
      this.notifyOpenClawStatus(result.status);
      return result.status;
    }
    return this.openClawStatus;
  }

  async repairOpenClawGatewayState(): Promise<OpenClawGatewayRepairResult> {
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.repairGatewayState) {
      return {
        success: false,
        error: i18nService.t('openClawRepairApiUnavailable'),
      };
    }
    const result = await engineApi.repairGatewayState();
    if (result?.status) {
      this.notifyOpenClawStatus(result.status);
    }
    return result ?? {
      success: false,
      error: i18nService.t('openClawRepairFailed'),
    };
  }

  async generateSessionTitle(prompt: string | null): Promise<string | null> {
    if (!window.electron?.generateSessionTitle) {
      return null;
    }
    return window.electron.generateSessionTitle(prompt);
  }

  async getRecentCwds(limit?: number): Promise<string[]> {
    if (!window.electron?.getRecentCwds) {
      return [];
    }
    return window.electron.getRecentCwds(limit);
  }

  clearSession(options: { restoreAgentSkills?: boolean } = {}): void {
    // Invalidate an in-flight load so an old history/IM session cannot replace
    // the new-task view after the user has explicitly left that session.
    this.latestLoadSessionRequestId += 1;
    store.dispatch(clearCurrentSession());
    // 回到首页 = 回到「新建对话」上下文：把它的模式记录清掉，下一个新对话从
    // 默认的 auto 起（2026-09-29 用户口径）。用户在这个上下文里手选过模型只对
    // 那一次有效 —— 发消息时已经移交给会话（CoworkView.handleStartSession），
    // 这里再清一次是给"手选完没发消息就点了新建"的路径兜底。
    // 老会话不受影响：它们读自己的会话记录 / app 级兜底，与这枚键无关。
    forgetSessionModelMode(HOME_CONTEXT_KEY);
    if (options.restoreAgentSkills) {
      restoreCurrentAgentDefaultSkills();
    }
  }

  finishSessionNavigation(sessionId: string): void {
    store.dispatch(finishSessionNavigationAction(sessionId));
  }

  destroy(): void {
    this.clearNewUserWelcomeAnimation();
    this.cleanupListeners();
    this.clearSessionNavigationDebounce();
    this.openClawStatusListeners.clear();
    this.initialized = false;
  }
}

export const coworkService = new CoworkService();
