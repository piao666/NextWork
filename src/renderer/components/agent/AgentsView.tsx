import './employeeAppearance.css';

import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, FolderIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { DefaultAgentAvatarIcon, isExternalAgentImageAvatarIcon } from '@shared/agent/avatar';
import type { Platform } from '@shared/platform';
import { PlatformRegistry } from '@shared/platform';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';

import { agentService } from '../../services/agent';
import { coworkService } from '../../services/cowork';
import { findMissingInstalledSkillIds } from '../../services/employeeProtocol';
import { type Employee, type EmployeeCascadePrimaryNode, type EmployeeCategory, type EmployeePrimaryCategory, employeesService } from '../../services/employees';
import { i18nService } from '../../services/i18n';
import { imService } from '../../services/im';
import { skillService } from '../../services/skill';
import { websocketService } from '../../services/websocket';
import { RootState } from '../../store';
import { selectCoworkConfig } from '../../store/selectors/coworkSelectors';
import type { Agent } from '../../types/agent';
import type { IMGatewayConfig } from '../../types/im';
import { FALLBACK_AGENT_AVATAR_FILENAME, handleAvatarImgError, toWebpPresetAvatar } from '../../utils/agentAvatar';
import { isDefaultQuickCommand, resolveDefaultQuickCommandPrompt } from '../../utils/agentQuickCommands';
import { matchesOpenClawModelRef, resolveOpenClawModelRef, toOpenClawModelRef } from '../../utils/openclawModelRef';
import { getCompactFolderName } from '../../utils/path';
import { getVisibleIMPlatforms } from '../../utils/regionFilter';
import Toast from '../common/Toast';
import FolderSelectorPopover from '../cowork/FolderSelectorPopover';
import EmployeeIcon from '../icons/EmployeeIcon';
import { EmployeeIconName } from '../icons/employeeIconData';
import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
// AgentSummary 类型现在�?Redux store 导入，不需要在这里重复定义
// �?src/renderer/store/slices/agentSlice.ts
import MarkdownContent from '../MarkdownContent';
import { getModelSelectorModels } from '../modelSelectorModels';
import Tooltip, { TooltipAppearance, TooltipPosition } from '../ui/Tooltip';
import WindowTitleBar from '../window/WindowTitleBar';
import AgentAvatar from './AgentAvatar';
import AgentCreateModal from './AgentCreateModal';
import AgentSettingsPanel from './AgentSettingsPanel';
import AgentSkillSelector from './AgentSkillSelector';
import { EMPLOYEE_AVATAR_PATHS } from './employeeAvatars';
import EmployeeDeleteDialog from './EmployeeDeleteDialog';
import { EmployeeFeedbackKind, EmployeeUpdateButtonState, getEmployeeUpdateButtonState } from './employeeFeedback';
import EmployeeFeedbackToast from './EmployeeFeedbackToast';
import EmployeeTaskErrorIcon from './EmployeeTaskErrorIcon';

interface AgentsViewProps {
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  onShowCowork?: (options?: AgentSwitchOptions) => void;
  updateBadge?: React.ReactNode;
  forceMarketOpenRequestId?: number;
}

interface AgentSwitchOptions {
  prefillPrompt?: string;
}

type TabType = 'pending' | 'myAgents' | `primary-${number}`;

const PRIMARY_CATEGORY_NAME_MAX_LENGTH = 4;
const SECONDARY_CATEGORY_NAME_MAX_LENGTH = 4;
const MARKET_CARD_ACTION_CLASS_NAME = 'relative flex h-6 w-6 shrink-0 items-center justify-center gap-0.5 rounded-md bg-black/[0.05] p-2 text-[#181818] transition-colors hover:bg-black/[0.08] disabled:cursor-wait dark:bg-white/10 dark:text-foreground dark:hover:bg-white/20';
const MARKET_CARD_GRID_CLASS_NAME = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-4';
// 预设头像统一使用 .webp 版本（由 scripts/convert-avatars-webp.cjs 生成），大幅减小体积
const FALLBACK_AGENT_AVATAR_SRC = `${import.meta.env.BASE_URL}${FALLBACK_AGENT_AVATAR_FILENAME}`;
// IM 绑定 toggle 的引擎 sync 防抖窗口：写库仍立即生效，但引擎 sync+restart
// 合并成一次，避免连点多个机器人导致"点一次启动一次引擎"。
const IM_SYNC_DEBOUNCE_MS = 600;

const getPrimaryTabKey = (primaryCategoryId: number): TabType => `primary-${primaryCategoryId}`;

// 数字员工界面取消类按钮：深色下去掉白底，改用主题边框色
const isDarkMode = (): boolean => document.documentElement.classList.contains('dark');
const getPrimaryCategoryIdFromTab = (tab: TabType): number | null => {
  if (!tab.startsWith('primary-')) return null;
  const id = Number.parseInt(tab.slice('primary-'.length), 10);
  return Number.isFinite(id) ? id : null;
};

const orderPrimaryCategoriesForTabs = (categories: EmployeePrimaryCategory[]) => [
  ...categories.filter(category => !category.isDefault),
  ...categories.filter(category => category.isDefault),
];

const isEmployeeListTab = (tab: TabType) => tab.startsWith('primary-');

const formatPrimaryCategoryName = (categoryName: string): string => {
  return categoryName.length > PRIMARY_CATEGORY_NAME_MAX_LENGTH
    ? `${categoryName.slice(0, PRIMARY_CATEGORY_NAME_MAX_LENGTH)}...`
    : categoryName;
};

const formatSecondaryCategoryName = (categoryName: string): string => {
  return categoryName.length > SECONDARY_CATEGORY_NAME_MAX_LENGTH
    ? `${categoryName.slice(0, SECONDARY_CATEGORY_NAME_MAX_LENGTH)}...`
    : categoryName;
};

const CategoryNameTooltip: React.FC<{
  text: string;
  children: React.ReactNode;
  className?: string;
  enabled?: boolean;
}> = ({ text, children, className = '', enabled = true }) => (
  <Tooltip
    portal
    appearance={TooltipAppearance.Employee}
    content={text}
    disabled={!enabled}
    className={`shrink-0 ${className}`}
    position={TooltipPosition.Top}
    delay={150}
  >
    {children}
  </Tooltip>
);

const simplifyQuickCommands = (commands?: Employee['quickCommands']) => (
  commands?.map(cmd => ({
    title: cmd.title,
    prompt: cmd.prompt,
    isDefault: isDefaultQuickCommand(cmd),
  })) || []
);

/** 头像选择器里的单个预设头像项：直接渲染 webp，缺失时兜底到默认头像 */
const PresetAvatarOption: React.FC<{ src: string; onSelect: () => void }> = ({ src, onSelect }) => {
  const [shadowed, setShadowed] = useState(false);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-label={i18nService.t('employeeChooseAvatar')}
      className="employee-avatar-option"
    >
      <img
        src={src}
        alt=""
        className="w-full h-full block rounded-full transition-all"
        loading="lazy"
        decoding="async"
        onError={(e) => {
          e.currentTarget.src = handleAvatarImgError(e.currentTarget.src);
        }}
        style={{
          objectFit: 'cover',
          objectPosition: 'center',
          filter: shadowed ? 'drop-shadow(0px 4px 10px rgba(0, 0, 0, 0.1))' : 'none',
        }}
        onMouseEnter={() => setShadowed(true)}
        onMouseLeave={() => setShadowed(false)}
      />
    </button>
  );
};

const AgentsView: React.FC<AgentsViewProps> = ({
  isSidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  onShowCowork,
  updateBadge,
  forceMarketOpenRequestId,
}) => {
  const isMac = window.electron?.platform === 'darwin';
  const isWindows = window.electron?.platform === 'win32';
  const agents = useSelector((state: RootState) => state.agent.agents);
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const isLoggedIn = useSelector((state: RootState) => state.login.isLoggedIn);

  // 只有�?currentAgentId 不是 'main' 时才使用它初始化
  const initialSelectedId = currentAgentId !== 'main' ? currentAgentId : null;
  const [activeTab, setActiveTab] = useState<TabType>('pending');
  const [primaryCategories, setPrimaryCategories] = useState<EmployeePrimaryCategory[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(initialSelectedId);
  const [marketEmployees, setMarketEmployees] = useState<Employee[]>([]); // 当前显示的员工列表（受分类和搜索影响�?
  const [allMarketEmployees, setAllMarketEmployees] = useState<Employee[]>([]); // 所有员工列表（不受分类和搜索影响）
  const [updatableCount, setUpdatableCount] = useState<number>(0); // 可更新的员工数量
  const [categories, setCategories] = useState<EmployeeCategory[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [searchKeyword, setSearchKeyword] = useState<string>(''); // 搜索关键�?
  const [refreshMarketTrigger, setRefreshMarketTrigger] = useState<number>(0); // 用于触发市场数据刷新
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [settingsAgentId, setSettingsAgentId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showCreateSuccessToast, setShowCreateSuccessToast] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [updatableEmployeeIds, setUpdatableEmployeeIds] = useState<Set<number>>(new Set()); // 可更新的员工ID集合
  const [batchUpdateConfirm, setBatchUpdateConfirm] = useState<{ show: boolean; count: number }>({ show: false, count: 0 }); // 批量更新确认对话�?
  const [showUpdateConfirm, setShowUpdateConfirm] = useState<{ show: boolean; employeeId: number; employeeName: string } | null>(null); // 单个更新确认对话�?
  const [feedback, setFeedback] = useState<{ kind: EmployeeFeedbackKind } | null>(null);
  const dismissFeedback = useCallback(() => setFeedback(null), []);
  const handleHireFailure = useCallback(() => setFeedback({ kind: EmployeeFeedbackKind.AddFailure }), []);
  const [completedUpdate, setCompletedUpdate] = useState(false);
  const updateVisitRef = useRef(0);
  const lastMarketOpenRequestRef = useRef(0);
  const [primaryCategoriesLoaded, setPrimaryCategoriesLoaded] = useState(false);
  const [updatingEmployeeIds, setUpdatingEmployeeIds] = useState<Set<number>>(new Set());
  const updateInProgressRef = useRef(false);
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const isUpdating = updatingEmployeeIds.size > 0;
  const updateButtonState = getEmployeeUpdateButtonState(updatableCount, isUpdating, completedUpdate);

  useEffect(() => {
    updateVisitRef.current += 1;
    setCompletedUpdate(false);
  }, [activeTab, forceMarketOpenRequestId]);

  useEffect(() => {
    if (!isSearchExpanded) return;
    document.body.classList.add('employee-search-expanded');
    searchInputRef.current?.focus();
    const closeSearch = (event: PointerEvent) => {
      if (!searchContainerRef.current?.contains(event.target as Node)) setIsSearchExpanded(false);
    };
    document.addEventListener('pointerdown', closeSearch, true);
    return () => {
      document.body.classList.remove('employee-search-expanded');
      document.removeEventListener('pointerdown', closeSearch, true);
    };
  }, [isSearchExpanded]);
  const orderedPrimaryCategories = useMemo(
    () => orderPrimaryCategoriesForTabs(primaryCategories),
    [primaryCategories],
  );
  const primaryTabCount = primaryCategories.length;
  const primaryTabsRef = useRef<HTMLDivElement>(null);
  const [canScrollPrimaryTabsLeft, setCanScrollPrimaryTabsLeft] = useState(false);
  const [canScrollPrimaryTabsRight, setCanScrollPrimaryTabsRight] = useState(false);
  const marketLoadRequestIdRef = useRef(0);
  // 性能埋点：记录最近一次完整市场加载的起点，用于统计"数据→渲染"耗时
  const marketLoadStartRef = useRef(0);
  const marketPrevLoadingRef = useRef(true);
  const marketRenderLoggedRef = useRef(0);
  const hasAppliedInitialPrimaryTabRef = useRef(false);
  const hasLoadedPrimaryCategoriesRef = useRef(false);
  // 级联树快照：进入市场时一次拉取「一级→二级→员工」全量，搜索/切tab/更新均从快照派生，
  // WebSocket 推送时重新拉取刷新快照
  const cascadeTreeRef = useRef<EmployeeCascadePrimaryNode[]>([]);
  // 保存最新的 loadEmployeesBySearch，使搜索 effect 仅依赖 searchKeyword，
  // 避免 loadMarketData 写入 selectedCategoryId 导致回调标识变化而触发冗余重载
  const loadEmployeesBySearchRef = useRef<(keyword: string) => void>(() => {});
  // 记录上一次真正触发加载的关键词，用来区分「用户清空了搜索框」与「tab 切换 / 全量加载
  // 引起的 keyword 重置」，避免清空搜索后无法恢复列表、或全量加载时重复触发
  const lastAppliedSearchKeywordRef = useRef('');
  const activePrimaryCategoryId = getPrimaryCategoryIdFromTab(activeTab);
  const currentPrimaryCategoryId = activePrimaryCategoryId;
  // @ts-ignore - used in JSX


  // ==================== 函数定义�?====================

  useEffect(() => {
    if (!forceMarketOpenRequestId || !primaryCategoriesLoaded || lastMarketOpenRequestRef.current === forceMarketOpenRequestId) return;
    lastMarketOpenRequestRef.current = forceMarketOpenRequestId;
    hasAppliedInitialPrimaryTabRef.current = true;
    const firstCategory = orderedPrimaryCategories[0];
    setActiveTab(
      firstCategory
        ? getPrimaryTabKey(firstCategory.id)
        : 'myAgents',
    );
    setSelectedCategoryId(null);
    setSearchKeyword('');
  }, [forceMarketOpenRequestId, orderedPrimaryCategories, primaryCategoriesLoaded]);

  // 加载员工市场数据
  const updatePrimaryTabScrollButtons = useCallback(() => {
    const container = primaryTabsRef.current;
    if (!container) {
      setCanScrollPrimaryTabsLeft(false);
      setCanScrollPrimaryTabsRight(false);
      return;
    }

    const tolerance = 1;
    setCanScrollPrimaryTabsLeft(container.scrollLeft > tolerance);
    setCanScrollPrimaryTabsRight(
      container.scrollLeft + container.clientWidth < container.scrollWidth - tolerance,
    );
  }, []);

  const scrollPrimaryTabs = (direction: 'left' | 'right') => {
    primaryTabsRef.current?.scrollBy({
      left: direction === 'left' ? -180 : 180,
      behavior: 'smooth',
    });
  };

  useEffect(() => {
    updatePrimaryTabScrollButtons();
  }, [primaryTabCount, updatePrimaryTabScrollButtons]);

  useEffect(() => {
    const container = primaryTabsRef.current;
    if (!container) return;

    const handleResize = () => updatePrimaryTabScrollButtons();
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);
    container.addEventListener('scroll', updatePrimaryTabScrollButtons, { passive: true });
    window.addEventListener('resize', handleResize);
    updatePrimaryTabScrollButtons();

    return () => {
      container.removeEventListener('scroll', updatePrimaryTabScrollButtons);
      window.removeEventListener('resize', handleResize);
      resizeObserver.disconnect();
    };
  }, [updatePrimaryTabScrollButtons]);

  const loadPrimaryCategories = useCallback(async () => {
    if (hasLoadedPrimaryCategoriesRef.current) return;
    hasLoadedPrimaryCategoriesRef.current = true;
    try {
      setPrimaryCategoriesLoaded(false);
      // 级联接口一次返回完整市场树，缓存快照供后续搜索/切tab/更新派生
      const data = await employeesService.fetchEmployeeCascade();
      cascadeTreeRef.current = data;
      const categories = employeesService.toPrimaryCategories(data);
      const allEmployees = employeesService.flattenCascadeEmployees(data);
      console.log('[AgentsView] 级联数据就绪：一级分类', categories.length, '个，全量员工', allEmployees.length, '个');
      setPrimaryCategories(categories);
      setAllMarketEmployees(allEmployees);
      if (!hasAppliedInitialPrimaryTabRef.current) {
        hasAppliedInitialPrimaryTabRef.current = true;
        const firstCategory = orderPrimaryCategoriesForTabs(categories)[0];
        setActiveTab(
          firstCategory
            ? getPrimaryTabKey(firstCategory.id)
            : 'myAgents',
        );
      }
    } catch (error) {
      console.error('[AgentsView] 加载员工市场失败', error);
      setPrimaryCategories([]);
      setLoadError(error instanceof Error ? error.message : '加载失败');
      hasAppliedInitialPrimaryTabRef.current = true;
      hasLoadedPrimaryCategoriesRef.current = false;
    } finally {
      setPrimaryCategoriesLoaded(true);
    }
  }, []);

  const deriveCategoryView = useCallback((
    tree: EmployeeCascadePrimaryNode[],
    primaryCategoryId: number | null,
    preferredCategoryId: number | null,
  ): { categoriesData: EmployeeCategory[]; defaultCategoryId: number | null; employeesData: Employee[] } => {
    const primaryNode = primaryCategoryId !== null
      ? tree.find(node => node.id === primaryCategoryId)
      : undefined;
    const secondaryNodes = primaryNode?.children ?? [];
    const categoriesData = employeesService.toCategories(secondaryNodes);
    // 查找“精选”分类
    const featuredCategory = categoriesData.find(cat => cat.categoryName === '精选');
    const defaultCategoryId = featuredCategory
      ? featuredCategory.id
      : (categoriesData.length > 0 ? categoriesData[0].id : null);
    const effectiveCategoryId = preferredCategoryId ?? defaultCategoryId;
    const employeesData = effectiveCategoryId !== null
      ? (secondaryNodes.find(node => node.id === effectiveCategoryId)?.employees ?? [])
      : [];
    return { categoriesData, defaultCategoryId, employeesData };
  }, []);

  // 全量市场员工（去重）+ 可选名称过滤：纯客户端从级联快照派生，不再发起网络请求
  const fetchVisibleMarketEmployees = useCallback(async (name?: string): Promise<Employee[]> => {
    const allEmployees = employeesService.flattenCascadeEmployees(cascadeTreeRef.current);
    if (name === undefined || name === null || name.trim() === '') {
      return allEmployees;
    }
    const keyword = name.trim().toLowerCase();
    return allEmployees.filter(employee => employee.name?.toLowerCase().includes(keyword));
  }, []);

  // 重新拉取级联树并刷新快照 + 全量员工（供 WebSocket 推送 / 更新流程取最新数据）
  const refreshMarketCascade = useCallback(async (): Promise<Employee[]> => {
    const tree = await employeesService.fetchEmployeeCascade();
    cascadeTreeRef.current = tree;
    setPrimaryCategories(employeesService.toPrimaryCategories(tree));
    const allEmployees = employeesService.flattenCascadeEmployees(tree);
    setAllMarketEmployees(allEmployees);
    return allEmployees;
  }, []);

  const loadMarketData = useCallback(async (onlyRefreshAll: boolean = false) => {
    const requestId = onlyRefreshAll
      ? marketLoadRequestIdRef.current
      : marketLoadRequestIdRef.current + 1;
    const shouldApplyResult = () => onlyRefreshAll || marketLoadRequestIdRef.current === requestId;
    const perfT0 = performance.now();

    if (!onlyRefreshAll) {
      marketLoadRequestIdRef.current = requestId;
      marketLoadStartRef.current = perfT0;
      console.log(`[AgentsView][perf] 开始完整加载市场数据 (absoluteT0=${perfT0.toFixed(1)}ms)`);
      setIsLoading(true);
      setLoadError(null);
      setCategories([]);
      setSelectedCategoryId(null);
      setMarketEmployees([]);
    }
    try {
      // 级联树已在 loadPrimaryCategories / refreshMarketCascade 拉取并缓存快照，
      // 这里直接从快照派生当前一级分类下的二级分类与员工列表（不再单独请求）。
      // 仅当快照缺失（异常路径）时兜底拉取一次。
      let tree: EmployeeCascadePrimaryNode[] = cascadeTreeRef.current;
      if (tree.length === 0) {
        const fallbackT0 = performance.now();
        tree = await employeesService.fetchEmployeeCascade();
        cascadeTreeRef.current = tree;
        console.log(`[AgentsView][perf] 快照缺失，兜底拉取级联树 +${(performance.now() - fallbackT0).toFixed(1)}ms`);
      }
      console.log(`[AgentsView][perf] 级联快照就绪（${tree.length} 个一级分类） +${(performance.now() - perfT0).toFixed(1)}ms`);

      if (!shouldApplyResult()) return;

      // 如果只刷新 allMarketEmployees，直接构建全量员工返回
      if (onlyRefreshAll) {
        setAllMarketEmployees(employeesService.flattenCascadeEmployees(tree));
        console.log('[AgentsView] 只刷新 allMarketEmployees，不重新加载分类和显示列表');
        return;
      }

      const { categoriesData, defaultCategoryId, employeesData } = deriveCategoryView(tree, currentPrimaryCategoryId, null);
      setCategories(categoriesData);
      console.log(`[AgentsView][perf] 二级分类获取完成（${categoriesData.length} 个） +${(performance.now() - perfT0).toFixed(1)}ms`);

      const allEmployeesData = employeesService.flattenCascadeEmployees(tree);
      setAllMarketEmployees(allEmployeesData);
      setSelectedCategoryId(defaultCategoryId);
      setMarketEmployees(employeesData);
      console.log(`[AgentsView][perf] 员工数据已就绪（全量 ${allEmployeesData.length} / 当前分类 ${employeesData.length}） +${(performance.now() - perfT0).toFixed(1)}ms`);
    } catch (error) {
      console.error('[AgentsView] 加载员工市场失败:', error);
      if (!onlyRefreshAll && shouldApplyResult()) {
        setLoadError(error instanceof Error ? error.message : '加载失败');
      }
    } finally {
      if (!onlyRefreshAll && shouldApplyResult()) {
        setIsLoading(false);
      }
    }
  }, [currentPrimaryCategoryId, deriveCategoryView]);

  // ==================== useEffect �?====================

  useEffect(() => {
    agentService.loadAgents();
  }, []);

  useEffect(() => {
    if (!isEmployeeListTab(activeTab)) return;

    const pendingIds = websocketService.getPendingEmployeeUpdateIds();
    if (pendingIds.length === 0) return;

    console.log('[AgentsView] Restore pending employee update ids:', pendingIds);
    setUpdatableEmployeeIds(prev => new Set([...prev, ...pendingIds]));
  }, [activeTab]);

  useEffect(() => {
    if (isLoggedIn) {
      loadPrimaryCategories();
    }
  }, [isLoggedIn, loadPrimaryCategories]);

  // 当 allMarketEmployees、agents 或 updatableEmployeeIds 变化时，重新计算可更新员工数量
  // 策略：结合 WebSocket 推送和 updateTime 对比，但过滤掉只有 status 变化的情况
  useEffect(() => {
    // 如果 allMarketEmployees 还没加载，先不计算
    if (allMarketEmployees.length === 0) {
      console.log('[AgentsView] allMarketEmployees 为空，跳过计算');
      return;
    }

    console.log('[AgentsView] ========== 开始计算可更新员工数量 ==========');
    console.log('[AgentsView] updatableEmployeeIds:', Array.from(updatableEmployeeIds));

    const updatableEmployees = allMarketEmployees.filter(employee => (
      updatableEmployeeIds.has(employee.id)
      && agents.some(agent => agent.presetId === `market-${employee.id}` && agent.enabled)
    ));

    console.log('[AgentsView] 可更新员工数量:', updatableEmployees.length);
    console.log('[AgentsView] ========== 计算完成 ==========');

    setUpdatableCount(updatableEmployees.length);
  }, [allMarketEmployees, agents, updatableEmployeeIds]);

  useEffect(() => {
    if (allMarketEmployees.length === 0 || agents.length === 0) return;

    const agentsToRepair = allMarketEmployees
      .map((employee) => {
        const avatar = employee.avatar?.trim();
        if (!avatar) return null;

        const localAgent = agents.find(agent => agent.presetId === `market-${employee.id}` && agent.enabled);
        if (!localAgent) return null;

        const icon = localAgent.icon?.trim() ?? '';
        if (icon && icon !== DefaultAgentAvatarIcon) return null;

        return {
          id: localAgent.id,
          name: localAgent.name,
          avatar,
        };
      })
      .filter((item): item is { id: string; name: string; avatar: string } => item !== null);

    if (agentsToRepair.length === 0) return;

    let cancelled = false;
    void (async () => {
      console.log('[AgentsView] 修复数字员工头像:', agentsToRepair.map(agent => agent.name));
      for (const agent of agentsToRepair) {
        if (cancelled) return;
        await agentService.updateAgent(agent.id, { icon: agent.avatar });
      }
      if (!cancelled) {
        await agentService.loadAgents();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [allMarketEmployees, agents]);

  // 监听 WebSocket 连接就绪事件
  useEffect(() => {
    const handleConnected = async () => {
      console.log('[AgentsView] WebSocket 连接就绪，主动拉取最新数据（静默刷新）');

      // 检查登录状态，避免在登录流程未完成时拉取数据
      if (!isLoggedIn) {
        console.log('[AgentsView] 用户未登录，跳过数据拉取');
        return;
      }

      // 主动拉取最新数据，确保首次登录也能获取到最新状态
      // 无论当前在哪�?tab，都静默拉取 allMarketEmployees（用于计算可更新数量�?
      try {
        await refreshMarketCascade();
        // allMarketEmployees 已由 refreshMarketCascade 更新
        console.log('[AgentsView] WebSocket 连接就绪后，级联数据拉取成功');
      } catch (error) {
        console.error('[AgentsView] WebSocket 连接就绪后，数据拉取失败:', error);
      }
    };

    websocketService.on('connected', handleConnected);

    return () => {
      websocketService.off('connected', handleConnected);
    };
  }, [isLoggedIn, refreshMarketCascade]); // 依赖isLoggedIn，确保使用最新的登录状�?

  // 监听 WebSocket 员工更新通知
  useEffect(() => {
    let debounceTimer: NodeJS.Timeout | null = null;

    const refreshMarketSnapshot = () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }

      debounceTimer = setTimeout(async () => {
        try {
          await refreshMarketCascade();
          setRefreshMarketTrigger(prev => prev + 1);
        } catch (error) {
          console.error('[AgentsView] WebSocket refresh employee market data failed:', error);
        }
      }, 300);
    };

    const markEmployeeUpdateIds = (ids: number[]) => {
      if (ids.length === 0) return;
      console.log('[AgentsView] mark employee update ids:', ids);
      setUpdatableEmployeeIds(prev => new Set([...prev, ...ids]));
    };

    const handleEmployeeUpdate = async (data: any) => {
      // 如果 data 为 null 或 undefined，表示收到全局更新通知
      // 这是后端的正常行为，不是错误，不需要提取具体的员工ID
      if (data === null || data === undefined) {
        console.info('[AgentsView] 收到全局更新通知，不自动刷新员工市场数据');
      }
      // 检查后端是否发送了 employeeId
      else if (data && typeof data.employeeId === 'number') {
        console.log('[AgentsView] 收到单个员工更新 (employeeId):', data.employeeId);
        markEmployeeUpdateIds([data.employeeId]);
      } else if (data && typeof data.id === 'number') {
        console.log('[AgentsView] 收到单个员工更新 (id):', data.id);
        markEmployeeUpdateIds([data.id]);
      } else if (data && Array.isArray(data.employeeIds)) {
        console.log('[AgentsView] 收到批量员工更新:', data.employeeIds);
        markEmployeeUpdateIds(data.employeeIds.filter((id: unknown): id is number => typeof id === 'number'));
      } else {
        // 如果既不是 null，也不包含任何已知的员工ID字段，才显示警告
        console.warn('[AgentsView] 未知格式的员工更新消息', JSON.stringify(data));
      }

      refreshMarketSnapshot();
    };

    // 处理员工状态更新（禁用/启用）
    const handleEmployeeStatusUpdate = async () => {
      console.log('[AgentsView] 收到员工状态更新通知（禁用/启用），不自动刷新员工市场数据');
    };

    websocketService.on('employee-update', handleEmployeeUpdate);
    websocketService.on('employee-status-update', handleEmployeeStatusUpdate);

    // 返回清理函数
    return () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      websocketService.off('employee-update', handleEmployeeUpdate);
      websocketService.off('employee-status-update', handleEmployeeStatusUpdate);
    };
  }, [refreshMarketCascade]); // 依赖最新的级联刷新逻辑

  // 记录最近一次完整市场加载所属的一级分类，用于判定 tab 间切换是否跨分类
  const lastLoadedPrimaryCategoryRef = useRef<number | null>(null);
  const hasInitialMarketLoadedRef = useRef(false);

  // 监听登录状态 / 一级分类变化，决定是否重新加载市场数据。
  // tab 在同一一级分类内部的切换（如 精选/我的员工 之间）不重新查询，直接复用已有数据；
  // 只有切换一级分类、或离开本模块再回来（组件重新挂载 reset 状态）时才重新拉取。
  useEffect(() => {
    if (!isLoggedIn || !primaryCategoriesLoaded || !isEmployeeListTab(activeTab)) return;
    const primaryCategoryId = getPrimaryCategoryIdFromTab(activeTab);

    // 首次挂载或切换了一级分类：全量加载
    if (!hasInitialMarketLoadedRef.current || lastLoadedPrimaryCategoryRef.current !== primaryCategoryId) {
      hasInitialMarketLoadedRef.current = true;
      lastLoadedPrimaryCategoryRef.current = primaryCategoryId;
      // 全量加载已接管列表展示，清掉旧搜索标记，避免搜索 effect 用旧关键词触发重复加载
      lastAppliedSearchKeywordRef.current = '';
      console.log('[AgentsView] (re)加载员工市场数据（首次或切换一级分类）');
      loadMarketData();
    }
  }, [isLoggedIn, primaryCategoriesLoaded, activeTab, loadMarketData]);

  // 性能埋点：完整市场加载的数据到位后，等待首屏 render + paint，统计"数据→渲染"耗时
  useEffect(() => {
    const becameLoaded = marketPrevLoadingRef.current && !isLoading &&
      (marketEmployees.length > 0 || loadError !== null);
    marketPrevLoadingRef.current = isLoading;
    const start = marketLoadStartRef.current;
    if (!becameLoaded || !start) return;
    if (marketRenderLoggedRef.current === start) return;
    marketRenderLoggedRef.current = start;

    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        console.log(`[AgentsView][perf] 数据→首屏渲染完成 +${(performance.now() - start).toFixed(1)}ms`);
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [isLoading, marketEmployees, loadError]);

  // �?currentAgentId 变化时，更新选中的员工（排除 main�?
  useEffect(() => {
    if (currentAgentId && currentAgentId !== 'main') {
      setSelectedAgentId(currentAgentId);
    }
  }, [currentAgentId]);

  const loadEmployeesByCategory = useCallback(async (categoryId: number | null) => {
    setIsLoading(true);
    setLoadError(null);
    try {
      if (categoryId === null) {
        setMarketEmployees([]);
        return;
      }
      const trimmedKeyword = searchKeyword.trim();
      if (trimmedKeyword) {
        const employeesData = await fetchVisibleMarketEmployees(trimmedKeyword);
        setMarketEmployees(employeesData);
      } else {
        // 二级分类员工直接从级联快照派生（分类切换不再发网络请求）
        const primaryNode = currentPrimaryCategoryId !== null
          ? cascadeTreeRef.current.find(node => node.id === currentPrimaryCategoryId)
          : undefined;
        const employeesData = primaryNode
          ? (primaryNode.children?.find(secondary => secondary.id === categoryId)?.employees ?? [])
          : [];
        setMarketEmployees(employeesData);
      }
    } catch (error) {
      console.error('[AgentsView] 加载员工失败:', error);
      setLoadError(error instanceof Error ? error.message : '加载失败');
    } finally {
      setIsLoading(false);
    }
  }, [currentPrimaryCategoryId, fetchVisibleMarketEmployees, searchKeyword]);

  const loadEmployeesBySearch = useCallback(async (keyword: string) => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const trimmedKeyword = keyword.trim();
      if (trimmedKeyword) {
        const employeesData = await fetchVisibleMarketEmployees(trimmedKeyword);
        setMarketEmployees(employeesData);
      } else {
        await loadEmployeesByCategory(selectedCategoryId);
      }
    } catch (error) {
      console.error('[AgentsView] 搜索员工失败:', error);
      setLoadError(error instanceof Error ? error.message : '搜索失败');
    } finally {
      setIsLoading(false);
    }
  }, [fetchVisibleMarketEmployees, loadEmployeesByCategory, selectedCategoryId]);

  // 保持 ref 始终指向最新的 loadEmployeesBySearch
  loadEmployeesBySearchRef.current = loadEmployeesBySearch;

  // 当搜索关键词改变时，重新加载员工列表。空关键词也触发：
  // 用户输入无结果后清空搜索框时，需要恢复当前分类的默认列表，
  // 否则列表会一直停留在空的搜索结果上（旧实现在 keyword 为空时提前 return）。
  // 仅依赖 searchKeyword：通过 ref 调用最新的 loadEmployeesBySearch，
  // 避免 loadMarketData 写入 selectedCategoryId 时回调标识变化触发冗余重载。
  // 用 lastAppliedSearchKeywordRef 去重：keyword 未实际变化（初始挂载 /
  // 切换 tab 时全量加载已重置标记）就不重复触发。
  useEffect(() => {
    if (!isEmployeeListTab(activeTab)) return;

    const timer = setTimeout(() => {
      if (searchKeyword === lastAppliedSearchKeywordRef.current) return;
      lastAppliedSearchKeywordRef.current = searchKeyword;
      loadEmployeesBySearchRef.current(searchKeyword);
    }, 300); // 防抖 300ms
    return () => clearTimeout(timer);
  }, [searchKeyword, activeTab]);

  // �?refreshMarketTrigger 变化时，静默重新加载市场数据（用�?WebSocket 实时更新�?
  useEffect(() => {
    if (refreshMarketTrigger === 0 || !isEmployeeListTab(activeTab)) {
      return;
    }

    console.log('[AgentsView] WebSocket 触发市场数据静默刷新');

    // 静默刷新（不显示 loading，减�?UI 闪烁�?
    const timer = setTimeout(async () => {
      try {
        const trimmedKeyword = searchKeyword.trim();
        if (trimmedKeyword) {
          const employeesData = await fetchVisibleMarketEmployees(trimmedKeyword);
          setMarketEmployees(employeesData);
        } else {
          // 二级分类员工直接从级联快照派生（WebSocket 静默刷新不再单独请求）
          const primaryNode = currentPrimaryCategoryId !== null
            ? cascadeTreeRef.current.find(node => node.id === currentPrimaryCategoryId)
            : undefined;
          const employeesData = (selectedCategoryId !== null && primaryNode)
            ? (primaryNode.children?.find(secondary => secondary.id === selectedCategoryId)?.employees ?? [])
            : [];
          setMarketEmployees(employeesData);
        }
      } catch (error) {
        console.error('[AgentsView] WebSocket 静默刷新失败:', error);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [refreshMarketTrigger, activeTab, searchKeyword, selectedCategoryId, currentPrimaryCategoryId, fetchVisibleMarketEmployees]);

  const enabledAgents = agents.filter((a) => a.enabled && a.id !== 'main');

  const handleSwitchAgent = (agentId: string, options?: AgentSwitchOptions) => {
    const agent = agents.find(item => item.id === agentId);
    const marketEmployeeId = Number(agent?.presetId?.match(/^market-(\d+)$/)?.[1]);
    const marketEmployee = Number.isFinite(marketEmployeeId)
      ? allMarketEmployees.find(employee => employee.id === marketEmployeeId)
      : undefined;
    const prefillPrompt = options?.prefillPrompt
      || resolveDefaultQuickCommandPrompt(marketEmployee?.quickCommands)
      || resolveDefaultQuickCommandPrompt(agent?.quickCommands);

    agentService.switchAgent(agentId);
    coworkService.loadSessions(); // 不传agentId，加载所有sessions
    onShowCowork?.(prefillPrompt ? { prefillPrompt } : undefined);
  };




  const showErrorModal = (message: string) => {
    console.error('[EmployeeUpdate] Update failed', message);
    setFeedback({ kind: EmployeeFeedbackKind.UpdateFailure });
  };

  // 获取所有可更新的员工ID列表：只有后台 WSS 推送过的已添加员工才显示更新
  const getUpdatableEmployeeIds = useCallback((): number[] => {
    return allMarketEmployees
      .filter(employee => updatableEmployeeIds.has(employee.id))
      .filter(employee => agents.some(agent => agent.presetId === `market-${employee.id}` && agent.enabled))
      .map(employee => employee.id);
  }, [allMarketEmployees, agents, updatableEmployeeIds]);

  // 处理更新员工
  const handleUpdateEmployee = async (employeeId: number, employeeName: string) => {
    if (updateInProgressRef.current) return;
    updateInProgressRef.current = true;
    const updateVisit = updateVisitRef.current;
    setCompletedUpdate(false);
    setUpdatingEmployeeIds(new Set([employeeId]));
    setShowUpdateConfirm(null);
    console.log('[AgentsView] 更新员工:', employeeId, employeeName);

    try {
      // 1. 重新获取员工市场列表，获取最新的员工数据
      const latestEmployees = await refreshMarketCascade();

      // 2. 找到要更新的员工
      const latestEmployee = latestEmployees.find(e => e.id === employeeId);
      if (!latestEmployee) {
        showErrorModal('未找到该员工信息');
        return;
      }

      // 3. 找到本地对应 Agent
      const localAgent = agents.find(a => a.presetId === `market-${employeeId}` && a.enabled);
      if (!localAgent) {
        showErrorModal('未找到本地员工数据');
        return;
      }

      // 4. 更新本地 Agent 配置（覆盖所有配置）
      console.log('[AgentsView] 使用最新数据更�?Agent...');

      // 转换快捷命令格式
      const latestQuickCommands = latestEmployee.quickCommands ?? [];
      const simplifiedQuickCommands = simplifyQuickCommands(latestQuickCommands);

      const updatedAgent = await agentService.updateAgent(localAgent.id, {
        name: latestEmployee.name,
        description: latestEmployee.description,
        usageExample: latestEmployee.usageExample, // 使用示例
        systemPrompt: latestEmployee.systemPrompt || '',
        identity: latestEmployee.employeeIdentity || '',
        icon: latestEmployee.avatar || localAgent.icon,
        skillIds: latestEmployee.skillIds || [],
        dialogMainTitle: latestEmployee.dialogMainTitle || '',
        dialogSubTitle: latestEmployee.dialogSubTitle || '',
        quickCommands: simplifiedQuickCommands,
        model: latestEmployee.defaultModel || localAgent.model,
        marketUpdateTime: latestEmployee.updateTime, // 更新市场更新时间（所有更新）
        marketContentUpdateTime: latestEmployee.contentUpdateTime || latestEmployee.updateTime, // 更新内容更新时间（只有内容变化）
      });

      if (!updatedAgent) throw new Error('Employee update failed');

      console.log('[AgentsView] 员工更新成功');

      // 5. 从可更新列表中移�?
      setUpdatableEmployeeIds(prev => {
        const next = new Set(prev);
        next.delete(employeeId);
        return next;
      });
      websocketService.clearPendingEmployeeUpdateIds([employeeId]);

      // 6. 重新加载员工列表
      console.log('[AgentsView] 开始重新加载员工列�?..');
      await agentService.loadAgents();
      console.log('[AgentsView] 员工列表重新加载完成');

      // 7. 刷新市场数据以更新界�?
      console.log('[AgentsView] 触发市场数据刷新...');
      setRefreshMarketTrigger(prev => prev + 1);
      console.log('[AgentsView] 市场数据刷新触发完成');

      setFeedback({ kind: EmployeeFeedbackKind.UpdateSuccess });
      if (updateVisitRef.current === updateVisit) setCompletedUpdate(true);

    } catch (error) {
      console.error('[AgentsView] 更新员工出错:', error);
      showErrorModal('更新失败，请检查网络后重试');
    } finally {
      updateInProgressRef.current = false;
      setUpdatingEmployeeIds(new Set());
      setShowUpdateConfirm(null);
    }
  };

  // 处理批量更新
  const handleBatchUpdate = async () => {
    if (updateInProgressRef.current) return;
    const updatableIds = getUpdatableEmployeeIds();
    if (updatableIds.length === 0) return;
    updateInProgressRef.current = true;
    const updateVisit = updateVisitRef.current;
    setCompletedUpdate(false);
    setUpdatingEmployeeIds(new Set(updatableIds));
    setBatchUpdateConfirm({ show: false, count: 0 });
    console.log('[AgentsView] 开始批量更新员�?', updatableIds);

    try {
      // 1. 重新获取员工市场列表，获取最新的员工数据
      const latestEmployees = await refreshMarketCascade();

      let successCount = 0;
      let failCount = 0;
      const successfulIds: number[] = [];

      // 2. 遍历所有可更新的员工ID
      for (const employeeId of updatableIds) {
        try {
          // 找到最新的员工数据
          const latestEmployee = latestEmployees.find(e => e.id === employeeId);
          if (!latestEmployee) {
            console.warn('[AgentsView] 未找到员工数�?', employeeId);
            failCount++;
            continue;
          }

          // 找到本地对应�?Agent
          const localAgent = agents.find(a => a.presetId === `market-${employeeId}` && a.enabled);
          if (!localAgent) {
            console.warn('[AgentsView] 未找到本�?Agent:', employeeId);
            failCount++;
            continue;
          }

          // 转换快捷命令格式
          const latestQuickCommands = latestEmployee.quickCommands ?? [];
          const simplifiedQuickCommands = simplifyQuickCommands(latestQuickCommands);

          // 更新 Agent
          const updatedAgent = await agentService.updateAgent(localAgent.id, {
            name: latestEmployee.name,
            description: latestEmployee.description,
            usageExample: latestEmployee.usageExample, // 使用示例
            systemPrompt: latestEmployee.systemPrompt || '',
            identity: latestEmployee.employeeIdentity || '',
            icon: latestEmployee.avatar || localAgent.icon,
            skillIds: latestEmployee.skillIds || [],
            dialogMainTitle: latestEmployee.dialogMainTitle || '',
            dialogSubTitle: latestEmployee.dialogSubTitle || '',
            quickCommands: simplifiedQuickCommands,
            model: latestEmployee.defaultModel || localAgent.model,
            marketUpdateTime: latestEmployee.updateTime, // 更新市场更新时间（所有更新）
            marketContentUpdateTime: latestEmployee.contentUpdateTime || latestEmployee.updateTime, // 更新内容更新时间（只有内容变化）
          });

          if (!updatedAgent) throw new Error('Employee update failed');

          successCount++;
          successfulIds.push(employeeId);
          console.log('[AgentsView] 员工更新成功:', latestEmployee.name);

        } catch (error) {
          console.error('[AgentsView] 更新员工失败:', employeeId, error);
          failCount++;
        }
      }

      console.log('[AgentsView] 批量更新完成，成�?', successCount, '失败:', failCount);

      setUpdatableEmployeeIds(previous => new Set([...previous].filter(id => !successfulIds.includes(id))));
      websocketService.clearPendingEmployeeUpdateIds(successfulIds);

      // 4. 重新加载员工列表
      await agentService.loadAgents();

      setFeedback({ kind: failCount === 0 ? EmployeeFeedbackKind.UpdateSuccess : EmployeeFeedbackKind.UpdateFailure });
      if (updateVisitRef.current === updateVisit) setCompletedUpdate(failCount === 0 && successCount > 0);

    } catch (error) {
      console.error('[AgentsView] 批量更新出错:', error);
      showErrorModal('批量更新失败，请检查网络后重试');
    } finally {
      updateInProgressRef.current = false;
      setUpdatingEmployeeIds(new Set());
      setBatchUpdateConfirm({ show: false, count: 0 });
    }
  };

  // 使用 useCallback 包裹分类切换回调，避免 CategoryTabs 不必要的重渲染
  // 直接触发加载，不再依赖 effect 监听 selectedCategoryId 变化（避免 loadMarketData 写入
  // selectedCategoryId 时触发冗余重载导致界面闪烁）
  const handleCategoryChange = useCallback((categoryId: number | null) => {
    setSelectedCategoryId(categoryId);
    loadEmployeesByCategory(categoryId);
  }, [loadEmployeesByCategory]);

  // 使用 useCallback 包裹添加员工成功回调
  const handleHireSuccess = useCallback((employeeId: number) => {
    setUpdatableEmployeeIds(prev => {
      const next = new Set(prev);
      next.delete(employeeId);
      return next;
    });
    websocketService.clearPendingEmployeeUpdateIds([employeeId]);
    setFeedback({ kind: EmployeeFeedbackKind.AddSuccess });
    agentService.loadAgents();
  }, []);

  return (
    <div
      data-skin-management-page="true"
      className="employee-page relative z-10 flex min-w-0 flex-1 flex-col bg-white h-full dark:bg-background"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        data-employee-toolbar="true"
        data-employee-installed={activeTab === 'myAgents'}
        data-search-expanded={isSearchExpanded}
        className={`${isSearchExpanded ? 'non-draggable' : 'draggable'} relative z-20 flex h-16 shrink-0 items-center gap-2 bg-white px-6 py-4 dark:bg-background`}
      >
        {isSidebarCollapsed && !isWindows && (
          <div className="non-draggable flex shrink-0 items-center gap-1 pl-[68px]">
            <button
              type="button"
              onClick={onToggleSidebar}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
            >
              <SidebarToggleIcon className="h-4 w-4" isCollapsed={true} />
            </button>
            <button
              type="button"
              onClick={onNewChat}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
            >
              <SidebarMenuIcon name={SidebarMenuIconName.NewTask} className="h-4 w-4" />
            </button>
            {updateBadge}
          </div>
        )}

        {activeTab === 'myAgents' ? (
          <button
            type="button"
            className="employee-installed-back non-draggable"
            onClick={() => {
              const firstCategory = orderedPrimaryCategories[0];
              if (firstCategory) setActiveTab(getPrimaryTabKey(firstCategory.id));
              setSearchKeyword('');
            }}
          >
            <EmployeeIcon name={EmployeeIconName.Back} className="h-[18px] w-[18px]" />
            {i18nService.t('employeeMyEmployees')}
          </button>
        ) : (
        <div className="employee-primary-group non-draggable flex min-w-0 flex-1 items-center gap-2">
          {canScrollPrimaryTabsLeft && (
            <button
              type="button"
              onClick={() => scrollPrimaryTabs('left')}
              aria-label={i18nService.t('employeeCategoriesScrollLeft')}
              className="flex h-8 w-5 shrink-0 items-center justify-center rounded-md text-[#868686] hover:bg-surface-raised dark:text-secondary"
            >
              <ChevronLeftIcon className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
          <div
            ref={primaryTabsRef}
            data-employee-primary-tabs="true"
            className="scrollbar-hidden flex h-8 min-w-0 items-center gap-6 overflow-x-auto"
          >
            {orderedPrimaryCategories.map((category) => {
              const tabKey = getPrimaryTabKey(category.id);
              const displayName = formatPrimaryCategoryName(category.categoryName);
              return (
                <CategoryNameTooltip
                  key={category.id}
                  text={category.categoryName}
                  enabled={displayName !== category.categoryName}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab(tabKey);
                      setSearchKeyword('');
                    }}
                    aria-current={activeTab === tabKey ? 'page' : undefined}
                    className={`flex h-8 shrink-0 items-center whitespace-nowrap text-[16px] font-medium leading-[22px] transition-colors ${
                      activeTab === tabKey
                        ? 'text-black dark:text-foreground'
                        : 'text-[#868686] hover:text-black dark:text-secondary dark:hover:text-foreground'
                    }`}
                  >
                    {displayName}
                  </button>
                </CategoryNameTooltip>
              );
            })}
          </div>
          {canScrollPrimaryTabsRight && (
            <button
              type="button"
              onClick={() => scrollPrimaryTabs('right')}
              aria-label={i18nService.t('employeeCategoriesScrollRight')}
              className="flex h-8 w-5 shrink-0 items-center justify-center rounded-md text-[#868686] hover:bg-surface-raised dark:text-secondary"
            >
              <ChevronRightIcon className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
        )}
        <div
          data-employee-toolbar-actions="true"
          data-search-expanded={isSearchExpanded}
          className="non-draggable ml-auto flex shrink-0 items-center gap-3"
        >
          {isEmployeeListTab(activeTab) && (
            <div data-employee-search-shell="true" data-expanded={isSearchExpanded} className="relative min-w-0">
              <button data-employee-search-toggle="true" type="button" aria-label={i18nService.t('searchDigitalEmployee')} aria-expanded={isSearchExpanded} onClick={() => setIsSearchExpanded(previous => !previous)} className="h-8 w-8 items-center justify-center rounded-lg border border-[#EBEBEB] text-[#181818] dark:text-foreground">
                <EmployeeIcon name={EmployeeIconName.Search} className="h-4 w-4" />
              </button>
            <div ref={searchContainerRef} data-employee-search="true" data-expanded={isSearchExpanded} data-disabled={!primaryCategoriesLoaded} className="flex h-8 w-[180px] max-w-full items-center gap-2 rounded-lg border border-[#EBEBEB] bg-white px-3 dark:border-border dark:bg-surface">
              <EmployeeIcon name={EmployeeIconName.Search} className="h-4 w-4 shrink-0 text-[#868686] dark:text-secondary" />
              <input
                ref={searchInputRef}
                disabled={!primaryCategoriesLoaded}
                type="text"
                aria-label={i18nService.t('searchDigitalEmployee')}
                placeholder={i18nService.t('searchDigitalEmployee')}
                value={searchKeyword}
                onChange={(event) => setSearchKeyword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setIsSearchExpanded(false);
                  if (event.key === 'Enter') {
                    loadEmployeesBySearchRef.current(searchKeyword);
                  }
                }}
                className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[14px] leading-[22px] text-black outline-none placeholder:text-[#BFBFBF] focus:ring-0 disabled:cursor-not-allowed dark:text-foreground"
              />
              {searchKeyword && (
                <button
                  type="button"
                  onClick={() => setSearchKeyword('')}
                  aria-label={i18nService.t('employeeSearchClear')}
                  className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-[#B5B5B5] text-white hover:bg-[#868686]"
                >
                  <XMarkIcon className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>
            </div>
          )}
          {isEmployeeListTab(activeTab) && updateButtonState !== EmployeeUpdateButtonState.Hidden && (
            <Tooltip className="employee-toolbar-update-control" portal appearance={TooltipAppearance.EmployeeCount} content={isUpdating ? i18nService.t('employeeUpdating') : updatableCount > 0 ? i18nService.t('employeeUpdatesPending').replace('{count}', String(updatableCount)) : i18nService.t('employeeUpdatesCurrent')}>
              <button
                type="button"
                data-employee-update-all="true"
                onClick={() => setBatchUpdateConfirm({ show: true, count: updatableCount })}
                disabled={updatableCount === 0 || isUpdating}
                aria-busy={isUpdating}
                aria-label={i18nService.t(isUpdating ? 'employeeUpdating' : updatableCount > 0 ? 'employeeUpdateAll' : 'employeeUpdatesCurrent')}
                className="relative flex h-8 w-8 shrink-0 items-center justify-center gap-1 rounded-lg border border-[#EBEBEB] text-[#2B2B2B] transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:text-muted dark:border-border dark:text-foreground"
              >
                {isUpdating ? <span className="employee-update-spinner" aria-hidden="true" /> : <EmployeeIcon name={updatableCount > 0 ? EmployeeIconName.Update : EmployeeIconName.Updated} className={`h-4 w-4 shrink-0 ${updatableCount === 0 ? 'text-[#B5B5B5]' : ''}`} />}
                {updatableCount > 0 && !isUpdating && (
                  <span className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#294AFB] text-[10px] leading-[10px] text-white">
                    {updatableCount}
                  </span>
                )}
              </button>
            </Tooltip>
          )}
          <button
            type="button"
            data-employee-added-entry="true"
            aria-label={i18nService.t('employeeAddedEntry')}
            onClick={() => {
              setActiveTab('myAgents');
              setSearchKeyword('');
            }}
            aria-pressed={activeTab === 'myAgents'}
            className={`relative z-[2] flex h-8 w-[106px] shrink-0 items-center justify-center gap-1 rounded-lg border border-[#EBEBEB] px-3 text-[13px] leading-[22px] text-[#2B2B2B] transition-colors hover:bg-surface-raised dark:border-border dark:text-foreground ${activeTab === 'myAgents' ? 'bg-[#F2F2F2] dark:bg-surface-raised' : 'bg-white dark:bg-surface'}`}
          >
            <EmployeeIcon name={EmployeeIconName.Added} className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">{i18nService.t('employeeAddedEntry')}</span>
            <span className="min-w-3 shrink-0 rounded-full bg-[#F5F5F5] px-0.5 text-center text-[10px] leading-3 text-[#868686] dark:bg-surface-raised dark:text-secondary">{enabledAgents.length}</span>
          </button>
          <button
            type="button"
            data-employee-add="true"
            aria-label={i18nService.t('add')}
            onClick={() => setIsCreateOpen(true)}
            className="flex h-8 w-[72px] shrink-0 items-center justify-center gap-1 rounded-lg bg-[#181818] px-3 text-[13px] leading-[22px] text-white transition-colors hover:bg-[#2B2B2B] dark:bg-foreground dark:text-background"
          >
            <EmployeeIcon name={EmployeeIconName.Add} className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">{i18nService.t('add')}</span>
          </button>
          {isMac && <WindowTitleBar inline />}
        </div>
      </div>

        {/* Content */}
        <div className="flex-1 overflow-hidden min-h-0">
          {activeTab === 'pending' ? (
            <div className="h-full" />
          ) : activeTab === 'myAgents' ? (
            <div className="h-full">
              <MyAgentsTab
                updatableIds={new Set(getUpdatableEmployeeIds())}
                updatingIds={updatingEmployeeIds}
                onRequestUpdate={(employeeId, employeeName) => setShowUpdateConfirm({ show: true, employeeId, employeeName })}
                agents={enabledAgents}
                selectedAgentId={selectedAgentId}
                onSelectedAgentIdChange={setSelectedAgentId}
                onOpenSettings={setSettingsAgentId}
                onCreateNew={() => setIsCreateOpen(true)}
                onSwitchAgent={handleSwitchAgent}
              />
            </div>
          ) : (
            <div className="h-full flex flex-col">
              {/* Category Tabs - 仅在无搜索关键词时展示；一旦进入搜索状态（无论有无结果）都隐藏 */}
              {!searchKeyword.trim() && (
                isLoading && categories.length === 0 ? (
                  <div className="flex h-11 shrink-0 items-center gap-2 px-5 pb-2 pt-1">
                    {[0, 1, 2, 3].map((i) => (
                      <div
                        key={i}
                        className="h-[18px] rounded bg-surface-raised animate-pulse"
                        style={{ width: [52, 64, 46, 72][i % 4] }}
                      />
                    ))}
                  </div>
                ) : (
                  <CategoryTabs
                    categories={categories}
                    selectedCategoryId={selectedCategoryId}
                    onCategoryChange={handleCategoryChange}
                  />
                )
              )}

              {/* Market Content - 员工列表区域 */}
              <div className="flex-1 overflow-y-auto">
                <MarketTab
                  employees={marketEmployees}
                  categories={categories}
                  selectedCategoryId={selectedCategoryId}
                  isLoading={isLoading}
                  loadError={loadError}
                  onSwitchAgent={handleSwitchAgent}
                  allAgents={agents}
                  updatableEmployeeIds={updatableEmployeeIds}
                  updatingEmployeeIds={updatingEmployeeIds}
                  onUpdateEmployee={handleUpdateEmployee}
                  showUpdateConfirm={showUpdateConfirm}
                  onShowUpdateConfirm={setShowUpdateConfirm}
                  onHireSuccess={handleHireSuccess}
                  onHireFailure={handleHireFailure}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Modals */}
      <AgentCreateModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onCreateSuccess={() => setShowCreateSuccessToast(true)}
      />
      <AgentSettingsPanel
        agentId={settingsAgentId}
        onClose={() => setSettingsAgentId(null)}
        onSwitchAgent={(id) => {
          setSettingsAgentId(null);
          handleSwitchAgent(id);
        }}
      />

      {/* Batch Update Confirm Modal */}
      {batchUpdateConfirm.show && (
        <div className="absolute inset-0 flex items-center justify-center z-[999]" style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)' }}>
          <div className="bg-surface rounded-2xl p-6 mx-4 shadow-xl" style={{ width: 'auto', minWidth: '400px', maxWidth: '90vw' }}>
            <div className="flex gap-3">
              {/* 警告图标 */}
              <div
                className="w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 mt-1.5"
                style={{ backgroundColor: '#FF9719' }}
              >
                <span className="text-white text-xs font-bold">!</span>
              </div>

              {/* 内容 */}
              <div className="flex-1">
                <h3
                  className="text-[16px] mb-2"
                  style={{
                    color: 'var(--lobster-foreground)',
                    fontWeight: 600
                  }}
                >
                  确定更新吗？
                </h3>
                <p
                  className="text-[14px] leading-[22px]"
                  style={{ color: 'var(--lobster-text-secondary)' }}
                >
                  更新会覆盖已添加数字员工的配置，确定更新吗？
                </p>
              </div>
            </div>

            {/* 按钮 */}
            <div className="flex justify-end mt-6" style={{ gap: '4px' }}>
              <button
                type="button"
                onClick={() => setBatchUpdateConfirm({ show: false, count: 0 })}
                className="flex items-center justify-center px-5 text-[14px] font-normal rounded-lg transition-colors border"
                style={{
                  height: '36px',
                  backgroundColor: isDarkMode() ? 'transparent' : '#F5F6F7',
                  color: isDarkMode() ? '#8B8FA4' : '#6B6B6B',
                  borderColor: isDarkMode() ? '#3A3D4F' : '#EAEAEA'
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = isDarkMode() ? 'transparent' : '#EBEDF0';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = isDarkMode() ? 'transparent' : '#F5F6F7';
                }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleBatchUpdate}
                className="flex items-center justify-center px-5 text-[14px] font-normal text-white rounded-lg transition-colors"
                style={{
                  height: '36px',
                  backgroundColor: 'var(--lobster-primary)'
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = 'var(--lobster-primary-hover)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = 'var(--lobster-primary)';
                }}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single Update Confirm Modal */}
      {showUpdateConfirm && (
        <div className="absolute inset-0 flex items-center justify-center z-[999]" style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)' }}>
          <div className="bg-surface rounded-2xl p-6 mx-4 shadow-xl" style={{ width: 'auto', minWidth: '400px', maxWidth: '90vw' }}>
            <div className="flex gap-3">
              {/* 警告图标 */}
              <div
                className="w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 mt-1.5"
                style={{ backgroundColor: '#FF9719' }}
              >
                <span className="text-white text-xs font-bold">!</span>
              </div>

              {/* 内容 */}
              <div className="flex-1">
                <h3
                  className="text-[16px] mb-2"
                  style={{
                    color: 'var(--lobster-foreground)',
                    fontWeight: 600
                  }}
                >
                  确定更新吗？
                </h3>
                <p
                  className="text-[14px] leading-[22px]"
                  style={{ color: 'var(--lobster-text-secondary)' }}
                >
                  更新会覆盖已添加数字员工的配置，确定更新吗？
                </p>
              </div>
            </div>

            {/* 按钮 */}
            <div className="flex justify-end mt-6" style={{ gap: '4px' }}>
              <button
                type="button"
                onClick={() => setShowUpdateConfirm(null)}
                className="flex items-center justify-center px-5 text-[14px] font-normal rounded-lg transition-colors border"
                style={{
                  height: '36px',
                  backgroundColor: isDarkMode() ? 'transparent' : '#F5F6F7',
                  color: isDarkMode() ? '#8B8FA4' : '#6B6B6B',
                  borderColor: isDarkMode() ? '#3A3D4F' : '#EAEAEA'
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = isDarkMode() ? 'transparent' : '#EBEDF0';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = isDarkMode() ? 'transparent' : '#F5F6F7';
                }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => handleUpdateEmployee(showUpdateConfirm.employeeId, showUpdateConfirm.employeeName)}
                className="flex items-center justify-center px-5 text-[14px] font-normal text-white rounded-lg transition-colors"
                style={{
                  height: '36px',
                  backgroundColor: 'var(--lobster-primary)'
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = 'var(--lobster-primary-hover)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = 'var(--lobster-primary)';
                }}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {feedback && <EmployeeFeedbackToast feedback={feedback} onDismiss={dismissFeedback} />}

      {/* 创建成功提示 */}
      {showCreateSuccessToast && (
        <Toast
          message="创建成功"
          type="success"
          onClose={() => setShowCreateSuccessToast(false)}
          position="center-right"
        />
      )}
    </div>
  );
};

/* ── My Agents Tab ─────────────────────────── */

interface MyAgentsTabProps {
  updatableIds: Set<number>;
  updatingIds: Set<number>;
  onRequestUpdate: (employeeId: number, employeeName: string) => void;
  agents: any[];
  selectedAgentId: string | null;
  onSelectedAgentIdChange: (id: string | null) => void;
  onOpenSettings: (id: string) => void;
  onCreateNew: () => void;
  onSwitchAgent: (id: string, options?: AgentSwitchOptions) => void;
}

const MyAgentsTab: React.FC<MyAgentsTabProps> = ({
  updatableIds,
  updatingIds,
  onRequestUpdate,
  agents,
  selectedAgentId,
  onSelectedAgentIdChange,
  onOpenSettings,
  onCreateNew,
  onSwitchAgent,
}) => {
  // 初始化：如果没有选中的员工且有员工列表，选择第一�?
  useEffect(() => {
    if (!selectedAgentId && agents.length > 0) {
      onSelectedAgentIdChange(agents[0].id);
    }
  }, [agents, selectedAgentId, onSelectedAgentIdChange]);

  // 当agents变化时，如果当前选中的agent不存在了，选择第一�?
  useEffect(() => {
    if (selectedAgentId && !agents.find(a => a.id === selectedAgentId)) {
      onSelectedAgentIdChange(agents.length > 0 ? agents[0].id : null);
    }
  }, [agents, selectedAgentId, onSelectedAgentIdChange]);


  // 判断是否为图�?URL
  const isImageUrl = (icon: string): boolean => {
    return isExternalAgentImageAvatarIcon(icon);
  };

  // 获取头像的完整路�?
  const getAvatarSrc = (icon: string): string => {
    if (!icon) return FALLBACK_AGENT_AVATAR_SRC;
    if (icon.startsWith('data:image/')) return icon;
    if (icon.startsWith('http://') || icon.startsWith('https://')) return icon;
    if (icon.startsWith('/')) return toWebpPresetAvatar(icon);
    if (icon.startsWith('./')) return toWebpPresetAvatar(`${import.meta.env.BASE_URL}${icon.slice(2)}`);
    // 如果是相对路径（预设头像），添加BASE_URL
    return toWebpPresetAvatar(`${import.meta.env.BASE_URL}${icon}`);
  };

  // 按最近使用时间排序：新员工（lastUsedAt = null）在最前，然后�?lastUsedAt 倒序
  const sortedAgents = [...agents].sort((a, b) => {
    // main agent 始终在最�?
    if (a.id === 'main') return -1;
    if (b.id === 'main') return 1;

    // 新员工（lastUsedAt = null）排在前�?
    if (a.lastUsedAt === null && b.lastUsedAt !== null) return -1;
    if (a.lastUsedAt !== null && b.lastUsedAt === null) return 1;
    if (a.lastUsedAt === null && b.lastUsedAt === null) {
      // 都是新员工，按创建时间倒序
      return (b.createdAt || 0) - (a.createdAt || 0);
    }

    // 都使用过，按最近使用时间倒序
    return (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
  });

  const selectedAgent = sortedAgents.find(a => a.id === selectedAgentId);

  return (
    <div className="employee-installed-layout flex h-full min-w-0 bg-background">
      {/* 左侧员工列表 - 1/4 宽度 */}
      <div className="employee-installed-list border-r border-border overflow-y-auto bg-background">
        {agents.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
            <p className="text-secondary mb-4">还没有数字员工</p>
            <button
              type="button"
              onClick={onCreateNew}
              className="px-[15px] py-[7px] text-[14px] font-normal leading-[22px] text-white bg-primary hover:bg-primary-hover rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap"
            >
              创建第一个员工
            </button>
          </div>
        ) : (
          <div className="employee-installed-list-inner">
            <div className="employee-installed-count">
              {i18nService.t('myAgents')} <span>{agents.length}</span> {i18nService.t('employeeCountUnit')}
            </div>
            <div className="flex flex-col gap-1">
              {sortedAgents.map((agent) => (
                <div
                  key={agent.id}
                  className="employee-installed-row"
                  role="button"
                  tabIndex={0}
                  aria-pressed={agent.id === selectedAgentId}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      event.currentTarget.click();
                    }
                  }}
                  onClick={() => {
                      onSelectedAgentIdChange(agent.id);
                      // 点击即已读：无条件同步清除列表/侧边栏两处红点
                      void agentService.markAgentReadAtEntry(agent.id, 'agentsView');
                    }}
                >
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    {isImageUrl(agent.icon) ? (
                      <div
                        className="w-6 h-6 rounded-full relative overflow-hidden bg-surface border border-white flex-shrink-0 transition-shadow"
                        style={{ boxShadow: '0px 4px 10px 0px rgba(0, 0, 0, 0.1)' }}
                      >
                        <img
                          src={getAvatarSrc(agent.icon)}
                          alt={agent.name}
                          className="w-full h-full rounded-full object-cover"
                          onError={(e) => {
                            // webp 缺失时兜底到 svg，避免裂图
                            e.currentTarget.src = handleAvatarImgError(e.currentTarget.src);
                          }}
                        />
                      </div>
                    ) : (
                      <div
                        className="w-6 h-6 rounded-full relative overflow-hidden bg-surface border border-white flex-shrink-0 transition-shadow"
                        style={{ boxShadow: '0px 4px 10px 0px rgba(0, 0, 0, 0.1)' }}
                      >
                        <img
                          src={FALLBACK_AGENT_AVATAR_SRC}
                          alt={agent.name}
                          className="w-full h-full rounded-full object-cover"
                        />
                      </div>
                    )}
                    <div className="employee-installed-name">
                      {agent.name}
                    </div>
                    {agent.sidebarReadAt === null && agent.agentsViewReadAt === null && (
                      <span className="employee-unread-dot" aria-label={i18nService.t('employeeUnread')} />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 右侧员工详情 - 3/4 宽度 */}
      <div className="min-w-0 flex-1 overflow-hidden bg-background">
        {selectedAgent ? (
          <AgentDetailPanel
            isUpdatable={updatableIds.has(Number(selectedAgent.presetId?.replace('market-', '')))}
            isUpdating={updatingIds.has(Number(selectedAgent.presetId?.replace('market-', '')))}
            onRequestUpdate={() => onRequestUpdate(Number(selectedAgent.presetId?.replace('market-', '')), selectedAgent.name)}
            key={selectedAgent.id}
            agent={selectedAgent}
            onOpenSettings={onOpenSettings}
            onSwitchAgent={onSwitchAgent}
          />
        ) : (
          <div className="flex items-center justify-center h-full text-secondary">
            请选择一个数字员工
          </div>
        )}
      </div>
    </div>
  );
};

/* ── Agent Detail Panel (右侧详情面板) ─────────────────────────── */

interface AgentDetailPanelProps {
  isUpdatable: boolean;
  isUpdating: boolean;
  onRequestUpdate: () => void;
  agent: any;
  onOpenSettings: (id: string) => void;
  onSwitchAgent: (id: string, options?: AgentSwitchOptions) => void;
}

const AgentDetailPanel: React.FC<AgentDetailPanelProps> = ({ agent, onSwitchAgent, isUpdatable, isUpdating, onRequestUpdate }) => {
  const defaultPrefillPrompt = resolveDefaultQuickCommandPrompt(agent.quickCommands);
  const [editedName, setEditedName] = useState('');
  const [editedDescription, setEditedDescription] = useState('');
  const [editedSystemPrompt, setEditedSystemPrompt] = useState(agent.systemPrompt || '');
  const [editedIdentity, setEditedIdentity] = useState(agent.identity || '');
  const [editedModel, setEditedModel] = useState(agent.model || '');
  const [editedWorkingDirectory, setEditedWorkingDirectory] = useState(agent.workingDirectory || '');
  const [showFolderMenu, setShowFolderMenu] = useState(false);
  const folderButtonRef = useRef<HTMLButtonElement>(null);
  const [editedSkillIds, setEditedSkillIds] = useState<string[]>(agent.skillIds || []);
  const [activeTab, setActiveTab] = useState<'basic' | 'skills' | 'settings' | 'im'>('basic');
  const [settingsSubTab, setSettingsSubTab] = useState<'systemPrompt' | 'identity'>('systemPrompt');
  const [imConfig, setImConfig] = useState<IMGatewayConfig | null>(null);
  // 存「完整绑定 key」：多实例渠道为 `platform:instanceId`，单实例渠道为裸 `platform`
  const [boundPlatforms, setBoundPlatforms] = useState<Set<string>>(new Set());
  const [initialBoundPlatforms, setInitialBoundPlatforms] = useState<Set<string>>(new Set());
  // boundRef 始终持有最新累积的已绑 key（与 boundPlatforms state 同步），
  // 供连续 toggle 时计算 next —— 避免 React 渲染时序导致闭包读到陈旧 state 丢 key。
  const boundRef = useRef<Set<string>>(new Set());
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  const [isAvatarHovering, setIsAvatarHovering] = useState(false);
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const avatarHoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const avatarHoverEnterTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // IM 绑定 toggle 后的引擎 sync 防抖定时器：连点合并成一次 sync+restart，
  // 避免连点多个机器人导致"点一次启动一次引擎"。
  const imSyncDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showToast, setShowToast] = useState(false);
  const [errorToast, setErrorToast] = useState<string | null>(null); // 错误提示信息

  const availableModels = useSelector((state: RootState) => state.model.availableModels);
  const allAgents = useSelector((state: RootState) => state.agent.agents);
  const agentRecentFolders = Array.from(
    new Set(
      allAgents
        .map(a => a.workingDirectory?.trim())
        .filter((d): d is string => !!d)
    )
  ).slice(0, 10);
  const selectedEditedModel = resolveOpenClawModelRef(editedModel, availableModels);
  const textModels = useMemo(() => getModelSelectorModels(availableModels).orderedModels, [availableModels]);
  const selectedModelLabel = selectedEditedModel?.name
    || selectedEditedModel?.id
    || (editedModel.includes('/') ? editedModel.slice(editedModel.indexOf('/') + 1) : editedModel)
    || (textModels.length > 0 ? textModels[0].name : '请选择模型');

  // 预设头像列表（avatar-one.png �?avatar-eleven.png�?
  const presetAvatars = useMemo(
    () => EMPLOYEE_AVATAR_PATHS.map(avatarPath => `${import.meta.env.BASE_URL}${avatarPath}`),
    []
  );

  // 卸载时清掉 IM sync 防抖定时器，避免组件销毁后仍触发引擎 sync。
  useEffect(() => {
    return () => {
      if (imSyncDebounceRef.current) {
        clearTimeout(imSyncDebounceRef.current);
        imSyncDebounceRef.current = null;
      }
    };
  }, []);

  // 预加载预设头像，避免悬停打开选择器时先出现空白卡片等待加载
  useEffect(() => {
    const timer = setTimeout(() => {
      presetAvatars.forEach((src) => {
        const img = new Image();
        img.src = src;
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [presetAvatars]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(event.target as Node)) {
        setIsModelDropdownOpen(false);
      }
    };

    if (isModelDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isModelDropdownOpen]);

  // Load IM config when component mounts or agent changes
  useEffect(() => {
    imService.loadConfig().then((cfg) => {
      if (cfg) {
        setImConfig(cfg);
        const bindings = cfg.settings?.platformAgentBindings || {};
        // 多实例渠道的 key 是 `platform:instanceId`；但历史遗留可能有裸 `platform` key
        // （表示该 agent 通道级绑定该平台全部实例）。裸 key 不会被 per-instance 行匹配到，
        // 会导致该 agent 的 IM tab 显示「未选择」→ 用户重新 toggle → 覆盖别的 agent 的
        // per-instance key → 别的 agent 变「未选择」→ 死循环「最后一个选择覆盖之前」。
        // 修复：加载时把裸 multi-instance key 展开成该 agent 名下全部 enabled 实例。
        const MULTI_INSTANCE = new Set(['dingtalk','feishu','qq','wecom','nim','telegram','discord','popo']);
        const bound = new Set<string>();
        for (const [key, boundAgentId] of Object.entries(bindings)) {
          if (boundAgentId !== agent.id) continue;
          const colonIdx = key.indexOf(':');
          if (colonIdx === -1 && MULTI_INSTANCE.has(key)) {
            const insts = (cfg[key as keyof typeof cfg] as { instances?: Array<{ instanceId: string; enabled: boolean }> } | undefined)?.instances || [];
            for (const inst of insts) {
              if (inst.enabled) bound.add(`${key}:${inst.instanceId}`);
            }
          } else {
            bound.add(key);
          }
        }
        boundRef.current = bound;
        setBoundPlatforms(bound);
        setInitialBoundPlatforms(new Set(bound));
      }
    });
  }, [agent.id]);

  // Reset edited values when agent changes
  useEffect(() => {
    setEditedName(agent.name || '');
    setEditedDescription(agent.description || '');
    setEditedSystemPrompt(agent.systemPrompt || '');
    setEditedIdentity(agent.identity || '');
    setEditedModel(agent.model || '');
    setEditedWorkingDirectory(agent.workingDirectory || '');
    setEditedSkillIds(agent.skillIds || []);
  }, [agent]);

  const isImageUrl = (icon: string): boolean => {
    return isExternalAgentImageAvatarIcon(icon);
  };

  // 获取头像的完整路�?
  const getAvatarSrc = (icon: string): string => {
    if (!icon) return FALLBACK_AGENT_AVATAR_SRC;
    if (icon.startsWith('data:image/')) return icon;
    if (icon.startsWith('http://') || icon.startsWith('https://')) return icon;
    if (icon.startsWith('/')) return toWebpPresetAvatar(icon);
    if (icon.startsWith('./')) return toWebpPresetAvatar(`${import.meta.env.BASE_URL}${icon.slice(2)}`);
    // 如果是相对路径（预设头像），添加BASE_URL
    return toWebpPresetAvatar(`${import.meta.env.BASE_URL}${icon}`);
  };

  const handleSave = async () => {
    console.log('保存:', {
      name: editedName,
      description: editedDescription,
      systemPrompt: editedSystemPrompt,
      identity: editedIdentity,
      model: editedModel,
      skillIds: editedSkillIds
    });

    // 校验：名称和描述都是必填�?
    const trimmedName = editedName.trim();
    const trimmedDescription = editedDescription.trim();

    if (!trimmedName) {
      console.warn('[AgentsView] 名称不能为空');
      setErrorToast('请输入名称');
      return;
    }

    if (!trimmedDescription) {
      console.warn('[AgentsView] 描述不能为空');
      setErrorToast('请输入描述');
      return;
    }

    await agentService.updateAgent(agent.id, {
      name: trimmedName,
      description: trimmedDescription,
      systemPrompt: editedSystemPrompt.trim(),
      identity: editedIdentity.trim(),
      model: editedModel.trim(),
      workingDirectory: editedWorkingDirectory.trim(),
      skillIds: editedSkillIds,
      dialogMainTitle: trimmedName,
      dialogSubTitle: trimmedDescription,
    });

    // Persist IM bindings if changed
    const bindingsChanged =
      boundPlatforms.size !== initialBoundPlatforms.size ||
      [...boundPlatforms].some((p) => !initialBoundPlatforms.has(p));
    if (bindingsChanged && imConfig) {
      const currentBindings = { ...(imConfig.settings?.platformAgentBindings || {}) };
      // Remove old bindings for this agent
      for (const key of Object.keys(currentBindings)) {
        if (currentBindings[key] === agent.id) {
          delete currentBindings[key];
        }
      }
      // Add new bindings (full bindingKey: `platform` or `platform:instanceId`)
      for (const key of boundPlatforms) {
        currentBindings[key] = agent.id;
      }
      await imService.persistConfig({
        settings: { ...imConfig.settings, platformAgentBindings: currentBindings },
      });
      await imService.saveAndSyncConfig();
    }

    // 重新加载agents列表以确保UI更新
    await agentService.loadAgents();

    // 显示成功提示
    setShowToast(true);
  };

  const handleCancel = () => {
    // 重置为原始�?
    setEditedName(agent.name || '');
    setEditedDescription(agent.description || '');
    setEditedSystemPrompt(agent.systemPrompt || '');
    setEditedIdentity(agent.identity || '');
    setEditedModel(agent.model || '');
    setEditedWorkingDirectory(agent.workingDirectory || '');
    setEditedSkillIds(agent.skillIds || []);
  };

  const handleDelete = async () => {
    return agentService.deleteAgent(agent.id);
  };

  const handleToggleIMBinding = async (key: string) => {
    // 基于 boundRef（最新累积真值）算 next，避免连续 toggle 时闭包读到陈旧
    // boundPlatforms state 导致已绑 key 累积丢失（"其他变未勾选"bug）。
    const prevBound = boundRef.current;
    const next = new Set(prevBound);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    boundRef.current = next;
    setBoundPlatforms(next);

    // 立即保存IM绑定
    if (imConfig) {
      const currentBindings = { ...(imConfig.settings?.platformAgentBindings || {}) };
      // Remove old bindings for this agent
      for (const k of Object.keys(currentBindings)) {
        if (currentBindings[k] === agent.id) {
          delete currentBindings[k];
        }
      }
      // Add new bindings (full bindingKey)
      for (const k of next) {
        currentBindings[k] = agent.id;
      }
      // 写库立即生效（UI/数据零延迟）；引擎 sync+restart 防抖合并，
      // 避免连点 toggle 导致"点一次启动一次引擎"。
      await imService.persistConfig({
        settings: { ...imConfig.settings, platformAgentBindings: currentBindings },
      });
      // 数据已落盘，立即更新脏检测锚点；引擎 sync 走防抖。
      setInitialBoundPlatforms(new Set(next));
      if (imSyncDebounceRef.current) clearTimeout(imSyncDebounceRef.current);
      imSyncDebounceRef.current = setTimeout(() => {
        imSyncDebounceRef.current = null;
        void imService.saveAndSyncConfig();
      }, IM_SYNC_DEBOUNCE_MS);
    }
  };

  const isPlatformConfigured = (platform: Platform): boolean => {
    if (!imConfig) return false;
    const platformConfig = imConfig[platform] as { enabled?: boolean; instances?: Array<{ enabled?: boolean }> } | undefined;
    if (!platformConfig) return false;
    if (Array.isArray(platformConfig.instances)) {
      return platformConfig.instances.some(instance => instance.enabled === true);
    }
    return platformConfig.enabled === true;
  };

  // 多实例渠道：绑定 key 是 `platform:instanceId`，每题一条（与 AgentSettingsPanel / openclawConfigSync 对齐）
  const MULTI_INSTANCE_PLATFORMS: ReadonlySet<Platform> = new Set<Platform>(['dingtalk','feishu','qq','wecom','nim','telegram','discord','popo'] as Platform[]);
  const isMultiInstancePlatform = (platform: Platform): boolean => MULTI_INSTANCE_PLATFORMS.has(platform);

  const getEnabledInstances = (platform: Platform): Array<{ instanceId: string; instanceName: string }> => {
    if (!imConfig) return [];
    const cfg = imConfig[platform] as { instances?: Array<{ instanceId: string; instanceName: string; enabled: boolean }> } | undefined;
    if (!cfg || !Array.isArray(cfg.instances)) return [];
    return cfg.instances.filter((inst) => inst.enabled);
  };

  const renderIMToggle = (isOn: boolean) => (
    <div
      data-employee-im-toggle={isOn}
      className={`relative w-9 h-5 rounded-full transition-colors ${
        isOn ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'
      }`}
    >
      <div
        className={`absolute top-0.5 w-4 h-4 rounded-full bg-surface shadow transition-transform ${
          isOn ? 'translate-x-4' : 'translate-x-0.5'
        }`}
      />
    </div>
  );

  // 处理头像切换
  const handleAvatarChange = async (newAvatar: string) => {
    await agentService.updateAgent(agent.id, {
      icon: newAvatar,
    });
    // 重新加载 agents 以更新显�?
    await agentService.loadAgents();
    // 关闭选择器并重置悬停状�?
    setShowAvatarPicker(false);
    setIsAvatarHovering(false);
  };

  // 判断是否为预设头�?
  // const isPresetAvatar = (icon: string): boolean => {
  //   return presetAvatars.some(avatar => icon.includes(avatar) || avatar.includes(icon.split('/').pop() || ''));
  // };

  // 处理自定义头像上传
  const handleCustomAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    console.log('[AgentsView] handleCustomAvatarUpload 被调用');
    console.log('[AgentsView] e.target.files:', e.target.files);
    const file = e.target.files?.[0];
    console.log('[AgentsView] 选中的文件', file);
    if (!file) {
      console.log('[AgentsView] 没有选中文件');
      return;
    }

    console.log('[AgentsView] 文件信息:', {
      name: file.name,
      type: file.type,
      size: file.size
    });

    // 验证文件类型 - 同时检查MIME类型和文件扩展名
    const validMimeTypes = ['image/jpeg', 'image/png'];
    const fileName = file.name.toLowerCase();
    const validExtensions = ['.jpg', '.jpeg', '.png'];
    const hasValidExtension = validExtensions.some(ext => fileName.endsWith(ext));
    const hasValidMimeType = validMimeTypes.includes(file.type);

    // Mac可能返回空的MIME类型，所以只要扩展名正确就允�?
    if (!hasValidMimeType && !hasValidExtension) {
      console.error('[AgentsView] 文件类型验证失败:', { type: file.type, name: file.name });
      alert('仅支持 JPG、JPEG、PNG 格式');
      return;
    }

    // 验证文件大小�?MB�?
    const maxSize = 2 * 1024 * 1024;
    if (file.size > maxSize) {
      console.error('[AgentsView] 文件大小超限:', file.size);
      alert(`文件大小不能超过 2MB（当前：${(file.size / 1024 / 1024).toFixed(2)}MB）`);
      return;
    }

    // 读取文件并转换为 base64
    const reader = new FileReader();
    reader.onload = async (event) => {
      const base64 = event.target?.result as string;
      console.log('[AgentsView] 文件读取成功，base64长度:', base64.length);
      await handleAvatarChange(base64);
    };
    reader.onerror = () => {
      console.error('[AgentsView] 文件读取失败');
      alert('文件读取失败，请重试');
    };
    reader.readAsDataURL(file);

    // 清空 input 值，允许重复选择同一文件
    e.target.value = '';
  };

  // const isMainAgent = agent.id === 'main';

  return (
    <div className="employee-installed-detail flex flex-col h-full min-w-0">
      <div className="employee-installed-header shrink-0">
        {/* 最上方：员工信息卡片（只读�?*/}
        <div
          data-employee-detail-header="true"
          className="flex items-center justify-between p-3 rounded-2xl mb-3 bg-surface border border-border dark:border-0"
          style={{
            gap: '48px'
          }}
        >
        <div className="flex items-center gap-4 flex-1">
          {/* 头像部分 - 添加悬停效果和头像选择�?*/}
          <div
            className="relative flex-shrink-0"
            onMouseEnter={() => {
              if (avatarHoverEnterTimeoutRef.current) {
                clearTimeout(avatarHoverEnterTimeoutRef.current);
                avatarHoverEnterTimeoutRef.current = null;
              }
              // 鼠标停住才触发，划过不触发（避免误触）
              avatarHoverEnterTimeoutRef.current = setTimeout(() => {
                setIsAvatarHovering(true);
                setShowAvatarPicker(true);
              }, 300);
            }}
            onMouseLeave={() => {
              if (avatarHoverEnterTimeoutRef.current) {
                clearTimeout(avatarHoverEnterTimeoutRef.current);
                avatarHoverEnterTimeoutRef.current = null;
              }
              // 延迟关闭，给用户时间移动到选择器
              avatarHoverTimeoutRef.current = setTimeout(() => {
                setIsAvatarHovering(false);
                setShowAvatarPicker(false);
              }, 150);
            }}
          >
            {isImageUrl(agent.icon) ? (
              <AgentAvatar
                src={getAvatarSrc(agent.icon)}
                alt={agent.name}
                size={64}
                className="employee-portrait"
                shadow="none"
                onError={(e) => {
                  // webp 缺失时兜底到 svg，避免裂图
                  e.currentTarget.src = handleAvatarImgError(e.currentTarget.src);
                }}
              >
                {/* 悬停遮罩�?*/}
                {isAvatarHovering && (
                  <div
                    className="absolute inset-0 flex flex-col items-center justify-center cursor-pointer rounded-full"
                    style={{ backgroundColor: 'rgba(0, 0, 0, 0.6)' }}
                  >
                    {/* 白色切换图标 */}
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" width="20" height="20" viewBox="0 0 16 16">
                      <path d="M14.068740734375,6.63865236875C14.372958734375,6.63865236875,14.647334734375,6.45537086875,14.763896734375,6.17412086875C14.880459734375,5.89318326875,14.815928734375,5.56943316875,14.600928734375,5.3541207687500005L11.155771734375,1.90927743875C11.041708934375,1.79521489175,10.857021334375,1.79521489175,10.742959034375,1.90927743875L10.091552734375,2.56068372875C9.977490434375,2.67474627875,9.977490434375,2.85959006875,10.091552734375,2.9734961687499997L12.252177734375,5.13396496875L1.348740224375,5.13396496875C1.189521434375,5.13396496875,1.060302734375,5.26302766875,1.060302734375,5.422402368749999L1.060302734375,6.35037086875C1.060302734375,6.50958966875,1.1893652643750001,6.63880826875,1.348740224375,6.63880826875L14.068740734375,6.63880826875L14.068740734375,6.63865236875ZM14.650771734375,9.35505816875L1.9343652743750002,9.35505816875C1.6301465043749999,9.35505816875,1.355771544375,9.53833916875,1.239208934375,9.81958916875C1.122646451375,10.10052676875,1.1871776543750001,10.42427636875,1.402177694375,10.63958926875L4.847334134375,14.08458946875C4.9613964343750006,14.19865046875,5.146083834375,14.19865046875,5.260147134375,14.08458946875L5.911553334375,13.43318146875C6.025615734375,13.31912046875,6.025615734375,13.13427546875,5.911553334375,13.02037046875L3.750927734375,10.85974696875L14.650771734375,10.85974696875C14.812021734375,10.85974696875,14.942646734375,10.72896576875,14.942646734375,10.56787106875L14.942646734375,9.647090468750001C14.942646734375,9.48584036875,14.812021734375,9.35505916875,14.650771734375,9.35505816875Z" fill="#FFFFFF" fillOpacity="1"/>
                    </svg>
                  </div>
                )}
              </AgentAvatar>
            ) : (
              <AgentAvatar
                src={FALLBACK_AGENT_AVATAR_SRC}
                alt={agent.name}
                size={64}
                className="employee-portrait"
                shadow="none"
              >
                {/* 悬停遮罩�?*/}
                {isAvatarHovering && (
                  <div
                    className="absolute inset-0 flex flex-col items-center justify-center cursor-pointer rounded-full"
                    style={{ backgroundColor: 'rgba(0, 0, 0, 0.6)' }}
                  >
                    {/* 白色切换图标 */}
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" width="20" height="20" viewBox="0 0 16 16">
                      <path d="M14.068740734375,6.63865236875C14.372958734375,6.63865236875,14.647334734375,6.45537086875,14.763896734375,6.17412086875C14.880459734375,5.89318326875,14.815928734375,5.56943316875,14.600928734375,5.3541207687500005L11.155771734375,1.90927743875C11.041708934375,1.79521489175,10.857021334375,1.79521489175,10.742959034375,1.90927743875L10.091552734375,2.56068372875C9.977490434375,2.67474627875,9.977490434375,2.85959006875,10.091552734375,2.9734961687499997L12.252177734375,5.13396496875L1.348740224375,5.13396496875C1.189521434375,5.13396496875,1.060302734375,5.26302766875,1.060302734375,5.422402368749999L1.060302734375,6.35037086875C1.060302734375,6.50958966875,1.1893652643750001,6.63880826875,1.348740224375,6.63880826875L14.068740734375,6.63880826875L14.068740734375,6.63865236875ZM14.650771734375,9.35505816875L1.9343652743750002,9.35505816875C1.6301465043749999,9.35505816875,1.355771544375,9.53833916875,1.239208934375,9.81958916875C1.122646451375,10.10052676875,1.1871776543750001,10.42427636875,1.402177694375,10.63958926875L4.847334134375,14.08458946875C4.9613964343750006,14.19865046875,5.146083834375,14.19865046875,5.260147134375,14.08458946875L5.911553334375,13.43318146875C6.025615734375,13.31912046875,6.025615734375,13.13427546875,5.911553334375,13.02037046875L3.750927734375,10.85974696875L14.650771734375,10.85974696875C14.812021734375,10.85974696875,14.942646734375,10.72896576875,14.942646734375,10.56787106875L14.942646734375,9.647090468750001C14.942646734375,9.48584036875,14.812021734375,9.35505916875,14.650771734375,9.35505816875Z" fill="#FFFFFF" fillOpacity="1"/>
                    </svg>
                  </div>
                )}
              </AgentAvatar>
            )}

            {/* 头像选择器弹出层 */}
            {showAvatarPicker && (
              <div
                className="employee-avatar-picker absolute left-0 z-50"
                onMouseEnter={() => {
                  if (avatarHoverTimeoutRef.current) {
                    clearTimeout(avatarHoverTimeoutRef.current);
                    avatarHoverTimeoutRef.current = null;
                  }
                  setIsAvatarHovering(true);
                  setShowAvatarPicker(true);
                }}
                onMouseLeave={() => {
                  setIsAvatarHovering(false);
                  setShowAvatarPicker(false);
                }}
              >
                <div className="grid grid-cols-4" style={{ gap: '24px' }}>
                  {/* 预设头像 */}
                  {presetAvatars.map((avatarUrl) => (
                    <PresetAvatarOption
                      key={avatarUrl}
                      src={avatarUrl}
                      onSelect={() => handleAvatarChange(avatarUrl)}
                    />
                  ))}

                  {/* 自定义上传按�?*/}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      console.log('[AgentsView] 上传按钮被点击');
                      console.log('[AgentsView] fileInputRef.current:', fileInputRef.current);
                      if (fileInputRef.current) {
                        fileInputRef.current.value = '';
                        // 使用 setTimeout 确保在 Mac 上也能正常工作
                        setTimeout(() => {
                          fileInputRef.current?.click();
                        }, 0);
                      }
                    }}
                    aria-label={i18nService.t('employeeUploadAvatar')}
                    className="employee-avatar-option employee-avatar-upload"
                    style={{
                      boxShadow: 'none'
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.backgroundColor = '#E5E6E7';
                      e.currentTarget.style.boxShadow = '0px 4px 10px 0px rgba(0, 0, 0, 0.1)';
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.backgroundColor = '';
                      e.currentTarget.classList.add('bg-surface-raised');
                      e.currentTarget.style.boxShadow = 'none';
                    }}
                  >
                    <EmployeeIcon name={EmployeeIconName.Add} className="h-5 w-5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0">
            <h2 className="text-[16px] font-semibold text-foreground mb-1">{agent.name}</h2>
            <p className="text-[12px] leading-[20px] text-secondary line-clamp-2">{agent.description || i18nService.t('employeeNoDescription')}</p>
          </div>

          {/* 隐藏的文件输�?- 移到外部以避�?Mac 上的问题 */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleCustomAvatarUpload}
            className="hidden"
            style={{ display: 'none' }}
          />
        </div>
        <div className="flex items-center gap-2.5 flex-shrink-0">
          {(isUpdatable || isUpdating) && (
            <Tooltip portal appearance={TooltipAppearance.Employee} content={i18nService.t('employeeCardUpdate')} position={TooltipPosition.Top}>
              <button type="button" aria-label={i18nService.t('employeeCardUpdate')} disabled={isUpdating} aria-busy={isUpdating} onClick={onRequestUpdate} className="employee-detail-action">
                {isUpdating ? <span className="h-4 w-4 animate-spin rounded-full border-[2.5px] border-[#294AFB]/20 border-t-[#294AFB]" aria-hidden="true" /> : <><EmployeeIcon name={EmployeeIconName.Update} className="h-4 w-4" /><span className="absolute -right-px -top-px h-2 w-2 rounded-full bg-[#294AFB]" /></>}
              </button>
            </Tooltip>
          )}
          <Tooltip portal appearance={TooltipAppearance.Employee} content={i18nService.t('delete')} position={TooltipPosition.Top}>
            <button type="button" onClick={() => setShowDeleteConfirm(true)} disabled={isUpdating} className="employee-detail-action" aria-label={i18nService.t('delete')}>
              <EmployeeIcon name={EmployeeIconName.Delete} className="h-4 w-4" />
            </button>
          </Tooltip>
          <button
            type="button"
            onClick={() => onSwitchAgent(agent.id, defaultPrefillPrompt ? { prefillPrompt: defaultPrefillPrompt } : undefined)}
            className="employee-primary-action"
            disabled={isUpdating}
          >
            <EmployeeIcon name={EmployeeIconName.Use} className="h-4 w-4" />
            {i18nService.t('employeeGoUse')}
          </button>
        </div>
      </div>
      </div>

      {showDeleteConfirm && (
        <EmployeeDeleteDialog
          name={agent.name}
          onClose={() => setShowDeleteConfirm(false)}
          onConfirm={handleDelete}
        />
      )}

      {/* Tab 切换和内�?- 可滚动区�?*/}
      <div className="employee-installed-content flex-1 overflow-y-auto min-h-0" data-detail-tab={activeTab}>
        {/* Tab 切换 */}
        <div className="border-b border-border mb-4 relative">
          <div data-employee-detail-tabs="true" className="flex items-center gap-4 max-sm:gap-2">
            <button
            type="button"
            onClick={() => setActiveTab('basic')}
            className={`pb-3 flex-1 whitespace-nowrap text-[14px] leading-[24px] transition-colors relative ${
              activeTab === 'basic' ? 'font-semibold text-foreground dark:text-white' : 'font-normal text-secondary hover:text-foreground'
            }`}
          >
            {i18nService.t('agentTabBasic')}
            {activeTab === 'basic' && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--lobster-tab-indicator)]" style={{ bottom: '-1px' }} />
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              console.log('[SkillSync] 点击「技能」tab', {
                agentId: agent.id,
                agentName: agent.name,
                currentEditedSkillIds: editedSkillIds,
              });
              setActiveTab('skills');
            }}
            className={`pb-3 flex-1 whitespace-nowrap text-[14px] leading-[24px] transition-colors relative ${
              activeTab === 'skills' ? 'font-semibold text-foreground dark:text-white' : 'font-normal text-secondary hover:text-foreground'
            }`}
          >
            {i18nService.t('agentSkills')}
            {activeTab === 'skills' && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--lobster-tab-indicator)]" style={{ bottom: '-1px' }} />
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className={`pb-3 flex-1 whitespace-nowrap text-[14px] leading-[24px] transition-colors relative ${
              activeTab === 'settings' ? 'font-semibold text-foreground dark:text-white' : 'font-normal text-secondary hover:text-foreground'
            }`}
          >
            {i18nService.t('employeeSettings')}
            {activeTab === 'settings' && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--lobster-tab-indicator)]" style={{ bottom: '-1px' }} />
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('im')}
            className={`pb-3 flex-1 whitespace-nowrap text-[14px] leading-[24px] transition-colors relative ${
              activeTab === 'im' ? 'font-semibold text-foreground dark:text-white' : 'font-normal text-secondary hover:text-foreground'
            }`}
          >
            {i18nService.t('employeeIMBots')}
            {activeTab === 'im' && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--lobster-tab-indicator)]" style={{ bottom: '-1px' }} />
            )}
          </button>
        </div>
        </div>

        {/* Tab 内容 */}
        {activeTab === 'basic' && (
        <>
          <div className="employee-basic-fields flex flex-col">
          {/* 名称 */}
          <div>
            <label className="block text-[14px] font-medium text-foreground mb-2.5">
              {i18nService.t('agentName')}<span className="text-red-500 ml-0.5">*</span>
            </label>
            <div className="relative">
              <input
                type="text"
                value={editedName}
                onChange={(e) => setEditedName(e.target.value)}
                data-agent-form-field="true"
                className="w-full px-4 py-2 pr-16 h-10 text-[14px] rounded-lg focus:outline-none focus:ring-2 focus:ring-primary placeholder-muted bg-surface border border-border text-foreground"
                placeholder={i18nService.t('agentNamePlaceholder')}
                maxLength={20}
              />
              <div className="absolute text-xs pointer-events-none" style={{ right: '16px', bottom: '10px', color: 'var(--lobster-text-muted)' }}>
                {editedName.length}/20
              </div>
            </div>
          </div>

          {/* 描述 */}
          <div>
            <label className="block text-[14px] font-medium text-foreground mb-2.5">
              {i18nService.t('agentDescription')}<span className="text-red-500 ml-0.5">*</span>
            </label>
            <div className="relative">
              <textarea
                value={editedDescription}
                onChange={(e) => setEditedDescription(e.target.value)}
                rows={2}
                data-agent-form-field="true"
                className="w-full px-4 py-2 pb-8 pr-16 text-[14px] rounded-lg focus:outline-none focus:ring-2 focus:ring-primary resize-none placeholder-muted bg-surface border border-border text-foreground"
                placeholder={i18nService.t('agentDescriptionPlaceholder')}
                maxLength={100}
              />
              <div className="absolute text-xs bg-surface-raised px-2 py-1 rounded" style={{ right: '8px', bottom: '12px', color: 'var(--lobster-text-muted)', zIndex: 10 }}>
                {editedDescription.length}/100
              </div>
            </div>
            {/* 错误提示 */}
            {editedDescription.length > 0 && editedDescription.trim().length === 0 && (
              <p className="text-xs text-red-500 mt-1">请输入描述</p>
            )}
          </div>

          {/* 默认模型 */}
          <div>
            <label className="block text-[14px] font-medium text-foreground mb-2.5">{i18nService.t('employeeDefaultModel')}</label>
            <div ref={modelDropdownRef} className="relative">
              <button
                type="button"
                onClick={() => setIsModelDropdownOpen(!isModelDropdownOpen)}
                data-agent-form-field="true"
                className="w-full px-4 py-2 h-10 text-[14px] rounded-lg focus:outline-none focus:ring-2 focus:ring-primary cursor-pointer flex items-center justify-between bg-surface border border-border"
              >
                <span className="text-foreground">
                  {selectedModelLabel}
                </span>
                <svg className="w-4 h-4 text-secondary" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {isModelDropdownOpen && (
                <div className="absolute bottom-full mb-1 w-full bg-surface rounded-xl shadow-lg z-50 border border-border overflow-hidden">
                  <div className="max-h-64 overflow-y-auto">
                    {textModels.map((m) => {
                      const modelRef = toOpenClawModelRef(m);
                      const isSelected = matchesOpenClawModelRef(editedModel, m);

                      return (
                        <button
                          key={modelRef}
                          type="button"
                          onClick={() => {
                            setEditedModel(modelRef);
                            setIsModelDropdownOpen(false);
                          }}
                          className={`w-full px-4 py-2.5 text-left text-foreground hover:bg-surface-raised flex items-center justify-between transition-colors ${
                            isSelected ? 'bg-surface-raised/50' : ''
                          }`}
                        >
                          <span className="text-sm">{m.name || m.id}</span>
                          {isSelected && (
                            <svg className="h-4 w-4 text-primary" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                            </svg>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Working directory */}
          <div>
            <label className="block text-[14px] font-medium text-foreground mb-2.5">
              {i18nService.t('folderAttachmentType')}
            </label>
            <div className="relative min-w-0 shrink">
              <button
                ref={folderButtonRef}
                type="button"
                onClick={() => {
                  setShowFolderMenu(!showFolderMenu);
                }}
                data-agent-form-field="true"
                className="px-4 py-2 text-[14px] rounded-lg focus:outline-none cursor-pointer flex items-center bg-surface border border-border"
              >
                <FolderIcon className="h-4 w-4 shrink-0" />
                <span className="min-w-0 truncate pl-4 pr-6 text-foreground">
                  {editedWorkingDirectory
                    ? getCompactFolderName(editedWorkingDirectory)
                    : i18nService.t('folderAttachmentType')}
                </span>
                {editedWorkingDirectory ? (
                  <XMarkIcon
                    className="h-3.5 w-3.5 shrink-0"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditedWorkingDirectory('');
                    }}
                  />
                ) : (
                  <ChevronDownIcon className="h-3.5 w-3.5 shrink-0" />
                )}
              </button>
              <FolderSelectorPopover
                isOpen={showFolderMenu}
                onClose={() => setShowFolderMenu(false)}
                onSelectFolder={(path) => {
                  setEditedWorkingDirectory(path);
                  setShowFolderMenu(false);
                }}
                anchorRef={folderButtonRef as React.RefObject<HTMLElement>}
                portal
                placement="top"
                customRecentFolders={agentRecentFolders}
              />
            </div>
          </div>
        </div>

        </>
      )}

      {activeTab === 'skills' && (
        <div className="flex min-h-0 flex-1 flex-col my-employee-skill-picker">
          <AgentSkillSelector
            selectedSkillIds={editedSkillIds}
            onChange={async (skillIds: string[]) => {
              console.log('[SkillSync] 我的员工-技能 tab 勾选变更', {
                agentId: agent.id,
                agentName: agent.name,
                oldSkillIds: editedSkillIds,
                newSkillIds: skillIds,
              });
              setEditedSkillIds(skillIds);
              // 立即保存技能选择
              const updated = await agentService.updateAgent(agent.id, {
                skillIds: skillIds,
              });
              console.log('[SkillSync] 我的员工-技能 tab 写回结果', {
                agentId: agent.id,
                savedSkillIds: updated?.skillIds ?? null,
              });
            }}
          />
        </div>
      )}

      {activeTab === 'settings' && (
        <>
          <div className="employee-settings-fields">
          {/* 系统提示词和员工身份�?Tab 切换 */}
          <div
            className="employee-settings-switch flex items-center rounded-lg w-fit bg-surface-raised"
            style={{
              padding: '3px',
              gap: '6px',
              height: '38px'
            }}
          >
            <button
              type="button"
              onClick={() => setSettingsSubTab('systemPrompt')}
              aria-pressed={settingsSubTab === 'systemPrompt'}
              className={`flex items-center justify-center px-5 text-[14px] leading-[22px] rounded-md transition-colors ${
                settingsSubTab === 'systemPrompt'
                  ? 'bg-surface dark:bg-surface-raised text-foreground dark:text-white font-semibold'
                  : 'bg-transparent text-secondary font-normal'
              }`}
              style={{ height: '32px' }}
            >
              {i18nService.t('employeeSystemPrompt')}
            </button>
            <button
              type="button"
              onClick={() => setSettingsSubTab('identity')}
              aria-pressed={settingsSubTab === 'identity'}
              className={`flex items-center justify-center px-5 text-[14px] leading-[22px] rounded-md transition-colors ${
                settingsSubTab === 'identity'
                  ? 'bg-surface dark:bg-surface-raised text-foreground dark:text-white font-semibold'
                  : 'bg-transparent text-secondary font-normal'
              }`}
              style={{ height: '32px' }}
            >
              {i18nService.t('employeeIdentity')}
            </button>
          </div>

          {/* 说明文字 */}
          <p className="employee-settings-hint">
            <EmployeeTaskErrorIcon className="employee-task-error-icon" aria-hidden="true" />
            {i18nService.t(settingsSubTab === 'systemPrompt' ? 'employeeSystemPromptHint' : 'employeeIdentityHint')}
          </p>

          {/* 输入�?*/}
          <div className="employee-settings-editor relative">
            {settingsSubTab === 'systemPrompt' ? (
              <>
                <textarea
                  value={editedSystemPrompt}
                  onChange={(e) => setEditedSystemPrompt(e.target.value)}
                  data-agent-form-field="true"
                  className="w-full px-4 py-3 pb-10 text-[14px] rounded-lg focus:outline-none focus:ring-2 focus:ring-primary resize-none bg-surface border border-border text-foreground"
                  placeholder={i18nService.t('employeeSystemPromptPlaceholder')}
                  maxLength={10000}
                />
                <div className="absolute text-xs bg-surface-raised px-2 py-1 rounded" style={{ right: '8px', bottom: '12px', color: 'var(--lobster-text-muted)', zIndex: 10 }}>
                  {editedSystemPrompt.length}/10000
                </div>
              </>
            ) : (
              <>
                <textarea
                  value={editedIdentity}
                  onChange={(e) => setEditedIdentity(e.target.value)}
                  data-agent-form-field="true"
                  className="w-full px-4 py-3 pb-10 text-[14px] rounded-lg focus:outline-none focus:ring-2 focus:ring-primary resize-none bg-surface border border-border text-foreground"
                  placeholder={i18nService.t('employeeIdentityPlaceholder')}
                  maxLength={10000}
                />
                <div className="absolute text-xs bg-surface-raised px-2 py-1 rounded" style={{ right: '8px', bottom: '12px', color: 'var(--lobster-text-muted)', zIndex: 10 }}>
                  {editedIdentity.length}/10000
                </div>
              </>
            )}
          </div>
        </div>

        </>
      )}

      {activeTab === 'im' && (
        <div className="employee-im-panel">
          <p className="text-[13px] leading-[20px] mb-4" style={{ color: isDarkMode() ? '#8B8FA4' : '#6B6B6B' }}>
            {i18nService.t('agentIMBindHint') || '选择此员工响应的 IM 渠道'}
          </p>
          <div className="space-y-2">
            {PlatformRegistry.platforms
              .filter((platform) => (getVisibleIMPlatforms(i18nService.getLanguage()) as readonly string[]).includes(platform))
              .map((platform) => {
                const logo = PlatformRegistry.logo(platform);
                const configured = isPlatformConfigured(platform);

                // 多实例渠道：每题一个 binding key，渲染成「平台头 + 每题 toggle 子行」
                if (isMultiInstancePlatform(platform)) {
                  const enabledInstances = getEnabledInstances(platform);
                  if (enabledInstances.length === 0) {
                    return (
                      <div key={platform} className="flex items-center justify-between rounded-lg bg-surface border border-border opacity-50" style={{ padding: '12px 16px', height: '64px' }}>
                        <div className="flex items-center gap-3">
                          <div className="flex h-8 w-8 items-center justify-center">
                            <img src={logo} alt={i18nService.t(platform)} className="w-full h-full object-contain rounded" />
                          </div>
                          <div>
                            <div className="text-sm font-medium text-foreground">{i18nService.t(platform)}</div>
                            <div className="text-xs text-secondary/50" style={{ color: isDarkMode() ? '#8B8FA4' : undefined }}>
                              {i18nService.t('agentIMNotConfiguredHint') || '请先在设置 > IM 机器人中配置'}
                            </div>
                          </div>
                        </div>
                        <span className="text-xs text-secondary/50" style={{ color: isDarkMode() ? '#8B8FA4' : undefined }}>
                          {i18nService.t('agentIMNotConfigured') || '未配置'}
                        </span>
                      </div>
                    );
                  }
                  return (
                    <React.Fragment key={platform}>
                      {enabledInstances.map((inst) => {
                        const bindingKey = `${platform}:${inst.instanceId}`;
                        const bound = boundPlatforms.has(bindingKey);
                        return (
                          <button
                            type="button"
                            role="switch"
                            aria-checked={bound}
                            key={inst.instanceId}
                            className="employee-im-row"
                            onClick={() => void handleToggleIMBinding(bindingKey)}
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <img src={logo} alt="" className="h-8 w-8 shrink-0 object-contain" />
                              <div className="min-w-0 text-left">
                                <div className="truncate text-sm font-medium text-foreground">{i18nService.t(platform)}</div>
                                <div className="truncate text-xs text-secondary">{inst.instanceName}</div>
                              </div>
                            </div>
                            {renderIMToggle(bound)}
                          </button>
                        );
                      })}
                    </React.Fragment>
                  );
                }

                // 单实例渠道：裸 platform key，单行 toggle
                const bound = boundPlatforms.has(platform);
                return (
                  <div
                    key={platform}
                    role="switch"
                    aria-checked={bound}
                    aria-disabled={!configured}
                    tabIndex={configured ? 0 : -1}
                    onKeyDown={event => {
                      if (configured && (event.key === 'Enter' || event.key === ' ')) {
                        event.preventDefault();
                        void handleToggleIMBinding(platform);
                      }
                    }}
                    className={`flex items-center justify-between rounded-lg transition-all bg-surface border border-border ${
                      configured
                        ? 'cursor-pointer'
                        : 'opacity-50'
                    }`}
                    style={{
                      padding: '12px 16px',
                      height: '64px'
                    }}
                    onClick={() => configured && handleToggleIMBinding(platform)}
                    onMouseEnter={(e) => {
                      if (configured) {
                        e.currentTarget.style.borderColor = 'var(--lobster-primary-hover)';
                        e.currentTarget.style.boxShadow = '0px 0px 10px 0px rgba(36, 75, 255, 0.2)';
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (configured) {
                        e.currentTarget.style.borderColor = '';
                        e.currentTarget.style.boxShadow = 'none';
                      }
                    }}
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 items-center justify-center">
                        <img src={logo} alt={i18nService.t(platform)} className="w-full h-full object-contain rounded" />
                      </div>
                      <div>
                        <div className="text-sm font-medium text-foreground">
                          {i18nService.t(platform)}
                        </div>
                        {!configured && (
                          <div className="text-xs text-secondary/50" style={{ color: isDarkMode() ? '#8B8FA4' : undefined }}>
                            {i18nService.t('agentIMNotConfiguredHint') || '请先在设置 > IM 机器人中配置'}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {configured ? (
                        renderIMToggle(bound)
                      ) : (
                        <span className="text-xs text-secondary/50" style={{ color: isDarkMode() ? '#8B8FA4' : undefined }}>
                          {i18nService.t('agentIMNotConfigured') || '未配置'}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      )}
      </div>

      {(activeTab === 'basic' || activeTab === 'settings') && (
        <div className="employee-form-actions employee-installed-footer">
          <button type="button" onClick={handleCancel}>{i18nService.t('cancel')}</button>
          <button type="button" onClick={handleSave} disabled={!editedName.trim() || !editedDescription.trim()}>{i18nService.t('save')}</button>
        </div>
      )}

      {/* 保存成功提示 */}
      {showToast && (
        <Toast
          message="保存成功"
          type="success"
          onClose={() => setShowToast(false)}
          position="center-right"
        />
      )}

      {/* 错误提示 */}
      {errorToast && (
        <Toast
          message={errorToast}
          type="error"
          onClose={() => setErrorToast(null)}
          position="center-right"
        />
      )}
    </div>
  );
};

const MarketCardDescription: React.FC<{ text: string }> = ({ text }) => (
  <p
    data-employee-card-description="true"
    className="m-0 h-10 shrink-0 overflow-hidden text-[12px] leading-5 text-[#585858] dark:text-secondary"
  >
    <span className="line-clamp-2">{text}</span>
  </p>
);

/* ── Market Tab ─────────────────────────── */

interface MarketTabProps {
  updatingEmployeeIds: Set<number>;
  employees: Employee[];
  categories: EmployeeCategory[];
  selectedCategoryId: number | null;
  isLoading: boolean;
  loadError: string | null;
  onHireSuccess?: (employeeId: number) => void;
  onHireFailure: () => void;
  onSwitchAgent: (agentId: string, options?: AgentSwitchOptions) => void;
  allAgents: any[];
  updatableEmployeeIds: Set<number>; // 可更新的员工ID集合
  onUpdateEmployee: (employeeId: number, employeeName: string) => Promise<void>; // 更新单个员工
  showUpdateConfirm: { show: boolean; employeeId: number; employeeName: string } | null; // 更新确认对话框状�?
  onShowUpdateConfirm: (data: { show: boolean; employeeId: number; employeeName: string } | null) => void; // 设置更新确认对话�?
}

// 记忆化的分类标签栏组件，避免员工列表更新时重新渲�?
const CategoryTabs = React.memo<{
  categories: EmployeeCategory[];
  selectedCategoryId: number | null;
  onCategoryChange: (categoryId: number | null) => void;
}>(({ categories, selectedCategoryId, onCategoryChange }) => {
  const [canScrollCategoriesLeft, setCanScrollCategoriesLeft] = useState(false);
  const [canScrollCategoriesRight, setCanScrollCategoriesRight] = useState(false);
  const [isDraggingCategories, setIsDraggingCategories] = useState(false);
  const categoryScrollRef = useRef<HTMLDivElement | null>(null);
  const categoryDragRef = useRef({
    isDragging: false,
    didDrag: false,
    startX: 0,
    scrollLeft: 0,
  });

  const stopCategoryDrag = () => {
    categoryDragRef.current.isDragging = false;
    setIsDraggingCategories(false);
  };

  const handleCategoryMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !categoryScrollRef.current) return;
    categoryDragRef.current = {
      isDragging: true,
      didDrag: false,
      startX: event.pageX,
      scrollLeft: categoryScrollRef.current.scrollLeft,
    };
    setIsDraggingCategories(true);
  };

  const handleCategoryMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    const dragState = categoryDragRef.current;
    if (!dragState.isDragging || !categoryScrollRef.current) return;

    const deltaX = event.pageX - dragState.startX;
    if (Math.abs(deltaX) > 3) {
      dragState.didDrag = true;
      event.preventDefault();
    }
    categoryScrollRef.current.scrollLeft = dragState.scrollLeft - deltaX;
  };

  const handleCategoryClick = (event: React.MouseEvent<HTMLButtonElement>, categoryId: number) => {
    if (categoryDragRef.current.didDrag) {
      event.preventDefault();
      event.stopPropagation();
      categoryDragRef.current.didDrag = false;
      return;
    }
    onCategoryChange(categoryId);
  };

  const updateCategoryScrollButtons = useCallback(() => {
    const container = categoryScrollRef.current;
    if (!container) return;
    setCanScrollCategoriesLeft(container.scrollLeft > 1);
    setCanScrollCategoriesRight(container.scrollLeft + container.clientWidth < container.scrollWidth - 1);
  }, []);

  useEffect(() => {
    const container = categoryScrollRef.current;
    if (!container) return;
    const observer = new ResizeObserver(updateCategoryScrollButtons);
    observer.observe(container);
    updateCategoryScrollButtons();
    return () => observer.disconnect();
  }, [categories, updateCategoryScrollButtons]);

  if (categories.length === 0) {
    return null;
  }

  return (
    <div data-employee-secondary-tabs="true" className="flex h-11 shrink-0 items-center gap-2 px-5 pb-2 pt-1">
      {canScrollCategoriesLeft && (
        <button
          type="button"
          onClick={() => categoryScrollRef.current?.scrollBy({ left: -180, behavior: 'smooth' })}
          aria-label={i18nService.t('employeeCategoriesScrollLeft')}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-[#181818] hover:bg-[#F2F2F2] dark:bg-background dark:text-secondary"
        >
          <ChevronLeftIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
      <div className="employee-category-scroll" data-left={canScrollCategoriesLeft} data-right={canScrollCategoriesRight}>
      <div
        ref={categoryScrollRef}
        onScroll={updateCategoryScrollButtons}
        className={`scrollbar-hidden flex h-8 min-w-0 flex-1 items-center gap-2 overflow-x-auto select-none ${
          isDraggingCategories ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        onMouseDown={handleCategoryMouseDown}
        onMouseLeave={stopCategoryDrag}
        onMouseMove={handleCategoryMouseMove}
        onMouseUp={stopCategoryDrag}
      >
        {categories.map((category) => {
          const displayName = formatSecondaryCategoryName(category.categoryName);
          return (
            <CategoryNameTooltip
              key={category.id}
              text={category.categoryName}
              enabled={displayName !== category.categoryName}
            >
              <button
                type="button"
                onClick={(event) => handleCategoryClick(event, category.id)}
                aria-pressed={selectedCategoryId === category.id}
                className={`flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg px-3 py-1 text-[13px] leading-6 transition-colors ${
                  selectedCategoryId === category.id
                    ? 'bg-[#F2F2F2] font-medium text-black dark:bg-surface-raised dark:text-foreground'
                    : 'font-normal text-[#585858] hover:bg-surface-raised dark:text-secondary'
                }`}
              >
                {displayName}
              </button>
            </CategoryNameTooltip>
          );
        })}

      </div>
      </div>
      {canScrollCategoriesRight && (
        <button
          type="button"
          onClick={() => categoryScrollRef.current?.scrollBy({ left: 180, behavior: 'smooth' })}
          aria-label={i18nService.t('employeeCategoriesScrollRight')}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-[#181818] hover:bg-[#F2F2F2] dark:bg-background dark:text-secondary"
        >
          <ChevronRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}, (prevProps, nextProps) => {
  // 自定义比较：只有真正需要变化时才重新渲�?
  if (prevProps.selectedCategoryId !== nextProps.selectedCategoryId) {
    return false; // props 不相等，需要重渲染
  }

  // 2. categories 数组长度变化时需要重渲染
  if (prevProps.categories.length !== nextProps.categories.length) {
    return false;
  }

  // 3. categories 内容没变化，不需要重渲染
  // 比较每个 category �?id �?name
  for (let i = 0; i < prevProps.categories.length; i++) {
    if (
      prevProps.categories[i].id !== nextProps.categories[i].id ||
      prevProps.categories[i].categoryName !== nextProps.categories[i].categoryName
    ) {
      return false;
    }
  }

  // 4. onCategoryChange 函数引用变化不影响渲染（因为我们已经�?useCallback 包裹�?
  return true; // props 相等，不需要重渲染
});

CategoryTabs.displayName = 'CategoryTabs';

const MarketTab: React.FC<MarketTabProps> = ({
  employees,
  categories,
  selectedCategoryId,
  isLoading,
  loadError,
  onHireSuccess,
  onHireFailure,
  onSwitchAgent,
  allAgents,
  updatableEmployeeIds,
  updatingEmployeeIds,
  onShowUpdateConfirm
}) => {
  const [selectedEmployee, setSelectedEmployee] = useState<Employee | null>(null);
  const [hiringEmployeeIds, setHiringEmployeeIds] = useState<Set<number>>(new Set());
  const hiringEmployeeIdsRef = useRef(new Set<number>());

  // 市场新增的数字员工同样预填默认 projects 目录，与手动新建保持一致。
  const coworkConfig = useSelector(selectCoworkConfig);
  const defaultProjectsDirectory = (coworkConfig.workingDirectory || '').trim();

  const handleUseInstalledAgent = useCallback((agent: { id: string; quickCommands?: Agent['quickCommands'] }) => {
    const prefillPrompt = resolveDefaultQuickCommandPrompt(agent.quickCommands);
    onSwitchAgent(agent.id, prefillPrompt ? { prefillPrompt } : undefined);
  }, [onSwitchAgent]);

  // 检查员工是否已添加（通过员工市场ID匹配�?
  const isEmployeeAdded = (employeeId: number): boolean => {
    return allAgents.some(agent => agent.presetId === `market-${employeeId}` && agent.enabled);
  };

  // 检查员工是否正在添加中
  const isEmployeeHiring = (employeeId: number): boolean => {
    return hiringEmployeeIds.has(employeeId);
  };

  // 不再需要前端过滤，直接使用 employees（已经通过后端接口筛选过了）

  const handleHireEmployee = async (employee: Employee, selectedModel?: string) => {
    if (hiringEmployeeIdsRef.current.has(employee.id) || isEmployeeAdded(employee.id)) return;
    hiringEmployeeIdsRef.current.add(employee.id);
    console.log('[MarketTab] 开始添加数字员�?', employee.name);
    console.log('[MarketTab] 员工技能列�?', employee.skillIds);
    console.log('[MarketTab] 选中的模�?', selectedModel);

    // 添加到正在创建的集合�?
    setHiringEmployeeIds(prev => new Set(prev).add(employee.id));

    try {
      // 1. 获取当前已安装的技能列�?
      const installedSkills = await window.electron.skills.list();
      const installedSkillIds = installedSkills.success && installedSkills.skills
        ? installedSkills.skills.map(skill => skill.skillKey || skill.id)
        : [];
      console.log('[MarketTab] 已安装技�?', installedSkillIds);

      // 2. 获取技能市场列�?
      const { skills: marketSkills } = await skillService.fetchMarketplaceSkills();
      console.log('[MarketTab] 技能市场共有', marketSkills.length, '个技能');

      // 3. 找出需要安装的技能
      const skillsToInstall = findMissingInstalledSkillIds(employee.skillIds ?? [], installedSkillIds);
      console.log('[MarketTab] 需要安装的技能', skillsToInstall);

      // 4. 安装缺失的技能
      let installedCount = 0;
      if (skillsToInstall.length > 0) {
        console.log('[MarketTab] 开始安装', skillsToInstall.length, '个技能...');

        for (const skillId of skillsToInstall) {
          // 在市场中查找技能
          const marketSkill = marketSkills.find(s => s.id === skillId);

          if (marketSkill && marketSkill.url) {
            console.log('[MarketTab] 正在安装技�?', marketSkill.name, '(', skillId, ')');
            try {
              const downloadResult = await skillService.downloadSkill(marketSkill.url);

              if (downloadResult.success) {
                console.log('[MarketTab] 技能安装成�?', skillId);
                installedCount++;

                // 如果需要确认安装（有审计报告），自动确�?
                if (downloadResult.pendingInstallId) {
                  console.log('[MarketTab] 自动确认安装:', downloadResult.pendingInstallId);
                  await skillService.confirmInstall(downloadResult.pendingInstallId, 'install');
                }
              } else {
                console.warn('[MarketTab] 技能安装失�?', skillId, downloadResult.error);
              }
            } catch (error) {
              console.error('[MarketTab] 安装技能时出错:', skillId, error);
            }
          } else {
            console.warn('[MarketTab] 在市场中未找到技能', skillId);
          }
        }

        console.log('[MarketTab] 技能安装完成，成功安装', installedCount, '个');
      } else {
        console.log('[MarketTab] 所有技能已安装，无需下载');
      }

      // 5. 创建新的 agent
      console.log('[MarketTab] 创建数字员工...');
      console.log('[MarketTab] 员工数据:', {
        name: employee.name,
        avatar: employee.avatar,
        description: employee.description,
        employeeIdentity: employee.employeeIdentity,
        dialogMainTitle: employee.dialogMainTitle,
        dialogSubTitle: employee.dialogSubTitle,
        quickCommands: employee.quickCommands,
        skillIds: employee.skillIds,
      });

      // 将后端返回的完整 quickCommands 转换为简化版（只保留 title �?prompt�?
      const latestQuickCommands = employee.quickCommands ?? [];
      const simplifiedQuickCommands = simplifyQuickCommands(latestQuickCommands);

      console.log('[MarketTab] 简化后�?quickCommands:', simplifiedQuickCommands);
      console.log('[MarketTab] 技能ID列表:', employee.skillIds);

      const newAgent = await agentService.createAgent({
        name: employee.name,  // 员工名称
        description: employee.description,
        usageExample: employee.usageExample, // 使用示例
        systemPrompt: employee.systemPrompt || '',
        identity: employee.employeeIdentity || '',
        icon: employee.avatar || `${import.meta.env.BASE_URL}default.webp`,  // 员工头像 URL，使用 default.webp 作为默认头像
        skillIds: employee.skillIds || [], // 直接使用后端返回的技能ID
        workingDirectory: defaultProjectsDirectory,
        dialogMainTitle: employee.dialogMainTitle || '',
        dialogSubTitle: employee.dialogSubTitle || '',
        quickCommands: simplifiedQuickCommands, // 使用简化后的快捷命�?
        model: selectedModel || employee.defaultModel || '', // 使用选中的模型或默认模型
        presetId: `market-${employee.id}`, // 保存员工市场ID，用于判断是否已添加
        marketUpdateTime: employee.updateTime, // 保存员工的更新时间（所有更新），用于判断是否有新版�?
        marketContentUpdateTime: employee.contentUpdateTime || employee.updateTime, // 保存内容更新时间（只有内容变化）
      });

      console.log('[MarketTab] createAgent 返回的数�?', {
        id: newAgent?.id,
        name: newAgent?.name,
        dialogMainTitle: newAgent?.dialogMainTitle,
        dialogSubTitle: newAgent?.dialogSubTitle,
        quickCommands: newAgent?.quickCommands,
        quickCommandsLength: newAgent?.quickCommands?.length,
      });

      if (newAgent) {
        console.log('[MarketTab] 数字员工添加成功:', newAgent);
        console.log('[MarketTab] 新员工数�?', {
          id: newAgent.id,
          name: newAgent.name,
          icon: newAgent.icon,
        });

        // 调用成功回调，显示成功弹�?
        if (onHireSuccess) {
          onHireSuccess(employee.id);
        }
      } else {
        console.error('[MarketTab] 数字员工添加失败');
        // 显示错误提示
        onHireFailure();
      }
    } catch (error) {
      console.error('[MarketTab] 添加数字员工出错:', error);
      // 显示错误提示
      onHireFailure();
    } finally {
      // 从正在创建的集合中移�?
      hiringEmployeeIdsRef.current.delete(employee.id);
      setHiringEmployeeIds(prev => {
        const next = new Set(prev);
        next.delete(employee.id);
        return next;
      });
    }
  };



  // 只有后台 WSS 推送过的已添加员工才显示更新
  const isEmployeeUpdatable = (employee: Employee): boolean => {
    const localAgent = allAgents.find(agent => agent.presetId === `market-${employee.id}` && agent.enabled);
    return Boolean(localAgent) && updatableEmployeeIds.has(employee.id);
  };

  const getEmployeeDisplayData = (employee: Employee): Employee => {
    const localAgent = allAgents.find(agent => agent.presetId === `market-${employee.id}` && agent.enabled);
    if (!localAgent) {
      return employee;
    }

    return {
      ...employee,
      name: localAgent.name,
      description: localAgent.description,
      usageExample: localAgent.usageExample || employee.usageExample,
      avatar: localAgent.icon || employee.avatar,
      systemPrompt: localAgent.systemPrompt || '',
      employeeIdentity: localAgent.identity || '',
      dialogMainTitle: localAgent.dialogMainTitle || localAgent.name || employee.dialogMainTitle,
      dialogSubTitle: localAgent.dialogSubTitle || localAgent.description || employee.dialogSubTitle,
      quickCommands: localAgent.quickCommands as Employee['quickCommands'],
      skillIds: localAgent.skillIds || employee.skillIds,
      defaultModel: localAgent.model || employee.defaultModel,
      updateTime: localAgent.marketUpdateTime || employee.updateTime,
      contentUpdateTime: localAgent.marketContentUpdateTime || employee.contentUpdateTime,
    };
  };

  if (isLoading) {
    return (
      <div data-employee-list-loading="true" className="flex-1 overflow-y-auto px-5 pt-2 pb-5">
        <div className={MARKET_CARD_GRID_CLASS_NAME}>
          {Array.from({ length: 9 }).map((_, i) => (
            <div
              key={i}
              className="flex h-32 min-w-0 flex-col gap-3 rounded-xl border-[0.5px] border-[#DEDEDE] bg-white p-5 dark:border-border dark:bg-surface"
            >
              <div className="flex h-9 shrink-0 items-start gap-3">
                <div className="h-9 w-9 shrink-0 animate-pulse rounded-xl bg-surface-raised" />
                <div className="h-4 min-w-0 flex-1 self-center animate-pulse rounded bg-surface-raised" />
                <div className="h-6 w-6 shrink-0 animate-pulse rounded-md bg-surface-raised" />
              </div>
              <div className="flex min-h-0 flex-1 flex-col gap-2">
                <div className="h-3 w-full animate-pulse rounded bg-surface-raised" />
                <div className="h-3 w-4/5 animate-pulse rounded bg-surface-raised" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex flex-col items-center justify-center py-16">
        <div className="text-error mb-4">网络连接中断，请检查网络后重试</div>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="px-4 py-2 text-sm font-medium text-white bg-primary hover:bg-primary-hover rounded-lg transition-colors"
        >
          重新加载
        </button>
      </div>
    );
  }

  if (employees.length === 0 && categories.length === 0) {
    return (
      <div className="flex items-center justify-center py-16">
        <div className="text-secondary">当前分类暂无可用员工</div>
      </div>
    );
  }

  // 统计可更新的员工数量（调试用�?
  // const updatableCount = employees.filter(emp => isEmployeeUpdatable(emp)).length;

  return (
    <div className="flex flex-col h-full">
      {/* Employee Cards Grid */}
      <div data-employee-list="true" className="flex-1 overflow-y-auto px-5 pt-2 pb-5">
        {employees.length === 0 ? (
          <div className="flex items-center justify-center h-full text-secondary">
            当前分类暂无可用员工
          </div>
        ) : (
          <div
            key={`category-${selectedCategoryId}`}
            className={MARKET_CARD_GRID_CLASS_NAME}
            style={{
              animation: 'fadeIn 0.2s ease-in-out'
            }}
          >
            <style>{`
              @keyframes fadeIn {
                from {
                  opacity: 0;
                  transform: translateY(4px);
                }
                to {
                  opacity: 1;
                  transform: translateY(0);
                }
              }
            `}</style>
            {employees.map((employee) => {
              const isAdded = isEmployeeAdded(employee.id);
              const isHiring = isEmployeeHiring(employee.id);
              const isUpdatable = isEmployeeUpdatable(employee);
              const isUpdatingEmployee = updatingEmployeeIds.has(employee.id);
              const displayData = getEmployeeDisplayData(employee);
              return (
                <div
                  key={employee.id}
                  data-employee-card="true"
                  data-added={isAdded}
                  data-updatable={isUpdatable && isAdded}
                  aria-busy={isHiring || isUpdatingEmployee}
                  className="group relative flex h-32 w-full min-w-0 grow cursor-pointer flex-col gap-3 rounded-xl border-[0.5px] border-[#DEDEDE] bg-white p-5 transition-shadow hover:shadow-[0_4px_12px_rgba(0,0,0,0.06)] dark:border-border dark:bg-surface"
                  onClick={() => setSelectedEmployee(displayData)}
                >
                  <div className="flex h-9 shrink-0 items-start gap-3">
                    <div data-employee-card-avatar="true" className="h-9 w-9 shrink-0 overflow-hidden rounded-xl bg-surface-raised">
                      <img
                        src={displayData.avatar || `${import.meta.env.BASE_URL}default.webp`}
                        alt={displayData.name}
                        className="h-full w-full object-cover"
                        onError={(event) => {
                          const fallback = new URL(`${import.meta.env.BASE_URL}default.webp`, window.location.href).href;
                          if (event.currentTarget.src !== fallback) event.currentTarget.src = fallback;
                        }}
                      />
                    </div>
                    <h3 title={displayData.name} className="m-0 min-w-0 flex-1 self-center truncate text-[14px] font-semibold leading-[22px] text-[#181818] dark:text-foreground">
                      {displayData.name}
                    </h3>
                    <div className="ml-auto flex shrink-0 items-start gap-2">
                      {(isUpdatable || isUpdatingEmployee) && isAdded && (
                        <Tooltip portal appearance={TooltipAppearance.Employee} content={i18nService.t(isUpdatingEmployee ? 'employeeUpdating' : 'employeeCardUpdate')} position={TooltipPosition.Top} delay={150}>
                          <button
                            type="button"
                            data-employee-card-update="true"
                            aria-label={i18nService.t(isUpdatingEmployee ? 'employeeUpdating' : 'employeeCardUpdate')}
                            disabled={isUpdatingEmployee}
                            aria-busy={isUpdatingEmployee}
                            onClick={(event) => {
                              event.stopPropagation();
                              onShowUpdateConfirm({ show: true, employeeId: employee.id, employeeName: employee.name });
                            }}
                            className={MARKET_CARD_ACTION_CLASS_NAME}
                          >
                            {isUpdatingEmployee ? <span className="employee-update-spinner" aria-hidden="true" /> : <>
                              <EmployeeIcon name={EmployeeIconName.Update} className="h-3.5 w-3.5 shrink-0" />
                              <span className="absolute -right-px -top-px h-2 w-2 rounded-full bg-[#294AFB]" aria-hidden="true" />
                            </>}
                          </button>
                        </Tooltip>
                      )}
                      {isAdded ? (
                        <Tooltip portal appearance={TooltipAppearance.Employee} content={i18nService.t('employeeCardUse')} position={TooltipPosition.Top} delay={150}>
                          <button
                            type="button"
                            aria-label={i18nService.t('employeeCardUse')}
                            disabled={isUpdatingEmployee}
                            onClick={(event) => {
                              event.stopPropagation();
                              const agent = allAgents.find(candidate => candidate.presetId === `market-${employee.id}` && candidate.enabled);
                              if (agent) handleUseInstalledAgent(agent);
                            }}
                            className={MARKET_CARD_ACTION_CLASS_NAME}
                          >
                            <EmployeeIcon name={EmployeeIconName.Use} className="h-3.5 w-3.5 shrink-0" />
                          </button>
                        </Tooltip>
                      ) : isHiring ? (
                        <button
                          type="button"
                          disabled
                          aria-busy="true"
                          aria-label={i18nService.t('employeeCardAdding')}
                          className={MARKET_CARD_ACTION_CLASS_NAME}
                        >
                          <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-[2.5px] border-[#294AFB]/20 border-t-[#294AFB]" aria-hidden="true" />
                        </button>
                      ) : (
                        <Tooltip portal appearance={TooltipAppearance.Employee} content={i18nService.t('employeeCardInstall')} position={TooltipPosition.Top} delay={150}>
                          <button
                            type="button"
                            aria-label={i18nService.t('employeeCardInstall')}
                            onClick={(event) => {
                              event.stopPropagation();
                              handleHireEmployee(employee, employee.defaultModel);
                            }}
                            className={MARKET_CARD_ACTION_CLASS_NAME}
                          >
                            <EmployeeIcon name={EmployeeIconName.Add} className="h-3.5 w-3.5 shrink-0" />
                          </button>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                  <MarketCardDescription text={displayData.description} />
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Employee Detail Modal — portal 到 body + fixed 全屏遮罩，压暗含左侧边栏在内的整屏 */}
      {selectedEmployee && createPortal((
        <div
          className="employee-market-detail-backdrop fixed inset-0 z-[999] flex items-center justify-center"
          onClick={() => setSelectedEmployee(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
          >
            <EmployeeDetailPanel
              employee={selectedEmployee}
              onHire={(employee, selectedModel) => {
                void handleHireEmployee(employee, selectedModel);
              }}
              onUse={(employeeId) => {
                // 根据员工市场ID找到对应的agent
                const agent = allAgents.find(a => a.presetId === `market-${employeeId}` && a.enabled);
                if (agent) {
                  handleUseInstalledAgent(agent);
                  setSelectedEmployee(null);
                }
              }}
              onClose={() => setSelectedEmployee(null)}
              isHiring={isEmployeeHiring(selectedEmployee.id)}
              isAdded={isEmployeeAdded(selectedEmployee.id)}
            />
          </div>
        </div>
      ), document.body)}


    </div>
  );
};

/* ── Employee Detail Panel ─────────────────────────── */

interface EmployeeDetailPanelProps {
  employee: Employee;
  onHire: (employee: Employee, selectedModel?: string) => void;
  onUse: (employeeId: number) => void;
  onClose: () => void;
  isHiring: boolean;
  isAdded: boolean;
}

const EmployeeDetailPanel: React.FC<EmployeeDetailPanelProps> = ({ employee, onHire, onUse, onClose, isHiring, isAdded }) => {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previousFocus = document.activeElement;
    panelRef.current?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  return (
    <div
      ref={panelRef}
      className="employee-market-detail"
      role="dialog"
      aria-modal="true"
      aria-labelledby="employee-market-detail-title"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
        if (event.key !== 'Tab') return;
        const controls = panelRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), [tabindex="0"]');
        if (!controls?.length) return;
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <header className="employee-market-detail-header">
        <img
          src={employee.avatar || FALLBACK_AGENT_AVATAR_SRC}
          alt=""
          className="employee-market-detail-avatar"
          onError={(event) => {
            const fallback = new URL(FALLBACK_AGENT_AVATAR_SRC, window.location.href).href;
            if (event.currentTarget.src !== fallback) event.currentTarget.src = fallback;
          }}
          draggable={false}
        />
        <div className="employee-market-detail-identity">
          <h2 id="employee-market-detail-title" title={employee.name}>{employee.name}</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isHiring}
              aria-busy={isHiring}
              onClick={() => isAdded ? onUse(employee.id) : onHire(employee, employee.defaultModel)}
              className="employee-primary-action"
            >
              {isHiring ? (
                <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden="true" />
              ) : (
                <EmployeeIcon name={isAdded ? EmployeeIconName.Use : EmployeeIconName.Add} className="h-4 w-4 shrink-0" />
              )}
              {i18nService.t(isHiring ? 'employeeCardAdding' : isAdded ? 'employeeGoUse' : 'add')}
            </button>
          </div>
        </div>
        <button type="button" onClick={onClose} className="employee-market-detail-close" aria-label={i18nService.t('close')}>
          <XMarkIcon className="h-5 w-5" aria-hidden="true" />
        </button>
      </header>
      <section className="employee-market-detail-description">
        <h3>{i18nService.t('employeeDetailDescription')}</h3>
        <p>{employee.description}</p>
      </section>
      {employee.usageExample && (
        <>
          <div className="employee-market-detail-divider" aria-hidden="true" />
          <section className="employee-market-detail-example">
            <h3>{i18nService.t('employeeDetailExample')}</h3>
            <div className="employee-market-detail-example-body">
              <MarkdownContent content={employee.usageExample} className="employee-market-detail-markdown" />
            </div>
          </section>
        </>
      )}
      <footer className="employee-market-detail-safety">
        <img src={`${import.meta.env.BASE_URL}safe.png`} alt="" className="h-3.5 w-3.5 shrink-0" draggable={false} />
        <span>{i18nService.t('employeeDetailSafety')}</span>
      </footer>
    </div>
  );
};

export default AgentsView;
