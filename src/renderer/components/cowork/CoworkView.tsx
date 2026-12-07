import { ArrowPathIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import type { CoworkBrowserAnnotationMessageBatch } from '@shared/cowork/browserAnnotations';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { buildGoalSettingMessageMetadata } from '../../../common/goalCommandDisplay';
import { buildSessionTitleFromInput } from '../../../common/sessionTitle';
import { DIRECT_REPLAY_PROMPT_MARKER } from '../../../shared/cowork/constants';
import {
  buildCoworkImageAttachmentPreviews,
  getCoworkImageAttachmentDiagnostics,
} from '../../../shared/cowork/imageAttachments';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import type { CoworkSkillPlacement } from '../../../shared/cowork/skillPlacement';
import { SkinAssetSlot } from '../../../shared/skin/constants';
import { useSkinAsset } from '../../providers/SkinProvider';
import { agentService } from '../../services/agent';
import { coworkService } from '../../services/cowork';
import { isDirectoryMissing, isInsideInstallDirectory } from '../../utils/path';
import {
  buildCoworkCapabilitySelection,
  resolveCoworkRuntimeSkillFilter,
  shouldAllowAutomaticSkillRouting,
} from '../../services/coworkCapabilitySelection';
import { i18nService } from '../../services/i18n';
import {
  forgetSessionModelMode,
  HOME_CONTEXT_KEY,
  isManualModelSelectionForSession,
  migrateSessionModelMode,
  readSessionManualModel,
  readSessionModelMode,
  rememberSessionManualModel,
  resolveHomeContextManualMode,
  writeSessionModelMode,
} from '../../services/modelModePreference';
import { quickActionService } from '../../services/quickAction';
import { buildMarketEncryptedMeta, skillService } from '../../services/skill';
import { RootState, store } from '../../store';
import {
  selectCoworkConfig,
  selectCurrentSession,
  selectIsStreaming,
  selectSessionNavigationTargetId,
} from '../../store/selectors/coworkSelectors';
import { addMessage, deleteSession as deleteSessionAction, setCurrentSession, setDraftCollaborationMode, setDraftHomeWorkingDirectory, setDraftKitIds, setDraftSkillIds, setStreaming, updateMessageContent, updateSessionGoal, updateSessionStatus } from '../../store/slices/coworkSlice';
import { clearActiveKits } from '../../store/slices/kitSlice';
import type { Model } from '../../store/slices/modelSlice';
import { clearSelection,selectAction, setActions } from '../../store/slices/quickActionSlice';
import { normalizePersistedSkillKey, setActiveSkillIds, setSkills } from '../../store/slices/skillSlice';
import {
  CoworkCollaborationMode,
  type CoworkCollaborationMode as CoworkCollaborationModeType,
  type CoworkImageAttachment,
  type CoworkSession,
  type OpenClawEngineStatus,
} from '../../types/cowork';
import type { MediaAttachmentRef } from '../../types/mediaGeneration';
import { isAgentImageAvatar } from '../../utils/agentAvatar';
import { getAgentDisplayName } from '../../utils/agentDisplay';
import { applyOptimisticGoalCommand } from '../../utils/goalCommand';
import { toOpenClawModelRef } from '../../utils/openclawModelRef';
import AgentAvatarIcon from '../agent/AgentAvatarIcon';
import RecoverableAgentImageAvatar from '../agent/RecoverableAgentImageAvatar';
import { isScheduledTaskSession } from '../agentSidebar/scheduledTaskSession';
import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
import { PromptPanel, QuickActionBar } from '../quick-actions';
import type { SettingsOpenOptions } from '../Settings';
import SkinAmbientEffects from '../skin/SkinAmbientEffects';
import SkinBackdrop, { SkinBackdropVariant } from '../skin/SkinBackdrop';
// 2026-11-04：StartupCredit 活动入口（startupCreditCampaignBridge）已随活动体系
// 整体删除，顶栏「用户回馈活动」按钮不再渲染。
import {
  buildHomeModelContext,
  isModelRefResolvable,
  useAgentSelectedModel,
} from './agentModelSelection';
import { CoworkUiEvent } from './constants';
import CoworkPromptInput, { type CoworkPromptInputRef } from './CoworkPromptInput';
import CoworkSessionDetail from './CoworkSessionDetail';
import { createDirectTypewriter } from './directTypewriter';
import EnginePreparingPanel from './EnginePreparingPanel';
import { buildCoworkSystemPrompt } from './skillSystemPrompt';
import { useHomePromptLayout } from './useHomePromptLayout';
import WorkdirRestoreModal from './WorkdirRestoreModal';

/**
 * 过滤掉指向已下架模型的陈旧引用：可用则原样返回，失效则返回空串。
 * 上游下架模型后，会话/agent 里残留的旧引用会让主进程前置校验把整轮拒成
 * "平台模型信息暂不可用"，用户重试多少次都无效（0921 实测），所以发送前统一
 * 在这里过滤，交给主进程回落到 agent 默认模型。
 */
function resolveUsableModelRef(
  modelRef: string,
  availableModels: Model[],
): string {
  const trimmed = modelRef?.trim() ?? '';
  if (!trimmed) return '';
  return isModelRefResolvable(trimmed, availableModels) ? trimmed : '';
}

const BRAND_SKILLS_CONFIG = [
  { id: 'frontend-design', legacyIds: [] as string[] },
  { id: '88char-search', legacyIds: ['enterprise-research-88'] },
];

export const getMissingBrandSkillIds = (
  installedSkillKeys: readonly string[],
  downloadingSkillIds: ReadonlySet<string> = new Set(),
): string[] => {
  const canonicalInstalledKeys = new Set(installedSkillKeys.map(normalizePersistedSkillKey));
  return BRAND_SKILLS_CONFIG
    .filter(skillConfig => {
      const canonicalId = normalizePersistedSkillKey(skillConfig.id);
      const isInstalled = canonicalInstalledKeys.has(canonicalId);
      const isLegacyInstalled = skillConfig.legacyIds.some(legacyId =>
        canonicalInstalledKeys.has(normalizePersistedSkillKey(legacyId))
      );
      return !isInstalled && !isLegacyInstalled && !downloadingSkillIds.has(skillConfig.id);
    })
    .map(skillConfig => skillConfig.id);
};

/**
 * 直连 → 引擎交接的最长等待。引擎冷启动实测 20-25s，留一倍余量；超时后
 * 把等待指示器关掉并提示引擎未就绪，避免用户对着一个永远转的圆点干等。
 */
const DIRECT_HANDOFF_TIMEOUT_MS = 60_000;

/**
 * 引擎就绪后等待面板的补满留驻时长：够进度条从当前值走到 100% 让人看见"走完了"，
 * 又不至于拖住进入对话的观感。
 */
const ENGINE_PREPARING_HOLD_MS = 600;

const logCoworkViewModel = (message: string): void => {
  console.debug(`[CoworkView] ${message}`);
  window.electron?.log?.fromRenderer?.('debug', 'CoworkView', message);
};

/**
 * 会话归属的 agent 必须是真实存在的数字员工。数字员工被删掉之后，renderer 的记忆里
 * 可能还留着它的 id，用它建出来的会话引擎打不通模型 —— 2026-09-21 线上那句
 * `Session patch failed unexpectedly. Retry the request.` 就是这么来的
 * （真实异常：published model catalog owner did not identify one configured agent）。
 * 查不到就回落 main；knownAgentIds 为空时不判定 —— 那是列表还没加载出来的中间态。
 */
const getSessionAgentId = (
  agentId: string | null | undefined,
  knownAgentIds?: ReadonlySet<string>,
): string => {
  const trimmed = agentId?.trim();
  if (!trimmed || trimmed === 'main') return 'main';
  if (!knownAgentIds || knownAgentIds.size === 0) return trimmed;
  return knownAgentIds.has(trimmed) ? trimmed : 'main';
};

export interface CoworkViewProps {
  onRequestAppSettings?: (options?: SettingsOpenOptions) => void;
  onRequireLogin?: () => void;
  onShowSkills?: () => void;
  onShowKits?: () => void;
  isLoginRequired?: boolean;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  updateBadge?: React.ReactNode;
  /** 顶部栏右侧的 Harness 胶囊徽标（主页同排展示） */
}

const CoworkView: React.FC<CoworkViewProps> = ({
  onRequestAppSettings,
  onRequireLogin,
  onShowSkills,
  onShowKits,
  isLoginRequired = false,
  isSidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  updateBadge,
}) => {
  const dispatch = useDispatch();
    const isWindows = window.electron?.platform === 'win32';
  const [openClawStatus, setOpenClawStatus] = useState<OpenClawEngineStatus | null>(null);
  const [isRestartingGateway, setIsRestartingGateway] = useState(false);
  // Track if we're starting/continuing a session to prevent duplicate submissions
  const isStartingRef = useRef(false);
  const isContinuingRef = useRef(false);
  // Track pending start request so stop can cancel delayed startup.
  const pendingStartRef = useRef<{
    requestId: number;
    cancelled: boolean;
    cancellationAction: 'stop' | 'delete' | null;
  } | null>(null);
  const startRequestIdRef = useRef(0);
  // Active direct-channel stream (engine not ready yet). Holds the temp
  // session id, the rendered assistant message id and the event cleanup so a
  // finalize (done/error/user-stop/unmount) always releases the channel once.
  const directActiveRef = useRef<{
    sessionId: string;
    msgId: string;
    cleanup: () => void;
    processed: boolean;
  } | null>(null);
  // Completed direct exchange waiting to be promoted into a real engine
  // session on the next message (engine is ready by then).
  const directPendingRef = useRef<{
    tempSessionId: string;
    title: string;
    cwd: string;
    agentId: string;
    systemPrompt: string;
    text: Array<{ role: 'user' | 'assistant'; content: string }>;
    // Complexity classification from the direct-channel classifier (Step 1
    // signal-only); per-session by construction — it lives inside this ref
    // entry, never a module global.
    classification?: { category: string; complexity: string } | null;
  } | null>(null);
  // Ref for CoworkPromptInput
  const promptInputRef = useRef<CoworkPromptInputRef>(null);
  const homePromptLayoutRef = useHomePromptLayout();
  const [brandSkillsDownloading, setBrandSkillsDownloading] = useState<Set<string>>(new Set());
  const autoDownloadInitialized = useRef(false);

  const currentSession = useSelector(selectCurrentSession);
  const sessionNavigationTargetId = useSelector(selectSessionNavigationTargetId);
  const isStreaming = useSelector(selectIsStreaming);
  const currentSessionIdRef = useRef<string | null>(currentSession?.id ?? null);
  const config = useSelector(selectCoworkConfig);

  // ===== 工作目录丢失恢复（2026-11-19）=====
  // 本地文件夹被改名/移动/删除后，历史会话 cwd 变成死路径。校验**纯异步、不碰发送
  // 链路**：会话激活/状态回落时后台查一次，用户发消息时也顺手 fire-and-forget 查
  // （不 await、不拦截，这轮消息照发——主进程 resolveTaskWorkingDirectory 仍有静默
  // 回退兜底）。查到目录没了才弹恢复窗（选新目录 / 直接落默认目录）。
  // 「目录已确认丢失」台账的一条：当时丢失的 cwd + 弹窗「使用默认目录」要落的目录。
  interface MissingWorkdirEntry {
    missingCwd: string;
    defaultDirectory: string;
    agentId: string;
  }
  type WorkdirRestoreTarget = MissingWorkdirEntry & { sessionId: string };
  // 校验「新发现」的丢失。⚠️ 它不是「当前弹窗」的唯一来源 —— 当前弹窗见下面的
  // activeWorkdirRestore（渲染期由台账 + 这个 state 派生）。
  const [pendingWorkdirRestore, setPendingWorkdirRestore] = useState<WorkdirRestoreTarget | null>(null);
  const workdirRestoreRef = useRef(false);
  // 「已恢复」台账（session → 用户恢复完成时落库的 cwd）：只防「恢复落库后
  // reducer 里 cwd 未跟上的窗口期」——那段窗口里 activate/send 两条触发腿拿到的
  // 还是旧死路径，会再弹一次。⚠️ 只在 applyRestoredWorkdir 写入；「目录存在」
  // 不记（2026-11-19 第五只 bug：存在也记账 → 之后才删的目录被当成已恢复吞掉，
  // 弹窗永远不出现）。目录再次真实丢失时 cwd 对不上台账，弹窗照常恢复。
  const resolvedWorkdirsRef = useRef<Map<string, string>>(new Map());
  // 「目录已确认丢失」台账（session → 当时丢失的 cwd），2026-11-28。
  //
  // 为什么需要它：校验是一次异步 IPC，弹窗只能等结果回来才出 —— 于是每切到一个目录
  // 被删的会话，都是「会话区先裸露一帧 → 再被弹窗盖住」；切走时弹窗收掉、内容露出，
  // 切回来又裸露再盖。两个这样的会话来回切就是连续闪（测试报的「页面闪一下」）。
  //
  // 记下「这个会话的这个 cwd 已经确认没了」，切回去时首帧就带弹窗，不再裸露。
  //
  // 失效：
  //  - 值是当时的 cwd。会话 cwd 一变（用户恢复过 / 会话内改过目录）就对不上，自动失效。
  //  - 用户完成恢复时在这里删掉（见 applyRestoredWorkdir）。
  //  - 目录被删后又建回来：台账会让弹窗照常先出，activate 腿重新校验发现 exists=true
  //    时把台账清掉并收窗（见 verifySessionWorkingDirectory），不会一直卡着。
  // ⚠️ 只在「确认丢失」时写。和上面 resolvedWorkdirsRef 一样，「存在」不记。
  const missingWorkdirsRef = useRef<Map<string, MissingWorkdirEntry>>(new Map());
  // 台账是 ref，改它本身不会让组件重画 —— 而弹窗是渲染期由台账派生的。所以每次改
  // 台账都要把这个版本号 +1 来触发重渲染。⚠️ 一律通过下面的 markMissingWorkdir /
  // clearMissingWorkdir 改台账，别直接碰 missingWorkdirsRef（漏一次就是「台账改了
  // 弹窗没变」）。
  const [missingWorkdirsVersion, setMissingWorkdirsVersion] = useState(0);
  const markMissingWorkdir = useCallback((sessionId: string, entry: MissingWorkdirEntry): void => {
    missingWorkdirsRef.current.set(sessionId, entry);
    setMissingWorkdirsVersion((version) => version + 1);
  }, []);
  const clearMissingWorkdir = useCallback((sessionId: string): boolean => {
    const cleared = missingWorkdirsRef.current.delete(sessionId);
    if (cleared) setMissingWorkdirsVersion((version) => version + 1);
    return cleared;
  }, []);
  // 正在开系统选择器挑恢复目录的会话。期间校验腿不许把该会话写回「已丢失」台账，
  // 否则弹窗会在系统选择器还开着时被派生出来，变成双层弹窗。
  const choosingFolderForSessionRef = useRef<string | null>(null);
  const showWorkdirToast = useCallback((messageKey: string) => {
    window.dispatchEvent(
      new CustomEvent('app:showToast', { detail: i18nService.t(messageKey) }),
    );
  }, []);

  const verifySessionWorkingDirectory = useCallback(async (
    sessionId: string,
    sessionAgentId?: string,
    sessionCwd?: string,
    trigger?: string,
  ) => {
    const verify = window.electron?.cowork?.verifyWorkingDirectory;
    if (!verify) {
      // 旧 main 进程没有这个 IPC（Electron 主进程不热更）：明说，别静默吞。
      console.warn('[CoworkView] verifyWorkingDirectory bridge is unavailable (old main process?).');
      return;
    }
    console.log(
      `[WorkdirVerify] trigger=${trigger ?? 'unknown'} session=${sessionId} sessionCwd=${sessionCwd ?? ''} resolvedLedger=${resolvedWorkdirsRef.current.get(sessionId) ?? '<none>'}`,
    );
    try {
      const result = await verify(sessionId);
      if (!result?.success) {
        console.warn('[WorkdirVerify] verify IPC failed:', result);
        return;
      }
      const currentCwd = sessionCwd?.trim() || result.cwd || '';
      console.log(
        `[WorkdirVerify] result session=${sessionId} exists=${result.exists} dbCwd=${result.cwd} currentCwd=${currentCwd}`,
      );
      if (result.exists !== false) {
        // 目录在：什么都不用记。⚠️ 不能把「存在」写进 resolvedWorkdirsRef 台账
        // （2026-11-19 实测第五只 bug）：台账本是防「恢复落库后 redux 未跟上」的
        // 窗口期，但「存在也记账」会让**之后才删除**的目录被当成「已恢复过」吞掉
        // ——用户删了 D:\test 再发消息，弹窗永远不出现。台账只在用户完成恢复时写。
        //
        // 目录回来了（被删后又建回来，或别处已恢复）：清掉「已丢失」台账并收掉
        // 因它而首帧带出的弹窗，别让弹窗卡在一个其实能用的目录上。
        if (clearMissingWorkdir(sessionId)) {
          console.log(`[WorkdirVerify] directory is back; clearing the missing ledger. session=${sessionId} cwd=${result.cwd}`);
        }
        return;
      }
      // 已按这个死路径恢复过（等 reducer 跟上的窗口期）：别再弹。
      if (resolvedWorkdirsRef.current.get(sessionId) === currentCwd) {
        console.log(`[WorkdirVerify] suppressed (already resolved for this cwd): ${currentCwd}`);
        return;
      }
      // 切回会话的竞态（2026-11-19 实测第六只 bug：切走再切回又弹一次，明明恢复
      // 已落库）：activate effect 抢在 loadSession 完成前用 redux 里残留的旧
      // currentSession 触发校验——触发时快照的 sessionCwd 是死路径，但库里
      // （verify 的 dbCwd，即触发那一刻主进程读到的最新值）可能已是恢复后的新目录。
      // 触发快照过时 ≠ 目录真丢：以库值为准复核——dbCwd 与「已恢复台账」一致
      // （用户恢复完成落过库）就不弹。
      if (result.cwd && resolvedWorkdirsRef.current.get(sessionId) === result.cwd) {
        console.log(`[WorkdirVerify] suppressed (dbCwd already restored): ${result.cwd}`);
        return;
      }
      const missingCwd = result.cwd || currentCwd;
      // 已经记在「已丢失」台账里：弹窗由台账在渲染期带出，这里不用再动 state
      // （也吸收了打开会话的 activate 查与发消息的 send 查并发各弹一次的情况）。
      if (missingWorkdirsRef.current.get(sessionId)?.missingCwd === missingCwd) {
        console.log(`[WorkdirVerify] already known missing; modal is derived from the ledger. dbCwd=${missingCwd}`);
        return;
      }
      // 用户正在给这个会话挑恢复目录（系统选择器开着）：此时目录当然还是丢的，
      // 但不能写回台账 —— 否则弹窗会在选择器还开着时被派生出来，变成双层弹窗。
      if (choosingFolderForSessionRef.current === sessionId) {
        console.log(`[WorkdirVerify] suppressed (user is choosing a restore folder). session=${sessionId}`);
        return;
      }
      console.warn(`[WorkdirVerify] MISSING → showing restore modal. dbCwd=${missingCwd}`);
      // 记入「已丢失」台账：下次切回这个会话时首帧就带弹窗，不再裸露一帧。
      const entry: MissingWorkdirEntry = {
        missingCwd,
        defaultDirectory: result.defaultDirectory || '',
        agentId: sessionAgentId?.trim() || 'main',
      };
      markMissingWorkdir(sessionId, entry);
      // 首次发现时 redux 可能还没把 currentSession 换成这个会话（activate 腿抢在
      // loadSession 之前）：state 记一份，等 currentSession 到位后由派生逻辑接上。
      setPendingWorkdirRestore({ ...entry, sessionId });
    } catch (error) {
      // 校验腿失败不阻断任何东西。
      console.warn('[CoworkView] working directory verify failed:', error);
    }
  }, [clearMissingWorkdir, markMissingWorkdir]);

  // 会话激活 / cwd 变化 / 在飞轮跑完回落时后台查一次（异步，与对话无关）。
  useEffect(() => {
    const sessionId = currentSession?.id;
    const cwd = currentSession?.cwd?.trim() || '';
    if (!sessionId || !cwd) return;
    if (currentSession?.status === 'running') return;
    void verifySessionWorkingDirectory(sessionId, currentSession?.agentId, cwd, 'session-activate');
  }, [currentSession?.id, currentSession?.cwd, currentSession?.status, currentSession?.agentId, verifySessionWorkingDirectory]);

  // 恢复弹窗「现在该不该弹、弹谁」——渲染期派生，不靠 effect 逐帧搬 state。
  //
  // 2026-11-28 之前是：切走时 effect 把 workdirRestore 清空 → 等校验 IPC 回来 →
  // 再 setWorkdirRestore。中间那一帧会话区裸露，于是两个目录被删的会话来回切就是
  // 连续闪（测试报的「页面闪一下」）。
  //
  // 现在：目标会话在「已丢失」台账里、且 redux 里的 cwd 正是当时丢失的那个 ⇒ 首帧
  // 就带弹窗。校验照常在后台跑（目录回来了会清台账，见 verifySessionWorkingDirectory）。
  // 台账里没有的（第一次进这个会话 / 已恢复过）才需要等校验结果，用 state 顶上。
  const currentSessionCwd = currentSession?.cwd?.trim() || '';
  const currentSessionId = currentSession?.id;
  // 台账是 ref，这里是渲染期读它。版本号唯一的作用就是让本次渲染「订阅」台账的
  // 变化：markMissingWorkdir / clearMissingWorkdir 每次改台账都会把它 +1。
  // ⚠️ 别因为这行「没用到」就删掉 —— 删了之后台账变了组件不重画，弹窗会卡住不消失。
  void missingWorkdirsVersion;
  const knownMissing = currentSessionId
    ? missingWorkdirsRef.current.get(currentSessionId)
    : undefined;
  const activeWorkdirRestore = ((): WorkdirRestoreTarget | null => {
    // ① 台账命中：这个会话的这个 cwd 已确认丢失 → 首帧就弹。
    // 「使用默认目录」用台账里记下的那个值（校验结果带回来的，与主进程回退同源），
    // 不能取 state 里的 —— 命中台账时 state 可能属于别的会话或为空，拿到空串会让
    // 按钮点了没反应。
    if (currentSessionId && knownMissing && knownMissing.missingCwd === currentSessionCwd) {
      return { ...knownMissing, sessionId: currentSessionId };
    }
    // ② 台账没命中：只在 state 恰好属于当前会话时才弹（校验新发现的丢失）。
    if (pendingWorkdirRestore && pendingWorkdirRestore.sessionId === currentSessionId) {
      return pendingWorkdirRestore;
    }
    return null;
  })();

  /**
   * 把恢复后的目录落到库里并收尾（用户在弹窗里二选一之后）。
   * ⚠️ restore 目标由调用方显式传入，不能在函数体里重读 state / 台账：
   * handleRestoreChooseFolder 开系统选择器前会把这条移出「已丢失」台账
   * （否则弹窗会与系统选择器叠成双层），选择器返回后台账里已经没有恢复目标 ——
   * 2026-11-19 实测第七只 bug 就是这么来的：读不到目标直接 return，「选择文件夹」
   * 选完目录根本没落库，切回来又弹。
   */
  const applyRestoredWorkdir = useCallback(
    (restore: { sessionId: string; agentId: string }, dir: string) => {
      // 先清「已丢失」台账：弹窗是渲染期由台账派生的，台账一清弹窗立即消失。
      // ⚠️ 必须删：恢复后 redux 里的 cwd 要过一会儿才更新，那段时间 cwd 还是旧的
      // 死路径、仍与台账对得上 —— 不删的话用户点了按钮弹窗还挡在那儿。
      clearMissingWorkdir(restore.sessionId);
      // state 只清「就是这个会话的」那一份，不动别的会话的。
      setPendingWorkdirRestore((pending) => (
        pending && pending.sessionId === restore.sessionId ? null : pending
      ));
      if (!dir.trim()) {
        // 目录拿不到也要能把弹窗收掉（上面已清台账），否则弹窗永远关不掉。
        // 但这不等于恢复成功：会话 cwd 仍是死路径，下次激活会重新校验并再弹。
        console.warn('[CoworkView] restore resolved without a directory; dismissed without persisting.', {
          sessionId: restore.sessionId,
        });
        return;
      }
      const normalizedDir = dir.trim();
      void coworkService.updateSessionCwd(restore.sessionId, normalizedDir);
      if (restore.agentId !== 'main') {
        void agentService.updateAgent(restore.agentId, { workingDirectory: normalizedDir });
      }
      // 记入已解决台账：reducer 里 cwd 跟上来之前的窗口期，两条触发腿
      // 拿到的还是旧死路径，别再弹第二次。
      resolvedWorkdirsRef.current.set(restore.sessionId, normalizedDir);
      console.log(
        `[CoworkView] restored working directory for session ${restore.sessionId}: ${normalizedDir}`,
      );
      showWorkdirToast('coworkWorkdirRestoreApplied');
    },
    [clearMissingWorkdir, showWorkdirToast],
  );

  // 临时把某会话移出「已丢失」台账（并清掉它的 state），让弹窗消失。
  // 弹窗可能来自台账（再次进入）也可能来自 state（首次发现），两边都清才能保证消失。
  const suspendWorkdirRestore = useCallback((sessionId: string): void => {
    clearMissingWorkdir(sessionId);
    setPendingWorkdirRestore((pending) => (
      pending && pending.sessionId === sessionId ? null : pending
    ));
  }, [clearMissingWorkdir]);

  const handleRestoreChooseFolder = useCallback(async () => {
    const restore = activeWorkdirRestore;
    if (!restore) return;
    // restore 目标已捕获到局部变量，后续落库不依赖 state / 台账。
    // 先关弹窗再开系统选择器，避免双层弹窗：弹窗是渲染期由台账派生的，所以要把
    // 台账里这条**移出**（光清 state 没用）。
    suspendWorkdirRestore(restore.sessionId);
    choosingFolderForSessionRef.current = restore.sessionId;
    let pickedPath: string | null = null;
    try {
      const result = await window.electron?.dialog?.selectDirectory?.();
      if (result?.success && result.path) pickedPath = result.path;
    } catch (error) {
      console.error('[CoworkView] failed to select a restore folder:', error);
    }
    choosingFolderForSessionRef.current = null;
    // 选了不被允许的目录：把台账放回去，弹窗重新出现让用户重选。
    // ⚠️ 用 restore（弹窗当时代表的那条）还原，不能依赖「移出前的返回值」：首次发现
    // 丢失时弹窗是从 state 来的、台账里本来就没有东西，
    // 照那个还原等于弹窗消失、也不落库，用户既没恢复成功也看不到弹窗。
    // 走 markMissingWorkdir 写台账：它会触发重渲染，之后切回这个会话也是首帧带弹窗。
    const resumeWorkdirRestore = (): void => {
      const { sessionId, ...entry } = restore;
      markMissingWorkdir(sessionId, entry);
    };
    if (pickedPath) {
      // 选目录护栏（口径同 FolderSelectorPopover）：磁盘根目录 / 安装目录内不接受。
      const isDriveRoot = window.electron?.platform === 'win32'
        && /^[a-zA-Z]:[/\\]?$/.test(pickedPath.trim());
      if (isDriveRoot) {
        showWorkdirToast('folderDriveRootNotAllowed');
        resumeWorkdirRestore();
        return;
      }
      try {
        const installDirectory = await window.electron?.appInfo?.getInstallDirectory?.();
        if (installDirectory && isInsideInstallDirectory(pickedPath, installDirectory)) {
          showWorkdirToast('folderInsideInstallDirNotAllowed');
          resumeWorkdirRestore();
          return;
        }
      } catch (error) {
        // 取不到安装目录时不阻断，保存链路的主进程闸门仍会兜底。
        console.error('[CoworkView] failed to resolve install directory:', error);
      }
      applyRestoredWorkdir(restore, pickedPath);
      return;
    }
    // 选择器取消/失败 = 「否」：直接落默认目录（与需求口径一致，不挂起等用户）。
    applyRestoredWorkdir(restore, restore.defaultDirectory);
  }, [activeWorkdirRestore, applyRestoredWorkdir, markMissingWorkdir, showWorkdirToast, suspendWorkdirRestore]);


  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const skills = useSelector((state: RootState) => state.skill.skills);
  const activeKitIds = useSelector((state: RootState) => state.kit.activeKitIds);
  const installedKits = useSelector((state: RootState) => state.kit.installedKits);
  const marketplaceKits = useSelector((state: RootState) => state.kit.marketplaceKits);
  const quickActions = useSelector((state: RootState) => state.quickAction.actions);
  const selectedActionId = useSelector((state: RootState) => state.quickAction.selectedActionId);
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  // 首页手选的工作目录（按 agentId 分别记）。
  // ⚠️ 必须放 redux：App 里各视图是条件渲染，切到定时任务等菜单时 CoworkView 整个
  // 卸载，组件状态会丢（2026-11-28 测试反馈：选了目录、没发消息、切菜单再新建对话，
  // 选的目录没了）。按 agentId 记，切 agent 不会把上一个 agent 的选择带过来。
  const homePickedFolder = useSelector(
    (state: RootState) => state.cowork.draftHomeWorkingDirectories[currentAgentId] ?? '',
  ) || null;
  const setHomePickedFolder = useCallback((dir: string | null) => {
    dispatch(setDraftHomeWorkingDirectory({ agentId: currentAgentId, workingDirectory: dir ?? '' }));
  }, [dispatch, currentAgentId]);
  const agents = useSelector((state: RootState) => state.agent.agents);
  const availableModels = useSelector((state: RootState) => state.model.availableModels);
  // 交给 getSessionAgentId 做归属校验：列表里的 agent 才算存在。
  const knownAgentIds = useMemo(() => new Set(agents.map((agent) => agent.id)), [agents]);
  const currentAgent = agents.find((agent) => agent.id === currentAgentId);
  const shouldPresentConversation = Boolean(currentSession || sessionNavigationTargetId);
  // 首页工作目录：
  //  - 主 agent（2026-11-28 用户拍板）：以上次工作目录为准 —— 主 agent 没有「设置默认
  //    目录」的入口，默认就是他上次用的那个（最近有动静的主 agent 对话的 cwd）。它还在
  //    就用它；已被删除则直接用默认 project 目录，不弹窗。
  //    值由主进程解析（resolveNewSessionWorkingDirectory），与 cowork:session:start 实际
  //    落库的 cwd 同源。下面那套 statFile 探测对主 agent 不参与（见那边的 early return）。
  //    它取代了 2026-11-19 的「主 agent 一律全局默认目录」口径。
  //  - 数字员工：agent 配的默认文件夹，空时同样兜底全局默认目录。
  // 本次选中由 homePickedFolder 即时覆盖，切 agent 时清空。
  const [mainAgentDefaultWorkingDirectory, setMainAgentDefaultWorkingDirectory] = useState('');
  const resolveMainAgentDefaultWorkingDirectory = useCallback(async () => {
    const resolve = window.electron?.cowork?.resolveNewSessionWorkingDirectory;
    if (!resolve) {
      // 缺桥必须明说，别静默吞（2026-11-28 踩过：这里原来静默 return，首页判定一直没跑
      // 却一行日志都没有，排查全靠猜）。与下面 verifyWorkingDirectory 同一纪律。
      console.warn('[CoworkView] resolveNewSessionWorkingDirectory bridge is unavailable (old main process / stale preload?).');
      return;
    }
    try {
      const result = await resolve();
      if (!result?.success) {
        console.warn('[CoworkView] resolving the main agent default working directory failed:', result?.error);
        return;
      }
      console.log(
        `[CoworkView] main agent default working directory resolved: ${result.workingDirectory} (fellBackToDefaultProject=${result.fellBackToDefaultProject === true})`,
      );
      setMainAgentDefaultWorkingDirectory(result.workingDirectory?.trim() || '');
    } catch (error) {
      console.warn('[CoworkView] failed to resolve the main agent default working directory:', error);
    }
  }, []);
  // 「上次工作目录」是会变的：在哪个对话里发消息，哪个对话的目录就成了下次的默认。
  // 所以不能只在挂载时查一次 —— 每次回到首页（发完消息点「新建对话」、从旧对话切回
  // 首页）都重新解析。
  //
  // 手选了目录时也解析：解析结果只写 mainAgentDefaultWorkingDirectory，不碰
  // homePickedFolder，冲不掉用户刚选的显示；但默认值要保持最新 —— 发完消息
  // homePickedFolder 被清掉后，首页显示的就是这个默认值。
  useEffect(() => {
    if (currentAgentId !== 'main' || shouldPresentConversation) return;
    void resolveMainAgentDefaultWorkingDirectory();
  }, [currentAgentId, shouldPresentConversation, resolveMainAgentDefaultWorkingDirectory]);

  // 手选目录的存在性判定（2026-11-28 测试反馈：「新建对话的时候就要判定」）。
  // homePickedFolder 不会被 onNewChat 清空（只有切 agent / 发完消息才清），所以
  // 「手选一个目录 → 把它删了 → 不发消息」时，首页会一直显示那个已删除的目录。
  // 目录没了就不展示它，改展示上面解析出的默认值。
  // 触发时机：手选变化时 + 窗口重新获得焦点时（用户常切到资源管理器删完再切回来，
  // 这时首页没离开过，只靠「回到首页」探不到）。
  const [homePickedFolderMissing, setHomePickedFolderMissing] = useState(false);
  useEffect(() => {
    if (currentAgentId !== 'main' || shouldPresentConversation || !homePickedFolder) {
      setHomePickedFolderMissing(false);
      return;
    }
    let cancelled = false;
    const picked = homePickedFolder;
    const probe = async (): Promise<void> => {
      try {
        const stat = await window.electron?.dialog?.statFile?.(picked);
        if (cancelled) return;
        // 只在主进程明确回了「路径不存在」时判死（见 isDirectoryMissing）；其它失败
        // （EPERM、桥异常）不判死，避免把用户刚选的目录无故吞掉。
        setHomePickedFolderMissing(isDirectoryMissing(stat));
      } catch {
        // 探测失败不改变展示。
      }
    };
    void probe();
    const onFocus = (): void => {
      void probe();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
    };
  }, [currentAgentId, shouldPresentConversation, homePickedFolder]);
  const currentAgentWorkingDirectory = (
    currentAgentId === 'main'
      ? (mainAgentDefaultWorkingDirectory || config.workingDirectory || '')
      : currentAgent?.workingDirectory?.trim()
  ) || config.workingDirectory || '';
  // 主 agent 手选的目录被删：不展示它，落到解析出的默认值（目录在则仍用它）。
  const effectiveHomePickedFolder = (
    currentAgentId === 'main' && homePickedFolderMissing
  ) ? null : homePickedFolder;
  const effectiveHomeWorkingDirectory = (effectiveHomePickedFolder ?? currentAgentWorkingDirectory) || '';

  // ===== agent 默认目录失活兜底（2026-11-19）=====
  // 数字员工的 working_directory 指向已删除/改名目录时，首页回显不再展示死路径。
  // 主 agent 已不读库值（上面方案 1 第二条），此兜底天然只覆盖数字员工。
  // 只读探测（statFile 桥），目录没了回显切到全局默认目录（cowork_config.workingDirectory
  // 或空串=渲染层不再展示死路径），agent 库里的旧值不动——用户下次正常选目录时
  // 自然覆盖。异步加载、不弹窗、不打扰任何流程。
  // ⚠️ 只探测「库里带的旧默认目录」：homePickedFolder 有值（用户本轮刚选）时跳过——
  // 刚选中的是用户意图，探测判死会把用户的选择当场弹回默认目录（2026-11-19 实测：
  // 选了磁盘上还没有的 D:\test，updateAgent 写回后 effect 探测不存在 → 回显被吞）。
  // 发送链路另有 resolveTaskWorkingDirectory 静默回退，不会发死路径。
  const [agentDefaultDirUsable, setAgentDefaultDirUsable] = useState(true);
  // 判死过的目录记账：updateAgent 落库后 redux 会立即带上新目录，effect 会对它
  // 再探测一次——若选择器刚建的目录 mkdir 有竞态（或 statFile 短暂失败），刚选的
  // 目录会被误判失活。一旦某个目录被判「死」，就不再对同一目录反复改判。
  const probedDeadDirsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    // 用户本轮刚手选的目录不探测：它优先于库值，探测它等于否定用户的选择。
    if (homePickedFolder) {
      setAgentDefaultDirUsable(true);
      return;
    }
    // 主 agent 不走这套探测：它的目录已由主进程做过存在性判定（见上面
    // mainAgentDefaultWorkingDirectory）。这里再判一次，判死后的回落值
    // config.workingDirectory 恰恰就是那个已不存在的目录，等于把判定结果又改回去。
    if (currentAgentId === 'main') {
      setAgentDefaultDirUsable(true);
      return;
    }
    const dirToProbe = currentAgentWorkingDirectory;
    if (!dirToProbe) {
      setAgentDefaultDirUsable(true);
      return;
    }
    if (probedDeadDirsRef.current.has(dirToProbe)) {
      // 已判死：保持失活态（回退全局默认目录），不再探测/改判。
      setAgentDefaultDirUsable(false);
      return;
    }
    void (async () => {
      try {
        const stat = await window.electron?.dialog?.statFile?.(dirToProbe);
        if (cancelled) return;
        setAgentDefaultDirUsable(Boolean(stat?.success && stat.isDirectory));
        if (stat?.success && !stat.isDirectory) {
          console.warn(`[CoworkView] agent default working directory is not a directory: ${dirToProbe}`);
          probedDeadDirsRef.current.add(dirToProbe);
        } else if (!stat?.success) {
          console.warn(`[CoworkView] agent default working directory is unreachable: ${dirToProbe}`);
          probedDeadDirsRef.current.add(dirToProbe);
        }
      } catch {
        if (!cancelled) setAgentDefaultDirUsable(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentAgentWorkingDirectory, currentAgentId, homePickedFolder]);
  const homeWorkingDirectoryForDisplay = agentDefaultDirUsable
    ? effectiveHomeWorkingDirectory
    // 死路径不展示：回退全局默认目录（可能为空串=显示「未选择文件夹」，
    // 比"回显一个不存在的 D:\test"更诚实）。只对数字员工生效——主 agent 在上面的
    // effect 里恒置可用，不会走到这一支。
    : (config.workingDirectory || '');
  // 配置没进 redux 时补取（详见 coworkService.ensureConfigLoaded）。init 里那次补取
  // 如果赶在主进程启动繁忙期也会落空，所以每次回到首页再试一次：配置已在则不发 IPC，
  // 进行中的请求自动合并。
  useEffect(() => {
    if (shouldPresentConversation || homeWorkingDirectoryForDisplay) return;
    void coworkService.ensureConfigLoaded();
  }, [shouldPresentConversation, homeWorkingDirectoryForDisplay]);
  const currentAgentSelectedModel = useAgentSelectedModel(currentAgentId, currentAgent?.model ?? '');
  const homeEmblemUrl = useSkinAsset(SkinAssetSlot.HomeEmblem);
  const [failedHomeEmblemUrl, setFailedHomeEmblemUrl] = useState<string | null>(null);
  const shouldUseHomeEmblem = currentAgentId === 'main'
    && Boolean(homeEmblemUrl && failedHomeEmblemUrl !== homeEmblemUrl);
  const mediaSelection = useSelector((state: RootState) => {
    const key = currentSession?.id || '__home__';
    return state.cowork.mediaSelection[key];
  });

  const buildCapabilitySelection = useCallback((skillIds: string[], kitIds: string[]) => {
    return buildCoworkCapabilitySelection(
      skillIds,
      kitIds,
      skills,
      installedKits,
      marketplaceKits,
    );
  }, [installedKits, marketplaceKits, skills]);

  const resolveEngineStatusText = (status: OpenClawEngineStatus): string => {
    switch (status.phase) {
      case 'not_installed':
        return i18nService.t('coworkOpenClawNotInstalledNotice');
      case 'installing':
        return i18nService.t('coworkOpenClawInstalling');
      case 'ready':
        return i18nService.t('coworkOpenClawReadyNotice');
      case 'starting':
        return i18nService.t('coworkOpenClawStarting');
      case 'error':
        return i18nService.t('coworkOpenClawError');
      case 'running':
      default:
        return i18nService.t('coworkOpenClawRunning');
    }
  };

  const isOpenClawReadyForSession = (status: OpenClawEngineStatus | null): boolean => {
    if (!status) return false;
    return status.phase === 'running' || status.phase === 'ready';
  };

  const handleRestartGateway = async () => {
    if (isRestartingGateway) return;
    setIsRestartingGateway(true);
    try {
      await coworkService.restartOpenClawGateway();
    } catch (error) {
      console.error('[CoworkView] Failed to restart gateway:', error);
    } finally {
      setIsRestartingGateway(false);
    }
  };

  const autoDownloadBrandSkills = useCallback(async () => {
    if (autoDownloadInitialized.current) {
      return;
    }
    autoDownloadInitialized.current = true;

    try {
      const installedSkills = await window.electron.skills.list();
      const missingBrandSkillIds = new Set(getMissingBrandSkillIds(
        installedSkills.success && installedSkills.skills
          ? installedSkills.skills.map(skill => skill.skillKey)
          : [],
        brandSkillsDownloading,
      ));
      const skillsToDownload = BRAND_SKILLS_CONFIG.filter(skillConfig => (
        missingBrandSkillIds.has(skillConfig.id)
      ));

      if (skillsToDownload.length === 0) {
        return;
      }

      const { skills: marketSkills } = await skillService.fetchMarketplaceSkills();
      const uniqueMarketSkills = new Map<string, any>();
      for (const skill of marketSkills) {
        if (!uniqueMarketSkills.has(skill.id)) {
          uniqueMarketSkills.set(skill.id, skill);
        }
      }

      for (const skillConfig of skillsToDownload) {
        const marketSkill = uniqueMarketSkills.get(skillConfig.id);
        if (!marketSkill?.url) {
          console.warn('[CoworkView] Brand skill not found in marketplace:', skillConfig.id);
          continue;
        }

        setBrandSkillsDownloading(prev => new Set(prev).add(skillConfig.id));
        // 第二个参数是市场条目 id：主进程据此写「市场 id → 落地 key」绑定，
        // 缺了它，包内 name 与市场 id 不一致的技能装完仍会显示「安装」（openpods 现场）。
        // 11-12：加密技能带市场元数据（installDir 是 AAD 契约输入）。
        skillService.downloadSkill(marketSkill.url, marketSkill.id, buildMarketEncryptedMeta(marketSkill))
          .then(async (downloadResult) => {
            if (downloadResult.success) {
              if (downloadResult.pendingInstallId) {
                await skillService.confirmInstall(downloadResult.pendingInstallId, 'install');
              }
            } else {
              console.error('[CoworkView] Brand skill download failed:', skillConfig.id, downloadResult.error);
            }
          })
          .catch((error) => {
            console.error('[CoworkView] Brand skill download errored:', skillConfig.id, error);
          })
          .finally(() => {
            setBrandSkillsDownloading(prev => {
              const next = new Set(prev);
              next.delete(skillConfig.id);
              return next;
            });
          });
      }
    } catch (error) {
      console.error('[CoworkView] Auto-download brand skills failed:', error);
    }
  }, [brandSkillsDownloading]);

  useEffect(() => {
    const init = async () => {
      await coworkService.init();
      // init 里的 loadConfig 只跑一次且带 12s 超时闸：启动那一刻主进程忙、没在窗口内
      // 回来时，配置不会进 redux，首页就一直显示「未选择文件夹」（2026-11-27 本机现场）。
      // 这里补取一次——配置已在则直接返回，不发 IPC。
      void coworkService.ensureConfigLoaded();
      // 这一次引擎状态读取原先直接 await、没有上限：主进程若一直不回，后面的品牌技能
      // 自动下载就永远排不上（旧版本还会连带把整个视图钉在"加载中"）。上面的
      // onOpenClawEngineStatus 订阅已经挂着，晚到的状态照样刷新，所以这里给一个上限，
      // 超时就当没读到，静默跳过。
      let engineStatusTimer: number | undefined;
      const initialEngineStatus = await Promise.race([
        coworkService.getOpenClawEngineStatus(),
        new Promise<null>((resolve) => {
          engineStatusTimer = window.setTimeout(() => resolve(null), 3_000);
        }),
      ]);
      if (engineStatusTimer !== undefined) {
        window.clearTimeout(engineStatusTimer);
      }
      if (initialEngineStatus) {
        setOpenClawStatus(initialEngineStatus);
      }
      // Load quick actions with localization
      try {
        quickActionService.initialize();
        const actions = await quickActionService.getLocalizedActions();
        dispatch(setActions(actions));
      } catch (error) {
        console.error('[CoworkView] initialization failed:', error);
        try {
          window.electron?.log?.fromRenderer?.(
            'error',
            'CoworkView',
            `initialization failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        } catch {
          // Diagnostic logging must not keep the view in a loading state.
        }
      } finally {
        // Individual service stages are best-effort and can recover via
        // their event listeners; nothing here gates rendering (the view is
        // interactive from the first frame — see the note above `return`).
        // Startup telemetry: conversation view is fully interactive. This
        // marks the point where the user can type & send while the engine
        // (phase=starting) continues warming up in the background.
        const phase = coworkService.getOpenClawEngineStatusSnapshot()?.phase ?? 'unknown';
        window.electron?.log?.fromRenderer?.(
          'info',
          'CoworkView',
          `cowork view data ready; engine phase=${phase} (engine startup runs in parallel, must not gate this view)`,
        );
      }
      // Intentionally no API-config check here: mounting this view (e.g. when
      // switching sidebar tabs) must never pop up the custom-model settings
      // page. Missing config is surfaced at send time instead.
      void autoDownloadBrandSkills();
    };
    init();

    const unsubscribeOpenClawStatus = coworkService.onOpenClawEngineStatus((status) => {
      setOpenClawStatus(status);
    });

    // Subscribe to language changes to reload quick actions
    const unsubscribe = quickActionService.subscribe(async () => {
      try {
        const actions = await quickActionService.getLocalizedActions();
        dispatch(setActions(actions));
      } catch (error) {
        console.error('Failed to reload quick actions:', error);
      }
    });

    return () => {
      unsubscribe();
      unsubscribeOpenClawStatus();
      const direct = directActiveRef.current;
      if (direct && !direct.processed) {
        direct.processed = true;
        direct.cleanup();
        void window.electron.cowork?.direct?.stop?.({ sessionId: direct.sessionId });
        directActiveRef.current = null;
      }
    };
  }, [autoDownloadBrandSkills, dispatch]);

  const directEligibleForSend = (p: {
    imageAttachments?: CoworkImageAttachment[];
    mediaReferences?: MediaAttachmentRef[];
    selectedTextSnippets?: CoworkSelectedTextSnippet[];
    browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
    directSkillCount: number;
    runtimeSkillCount: number;
    kitCount: number;
  }): boolean => {
    // 首次直连总开关（0915 领导评审）：引擎启动窗口期不再走模型直连。
    // 这条通道没有工具/技能/工作目录能力，任务程度判定又用的是业务模型而不是
    // 意图分类器，效果与引擎路径不一致 —— 领导要求第一次加载跟新建对话一样：
    // 排进引擎的队，慢就慢。走这条路径时消息会挂在 ensureOpenClawRunningForCowork
    // 上等引擎启动完成，期间界面显示"环境准备中"。默认关闭，对照实验见 preload。
    if (window.electron?.cowork?.directTier1Enabled !== true) return false;
    const hasRichPayload = Boolean(
      (p.imageAttachments && p.imageAttachments.length > 0)
      || (p.mediaReferences && p.mediaReferences.length > 0)
      || (p.selectedTextSnippets && p.selectedTextSnippets.length > 0)
      || (p.browserAnnotations && p.browserAnnotations.length > 0)
      || p.directSkillCount > 0
      || p.runtimeSkillCount > 0
      || p.kitCount > 0
      // Agent-configured skills (数字员工/预置员工 with a fixed skill set)
      // require the engine's native skill loading — the direct channel has
      // no skill orchestration, so such agents must never fall to it
      // (0914 领导评审#6: fixed-flow context injection goes through the engine).
      || (currentAgent?.skillIds?.length ?? 0) > 0,
    );
    if (hasRichPayload) return false;
    const phase = coworkService.getOpenClawEngineStatusSnapshot()?.phase ?? 'unknown';
    if (phase === 'running' || phase === 'ready') return false;
    return phase !== 'error';
  };

  const buildDirectReplayPrompt = (
    pending: NonNullable<typeof directPendingRef.current>,
    newPrompt: string,
  ): string => {
    const rows = pending.text.map(m => `${m.role === 'user' ? '用户' : '助手'}：${m.content}`).join('\n');
    return rows.trim()
      ? `${newPrompt}\n\n${DIRECT_REPLAY_PROMPT_MARKER}\n${rows}`
      : newPrompt;
  };

  /**
   * 用户当前是不是「手选模型」模式。直连通道每次都把它带给主进程：手选态的模型
   * 不许被档位分类升档换掉（2026-09-22 用户要求：没选 auto 就不要切换路由）。
   *
   * 按**会话**判定（services/modelModePreference.ts）：老实现读 app 级单键，
   * 2026-09-24 用户实测「新建任务里选 Auto，以前的对话也变成了 Auto」——同一枚
   * 键既管显示又管透传，拨一次就影响所有对话。
   *
   * ⚠️ 会话的 override 必须由**调用点**把它手里那个会话对象显式传进来，别在这里
   * 读组件的 currentSession：新建会话那条路是 `dispatch(setCurrentSession(tempSession))`
   * 之后**立刻**发直连轮的，闭包里捕获的还是上一次渲染的 currentSession（首页时是
   * null）—— 那样 override 恒为"未知"，判定又回落 app 级预设，"新建对话一律 auto"
   * 在直连轮上正好漏掉。两个调用点传的都是各自那条会话对象（tempSession /
   * currentSession），它们的 modelOverride 才是准确值。
   */
  const resolveManualModelSelection = (sessionId: string, sessionModelOverride?: string): boolean =>
    isManualModelSelectionForSession(sessionId, sessionModelOverride, buildHomeModelContext({
      // 没有 sessionId 时（新建对话上下文）判定要看当前数字员工配的模型，见
      // services/modelModePreference.ts 文件头 2026-10-26 之二四条口径。这里的两个
      // 调用点传的都是 temp / 真会话的 id，第三参用不上，但两个调用点必须同源，留着
      // 它免得将来有人把无会话的路径接进来又漏掉。
      agentId: currentAgentId,
      agentIsDefault: currentAgent?.isDefault,
      agentModel: currentAgent?.model ?? '',
      availableModels,
    }));

  /**
   * Tier-1 send: engine still booting and this is plain text, so stream the
   * model through the token proxy instead of queueing behind the engine boot.
   * Lands the reply in the temp session; a completed exchange is remembered in
   * directPendingRef and promoted into a real engine session on the next send.
   * Returns false when the direct channel is busy (caller falls back to the
   * engine-queued path).
   */
  const runDirectStart = async (
    tempSession: CoworkSession,
    opts: { prompt: string; systemPrompt?: string; modelOverride?: string; agentId?: string },
  ): Promise<boolean> => {
    const existing = directActiveRef.current;
    if (existing && !existing.processed) return false;
    const sessionId = tempSession.id;
    const msgId = `direct-${Date.now()}`;
    const startedAtMs = Date.now();
    let acc = '';
    let accThinking = '';
    let sawContent = false;
    let firstChunkMs: number | null = null;
    let finalized = false;
    let completionPending = false;
    // 直连的 SSE 到达粒度很粗（首轮常常整段一起到），直接 dispatch 会让用户看到
    // "一下子就蹦出来一整个"。这里只平滑 content 的显示节奏，思考块（reasoning）
    // 仍即时渲染 —— 长思考被拖成打字机会很难受。
    const typewriter = createDirectTypewriter((visible) => {
      dispatch(updateMessageContent({
        sessionId,
        messageId: msgId,
        content: visible,
        metadata: { isThinking: false, isStreaming: true, isDirect: true },
      }));
      if (completionPending && visible === acc) {
        finalize();
      }
    });

    const noteFirstToken = () => {
      if (firstChunkMs !== null) return;
      firstChunkMs = Date.now() - startedAtMs;
      console.log(`[CoworkDirect][firstResponse] first visible token at +${firstChunkMs}ms session=${sessionId} (${sawContent ? 'content' : 'reasoning'})`);
    };

    const cleanup = () => {
      unsubChunk();
      unsubState();
      unsubHandoff();
      typewriter.stop();
    };
    const finalize = (error?: string) => {
      if (finalized) return;
      finalized = true;
      cleanup();
      // 正常完成会等打字机自然追平；错误和外部清理仍需立即停止定时器。
      typewriter.flush();
      typewriter.stop();
      dispatch(setStreaming(false));
      if (directActiveRef.current?.sessionId === sessionId) {
        directActiveRef.current.processed = true;
        directActiveRef.current = null;
      }
      if (error) {
        dispatch(updateMessageContent({
          sessionId,
          messageId: msgId,
          content: acc || accThinking || error,
          metadata: { error, isError: true, isThinking: false, isStreaming: false },
        }));
        dispatch(updateSessionStatus({ sessionId, status: 'error' }));
        console.error(`[CoworkDirect] turn failed session=${sessionId} error=${error}`);
        return;
      }
      dispatch(updateMessageContent({
        sessionId,
        messageId: msgId,
        content: acc,
        metadata: { isThinking: false, isStreaming: false, isDirect: true },
      }));
      dispatch(updateSessionStatus({ sessionId, status: 'completed' }));
      const pending = directPendingRef.current;
      if (pending && pending.tempSessionId === sessionId) {
        pending.text.push({ role: 'assistant' as const, content: acc });
      }
      // 已落库的直连会话（非 temp- 前缀）要把这一轮回复也写进去，否则用户重启
      // 后点开会话是空的。temp- 会话没有库记录，跳过。
      if (!sessionId.startsWith('temp-') && acc.trim()) {
        void coworkService.appendDirectReply(sessionId, acc);
      }
    };

    const unsubChunk = window.electron.cowork.direct.onStreamChunk(({ sessionId: sid, delta, reasoning, done, error }) => {
      if (sid !== sessionId || finalized) return;
      if (typeof reasoning === 'string' && reasoning.length > 0 && !sawContent) {
        // Model thinking phase: render as a thinking block so the typewriter
        // starts immediately instead of a silent wait.
        accThinking += reasoning;
        noteFirstToken();
        dispatch(updateMessageContent({
          sessionId,
          messageId: msgId,
          content: accThinking,
          metadata: { isThinking: true, isStreaming: true, isDirect: true },
        }));
      }
      if (typeof delta === 'string' && delta.length > 0) {
        if (!sawContent) {
          sawContent = true;
          noteFirstToken();
        }
        acc += delta;
        // 交给打字机放出：到达粒度由上游决定，显示节奏由这里兜住。
        typewriter.push(acc);
      }
      if (done) {
        if (error) {
          finalize(error);
        } else {
          completionPending = true;
          if (typewriter.getVisibleText() === acc) {
            finalize();
          }
        }
      }
    });
    const unsubState = window.electron.cowork.direct.onStreamState(({ sessionId: sid }) => {
      if (sid === sessionId) console.debug('[CoworkDirect] state change', sid);
    });
    const unsubHandoff = window.electron.cowork.direct.onHandoffReady(({ sessionId: sid }) => {
      if (sid === sessionId) {
        console.log('[CoworkDirect] engine became ready mid-stream; direct turn finishes, engine takes over next message', sid);
      }
    });

    directActiveRef.current = { sessionId, msgId, cleanup, processed: false };
    const priorPending = directPendingRef.current;
    const isDirectContinue = Boolean(priorPending && priorPending.tempSessionId === sessionId);
    // Full prior exchange BEFORE this turn — the direct model turn needs it
    // for context (a bare "北京" answering the assistant's "which city?"
    // question is meaningless without the question).
    const conversationHistory = isDirectContinue
      ? priorPending!.text.map(m => ({ role: m.role, content: m.content }))
      : [];
    if (priorPending && priorPending.tempSessionId === sessionId) {
      // Continuing an in-progress direct conversation: reuse the transcript so
      // the future engine promotion replays the whole exchange.
      priorPending.text.push({ role: 'user', content: opts.prompt });
    } else {
      if (priorPending) {
        console.log(`[CoworkDirect] dropping pending handoff for ${priorPending.tempSessionId}; new direct session ${sessionId}`);
      }
      directPendingRef.current = {
        tempSessionId: sessionId,
        title: tempSession.title,
        cwd: tempSession.cwd || homeWorkingDirectoryForDisplay,
        agentId: opts.agentId || getSessionAgentId(currentAgentId, knownAgentIds),
        systemPrompt: opts.systemPrompt || '',
        text: [{ role: 'user', content: opts.prompt }],
      };
    }

    // The first turn's user bubble already lives in the temp session's
    // optimistic messages; CONTINUE turns had none — 2026-09-14 the user's
    // "北京" reply vanished entirely (eaten) while the assistant answered
    // around it. Echo every continue turn as a real user bubble.
    if (isDirectContinue) {
      dispatch(addMessage({
        sessionId,
        message: {
          id: `direct-user-${Date.now()}`,
          type: 'user',
          content: opts.prompt,
          timestamp: Date.now(),
        },
      }));
    }

    dispatch(addMessage({
      sessionId,
      message: {
        id: msgId,
        type: 'assistant',
        content: '',
        timestamp: Date.now(),
        metadata: { isDirect: true },
      },
    }));
    dispatch(setStreaming(true));

    console.log(`[CoworkDirect][firstResponse] direct send at +${startedAtMs}ms session=${sessionId}`);
    // Hand the classifier the last couple of user-side questions from this
    // pending direct transcript (assistant replies stripped — classifier
    // guidance from the routing research: they add noise, not signal).
    const historyUserMessages = (directPendingRef.current?.text ?? [])
      .filter((m) => m.role === 'user')
      .map((m) => m.content)
      .slice(-2);
    const result = await window.electron.cowork.direct.start({
      sessionId,
      prompt: opts.prompt,
      systemPrompt: opts.systemPrompt || undefined,
      modelOverride: opts.modelOverride || undefined,
      agentId: opts.agentId,
      historyUserMessages,
      conversationHistory,
      manualModelSelection: resolveManualModelSelection(sessionId, tempSession.modelOverride),
    });
    // Hard-gated turn (city-less weather ask): the fixed reply rides the IPC
    // result — no chunk stream, no race, no empty bubble.
    if (result.clarifyReply) {
      acc = result.clarifyReply;
      finalize(undefined);
      return true;
    }
    // City answer with the engine armed: NO ack bubble — the user's "北京" is
    // echoed as a user bubble and the engine takes over immediately. The
    // main process composes the handoff prompt (with the city); the renderer
    // only waits for engine readiness and fires it. An ack filler turn
    // ("好嘞，马上帮你查…稍等。") was removed 2026-09-14 night — it padded the
    // wait without doing anything.
    if (result.engineHandoff) {
      const handoffPrompt = result.handoffPrompt || '（继续）查询天气';
      // 交接窗口必须由 UI 承担等待感：finalize 先把 setStreaming(false) 打下去，
      // 而引擎可能还要好几秒才 listening（2026-09-14 实测空窗 10s，pollHandoff
      // 每 1s 才探一次）。此前这段等待没有任何指示器，用户看到的是"半天没反应
      // 然后突然出结果"（2026-09-15 反馈）。这里在 finalize 之后立刻把等待态
      // 重新点亮 —— 只亮指示器，不加任何填充文案（2026-09-14 夜删掉的 ack
      // 气泡就是反面教材：占位却不做事）。
      const handoffWaitStartedAtMs = Date.now();
      const pollHandoff = () => {
        const phase = coworkService.getOpenClawEngineStatusSnapshot()?.phase ?? 'unknown';
        if (phase === 'running' || phase === 'ready') {
          // 引擎接手：handleContinueSession 内部会把 streaming 态接管过去。
          void handleContinueSession(handoffPrompt, undefined, undefined, undefined, undefined, undefined, CoworkCollaborationMode.Default);
          return;
        }
        if (phase === 'error') {
          // 引擎起不来就到此为止 —— 以前这里是静默 return，指示器永远转下去。
          console.error('[CoworkDirect] handoff aborted: engine entered error phase', sessionId);
          dispatch(setStreaming(false));
          window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('coworkErrorEngineNotReady') }));
          return;
        }
        if (Date.now() - handoffWaitStartedAtMs > DIRECT_HANDOFF_TIMEOUT_MS) {
          console.error(
            `[CoworkDirect] handoff timed out after ${Date.now() - handoffWaitStartedAtMs}ms (phase=${phase})`,
            sessionId,
          );
          dispatch(setStreaming(false));
          window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('coworkErrorEngineNotReady') }));
          return;
        }
        window.setTimeout(pollHandoff, 1000);
      };
      window.setTimeout(pollHandoff, 500);
      if (!finalized) finalize(undefined);
      // finalize 之后调用，顺序不能反：finalize 里会 dispatch(setStreaming(false))。
      dispatch(setStreaming(true));
      return true;
    }
    if (result.classification) {
      const pending = directPendingRef.current;
      if (pending && pending.tempSessionId === sessionId) {
        pending.classification = result.classification;
      }
      console.log(
        `[CoworkDirect][firstResponse] classification session=${sessionId} ` +
        `${result.classification.category}/${result.classification.complexity}`,
      );
    }
    if (!result.ok && !finalized) {
      console.log(`[CoworkDirect][firstResponse] direct failed at +${Date.now() - startedAtMs}ms error=${result.error}`);
      finalize(result.error || 'direct_turn_failed');
      return true;
    }
    // main dispatches the model turn with void — this result only says
    // "accepted". Streamed deltas and the terminal done/error arrive on the
    // chunk stream and finalize from there. Finalizing here would tear down
    // the chunk subscription before the first token and swallow the whole
    // reply (2026-09-15: first direct turn after cold boot rendered an empty
    // bubble and the temp session never promoted).
    return true;
  };

  const handleStartSession = async (
    prompt: string,
    skillPrompt?: string,
    imageAttachments?: CoworkImageAttachment[],
    mediaReferences?: MediaAttachmentRef[],
    selectedTextSnippets?: CoworkSelectedTextSnippet[],
    browserAnnotations?: CoworkBrowserAnnotationMessageBatch[],
    collaborationMode: CoworkCollaborationModeType = CoworkCollaborationMode.Default,
    capabilitySelectionOverride?: { skillIds: string[]; kitIds: string[] },
    skillPlacements?: CoworkSkillPlacement[],
  ): Promise<boolean | void> => {
    console.log('[CoworkView] handleStartSession: imageAttachments diagnosis', {
      ...getCoworkImageAttachmentDiagnostics(imageAttachments),
      details: imageAttachments?.map(a => ({ name: a.name, mimeType: a.mimeType, base64Length: a.base64Data?.length ?? 0 })) ?? [],
    });
    if (isLoginRequired) {
      onRequireLogin?.();
      return false;
    }
    if (openClawStatus?.phase === 'error') {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('coworkErrorEngineNotReady') }));
      return false;
    }
    // Prevent duplicate submissions
    if (isStartingRef.current) return false;
    isStartingRef.current = true;
    const startAgentId = getSessionAgentId(currentAgentId, knownAgentIds);
    if (startAgentId !== 'main') {
      await agentService.markAgentAsUsed(startAgentId);
    }
    const requestId = ++startRequestIdRef.current;
    pendingStartRef.current = { requestId, cancelled: false, cancellationAction: null };
    const isPendingStartCancelled = () => {
      const pending = pendingStartRef.current;
      return !pending || pending.requestId !== requestId || pending.cancelled;
    };
    const getPendingCancellationAction = () => {
      const pending = pendingStartRef.current;
      if (!pending || pending.requestId !== requestId || !pending.cancelled) {
        return null;
      }
      return pending.cancellationAction;
    };

    try {
      try {
        const apiConfig = await coworkService.checkApiConfig();
        if (apiConfig && !apiConfig.hasConfig) {
          // 2026-10-26：这里原来弹「套餐模型 · 去购买」（未登录时「去登录」）。购买引导
          // 整条删掉 —— 那个弹窗的按钮跳的是网易门户定价页（c.youdao.com 的
          // nextclaw-portal），我们没有对应站点，充值也只有左下角一个出口
          // （见 services/recharge.ts）。改为就地提示去配置模型。
          window.dispatchEvent(new CustomEvent('app:showToast', {
            detail: i18nService.t('coworkModelSettingsRequired'),
          }));
          isStartingRef.current = false;
          return false;
        }
      } catch (error) {
        console.error('Failed to check cowork API config:', error);
      }

      const fallbackTitle = buildSessionTitleFromInput(
        prompt,
        i18nService.t('coworkDefaultSessionTitle')
      );
      const now = Date.now();

      // Capture active skill IDs and kit IDs before clearing them
      const sessionSkillIds = [...(capabilitySelectionOverride?.skillIds ?? activeSkillIds)];
      const sessionKitIds = [...(capabilitySelectionOverride?.kitIds ?? activeKitIds)];

      const {
        directSkillIds,
        runtimeSkillIds,
        kitReferences,
        resolvedKitCapabilities,
      } = buildCapabilitySelection(sessionSkillIds, sessionKitIds);
      const isPlanMode = collaborationMode === CoworkCollaborationMode.Plan;
      const goalSettingMetadata = buildGoalSettingMessageMetadata(prompt);
      const displayDirectSkillIds = directSkillIds;
      const displayKitIds = sessionKitIds;
      const effectiveRuntimeSkillIds = isPlanMode ? [] : runtimeSkillIds;
      const runtimeSkillFilter = resolveCoworkRuntimeSkillFilter(
        startAgentId,
        effectiveRuntimeSkillIds,
        isPlanMode,
      );
      const allowAutomaticSkillRouting = shouldAllowAutomaticSkillRouting(
        startAgentId,
        runtimeSkillIds,
        sessionKitIds,
        isPlanMode,
      );
      if (isPlanMode && (directSkillIds.length > 0 || runtimeSkillIds.length > 0 || sessionKitIds.length > 0)) {
        logCoworkViewModel('suppressed selected capabilities for a plan-mode start turn');
      }
      const imageAttachmentPreviews = buildCoworkImageAttachmentPreviews(imageAttachments);

      // Persistent product and Agent instructions are loaded from the OpenClaw
      // workspace. Only this turn's selected capability context crosses IPC.
      const combinedSystemPrompt = buildCoworkSystemPrompt(skillPrompt);
      // 新建会话**不预填** modelOverride（2026-09-29 用户口径：新建对话一律 auto，
      // 见 services/modelModePreference.ts 文件头）。
      //
      // 原先这里填的是 agent 当前选中模型（选中模型已失效时留空 —— 拿失效引用当
      // override 发下去，主进程会按会话 override 做前置校验并整轮拒绝「平台模型信息
      // 暂不可用」，用户重试多少次都无效）。但那个值与 agent 默认模型同值，引擎本来
      // 就照用它（下面几条出口留空时都由 agent 默认兜底），唯一实际效果是让新会话在
      // 模式判定里长得像「老会话的预填态」（override == agent 默认），于是「上次在
      // 别处手选过」顺着 app 级预设漏进每一个新对话：底部胶囊显示模型名而不是 Auto，
      // 提交时 manualModelSelection=true 把复杂度路由整个抑制掉。
      //
      // 恒留空 = 数据层 auto，语义反而正确（失效引用那种情况也一并被覆盖：本来就不该
      // 发下去）。用户在会话里手选仍走 patchSession 写 override，判定不受影响。
      //
      // ⚠️ 2026-09-29 之二：上面的"恒留空"漏了一种情形 —— **用户刚在首页手选了模型**。
      // 那条路原先走的是改 agent 默认模型 + 写 HOME_CONTEXT_KEY 记录，并不会给新会话
      // 留下任何模型锚点；而胶囊在会话上下文里的显示值取自 agent 级选中模型
      // （agentModelSelection.ts 的 resolveEffectiveModel），于是这条会话的胶囊会跟着
      // agent 默认漂：用户在别的对话里换一次模型，它们集体变成新模型。用户实测原话
      // "我选了个 glm-5.1，结果之前的历史对话好几个都变成了 glm-5.1"（那条会话库里
      // override 是空的、记录是 manual —— 判定要显示模型名，而它能显示的模型名只有
      // agent 默认那一个）。2026-10-09 起首页手选不再改 agent 默认，锚点就是下面读的
      // 那份手选存档（HOME_CONTEXT_KEY）。
      //
      // 所以：首页手选过才预填，且要能解析得到（失效引用绝不下发）；没手选仍留空 ——
      // 留空是"这条会话就是 auto"的可靠信号，新建对话一律 auto 与复杂度路由都靠它。
      //
      // 手选来源是**首页手选存档**（rememberSessionManualModel），不是
      // currentAgentSelectedModel：2026-10-09 之二起首页手选不再改 agent 默认模型，
      // 后者现在等于 agent 默认 —— 而 agent 默认是 auto 的意图分类基线、还会被 auto
      // 自己的 failover 改写（`switching the agent baseline`），读者会读到脏值。
      // 存档兜不到时（旧版本只写过 manual 模式记录、存档键还没上线）才退回 agent 级
      // 选中模型，语义与「manual 记录 + 无 override → 引擎跑 agent 默认」一致。
      const homePickedModelRef = readSessionManualModel(HOME_CONTEXT_KEY)
        || (currentAgentSelectedModel ? toOpenClawModelRef(currentAgentSelectedModel) : '');
      // 这个新建上下文按手选处理吗（2026-10-26 四条口径，逐条见
      // services/modelModePreference.ts 文件头 / buildHomeModelContext）：用户自己在这个
      // 新对话里拨过开关就按记录；主 agent 一律 auto；非主 agent 的 `model` **非空且能
      // 解析**就按手选（之四起 `agents.model` 是「该员工最后一次的档位」，空 = auto）。
      // 解析不出来（下架 / 清单为空）时按 auto —— 失效引用绝不下发（旧代码留空的理由，
      // 见上面那段注释）。
      //
      // `homePickedModelRef` 的第二级回落（agent 级选中模型）在这里正好就是员工的
      // 模型，所以"没记录 + 员工设置了模型"时预填的就是员工模型，无需另取来源。
      const homeContextManual = resolveHomeContextManualMode(buildHomeModelContext({
        agentId: currentAgentId,
        agentIsDefault: currentAgent?.isDefault,
        agentModel: currentAgent?.model ?? '',
        availableModels,
      }));
      const sessionModelOverride = homeContextManual
        && homePickedModelRef
        && isModelRefResolvable(homePickedModelRef, availableModels)
        ? homePickedModelRef
        : '';

      // 直连资格判定必须赶在建会话之前：引擎启动窗口期的这一轮走 token proxy，
      // 但会话本身要先落库 —— 旧实现只在 renderer 内存里建 `temp-` 会话，左侧
      // 列表要等 promote 才看得到，重启则直接丢失（2026-09-15 用户实测）。
      // 落库失败就退回内存 temp 会话，不让它挡住对话本身。
      const directEligible = !allowAutomaticSkillRouting && directEligibleForSend({
        imageAttachments,
        mediaReferences,
        selectedTextSnippets,
        browserAnnotations,
        directSkillCount: displayDirectSkillIds.length,
        runtimeSkillCount: effectiveRuntimeSkillIds.length,
        kitCount: displayKitIds.length,
      });
      const directPersistedSession = directEligible
        ? await coworkService.createDirectSession({
            prompt,
            title: fallbackTitle,
            cwd: homeWorkingDirectoryForDisplay || undefined,
            systemPrompt: combinedSystemPrompt,
            agentId: startAgentId,
            modelOverride: sessionModelOverride || undefined,
          })
        : null;
      if (directEligible && !directPersistedSession) {
        logCoworkViewModel('direct session pre-persist failed; falling back to an in-memory temp session');
      }

      // Create a session with user message to show immediately. 直连轮直接用已落库
      // 的真会话 id：左侧列表立刻可见，后续 promote 也不必迁移 id。
      const tempSessionId = directPersistedSession?.id ?? `temp-${Date.now()}`;
      const optimisticGoal = applyOptimisticGoalCommand(prompt, null, tempSessionId, now);

      const tempSession: CoworkSession = {
        id: tempSessionId,
        title: fallbackTitle,
        claudeSessionId: null,
        scheduledTaskId: null,
        status: 'running',
        pinned: false,
        createdAt: now,
        updatedAt: now,
        cwd: homeWorkingDirectoryForDisplay,
        systemPrompt: '',
        modelOverride: sessionModelOverride,
        executionMode: config.executionMode || 'local',
        activeSkillIds: effectiveRuntimeSkillIds,
        activeKitIds: displayKitIds.length > 0 ? displayKitIds : undefined,
        agentId: currentAgentId,
        ...(optimisticGoal !== undefined ? { goal: optimisticGoal } : {}),
        messages: [
          {
            id: `msg-${now}`,
            type: 'user',
            content: prompt,
            timestamp: now,
            metadata: (displayDirectSkillIds.length > 0 || displayKitIds.length > 0 || imageAttachmentPreviews?.length || (selectedTextSnippets && selectedTextSnippets.length > 0) || (browserAnnotations && browserAnnotations.length > 0) || goalSettingMetadata)
              ? {
                ...goalSettingMetadata,
                ...(displayDirectSkillIds.length > 0 ? { skillIds: displayDirectSkillIds } : {}),
                ...(skillPlacements?.length ? { skillPlacements } : {}),
                ...(displayKitIds.length > 0 ? {
                  kitIds: displayKitIds,
                  kitReferences,
                  resolvedKitCapabilities,
                } : {}),
                ...(selectedTextSnippets && selectedTextSnippets.length > 0 ? { selectedTextSnippets } : {}),
                ...(browserAnnotations && browserAnnotations.length > 0 ? { browserAnnotations } : {}),
                ...(imageAttachmentPreviews?.length ? { imageAttachmentPreviews } : {}),
              }
              : undefined,
          },
        ],
        messagesOffset: 0,
        totalMessages: 1,
      };

      // Immediately show the session detail page with user message
      dispatch(setCurrentSession(tempSession));
      // 把首页上下文（新建对话）里的模式选择移交给这条新会话：用户刚在首页手选了
      // 模型时，这个手选意图要跟着进到会话里；迁移会顺手清掉首页记录，于是下一个
      // 新对话又回到默认的 auto。没手选过就什么都不搬 —— 会话不留记录，按数据层
      // 的空 override 判 auto（见 services/modelModePreference.ts 文件头 09-29 段）。
      // 迁移之前先记下首页的手选态：这一轮要是失败得把它还回去（见下面失败分支）。
      const homeModelModeBeforeSend = readSessionModelMode(HOME_CONTEXT_KEY);
      // 物化「该员工的模型 = 这个新建上下文的模型」：原本没有记录时补写一条 manual +
      // 模型存档，好让下面那次迁移把它交给新会话。为什么要写这一笔：会话内判定走的是
      // "override 恰好等于 agent 默认"那一档（这里预填的 override 恒等于 agent 默认），
      // 没有记录就只剩「用户曾经手选过吗」这个全局标记兜底 —— 胶囊会在发完首条消息后
      // 跳回 auto，用户报的就是"选了员工还是 auto"。
      //
      // 用户已经拨过开关（记录存在，含 auto）时不覆盖：那是他在这个新对话里的明确选择。
      // 写的是**会话级**记录，不碰 app 级键（员工模型不是用户手选，不能污染
      // "用户曾经手选过吗"，见 modelModePreference.markUserPickedModelOnce）。
      if (homeContextManual && !homeModelModeBeforeSend && sessionModelOverride) {
        writeSessionModelMode(HOME_CONTEXT_KEY, 'manual');
        rememberSessionManualModel(HOME_CONTEXT_KEY, sessionModelOverride);
      }
      logCoworkViewModel(`model mode handoff: home → ${tempSessionId} (override=${sessionModelOverride || '(empty)'})`);
      migrateSessionModelMode(HOME_CONTEXT_KEY, tempSessionId);
      // 清掉首页「本次选中」态：选的目录已经随这条消息落进会话 cwd，之后由主进程的
      // 「上次工作目录」接棒（最近有动静的主 agent 对话的 cwd）。不清的话它会一直
      // 压在默认值上面。主 agent 的手选**不**写回 agents.working_directory（数据层闸门
      // 恒落空），所以别指望它落库；数字员工则已由 onWorkingDirectoryChange 写回。
      setHomePickedFolder(null);
      currentSessionIdRef.current = tempSessionId;
      if (isPlanMode) {
        dispatch(setDraftCollaborationMode({
          draftKey: tempSessionId,
          mode: CoworkCollaborationMode.Plan,
        }));
      }
      dispatch(setStreaming(true));

      // Record the exact moment the user's message is handed to the main
      // process, so first-chunk timing can be computed from the renderer logs
      // alone (no need to cross-reference the main-process terminal).
      const sendPhase = coworkService.getOpenClawEngineStatusSnapshot()?.phase ?? 'unknown';
      (window as { __coworkLastSendAtMs?: number }).__coworkLastSendAtMs = Date.now();
      console.log(`[CoworkFirstResponseTiming] send initiated at +${Date.now()}ms (tempSession=${tempSessionId}, enginePhase=${sendPhase})`);

      // Temporary capability choices are one-turn values, but an employee's
      // configured skills must remain selected for every subsequent turn.
      const defaultSkillIds = currentAgent?.skillIds ?? [];
      dispatch(setActiveSkillIds(defaultSkillIds));
      dispatch(clearActiveKits());
      dispatch(setDraftKitIds({ draftKey: '__home__', kitIds: [] }));
      dispatch(setDraftSkillIds({ draftKey: '__home__', skillIds: defaultSkillIds }));
      dispatch(clearSelection());

// Tier 1: engine still booting + plain-text payload → stream through the
      // token proxy now instead of queueing behind the engine boot. Skills,
      // kits, attachments, snippets and annotations require the engine, so they
      // keep the existing engine-queued path (tiers 2/3).
      // `directEligible` 在本函数开头就算好了 —— 直连会话要先落库，判定不能等到这里。
      if (directEligible) {
        console.log('[CoworkDirect] tier-1 direct send selected (engine booting, plain text)');
        const handled = await runDirectStart(tempSession, {
          prompt,
          systemPrompt: combinedSystemPrompt,
          modelOverride: sessionModelOverride || undefined,
          agentId: startAgentId,
        });
        if (handled) {
          return true;
        }
        console.log('[CoworkDirect] direct channel busy; falling back to engine-queued start');
      }

      logCoworkViewModel(
        `creating session with model ${sessionModelOverride || 'default'}; agent model is ${currentAgent?.model || 'empty'}; server model is ${currentAgentSelectedModel?.isServerModel === true}`,
      );
      const { session: startedSession, error: startError } = await coworkService.startSession({
        prompt,
        title: fallbackTitle,
        cwd: homeWorkingDirectoryForDisplay || undefined,
        systemPrompt: combinedSystemPrompt,
        activeSkillIds: displayDirectSkillIds.length > 0 ? displayDirectSkillIds : undefined,
        skillPlacements,
        runtimeSkillIds: runtimeSkillFilter,
        allowAutomaticSkillRouting,
        kitIds: displayKitIds.length > 0 ? displayKitIds : undefined,
        kitReferences: displayKitIds.length > 0 ? kitReferences : undefined,
        resolvedKitCapabilities: displayKitIds.length > 0 ? resolvedKitCapabilities : undefined,
        agentId: currentAgentId,
        modelOverride: sessionModelOverride,
        imageAttachments,
        mediaSelection: mediaSelection && mediaSelection.mode !== 'none' ? mediaSelection : undefined,
        mediaReferences,
        selectedTextSnippets,
        browserAnnotations,
      });

      if (!startedSession && startError) {
        // 启动失败只走全局 toast（coworkService.startSession 已发 app:showToast），
        // 不再往对话里补一条 isError 的 assistant 消息——同一条错误出现两次，
        // 用户看到的"报错重复"就是这个。会话状态置 error 保住输入区的重试入口。
        //
        // ⚠️ 走到这里 = 会话**没能留下**（引擎没就绪、没选目录、IPC 失败这类；
        // 模型 gate 拦下的那轮不算，它在主进程里照常落库并把 session 带回来了）。
        // 那就把首页手选模型的记录搬回首页 —— 这一轮压根没跑成，用户的手选意图不该
        // 被消费掉。记录在发送前已经从 HOME_CONTEXT_KEY 迁到这个 temp 会话上，不回滚
        // 的话用户下一次在首页发消息就被判成 auto：2026-10-09 实测正是如此（手选
        // kimi k3 报错后接着说「你好」，模式自己变成 auto，主进程还顺着 auto 把
        // agent 基线换成了别的模型）。
        if (homeModelModeBeforeSend === 'manual') {
          migrateSessionModelMode(tempSessionId, HOME_CONTEXT_KEY);
        } else if (homeContextManual && !homeModelModeBeforeSend && sessionModelOverride) {
          forgetSessionModelMode(tempSessionId);
        }
        logCoworkViewModel(`session start failed: ${startError}`);
        dispatch(updateSessionStatus({ sessionId: tempSessionId, status: 'error' }));
        return false;
      }
      if (!startedSession) {
        return false;
      }
      // 上面那个 await 横跨引擎冷启动（实测十几到二十几秒）。currentSessionIdRef 只在
      // 发出这一轮时被写成 tempSessionId，用户中途点「停止」+「新建对话」并不会把它清掉，
      // 所以只认 ref 是不够的：真会话一回来就会把已经回到首页的用户拽回这条会话
      // （2026-10-10 用户报的「点停止再新建对话，界面还显示刚发的那句话，过一会再点
      // 一次才正常」）。同时要求 store 里当前会话仍是这条 temp —— 用户离开后它是 null
      // （clearCurrentSession），那就跳过替换，只把真会话留在左侧列表里。
      const storeCurrentSessionId = store.getState().cowork.currentSessionId;
      if (
        currentSessionIdRef.current === tempSessionId
        && storeCurrentSessionId === tempSessionId
      ) {
        logCoworkViewModel(`replacing temp session ${tempSessionId} with started session ${startedSession.id}`);
        dispatch(setCurrentSession(startedSession));
        dispatch(setStreaming(startedSession.status === 'running'));
        currentSessionIdRef.current = startedSession.id;
      } else {
        logCoworkViewModel(
          `skipped temp session replacement for ${startedSession.id}; `
          + `ref=${currentSessionIdRef.current ?? 'none'} store=${storeCurrentSessionId ?? 'none'} temp=${tempSessionId}`,
        );
      }
      if (optimisticGoal !== undefined) {
        const startedGoal = applyOptimisticGoalCommand(prompt, null, startedSession.id, Date.now());
        if (startedGoal !== undefined) {
          console.debug(`[CoworkGoal] applying optimistic goal after session start for session ${startedSession.id}.`);
          dispatch(updateSessionGoal({ sessionId: startedSession.id, goal: startedGoal }));
        }
      }
      if (isPlanMode) {
        dispatch(setDraftCollaborationMode({
          draftKey: startedSession.id,
          mode: CoworkCollaborationMode.Plan,
        }));
      }

      // Stop immediately if user cancelled while startup request was in flight.
      if (isPendingStartCancelled() && startedSession) {
        await coworkService.stopSession(startedSession.id);
        if (getPendingCancellationAction() === 'delete') {
          await coworkService.deleteSession(startedSession.id);
        }
      }
    } finally {
      if (pendingStartRef.current?.requestId === requestId) {
        pendingStartRef.current = null;
      }
      isStartingRef.current = false;
    }
  };

  const handleStartGoalSession = (command: string) => {
    console.debug('[CoworkGoal] dispatching new goal session from home prompt.');
    void handleStartSession(command);
  };

  const handleContinueSession = async (
    prompt: string,
    skillPrompt?: string,
    imageAttachments?: CoworkImageAttachment[],
    mediaReferences?: MediaAttachmentRef[],
    selectedTextSnippets?: CoworkSelectedTextSnippet[],
    browserAnnotations?: CoworkBrowserAnnotationMessageBatch[],
    collaborationMode: CoworkCollaborationModeType = CoworkCollaborationMode.Default,
    capabilitySelectionOverride?: { skillIds: string[]; kitIds: string[] },
    skillPlacements?: CoworkSkillPlacement[],
    targetSessionId?: string,
  ) => {
    if (!currentSession) return false;
    // 这一轮打在哪个会话上。平时就是当前视图那个；**超限卡片「新建对话」**那条路
    // 会显式给出刚 fork 出来的新会话 id —— 那一刻 React 还没重渲染，闭包里的
    // currentSession 仍是**源会话**，照它发出去等于把「继续」打回那个已经装不下的
    // 旧会话（2026-10-14 用户报的 bug 3），卡片会原地再弹一次。
    // 只覆盖 id：模型 / agent 沿用源会话，fork 出来的新会话本来就继承它们。
    const targetSession = targetSessionId && targetSessionId !== currentSession.id
      ? { ...currentSession, id: targetSessionId }
      : currentSession;
    // 工作目录丢失校验：fire-and-forget，不 await、不拦截 —— 这轮消息照发，
    // 校验结果回来（目录没了）才弹恢复窗，修的是下一轮及以后的落盘路径。
    if (!workdirRestoreRef.current) {
      workdirRestoreRef.current = true;
      void verifySessionWorkingDirectory(
        targetSession.id,
        targetSession.agentId,
        targetSession.cwd?.trim() || '',
        'continue-send',
      ).finally(() => {
        workdirRestoreRef.current = false;
      });
    }
    // Prevent duplicate submissions
    if (isContinuingRef.current) return false;
    if (openClawStatus?.phase === 'error') {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('coworkErrorEngineNotReady') }));
      return false;
    }

    isContinuingRef.current = true;
    const continueAgentId = getSessionAgentId(targetSession.agentId || currentAgentId);
    if (continueAgentId !== 'main') {
      await agentService.markAgentAsUsed(continueAgentId);
    }
    try {
      // Capture active skill IDs and kit IDs before clearing
      const sessionSkillIds = [...(capabilitySelectionOverride?.skillIds ?? activeSkillIds)];
      const sessionKitIds = [...(capabilitySelectionOverride?.kitIds ?? activeKitIds)];

      const {
        directSkillIds,
        runtimeSkillIds,
        kitReferences,
        resolvedKitCapabilities,
      } = buildCapabilitySelection(sessionSkillIds, sessionKitIds);
      const isPlanMode = collaborationMode === CoworkCollaborationMode.Plan;
      const displayDirectSkillIds = directSkillIds;
      const displayKitIds = sessionKitIds;
      const effectiveRuntimeSkillIds = isPlanMode ? [] : runtimeSkillIds;
      const runtimeSkillFilter = resolveCoworkRuntimeSkillFilter(
        continueAgentId,
        effectiveRuntimeSkillIds,
        isPlanMode,
      );
      if (isPlanMode && (directSkillIds.length > 0 || runtimeSkillIds.length > 0 || sessionKitIds.length > 0)) {
        logCoworkViewModel('suppressed selected capabilities for a plan-mode continue turn');
      }

      // Promote a completed direct exchange (engine was booting when the turn
      // ran) into a real engine session now that the engine is ready. The new
      // engine session replays the direct transcript so context carries over;
      // the temp session is dropped afterwards.
      const directPending = directPendingRef.current;
      // 不再要求 `temp-` 前缀：直连会话现在会先落库（真 id），交接必须照样发生，
      // 否则引擎侧看不到这段上下文。
      if (directPending && targetSession.id === directPending.tempSessionId) {
        const enginePhaseNow = coworkService.getOpenClawEngineStatusSnapshot()?.phase ?? 'unknown';
        const engineReadyNow = enginePhaseNow === 'running' || enginePhaseNow === 'ready';
        if (engineReadyNow) {
          const replayPrompt = buildDirectReplayPrompt(directPending, prompt);
          directPendingRef.current = null;
          const promoteStartedAtMs = Date.now();
          isContinuingRef.current = true;
          try {
            if (!targetSession.id.startsWith('temp-')) {
              // 就地接管：会话已经在库里，直接在同一个 id 上把转录作为一条组合
              // 消息发给引擎（引擎侧第一次见到这个 sessionId，没有历史，靠它
              // 衔接上下文）。读消息时 expandDirectReplayMessages 会把组合消息
              // 展开成逐条气泡，并与库里已有的直连消息按指纹去重。
              // 这样 id 稳定、列表不跳动，也不需要"新建一条再删掉旧的一条"。
              console.log(
                `[CoworkDirect] handing persisted session ${targetSession.id} over to the engine at +${promoteStartedAtMs}ms`,
              );
              // continueSession 不返回会话对象，而引擎回显的是那条组合消息
              // （coworkService 会整条跳过，避免把转录当成一坨气泡渲染）——
              // 所以这一轮的 user 气泡要在这里补上，否则用户刚发的话在当前视图里
              // 不显示。刷新/重进后由 expandDirectReplayMessages 还原成同样的形状。
              dispatch(addMessage({
                sessionId: targetSession.id,
                message: {
                  id: `direct-handoff-user-${Date.now()}`,
                  type: 'user',
                  content: prompt,
                  timestamp: Date.now(),
                },
              }));
              const handedOver = await coworkService.continueSession({
                sessionId: targetSession.id,
                prompt: replayPrompt,
              });
              console.log(`[CoworkDirect] handoff finished at +${Date.now() - promoteStartedAtMs}ms ok=${Boolean(handedOver)}`);
              return Boolean(handedOver);
            }
            // 兜底路径（落库失败，会话还是内存里的 temp-）：沿用旧做法 —— 新建
            // 一条引擎会话并把内存 temp 会话丢掉。
            console.log(
              `[CoworkDirect] promoting in-memory session ${directPending.tempSessionId} into a new engine session at +${promoteStartedAtMs}ms`,
            );
            const promoted = await handleStartSession(
              replayPrompt,
              skillPrompt,
              imageAttachments,
              mediaReferences,
              selectedTextSnippets,
              browserAnnotations,
              collaborationMode,
              capabilitySelectionOverride,
              skillPlacements,
            );
            console.log(`[CoworkDirect] promotion finished at +${Date.now() - promoteStartedAtMs}ms ok=${Boolean(promoted)}`);
            if (promoted) {
              dispatch(deleteSessionAction(directPending.tempSessionId));
            }
            return Boolean(promoted);
          } finally {
            isContinuingRef.current = false;
          }
        }
        // Engine still booting: keep streaming on the direct channel, carrying
        // the accumulated transcript forward for the eventual promotion.
        if (directEligibleForSend({
          imageAttachments,
          mediaReferences,
          selectedTextSnippets,
          browserAnnotations,
          directSkillCount: directSkillIds.length,
          runtimeSkillCount: effectiveRuntimeSkillIds.length,
          kitCount: displayKitIds.length,
        })) {
          console.log('[CoworkDirect] tier-1 direct continue (engine still booting, plain text)');
          // Full base prompt (identity included) — NOT the continuation variant.
          // 直连轮是 stateless 的 chat/completions 调用，主进程读不到 session
          // 的 systemPrompt（那条兜底只对引擎轮有效），所以本轮选中的能力上下文
          // 必须自己带上。产品与 Agent 指令已改由 OpenClaw workspace 加载。
          return runDirectStart(targetSession, {
            prompt,
            systemPrompt: buildCoworkSystemPrompt(skillPrompt),
            modelOverride: resolveUsableModelRef(targetSession.modelOverride || toOpenClawModelRef(currentAgentSelectedModel), availableModels) || undefined,
            agentId: targetSession.agentId || currentAgentId,
          });
        }
      }
      // temp- 前缀 = 这条会话从未成功落库（首轮 startSession 就失败了，比如当时的
      // 模型不可用），引擎侧根本没有它。对它发 continue 只会拿到
      // `Session <id> not found`，被包成"模型请求失败，请检查网络后重试"——用户
      // 反复点"重试"永远无效就是这么来的（2026-09-21 主进程日志实测）。这里改走
      // 新建：等价于把这一轮重发一次，成功后会拿到真会话 id 并替换掉这条 temp。
      if (targetSession.id.startsWith('temp-')) {
        logCoworkViewModel(
          `continue on unpersisted session ${targetSession.id}; restarting as a new session instead`,
        );
        return Boolean(await handleStartSession(
          prompt,
          skillPrompt,
          imageAttachments,
          mediaReferences,
          selectedTextSnippets,
          browserAnnotations,
          collaborationMode,
          capabilitySelectionOverride,
          skillPlacements,
        ));
      }

      console.log('[CoworkView] handleContinueSession called', {
        ...getCoworkImageAttachmentDiagnostics(imageAttachments),
        imageAttachmentsNames: imageAttachments?.map(a => a.name),
        imageAttachmentsBase64Lengths: imageAttachments?.map(a => a.base64Data.length),
      });

      // Only send a continuation system prompt when this turn selects new skills.
      // Otherwise the main process falls back to the session prompt created on the first turn.
      const combinedSystemPrompt = buildCoworkSystemPrompt(skillPrompt);

      const sent = await coworkService.continueSession({
        sessionId: targetSession.id,
        prompt,
        systemPrompt: combinedSystemPrompt,
        activeSkillIds: displayDirectSkillIds.length > 0 ? displayDirectSkillIds : undefined,
        skillPlacements,
        runtimeSkillIds: runtimeSkillFilter,
        allowAutomaticSkillRouting: shouldAllowAutomaticSkillRouting(
          continueAgentId,
          runtimeSkillIds,
          sessionKitIds,
          isPlanMode,
        ),
        kitIds: displayKitIds.length > 0 ? displayKitIds : undefined,
        kitReferences: displayKitIds.length > 0 ? kitReferences : undefined,
        resolvedKitCapabilities: displayKitIds.length > 0 ? resolvedKitCapabilities : undefined,
        imageAttachments,
        mediaSelection: mediaSelection && mediaSelection.mode !== 'none' ? mediaSelection : undefined,
        mediaReferences,
        selectedTextSnippets,
        browserAnnotations,
      });
      if (sent && (sessionSkillIds.length > 0 || sessionKitIds.length > 0)) {
        // 定时任务会话一律不带技能（口径与 CoworkPromptInput 的
        // draftIsScheduledTaskSession 一致，见那里的注释）：发送后要重置成「空」，
        // 而不是数字员工的绑定技能 —— 后者会让下一轮输入框又亮出员工技能，
        // 并把它当成 Selected skills 注进引擎，正是用户 2026-10-18 报的那个现象。
        const targetIsScheduledTaskSession = isScheduledTaskSession(
          targetSession.scheduledTaskId,
          targetSession.title ?? '',
          targetSession.parentSessionId,
        );
        const defaultSkillIds = targetIsScheduledTaskSession
          ? []
          : (agents.find(agent => agent.id === continueAgentId)?.skillIds ?? []);
        dispatch(setActiveSkillIds(defaultSkillIds));
        dispatch(clearActiveKits());
        dispatch(setDraftKitIds({ draftKey: targetSession.id, kitIds: [] }));
        dispatch(setDraftSkillIds({ draftKey: targetSession.id, skillIds: defaultSkillIds }));
      }
      return sent;
    } finally {
      isContinuingRef.current = false;
    }
  };

  const handleStopSession = useCallback(async () => {
    if (!currentSession) return;
    // 曾经的判据是 `temp-` 前缀，但首轮直连的会话现在会先落库（真 id），不再
    // 有那个形状 —— 改用"这轮 start 是否还在飞"本身来判断，效果相同且不依赖
    // id 前缀。pendingStartRef 在 handleStartSession 的 finally 里清掉，窗口很短。
    if (pendingStartRef.current && !pendingStartRef.current.cancelled) {
      pendingStartRef.current.cancelled = true;
      pendingStartRef.current.cancellationAction = 'stop';
    }
    // Direct channel stream (engine not ready) is stopped in-process; the
    // engine session stop below would fail for a temp direct session.
    const direct = directActiveRef.current;
    if (!direct?.processed && currentSession.id === direct?.sessionId) {
      direct.processed = true;
      direct.cleanup();
      directActiveRef.current = null;
      dispatch(setStreaming(false));
      await window.electron.cowork.direct.stop({ sessionId: currentSession.id });
      return;
    }
    await coworkService.stopSession(currentSession.id);
  }, [currentSession, dispatch]);

  // Get selected quick action
  const selectedAction = React.useMemo(() => {
    return quickActions.find(action => action.id === selectedActionId);
  }, [quickActions, selectedActionId]);

  const renderHomeAgentAvatar = () => {
    const icon = currentAgent?.id !== 'main' ? currentAgent?.icon?.trim() : '';
    if (icon) {
      if (isAgentImageAvatar(icon)) {
        return (
          <div
            className="cowork-home-avatar cowork-home-avatar-custom relative flex-shrink-0 overflow-hidden rounded-full border-2 border-white bg-surface dark:border-white"
            style={{ boxShadow: '0px 4px 10px 0px rgba(0, 0, 0, 0.1)' }}
          >
            <RecoverableAgentImageAvatar
              agentId={currentAgentId}
              icon={icon}
              alt={currentAgent?.name || 'Agent'}
              className="h-full w-full block object-cover rounded-full"
            />
          </div>
        );
      }

      return (
        <AgentAvatarIcon
          value={icon}
          className="cowork-home-avatar cowork-home-avatar-custom rounded-full"
          iconClassName="h-12 w-12"
          legacyClassName="cowork-home-emoji-avatar"
          fallbackText={currentAgent ? (getAgentDisplayName(currentAgent).trim().slice(0, 1).toUpperCase() || 'A') : 'A'}
        />
      );
    }

    return (
      <div
        className="cowork-home-avatar relative flex-shrink-0 overflow-visible"
      >
        <img
          src={`${import.meta.env.BASE_URL}blue_robot.gif`}
          alt="main agent"
          draggable={false}
          className="block h-full w-full object-contain"
        />
      </div>
    );
  };

  const homeDialogMainTitle = currentAgent?.dialogMainTitle?.trim()
    || (currentAgentId === 'main' ? '\u6211\u662f\u4e3bAgent' : i18nService.t('coworkWelcome'));

  // Deselect quick action: restore the chip bar and deactivate the auto-enabled skill
  const handleQuickActionDeselect = () => {
    const action = quickActions.find(a => a.id === selectedActionId);
    dispatch(clearSelection());
    if (action && activeSkillIds.includes(action.skillMapping)) {
      dispatch(setActiveSkillIds(activeSkillIds.filter(id => id !== action.skillMapping)));
    }
  };

  // Handle quick action button click: select action + activate skill in one batch.
  // Clicking the selected chip again collapses the prompt panel.
  const handleActionSelect = (actionId: string) => {
    if (actionId === selectedActionId) {
      handleQuickActionDeselect();
      return;
    }
    dispatch(selectAction(actionId));
    const action = quickActions.find(a => a.id === actionId);
    if (action) {
      const targetSkill = skills.find(s => s.skillKey === action.skillMapping);
      if (targetSkill) {
        dispatch(setActiveSkillIds([targetSkill.skillKey]));
      }
    }
  };

  const ensureSkillInstalled = useCallback(async (skillId: string) => {
    const existingSkill = skills.find(s => s.skillKey === skillId);
    if (existingSkill) {
      return existingSkill;
    }

    const { skills: marketplaceSkills } = await skillService.fetchMarketplaceSkills();
    const marketplaceSkill = marketplaceSkills.find(skill => skill.id === skillId);

    let installSource = marketplaceSkill?.url ?? null;
    // 只有真用市场包时才带市场 id；退回内置源来的没有市场条目，不传。
    const marketplaceId: string | undefined = installSource ? marketplaceSkill?.id : undefined;
    if (!installSource) {
      installSource = await skillService.getBundledSkillSource(skillId);
    }
    if (!installSource) {
      throw new Error('Skill install source not found: ' + skillId);
    }

    const downloadResult = await skillService.downloadSkill(
      installSource,
      marketplaceId,
      marketplaceSkill ? buildMarketEncryptedMeta(marketplaceSkill) : undefined,
    );
    if (!downloadResult.success) {
      throw new Error(downloadResult.error || ('Failed to download skill: ' + skillId));
    }

    let latestSkills = downloadResult.skills ?? [];
    if (downloadResult.pendingInstallId) {
      const confirmResult = await skillService.confirmInstall(downloadResult.pendingInstallId, 'install');
      if (!confirmResult.success) {
        throw new Error(confirmResult.error || ('Failed to confirm install: ' + skillId));
      }
      latestSkills = confirmResult.skills ?? latestSkills;
    }

    if (latestSkills.length === 0) {
      latestSkills = await skillService.loadSkills();
    }

    dispatch(setSkills(latestSkills));
    return latestSkills.find(skill => skill.skillKey === skillId);
  }, [dispatch, skills]);

  const handleTopButtonClick = async (_buttonId: string, prompt: string, skillId?: string) => {
    dispatch(clearSelection());
    promptInputRef.current?.setValue(prompt, 'template');

    if (skillId) {
      if (brandSkillsDownloading.has(skillId)) {
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: '技能正在安装中，请稍后...',
        }));
        return;
      }

      try {
        const targetSkill = await ensureSkillInstalled(skillId);
        if (targetSkill) {
          dispatch(setActiveSkillIds([targetSkill.skillKey]));
        } else {
          throw new Error('Installed skill missing after install: ' + skillId);
        }
      } catch (error) {
        console.warn('[CoworkView] Top quick button skill install failed:', skillId, error);
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: '\u6280\u80fd\u5b89\u88c5\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5',
        }));
      }
    } else {
      dispatch(setActiveSkillIds([]));
    }

    promptInputRef.current?.focus();
  };

  // When the mapped skill is deactivated from input area, restore the QuickActionBar.
  // Only applies when the mapped skill exists (and thus was auto-enabled on select);
  // otherwise a missing skill would make the prompt panel impossible to open.
  useEffect(() => {
    if (!selectedActionId) return;
    const action = quickActions.find(a => a.id === selectedActionId);
    if (action) {
      const mappedSkillExists = skills.some(s => s.skillKey === action.skillMapping);
      if (mappedSkillExists && !activeSkillIds.includes(action.skillMapping)) {
        dispatch(clearSelection());
      }
    }
  }, [activeSkillIds, dispatch, quickActions, selectedActionId, skills]);

  // Handle prompt selection from QuickAction
  const handleQuickActionPromptSelect = (prompt: string) => {
    // Fill the prompt into input
    promptInputRef.current?.setValue(prompt, 'template');
    promptInputRef.current?.focus();
  };

  useEffect(() => {
    const handleNewSession = () => {
      // Only clear when already on home (no session) �?preserve __home__ draft when returning from a session
      const shouldClear = !currentSession;
      coworkService.clearSession({ restoreAgentSkills: true });
      dispatch(clearSelection());
      dispatch(setDraftCollaborationMode({
        draftKey: '__home__',
        mode: CoworkCollaborationMode.Default,
      }));
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
        detail: { clear: shouldClear, resetCollaborationMode: true },
      }));
    };
    window.addEventListener(CoworkUiEvent.ShortcutNewSession, handleNewSession);
    return () => {
      window.removeEventListener(CoworkUiEvent.ShortcutNewSession, handleNewSession);
    };
  }, [dispatch, currentSession]);

  useEffect(() => {
    window.addEventListener(CoworkUiEvent.ShortcutStopSession, handleStopSession);
    return () => {
      window.removeEventListener(CoworkUiEvent.ShortcutStopSession, handleStopSession);
    };
  }, [handleStopSession]);

  useEffect(() => {
    if (!currentSession || currentSession.status !== 'running') return;

    const runningSessionId = currentSession.id;
    const handleWindowFocus = () => {
      void coworkService.loadSession(runningSessionId);
    };

    window.addEventListener('focus', handleWindowFocus);
    return () => {
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [currentSession]);

  // 引擎启动窗口期：这一轮排在 ensureOpenClawRunningForCowork 上等引擎（冷启动实测 ~15 秒）。
  const isEngineStarting = Boolean(isStreaming && openClawStatus?.phase === 'starting');
  const isEngineReadyForPreparing = openClawStatus?.phase === 'running' || openClawStatus?.phase === 'ready';

  /**
   * 就绪后把等待面板多留一拍，让进度条走到 100% 再退场。
   * 不留这一下的话 phase 一变成 running 面板就卸载，进度条永远停在八十几就没了，
   * 读起来像"没走完"（2026-09-23 反馈）。启动失败或发送中断不走补满，直接退场，
   * 免得等待面板和失败浮层打架。
   */
  const [enginePreparingHold, setEnginePreparingHold] = useState(false);
  useEffect(() => {
    if (isEngineStarting) {
      setEnginePreparingHold(true);
      return;
    }
    if (!enginePreparingHold) return;
    const timer = window.setTimeout(
      () => setEnginePreparingHold(false),
      isEngineReadyForPreparing ? ENGINE_PREPARING_HOLD_MS : 0,
    );
    return () => window.clearTimeout(timer);
  }, [isEngineStarting, enginePreparingHold, isEngineReadyForPreparing]);

  // 这里原先有一道 `if (!isInitialized) return <加载中>` 的启动门，2026-09-24 删除：
  // 它把 await coworkService.init() + 一次引擎状态 IPC 的结果当成了渲染前置条件，
  // 于是冷启动时窗口 show 出来先是一屏白底"加载中…"（用户反馈"启动为什么有加载中"），
  // 与 index.html 里早已定下的口径冲突 —— React 挂载后直接渲染对话主界面，引擎/数据
  // 初始化一律后台进行。init 仍在下面的 useEffect 里照跑（内部各阶段自带 12s 超时，
  // 失败也不抛），只是不再 gate 渲染：数据回来时 Redux 自然填充首页。

  // Non-engine-blocking statuses (not_installed/installing/error) float below
  // the title bar as a lightweight notice. The engine's own `starting` phase is
  // deliberately silent: the conversation view stays usable and the user is not
  // shown any "engine starting" chrome while typing.
  const shouldShowEngineStatus = Boolean(
    openClawStatus
    && openClawStatus.phase !== 'running'
    && openClawStatus.phase !== 'ready'
    && openClawStatus.phase !== 'starting',
  );
  const isEngineError = openClawStatus?.phase === 'error';
  const isEngineReady = isOpenClawReadyForSession(openClawStatus);

  // 用户没动之前引擎的 starting 阶段对用户完全静默：首启那 20～40 秒里右侧就是一个
  // 普通空首页（与上面 shouldShowEngineStatus 排除 starting 同一套口径），不再整屏接管。
  //
  // 但用户一旦把消息发出去，这一轮就排在 ensureOpenClawRunningForCowork 上等引擎了，
  // 等待必须有可视反馈。两个分支共用这一个条件：
  // 会话里是对话流中的等待面板（上方还留着用户自己的消息）；首页是会话尚未落库时的形态
  // —— startSession 要先等引擎起来才返回，这段时间 currentSession 还是 null，右侧仍停在
  // 首页，所以首页也必须挂同一块面板，否则冷启动那 20～40 秒看起来就是"点了没反应"。
  // 就绪后的补满期由 enginePreparingHold 一并算进来（见上面那个 effect）。
  const isEnginePreparing = isEngineStarting || enginePreparingHold;

  const homeHeader = (
    <div className="draggable relative z-10 flex h-16 items-center justify-between px-4 shrink-0">
      <div className="non-draggable h-8 flex items-center">
        {isSidebarCollapsed && !isWindows && (
          <div className="flex items-center gap-1 mr-2 pl-[68px]">
            <button
              type="button"
              onClick={onToggleSidebar}
              className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            >
              <SidebarToggleIcon className="h-4 w-4" isCollapsed={true} />
            </button>
            <button
              type="button"
              onClick={onNewChat}
              className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            >
              <SidebarMenuIcon name={SidebarMenuIconName.NewTask} className="h-4 w-4" />
            </button>
            {updateBadge}
          </div>
        )}
      </div>
      <div className="non-draggable flex items-center" />
    </div>
  );

// Non-blocking engine states (ready/not_installed/installing) float below
  // the title bar as a lightweight notice; starting and blocking startup
  // failures render as global overlays in App.tsx.
  const engineStatusBanner = shouldShowEngineStatus && !isEngineError && openClawStatus ? (
    <div className="pointer-events-none absolute inset-x-0 top-14 z-30 flex justify-center px-4">
      <div className="pointer-events-auto w-full max-w-xl rounded-2xl border border-amber-200 bg-surface p-4 shadow-lg animate-fade-in-down dark:border-amber-900/60">
        <div className="flex items-start gap-3">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400">
            <ExclamationTriangleIcon className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-foreground">
              {resolveEngineStatusText(openClawStatus)}
              {typeof openClawStatus.progressPercent === 'number' && (
                <span className="ml-1 font-normal text-secondary">
                  ({Math.round(openClawStatus.progressPercent)}%)
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onRequestAppSettings?.({ initialTab: 'coworkAgentEngine' })}
            className="text-xs text-secondary underline-offset-2 transition-colors hover:text-foreground hover:underline"
          >
            {i18nService.t('coworkOpenClawGoToSettingsInstall')}
          </button>
          <button
            type="button"
            onClick={handleRestartGateway}
            disabled={isRestartingGateway}
            className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-60 active:scale-[0.98]"
          >
            {isRestartingGateway && (
              <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />
            )}
            {i18nService.t('coworkOpenClawRestartGateway')}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div data-skin-cowork="true" className="relative flex-1 flex flex-col bg-surface dark:bg-background h-full">
      {/*
        Skin backdrop/ambient are deferred until the engine is running. During
        the startup splash they sit hidden under the opaque z-100 overlay, yet
        the GPU still allocates a full-window ~1800×1000 texture + gradient/
        blur layers at the exact moment the compositor is already rasterizing
        the animated progress screen. On low-end machines (512MB VRAM) that
        burst glitches the whole window to white for ~1s then recovers (AI 换肤
        only — built-in themes have no such texture). Rendering after `running`
        keeps the critical startup frames free of skin compositor work; the
        backdrop is invisible under the splash anyway.
      */}
      {isEngineReady && (
        <SkinBackdrop
          variant={shouldPresentConversation
            ? SkinBackdropVariant.Conversation
            : SkinBackdropVariant.Home}
        />
      )}
      {isEngineReady && <SkinAmbientEffects visible={!shouldPresentConversation} />}

      {/* 引擎启动窗口期：整块接管右侧对话区，而不是在对话流里嵌一块卡片。
          冷启动那十几二十秒里这就是主视觉，用户刚发的消息被暂时盖住 —— 面板自己订阅引擎
          状态，就绪补满 100% 后由 enginePreparingHold 留驻一拍再退场。
          顶栏（homeHeader）留着：它是窗口拖动区（macOS 上唯一的一条）。
          必须排在会话/首页两个分支之前：那两个分支都只在引擎就绪后才有意义。 */}
      {isEnginePreparing ? (
        <>
          {/* Engine status banner for non-blocking states */}
          {engineStatusBanner}

          {/* Header */}
          {homeHeader}

          <div className="relative z-10 flex flex-1 items-center justify-center px-4">
            <EnginePreparingPanel />
          </div>
        </>
      ) : currentSession ? (
        <div className="relative z-10 flex-1 flex flex-col h-full">
          {engineStatusBanner}
          {activeWorkdirRestore && (
            <WorkdirRestoreModal
              missingCwd={activeWorkdirRestore.missingCwd}
              defaultDirectory={activeWorkdirRestore.defaultDirectory}
              onChooseNewFolder={() => {
                void handleRestoreChooseFolder();
              }}
              onUseDefault={() => {
                applyRestoredWorkdir(activeWorkdirRestore, activeWorkdirRestore.defaultDirectory);
              }}
            />
          )}
          <CoworkSessionDetail
            onManageSkills={() => onShowSkills?.()}
            onManageKits={() => onShowKits?.()}
            onContinue={handleContinueSession}
            onStop={handleStopSession}
            isSidebarCollapsed={isSidebarCollapsed}
            onToggleSidebar={onToggleSidebar}
            onNewChat={onNewChat}
            updateBadge={updateBadge}
          />
        </div>
      ) : (
        <>
          {/* Engine status banner for non-blocking states */}
          {engineStatusBanner}

          {/* Header */}
          {homeHeader}

          {/* Main content */}
          <div className="cowork-home-scroll-container relative z-10 flex-1 overflow-y-auto min-h-0">
            <div className="cowork-home-content cowork-home-main-layout relative flex min-h-full w-full min-w-[320px] flex-col items-center justify-start px-4">
              {/* Welcome Section - staggered entrance animation */}
              <div data-skin-home-copy="true" className="w-full max-w-[800px] text-left">
                <div className="cowork-home-heading flex min-h-[60px] items-center gap-3 animate-fade-in-up">
                  {shouldUseHomeEmblem ? (
                    <img
                      src={homeEmblemUrl ?? ''}
                      alt="NextWork"
                      draggable={false}
                      onError={() => {
                        if (homeEmblemUrl) setFailedHomeEmblemUrl(homeEmblemUrl);
                      }}
                      className="h-12 w-[60.54px] shrink-0 rounded-xl object-contain"
                    />
                  ) : renderHomeAgentAvatar()}
                  <div className="min-w-0">
                    <h2
                      className="cowork-home-title min-w-0 text-[32px] leading-[48px] text-foreground"
                      style={{ fontWeight: 650 }}
                    >
                      {currentAgentId === 'main' ? i18nService.t('coworkHomeQuestion') : homeDialogMainTitle}
                    </h2>
                  </div>
                </div>
              </div>

              {/* Prompt Input Area - Large version with folder selector */}
              <div
                ref={homePromptLayoutRef}
                className="cowork-home-prompt relative z-30 w-full max-w-[800px] animate-fade-in-up"
                style={{ animationDelay: '180ms', animationFillMode: 'both' }}
              >
                <CoworkPromptInput
                  ref={promptInputRef}
                  onSubmit={handleStartSession}
                  onStop={handleStopSession}
                  isStreaming={isStreaming}
                  disabled={isEngineReady === false && openClawStatus?.phase === 'error'}
                  placeholder={i18nService.t('coworkPlaceholder')}
                  size="large"
                  // 死路径不回显：agent 默认目录失活时换成全局默认目录（见
                  // homeWorkingDirectoryForDisplay 的注释）。
                  workingDirectory={homeWorkingDirectoryForDisplay}
                  onWorkingDirectoryChange={async (dir: string) => {
                    console.warn('[CoworkView] onWorkingDirectoryChange', { dir, currentAgentId });
                    setHomePickedFolder(dir);
                    if (currentAgentId === 'main') {
                      // 主 agent：选的目录只记在 redux（按 agentId），不写回
                      // agents.working_directory —— 数据层闸门对主 agent 恒落空，写了也没用。
                      // 发送时本轮 cwd 由 homeWorkingDirectoryForDisplay 带上，落进会话 cwd；
                      // 之后的默认目录由主进程的「上次工作目录」接棒（2026-11-28 口径）。
                      return;
                    }
                    // 数字员工：首页选中的目录写回该 agent 的 working_directory——
                    // 发送消息时 handleStartSession 会清掉"本次选中"态，写回后
                    // 该员工的下一个新对话仍带出这个目录。
                    await agentService.updateAgent(currentAgentId, { workingDirectory: dir });
                  }}
                  showFolderSelector={true}
                  showModelSelector={true}
                  showAgentSelector={true}
                  onManageSkills={() => onShowSkills?.()}
                  onManageKits={() => onShowKits?.()}
                  onGoalCommand={handleStartGoalSession}
                />
              </div>

              {/* Quick Actions */}
              {currentAgentId === 'main' ? (
                <div
                  className="cowork-home-actions relative z-0 flex w-full max-w-[800px] flex-col items-start animate-fade-in-up"
                  style={{ animationDelay: '260ms', animationFillMode: 'both' }}
                >
                  <QuickActionBar
                    actions={quickActions}
                    selectedActionId={selectedActionId}
                    onActionSelect={handleActionSelect}
                    onTopButtonClick={handleTopButtonClick}
                  />
                  {selectedAction && (
                    <div className="mt-3 w-full">
                      <PromptPanel
                        action={selectedAction}
                        onPromptSelect={handleQuickActionPromptSelect}
                      />
                    </div>
                  )}
                </div>
              ) : currentAgent?.quickCommands && currentAgent.quickCommands.length > 0 ? (
                <div
                  className="cowork-home-actions relative z-0 flex w-full max-w-[800px] flex-wrap items-center justify-start gap-1.5 animate-fade-in-up"
                  style={{ animationDelay: '260ms', animationFillMode: 'both' }}
                >
                  {currentAgent.quickCommands.map((command, index) => (
                    <button
                      key={`${command.title}-${index}`}
                      type="button"
                      onClick={() => {
                        promptInputRef.current?.setValue(command.prompt, 'template');
                        promptInputRef.current?.focus();
                      }}
                      className="group flex h-9 w-auto max-w-full items-center gap-1.5 rounded-[10px] border border-border bg-surface px-3.5 py-2 text-[13px] font-normal leading-[18px] text-black transition-colors duration-150 hover:bg-surface-raised active:scale-[0.98] dark:border-white/15 dark:bg-transparent dark:text-white dark:hover:bg-white/10"
                    >
                      <i
                        aria-hidden="true"
                        className="iconfont icon-Nw_icon_wenzi inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center"
                        style={{ fontSize: 14, lineHeight: 1 }}
                      />
                      <span className="min-w-0 truncate whitespace-nowrap">{command.title}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default CoworkView;
