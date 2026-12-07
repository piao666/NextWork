import { ChatBubbleLeftRightIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { AgentId } from '../shared/agent/constants';
import type { DistillationJob } from '../shared/agentDistillation/contracts';
import {
  APP_UPDATE_HEARTBEAT_INTERVAL_MS,
  APP_UPDATE_POLL_INTERVAL_MS,
  type AppUpdateInfo,
  type AppUpdateRuntimeState,
  AppUpdateStatus,
  isManualDownloadUrl,
} from '../shared/appUpdate/constants';
import { replaceUserVisibleEngineBrandText } from '../shared/branding/openClawBrandText';
import {
  LibraryNavigationEvent,
  LibrarySourceFilter,
} from '../shared/library/constants';
import type { LibrarySessionRef } from '../shared/library/types';
import { ProviderAuthType, ProviderName, ProviderRegistry } from '../shared/providers';
import AgentDistillationJobs from './components/agent/AgentDistillationJobs';
import AgentsView from './components/agent/AgentsView';
import DistillationSuccessToast from './components/agent/DistillationSuccessToast';
import { DEFAULT_SIDEBAR_WIDTH } from './components/agentSidebar/constants';
import ForceExitDialog from './components/commandDispatcher/ForceExitDialog';
import { CoworkView } from './components/cowork';
import { CoworkShortcutDirection, CoworkUiEvent } from './components/cowork/constants';
import EngineFailureOverlay from './components/cowork/EngineFailureOverlay';
import EngineStartupWarningNotice from './components/cowork/EngineStartupWarningNotice';
import { useEnterpriseLogo } from './components/EnterpriseLogo';
import LibraryView from './components/library/LibraryView';
import { LoginView } from './components/login';
import NewUserOnboardingOverlay, {
  NewUserOnboardingStep,
  type NewUserOnboardingStep as NewUserOnboardingStepType,
} from './components/NewUserOnboardingOverlay';
import { ScheduledTasksView } from './components/scheduledTasks';
import Settings, { type SettingsOpenOptions } from './components/Settings';
import AccountSecuritySuccessToast from './components/settings/AccountSecuritySuccessToast';
import Sidebar from './components/Sidebar';
// import { SitesView } from './components/sites'; // [网站功能已注释]
import { SkillsAndConnectorsView, SkillsConnectorsSection } from './components/skillsAndConnectors';
import SkinBackdrop, { SkinBackdropVariant } from './components/skin/SkinBackdrop';
import SkinPresentationScope from './components/skin/SkinPresentationScope';
import Toast, { type ToastEventDetail } from './components/Toast';
import AppUpdateBadge from './components/update/AppUpdateBadge';
import AppUpdateBlockingPanel from './components/update/AppUpdateBlockingPanel';
import AppUpdateCard from './components/update/AppUpdateCard';
import { formatAppUpdateError } from './components/update/appUpdateErrorText';
import AppUpdateInstallConfirmDialog from './components/update/AppUpdateInstallConfirmDialog';
import AppUpdateInteractionOverlay from './components/update/AppUpdateInteractionOverlay';
import {
  isAppUpdateInteractionBlockingStatus,
  shouldBlockAppInteractionForUpdate,
} from './components/update/appUpdateInteractionState';
import AppUpdateModal from './components/update/AppUpdateModal';
import { shouldShowAppUpdateNotice } from './components/update/appUpdateNoticeState';
import WelcomeDialog from './components/WelcomeDialog';
import WindowsAppTitleBar from './components/window/WindowsAppTitleBar';
import WindowTitleBar from './components/window/WindowTitleBar';
import WorkshopView, { prefetchWorkshopHistory, prefetchWorkshopList } from './components/workshop/WorkshopView';
import { shouldRefreshAfterHistoryScan } from '../shared/skills/workshop';
import { defaultConfig, getProviderDisplayName, ShortcutAction } from './config';
import { SkinProvider } from './providers/SkinProvider';
import { agentService } from './services/agent';
import type { ApiConfig } from './services/api';
import { apiService } from './services/api';
import { authService } from './services/auth';
import { commandDispatcherService } from './services/commandDispatcher';
import { configService } from './services/config';
import { coworkService } from './services/cowork';
import { beginEmployeeMarketTiming } from './services/employeeMarketPerformance';
import { type EmployeeProtocolOpenRequest, employeeProtocolService } from './services/employeeProtocol';
import { i18nService } from './services/i18n';
import {
  beginLatestAsyncRequest,
  invalidateLatestAsyncRequest,
  isLatestAsyncRequest,
} from './services/latestAsyncRequest';
import { installOfficeAgentBridges } from './services/office/officeFormats';
import { scheduledTaskService } from './services/scheduledTask';
import { matchesShortcut, matchesShortcutWhileEditing } from './services/shortcuts';
import { skillService } from './services/skill';
import { themeService } from './services/theme';
import { applyTypographyPreferences } from './services/typography';
import { RootState, store } from './store';
import {
  selectCurrentSessionId,
  selectHasRunningCoworkSessions,
} from './store/selectors/coworkSelectors';
import { openArtifactPreviewTab } from './store/slices/artifactSlice';
import {
  clearDraftAttachments,
  clearDraftSelectedTextSnippets,
  setCurrentSession,
  setDraftCollaborationMode,
  setDraftKitIds,
  setDraftPrompt,
} from './store/slices/coworkSlice';
import { setActiveKitIds } from './store/slices/kitSlice';
import { setAvailableModels, setDefaultSelectedModel } from './store/slices/modelSlice';
import { clearSelection } from './store/slices/quickActionSlice';
import { setSkills } from './store/slices/skillSlice';
import { CoworkCollaborationMode } from './types/cowork';

const AGENT_TASK_SLOT_SHORTCUT_ACTIONS = [
  ShortcutAction.OpenAgentTask1,
  ShortcutAction.OpenAgentTask2,
  ShortcutAction.OpenAgentTask3,
  ShortcutAction.OpenAgentTask4,
  ShortcutAction.OpenAgentTask5,
  ShortcutAction.OpenAgentTask6,
  ShortcutAction.OpenAgentTask7,
  ShortcutAction.OpenAgentTask8,
  ShortcutAction.OpenAgentTask9,
] as const;

const SETTINGS_TAB_SHORTCUT_ACTIONS: Array<{
  action: ShortcutAction;
  initialTab: NonNullable<SettingsOpenOptions['initialTab']>;
}> = [
  { action: ShortcutAction.OpenSettingsGeneral, initialTab: 'general' },
  { action: ShortcutAction.OpenSettingsAppearance, initialTab: 'appearance' },
  { action: ShortcutAction.OpenSettingsAgentEngine, initialTab: 'coworkAgentEngine' },
  { action: ShortcutAction.OpenSettingsModel, initialTab: 'model' },
  { action: ShortcutAction.OpenSettingsIm, initialTab: 'im' },
  { action: ShortcutAction.OpenSettingsBrowser, initialTab: 'browserWebAccess' },
  { action: ShortcutAction.OpenSettingsEmail, initialTab: 'email' },
  { action: ShortcutAction.OpenSettingsMemory, initialTab: 'coworkMemory' },
  { action: ShortcutAction.OpenSettingsDreaming, initialTab: 'coworkDreaming' },
  { action: ShortcutAction.OpenSettingsPlugins, initialTab: 'plugins' },
  { action: ShortcutAction.OpenSettingsKnowledgeBase, initialTab: 'knowledgeBase' },
  { action: ShortcutAction.OpenSettingsShortcuts, initialTab: 'shortcuts' },
  { action: ShortcutAction.OpenSettingsAbout, initialTab: 'about' },
];

type NewUserOnboardingCompletionSource = 'skip' | 'next' | 'start_experience';

const ENABLE_OFFICIAL_FIRST_RUN_WELCOME = false;

interface CoworkOpenOptions {
  prefillPrompt?: string;
}

/** Used for config + i18n init; longer on Windows where main-process IPC can stall during cold start. */
const INIT_STEP_TIMEOUT_MS_WINDOWS = 24_000;
const INIT_STEP_TIMEOUT_MS_DEFAULT = 16_000;
/** Field evidence (2026-08): early renderer↔main invokes can stall ~25-30s and
 * then recover, so retries with fresh invokes rescue startup where a single
 * long timeout cannot. */
const INIT_STEP_RETRY_TIMEOUT_MS = 8_000;
const INIT_CONFIG_MAX_ATTEMPTS = 3;
const INIT_AUTO_RETRY_DELAY_MS = 8_000;
const INIT_AUTO_RETRY_MAX = 2;
const INIT_CONFIG_REPAIR_DELAY_MS = 15_000;
const INIT_CONFIG_REPAIR_MAX = 4;
const INIT_REQUIRED_GATE_MAX_ATTEMPTS = 2;

export const InitPassMode = {
  Startup: 'startup',
  Retry: 'retry',
  Repair: 'repair',
} as const;
export type InitPassMode = typeof InitPassMode[keyof typeof InitPassMode];

const logAppUpdateRendererLifecycle = (
  message: string,
  level: 'debug' | 'warn' = 'debug',
): void => {
  if (level === 'warn') {
    console.warn(`[AppUpdate] ${message}`);
  } else {
    console.debug(`[AppUpdate] ${message}`);
  }
  try {
    window.electron?.log?.fromRenderer?.(level, 'AppUpdate', message);
  } catch {
    // Best-effort diagnostic only.
  }
};

const App: React.FC = () => {
  const electronApi = window.electron;
  const platform = electronApi?.platform ?? 'unknown';
  const [showSettings, setShowSettings] = useState(false);
  const [showLoginView, setShowLoginView] = useState(false);
  const [welcomeLoginPending, setWelcomeLoginPending] = useState(false);
  const [settingsOptions, setSettingsOptions] = useState<SettingsOpenOptions & { requestId: number }>({ requestId: 0 });
const [mainView, setMainView] = useState<'cowork' | 'skills' | 'scheduledTasks' | 'kits' | 'mcp' | 'agents' | 'sites' | 'library' | 'workshop'>('cowork');
  const [agentsMarketOpenRequestId, setAgentsMarketOpenRequestId] = useState(0);
  const [recentDistillationJob, setRecentDistillationJob] = useState<DistillationJob | null>(null);
  const [distillationSuccessJob, setDistillationSuccessJob] = useState<DistillationJob | null>(null);
  const dismissDistillationSuccess = useCallback(() => setDistillationSuccessJob(null), []);
  const [libraryNavigationRequest, setLibraryNavigationRequest] = useState<{
    source: LibrarySourceFilter;
    requestId: number;
  }>({
    source: LibrarySourceFilter.Local,
    requestId: 0,
  });
  const [isInitialized, setIsInitialized] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [initErrorDetail, setInitErrorDetail] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastSuccess, setToastSuccess] = useState(false);
  const [accountSecuritySuccessMessage, setAccountSecuritySuccessMessage] = useState<string | null>(null);
  const closeAccountSecuritySuccess = useCallback(() => setAccountSecuritySuccessMessage(null), []);
  const [, forceLanguageRefresh] = useState(0);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateRuntimeState>({
    status: AppUpdateStatus.Idle,
    source: null,
    info: null,
    progress: null,
    readyFilePath: null,
    readyFileHash: null,
    errorMessage: null,
  });
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [showUpdateInstallConfirm, setShowUpdateInstallConfirm] = useState(false);
  const [isUserInitiatedUpdateFlowActive, setIsUserInitiatedUpdateFlowActive] = useState(false);
  const [privacyAgreed, setPrivacyAgreed] = useState<boolean | null>(null);
  const [newUserOnboardingStep, setNewUserOnboardingStep] =
    useState<NewUserOnboardingStepType>(NewUserOnboardingStep.NewTask);
  const [isNewUserOnboardingDismissed, setIsNewUserOnboardingDismissed] = useState(false);
  const [enterpriseConfig, setEnterpriseConfig] = useState<{
    ui?: Record<string, 'hide' | 'disable' | 'readonly'>;
    disableUpdate?: boolean;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pendingEmployeeProtocolRequestRef = useRef<EmployeeProtocolOpenRequest | null>(null);
  const askAiFocusTimerRef = useRef<number | null>(null);
  const hasInitialized = useRef(false);
const initPassRunningRef = useRef(false);
  const initRetryTimerRef = useRef<number | null>(null);
  const initAutoRetryCountRef = useRef(0);
  const initRepairCountRef = useRef(0);
  const requiredStartupGatesReadyRef = useRef(false);
  const coreStartupServicesInitializedRef = useRef(false);
  const enterpriseGateRequestIdRef = useRef(0);
  const privacyGateRequestIdRef = useRef(0);
  const previousUpdateStatusRef = useRef<AppUpdateRuntimeState['status']>(AppUpdateStatus.Idle);
  const isUserInitiatedUpdateFlowActiveRef = useRef(false);
  const dispatch = useDispatch();
  const defaultSelectedModel = useSelector((state: RootState) => state.model.defaultSelectedModel);
  const currentSessionId = useSelector(selectCurrentSessionId);
  const isPortalLoggedIn = useSelector((state: RootState) => state.auth.isLoggedIn);
  const authUser = useSelector((state: RootState) => state.auth.user);
  const isCustomLoggedIn = useSelector((state: RootState) => state.login.isLoggedIn);
  const enterpriseLoginUser = useSelector((state: RootState) => state.login.userInfo);
  const logoutNotice = useSelector((state: RootState) => state.login.logoutNotice);
  const isLoggedIn = isPortalLoggedIn || isCustomLoggedIn;

  const { logoUrl, systemName } = useEnterpriseLogo();
  const [appVersion, setAppVersion] = useState('');
  const isWindows = platform === 'win32';

  useEffect(() => {
    let isActive = true;
    const refreshSkills = async () => {
      const skills = await skillService.loadSkills();
      if (isActive) dispatch(setSkills(skills));
    };

    // 插件技能 id 不再在启动期就发（2026-09-24）：这个 IPC 要经网关查 skills.status，
    // 而它过去跟着 App 挂载走 —— 网关因此抢在主进程 startup 配置同步之前被 fork，
    // 那一炮缺 openclaw.json 引用的密钥，紧随其后的同步必判 envChanged，把刚 ready 的
    // 网关整杀重启（冷启动实测白丢一整次引擎启动）。现在本地技能列表先出，等引擎
    // running 后再补刷一次（引擎重启后会再补一次）；上游 2026.9.23 main 也已把同一个
    // 调用从启动路径挪走（放进技能管理面板，用户打开时才查）。主进程侧另有同名闸。
    void refreshSkills();
    let wasEngineReady = false;
    const unsubscribeEngineStatus = coworkService.onOpenClawEngineStatus((status) => {
      // 只认 running：引擎构造完就是 ready（运行时组件在位，网关还没 fork），那时
      // 主进程的闸会拒掉这次刷新。
      const engineReady = status?.phase === 'running';
      if (!engineReady) {
        wasEngineReady = false;
        return;
      }
      if (wasEngineReady) return;
      wasEngineReady = true;
      void window.electron.skills.refreshPluginSkillIds()
        .catch(() => undefined)
        .then(refreshSkills);
      // 进化工坊提案列表预热（2026-10-25）：引擎 ready 后台拉一次进缓存，
      // 用户打开工坊时瞬开。与上面 refreshPluginSkillIds 同一模式（ready 边沿触发一次），
      // 失败静默（下次引擎 ready / 用户打开工坊时自然重试），不 await。
      // 【2026-12-01】「已审阅」统计一并预热，理由同下（扫描完成那处）。
      void prefetchWorkshopList();
      void prefetchWorkshopHistory();
    });
    const unsubscribe = skillService.onSkillsChanged(() => { void refreshSkills(); });
    // 【2026-10-31】引擎 cron 自动扫描完成 → 工坊页没开着也要把缓存追上：主进程把
    // skill-history-scan 的 finished 事件转发过来了，收到就预热一次列表缓存，用户下次
    // 进工坊看到的就是扫描后的新数据（真机现场：页面没开期间引擎扫出新提案，缓存停在
    // 上一次）。prefetch 只写缓存不碰 React 状态，与上面 ready 边沿的预热同一口径；
    // 失败静默。放在 effect 体内、引擎状态回调**外面**：订阅跟 App 生命周期走，
    // 不能跟着 ready 边沿走（引擎每重启一次就重复挂一个监听器）。
    // 【2026-12-01】「已审阅 N 个会话」的统计也在这里追上：它只会在扫描后变，
    // 扫描完成事件就是它唯一的变更信标，收到就把快照刷新 —— 用户下次进工坊
    // 第一帧看到的就是扫描后的新数字，不用等 historyStatus 往返。
    // 【2026-12-04 方案 A】空转扫描不预热：事件带上本次扫描的增量，三个数都是 0 说明
    // 这次既没审会话也没出提案，列表与统计都不会变。此前无论有没有实际工作都预热一次，
    // 测试机 13 个工作区 × 1 分钟周期时平均每 4~5 秒就打一次列表请求。判定统一走
    // `shouldRefreshAfterHistoryScan`（引擎没给数字 = 未知 = 照旧刷新），与工坊页同一口径。
    const unsubscribeScanFinished = window.electron.skillWorkshop.onHistoryScanFinished((scan) => {
      if (!shouldRefreshAfterHistoryScan(scan)) return;
      void prefetchWorkshopList();
      void prefetchWorkshopHistory();
    });
    return () => {
      isActive = false;
      unsubscribe();
      unsubscribeEngineStatus();
      unsubscribeScanFinished();
    };
  }, [dispatch]);

  /**
   * 【2026-11-01 用户定案（终版），取代 2026-10-27 的「进工坊页就触发」口径】
   * 原话：「没有进工坊页的条件，触发扫描只有打开自进化开关和定时扫描」。
   *
   * 扫描触发点全应用只有两个：① 拨开自主进化开关那一刻（WorkshopView 的 commitAutonomous）；
   * ② 引擎侧 cron 定时（historyScanIntervalDays，见引擎 skill-history-scan-monitor.ts）。
   *
   * 历史沿革：这里先删过「跨页面常驻循环扫描」（2026-10-27，用户否决「背着我不停扫」），
   * 后来「进工坊页补一枪」也于 2026-11-01 删除（同一条定案）。本文件不再承载任何扫描触发。
   *
   * ⚠️ **别往这里加回定时器或进页面触发**：现口径下扫描节奏的唯一来源是引擎 cron。
   */

  // Office 编辑器 MCP 工具（lobster-excel / lobster-word / lobster-ppt）的渲染端应答。
  // 主进程把 excel_read 等调用经 IPC 转发到这里由实时编辑器处理；不装监听则每次调用都空等到超时。
  useEffect(() => installOfficeAgentBridges(), []);

  useEffect(() => {
    let cancelled = false;
    void window.electron.appInfo.getVersion()
      .then((version) => {
        if (!cancelled) setAppVersion(version.trim());
      })
      .catch((error) => {
        console.warn('[App] failed to load application version:', error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const isLoginRequired = enterpriseConfig?.ui?.login !== 'hide' && !isLoggedIn;
  const isUpdateInteractionBlocked = shouldBlockAppInteractionForUpdate(
    isUserInitiatedUpdateFlowActive,
    appUpdateState.status,
  );
  // Show the onboarding as soon as login completes — do NOT gate it on the
  // engine startup overlay (~20s cold start); the app shell and the sidebar
  // targets the spotlight points at are interactive well before the engine.
  const shouldShowNewUserOnboarding =
    privacyAgreed === false
    && !isNewUserOnboardingDismissed
    && isLoggedIn
    && !isUpdateInteractionBlocked;

  useEffect(() => {
    if (!shouldShowNewUserOnboarding) return;
    console.log(`[Onboarding] showing new user onboarding step=${newUserOnboardingStep}`);
    setMainView('cowork');
    setIsSidebarCollapsed(false);
  }, [newUserOnboardingStep, shouldShowNewUserOnboarding]);

  const waitWithTimeout = useCallback(
    async <T,>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
      return await new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        promise.then(
          (value) => {
            window.clearTimeout(timer);
            resolve(value);
          },
          (error) => {
            window.clearTimeout(timer);
            reject(error);
          }
        );
      });
    },
    []
  );

// 初始化应用
  const applyConfigToApp = useCallback((log?: (label: string) => void) => {
    const config = configService.getConfig();
    applyTypographyPreferences(config);
    const apiConfig: ApiConfig = {
      apiKey: config.api.key,
      baseUrl: config.api.baseUrl,
    };
    apiService.setConfig(apiConfig);

    const providerModels: { id: string; name: string; provider?: string; providerKey?: string; openClawProviderId?: string; supportsImage?: boolean }[] = [];
    if (config.providers) {
      Object.entries(config.providers).forEach(([providerName, providerConfig]) => {
        if (providerConfig.enabled && providerConfig.models) {
          const openClawProviderId = ProviderRegistry.getOpenClawProviderIdForConfig(providerName, providerConfig);
          if (providerName === ProviderName.Minimax && providerConfig.authType === ProviderAuthType.OAuth) {
            log?.('MiniMax OAuth provider resolved to OpenClaw minimax-portal');
          }
          providerConfig.models.forEach((model: { id: string; name: string; supportsImage?: boolean }) => {
            providerModels.push({
              id: model.id,
              name: model.name,
              provider: getProviderDisplayName(providerName, providerConfig),
              providerKey: providerName,
              openClawProviderId,
              supportsImage: model.supportsImage ?? false,
            });
          });
        }
      });
    }
    dispatch(setAvailableModels(providerModels));
    if (providerModels.length > 0) {
      const allModels = store.getState().model.availableModels;
      const preferredModel = allModels.find(
        model => model.id === config.model.defaultModel
          && (!config.model.defaultModelProvider || model.providerKey === config.model.defaultModelProvider)
      ) ?? allModels[0];
      dispatch(setDefaultSelectedModel(preferredModel));
    }
    return providerModels;
  }, [dispatch]);

  const runInitPassRef = useRef<(mode: InitPassMode) => void>(() => {});

  const runInitPass = useCallback(async (mode: InitPassMode): Promise<void> => {
    if (initPassRunningRef.current) {
      return;
    }
    initPassRunningRef.current = true;
    if (initRetryTimerRef.current !== null) {
      window.clearTimeout(initRetryTimerRef.current);
      initRetryTimerRef.current = null;
    }

    const t0 = performance.now();
    const log = (level: 'info' | 'error', label: string) => {
      const elapsed = Math.round(performance.now() - t0);
      const msg = `initializeApp: ${label} (+${elapsed}ms)`;
      if (level === 'error') {
        console.error(`[App] ${msg}`);
      } else {
        console.info(`[App] ${msg}`);
      }
      try { window.electron?.log?.fromRenderer?.(level, 'App', msg); } catch { /* preload may not expose this yet */ }
    };
    const mark = (label: string) => log('info', label);
    const markError = (label: string) => log('error', label);

    const scheduleNextPass = (nextMode: InitPassMode, delayMs: number) => {
      initRetryTimerRef.current = window.setTimeout(() => {
        initRetryTimerRef.current = null;
        runInitPassRef.current(nextMode);
      }, delayMs);
    };

    // Runs one init step; retries issue a FRESH invoke because a timed-out
    // promise is left running (its late completion must stay harmless).
    const runStep = async (
      label: string,
      run: () => Promise<unknown>,
      opts: { attempts: number; firstTimeoutMs: number },
    ): Promise<boolean> => {
      for (let attempt = 1; attempt <= opts.attempts; attempt++) {
        const timeoutMs = attempt === 1 ? opts.firstTimeoutMs : INIT_STEP_RETRY_TIMEOUT_MS;
        try {
          await waitWithTimeout(run(), timeoutMs, label);
          if (attempt > 1) {
            mark(`${label} recovered on attempt ${attempt}`);
          }
          return true;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          markError(`${label} attempt ${attempt}/${opts.attempts} failed: ${msg}`);
        }
      }
      return false;
    };

    const finishShell = (providerModelCount: number, readyLabel: string) => {
      if (!requiredStartupGatesReadyRef.current) {
        throw new Error('Required privacy and enterprise startup gates are unresolved.');
      }
      setIsInitialized(true);
      setInitError(null);
      mark(readyLabel);
      // The main shell is now interactive. Engine startup runs in parallel and
      // must NOT gate this — the conversation view is usable immediately, engine
      // warms up in the background.
      const readyElapsed = Math.round(performance.now() - t0);
      console.log(`[CoworkStartTiming] main shell interactive at +${readyElapsed}ms (providerModels=${providerModelCount})`);
    };

    try {
      mark(`start (mode=${mode})`);
      document.documentElement.classList.add(`platform-${window.electron.platform}`);

      const initTimeoutMs =
        window.electron.platform === 'win32'
          ? INIT_STEP_TIMEOUT_MS_WINDOWS
          : INIT_STEP_TIMEOUT_MS_DEFAULT;
      const isRepair = mode === InitPassMode.Repair;

      // Privacy consent and enterprise UI policy are authorization gates, not
      // optional startup data. Resolve them before any degraded/default-config
      // path can expose the application shell. Both calls run in parallel and
      // use fresh IPC invokes on retry to recover from an early renderer/main
      // handshake stall.
      if (!requiredStartupGatesReadyRef.current) {
        const [enterpriseReady, privacyReady] = await Promise.all([
          runStep('enterprise.getConfig', async () => {
            const requestId = beginLatestAsyncRequest(enterpriseGateRequestIdRef);
            const config = await window.electron.enterprise.getConfig();
            if (!isLatestAsyncRequest(enterpriseGateRequestIdRef, requestId)) return;
            setEnterpriseConfig(config);
          }, {
            attempts: INIT_REQUIRED_GATE_MAX_ATTEMPTS,
            firstTimeoutMs: INIT_STEP_RETRY_TIMEOUT_MS,
          }),
          runStep('privacy check', async () => {
            const requestId = beginLatestAsyncRequest(privacyGateRequestIdRef);
            const agreed = await window.electron.store.get('privacy_agreed');
            if (!isLatestAsyncRequest(privacyGateRequestIdRef, requestId)) return;
            setPrivacyAgreed(agreed === true);
          }, {
            attempts: INIT_REQUIRED_GATE_MAX_ATTEMPTS,
            firstTimeoutMs: INIT_STEP_RETRY_TIMEOUT_MS,
          }),
        ]);
        if (!enterpriseReady || !privacyReady) {
          throw new Error(
            `Required startup gates unavailable (enterprise=${enterpriseReady}, privacy=${privacyReady}).`,
          );
        }
        requiredStartupGatesReadyRef.current = true;
        mark('required privacy and enterprise gates done');
      }

      mark('configService.init begin');
      const configReady = await runStep('configService.init', () => configService.init(), {
        attempts: isRepair ? 2 : INIT_CONFIG_MAX_ATTEMPTS,
        firstTimeoutMs: isRepair ? INIT_STEP_RETRY_TIMEOUT_MS : initTimeoutMs,
      });

      if (!configReady) {
        if (isRepair) {
          if (initRepairCountRef.current < INIT_CONFIG_REPAIR_MAX) {
            initRepairCountRef.current += 1;
            markError(`config repair still failing — retry ${initRepairCountRef.current}/${INIT_CONFIG_REPAIR_MAX} in ${INIT_CONFIG_REPAIR_DELAY_MS}ms`);
            scheduleNextPass(InitPassMode.Repair, INIT_CONFIG_REPAIR_DELAY_MS);
          } else {
            markError('config repair attempts exhausted — app keeps default config until next launch');
          }
          return;
        }
        // Keep the application usable on defaults while a background pass
        // repairs persisted config. Core services still initialize below so
        // auth/listeners and scheduled tasks are never skipped.
        markError('configService.init unavailable — starting with default config, background repair scheduled');
        initRepairCountRef.current = 1;
      } else {
        mark('configService.init done');
      }

      if (isRepair) {
        const repairedModels = applyConfigToApp(mark);
        const repairedConfig = configService.getConfig();
        themeService.setTheme(repairedConfig.theme);
        i18nService.setLanguage(repairedConfig.language, { persist: false });
        mark(`config repaired and applied (${repairedModels.length} provider models)`);
        return;
      }

      if (!coreStartupServicesInitializedRef.current) {
        themeService.initialize();
        mark('themeService done');

        mark('i18nService.initialize begin');
        const i18nReady = await runStep('i18nService.initialize', () => i18nService.initialize(), {
          // Keep one invocation alive after a timeout. Starting a concurrent
          // locale initialization would let late IPC results race each other.
          attempts: 1,
          firstTimeoutMs: initTimeoutMs,
        });
        mark(i18nReady ? 'i18nService.initialize done' : 'i18nService.initialize degraded — using persisted language hint');

        // Single attempt: authService.init() re-entry tears down listeners, so a
        // concurrent retry could stack them; its in-flight run self-completes
        // once IPC recovers.
        mark('authService.init begin');
        const authReady = await runStep('authService.init', () => authService.init(), {
          attempts: 1,
          firstTimeoutMs: INIT_STEP_RETRY_TIMEOUT_MS,
        });
        mark(authReady ? 'authService.init done' : 'authService.init pending (auth restore completes in background)');
        coreStartupServicesInitializedRef.current = true;
      }

      const providerModels = applyConfigToApp(mark);
      mark('model resolution done');

      finishShell(
        providerModels.length,
        configReady ? 'shell ready' : 'shell ready (degraded: default config)',
      );

      void waitWithTimeout(scheduledTaskService.init(), 5000, 'scheduledTaskService.init').catch((error) => {
        console.error('[App] initializeApp: scheduledTaskService.init failed:', error);
      });

      // Registers WebSocket command-dispatch forwarding and the KICK_OFFLINE
      // logout listener; safe to run after authService.init either way.
      commandDispatcherService.init();

      if (!configReady) {
        // Schedule only after the startup pass releases its in-flight guard;
        // otherwise a slow core-service init can consume and lose the timer.
        scheduleNextPass(InitPassMode.Repair, INIT_CONFIG_REPAIR_DELAY_MS);
      }

    } catch (error) {
      const elapsed = Math.round(performance.now() - t0);
      const msg = error instanceof Error ? error.message : String(error);
      const detail = `initializeApp FAILED after ${elapsed}ms (mode=${mode}): ${msg}`;
      console.error(`[App] ${detail}`);
      try { window.electron?.log?.fromRenderer?.('error', 'App', detail); } catch { /* best-effort */ }
      if (mode === InitPassMode.Repair) {
        // The shell is already up in degraded mode — never replace it with the
        // error page from a background pass.
        return;
      }
      setInitErrorDetail(detail);
      setInitError(i18nService.t('initializationError'));
      setIsInitialized(true);
      if (initAutoRetryCountRef.current < INIT_AUTO_RETRY_MAX) {
        initAutoRetryCountRef.current += 1;
        markError(`scheduling automatic init retry ${initAutoRetryCountRef.current}/${INIT_AUTO_RETRY_MAX} in ${INIT_AUTO_RETRY_DELAY_MS}ms`);
        // Retries silently behind the error page; success swaps straight into
        // the app without flashing the loading screen.
        scheduleNextPass(InitPassMode.Retry, INIT_AUTO_RETRY_DELAY_MS);
      }
    } finally {
      initPassRunningRef.current = false;
    }
  }, [applyConfigToApp, waitWithTimeout]);

  useEffect(() => {
    runInitPassRef.current = (mode: InitPassMode) => { void runInitPass(mode); };
  }, [runInitPass]);

  useEffect(() => {
    if (hasInitialized.current) {
      return;
    }
    hasInitialized.current = true;
    void runInitPass(InitPassMode.Startup);
  }, [runInitPass]);

  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => {
      forceLanguageRefresh((prev) => prev + 1);
    });
    return () => {
      unsubscribe();
    };
  }, [electronApi?.githubCopilot]);

  // 2026-11-04：fetchProfileSummary（GetProfileSummary）整链已删——后端不存在该接口，
  // 我们没有积分明细功能，authUser 变化时无需再拉积分概要。

  // Listen for Copilot token auto-refresh events from the main process
  useEffect(() => {
    if (!electronApi?.githubCopilot) return;
    const removeListener = electronApi.githubCopilot.onTokenUpdated(({ token, baseUrl }) => {
      console.log('[App] received Copilot token update from main process');
      apiService.setProviderRuntimeCredential(ProviderName.Copilot, {
        apiKey: token,
        ...(baseUrl ? { baseUrl } : {}),
      });
    });
    return removeListener;
  }, [electronApi?.githubCopilot]);

  // Network status monitoring
  useEffect(() => {
    const handleOnline = () => {
      console.log('[Renderer] Network online');
      electronApi?.networkStatus?.send('online');
    };

    const handleOffline = () => {
      console.log('[Renderer] Network offline');
      electronApi?.networkStatus?.send('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [electronApi?.networkStatus]);

  useEffect(() => {
    if (!isInitialized || !defaultSelectedModel?.id) return;
    const config = configService.getConfig();
    if (
      config.model.defaultModel === defaultSelectedModel.id
      && (config.model.defaultModelProvider ?? '') === (defaultSelectedModel.providerKey ?? '')
    ) {
      return;
    }
    void configService.updateConfig({
      model: {
        ...config.model,
        defaultModel: defaultSelectedModel.id,
        defaultModelProvider: defaultSelectedModel.providerKey,
      },
    });
  }, [isInitialized, defaultSelectedModel?.id, defaultSelectedModel?.providerKey]);

  const handleShowSettings = useCallback((options?: SettingsOpenOptions) => {
    setSettingsOptions((current) => ({
      initialTab: options?.initialTab,
      notice: options?.notice,
      noticeI18nKey: options?.noticeI18nKey,
      noticeExtra: options?.noticeExtra,
      requestId: current.requestId + 1,
    }));
    setShowSettings(true);
  }, []);

  const handleShowSkills = useCallback(() => {
    setMainView('skills');
  }, []);

  const handleShowCowork = useCallback((options?: CoworkOpenOptions) => {
    const prefillPrompt = options?.prefillPrompt?.trim();
    if (prefillPrompt) {
      coworkService.clearSession({ restoreAgentSkills: true });
      dispatch(clearSelection());
      dispatch(setDraftCollaborationMode({
        draftKey: '__home__',
        mode: CoworkCollaborationMode.Default,
      }));
      dispatch(setDraftPrompt({ sessionId: '__home__', draft: prefillPrompt }));
    }
    setMainView('cowork');
    if (prefillPrompt) {
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
          detail: { resetCollaborationMode: true, text: prefillPrompt },
        }));
      }, 50);
    }
  }, [dispatch]);

  const handleShowScheduledTasks = useCallback(() => {
    setMainView('scheduledTasks');
  }, []);

  const handleShowMcp = useCallback(() => {
    setMainView('mcp');
  }, []);

  // 技能/连接器/专家套件合并页：内部 tab 切换在 skills/mcp/kits 三个 mainView 值间映射，
  // 保持既有视图状态与快捷键(OpenMcp/OpenKits)不受影响。
  const handleSkillsConnectorsSectionChange = useCallback((section: SkillsConnectorsSection) => {
    if (section === SkillsConnectorsSection.Connectors) {
      handleShowMcp();
    } else if (section === SkillsConnectorsSection.Kits) {
      setMainView('kits');
    } else {
      handleShowSkills();
    }
  }, [handleShowMcp, handleShowSkills]);

const handleShowAgents = useCallback(() => {
    if (mainView !== 'agents') beginEmployeeMarketTiming();
    setMainView('agents');
  }, [mainView]);

  // 进化工坊（技能自进化）：跟「数字分身」「我的文件」同级的主视图，不是浮层弹窗
  // （设计稿 23/26 都是铺满内容区的独立界面，左侧边栏一直可见）。
  const handleShowWorkshop = useCallback(() => {
    setMainView('workshop');
  }, []);

  /**
   * 进化工坊「调整它」需要一个会话承载引擎起的修订 run（引擎侧 requestRevision 的
   * sessionKey 必填，它会把请求转发进 chat.send）。
   * 有当前会话就复用；没有就建一个直连会话。
   *
   * 【2026-10-28 改】**建完会话不再切视图**，用户留在工坊。用户原话：
   * 「这块我们修改的时候，结果他不是自动发送对话了么？然后还切换到了对话弹出里面了？
   *   ……我这块 message，弹出人家看不到」。
   * 为什么那条 message 看不到：`Toast` 是 `WorkshopView` 内部渲染的（见该文件末尾的
   * `<Toast/>`），而本文件对工坊是 `mainView === 'workshop' ? <WorkshopView/> : <CoworkView/>`
   * 的**条件渲染** —— 一 `setMainView('cowork')`，WorkshopView 当场卸载，
   * `handleSubmitRevision` 里那句「技能已修改！」跟着整个消失，用户什么都没看着就被踢到对话页。
   * 现在：会话照建、`setCurrentSession` 照发（左侧会话列表会选中它，用户想看 agent 怎么改
   * 就自己点过去），只是**不碰 `mainView`**。修订 run 在后台照跑，切回工坊时列表已刷新。
   * ⚠️ 别把 `setMainView('cowork')` 加回来「顺手带用户看一眼」——那正是这条 toast 消失的原因。
   */
  const handleResolveRevisionSession = useCallback(
    async (proposalTitle: string): Promise<string | null> => {
      if (currentSessionId) return currentSessionId;
      const session = await coworkService.createDirectSession({
        prompt: '',
        title: `调整技能提案：${proposalTitle}`.slice(0, 80),
        // 修订会话不承载首轮用户消息（引擎起 agent run 生成新版本），标题已给全；
        // 不带这个口会被主进程的空 prompt 校验拒掉 —— 那条「请先在对话里发起一次
        // 会话再试」的报错就是这么来的（2026-10-25 真机实测，App 侧一直传空串）。
        allowEmptyPrompt: true,
      });
      if (!session) return null;
      dispatch(setCurrentSession(session));
      return session.id;
    },
    [currentSessionId, dispatch],
  );

  // [网站功能已注释] handleShowSites
  // const handleShowSites = useCallback(() => {
  //   setMainView('sites');
  // }, []);

  const handleShowLibrary = useCallback(() => {
    setLibraryNavigationRequest(current => ({
      source: LibrarySourceFilter.Local,
      requestId: current.requestId + 1,
    }));
    setMainView('library');
  }, []);

  useEffect(() => {
    const handleOpenCloudLibrary = (): void => {
      setLibraryNavigationRequest(current => ({
        source: LibrarySourceFilter.Cloud,
        requestId: current.requestId + 1,
      }));
      setMainView('library');
    };
    window.addEventListener(LibraryNavigationEvent.OpenCloud, handleOpenCloudLibrary);
    return () => {
      window.removeEventListener(LibraryNavigationEvent.OpenCloud, handleOpenCloudLibrary);
    };
  }, []);

  const handleOpenLibrarySession = useCallback((session: LibrarySessionRef) => {
    setMainView('cowork');
    void coworkService.loadSession(session.sessionId).then(loaded => {
      if (!loaded || !session.sessionArtifactId) return;
      dispatch(openArtifactPreviewTab({
        sessionId: session.sessionId,
        artifactId: session.sessionArtifactId,
      }));
    });
  }, [dispatch]);

  const handleShowKits = useCallback(() => {
    setMainView('kits');
  }, []);

  const openHomeWithKit = useCallback((kitId: string, text?: string) => {
    dispatch(setActiveKitIds([kitId]));
    agentService.switchAgent(AgentId.Main);
    coworkService.clearSession({ restoreAgentSkills: true });
    dispatch(clearSelection());
    if (text !== undefined) {
      dispatch(setDraftCollaborationMode({
        draftKey: '__home__',
        mode: CoworkCollaborationMode.Default,
      }));
      // Set the draft prompt before switching view, so that when CoworkPromptInput
      // mounts/updates with draftKey='__home__', it picks up the text.
      dispatch(setDraftPrompt({ sessionId: '__home__', draft: text }));
    }
    dispatch(setDraftKitIds({ draftKey: '__home__', kitIds: [kitId] }));
    setMainView('cowork');
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
        // Without text, keep any existing home draft and just focus with the kit selected
        detail: text !== undefined ? { resetCollaborationMode: true, text } : { clear: false },
      }));
    }, 0);
  }, [dispatch]);

  const handleKitTryAsking = useCallback((text: string, kitId: string) => {
    openHomeWithKit(kitId, text);
  }, [openHomeWithKit]);

  const handleKitUse = useCallback((kitId: string) => {
    openHomeWithKit(kitId);
  }, [openHomeWithKit]);

  const handleToggleSidebar = useCallback(() => {
    const nextCollapsed = !isSidebarCollapsed;
    const message = `sidebar toggle requested activeView=${mainView} nextCollapsed=${nextCollapsed} platform=${window.electron.platform}`;
    console.debug(`[AppLayout] ${message}`);
    try {
      window.electron?.log?.fromRenderer?.('debug', 'AppLayout', message);
    } catch {
      // Logging should never block sidebar interactions.
    }
    setIsSidebarCollapsed((prev) => !prev);
  }, [isSidebarCollapsed, mainView]);

  const handleNewChat = useCallback(() => {
    // Only clear when already on home (no session) - preserve __home__ draft when returning from a session.
    const shouldClearInput = mainView === 'cowork' && !currentSessionId;
    agentService.switchAgent(AgentId.Main);
    coworkService.clearSession({ restoreAgentSkills: true });
    dispatch(clearSelection());
    dispatch(setDraftCollaborationMode({
      draftKey: '__home__',
      mode: CoworkCollaborationMode.Default,
    }));
    setMainView('cowork');
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
        detail: { clear: shouldClearInput, resetCollaborationMode: true },
      }));
    }, 0);
  }, [dispatch, mainView, currentSessionId]);

  const handleCreateSkillByChat = useCallback(() => {
    dispatch(setDraftPrompt({ sessionId: '__home__', draft: i18nService.t('skillCreatorPrompt') }));
    coworkService.clearSession();
    dispatch(clearSelection());
    dispatch(setDraftCollaborationMode({
      draftKey: '__home__',
      mode: CoworkCollaborationMode.Default,
    }));
    setMainView('cowork');
  }, [dispatch]);

// [网站功能已注释] handleCreateSiteByChat
  // const handleCreateSiteByChat = useCallback((prompt: string) => {
  //   coworkService.clearSession({ restoreAgentSkills: true });
  //   dispatch(clearSelection());
  //   dispatch(clearDraftAttachments('__home__'));
  //   dispatch(clearDraftSelectedTextSnippets('__home__'));
  //   dispatch(setActiveKitIds([]));
  //   dispatch(setDraftKitIds({ draftKey: '__home__', kitIds: [] }));
  //   dispatch(setDraftCollaborationMode({
  //     draftKey: '__home__',
  //     mode: CoworkCollaborationMode.Default,
  //   }));
  //   dispatch(setDraftPrompt({ sessionId: '__home__', draft: prompt }));
  //   setMainView('cowork');
  //   window.setTimeout(() => {
  //     window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
  //       detail: { clear: false, resetCollaborationMode: true, text: prompt },
  //     }));
  //   }, 0);
  // }, [dispatch]);

  const showToast = useCallback((message: string, success = false) => {
    setToastMessage(message);
    setToastSuccess(success);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2200);
  }, []);

  const openEmployeeProtocolRequest = useCallback(async (request: EmployeeProtocolOpenRequest) => {
    const employeeName = request.employeeName?.trim() || '数字员工';
    try {
      setMainView('cowork');
      showToast(`正在打开 ${employeeName}...`);

      const result = await employeeProtocolService.openEmployee(request);
      if (result.status === 'notFoundInMarket') {
        setAgentsMarketOpenRequestId(id => id + 1);
        setMainView('agents');
        showToast('当前企业暂无该数字员工，已为你打开员工市场');
        return;
      }

      handleShowCowork(result.prefillPrompt ? { prefillPrompt: result.prefillPrompt } : undefined);
      showToast(result.installed ? `已打开 ${result.agent.name}` : `${result.agent.name} 下载成功，已打开`);
    } catch (error) {
      console.error('[App] Failed to open employee from protocol:', error);
      const message = error instanceof Error ? error.message : '打开数字员工失败';
      showToast(message);
    }
  }, [handleShowCowork, showToast]);

  const handleEmployeeProtocolOpen = useCallback(async (request: EmployeeProtocolOpenRequest) => {
    if (isLoginRequired) {
      pendingEmployeeProtocolRequestRef.current = request;
      setShowLoginView(true);
      return;
    }

    await openEmployeeProtocolRequest(request);
  }, [isLoginRequired, openEmployeeProtocolRequest]);

  useEffect(() => {
    if (!isInitialized || !isLoggedIn) return;

    const request = pendingEmployeeProtocolRequestRef.current;
    if (!request) return;

    pendingEmployeeProtocolRequestRef.current = null;
    void openEmployeeProtocolRequest(request);
  }, [isInitialized, isLoggedIn, openEmployeeProtocolRequest]);

  useEffect(() => {
    if (!isInitialized || !electronApi?.employeeProtocol) return;

    let disposed = false;
    const unsubscribe = electronApi.employeeProtocol.onOpen((request) => {
      void handleEmployeeProtocolOpen(request);
    });

    void electronApi.employeeProtocol.getPendingOpen().then((request) => {
      if (!disposed && request) {
        void handleEmployeeProtocolOpen(request);
      }
    }).catch((error) => {
      console.error('[App] Failed to consume pending employee protocol request:', error);
    });

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [electronApi, handleEmployeeProtocolOpen, isInitialized]);

  const startUserInitiatedUpdateFlow = useCallback((reason: string) => {
    if (!isUserInitiatedUpdateFlowActiveRef.current) {
      logAppUpdateRendererLifecycle(`interaction lock started reason=${reason}`);
    }
    isUserInitiatedUpdateFlowActiveRef.current = true;
    setIsUserInitiatedUpdateFlowActive(true);
  }, []);

  const stopUserInitiatedUpdateFlow = useCallback((reason: string) => {
    if (!isUserInitiatedUpdateFlowActiveRef.current) return;

    isUserInitiatedUpdateFlowActiveRef.current = false;
    setIsUserInitiatedUpdateFlowActive(false);
    logAppUpdateRendererLifecycle(`interaction lock released reason=${reason}`);
  }, []);

  useEffect(() => {
    let mounted = true;

    const loadInitialUpdateState = async () => {
      try {
        if (!electronApi?.appUpdate) return;
        const state = await electronApi.appUpdate.getState();
        if (mounted) {
          setAppUpdateState(state);
          // A previous install attempt quit the app without completing
          // (e.g. the installer never launched) - re-prompt the user.
          if (state.status === AppUpdateStatus.Ready && state.installIncomplete) {
            setShowUpdateModal(true);
          }
        }
        // Silent installs relaunch the app with no visible install step, so
        // this toast is the only confirmation the update actually happened.
        const completed = await window.electron.appUpdate.getCompletedUpdate?.();
        if (mounted && completed?.version) {
          showToast(`${i18nService.t('updateInstalledToast')} v${completed.version}`);
        }
      } catch (error) {
        console.error('[App] failed to load initial app update state:', error);
      }
    };

    void loadInitialUpdateState();

if (!electronApi?.appUpdate) return;
    const unsubscribe = electronApi.appUpdate.onStateChanged((state) => {
      previousUpdateStatusRef.current = state.status;
      setAppUpdateState(state);

      // Downloads finish silently into the sidebar card; the interaction lock
      // only spans the install the user explicitly confirmed.
      if (!isAppUpdateInteractionBlockingStatus(state.status)) {
        stopUserInitiatedUpdateFlow(`state=${state.status}`);
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [electronApi?.appUpdate, showToast, stopUserInitiatedUpdateFlow]);

  const handleShowLogin = useCallback(() => {
    setShowLoginView(true);
  }, []);

useEffect(() => {
    if (isCustomLoggedIn) {
      setShowLoginView(false);
    }
  }, [isCustomLoggedIn]);

  useEffect(() => {
    if (!isInitialized || (enterpriseConfig?.ui?.login === 'hide' && !logoutNotice)) {
      return;
    }
    if (!isLoggedIn) {
      setShowSettings(false);
      setShowLoginView(true);
    }
  }, [enterpriseConfig?.ui?.login, isInitialized, isLoggedIn, logoutNotice]);

  const runUpdateCheck = useCallback(async (): Promise<boolean> => {
    try {
      if (!electronApi?.appUpdate) return false;
      const result = await electronApi.appUpdate.checkNow({ userId: authUser?.yid });
      setAppUpdateState(result.state);
      if (!result.success) {
        console.error('[App] app update check failed:', result.error);
        return false;
      }
      return true;
    } catch (error) {
      console.error('Failed to check app update:', error);
      return false;
    }
  }, [authUser?.yid, electronApi?.appUpdate]);

  const updateInfo = appUpdateState.info;

  const handleOpenUpdateModal = useCallback(() => {
    if (!updateInfo) return;

    const message = `update modal requested status=${appUpdateState.status} source=${appUpdateState.source ?? 'none'} version=${updateInfo.latestVersion}`;
    logAppUpdateRendererLifecycle(message);
    setShowUpdateModal(true);
  }, [appUpdateState.source, appUpdateState.status, updateInfo]);

  const handleUpdateFound = useCallback((_info: AppUpdateInfo) => {
    setShowUpdateModal(true);
  }, []);

  const installReadyUpdate = useCallback(async () => {
    if (!updateInfo) return;

    setShowUpdateInstallConfirm(false);
    setShowUpdateModal(false);
    startUserInitiatedUpdateFlow(
      `install-ready version=${updateInfo.latestVersion}`,
    );
    try {
      const installResult = await window.electron.appUpdate.installReady();
      if (!installResult.success) {
        stopUserInitiatedUpdateFlow('install-result-failed');
        showToast(
          installResult.error
            ? formatAppUpdateError(installResult.error)
            : i18nService.t('updateInstallFailed'),
        );
      }
    } catch (error) {
      stopUserInitiatedUpdateFlow('install-ipc-failed');
      console.error('[AppUpdate] failed to install ready update:', error);
      showToast(i18nService.t('updateInstallFailed'));
    }
  }, [showToast, startUserInitiatedUpdateFlow, stopUserInitiatedUpdateFlow, updateInfo]);

  // Installing quits the app, which cuts short every running turn and
  // scheduled task. The renderer only knows the sessions it has loaded, so the
  // main process is also asked about IM-driven sessions and cron runs.
  const requestInstallReadyUpdate = useCallback(async () => {
    let hasActiveWorkloads = selectHasRunningCoworkSessions(store.getState());
    if (!hasActiveWorkloads) {
      try {
        const result = await window.electron.appUpdate.getActiveWorkloads?.();
        hasActiveWorkloads = result?.hasActiveWorkloads === true;
      } catch (error) {
        console.warn('[AppUpdate] failed to query active workloads before install:', error);
      }
    }
    if (hasActiveWorkloads) {
      logAppUpdateRendererLifecycle('install needs confirmation: tasks are still running');
      setShowUpdateModal(false);
      setShowUpdateInstallConfirm(true);
      return;
    }
    await installReadyUpdate();
  }, [installReadyUpdate]);

  const handleConfirmUpdate = useCallback(async () => {
    if (!updateInfo || !electronApi?.appUpdate || !electronApi?.shell) return;

    if (appUpdateState.readyFilePath) {
      await requestInstallReadyUpdate();
      return;
    }

    if (isManualDownloadUrl(updateInfo.url)) {
      setShowUpdateModal(false);
      try {
        const result = await electronApi.shell.openExternal(updateInfo.url);
        if (!result.success) {
          showToast(i18nService.t('updateOpenFailed'));
        }
      } catch (error) {
        console.error('Failed to open update url:', error);
        showToast(i18nService.t('updateOpenFailed'));
      }
      return;
    }

    if (appUpdateState.status === AppUpdateStatus.Error || appUpdateState.status === AppUpdateStatus.Available) {
      // The download runs silently in the background; the sidebar card comes
      // back as "ready" once the installer has been verified.
      setShowUpdateModal(false);
      try {
        const retryResult = await window.electron.appUpdate.retryDownload();
        if (
          !retryResult.success
          || retryResult.state.status !== AppUpdateStatus.Downloading
        ) {
          logAppUpdateRendererLifecycle(
            `background download did not start state=${retryResult.state.status}`,
            'warn',
          );
          showToast(i18nService.t('updateDownloadFailed'));
          return;
        }
        showToast(i18nService.t('updateDownloadStartedToast'));
      } catch (error) {
        console.error('[AppUpdate] failed to start update download:', error);
        showToast(i18nService.t('updateDownloadFailed'));
      }
    }
  }, [
    appUpdateState.readyFilePath,
    appUpdateState.status,
    requestInstallReadyUpdate,
    electronApi?.appUpdate,
    electronApi?.shell,
    showToast,
    updateInfo,
  ]);

  const handleRetryUpdate = useCallback(async () => {
    await handleConfirmUpdate();
  }, [handleConfirmUpdate]);

  // Official first-run welcome is kept behind a product switch so future
  // community upgrades can merge the flow without reintroducing it for NextWork.
  const acceptPrivacyAgreement = useCallback(async () => {
    await window.electron.store.set('privacy_agreed', true);
    // Invalidate an earlier timed-out read before committing the user's newer
    // consent so its late response cannot put the welcome gate back on screen.
    invalidateLatestAsyncRequest(privacyGateRequestIdRef);
    setPrivacyAgreed(true);
  }, []);

// The new-user onboarding now shows only AFTER login completes, and the
// onboarding itself is where the user's first-run consent is captured
// (finishNewUserOnboarding → acceptPrivacyAgreement). Auto-accepting on an
// auth callback would flip privacy_agreed to true before the overlay can
// render, so no auth-driven auto-accept path may remain here. A login session
// restored at startup is likewise not consent.

  const handleWelcomeLogin = useCallback(async () => {
    setWelcomeLoginPending(true);
    try {
      await authService.login();
    } catch (error) {
      console.error('[App] welcome login failed before browser handoff:', error);
      setWelcomeLoginPending(false);
      showToast(i18nService.t('welcomeLoginFailed'));
    }
  }, [showToast]);
  const handleWelcomeCancelLogin = useCallback(() => {
    setWelcomeLoginPending(false);
  }, []);
  const handleWelcomeCustomModel = useCallback(async () => {
    await acceptPrivacyAgreement();
    handleShowSettings({ initialTab: 'model' });
  }, [acceptPrivacyAgreement, handleShowSettings]);

  useEffect(() => {
    if (ENABLE_OFFICIAL_FIRST_RUN_WELCOME && privacyAgreed === false && authUser) {
      void acceptPrivacyAgreement();
    }
  }, [privacyAgreed, authUser, acceptPrivacyAgreement]);

  const finishNewUserOnboarding = useCallback((source: NewUserOnboardingCompletionSource) => {
    console.log(`[Onboarding] completing new user onboarding source=${source}`);
    setIsNewUserOnboardingDismissed(true);
    if (privacyAgreed === false) {
      void acceptPrivacyAgreement()
        .then(() => {
          console.log(`[Onboarding] privacy agreement accepted from onboarding source=${source}`);
        })
        .catch((error) => {
          console.warn(
            `[Onboarding] failed to persist privacy agreement from onboarding source=${source}:`,
            error,
          );
        });
    }
  }, [acceptPrivacyAgreement, privacyAgreed]);

  const openNewUserWelcomeTask = useCallback((source: string) => {
    setMainView('cowork');
    console.log(`[Onboarding] opening new user welcome task source=${source}`);
    void coworkService.seedNewUserWelcomeTask()
      .then((result) => {
        if (!result.session) {
          console.warn(
            `[Onboarding] new user welcome task seed returned no session source=${source}: `
            + `${result.error ?? 'unknown error'}`,
          );
          showToast(i18nService.t('newUserWelcomeTaskCreateFailed'));
          return;
        }
        console.log(
          `[Onboarding] new user welcome task opened source=${source} session=${result.session.id}`,
        );
      })
      .catch((error) => {
        console.warn(`[Onboarding] failed to open new user welcome task source=${source}:`, error);
        showToast(i18nService.t('newUserWelcomeTaskCreateFailed'));
      });
  }, [showToast]);

  const handleNewUserOnboardingSkip = useCallback(() => {
    finishNewUserOnboarding('skip');
    if (privacyAgreed !== false) return;

    openNewUserWelcomeTask('skip');
  }, [finishNewUserOnboarding, openNewUserWelcomeTask, privacyAgreed]);

  const handleNewUserOnboardingNext = useCallback(() => {
    if (newUserOnboardingStep === NewUserOnboardingStep.NewTask) {
      console.log('[Onboarding] advancing new user onboarding step=new-task next=prompt-input');
      setNewUserOnboardingStep(NewUserOnboardingStep.PromptInput);
      return;
    }
    finishNewUserOnboarding('next');
  }, [finishNewUserOnboarding, newUserOnboardingStep]);

  // The overlay only renders while isLoggedIn is true, so the legacy browser
  // login handoff here was redundant: it re-opened the portal login page in
  // the system browser even though the user is already logged in. Start
  // experience now finishes the guide and opens the welcome task directly —
  // no external browser.
  const handleNewUserOnboardingStartExperience = useCallback(() => {
    console.log('[Onboarding] start experience clicked; opening welcome task directly');
    finishNewUserOnboarding('start_experience');
    openNewUserWelcomeTask('start_experience');
  }, [finishNewUserOnboarding, openNewUserWelcomeTask]);

  const handleCloseSettings = () => {
    setShowSettings(false);
    const config = configService.getConfig();
    apiService.setConfig({
      apiKey: config.api.key,
      baseUrl: config.api.baseUrl,
    });

    if (config.providers) {
      const allModels: { id: string; name: string; provider?: string; providerKey?: string; openClawProviderId?: string; supportsImage?: boolean }[] = [];
      Object.entries(config.providers).forEach(([providerName, providerConfig]) => {
        if (providerConfig.enabled && providerConfig.models) {
          const openClawProviderId = ProviderRegistry.getOpenClawProviderIdForConfig(providerName, providerConfig);
          providerConfig.models.forEach((model: { id: string; name: string; supportsImage?: boolean }) => {
            allModels.push({
              id: model.id,
              name: model.name,
              provider: getProviderDisplayName(providerName, providerConfig),
              providerKey: providerName,
              openClawProviderId,
              supportsImage: model.supportsImage ?? false,
            });
          });
        }
      });
      dispatch(setAvailableModels(allModels));
    }
  };

  const handleStartAiSkinFromSettings = (text: string, kitId: string) => {
    handleCloseSettings();
    openHomeWithKit(kitId, text);
  };

  const isShortcutInputActive = () => {
    const activeElement = document.activeElement;
    if (!(activeElement instanceof HTMLElement)) return false;
    return activeElement.dataset.shortcutInput === 'true';
  };

  const isTextEditingActive = () => {
    const activeElement = document.activeElement;
    if (!(activeElement instanceof HTMLElement)) return false;
    if (activeElement.isContentEditable) return true;
    if (activeElement instanceof HTMLTextAreaElement) return true;
    if (activeElement instanceof HTMLSelectElement) return true;
    return activeElement instanceof HTMLInputElement;
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || isShortcutInputActive()) return;

      const { shortcuts } = configService.getConfig();
      const activeShortcuts = {
        ...defaultConfig.shortcuts,
        ...(shortcuts ?? {}),
      };

      // 焦点在输入框/可编辑区时不能一刀切地不响应：带 Ctrl/Cmd 的快捷键本来就
      // 敲不出来、也按设计允许在文本框里触发（见 shortcuts.ts 的
      // isTextEditingSafeShortcut）。这里按焦点态分流，编辑态只认带修饰键的组合，
      // 非编辑态维持原样。此前是「编辑态直接 return、只放行停止当前任务」，结果
      // 光标停在聊天输入框里时切换 Agent / 打开任务槽等快捷键全部失灵。
      const isEditing = isTextEditingActive();
      const matchesAction = (action: ShortcutAction) => (
        isEditing
          ? matchesShortcutWhileEditing(event, activeShortcuts[action])
          : matchesShortcut(event, activeShortcuts[action])
      );
      const stopCurrentTask = () => {
        event.preventDefault();
        if (mainView === 'cowork') {
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutStopSession));
        } else if (currentSessionId) {
          void coworkService.stopSession(currentSessionId);
        }
      };

      if (showSettings) {
        if (isTextEditingActive()) return;
        if (matchesAction(ShortcutAction.ShowShortcuts)) {
          event.preventDefault();
          handleShowSettings({ initialTab: 'shortcuts' });
        }
        return;
      }

      if (showUpdateModal || isUpdateInteractionBlocked) return;

      if (matchesAction(ShortcutAction.NewChat)) {
        event.preventDefault();
        handleNewChat();
        return;
      }

      if (matchesAction(ShortcutAction.Search)) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutSearch));
        return;
      }

      if (matchesAction(ShortcutAction.Settings)) {
        event.preventDefault();
        handleShowSettings();
        return;
      }

      if (matchesAction(ShortcutAction.ShowShortcuts)) {
        event.preventDefault();
        handleShowSettings({ initialTab: 'shortcuts' });
        return;
      }

      const settingsTabShortcut = SETTINGS_TAB_SHORTCUT_ACTIONS.find(({ action }) => matchesAction(action));
      if (settingsTabShortcut) {
        event.preventDefault();
        handleShowSettings({ initialTab: settingsTabShortcut.initialTab });
        return;
      }

      if (matchesAction(ShortcutAction.FocusPrompt)) {
        event.preventDefault();
        setMainView('cowork');
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
            detail: { clear: false },
          }));
        }, 0);
        return;
      }

      if (matchesAction(ShortcutAction.StopCurrentTask)) {
        stopCurrentTask();
        return;
      }

      if (matchesAction(ShortcutAction.ToggleSidebar)) {
        event.preventDefault();
        handleToggleSidebar();
        return;
      }

      if (matchesAction(ShortcutAction.ToggleArtifacts)) {
        event.preventDefault();
        setMainView('cowork');
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutToggleArtifacts));
        }, 0);
        return;
      }

      if (matchesAction(ShortcutAction.PreviousAgent)) {
        event.preventDefault();
        setMainView('cowork');
        setIsSidebarCollapsed(false);
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutSwitchAgent, {
          detail: { direction: CoworkShortcutDirection.Previous },
        }));
        return;
      }

      if (matchesAction(ShortcutAction.NextAgent)) {
        event.preventDefault();
        setMainView('cowork');
        setIsSidebarCollapsed(false);
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutSwitchAgent, {
          detail: { direction: CoworkShortcutDirection.Next },
        }));
        return;
      }

      if (matchesAction(ShortcutAction.ShowCurrentAgentTasks)) {
        event.preventDefault();
        setMainView('cowork');
        setIsSidebarCollapsed(false);
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutShowCurrentAgentTasks));
        return;
      }

      const taskSlotIndex = AGENT_TASK_SLOT_SHORTCUT_ACTIONS.findIndex(action => matchesAction(action));
      if (taskSlotIndex >= 0) {
        event.preventDefault();
        setMainView('cowork');
        setIsSidebarCollapsed(false);
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutOpenAgentTaskSlot, {
          detail: { slot: taskSlotIndex + 1 },
        }));
        return;
      }

      if (matchesAction(ShortcutAction.OpenCowork)) {
        event.preventDefault();
        handleShowCowork();
        return;
      }

      if (matchesAction(ShortcutAction.OpenScheduledTasks)) {
        event.preventDefault();
        handleShowScheduledTasks();
        return;
      }

      if (matchesAction(ShortcutAction.OpenKits)) {
        event.preventDefault();
        handleShowKits();
        return;
      }

      if (matchesAction(ShortcutAction.OpenSkills)) {
        event.preventDefault();
        handleShowSkills();
        return;
      }

      if (matchesAction(ShortcutAction.OpenMcp)) {
        event.preventDefault();
        handleShowMcp();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [
    currentSessionId,
    handleNewChat,
    handleShowCowork,
    handleShowKits,
    handleShowMcp,
    handleShowScheduledTasks,
    handleShowSettings,
    handleShowSkills,
    handleToggleSidebar,
    isUpdateInteractionBlocked,
    mainView,
    showSettings,
    showUpdateModal,
  ]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Listen for toast events from child components
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<string | ToastEventDetail>).detail;
      const message = typeof detail === 'string' ? detail : detail?.message;
      // toast 的 detail 大量来自主进程的 Error message（steer / BTW / 发送失败 / 修复失败等），
      // 里面会带内部引擎名。统一在这里过一道，各处 dispatch 点就不必各自处理。
      // 用扩展闸而不是 replaceOpenClawBrandText：定时任务「已自动切换模型」的 toast
      // 里带的是 provider 前缀 `lobsterai-server/<model>`，只认 openclaw 的那道拦不住。
      if (message) showToast(replaceUserVisibleEngineBrandText(message), typeof detail !== 'string' && detail.success === true);
    };
    window.addEventListener('app:showToast', handler);
    return () => window.removeEventListener('app:showToast', handler);
  }, [showToast]);

  // Listen for ask-ai events: close settings, open a new chat, and pre-fill its input.
  useEffect(() => {
    const handler = (e: Event) => {
      const text = (e as CustomEvent<string>).detail;
      if (typeof text !== 'string' || !text.trim()) {
        console.warn('[AskAI] ignored navigation request because the prompt was empty.');
        return;
      }

      const coworkState = store.getState().cowork;
      const diagnostic = [
        'opening new chat with prefilled prompt;',
        `hadCurrentSession=${Boolean(coworkState.currentSessionId)},`,
        `remoteManaged=${coworkState.remoteManaged},`,
        `promptLength=${text.length}`,
      ].join(' ');
      console.debug(`[AskAI] ${diagnostic}`);
      try {
        window.electron?.log?.fromRenderer?.('debug', 'AskAI', diagnostic);
      } catch {
        // Logging must not block navigation.
      }

      coworkService.clearSession({ restoreAgentSkills: true });
      dispatch(clearSelection());
      dispatch(setDraftCollaborationMode({
        draftKey: '__home__',
        mode: CoworkCollaborationMode.Default,
      }));
      dispatch(setDraftPrompt({ sessionId: '__home__', draft: text }));
      dispatch(clearDraftAttachments('__home__'));
      dispatch(clearDraftSelectedTextSnippets('__home__'));
      setShowSettings(false);
      setMainView('cowork');
      if (askAiFocusTimerRef.current !== null) {
        window.clearTimeout(askAiFocusTimerRef.current);
      }
      askAiFocusTimerRef.current = window.setTimeout(() => {
        askAiFocusTimerRef.current = null;
        window.dispatchEvent(
          new CustomEvent(CoworkUiEvent.FocusInput, {
            detail: { text },
          }),
        );
      }, 50);
    };
    window.addEventListener('app:ask-ai', handler);
    return () => {
      window.removeEventListener('app:ask-ai', handler);
      if (askAiFocusTimerRef.current !== null) {
        window.clearTimeout(askAiFocusTimerRef.current);
        askAiFocusTimerRef.current = null;
      }
    };
  }, [dispatch]);

  // 鐩戝惉鎵樼洏鑿滃崟鎵撳紑璁剧疆鐨?IPC 浜嬩欢
  useEffect(() => {
    if (!electronApi?.ipcRenderer) return;
    const unsubscribe = electronApi.ipcRenderer.on('app:openSettings', () => {
      handleShowSettings();
    });
    return unsubscribe;
  }, [electronApi?.ipcRenderer, handleShowSettings]);

  // 鐩戝惉鎵樼洏鑿滃崟鏂板缓浠诲姟鐨?IPC 浜嬩欢
  useEffect(() => {
    if (!electronApi?.ipcRenderer) return;
    const unsubscribe = electronApi.ipcRenderer.on('app:newTask', () => {
      handleNewChat();
    });
    return unsubscribe;
  }, [electronApi?.ipcRenderer, handleNewChat]);

  useEffect(() => {
    const unsubscribe = electronApi?.cowork.onOpenSessionFromNotification?.(({ sessionId }) => {
      setShowSettings(false);
      setMainView('cowork');
      void coworkService.loadSession(sessionId);
    });
    void electronApi?.cowork.notifyOpenSessionFromNotificationReady?.();
    return unsubscribe;
  }, [electronApi?.cowork]);

  // Tell the main process which session is currently visible so desktop
  // notifications for that session can be suppressed and cleared.
  useEffect(() => {
    const visibleSessionId = mainView === 'cowork' && !showSettings ? currentSessionId ?? null : null;
    void window.electron.cowork.setActiveSession?.(visibleSessionId)?.catch?.((error: unknown) => {
      console.debug('[App] failed to report active session:', error);
    });
  }, [mainView, showSettings, currentSessionId]);

  useEffect(() => {
    if (!isInitialized) return;

    // Enterprise mode: completely skip update detection
    if (enterpriseConfig?.disableUpdate) return;

    let cancelled = false;
    let lastCheckTime = 0;

    const maybeCheck = async (reason: 'startup' | 'heartbeat' | 'visibility' | 'online') => {
      if (cancelled) return;
      const now = Date.now();
      if (lastCheckTime > 0 && now - lastCheckTime < APP_UPDATE_POLL_INTERVAL_MS) return;
      // 离线时不发起注定失败的检查（休眠唤醒后网络栈尚未恢复的窗口会返回
      // ERR_NETWORK_IO_SUSPENDED），等 'online' 事件再补查。
      if (!navigator.onLine) {
        console.log(`[App] auto update check skipped while offline, reason=${reason}`);
        return;
      }
      lastCheckTime = now;
      console.log(`[App] auto update check triggered, reason=${reason}, at=${new Date(now).toISOString()}`);
      const ok = await runUpdateCheck();
      // 失败的检查不占用 2 小时轮询窗口：释放门槛让 30 分钟心跳、
      // 窗口重新可见或网络恢复时能尽快重试。
      if (!ok && !cancelled && lastCheckTime === now) {
        lastCheckTime = 0;
      }
    };

    // 启动时立即检查
    void maybeCheck('startup');

    // 心跳：每 30 分钟检测是否距上次检查已超过 2 小时
    const timer = window.setInterval(() => {
      void maybeCheck('heartbeat');
    }, APP_UPDATE_HEARTBEAT_INTERVAL_MS);

    // 窗口恢复可见时检测（覆盖休眠唤醒场景）
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void maybeCheck('visibility');
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // 网络恢复时补一次检查（唤醒场景下网络恢复晚于窗口可见，
    // 离线跳过的那次检查在这里补上）
    const handleOnline = () => {
      void maybeCheck('online');
    };
    window.addEventListener('online', handleOnline);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [isInitialized, runUpdateCheck, enterpriseConfig]);

  const isOverlayActive = showSettings
    || showUpdateModal
    || showUpdateInstallConfirm
    || isUpdateInteractionBlocked
    || shouldShowNewUserOnboarding;
  // Downloads stay silent: the badge and sidebar card only appear once the
  // installer is ready or the update needs the user's attention.
  const shouldShowUpdateNotice = shouldShowAppUpdateNotice(appUpdateState);
  const updateBadge = shouldShowUpdateNotice ? (
    <AppUpdateBadge
      updateState={appUpdateState}
      onClick={handleOpenUpdateModal}
    />
  ) : null;
  const updateCard = shouldShowUpdateNotice ? (
    <AppUpdateCard
      updateState={appUpdateState}
      onUpdate={handleConfirmUpdate}
      onShowDetails={handleOpenUpdateModal}
    />
  ) : null;
  const canUseWindowsTopBarActions = isInitialized && !initError && !isUpdateInteractionBlocked;
  const canUseWindowsCollapsedTopBarActions = canUseWindowsTopBarActions && isSidebarCollapsed;
  const collapsedHeaderUpdateBadge = isSidebarCollapsed && !isWindows ? updateBadge : null;
  const standaloneTitleBar = isWindows ? (
    <WindowsAppTitleBar
      isOverlayActive={isOverlayActive}
      isSidebarCollapsed={isSidebarCollapsed}
      sidebarWidth={sidebarWidth}
      systemName={systemName}
      appVersion={appVersion}
      onToggleSidebar={canUseWindowsTopBarActions ? handleToggleSidebar : undefined}
      onNewChat={canUseWindowsCollapsedTopBarActions ? handleNewChat : undefined}
      sidebarToggleLabel={isSidebarCollapsed ? i18nService.t('expand') : i18nService.t('collapse')}
      newChatLabel={i18nService.t('newChat')}
      updateBadge={canUseWindowsCollapsedTopBarActions ? updateBadge : null}
    />
  ) : null;

  if (initError) {
    return (
      <div className="h-screen overflow-hidden flex flex-col">
        {standaloneTitleBar}
        <div className="flex-1 flex flex-col items-center justify-center bg-background">
          <div className="flex flex-col items-center space-y-6 max-w-md px-6">
            <div className="w-16 h-16 rounded-full bg-red-500 flex items-center justify-center shadow-lg">
              <ChatBubbleLeftRightIcon className="h-8 w-8 text-white" />
            </div>
            <div className="text-foreground text-xl font-medium text-center">{initError}</div>
            {initErrorDetail ? (
              <div className="w-full rounded-xl border border-border bg-surface px-4 py-3 text-xs leading-5 text-muted-foreground break-all">
                {initErrorDetail}
              </div>
            ) : null}
            <div className="flex items-center gap-3">
              <button
                onClick={() => electronApi?.appInfo?.relaunch()}
                className="px-6 py-2.5 bg-primary hover:bg-primary-hover text-white rounded-xl transition-colors text-sm font-medium"
              >
                {i18nService.t('restartApp')}
              </button>
              <button
                onClick={() => handleShowSettings()}
                className="px-6 py-2.5 border border-border text-foreground hover:bg-surface-raised rounded-xl transition-colors text-sm font-medium"
              >
                {i18nService.t('openSettings')}
              </button>
            </div>
          </div>
          {showSettings && (
            <SkinProvider>
              <Settings
                onClose={handleCloseSettings}
                initialTab={settingsOptions.initialTab}
                initialTabRequestId={settingsOptions.requestId}
                notice={settingsOptions.notice}
                onUpdateFound={handleUpdateFound}
                enterpriseConfig={enterpriseConfig}
              />
            </SkinProvider>
          )}
        </div>
      </div>
    );
  }

if (ENABLE_OFFICIAL_FIRST_RUN_WELCOME && privacyAgreed === false) {
    // First-launch gate: render only the welcome screen — no app chrome (title
    // bar/sidebar) until the agreement is accepted. An invisible drag strip
    // keeps the frameless window movable; Windows caption buttons stay on top.
    return (
      <div className="relative h-screen overflow-hidden">
        {toastMessage && (
          <Toast
            message={toastMessage}
            success={toastSuccess}
            closeLabel={i18nService.t('close')}
            onClose={() => setToastMessage(null)}
          />
        )}
        <WelcomeDialog
          onLogin={handleWelcomeLogin}
          loginPending={welcomeLoginPending}
          onCancelLogin={handleWelcomeCancelLogin}
          onCustomModel={handleWelcomeCustomModel}
        />
        <div className="draggable absolute inset-x-0 top-0 z-[70] h-9" />
        {isWindows && (
          <div className="absolute right-0 top-0 z-[80] h-9">
            <WindowTitleBar inline />
          </div>
        )}
      </div>
    );
  }

  return (
    <SkinProvider>
      <SkinPresentationScope
        enabled
        className="app-shell h-screen overflow-hidden flex flex-col bg-surface-raised"
      >
      {toastMessage && (
        <Toast
          message={toastMessage}
          success={toastSuccess}
          closeLabel={i18nService.t('close')}
          onClose={() => setToastMessage(null)}
        />
      )}
      {standaloneTitleBar}
      <div
        className="relative flex flex-1 min-h-0 overflow-hidden"
        aria-busy={isUpdateInteractionBlocked}
      >
        <Sidebar
          onShowLogin={handleShowLogin}
          onShowSettings={handleShowSettings}
          systemName={systemName}
          appVersion={appVersion}
          logoUrl={logoUrl}
          activeView={mainView}
          onShowSkills={handleShowSkills}
          onShowMcp={handleShowMcp}
          onShowKits={() => setMainView('kits')}
          onShowCowork={handleShowCowork}
          onShowScheduledTasks={handleShowScheduledTasks}
          onShowAgents={handleShowAgents}
          onShowWorkshop={handleShowWorkshop}
          // onShowSites={handleShowSites} // [网站功能已注释]
          onShowLibrary={handleShowLibrary}
          onNewChat={handleNewChat}
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={handleToggleSidebar}
          onWidthChange={setSidebarWidth}
          updateNotice={!isSidebarCollapsed && !isUpdateInteractionBlocked ? updateCard : null}
          hideLogin={enterpriseConfig?.ui?.login === 'hide'}
        />
        <AgentDistillationJobs visible={!isSidebarCollapsed}
          recentJob={recentDistillationJob} onSucceeded={setDistillationSuccessJob} />
        {distillationSuccessJob && <DistillationSuccessToast key={distillationSuccessJob.id}
          job={distillationSuccessJob} onDismiss={dismissDistillationSuccess} />}
        <div className="flex-1 min-w-0">
          <div
            data-skin-cowork-frame={mainView === 'cowork' ? 'true' : undefined}
            data-skin-management-frame={mainView !== 'cowork' ? 'true' : undefined}
            className="relative h-full min-h-0 rounded-xl border border-border bg-white dark:bg-[#0F1117] overflow-hidden"
          >
            {accountSecuritySuccessMessage && (
              <AccountSecuritySuccessToast message={accountSecuritySuccessMessage} onClose={closeAccountSecuritySuccess} />
            )}
            <div className="flex h-full flex-col">
              <div className="flex-1 min-h-0">
                {mainView !== 'cowork' && (
                  <SkinBackdrop variant={SkinBackdropVariant.Management} />
                )}
                {mainView === 'skills' || mainView === 'mcp' || mainView === 'kits' ? (
                  <SkillsAndConnectorsView
                    activeSection={
                      mainView === 'mcp'
                        ? SkillsConnectorsSection.Connectors
                        : mainView === 'kits'
                          ? SkillsConnectorsSection.Kits
                          : SkillsConnectorsSection.Skills
                    }
                    onSectionChange={handleSkillsConnectorsSectionChange}
                    isSidebarCollapsed={isSidebarCollapsed}
                    onToggleSidebar={handleToggleSidebar}
                    onNewChat={handleNewChat}
                    onCreateSkillByChat={handleCreateSkillByChat}
                    updateBadge={collapsedHeaderUpdateBadge}
                    skillsReadOnly={enterpriseConfig?.ui?.skills === 'readonly'}
                    onTryAsking={handleKitTryAsking}
                    onUseKit={handleKitUse}
                  />
                ) : mainView === 'scheduledTasks' ? (
                  <ScheduledTasksView
                    isSidebarCollapsed={isSidebarCollapsed}
                    onToggleSidebar={handleToggleSidebar}
                    onNewChat={handleNewChat}
                    updateBadge={collapsedHeaderUpdateBadge}
                  />
                ) : mainView === 'library' ? (
                  <LibraryView
                    isAuthenticated={isLoggedIn}
                    isSidebarCollapsed={isSidebarCollapsed}
                    onToggleSidebar={handleToggleSidebar}
                    onOpenSession={handleOpenLibrarySession}
                    sitesHidden={true /* [网站功能已注释] 原: enterpriseConfig?.ui?.sites === 'hide' */}
                    sitesReadOnly={enterpriseConfig?.ui?.sites === 'readonly'}
                    updateBadge={collapsedHeaderUpdateBadge}
                    requestedSource={libraryNavigationRequest.source}
                    navigationRequestId={libraryNavigationRequest.requestId}
                  />
                ) : mainView === 'agents' ? (
                  <AgentsView
                    isSidebarCollapsed={isSidebarCollapsed}
                    onToggleSidebar={handleToggleSidebar}
                    onNewChat={handleNewChat}
                    onShowCowork={handleShowCowork}
                    updateBadge={isSidebarCollapsed ? updateBadge : null}
                    forceMarketOpenRequestId={agentsMarketOpenRequestId}
                    onDistillationStarted={setRecentDistillationJob}
                    onDistillationSucceeded={setDistillationSuccessJob}
                  />
                ) : mainView === 'workshop' ? (
                  <WorkshopView
                    resolveRevisionSession={handleResolveRevisionSession}
                    isSidebarCollapsed={isSidebarCollapsed}
                    onToggleSidebar={handleToggleSidebar}
                    onNewChat={handleNewChat}
                    updateBadge={collapsedHeaderUpdateBadge}
                  />
                ) : (
                  <CoworkView
                    onRequestAppSettings={handleShowSettings}
                    onRequireLogin={handleShowLogin}
                    onShowSkills={handleShowSkills}
                    onShowKits={handleShowKits}
                    isLoginRequired={isLoginRequired}
                    isSidebarCollapsed={isSidebarCollapsed}
                    onToggleSidebar={handleToggleSidebar}
                    onNewChat={handleNewChat}
                    updateBadge={collapsedHeaderUpdateBadge}
                  />
                )}
              </div>
            </div>
          </div>
        {isUpdateInteractionBlocked && (
          <AppUpdateInteractionOverlay>
            <AppUpdateBlockingPanel updateState={appUpdateState} />
          </AppUpdateInteractionOverlay>
        )}
        {shouldShowNewUserOnboarding && (
          <NewUserOnboardingOverlay
            step={newUserOnboardingStep}
            onNext={handleNewUserOnboardingNext}
            onSkip={handleNewUserOnboardingSkip}
            onStartExperience={handleNewUserOnboardingStartExperience}
          />
        )}
      </div>
      </div>

      <EngineFailureOverlay
        onRequestAppSettings={
          ENABLE_OFFICIAL_FIRST_RUN_WELCOME && privacyAgreed !== true
            ? undefined
            : handleShowSettings
        }
        // The onboarding tour owns the whole screen while it runs, and the
        // engine failure dialog stacked on top of it overlapped the tour's own
        // panel (2026-09-28). `isOverlayActive` already covers every full-screen
        // overlay — onboarding included — so the dialog waits its turn instead.
        // Nothing is lost by hiding it: the engine status stays Error while the
        // tour runs, so the dialog comes back the moment the tour closes.
        suspended={isOverlayActive || showLoginView}
      />

      {/* Non-blocking counterpart to the overlay above: the gateway is up, some
          startup step beside it failed. Same suspension rules so it never
          stacks on top of the onboarding tour or the login view. */}
      <EngineStartupWarningNotice suspended={isOverlayActive || showLoginView} />

      {/* 设置窗口显示在所有主内容之上，但不影响主界面的交互 */}
      {showSettings && (
        <Settings
          onClose={handleCloseSettings}
          accountSecurityUserKey={isCustomLoggedIn && !showLoginView ? `${enterpriseLoginUser?.id}:${enterpriseLoginUser?.deptId}` : undefined}
          onAccountSecuritySuccess={setAccountSecuritySuccessMessage}
          onStartAiSkin={handleStartAiSkinFromSettings}
          initialTab={settingsOptions.initialTab}
          initialTabRequestId={settingsOptions.requestId}
          notice={settingsOptions.notice}
          onUpdateFound={handleUpdateFound}
          enterpriseConfig={enterpriseConfig}
        />
      )}
      {showUpdateModal && updateInfo && (
        <AppUpdateModal
          updateState={appUpdateState}
          onCancel={() => {
            if (appUpdateState.status !== AppUpdateStatus.Installing) {
              setShowUpdateModal(false);
            }
          }}
          onConfirm={handleConfirmUpdate}
          onRetry={handleRetryUpdate}
        />
      )}
{showUpdateInstallConfirm && (
        <AppUpdateInstallConfirmDialog
          onCancel={() => setShowUpdateInstallConfirm(false)}
          onConfirm={() => void installReadyUpdate()}
        />
      )}
      {showLoginView && (
        <LoginView
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={handleToggleSidebar}
          onBack={() => setShowLoginView(false)}
          onLoginSuccess={() => setShowLoginView(false)}
        />
      )}
      <ForceExitDialog />
      </SkinPresentationScope>
    </SkinProvider>
  );
};

export default App; 
