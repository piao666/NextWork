import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { AgentId } from '@shared/agent';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { agentService } from '../services/agent';
import { authService } from '../services/auth';
import { coworkService } from '../services/cowork';
import { i18nService } from '../services/i18n';
import { LogReporterAction, reportYdAnalyzer } from '../services/logReporter';
import { RootState } from '../store';
import {
  selectCoworkSessions,
  selectCurrentSessionId,
} from '../store/selectors/coworkSelectors';
import { loginSuccess, logout as logoutAction } from '../store/slices/loginSlice';
import type { CoworkSessionSummary } from '../types/cowork';
import { getAgentDisplayNameById } from '../utils/agentDisplay';
import { isEnterpriseAdminRole } from '../utils/enterpriseRole';
import {
  type AgentSidebarBatchItem,
  AgentSidebarBatchItemKind,
  createSessionBatchKey,
} from './agentSidebar/batchSelection';
import { DEFAULT_SIDEBAR_WIDTH } from './agentSidebar/constants';
import MyAgentSidebarTree from './agentSidebar/MyAgentSidebarTree';
import CopyButton from './common/CopyButton';
import Modal from './common/Modal';
import { CoworkUiEvent } from './cowork/constants';
import CoworkSearchModal from './cowork/CoworkSearchModal';
import { WebpLogo } from './EnterpriseLogo';
import AliSearchIcon from './icons/AliSearchIcon';
import SidebarMenuIcon, { SidebarMenuIconName } from './icons/SidebarMenuIcon';
import SidebarScheduledTaskIcon from './icons/SidebarScheduledTaskIcon';
import SidebarToggleIcon from './icons/SidebarToggleIcon';
// [网站功能已注释] 联系人侧边栏入口隐藏站点管理
// import SidebarSitesIcon from './icons/SidebarSitesIcon';
import TrashIcon from './icons/TrashIcon';

interface SidebarProps {
  onShowSettings: () => void;
  onShowLogin?: () => void;
  systemName?: string | null;
  appVersion?: string;
  activeView: 'cowork' | 'skills' | 'scheduledTasks' | 'kits' | 'mcp' | 'agents' | 'sites' | 'library' | 'workshop';
  onShowSkills: () => void;
  onShowMcp: () => void;
  onShowKits: () => void;
  onShowCowork: () => void;
  onShowScheduledTasks: () => void;
onShowLibrary: () => void;
  onShowAgents: () => void;
  /** 【Demo】进化工坊（1030 需求 3.3 自进化），入口先挂 demo 标记 */
  onShowWorkshop: () => void;
  // onShowSites: () => void; // [网站功能已注释]
  onNewChat: () => void;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  logoUrl?: string | null;
  onWidthChange?: (width: number) => void;
  updateNotice?: React.ReactNode;
  hideLogin?: boolean;
}

const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 420;
const SIDEBAR_COLLAPSE_TRANSITION_MS = 200;

const normalizeAgentId = (agentId?: string | null) => agentId?.trim() || AgentId.Main;
const sidebarNavItemClassName =
  'agent-sidebar-row-box sidebar-interactive-row sidebar-navigation-item flex h-[30px] items-center gap-1 rounded-md px-2.5 text-left text-[14px] text-foreground transition-colors';
const activeSidebarNavItemClassName =
  `${sidebarNavItemClassName} sidebar-navigation-item-selected`;
const sidebarMenuIconClassName = 'h-4 w-4 shrink-0 text-[#3A3A3A] dark:text-foreground';
const sidebarBottomIconButtonClassName =
  'sidebar-interactive-row inline-flex h-7 w-5 shrink-0 items-center justify-end rounded-md text-foreground/80 transition-colors';

type SidebarAnalyticsSource = 'home_sidebar' | 'home_agent_sidebar';

interface SidebarAnalyticsOptions {
  activeView?: SidebarProps['activeView'];
  agentType?: 'main' | 'custom';
  hasActiveSubagent?: boolean;
  isCollapsed?: boolean;
  isCurrentSession?: boolean;
  isCurrentSubagent?: boolean;
  isExpanded?: boolean;
  isPinned?: boolean;
  isSelectAllChecked?: boolean;
  result?: 'success' | 'failed';
  selectedCount?: number;
  selectedSessionCount?: number;
  selectedSubagentCount?: number;
  selectableCount?: number;
  source?: SidebarAnalyticsSource;
  subagentStatus?: string;
  targetPinned?: boolean;
  targetSelected?: boolean;
  taskStatus?: string;
  visibleTaskCount?: number;
}

const reportSidebarAction = (
  actionType: string,
  options: SidebarAnalyticsOptions = {},
): void => {
  console.debug('[Sidebar] reporting sidebar action analytics');
  void reportYdAnalyzer({
    action: LogReporterAction.SidebarAction,
    source: options.source ?? 'home_sidebar',
    actionType,
    activeView: options.activeView,
    agentType: options.agentType,
    hasActiveSubagent: options.hasActiveSubagent,
    isCollapsed: options.isCollapsed,
    isCurrentSession: options.isCurrentSession,
    isCurrentSubagent: options.isCurrentSubagent,
    isExpanded: options.isExpanded,
    isPinned: options.isPinned,
    isSelectAllChecked: options.isSelectAllChecked,
    result: options.result,
    selectedCount: options.selectedCount,
    selectedSessionCount: options.selectedSessionCount,
    selectedSubagentCount: options.selectedSubagentCount,
    selectableCount: options.selectableCount,
    subagentStatus: options.subagentStatus,
    targetPinned: options.targetPinned,
    targetSelected: options.targetSelected,
    taskStatus: options.taskStatus,
    visibleTaskCount: options.visibleTaskCount,
  });
};

const Sidebar: React.FC<SidebarProps> = ({
  onShowSettings,
  activeView,
  onShowSkills,
  onShowMcp,
  onShowKits,
  onShowCowork,
  onShowScheduledTasks,
  onShowAgents,
  // onShowSites, // [网站功能已注释]
  onShowLibrary,
  onShowWorkshop,
  onNewChat,
  isCollapsed,
  onToggleCollapse,
  systemName,
  appVersion,
  logoUrl,
  onWidthChange,
  updateNotice,
  hideLogin,
}) => {
  const electronApi = window.electron;
  const isMac = electronApi?.platform === 'darwin';
  const isWindows = electronApi?.platform === 'win32';
  const showHeaderRow = !isWindows;
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const agents = useSelector((state: RootState) => state.agent.agents);
  const isPortalLoggedIn = useSelector((state: RootState) => state.auth.isLoggedIn);
  const sessions = useSelector(selectCoworkSessions);
  const currentSessionId = useSelector(selectCurrentSessionId);
  const isNewTaskSelected = activeView === 'cowork'
    && !currentSessionId
    && normalizeAgentId(currentAgentId) === AgentId.Main;
  const isEnterpriseLoggedIn = useSelector((state: RootState) => state.login.isLoggedIn);
  const userInfo = useSelector((state: RootState) => state.login.userInfo);
  const isLoggedIn = isPortalLoggedIn || isEnterpriseLoggedIn;
  const dispatch = useDispatch();
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isBatchMode, setIsBatchMode] = useState(false);
  const [batchAgentId, setBatchAgentId] = useState<string | null>(null);
  const [batchSelectableItems, setBatchSelectableItems] = useState<AgentSidebarBatchItem[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [deletedSessionIds, setDeletedSessionIds] = useState<string[]>([]);
  const [showBatchDeleteConfirm, setShowBatchDeleteConfirm] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [isResizing, setIsResizing] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [userMenuPosition, setUserMenuPosition] = useState<{ left: number; bottom: number } | null>(null);
  const [isRefreshingBalance, setIsRefreshingBalance] = useState(false);
  const [isRecharging, setIsRecharging] = useState(false);
  const [isRechargeHovered, setIsRechargeHovered] = useState(false);
  const [skillsMenuPosition, setSkillsMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const isResizingRef = useRef(false);
  const resizeStartXRef = useRef(0);
  const resizeStartWidthRef = useRef(DEFAULT_SIDEBAR_WIDTH);
  const userMenuTriggerRef = useRef<HTMLDivElement>(null);
  const userMenuCardRef = useRef<HTMLDivElement>(null);
  const skillsMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const showSkillsMenu = useCallback(() => {
    const rect = skillsMenuTriggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setSkillsMenuPosition({
      left: Math.min(window.innerWidth - 168, Math.max(8, rect.right - 29)),
      top: Math.min(window.innerHeight - 138, Math.max(8, rect.top)),
    });
  }, []);
  const batchSelectableKeySet = useMemo(
    () => new Set(batchSelectableItems.map((item) => item.key)),
    [batchSelectableItems],
  );
  const batchSelectableItemByKey = useMemo(() => {
    const itemByKey = new Map<string, AgentSidebarBatchItem>();
    batchSelectableItems.forEach((item) => itemByKey.set(item.key, item));
    return itemByKey;
  }, [batchSelectableItems]);
  const selectedBatchSelectableCount = useMemo(() => {
    return batchSelectableItems.filter((item) => selectedKeys.has(item.key)).length;
  }, [batchSelectableItems, selectedKeys]);
  const isBatchSelectAllChecked =
    batchSelectableItems.length > 0 && selectedBatchSelectableCount === batchSelectableItems.length;
  const batchAgentName = batchAgentId ? getAgentDisplayNameById(batchAgentId, agents) : null;
  const getBatchSelectionSummary = useCallback(() => {
    const selectedItems = Array.from(selectedKeys)
      .filter((key) => batchSelectableKeySet.size === 0 || batchSelectableKeySet.has(key))
      .map((key) => batchSelectableItemByKey.get(key))
      .filter((item): item is AgentSidebarBatchItem => Boolean(item));
    const selectedSessionCount = selectedItems.filter(
      (item) => item.kind === AgentSidebarBatchItemKind.Session,
    ).length;
    return {
      selectedCount: selectedItems.length,
      selectedSessionCount,
      selectedSubagentCount: 0,
      selectableCount: batchSelectableItems.length,
    };
  }, [batchSelectableItemByKey, batchSelectableItems.length, batchSelectableKeySet, selectedKeys]);

  useEffect(() => {
    if (showUserMenu && userMenuTriggerRef.current) {
      const rect = userMenuTriggerRef.current.getBoundingClientRect();
      setUserMenuPosition({
        left: rect.left,
        bottom: window.innerHeight - rect.top + 8,
      });
    }
  }, [showUserMenu]);

  useEffect(() => {
    if (!showUserMenu) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        userMenuTriggerRef.current
        && !userMenuTriggerRef.current.contains(target)
        && userMenuCardRef.current
        && !userMenuCardRef.current.contains(target)
      ) {
        setShowUserMenu(false);
      }
    };

    const timeoutId = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
    }, 0);

    return () => {
      clearTimeout(timeoutId);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showUserMenu]);


  const handleUserMenuClick = useCallback(async () => {
    const willShow = !showUserMenu;
    setShowUserMenu(willShow);

    if (willShow && userInfo?.deptId && userInfo.token && !isRefreshingBalance) {
      setIsRefreshingBalance(true);
      try {
        const balanceResult = await authService.getEnterpriseBalance(
          parseInt(userInfo.deptId, 10),
          userInfo.token,
        );

        if (balanceResult.success && balanceResult.balance !== undefined) {
          const nextUserInfo = {
            ...userInfo,
            computeBalance: balanceResult.balance,
          };
          dispatch(loginSuccess(nextUserInfo));
          authService.saveUserToConfig(nextUserInfo);
        }
      } catch (error) {
        console.error('[Sidebar] Failed to refresh enterprise balance:', error);
      } finally {
        setIsRefreshingBalance(false);
      }
    }
  }, [dispatch, isRefreshingBalance, showUserMenu, userInfo]);

  const handleLogout = useCallback(async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    setShowUserMenu(false);
    try {
      await authService.logout();
      dispatch(logoutAction());
    } finally {
      setIsLoggingOut(false);
    }
  }, [dispatch, isLoggingOut]);

  const handleRecharge = useCallback(async () => {
    if (!userInfo?.token) {
      window.dispatchEvent(
        new CustomEvent('app:showToast', { detail: '用户信息不完整，请重新登录' }),
      );
      return;
    }
    if (isRecharging) return;

    setIsRecharging(true);
    try {
      const tempTokenResult = await authService.issueTempToken('enterprise_recharge', userInfo.token);
      if (!tempTokenResult.success || !tempTokenResult.identityToken) {
        const message = tempTokenResult.message?.includes('网络')
          ? '网络连接失败，请检查网络后重试'
          : `获取充值凭证失败：${tempTokenResult.message || '未知错误'}`;
        window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
        return;
      }

      const { getRechargeWebUrl } = await import('../services/endpoints');
      const rechargeUrl = `${getRechargeWebUrl()}?IdentityToken=${tempTokenResult.identityToken}`;
      await electronApi?.shell.openExternal(rechargeUrl);
    } catch (error) {
      const message = error instanceof Error
        ? `充值跳转失败：${error.message}`
        : '充值跳转失败，请稍后重试';
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
    } finally {
      setTimeout(() => {
        setIsRecharging(false);
      }, 2000);
    }
  }, [electronApi, isRecharging, userInfo]);

  useEffect(() => {
    const handleSearch = () => {
      onShowCowork();
      setIsSearchOpen(true);
    };
    window.addEventListener(CoworkUiEvent.ShortcutSearch, handleSearch);
    return () => {
      window.removeEventListener(CoworkUiEvent.ShortcutSearch, handleSearch);
    };
  }, [onShowCowork]);

  useEffect(() => {
    if (!isCollapsed) return;
    setIsSearchOpen(false);
    setIsBatchMode(false);
    setBatchAgentId(null);
    setBatchSelectableItems([]);
    setSelectedKeys(new Set());
    setShowBatchDeleteConfirm(false);
  }, [isCollapsed]);

  const handleSelectSession = async (session: CoworkSessionSummary) => {
    const agentId = session.agentId?.trim() || AgentId.Main;
    try {
      if (agentId !== currentAgentId) {
        agentService.switchAgent(agentId, { targetSessionId: session.id });
        await coworkService.loadSessions(agentId);
      }
      onShowCowork();
      await coworkService.loadSession(session.id);
    } finally {
      coworkService.finishSessionNavigation(session.id);
    }
  };

  const handleEnterBatchMode = useCallback((sessionId: string, agentId: string) => {
    reportSidebarAction('batch_mode_enter', {
      source: 'home_agent_sidebar',
      agentType: normalizeAgentId(agentId) === AgentId.Main ? 'main' : 'custom',
      selectedCount: 1,
    });
    setIsBatchMode(true);
    setBatchAgentId(agentId);
    setBatchSelectableItems([]);
    setSelectedKeys(new Set([createSessionBatchKey(sessionId)]));
  }, []);

  const handleExitBatchMode = useCallback(() => {
    reportSidebarAction('batch_mode_exit', {
      source: 'home_agent_sidebar',
      agentType: batchAgentId === AgentId.Main ? 'main' : 'custom',
      ...getBatchSelectionSummary(),
    });
    setIsBatchMode(false);
    setBatchAgentId(null);
    setBatchSelectableItems([]);
    setSelectedKeys(new Set());
    setShowBatchDeleteConfirm(false);
  }, [batchAgentId, getBatchSelectionSummary]);

  const handleBatchSelectableItemsChange = useCallback((items: AgentSidebarBatchItem[]) => {
    setBatchSelectableItems(items);
    setSelectedKeys((previous) => {
      if (!batchAgentId || items.length === 0) return previous;
      const itemKeySet = new Set(items.map((item) => item.key));
      const next = new Set(Array.from(previous).filter((key) => itemKeySet.has(key)));
      return next.size === previous.size ? previous : next;
    });
  }, [batchAgentId]);

  const handleToggleSelection = useCallback((selectionKey: string, agentId: string) => {
    if (batchAgentId && normalizeAgentId(agentId) !== batchAgentId) return;
    setSelectedKeys(prev => {
      const next = new Set(prev);
      const targetSelected = !next.has(selectionKey);
      if (next.has(selectionKey)) {
        next.delete(selectionKey);
      } else {
        next.add(selectionKey);
      }
      reportSidebarAction('batch_item_toggle', {
        source: 'home_agent_sidebar',
        agentType: normalizeAgentId(agentId) === AgentId.Main ? 'main' : 'custom',
        selectedCount: next.size,
        selectableCount: batchSelectableItems.length,
        targetSelected,
      });
      return next;
    });
  }, [batchAgentId, batchSelectableItems.length]);

  const handleSelectAll = useCallback(() => {
    if (batchSelectableItems.length === 0) return;
    setSelectedKeys(prev => {
      const selectedVisibleCount = batchSelectableItems.filter((item) => prev.has(item.key)).length;
      if (selectedVisibleCount === batchSelectableItems.length) {
        reportSidebarAction('batch_select_all_toggle', {
          source: 'home_agent_sidebar',
          agentType: batchAgentId === AgentId.Main ? 'main' : 'custom',
          selectedCount: 0,
          selectableCount: batchSelectableItems.length,
          isSelectAllChecked: false,
        });
        return new Set();
      }
      reportSidebarAction('batch_select_all_toggle', {
        source: 'home_agent_sidebar',
        agentType: batchAgentId === AgentId.Main ? 'main' : 'custom',
        selectedCount: batchSelectableItems.length,
        selectableCount: batchSelectableItems.length,
        isSelectAllChecked: true,
      });
      return new Set(batchSelectableItems.map((item) => item.key));
    });
  }, [batchAgentId, batchSelectableItems]);

  const handleBatchDeleteClick = useCallback(() => {
    if (selectedKeys.size === 0) return;
    reportSidebarAction('batch_delete_confirm_open', {
      source: 'home_agent_sidebar',
      agentType: batchAgentId === AgentId.Main ? 'main' : 'custom',
      ...getBatchSelectionSummary(),
    });
    setShowBatchDeleteConfirm(true);
  }, [batchAgentId, getBatchSelectionSummary, selectedKeys.size]);

  const handleBatchDelete = useCallback(async () => {
    if (selectedKeys.size === 0) return;
    const items = Array.from(selectedKeys)
      .filter((key) => batchSelectableKeySet.size === 0 || batchSelectableKeySet.has(key))
      .map((key) => batchSelectableItemByKey.get(key))
      .filter((item): item is AgentSidebarBatchItem => Boolean(item));
    if (items.length === 0) return;

    const sessionIds = items
      .filter((item) => item.kind === AgentSidebarBatchItemKind.Session)
      .map((item) => item.sessionId);
    const selectedSessionCount = sessionIds.length;

    reportSidebarAction('batch_delete_submit', {
      source: 'home_agent_sidebar',
      agentType: batchAgentId === AgentId.Main ? 'main' : 'custom',
      selectedCount: items.length,
      selectedSessionCount,
      selectedSubagentCount: 0,
      selectableCount: batchSelectableItems.length,
    });

    let deletedSessions = false;
    if (sessionIds.length > 0) {
      deletedSessions = await coworkService.deleteSessions(sessionIds);
    }

    if (!deletedSessions) {
      reportSidebarAction('batch_delete_failed', {
        source: 'home_agent_sidebar',
        agentType: batchAgentId === AgentId.Main ? 'main' : 'custom',
        result: 'failed',
        selectedCount: items.length,
        selectedSessionCount,
        selectedSubagentCount: 0,
        selectableCount: batchSelectableItems.length,
      });
      return;
    }
    reportSidebarAction('batch_delete_success', {
      source: 'home_agent_sidebar',
      agentType: batchAgentId === AgentId.Main ? 'main' : 'custom',
      result: 'success',
      selectedCount: items.length,
      selectedSessionCount,
      selectedSubagentCount: 0,
      selectableCount: batchSelectableItems.length,
    });
    if (deletedSessions) {
      setDeletedSessionIds(sessionIds);
    }
    handleExitBatchMode();
  }, [
    batchAgentId,
    batchSelectableItemByKey,
    batchSelectableItems.length,
    batchSelectableKeySet,
    selectedKeys,
    handleExitBatchMode,
  ]);

  const handleResizeStart = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (isCollapsed) return;
    event.preventDefault();
    isResizingRef.current = true;
    setIsResizing(true);
    resizeStartXRef.current = event.clientX;
    resizeStartWidthRef.current = sidebarWidth;
    document.body.classList.add('select-none');

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isResizingRef.current) return;
      const nextWidth = resizeStartWidthRef.current + moveEvent.clientX - resizeStartXRef.current;
      if (nextWidth < MIN_SIDEBAR_WIDTH) {
        isResizingRef.current = false;
        setIsResizing(false);
        document.body.classList.remove('select-none');
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
        onToggleCollapse();
        return;
      }
      const clampedWidth = Math.min(MAX_SIDEBAR_WIDTH, nextWidth);
      setSidebarWidth(clampedWidth);
      onWidthChange?.(clampedWidth);
    };

    const handleMouseUp = () => {
      isResizingRef.current = false;
      setIsResizing(false);
      document.body.classList.remove('select-none');
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  }, [isCollapsed, onToggleCollapse, onWidthChange, sidebarWidth]);

  useEffect(() => {
    return () => {
      document.body.classList.remove('select-none');
    };
  }, []);

  return (
    <aside
      data-skin-sidebar="true"
      className={`relative shrink-0 overflow-hidden bg-[var(--sidebar-background)] font-normal ${
        isResizing ? '' : 'sidebar-transition'
      }`}
      style={{ width: isCollapsed ? 0 : sidebarWidth, '--sidebar-skin-width': `${sidebarWidth}px` } as React.CSSProperties}
    >
      <div
        className={`flex h-full flex-col transition-opacity ease-out ${
          isCollapsed ? 'pointer-events-none opacity-0' : 'opacity-100'
        }`}
        style={{
          width: sidebarWidth,
          transitionDuration: `${SIDEBAR_COLLAPSE_TRANSITION_MS}ms`,
        }}
      >
      <div className={showHeaderRow ? 'shrink-0 pb-[26px]' : 'shrink-0 pb-[26px] pt-[60px]'}>
        {showHeaderRow && (
          <div data-skin-sidebar-header="true" className="draggable sidebar-header-drag h-[92px] px-5 pt-5">
            <div className={`flex h-4 items-center justify-end gap-4 ${isMac ? 'pl-[68px]' : ''}`}>
              <button
                type="button"
                onClick={onToggleCollapse}
                className="non-draggable inline-flex h-4 w-4 items-center justify-center text-secondary transition-colors hover:text-foreground"
                aria-label={isCollapsed ? i18nService.t('expand') : i18nService.t('collapse')}
              >
                <SidebarToggleIcon className="h-4 w-4" isCollapsed={isCollapsed} />
              </button>
              <button
                type="button"
                onClick={() => {
                  reportSidebarAction('open_search', { activeView, isCollapsed });
                  onShowCowork();
                  setIsSearchOpen(true);
                }}
                className="non-draggable inline-flex h-4 w-4 items-center justify-center text-secondary transition-colors hover:text-foreground"
                aria-label={i18nService.t('search')}
                title={i18nService.t('search')}
              >
                <AliSearchIcon className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-[18px] flex h-[38px] min-w-0 flex-col gap-1">
              <div
                className="truncate text-[18px] font-bold leading-[22px] text-[#181818] dark:text-foreground"
                title={systemName ?? undefined}
              >
                {systemName || i18nService.t('cowork')}
              </div>
              {appVersion && (
                <div className="truncate text-xs font-normal leading-3 text-[#797979] dark:text-secondary">
                  {appVersion}
                </div>
              )}
            </div>
          </div>
        )}
        <div className={`space-y-0.5 px-[10px] ${showHeaderRow ? 'mt-4' : ''}`}>
          <button
            type="button"
            data-onboarding-target="new-task"
            onClick={() => {
              reportSidebarAction('new_task', { activeView, isCollapsed });
              onNewChat();
            }}
            className={isNewTaskSelected ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={isNewTaskSelected ? 'page' : undefined}
          >
            <SidebarMenuIcon name={SidebarMenuIconName.NewTask} className={sidebarMenuIconClassName} />
            {i18nService.t('newChat')}
          </button>
          <button
            type="button"
            onClick={() => {
              reportSidebarAction('open_scheduled_tasks', { activeView, isCollapsed });
              setIsSearchOpen(false);
              onShowScheduledTasks();
            }}
            className={activeView === 'scheduledTasks' ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={activeView === 'scheduledTasks' ? 'page' : undefined}
          >
            <SidebarScheduledTaskIcon className={sidebarMenuIconClassName} />
            {i18nService.t('scheduledTasks')}
          </button>
          <div
            className="relative mt-1"
            onMouseEnter={showSkillsMenu}
            onMouseLeave={() => setSkillsMenuPosition(null)}
            onFocus={showSkillsMenu}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setSkillsMenuPosition(null);
              }
            }}
          >
            <button
              ref={skillsMenuTriggerRef}
              type="button"
              onClick={() => {
                reportSidebarAction('open_skills', { activeView, isCollapsed });
                setIsSearchOpen(false);
                onShowSkills();
              }}
              className={`${activeView === 'skills' || activeView === 'mcp' || activeView === 'kits' ? activeSidebarNavItemClassName : sidebarNavItemClassName} h-[30px]`}
              aria-current={activeView === 'skills' || activeView === 'mcp' || activeView === 'kits' ? 'page' : undefined}
              aria-haspopup="menu"
              aria-expanded={skillsMenuPosition !== null}
              aria-label={i18nService.t('skillsAndConnectors')}
              title={i18nService.t('skillsAndConnectors')}
            >
              <span
                aria-hidden="true"
                className={`${sidebarMenuIconClassName} bg-current`}
                style={{
                  WebkitMask: `url("${import.meta.env.BASE_URL}new/NW_icon_skill.svg") center / contain no-repeat`,
                  mask: `url("${import.meta.env.BASE_URL}new/NW_icon_skill.svg") center / contain no-repeat`,
                }}
              />
              <span className="min-w-0 truncate">{i18nService.t('skillsAndConnectors')}</span>
            </button>
            {skillsMenuPosition && (
              <div
                role="menu"
                className="fixed z-[60] h-[130px] w-40 rounded-lg border border-[#E1E3E8] bg-white p-2 shadow-lg dark:border-border dark:bg-surface"
                style={{ left: skillsMenuPosition.left, top: skillsMenuPosition.top }}
              >
                {[
                  { key: 'skills', label: i18nService.t('skills'), icon: 'icon-NW_icon_jineng1', action: onShowSkills },
                  { key: 'mcp', label: i18nService.t('connectors'), icon: 'icon-NW_icon_lianjieqi', action: onShowMcp },
                  { key: 'kits', label: i18nService.t('kits'), icon: 'icon-NW_icon_zhuanjiataojian', action: onShowKits },
                ].map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsSearchOpen(false);
                      setSkillsMenuPosition(null);
                      item.action();
                    }}
                    aria-current={activeView === item.key ? 'page' : undefined}
                    className="sidebar-interactive-row sidebar-navigation-item flex h-[38px] w-36 items-center gap-[4px] rounded-lg px-2 text-left text-[14px] font-[400] leading-5 text-[#181818] transition-colors dark:text-foreground"
                  >
                    <i className={`iconfont ${item.icon} inline-flex h-4 w-4 shrink-0 items-center justify-center`} style={{ fontSize: 16, lineHeight: 1 }} aria-hidden="true" />
                    <span className="font-[400]">{item.label}</span>
                    {activeView === item.key && (
                      <svg
                        aria-hidden="true"
                        width="9"
                        height="7"
                        viewBox="0 0 9 7"
                        fill="none"
                        className="ml-auto h-[7px] w-[9px] shrink-0 text-[#294AFB]"
                      >
                        <path
                          d="M0.75 3.5 3.25 6.25 8.25 0.75"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              reportSidebarAction('open_agents', { activeView, isCollapsed });
              setIsSearchOpen(false);
              onShowAgents();
            }}
            className={`${activeView === 'agents' ? activeSidebarNavItemClassName : sidebarNavItemClassName} h-[30px] mt-1`}
            style={{ paddingRight: 0 }}
            aria-current={activeView === 'agents' ? 'page' : undefined}
            title={i18nService.t('myAgents')}
          >
            <SidebarMenuIcon name={SidebarMenuIconName.DigitalEmployee} className={sidebarMenuIconClassName} />
            <span className="min-w-0 truncate">{i18nService.t('myAgents')}</span>
            {i18nService.getLanguage() === 'zh' && (
              <span
                className="ml-auto shrink-0 text-[11px] font-normal text-[#7E7E7E]"
                style={{ lineHeight: '14px', padding: '6px 10px 6px 0' }}
              >
                {i18nService.t('soloCompany')}
              </span>
            )}
          </button>
          {/* [网站功能已注释] 隐藏侧边栏「网站」入口
          <button
            type="button"
            onClick={() => {
              reportSidebarAction('open_sites', { activeView, isCollapsed });
              setIsSearchOpen(false);
              onShowSites();
            }}
            className={activeView === 'sites' ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={activeView === 'sites' ? 'page' : undefined}
          >
            <SidebarSitesIcon className="h-4 w-4 shrink-0" />
            {i18nService.t('sitesTitle')}
          </button>
          */}
          <button
            type="button"
            onClick={() => {
              reportSidebarAction('open_library', { activeView, isCollapsed });
              setIsSearchOpen(false);
              onShowLibrary();
            }}
            className={activeView === 'library' ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={activeView === 'library' ? 'page' : undefined}
          >
            <span
              aria-hidden="true"
              className={`${sidebarMenuIconClassName} bg-current`}
              style={{
                WebkitMask: `url("${import.meta.env.BASE_URL}new/NW_icon_file.svg") center / contain no-repeat`,
                mask: `url("${import.meta.env.BASE_URL}new/NW_icon_file.svg") center / contain no-repeat`,
              }}
            />
            <span className="min-w-0 truncate">{i18nService.t('librarySidebarTitle')}</span>
          </button>
          {/* 【Demo】进化工坊（1030 需求 3.3 自进化），设计定稿后转正 */}
          <button
            type="button"
            onClick={() => {
              reportSidebarAction('open_workshop', { activeView, isCollapsed });
              setIsSearchOpen(false);
              onShowWorkshop();
            }}
            className={activeView === 'workshop' ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={activeView === 'workshop' ? 'page' : undefined}
            title="进化工坊"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              className={sidebarMenuIconClassName}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456Z"
              />
            </svg>
            <span className="min-w-0 truncate">进化工坊</span>
          </button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        {/* 侧边栏底部广告位（client banner）已于 2026-09-29 整体下线，
            这里固定 pb-10 即可，不再需要按广告可见性动态预留底部内边距。 */}
        <div
          className="scrollbar-hidden h-full overflow-y-auto px-2.5 pb-10"
        >
          <MyAgentSidebarTree
            isBatchMode={isBatchMode}
            batchAgentId={batchAgentId}
            deletedSessionIds={deletedSessionIds}
            selectedKeys={selectedKeys}
            onShowCowork={onShowCowork}
            onTaskSelected={(params) => {
              console.debug('[Sidebar] reporting agent sidebar task selection analytics');
              void reportYdAnalyzer({
                action: LogReporterAction.SidebarAction,
                source: 'home_agent_sidebar',
                actionType: 'select_task',
                activeView,
                ...params,
              });
            }}
            onSidebarAction={(actionType, params) => {
              reportSidebarAction(actionType, {
                source: 'home_agent_sidebar',
                ...params,
              });
            }}
            onToggleSelection={handleToggleSelection}
            onEnterBatchMode={handleEnterBatchMode}
            onBatchSelectableItemsChange={handleBatchSelectableItemsChange}
          />
        </div>
      </div>
      {!isCollapsed && (
        <div
          className="non-draggable absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-primary/30 active:bg-primary/50 transition-colors"
          onMouseDown={handleResizeStart}
        />
      )}
      <CoworkSearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        sessions={sessions}
        currentSessionId={currentSessionId}
        onSelectSession={handleSelectSession}
      />
      {!isBatchMode && updateNotice && (
        <div className="non-draggable px-3 pt-1.5">{updateNotice}</div>
      )}
      {isBatchMode ? (
        <div className="border-t border-border/60 px-3 pb-3 pt-2">
          <div className="mb-2 flex min-w-0 items-center justify-between gap-2">
            <span className="min-w-0 truncate text-xs text-secondary">
              {i18nService
                .t('batchSelectionScope')
                .replace('{agent}', batchAgentName ?? '')
                .replace('{count}', String(selectedKeys.size))}
            </span>
            <button
              type="button"
              onClick={handleExitBatchMode}
              className="shrink-0 rounded-md px-1.5 py-1 text-xs font-normal text-secondary transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
            >
              {i18nService.t('batchCancel')}
            </button>
          </div>
          <div className="flex items-center gap-2">
            <label className="inline-flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-[length:var(--lobster-text-sidebarCompact)] font-normal text-foreground transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
              <input
                type="checkbox"
                checked={isBatchSelectAllChecked}
                onChange={handleSelectAll}
                disabled={batchSelectableItems.length === 0}
                className="h-3.5 w-3.5 shrink-0 rounded border-gray-300 accent-primary disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600"
              />
              <span className="truncate">{i18nService.t('batchSelectAll')}</span>
            </label>
            <button
              type="button"
              onClick={handleBatchDeleteClick}
              disabled={selectedKeys.size === 0}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] font-normal transition-colors ${
                selectedKeys.size > 0
                  ? 'bg-red-500 text-white hover:bg-red-600'
                  : 'cursor-not-allowed bg-gray-200 text-gray-400 dark:bg-gray-700 dark:text-gray-500'
              }`}
            >
              <TrashIcon className="h-4 w-4" />
              {i18nService.t('batchDelete')} ({selectedKeys.size})
            </button>
          </div>
        </div>
      ) : (
        <div className="shrink-0 pb-4 pt-2 transition-[padding-top] duration-200 ease-out">
          <div className="flex items-center px-5 pt-1">
            {!hideLogin && (
              <div className="relative min-w-0 flex-1">
                {isLoggedIn && userInfo && (
                  <>
                    <div
                      ref={userMenuTriggerRef}
                      className="flex cursor-pointer items-center gap-2 rounded-lg py-2 pr-2"
                      onClick={() => {
                        void handleUserMenuClick();
                      }}
                    >
                      <WebpLogo
                        iconUrl={logoUrl}
                        className="rounded-full"
                        style={{ width: 32, height: 32, objectFit: 'cover' }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-normal leading-[18px] text-[#181818] dark:text-foreground">
                          {userInfo.userName || userInfo.nickname || i18nService.t('user')}
                        </div>
                        {userInfo.role && (
                          <div className="mt-0.5 truncate text-[11px] leading-3 text-[#797979] dark:text-secondary">
                            {userInfo.role}
                          </div>
                        )}
                      </div>
                    </div>
                    {showUserMenu && userMenuPosition && (
                      <div
                        ref={userMenuCardRef}
                        className="fixed z-50 rounded-xl border border-[#E5E5E5] bg-white shadow-xl dark:border-border dark:bg-surface"
                        style={{
                          minWidth: '340px',
                          maxWidth: '500px',
                          padding: '20px',
                          left: `${userMenuPosition.left}px`,
                          bottom: `${userMenuPosition.bottom}px`,
                        }}
                      >
                        <div className="mb-4">
                          <div className="min-w-0">
                            <div className="flex items-center justify-between gap-2 text-foreground">
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className="truncate"
                                  style={{
                                    fontFamily:
                                      'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                                    fontSize: '16px',
                                    fontWeight: 400,
                                    lineHeight: '22px',
                                  }}
                                >
                                  {userInfo.userName || userInfo.nickname || '用户'}
                                </span>
                                <span
                                  className="truncate text-secondary"
                                  style={{
                                    fontFamily:
                                      'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                                    fontSize: '12px',
                                    lineHeight: '18px',
                                  }}
                                >
                                  {userInfo.phone}
                                </span>
                              </div>
                              {userInfo.role && (
                                <span
                                  className="bg-[#F5F6F7] text-secondary dark:bg-[rgba(141,141,141,0.1)] dark:text-[#8B8FA4]"
                                  style={{
                                    borderRadius: '4px',
                                    padding: '4.5px 8px',
                                    fontSize: '12px',
                                    lineHeight: '18px',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {userInfo.role}
                                </span>
                              )}
                            </div>
                            {(userInfo.enterpriseName || userInfo.deptId) && (
                              <div className="flex items-stretch my-4 text-xs text-secondary before:content-[''] before:block before:w-[2px] before:bg-[#294AFB] before:mr-2 before:my-px before:shrink-0">
                                <div className="flex min-w-0 flex-col">
                                  {userInfo.enterpriseName && (
                                    <div className="flex items-center gap-1">
                                      {/* <img
                                        src={`${import.meta.env.BASE_URL}house.svg`}
                                        alt="enterprise"
                                        style={{ width: '14px', height: '14px', flexShrink: 0 }}
                                      /> */}
                                      <span className="sidebar-identity-name truncate text-foreground dark:text-[#fff]">
                                        {userInfo.enterpriseName}
                                      </span>
                                    </div>
                                  )}
                                  {userInfo.deptId && (
                                    <div className="flex items-center mt-2.5">
                                      <span className="sidebar-identity-id truncate dark:text-[#878B9F]">
                                        ID {userInfo.deptId}
                                      </span>
                                      <CopyButton
                                        value={userInfo.deptId}
                                        className="ml-2"
                                        iconClassName="copy-button-icon sidebar-copy-btn-sm"
                                        ariaLabel="复制ID"
                                      />
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>

                        {typeof userInfo.computeBalance === 'number' && (
                          <div
                            className="flex items-center justify-between dark:!bg-[linear-gradient(270deg,#2f3342_0%,#1e232f_100%)]"
                            style={{
                              backgroundImage: `url(${import.meta.env.BASE_URL}005.png)`,
                              backgroundSize: '100% 100%',
                              backgroundPosition: 'center',
                              backgroundRepeat: 'no-repeat',
                              borderRadius: '8px',
                              padding: '16px 20px',
                              marginBottom: '16px',
                              minHeight: '66px',
                            }}
                          >
                            <span
                              className="text-foreground"
                              style={{
                                fontFamily:
                                  'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                                fontSize: '12px',
                                fontWeight: 400,
                                lineHeight: '20px',
                              }}
                            >
                              企业算力余额
                            </span>
                            <span
                              className="text-foreground"
                              style={{
                                fontFamily:
                                  'DIN Alternate, PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                                fontSize: '30px',
                                fontWeight: 400,
                                lineHeight: '1',
                              }}
                            >
                              {userInfo.computeBalance.toLocaleString('en-US', {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </span>
                          </div>
                        )}

                        <div className="flex w-full gap-3">
                          {isEnterpriseAdminRole(userInfo.roleId) && (
                            <button
                              type="button"
                              onClick={() => {
                                void handleRecharge();
                              }}
                              onMouseEnter={() => setIsRechargeHovered(true)}
                              onMouseLeave={() => setIsRechargeHovered(false)}
                              disabled={isRecharging}
                              className={`sidebar-action-btn rounded-lg border-none text-[#fff] transition-colors ${isRechargeHovered && !isRecharging ? 'bg-[#1E3FD9]' : 'bg-[#294AFB]'}`}
                            >
                              <i className="iconfont icon-ico_chongzhi sidebar-action-btn-icon" />
                              <span>{isRecharging ? '处理中...' : '算力充值'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              void handleLogout();
                            }}
                            disabled={isLoggingOut}
                            className="sidebar-action-btn rounded-lg border border-[#E5E5E5] text-[#2B2B2B] transition-colors hover:bg-[#F5F6F7] dark:border-[#3A3D4F] dark:text-[#fff] dark:hover:bg-surface"
                          >
                            <i className="iconfont icon-ico_tuichu sidebar-action-btn-icon" />
                            <span>{isLoggingOut ? '退出中...' : '退出登录'}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
            <div className="ml-auto flex shrink-0 items-center justify-end">
              <button
                type="button"
                onClick={() => onShowSettings()}
                className={sidebarBottomIconButtonClassName}
                aria-label={i18nService.t('settings')}
              >
                <i
                  className="iconfont icon-Nw_icon_jinengguanli h-4 w-4 shrink-0"
                  style={{ color: '#6B6B6B', fontSize: 16, lineHeight: 1 }}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Batch Delete Confirmation Modal */}
      {showBatchDeleteConfirm && (
        <Modal
          onClose={() => {
            reportSidebarAction('batch_delete_cancel', {
              source: 'home_agent_sidebar',
              agentType: batchAgentId === AgentId.Main ? 'main' : 'custom',
              ...getBatchSelectionSummary(),
            });
            setShowBatchDeleteConfirm(false);
          }}
          className="w-full max-w-sm mx-4 bg-surface rounded-2xl shadow-xl overflow-hidden"
        >
          <div className="flex items-center gap-3 px-5 py-4">
            <div className="p-2 rounded-full bg-red-100 dark:bg-red-900/30">
              <ExclamationTriangleIcon className="h-4 w-4 text-red-600 dark:text-red-500" />
            </div>
            <h2 className="text-base font-normal text-foreground">
              {i18nService.t('batchDeleteConfirmTitle')}
            </h2>
          </div>
          <div className="px-5 pb-4">
            <p className="text-sm text-secondary">
              {i18nService
                .t('batchDeleteConfirmMessage')
                .replace('{count}', String(selectedKeys.size))}
            </p>
          </div>
          <div className="flex items-center justify-end gap-3 px-5 py-4 border-t border-border">
            <button
              onClick={() => {
                reportSidebarAction('batch_delete_cancel', {
                  source: 'home_agent_sidebar',
                  agentType: batchAgentId === AgentId.Main ? 'main' : 'custom',
                  ...getBatchSelectionSummary(),
                });
                setShowBatchDeleteConfirm(false);
              }}
              className="px-4 py-2 text-sm font-normal rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            >
              {i18nService.t('cancel')}
            </button>
            <button
              onClick={handleBatchDelete}
              className="px-4 py-2 text-sm font-normal rounded-lg bg-red-500 hover:bg-red-600 text-white transition-colors"
            >
              {i18nService.t('batchDelete')} ({selectedKeys.size})
            </button>
          </div>
        </Modal>
      )}
      </div>
    </aside>
  );
};

export default Sidebar;
