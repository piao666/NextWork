import { ArrowPathIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { AgentId } from '@shared/agent';
import { extractOpenClawCronRunIdFromSessionKey } from '@shared/cowork/openclawCronSessionKey';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';

import { TaskStatus } from '../../../scheduledTask/constants';
import { selectIsPostpaidEnterpriseAccount } from '../../features/enterpriseAccount/selectors';
import {
  LocalFileRescueProvider,
  useLocalFileRescueResolver,
} from '../../providers/LocalFileRescueProvider';
import { collectSessionArtifacts, loadDetectedFileArtifact } from '../../services/artifactDetection';
import {
  collectListingPathReceipts,
  collectRescueSourcePaths,
  parseWrittenPathReceipts,
} from '../../services/artifactPathRescue';
import { isEngineFailureFallbackText } from '../../services/coworkErrorDisplay';
import { i18nService } from '../../services/i18n';
import { RootState } from '../../store';
import { type Artifact, PREVIEWABLE_ARTIFACT_TYPES } from '../../types/artifact';
import type { CoworkMessage, CoworkSession } from '../../types/cowork';
import { formatAssistantDisplayText } from '../../utils/assistantDisplayText';
import { showShellFailureToast } from '../../utils/localFileActions';
import type { AgentSelectorOption } from '../cowork/AgentContextAvatar';
import AssistantTurnBlock from '../cowork/AssistantTurnBlock';
import { isCoworkErrorBearingMessage } from '../cowork/coworkActiveError';
import {
  buildConversationTurns,
  buildDisplayItems,
  getMessageModelLabel,
  getTurnMessageIds,
  SILENT_TOKEN_RE,
  sliceMessagesForCronRun,
} from '../cowork/messageDisplayUtils';
import UserMessageItem from '../cowork/UserMessageItem';
import {
  formatDateTime,
  formatScheduledTaskRunError,
  isLocalProviderSkippedError,
  isSlotOverlappedByManualRunError,
  shouldLoadRunSessionContent,
  stripCronMetadataPrefix,
} from './utils';

interface RunSessionModalProps {
  /** Task name shown as the modal title instead of the raw session key. */
  taskName?: string | null;
  /** ISO start time of the run being viewed, shown under the title. */
  runStartedAt?: string | null;
  sessionId?: string | null;
  sessionKey?: string | null;
  /**
   * 引擎 CronRunLogEntry.runId（经 ScheduledTaskRun.runId 透传）。
   * cron 任务复用同一个 session，整份会话消息叠着所有轮次；弹窗靠它把消息
   * 切片成「本轮 run」的那一段（见 messageDisplayUtils.sliceMessagesForCronRun）。
   * 老记录缺席时切片退回时间戳就近锚定，再不行维持整会话旧行为。
   */
  runId?: string | null;
  runSummary?: string | null;
  runError?: string | null;
  /** 本条 run 的状态（ScheduledTaskRun.status，'error' / 'skipped' / …）。
   *  顶部错误行只挂在失败/跳过的 run 上；成功 run 不渲染。调用方（TaskRunHistory /
   *  AllRunsHistory）从行数据透传。缺席时不显示（老调用方兜底）。 */
  runStatus?: string | null;
  /** BUG-004 超时判定证据：本条 run 的时长。引擎洗掉原文的超时失败靠它翻回
   *  超时文案（ScheduledTaskErrorEvidence）。跨任务列表调用方拿不到 timeoutSeconds，
   *  省略时判据按引擎缺省 3600s 处理。 */
  runDurationMs?: number | null;
  /** 任务 payload 的 agentTurn timeoutSeconds；跨任务列表调用方可省略。 */
  runTimeoutSeconds?: number | null;
  /**
   * 本轮实际使用的模型名（引擎 cron.runs 台账的 run.model，与列表行同源）。
   * 弹窗会话是 fetchSessionByKey 现拉的 transient 会话，assistant 消息的
   * metadata 里没有 model（2026-11-26 线上 1.1.43 报障：列表行有模型名、
   * 点进详情大部分没有）。这里把台账值回填到本轮最后一条 assistant 的
   * metadata.model，只补空、不覆盖已有真名。运行中/老记录缺席为 null，
   * 行为与之前完全一致。
   */
  runModel?: string | null;
  onClose: () => void;
}

/**
 * Display-only cleanup of a cron run transcript: strip the machine-routing
 * "[cron:...]" prefix from user prompts and drop back-to-back duplicates of
 * the same prompt (the wake message can be recorded twice by the gateway).
 */
function cleanRunMessages(messages: CoworkMessage[]): CoworkMessage[] {
  const cleaned: CoworkMessage[] = [];
  let previousUserText: string | null = null;
  for (const message of messages) {
    if (message.type !== 'user') {
      cleaned.push(message);
      previousUserText = null;
      continue;
    }
    const raw = message.content ?? '';
    const content = stripCronMetadataPrefix(raw);
    const normalized = content.trim();
    // 剥完什么都不剩 = 这条整条都是引擎拼的元数据/前言,用户没写过内容,不留空气泡
    if (raw.trim() && !normalized) continue;
    if (previousUserText !== null && normalized === previousUserText) {
      continue;
    }
    previousUserText = normalized;
    cleaned.push(content === message.content ? message : { ...message, content });
  }
  return cleaned;
}

/**
 * 把台账模型名（run.model）回填到本轮最后一条 assistant 正文消息的 metadata.model。
 *
 * 为什么需要它（2026-11-26 线上 1.1.43 报障「列表行有模型名、详情弹窗没有」）：
 * 弹窗会话是 fetchSessionByKey 现拉的 transient 会话，引擎 chat.history / transcript
 * 里的 model 在 transient 构建链上不透传，assistant 消息 metadata 里没有 model，
 * 展示层（AssistantMessageMeta → getMessageModelLabel）读不到就不渲染那截标签。
 * 而「失败轮回落的本地落库会话」「媒体轮 modelOverride」两条路有真名 —— 这正是
 * 「个别有、大部分没有」的分布来源。台账 run.model 与列表行同源（引擎 cron.runs），
 * 是这一轮实际跑的模型（含 Auto 兜底换后的），拿它补最稳。
 *
 * 契约：
 * - 只补空：现有 metadata 经 getMessageModelLabel 解析出非 null（真名）就原样返回
 *   ——本地落库会话、媒体轮都不被动；空串/记账标记（gateway-injected 等，展示层
 *   本来就会滤成「不显示」）按「没有」处理，允许补。
 * - 注入目标是「最后一条非 thinking 的 assistant」：与展示侧 isLastAssistant 的
 *   meta 行同一条，run.model 语义上就是本轮最终回复的模型。
 * - 无事发生时返回**原数组引用**，下游 useMemo（displayItems/turns/产物检测）
 *   不失效重算（同文件 EMPTY_MESSAGES 的教训）。
 */
function backfillRunModelLabel(
  messages: CoworkMessage[],
  runModel: string | null | undefined,
): CoworkMessage[] {
  const label = typeof runModel === 'string' ? runModel.trim() : '';
  if (!label) return messages;
  let lastIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.type === 'assistant' && message.metadata?.isThinking !== true) {
      lastIndex = i;
      break;
    }
  }
  if (lastIndex < 0) return messages;
  const existing = messages[lastIndex].metadata;
  // getMessageModelLabel 统一处理三态：真名（null 检查通过）/ 空串 / 记账标记。
  if (getMessageModelLabel(existing) !== null) return messages;
  const next = messages.slice();
  next[lastIndex] = {
    ...messages[lastIndex],
    metadata: { ...existing, model: label },
  };
  return next;
}

const MAX_RETRIES = 5;
const RETRY_INTERVAL_MS = 3000;

// 引用恒定的空数组。绝不能写 `session?.messages ?? []` —— session 未加载时每次
// 渲染都会新建一个空数组，下游 useMemo（sliced/cleaned/displayItems/turns）的依赖
// 恒变、每轮重算，产物卡片 effect 每轮 setRunArtifacts([]) 又触发重渲染，
// 直接打穿 React 的更新深度闸（2026-11-11 报障：打开运行详情弹窗刷屏
// "Maximum update depth exceeded"）。
const EMPTY_MESSAGES: CoworkMessage[] = [];

const RunSessionModal: React.FC<RunSessionModalProps> = ({
  taskName,
  runStartedAt,
  sessionId,
  sessionKey,
  runId,
  runSummary,
  runError,
  runStatus,
  runDurationMs,
  runTimeoutSeconds,
  runModel,
  onClose,
}) => {
  const isPostpaid = useSelector(selectIsPostpaidEnterpriseAccount);
  const [session, setSession] = useState<CoworkSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelledRef = useRef(false);
  // Error text here only exists for jobs that picked an explicit channel
  // target (delivery failures of no-target jobs are downgraded to success in
  // the main process) or real run failures — both are worth showing.
  //
  // 2026-11-11 报障（钉钉 b5cf3031，英语口语 job e063ea24）：运行历史列表行对
  // 14:33:38 这轮红字「刚更新了配置或插件，AI引擎重启了一下…」，点开详情却什么
  // 报错都没有 —— 那轮失败被自愈链 hold（holdSelfHealingCronFailure：错误不落库、
  // 20 秒后重试成功），会话切片里自然没有错误消息；而列表行渲染的是引擎台账的
  // run.error。同一个错误，一条链展示了、一条链没展示，「里外对不上」。
  // 修法：详情弹窗在头部下挂一条与列表行**同函数、同参数**的错误行（列表行见
  // TaskRunHistory 的 formatScheduledTaskRunError(run.error, {durationMs,
  // timeoutSeconds})），两边字面必然一致。切片里已渲染本轮错误卡（欠费轮那类，
  // system 错误消息进了 turns）时不重复挂，避免同句两遍。
  const runHeaderNotice = useMemo(() => {
    if (!runError?.trim()) return null;
    if (runStatus === 'error') {
      return { text: formatScheduledTaskRunError(runError, {
        durationMs: runDurationMs,
        timeoutSeconds: runTimeoutSeconds,
      }), tone: 'error' as const };
    }
    // 与列表行同判据：跳过的 run 只有值得解释的原因才带说明（黄字）。两类：
    // 本地 provider 探活失败（原有）；自动 slot 被同任务在飞手动轮盖住
    //（2026-11-19 产品第 2 条「时间相近已暂停执行」）。
    if (
      runStatus === 'skipped'
      && (isLocalProviderSkippedError(runError) || isSlotOverlappedByManualRunError(runError))
    ) {
      return { text: formatScheduledTaskRunError(runError, {
        durationMs: runDurationMs,
        timeoutSeconds: runTimeoutSeconds,
      }), tone: 'skipped' as const };
    }
    return null;
  }, [runError, runStatus, runDurationMs, runTimeoutSeconds]);
  const runFallbackContent = useMemo(() => {
    // 失败 / 跳过的 run 只展示报错信息（2026-11-12 用户口径）：
    //   「定时任务报错的时候，只展示报错信息，没有成功对应的会话内容」。
    // 报错由顶部错误行承担（runHeaderNotice，与运行历史列表行同函数同参数），
    // 正文兜底不再端 runSummary —— 否则「报错 + 本轮摘要」同屏，读起来像报了两层。
    if (runStatus === TaskStatus.Error || runStatus === TaskStatus.Skipped) return '';
    const summary = runSummary?.trim();
    // 台账 summary 存的是裸 `NO_REPLY` 字面量（静默完成轮，模型按无人值守前言回
    // 了它、run 正常成功）。会话流落库的对应物是那句中文告知，这里按同一句本地化
    // —— 原样端出黑话用户读不懂（2026-11-11 晚报障：成功轮详情正文只有一行
    // 「NO_REPLY」）。判据复用会话流的 SILENT_TOKEN_RE（含 markdown 包裹形态）。
    if (summary && SILENT_TOKEN_RE.test(summary)) {
      return i18nService.t('coworkErrorCronSilentCompletion');
    }
    if (summary) return summary;
    // 顶部错误行已经把 run.error 的文案挂在头上了，正文兜底再拼一遍
    // formatScheduledTaskRunError 就是同句两遍 —— 这里退化为只显示 summary。
    if (runHeaderNotice) return '';
    return formatScheduledTaskRunError(runError, {
      durationMs: runDurationMs,
      timeoutSeconds: runTimeoutSeconds,
    });
  }, [runError, runDurationMs, runTimeoutSeconds, runSummary, runHeaderNotice, runStatus]);

  const loadSession = useCallback(async (isRetry = false): Promise<boolean> => {
    // 该不该去找会话内容，判据见 shouldLoadRunSessionContent 的注释：
    //   ① 失败 / 跳过的 run 只展示报错，正文本来就没有成功对应的一段会话；
    //   ② sessionId / sessionKey 双双缺席时无源可查，重试必然空转。
    // 两种形态此前都会空转 5 轮 × 3 秒，最后端出「会话记录同步失败，请稍后重试」
    // （2026-11-12 测试反馈：没有会话的时候别展示同步失败，本来就没数据）。
    // 现在直接按「无内容」收口：不发请求、不进重试，正文只剩顶部错误行
    // （与运行历史列表行同函数同参数，见 runHeaderNotice）。
    if (!shouldLoadRunSessionContent({ runStatus, sessionId, sessionKey })) {
      setSession(null);
      setLoading(false);
      setError(null);
      return true;
    }

    if (!isRetry) {
      setLoading(true);
      setError(null);
    }

    try {
      let loadedSession: CoworkSession | null = null;

      // 1. Try loading by local session ID first
      if (sessionId) {
        const result = await window.electron?.cowork?.getSession(sessionId);
        if (result?.success && result.session) {
          const s = result.session;
          loadedSession = {
            ...s,
            messagesOffset: s.messagesOffset ?? 0,
            totalMessages: s.totalMessages ?? s.messages?.length ?? 0,
          };
        }
      }

      // 2. If not found locally, try resolving via OpenClaw sessionKey
      if (!loadedSession && sessionKey) {
        const result = await window.electron?.scheduledTasks?.resolveSession({
          sessionId,
          sessionKey,
        });
        if (result?.success && result.session) {
          const s = result.session;
          loadedSession = {
            ...s,
            messagesOffset: s.messagesOffset ?? 0,
            totalMessages: s.totalMessages ?? s.messages?.length ?? 0,
          };
        }
      }

      if (cancelledRef.current) return false;

      if (loadedSession) {
        setSession(loadedSession);
        setLoading(false);
        setError(null);
        return true;
      }
      if (runFallbackContent) {
        setSession(null);
        setLoading(false);
        setError(null);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [runFallbackContent, runStatus, sessionId, sessionKey]);

  useEffect(() => {
    cancelledRef.current = false;

    const run = async () => {
      const success = await loadSession();
      if (cancelledRef.current) return;

      if (!success) {
        // Start polling retries
        setRetryCount(1);
      }
    };

    run();

    return () => {
      cancelledRef.current = true;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [loadSession]);

  // Polling retry effect
  useEffect(() => {
    if (retryCount === 0 || retryCount > MAX_RETRIES || session) return;

    retryTimerRef.current = setTimeout(async () => {
      if (cancelledRef.current) return;
      const success = await loadSession(true);
      if (cancelledRef.current) return;

      if (!success) {
        if (retryCount >= MAX_RETRIES) {
          setLoading(false);
          setError(i18nService.t('scheduledTasksSessionNotSynced'));
        } else {
          setRetryCount(prev => prev + 1);
        }
      }
    }, RETRY_INTERVAL_MS);

    return () => {
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [retryCount, session, loadSession]);

  const handleManualRetry = async () => {
    setError(null);
    setLoading(true);
    setRetryCount(0);
    const success = await loadSession();
    if (!success) {
      setRetryCount(1);
    }
  };

  // 先按 run 切片再清洗：cron 任务复用同一个 session，整份 messages 叠着所有轮次
  // （2026-11-05 报障「点一条历史出来一大堆重复」）。切片锚点见
  // sliceMessagesForCronRun 的注释。
  const runStartedAtMs = useMemo(
    () => (runStartedAt ? Date.parse(runStartedAt) : null),
    [runStartedAt],
  );
  // 一级锚的 run 身份优先从 sessionKey 的 run 段提取 —— 它与消息 metadata 里
  // openclawCronRunSessionKey 的 run 段是同一个 UUID（那一轮的 isolated run
  // sessionId），一定能对上切片的 `:run:<id>` 后缀。台账 runId（detail.runId）
  // 只能兜底：自动轮它恒为 null（2026-11-09 b5cf3031 报障实测）；手动轮它是
  // `manual:<jobId>:<ts>:<seq>` 形态（1130 周报报障台账实证），与切片锚的 UUID
  // 后缀永不匹配——若让它优先，手动轮永远锚不中、落时间戳兜底。两段都缺席时
  // 整个交给切片函数的时间锚（runId=null）。
  const effectiveRunId = useMemo(
    () => (sessionKey ? extractOpenClawCronRunIdFromSessionKey(sessionKey) : null) ?? runId,
    [runId, sessionKey],
  );
  const rawMessages = session?.messages ?? EMPTY_MESSAGES;
  const slicedMessages = useMemo(
    () => sliceMessagesForCronRun(rawMessages, effectiveRunId, runStartedAtMs),
    [rawMessages, effectiveRunId, runStartedAtMs],
  );
  // 切片是否锚中。契约来自 sliceMessagesForCronRun：锚不中的三条出路（没有唤醒
  // 条 / runId 与时间都匹配不上 / 会话根本不是 cron 轮形态）一律 `return messages`
  // **原数组引用**；锚中路径恒为 `messages.slice(...)` 新数组（测试用 toBe 钉住）。
  const sliceAnchored = slicedMessages !== rawMessages || rawMessages.length === 0;
  // 锚不中的时间窗兜底（2026-11-11 晚二连报障：IM 归因会话里唤醒条缺失，13:45
  // 失败轮锚不中曾整窗端出大杂烩、加闸后又变成空窗——「数据对应」两头都不达标）。
  // 窗口 = [run 起飞前 1 分钟, run 结束后 3 分钟]：唤醒条在 started 事件后毫秒级
  // 落库、投递/收尾消息在 run 结束后陆续落库，全在窗内；别的轮次、别的 job、用户
  // 手聊在别的时刻，被窗排除。窗内一条消息都捞不到（内容不在这条会话里）才落
  // 空窗 + 顶部错误行/summary 兜底。
  const timeWindowMessages = useMemo(() => {
    if (sliceAnchored || rawMessages.length === 0) return null;
    if (typeof runStartedAtMs !== 'number' || !Number.isFinite(runStartedAtMs)) return null;
    const duration =
      typeof runDurationMs === 'number' && Number.isFinite(runDurationMs) && runDurationMs > 0
        ? runDurationMs
        : 0;
    const windowStart = runStartedAtMs - 60_000;
    const windowEnd = runStartedAtMs + duration + 180_000;
    const inWindow = rawMessages.filter(message => {
      const ts = message.timestamp;
      return typeof ts === 'number' && ts > 0 && ts >= windowStart && ts <= windowEnd;
    });
    return inWindow.length > 0 ? inWindow : null;
  }, [sliceAnchored, rawMessages, runStartedAtMs, runDurationMs]);
  // 注意 `timeWindowMessages ?? EMPTY_MESSAGES`：兜底分支为 null 时若写 `[]`，
  // 每次渲染都是新数组，cleanedMessages/displayItems/turns 全部失效重算。
  const effectiveMessages = sliceAnchored
    ? slicedMessages
    : (timeWindowMessages ?? EMPTY_MESSAGES);
  const headerNoticePresent = runHeaderNotice !== null;
  const cleanedMessages = useMemo(() => {
    const cleaned = cleanRunMessages(effectiveMessages);
    // 失败 run 里「引擎兜底 assistant 条」与顶部错误行讲的是同一件事，议论文不同：
    // 兜底条（"The agent run failed before producing a reply."）会被归一成「模型
    // 这一轮没有生成回复」，而列表行/顶部错误行按台账说的是真因（「当前余额不足，
    // 请企业管理员充值后继续使用」）—— 2026-11-12 测试反馈正是这个现场：外面红字
    // 「余额不足」，点进去正文却是「模型这一轮没有生成回复」。
    //
    // 失败轮只展示报错信息（2026-11-12 用户口径），真因由顶部错误行按台账给准，
    // 兜底条一律不让它抢话。成功 run（没有顶部错误行）照旧保留 —— 那种轮里它是
    // 唯一的说明。
    const withoutFallback = headerNoticePresent
      ? cleaned.filter(message => !(
        message.type === 'assistant'
        && message.metadata?.isThinking !== true
        && isEngineFailureFallbackText(message.content)
      ))
      : cleaned;
    // 台账模型名回填（见 backfillRunModelLabel 注释）：transient 会话不带 model，
    // 列表行有 run.model，这里补到本轮最后一条 assistant 上。
    return backfillRunModelLabel(withoutFallback, runModel);
  }, [effectiveMessages, headerNoticePresent, runModel]);
  // 切片/时间窗里已经有本轮错误卡（欠费轮落库的 system 错误消息、引擎兜底条——由
  // AssistantTurnBlock 渲染成红卡）时，顶部台账错误行不再重复挂：两处文案同句，
  // 挂两遍用户看到的是「两条报错」。⚠️ 必须只查**实际要显示**的消息：上一版查的
  // 是整窗 rawMessages，锚不中时整窗里混着**别的轮次**的错误卡，把顶部错误行误杀
  // —— 13:45 失败轮点开只剩「暂无运行记录」空窗（2026-11-11 晚报障）。
  const sliceHasErrorCard = useMemo(
    () => cleanedMessages.some(isCoworkErrorBearingMessage),
    [cleanedMessages],
  );
  const displayItems = useMemo(() => buildDisplayItems(cleanedMessages), [cleanedMessages]);
  const turns = useMemo(() => buildConversationTurns(displayItems), [displayItems]);

  // 回复区头部行（与主会话视图 CoworkSessionDetail 的 assistantHeaderAgent 同一构造）：
  // 数字员工会话显示员工名+头像，主 agent 显示「主 Agent」+主头像。
  // 必须传给 AssistantTurnBlock —— 折叠开关判据 canToggleProcess = Boolean(headerAgent)
  // && …（AssistantTurnBlock.tsx），不传则 AssistantTurnHeader 整块不渲染、过程区
  // （思考过程+工具调用）永远展不开。2026-11-06 报障「运行历史弹窗点『已完成』
  // 无法展开看思考过程」正是此处漏传（全库其余传参点都传了）。
  // agents 未加载完成时短暂落到默认名，加载完成后随 redux 更新自动纠正（同主视图）。
  const agents = useSelector((state: RootState) => state.agent.agents);
  const sessionAgent = session?.agentId ? agents.find(a => a.id === session.agentId) : undefined;
  const headerAgent: AgentSelectorOption = sessionAgent
    ?? { id: AgentId.Main, name: '', icon: '', enabled: true };

  // Detect deliverable file artifacts from the run transcript so the modal
  // shows the same end-of-turn file cards as the main session view.
  const [runArtifacts, setRunArtifacts] = useState<Artifact[]>([]);
  const sessionForArtifacts = session?.id ?? null;
  const sessionCwd = session?.cwd;
  useEffect(() => {
    if (!sessionForArtifacts || cleanedMessages.length === 0) {
      // 用函数式更新而不是 setRunArtifacts([])：已经空时就返回同一引用，
      // React 直接 bail out，不会因为「清个空」再触发一轮渲染。
      setRunArtifacts(prev => (prev.length === 0 ? prev : []));
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const detected = collectSessionArtifacts(cleanedMessages, sessionForArtifacts, sessionCwd);
        const loaded: Artifact[] = [];
        for (const artifact of detected) {
          if (cancelled) return;
          if (!artifact.filePath || !PREVIEWABLE_ARTIFACT_TYPES.has(artifact.type)) continue;
          const hydrated = await loadDetectedFileArtifact(artifact, sessionCwd);
          if (hydrated) loaded.push(hydrated);
        }
        if (!cancelled) setRunArtifacts(loaded);
      } catch {
        if (!cancelled) setRunArtifacts([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cleanedMessages, sessionCwd, sessionForArtifacts]);

  // The modal has no artifact preview panel, so open files with the system
  // default application instead.
  const handleOpenArtifactPreview = useCallback((artifact: Artifact) => {
    if (!artifact.filePath) return;
    // 失败提示带原路径（2026-10-29）：定时任务产物常常是「模型说写了、其实没写」，
    // 客户拿到「文件不存在」却不知道该去哪找，也没法把路径发回来核对。
    const targetPath = artifact.filePath;
    void (async () => {
      try {
        const result = await window.electron?.shell?.openPath(targetPath);
        if (!result?.success) {
          showShellFailureToast(result, 'openFileFailed', targetPath);
        }
      } catch {
        showShellFailureToast(null, 'openFileFailed', targetPath);
      }
    })();
  }, []);

  const runTimeLabel = useMemo(() => {
    if (!runStartedAt) return null;
    const date = new Date(runStartedAt);
    return Number.isFinite(date.getTime()) ? formatDateTime(date) : null;
  }, [runStartedAt]);

  // 同名文件兜底（与主会话视图同一份判据，见 services/artifactPathRescue.ts）：
  // 定时任务轮次的回复同样是模型手写链接，同样会把中文目录编码编错。
  const localFileRescuePaths = useMemo(() => {
    const receiptPaths: string[] = [];
    for (const message of cleanedMessages) {
      if (message.type !== 'tool_result' || !message.content) continue;
      receiptPaths.push(...parseWrittenPathReceipts(message.content));
    }
    receiptPaths.push(...collectListingPathReceipts(cleanedMessages));
    return collectRescueSourcePaths(runArtifacts, receiptPaths);
  }, [cleanedMessages, runArtifacts]);
  const localFileRescueResolver = useLocalFileRescueResolver(localFileRescuePaths);

  const modal = (
    <LocalFileRescueProvider resolver={localFileRescueResolver}>
    {/* run-session-modal-backdrop + non-draggable：本层是 fixed inset-0，弹窗顶部
        的 ❎ 落在窗口标题栏 h-16 的 drag 带内。Electron 的 app-region 在原生输入层
        把 mousedown 吞成拖窗口，React 的 onClick 根本收不到，z-index 无解
        （详见 index.css `.non-draggable` 一节）。缺这一层是「关闭按钮点不到」的根因。 */}
    <div
      className="run-session-modal-backdrop non-draggable fixed inset-0 z-[9999] flex items-center justify-center"
      onClick={onClose}
    >
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/40 dark:bg-black/60" />

      {/* Modal */}
      <div
        className="relative w-full max-w-3xl mx-4 max-h-[80vh] flex flex-col rounded-2xl shadow-2xl bg-background border border-border overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3 border-b border-border-subtle bg-surface/50 shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground truncate">
              {taskName?.trim() || session?.title || i18nService.t('scheduledTasksViewSession')}
            </h3>
            {runTimeLabel && (
              <p className="mt-0.5 text-xs text-secondary">
                {i18nService.t('scheduledTasksRunAtTime').replace('{time}', runTimeLabel)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 p-1 rounded-lg text-secondary hover:bg-surface-raised transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* 顶部错误行：与运行历史列表行同一句话（同函数同参数），失败 run 的
            详情必须与列表一致 —— 2026-11-11 报障「里面报错跟外面报错对应不上」。
            切片里已渲染本轮错误卡时不重复（见 sliceHasErrorCard）。 */}
        {runHeaderNotice && !sliceHasErrorCard && (
          <div
            className={`flex items-start gap-2 px-5 py-2.5 border-b border-border-subtle ${
              runHeaderNotice.tone === 'error' ? 'bg-red-500/5' : 'bg-yellow-500/5'
            }`}
          >
            <i
              className={`iconfont icon-ico_error flex-shrink-0 text-[16px] ${
                runHeaderNotice.tone === 'error' ? 'text-red-500' : 'text-yellow-600 dark:text-yellow-400'
              }`}
              style={{ lineHeight: 1 }}
              aria-hidden="true"
            />
            <div
              className={`min-w-0 whitespace-pre-wrap break-words text-xs leading-5 ${
                runHeaderNotice.tone === 'error'
                  ? 'text-red-500'
                  : 'text-yellow-600 dark:text-yellow-400'
              }`}
            >
              {runHeaderNotice.text}
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto">
          {loading && (
            <div className="flex flex-col items-center justify-center py-16 gap-3">
              <svg className="w-5 h-5 animate-spin text-secondary" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" className="opacity-25" />
                <path d="M4 12a8 8 0 018-8" stroke="currentColor" strokeWidth="4" strokeLinecap="round" className="opacity-75" />
              </svg>
              <span className="text-sm text-secondary">
                {retryCount > 0
                  ? `${i18nService.t('scheduledTasksSessionSyncing')} (${retryCount}/${MAX_RETRIES})`
                  : i18nService.t('loading')}
              </span>
            </div>
          )}

          {error && (
            <div className="flex flex-col items-center justify-center py-16 gap-3">
              <span className="text-sm text-secondary">{error}</span>
              <button
                type="button"
                onClick={handleManualRetry}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg text-primary hover:bg-surface-raised transition-colors"
              >
                <ArrowPathIcon className="w-3.5 h-3.5" />
                {i18nService.t('scheduledTasksSessionRetry')}
              </button>
            </div>
          )}

          {!loading && !error && turns.length === 0 && runFallbackContent && (
            <div className="px-10 py-8">
              <div className="whitespace-pre-wrap break-words text-sm leading-7 text-foreground">
                {runFallbackContent}
              </div>
            </div>
          )}

          {/* 失败轮的正文留空：报错已经由顶部错误行给出，底下再挂一句「暂无运行
              记录」等于同一件事说两遍（2026-11-12 用户口径：「定时任务报错的时候，
              只展示报错信息」）。 */}
          {!loading && !error && turns.length === 0 && !runFallbackContent && !runHeaderNotice && (
            <div className="flex items-center justify-center py-16">
              <span className="text-sm text-secondary">
                {i18nService.t('scheduledTasksNoRuns')}
              </span>
            </div>
          )}

          {!loading && !error && turns.length > 0 && (
            <div className="py-2">
              {turns.map((turn) => {
                const showAssistantBlock = turn.assistantItems.length > 0;
                const turnMessageIds = getTurnMessageIds(turn);
                const turnArtifacts = runArtifacts.filter(
                  artifact => turnMessageIds.has(artifact.messageId),
                );

                return (
                  <React.Fragment key={turn.id}>
                    {turn.userMessage && (
                      <UserMessageItem message={turn.userMessage} skills={[]} showTimestamp={false} />
                    )}
                    {showAssistantBlock && (
                      <AssistantTurnBlock
                        isPostpaid={isPostpaid}
                        turn={turn}
                        artifacts={turnArtifacts}
                        headerAgent={headerAgent}
                        mapDisplayText={formatAssistantDisplayText}
                        localServiceDirectory={sessionCwd}
                        onOpenArtifactPreview={handleOpenArtifactPreview}
                        showTypingIndicator={false}
                        showCopyButtons={true}
                        showTimestamp={false}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
    </LocalFileRescueProvider>
  );

  if (typeof document === 'undefined') {
    return modal;
  }

  return createPortal(modal, document.body);
};

export default RunSessionModal;
