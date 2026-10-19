import { ChevronDownIcon, FolderIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { DefaultAgentAvatarIcon, isExternalAgentImageAvatarIcon } from '@shared/agent/avatar';
import type { Platform } from '@shared/platform';
import { PlatformRegistry } from '@shared/platform';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import { FALLBACK_AGENT_AVATAR_FILENAME, handleAvatarImgError, PRESET_AVATAR_NAMES, toWebpPresetAvatar } from '../../utils/agentAvatar';
import { isDefaultQuickCommand, resolveDefaultQuickCommandPrompt } from '../../utils/agentQuickCommands';
import { matchesOpenClawModelRef, resolveOpenClawModelRef, toOpenClawModelRef } from '../../utils/openclawModelRef';
import { getCompactFolderName } from '../../utils/path';
import { getVisibleIMPlatforms } from '../../utils/regionFilter';
import Toast from '../common/Toast';
import FolderSelectorPopover from '../cowork/FolderSelectorPopover';
import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
// AgentSummary 类型现在�?Redux store 导入，不需要在这里重复定义
// �?src/renderer/store/slices/agentSlice.ts
import MarkdownContent from '../MarkdownContent';
import { getModelSelectorModels } from '../modelSelectorModels';
import WindowTitleBar from '../window/WindowTitleBar';
import AgentAvatar from './AgentAvatar';
import AgentCreateModal from './AgentCreateModal';
import AgentSettingsPanel from './AgentSettingsPanel';
import AgentSkillSelector from './AgentSkillSelector';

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

const PRIMARY_TAB_WIDTH = 112;
const PRIMARY_TAB_GAP = 2;
const PRIMARY_TAB_VISIBLE_COUNT = 4;
const PRIMARY_TAB_VIEWPORT_WIDTH =
  PRIMARY_TAB_WIDTH * PRIMARY_TAB_VISIBLE_COUNT + PRIMARY_TAB_GAP * Math.floor(PRIMARY_TAB_VISIBLE_COUNT);
const PRIMARY_CATEGORY_NAME_MAX_LENGTH = 4;
const SECONDARY_CATEGORY_NAME_MAX_LENGTH = 4;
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
}> = ({ text, children, className = '', enabled = true }) => {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);

  const showTooltip = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!enabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setPosition({
      left: rect.left + rect.width / 2,
      top: rect.top - 8,
    });
  };

  return (
    <div
      className={`relative shrink-0 ${className}`}
      onMouseEnter={showTooltip}
      onMouseLeave={() => setPosition(null)}
    >
      {children}
      {enabled && position && (
        <div
          ref={tooltipRef}
          className="pointer-events-none fixed z-[9999] flex flex-col items-center"
          style={{
            left: position.left,
            top: position.top,
            transform: 'translate(-50%, -100%)',
          }}
        >
          <div className="rounded-lg bg-[#1E1F26] px-3 py-1.5 text-[13px] font-medium leading-[18px] text-white shadow-[0px_4px_12px_0px_rgba(0,0,0,0.25)] whitespace-nowrap">
            {text}
          </div>
          {/* 小三角箭头 */}
          <div className="h-0 w-0 border-l-[5px] border-r-[5px] border-t-[5px] border-l-transparent border-r-transparent border-t-[#1E1F26]" />
        </div>
      )}
    </div>
  );
};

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
      className="w-16 h-16 rounded-full relative overflow-hidden bg-surface p-[2px] transition-all flex-shrink-0"
      style={{ boxShadow: '0px 4px 10px 0px rgba(0, 0, 0, 0.1)' }}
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
  const [successModal, setSuccessModal] = useState<{ show: boolean; employeeName: string; agentId: string; prefillPrompt?: string }>({
    show: false,
    employeeName: '',
    agentId: '',
  });
  const [primaryCategoriesLoaded, setPrimaryCategoriesLoaded] = useState(false);
  const orderedPrimaryCategories = useMemo(
    () => orderPrimaryCategoriesForTabs(primaryCategories),
    [primaryCategories],
  );
  const primaryTabCount = primaryCategories.length + 1;
  const shouldShowPrimaryTabArrows = primaryTabCount > PRIMARY_TAB_VISIBLE_COUNT;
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
  const [errorModal, setErrorModal] = useState<{ show: boolean; message: string }>({
    show: false,
    message: '',
  });

  // ==================== 函数定义�?====================

  useEffect(() => {
    if (!forceMarketOpenRequestId) return;
    hasAppliedInitialPrimaryTabRef.current = true;
    const firstCategory = orderedPrimaryCategories[0];
    setActiveTab(
      firstCategory
        ? getPrimaryTabKey(firstCategory.id)
        : 'myAgents',
    );
    setSelectedCategoryId(null);
    setSearchKeyword('');
  }, [forceMarketOpenRequestId, orderedPrimaryCategories, primaryCategories]);

  // 加载员工市场数据
  const updatePrimaryTabScrollButtons = useCallback(() => {
    const container = primaryTabsRef.current;
    if (!container || !shouldShowPrimaryTabArrows) {
      setCanScrollPrimaryTabsLeft(false);
      setCanScrollPrimaryTabsRight(false);
      return;
    }

    const tolerance = 1;
    setCanScrollPrimaryTabsLeft(container.scrollLeft > tolerance);
    setCanScrollPrimaryTabsRight(
      container.scrollLeft + container.clientWidth < container.scrollWidth - tolerance,
    );
  }, [shouldShowPrimaryTabArrows]);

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
    container.addEventListener('scroll', updatePrimaryTabScrollButtons, { passive: true });
    window.addEventListener('resize', handleResize);
    updatePrimaryTabScrollButtons();

    return () => {
      container.removeEventListener('scroll', updatePrimaryTabScrollButtons);
      window.removeEventListener('resize', handleResize);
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
        const firstCategory = data[0];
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

  const handleUseEmployee = async (agentId: string) => {
    console.log('[AgentsView] handleUseEmployee 开�? agentId:', agentId);
    const prefillPrompt = successModal.agentId === agentId ? successModal.prefillPrompt : undefined;
    setSuccessModal({ show: false, employeeName: '', agentId: '' });
    setActiveTab('myAgents');

    // 不在这里标记为已使用，而是在发送第一条消息时标记
    // 这样"�?标签会保留到真正使用（发送消息）时才消失

    // 切换到该员工
    console.log('[AgentsView] 调用 handleSwitchAgent...');
    handleSwitchAgent(agentId, prefillPrompt ? { prefillPrompt } : undefined);
    console.log('[AgentsView] handleUseEmployee 完成');
  };

  // @ts-ignore - used in MarketTab
  const showErrorModal = (message: string) => {
    setErrorModal({ show: true, message });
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

      await agentService.updateAgent(localAgent.id, {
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

      // TODO: 显示成功提示

    } catch (error) {
      console.error('[AgentsView] 更新员工出错:', error);
      showErrorModal('更新失败，请检查网络后重试');
    } finally {
      setShowUpdateConfirm(null);
    }
  };

  // 处理批量更新
  const handleBatchUpdate = async () => {
    const updatableIds = getUpdatableEmployeeIds();
    console.log('[AgentsView] 开始批量更新员�?', updatableIds);

    try {
      // 1. 重新获取员工市场列表，获取最新的员工数据
      const latestEmployees = await refreshMarketCascade();

      let successCount = 0;
      let failCount = 0;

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
          await agentService.updateAgent(localAgent.id, {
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

          successCount++;
          console.log('[AgentsView] 员工更新成功:', latestEmployee.name);

        } catch (error) {
          console.error('[AgentsView] 更新员工失败:', employeeId, error);
          failCount++;
        }
      }

      console.log('[AgentsView] 批量更新完成，成�?', successCount, '失败:', failCount);

      // 3. 清空 WebSocket 推送的可更新列表（updateTime 对比会自动判断）
      setUpdatableEmployeeIds(new Set());
      websocketService.clearPendingEmployeeUpdateIds(updatableIds);

      // 4. 重新加载员工列表
      await agentService.loadAgents();

      // TODO: 显示成功提示（显示成功和失败的数量）

    } catch (error) {
      console.error('[AgentsView] 批量更新出错:', error);
      showErrorModal('批量更新失败，请检查网络后重试');
    } finally {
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
  const handleHireSuccess = useCallback((employeeName: string, agentId: string, prefillPrompt: string | undefined, employeeId: number) => {
    setUpdatableEmployeeIds(prev => {
      const next = new Set(prev);
      next.delete(employeeId);
      return next;
    });
    websocketService.clearPendingEmployeeUpdateIds([employeeId]);
    setSuccessModal({ show: true, employeeName, agentId, prefillPrompt });
    agentService.loadAgents();
  }, []);

  return (
    <div
      data-skin-management-page="true"
      className="relative z-10 flex-1 flex flex-col bg-background h-full"
    >
      {/* 白色内容区域 - 添加圆角，支持暗色模�?*/}
      <div className="flex-1 flex flex-col bg-background min-h-0 overflow-hidden">
        {/* Header - 添加背景色确保与内容区一�?*/}
        <div className="draggable flex h-16 items-center justify-between px-4 shrink-0 bg-background">
          <div className="flex items-center space-x-3 h-8">
            {isSidebarCollapsed && !isWindows && (
              <div className="non-draggable pl-[68px] flex items-center gap-1 translate-y-[-8px]">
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
            <div className="flex items-baseline gap-2">
              <div className="relative flex items-baseline">
                <img
                  src={`${import.meta.env.BASE_URL}employee-top.png`}
                  alt={i18nService.t('digitalEmployeeTitle')}
                  className="h-3.5 w-3.5 mr-0.5 relative -left-0.5"
                  draggable={false}
                />
                <h1 className="text-[16px] font-semibold leading-[22px] text-foreground">{i18nService.t('digitalEmployeeTitle')}</h1>
              </div>
              <span className="text-[14px] font-normal leading-[22px] text-secondary ml-1">{i18nService.t('digitalEmployeeSubtitle')}</span>
            </div>
          </div>
          <div className="non-draggable flex items-center gap-3 ml-auto">
            {/* 创建/添加数字员工按钮 */}
            {activeTab === 'myAgents' ? (
              <button
                type="button"
                onClick={() => setIsCreateOpen(true)}
                className="px-[10px] py-[7px] text-[14px] font-normal leading-[22px] text-white bg-primary hover:bg-primary-hover rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                </svg>
                {i18nService.t('createDigitalEmployee')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setIsCreateOpen(true)}
                className="px-[10px] py-[7px] text-[14px] font-normal leading-[22px] text-white bg-primary hover:bg-primary-hover rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                </svg>
                {i18nService.t('createDigitalEmployee')}
              </button>
            )}
            {isMac && <WindowTitleBar inline />}
          </div>
        </div>

        {/* Tabs - 根据activeTab决定是否显示底部边框 */}
        <div className={`flex items-center justify-between gap-4 px-4 -mt-1 pb-3 shrink-0 ${
          activeTab === 'myAgents' ? 'border-b border-border' : ''
        }`}>
          <div
            className="flex items-center rounded-lg bg-surface-raised min-w-0"
            style={{
              padding: '3px',
              gap: '4px',
              height: '38px',
              maxWidth: shouldShowPrimaryTabArrows ? '820px' : 'fit-content',
            }}
          >
            {shouldShowPrimaryTabArrows && canScrollPrimaryTabsLeft && (
              <button
                type="button"
                onClick={() => scrollPrimaryTabs('left')}
                className="shrink-0 flex flex-row items-center justify-center bg-surface hover:bg-surface-raised transition-colors"
                style={{
                  width: '20px',
                  height: '24px',
                  borderRadius: '6px',
                  opacity: 1,
                  padding: '5px 4px',
                  gap: '4px',
                }}
                aria-label="向左滚动一级分类"
              >
                <svg
                  style={{
                    width: '10px',
                    height: '10px',
                    transform: 'rotate(90deg)',
                    opacity: 1,
                    color: 'var(--lobster-text-muted)',
                  }}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2.5}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                </svg>
              </button>
            )}
            <div
              ref={primaryTabsRef}
              className="flex items-center overflow-x-auto employee-primary-tabs"
              style={{
                gap: `${PRIMARY_TAB_GAP}px`,
                height: '32px',
                maxWidth: shouldShowPrimaryTabArrows ? `${PRIMARY_TAB_VIEWPORT_WIDTH}px` : 'none',
                scrollbarWidth: 'none',
                msOverflowStyle: 'none'
              }}
            >
              <style>{`
                .employee-primary-tabs::-webkit-scrollbar {
                  display: none;
                }
              `}</style>
              {orderedPrimaryCategories.map((category) => {
                const tabKey = getPrimaryTabKey(category.id);
                const displayName = formatPrimaryCategoryName(category.categoryName);
                return (
                  <CategoryNameTooltip
                    key={category.id}
                    text={category.categoryName}
                    className="order-0"
                    enabled={displayName !== category.categoryName}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab(tabKey);
                        setSearchKeyword('');
                      }}
                      className={`flex items-center justify-center text-[14px] leading-[22px] rounded-md transition-colors shrink-0 whitespace-nowrap overflow-hidden text-ellipsis ${
                        activeTab === tabKey
                          ? 'bg-surface dark:bg-surface-raised text-foreground dark:text-white font-semibold'
                          : 'bg-transparent text-secondary font-normal hover:text-primary-hover'
                      }`}
                      style={{ height: '32px', padding: '5px 10px' }}
                    >
                      {displayName}
                    </button>
                  </CategoryNameTooltip>
                );
              })}
              <CategoryNameTooltip text={i18nService.t('myAgentsTab')} className="order-2" enabled={false}>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('myAgents');
                    setSearchKeyword(''); // 切换到我的员工时清空搜索
                  }}
                  className={`flex items-center justify-center text-[14px] leading-[22px] rounded-md transition-colors shrink-0 whitespace-nowrap overflow-hidden text-ellipsis ${
                    activeTab === 'myAgents'
                      ? 'bg-surface dark:bg-surface-raised text-foreground dark:text-white font-semibold'
                      : 'bg-transparent text-secondary font-normal hover:text-primary-hover'
                  }`}
                  style={{ height: '32px', padding: '5px 10px' }}
                >
                  {i18nService.t('myAgentsTab')}
                </button>
              </CategoryNameTooltip>
            </div>
            {shouldShowPrimaryTabArrows && canScrollPrimaryTabsRight && (
              <button
                type="button"
                onClick={() => scrollPrimaryTabs('right')}
                className="shrink-0 flex flex-row items-center justify-center bg-surface hover:bg-surface-raised transition-colors"
                style={{
                  width: '20px',
                  height: '24px',
                  borderRadius: '6px',
                  opacity: 1,
                  padding: '5px 4px',
                  gap: '4px',
                }}
                aria-label="向右滚动一级分类"
              >
                <svg
                  style={{
                    width: '10px',
                    height: '10px',
                    transform: 'rotate(-90deg)',
                    opacity: 1,
                    color: 'var(--lobster-text-muted)',
                  }}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2.5}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                </svg>
              </button>
            )}
          </div>

        <div className="flex items-center gap-3 flex-1 justify-end">
          {/* 更新全部按钮 - 只在员工市场且有可更新员工时显示，在搜索框左�?*/}
          {isEmployeeListTab(activeTab) && updatableCount > 0 && (
            <button
              type="button"
              onClick={() => {
                // 显示批量更新确认对话�?
                setBatchUpdateConfirm({ show: true, count: updatableCount });
              }}
              className="relative flex items-center justify-center gap-1 hover:bg-primary/10 transition-colors"
              style={{
                minWidth: '112px',
                height: '36px',
                borderRadius: '18px',
                padding: '0 16px'
              }}
            >
              <span
                style={{
                  fontFamily: 'PingFang SC, PingFang SC',
                  fontWeight: 400,
                  fontSize: '14px',
                  color: 'var(--lobster-primary-hover)',
                  lineHeight: '20px',
                  whiteSpace: 'nowrap'
                }}
              >
                更新全部
              </span>
              <span
                className="flex items-center justify-center text-white"
                style={{
                  width: '16px',
                  height: '16px',
                  background: '#F00E0E',
                  borderRadius: '8px',
                  fontFamily: 'PingFang SC, PingFang SC',
                  fontWeight: 400,
                  fontSize: '12px',
                  lineHeight: '16px'
                }}
              >
                {updatableCount}
              </span>
            </button>
          )}

          {/* 搜索�?- 只在员工市场显示 */}
          {isEmployeeListTab(activeTab) && (
            <div className="relative w-[240px]">
              <svg
                className="absolute left-3 top-1/2 -translate-y-1/2 h-[18px] w-[18px] text-muted pointer-events-none"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <input
                type="text"
                placeholder="搜索数字员工"
                value={searchKeyword}
                onChange={(e) => setSearchKeyword(e.target.value)}
                onKeyDown={(e) => {
                  // 回车立即重新查询：绕过 300ms 防抖，清空关键词时则恢复当前分类默认列表
                  if (e.key === 'Enter') {
                    loadEmployeesBySearchRef.current(searchKeyword);
                  }
                }}
                className={`w-full h-9 pl-10 pr-10 text-sm bg-[rgba(5,19,62,0.06)] dark:bg-surface-raised text-foreground placeholder:text-muted rounded-[18px] border focus:outline-none focus:ring-0 transition-colors ${
                  searchKeyword ? 'border-transparent' : 'border-transparent focus:border-primary'
                }`}
              />
              {/* 清空按钮 */}
              {searchKeyword && (
                <button
                  type="button"
                  onClick={() => setSearchKeyword('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-[#AAAAAA] flex items-center justify-center hover:bg-[#999999] transition-colors"
                  aria-label="清空搜索"
                >
                  <svg
                    className="w-2.5 h-2.5 text-white"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={3}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

        {/* Content */}
        <div className="flex-1 overflow-hidden min-h-0">
          {activeTab === 'pending' ? (
            <div className="h-full" />
          ) : activeTab === 'myAgents' ? (
            <div className="h-full">
              <MyAgentsTab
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
                  <div className="relative px-4 shrink-0 flex items-center gap-2" style={{ height: 38 }}>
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
                  onUpdateEmployee={handleUpdateEmployee}
                  showUpdateConfirm={showUpdateConfirm}
                  onShowUpdateConfirm={setShowUpdateConfirm}
                  onHireSuccess={handleHireSuccess}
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

      {/* Success Modal */}
      {successModal.show && (
        <div className="absolute inset-0 flex items-center justify-center z-50" style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)' }}>
          <div className="bg-surface rounded-2xl p-8 w-[400px] mx-4 shadow-xl relative">
            {/* Close Button */}
            <button
              type="button"
              onClick={() => setSuccessModal({ show: false, employeeName: '', agentId: '' })}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-muted hover:bg-surface-raised transition-colors"
              aria-label="关闭"
            >
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>

            <div className="flex flex-col items-center text-center pt-2">
              {/* Green Check Circle - 48px */}
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center mb-6"
                style={{ background: '#06BC64' }}
              >
                <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </div>

              <h3 className="text-[18px] font-semibold mb-3" style={{ color: 'var(--lobster-foreground)' }}>
                添加成功
              </h3>
              <p className="text-[14px] leading-[22px] mb-8" style={{ color: 'var(--lobster-text-secondary)' }}>
                数字员工 <span style={{ fontWeight: 600, color: 'var(--lobster-foreground)' }}>{successModal.employeeName}</span> 已添加，快去使用吧！
              </p>

              {/* Go Use Button - 122px width, 36px height */}
              <button
                type="button"
                onClick={() => handleUseEmployee(successModal.agentId)}
                className="text-[14px] font-medium text-white bg-primary hover:bg-primary-hover rounded-lg transition-colors mb-2"
                style={{
                  width: '122px',
                  height: '36px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                去使用
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Error Modal */}
      {errorModal.show && (
        <div className="absolute inset-0 flex items-center justify-center z-50" style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)' }}>
          <div className="bg-surface rounded-2xl p-8 w-[400px] mx-4 shadow-xl relative">
            {/* Close Button */}
            <button
              type="button"
              onClick={() => setErrorModal({ show: false, message: '' })}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-muted hover:bg-surface-raised transition-colors"
              aria-label="关闭"
            >
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>

            <div className="flex flex-col items-center text-center pt-2">
              {/* Red X Circle - 48px */}
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center mb-6"
                style={{ background: '#F00E0E' }}
              >
                <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </div>

              <h3 className="text-[18px] font-semibold mb-3" style={{ color: 'var(--lobster-foreground)' }}>
                添加失败
              </h3>
              <p className="text-[14px] leading-[22px] mb-8" style={{ color: 'var(--lobster-text-secondary)' }}>
                {errorModal.message}
              </p>

              {/* Close Button - 122px width, 36px height */}
              <button
                type="button"
                onClick={() => setErrorModal({ show: false, message: '' })}
                className="text-[14px] font-medium text-white bg-primary hover:bg-primary-hover rounded-lg transition-colors mb-2"
                style={{
                  width: '122px',
                  height: '36px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                知道了
              </button>
            </div>
          </div>
        </div>
      )}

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
  agents: any[];
  selectedAgentId: string | null;
  onSelectedAgentIdChange: (id: string | null) => void;
  onOpenSettings: (id: string) => void;
  onCreateNew: () => void;
  onSwitchAgent: (id: string, options?: AgentSwitchOptions) => void;
}

const MyAgentsTab: React.FC<MyAgentsTabProps> = ({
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
  const isDark = document.documentElement.classList.contains('dark');

  return (
    <div className="flex h-full bg-background">
      {/* 左侧员工列表 - 1/4 宽度 */}
      <div className="w-1/4 border-r border-border overflow-y-auto bg-background">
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
          <div className="p-4">
            <div className="text-sm text-secondary mb-3 px-3">
              数字员工 <span style={{ color: 'var(--lobster-primary-hover)', fontWeight: 600 }}>{agents.length}</span> 个
            </div>
            <div className="space-y-2">
              {sortedAgents.map((agent) => (
                <div
                  key={agent.id}
                  className={`flex items-center justify-between h-[38px] px-3 rounded-lg cursor-pointer transition-all relative ${
                    agent.sidebarReadAt === null && agent.agentsViewReadAt === null ? 'em-new-dot' : ''
                  }`}
                  style={{
                    backgroundColor: agent.id === selectedAgentId
                      ? (isDark ? 'rgba(141, 141, 141, 0.1)' : 'rgba(5, 19, 62, 0.06)')
                      : 'transparent'
                  }}
                  onMouseEnter={(e) => {
                    if (agent.id !== selectedAgentId) {
                      e.currentTarget.style.backgroundColor = 'rgba(5, 19, 62, 0.04)';
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (agent.id !== selectedAgentId) {
                      e.currentTarget.style.backgroundColor = 'transparent';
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
                    <div
                      className="text-[14px] font-normal truncate"
                      style={{
                        color: agent.id === selectedAgentId ? 'var(--lobster-foreground)' : 'var(--lobster-text-secondary)'
                      }}
                    >
                      {agent.name}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 右侧员工详情 - 3/4 宽度 */}
      <div className="flex-1 overflow-hidden bg-background">
        {selectedAgent ? (
          <AgentDetailPanel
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
  agent: any;
  onOpenSettings: (id: string) => void;
  onSwitchAgent: (id: string, options?: AgentSwitchOptions) => void;
}

const AgentDetailPanel: React.FC<AgentDetailPanelProps> = ({ agent, onSwitchAgent }) => {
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
    () => PRESET_AVATAR_NAMES.map(name => `${import.meta.env.BASE_URL}${name}.webp`),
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
    const success = await agentService.deleteAgent(agent.id);
    if (success) {
      setShowDeleteConfirm(false);
      // 删除成功后会自动刷新列表
    }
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
    <div className="flex flex-col h-full">
      <div className="px-6 pt-3 shrink-0">
        {/* 最上方：员工信息卡片（只读�?*/}
        <div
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
                className="absolute left-0 rounded-2xl shadow-lg z-50 bg-surface border border-border"
                style={{
                  minWidth: '420px',
                  top: 'calc(100% + 4px)',
                  padding: '32px'
                }}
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
                    className="w-16 h-16 rounded-full bg-surface-raised flex items-center justify-center transition-all flex-shrink-0"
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
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path d="M12 5V19M5 12H19" stroke="#6B6B6B" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0">
            <h2 className="text-[16px] font-semibold text-foreground mb-1">{agent.name}</h2>
            <p className="text-[12px] leading-[20px] text-secondary line-clamp-2">{agent.description || '暂无描述'}</p>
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
        <div className="flex items-center gap-3 flex-shrink-0">
          <button
            type="button"
            onClick={() => setShowDeleteConfirm(true)}
            className="flex items-center justify-center w-[36px] h-[36px] rounded-lg cursor-pointer transition-colors bg-transparent"
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--lobster-primary)';
              const svg = e.currentTarget.querySelector('svg');
              if (svg) {
                const path = svg.querySelector('path');
                if (path) path.setAttribute('fill', '#FFFFFF');
              }
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = '';
              const svg = e.currentTarget.querySelector('svg');
              if (svg) {
                const path = svg.querySelector('path');
                if (path) path.setAttribute('fill', '#8B8FA4');
              }
            }}
            title="删除"
          >
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" width="12.83" height="14" viewBox="0 0 12.8330078125 14">
              <path d="M9.333333,1.75L12.249999,1.75C12.6,1.7499998,12.833334,1.9833331,12.833334,2.3333333C12.833334,2.6833334,12.599999,2.9166665,12.25,2.9166665L11.666666,2.9166665L11.666666,12.541666C11.666666,13.358334,11.025,14,10.208333,14L2.6249998,14C1.8083332,14,1.1666665,13.358334,1.1666665,12.541667L1.1666665,2.9166667L0.58333325,2.9166667C0.2333333,2.9166667,0,2.6833334,0,2.3333335C0,1.9833333,0.2333333,1.75,0.58333325,1.75L3.4999995,1.75L3.4999995,1.4583333C3.4999995,0.64166665,4.1416664,0,4.9583335,0L7.8749995,0C8.6916666,0,9.3333321,0.64166665,9.333333,1.4583334L9.333333,1.75ZM4.9583335,1.1666666C4.7833328,1.1666666,4.666666,1.2833333,4.666666,1.4583333L4.666666,1.75L8.166666,1.75L8.166666,1.4583333C8.166666,1.2833333,8.0499992,1.1666666,7.8749995,1.1666666L4.9583335,1.1666666ZM10.208332,12.833334C10.383332,12.833334,10.499998,12.716667,10.499998,12.541667L10.499998,2.9166665L2.3333325,2.9166665L2.3333325,12.541667C2.3333325,12.716667,2.4499991,12.833334,2.6249993,12.833334L10.208332,12.833334ZM8.1660156,10.85013L8.1660156,6.1834641C8.1660156,5.8917966,8.3410149,5.7167969,8.6326809,5.7167969C8.9243488,5.7167969,9.0993481,5.95013,9.0993481,6.1834636L9.0993481,10.85013C9.0993481,11.141796,8.9243479,11.316796,8.6326809,11.316796C8.3410149,11.316796,8.1660156,11.083464,8.1660156,10.85013ZM3.7910156,6.1834641C3.7910156,5.8917971,4.0243487,5.7167974,4.2576823,5.7167974C4.4910159,5.7167969,4.6660156,5.8917966,4.6660156,6.1834636L4.6660156,10.85013C4.6660156,11.083464,4.5493488,11.316796,4.2576823,11.316796C3.9660153,11.316796,3.7910156,11.083464,3.7910156,10.85013L3.7910156,6.1834641ZM5.9493489,6.1834641C5.9493489,5.8917971,6.182682,5.7167974,6.4160156,5.7167974C6.6493483,5.7167969,6.8826818,5.8917966,6.8826818,6.1834636L6.8826818,10.85013C6.8826818,11.141796,6.7076826,11.316796,6.4160156,11.316796C6.1243486,11.316796,5.9493489,11.083464,5.9493489,10.85013L5.9493489,6.1834641Z" fillRule="evenodd" fill="#8B8FA4" fillOpacity="1"/>
            </svg>
          </button>
          <button
            type="button"
            onClick={() => onSwitchAgent(agent.id, defaultPrefillPrompt ? { prefillPrompt: defaultPrefillPrompt } : undefined)}
            className="flex items-center px-3 text-[14px] rounded-lg transition-colors bg-primary text-white hover:bg-primary-hover"
            style={{
              height: '36px',
              fontWeight: 500,
              gap: '4px'
            }}
          >
            去使用
          </button>
        </div>
      </div>
      </div>

      {/* 删除确认弹框 */}
      {showDeleteConfirm && createPortal(
        <div className="fixed inset-0 flex items-center justify-center z-[999]" style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)' }}>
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
                  确定删除数字员工【{agent.name}】吗？
                </h3>
                <p
                  className="text-[14px] leading-[22px] whitespace-nowrap"
                  style={{ color: 'var(--lobster-text-secondary)' }}
                >
                  删除后将清空历史对话记录，确认后从列表移除该员工。
                </p>
              </div>
            </div>

            {/* 按钮 */}
            <div className="flex justify-end mt-6" style={{ gap: '10px' }}>
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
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
                onClick={handleDelete}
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
        </div>,
        document.body
      )}

      {/* Tab 切换和内�?- 可滚动区�?*/}
      <div className="flex-1 overflow-y-auto overflow-x-hidden min-h-0 px-5" style={{ paddingTop: '4px' }}>
        {/* Tab 切换 */}
        <div className="border-b border-border mb-4 relative">
          <div className="flex items-center gap-4 max-sm:gap-2">
            <button
            type="button"
            onClick={() => setActiveTab('basic')}
            className={`pb-3 flex-1 whitespace-nowrap text-[14px] leading-[24px] transition-colors relative ${
              activeTab === 'basic' ? 'font-semibold text-foreground dark:text-white' : 'font-normal text-secondary hover:text-foreground'
            }`}
          >
            基础信息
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
            技能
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
            设定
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
            IM机器人
            {activeTab === 'im' && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--lobster-tab-indicator)]" style={{ bottom: '-1px' }} />
            )}
          </button>
        </div>
        </div>

        {/* Tab 内容 */}
        {activeTab === 'basic' && (
        <>
          <div className="flex flex-col space-y-3">
          {/* 名称 */}
          <div>
            <label className="block text-[14px] font-medium text-foreground mb-2.5">
              名称<span className="text-red-500 ml-0.5">*</span>
            </label>
            <div className="relative">
              <input
                type="text"
                value={editedName}
                onChange={(e) => setEditedName(e.target.value)}
                data-agent-form-field="true"
                className="w-full px-4 py-2 pr-16 h-10 text-[14px] rounded-lg focus:outline-none focus:ring-2 focus:ring-primary placeholder-muted bg-surface border border-border text-foreground"
                placeholder="请输入数字员工名称"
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
              描述<span className="text-red-500 ml-0.5">*</span>
            </label>
            <div className="relative">
              <textarea
                value={editedDescription}
                onChange={(e) => setEditedDescription(e.target.value)}
                rows={2}
                data-agent-form-field="true"
                className="w-full px-4 py-2 pb-8 pr-16 text-[14px] rounded-lg focus:outline-none focus:ring-2 focus:ring-primary resize-none placeholder-muted bg-surface border border-border text-foreground"
                placeholder="请输入数字员工描述"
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
            <label className="block text-[14px] font-medium text-foreground mb-2.5">默认模型</label>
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
        <div className="flex flex-col my-employee-skill-picker" style={{ height: '100%', maxHeight: '100%' }}>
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
          <div className="space-y-3">
          {/* 系统提示词和员工身份�?Tab 切换 */}
          <div
            className="flex items-center rounded-lg w-fit bg-surface-raised"
            style={{
              padding: '3px',
              gap: '4px',
              height: '38px'
            }}
          >
            <button
              type="button"
              onClick={() => setSettingsSubTab('systemPrompt')}
              className={`flex items-center justify-center px-5 text-[14px] leading-[22px] rounded-md transition-colors ${
                settingsSubTab === 'systemPrompt'
                  ? 'bg-surface dark:bg-surface-raised text-foreground dark:text-white font-semibold'
                  : 'bg-transparent text-secondary font-normal'
              }`}
              style={{ height: '32px' }}
            >
              系统提示词
            </button>
            <button
              type="button"
              onClick={() => setSettingsSubTab('identity')}
              className={`flex items-center justify-center px-5 text-[14px] leading-[22px] rounded-md transition-colors ${
                settingsSubTab === 'identity'
                  ? 'bg-surface dark:bg-surface-raised text-foreground dark:text-white font-semibold'
                  : 'bg-transparent text-secondary font-normal'
              }`}
              style={{ height: '32px' }}
            >
              员工身份
            </button>
          </div>

          {/* 说明文字 */}
          <p className="text-[13px] leading-[20px]" style={{ color: isDarkMode() ? '#8B8FA4' : '#6B6B6B' }}>
            {settingsSubTab === 'systemPrompt'
              ? '员工的性格、语气和行为准则，会强制数字员工遵循此设定（SOUL.md）'
              : '身份描述（IDENTITY.md）'
            }
          </p>

          {/* 输入�?*/}
          <div className="relative">
            {settingsSubTab === 'systemPrompt' ? (
              <>
                <textarea
                  value={editedSystemPrompt}
                  onChange={(e) => setEditedSystemPrompt(e.target.value)}
                  data-agent-form-field="true"
                  className="w-full px-4 py-3 pb-10 text-[14px] rounded-lg focus:outline-none focus:ring-2 focus:ring-primary resize-none bg-surface border border-border text-foreground"
                  placeholder="请输入系统提示词"
                  maxLength={10000}
                  style={{ height: '305px' }}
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
                  placeholder="请输入员工身份描述"
                  style={{ height: '305px' }}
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
        <div>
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
                    <div key={platform} className="rounded-lg border border-border overflow-hidden bg-surface">
                      <div className="flex items-center gap-3 px-4 py-2.5" style={{ backgroundColor: 'rgba(0,0,0,0.03)' }}>
                        <div className="flex h-8 w-8 items-center justify-center">
                          <img src={logo} alt={i18nService.t(platform)} className="w-full h-full object-contain rounded" />
                        </div>
                        <span className="text-sm font-semibold text-foreground">{i18nService.t(platform)}</span>
                      </div>
                      {enabledInstances.map((inst, idx) => {
                        const bindingKey = `${platform}:${inst.instanceId}`;
                        const bound = boundPlatforms.has(bindingKey);
                        return (
                          <div
                            key={inst.instanceId}
                            className={idx < enabledInstances.length - 1 ? 'border-b border-border' : ''}
                          >
                            <div
                              className="flex items-center justify-between px-4 py-2 pl-14 cursor-pointer transition-colors"
                              onClick={() => handleToggleIMBinding(bindingKey)}
                              onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'rgba(36,75,255,0.04)'; }}
                              onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = ''; }}
                            >
                              <div className="flex items-center gap-2">
                                <span className="w-1.5 h-1.5 rounded-full bg-green-500 flex-shrink-0" />
                                <span className="text-sm text-foreground">{inst.instanceName}</span>
                              </div>
                              {renderIMToggle(bound)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                }

                // 单实例渠道：裸 platform key，单行 toggle
                const bound = boundPlatforms.has(platform);
                return (
                  <div
                    key={platform}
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

      {/* 底部操作按钮 - 固定层，不随内容滚动 */}
      {(activeTab === 'basic' || activeTab === 'settings') && (
        <div className="flex justify-end border-t border-border bg-background" style={{ gap: '10px', padding: '12px 24px' }}>
          <button
            type="button"
            onClick={handleCancel}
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
            onClick={handleSave}
            disabled={!editedName.trim() || !editedDescription.trim()}
            className="flex items-center justify-center px-5 text-[14px] font-normal text-white rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            style={{
              height: '36px',
              backgroundColor: 'var(--lobster-primary)'
            }}
            onMouseEnter={(e) => {
              if (!e.currentTarget.disabled) {
                e.currentTarget.style.backgroundColor = 'var(--lobster-primary-hover)';
              }
            }}
            onMouseLeave={(e) => {
              if (!e.currentTarget.disabled) {
                e.currentTarget.style.backgroundColor = 'var(--lobster-primary)';
              }
            }}
          >
            保存
          </button>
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

/* ── 员工市场卡片描述：1 行垂直居中，2 行顶部对齐 ── */
const MarketCardDescription: React.FC<{ text: string }> = ({ text }) => {
  const innerRef = useRef<HTMLDivElement>(null);
  const [isMultiline, setIsMultiline] = useState(false);

  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    // 行高固定 20px、上限截断两行：1 行 → clientHeight 20，2 行 → 40；>25 判定多行。
    // 单行时垂直居中填满头部下方的剩余空间，两行时顶部对齐。
    setIsMultiline(el.clientHeight > 25);
  }, [text]);

  return (
    <div className={`flex min-h-0 flex-1 flex-col ${isMultiline ? 'justify-start' : 'justify-center'}`}>
      <div
        ref={innerRef}
        className="text-[12px] leading-[20px] text-secondary overflow-hidden"
        style={{
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          maxHeight: '48px',
        }}
      >
        {text}
      </div>
    </div>
  );
};

/* ── Market Tab ─────────────────────────── */

interface MarketTabProps {
  employees: Employee[];
  categories: EmployeeCategory[];
  selectedCategoryId: number | null;
  isLoading: boolean;
  loadError: string | null;
  onHireSuccess?: (employeeName: string, agentId: string, prefillPrompt: string | undefined, employeeId: number) => void;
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
  const [underlineStyle, setUnderlineStyle] = useState<{ left: number; width: number }>({ left: 0, width: 0 });
  const [isDraggingCategories, setIsDraggingCategories] = useState(false);
  const categoryScrollRef = useRef<HTMLDivElement | null>(null);
  const categoryRefs = useRef<{ [key: number]: HTMLButtonElement | null }>({});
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

  // 更新下划线位置
  useLayoutEffect(() => {
    // 同步计算下划线位置，避免 useEffect + rAF 造成数据挂载后再闪烁一次高亮
    if (selectedCategoryId !== null && categoryRefs.current[selectedCategoryId]) {
        const button = categoryRefs.current[selectedCategoryId];
        if (button) {
          const parent = button.parentElement;
          if (parent) {
            // 获取文字的实际宽度（不包�?padding�?
            const textWidth = button.scrollWidth - parseFloat(getComputedStyle(button).paddingLeft) - parseFloat(getComputedStyle(button).paddingRight);
            const paddingLeft = parseFloat(getComputedStyle(button).paddingLeft);
            const scrollContainer = categoryScrollRef.current;
            const buttonRect = button.getBoundingClientRect();
            const containerRect = scrollContainer?.getBoundingClientRect();

            setUnderlineStyle({
              left: containerRect
                ? buttonRect.left - containerRect.left + (scrollContainer?.scrollLeft ?? 0) + paddingLeft
                : button.offsetLeft + paddingLeft,
              width: textWidth,
            });
          }
        }
      }
  }, [selectedCategoryId, categories]);

  if (categories.length === 0) {
    return null;
  }

  return (
    <div className="relative px-4 shrink-0">
      <div className="pointer-events-none absolute bottom-0 left-4 right-4 h-[1px] bg-border" />
      <div
        ref={categoryScrollRef}
        className={`relative flex items-center gap-1 overflow-x-auto category-scroll select-none ${
          isDraggingCategories ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        onMouseDown={handleCategoryMouseDown}
        onMouseLeave={stopCategoryDrag}
        onMouseMove={handleCategoryMouseMove}
        onMouseUp={stopCategoryDrag}
        style={{
          scrollbarWidth: 'none',
          msOverflowStyle: 'none',
        }}
      >
        <style>{`
          .category-scroll::-webkit-scrollbar {
            display: none;
          }
        `}</style>
        {categories.map((category) => {
          const displayName = formatSecondaryCategoryName(category.categoryName);
          return (
            <CategoryNameTooltip
              key={category.id}
              text={category.categoryName}
              enabled={displayName !== category.categoryName}
            >
              <button
                ref={(el) => (categoryRefs.current[category.id] = el)}
                type="button"
                onClick={(event) => handleCategoryClick(event, category.id)}
                className={`relative px-3 pb-2 pt-1 text-[14px] leading-6 whitespace-nowrap transition-colors shrink-0 ${
                  selectedCategoryId === category.id
                    ? 'text-foreground dark:text-white'
                    : 'text-secondary hover:text-primary-hover'
                }`}
                style={{
                  fontWeight: selectedCategoryId === category.id ? 600 : 400
                }}
              >
                {displayName}
              </button>
            </CategoryNameTooltip>
          );
        })}

        {/* 蓝色下划�?*/}
        <div
          className="absolute bottom-0 h-[2px] bg-[var(--lobster-tab-indicator)] transition-all duration-200 ease-out z-10"
          style={{
            left: `${underlineStyle.left}px`,
            width: `${underlineStyle.width}px`,
          }}
        />
      </div>
    </div>
  );
}, (prevProps, nextProps) => {
  // 自定义比较：只有真正需要变化时才重新渲�?
  // 1. selectedCategoryId 变化时需要重渲染（更新选中状态和下划线）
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
  onSwitchAgent,
  allAgents,
  updatableEmployeeIds,
  onShowUpdateConfirm
}) => {
  const [selectedEmployee, setSelectedEmployee] = useState<Employee | null>(null);
  const [hiringEmployeeIds, setHiringEmployeeIds] = useState<Set<number>>(new Set());
  const [errorModal, setErrorModal] = useState<{ show: boolean; message: string }>({
    show: false,
    message: '',
  });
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
          onHireSuccess(employee.name, newAgent.id, resolveDefaultQuickCommandPrompt(newAgent.quickCommands), employee.id);
        }
      } else {
        console.error('[MarketTab] 数字员工添加失败');
        // 显示错误提示
        showErrorModal('添加失败，请检查网络后重试');
      }
    } catch (error) {
      console.error('[MarketTab] 添加数字员工出错:', error);
      // 显示错误提示
      showErrorModal('添加失败，请检查网络后重试');
    } finally {
      // 从正在创建的集合中移�?
      setHiringEmployeeIds(prev => {
        const next = new Set(prev);
        next.delete(employee.id);
        return next;
      });
    }
  };

  const showErrorModal = (message: string) => {
    setErrorModal({ show: true, message });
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
      <div className="flex-1 overflow-y-auto px-5 pt-4 pb-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {Array.from({ length: 9 }).map((_, i) => (
            <div
              key={i}
              className="h-[122px] rounded-2xl overflow-hidden bg-surface border border-border"
            >
              <div className="flex flex-col p-4 gap-2 h-full">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-surface-raised animate-pulse flex-shrink-0" />
                    <div className="h-[20px] w-2/3 rounded bg-surface-raised animate-pulse" />
                  </div>
                  <div className="w-[62px] h-[30px] rounded-[8px] bg-surface-raised animate-pulse flex-shrink-0" />
                </div>
                <div className="flex flex-1 flex-col">
                  <div className="h-[20px] w-full rounded bg-surface-raised animate-pulse" />
                  <div className="h-[20px] w-4/5 rounded bg-surface-raised animate-pulse" />
                </div>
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
      <div className="flex-1 overflow-y-auto px-5 pt-4 pb-4">
        {employees.length === 0 ? (
          <div className="flex items-center justify-center h-full text-secondary">
            当前分类暂无可用员工
          </div>
        ) : (
          <div
            key={`category-${selectedCategoryId}`}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 animate-fadeIn"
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
              const displayData = getEmployeeDisplayData(employee);
              return (
                <div
                  key={employee.id}
                  className="group relative w-full h-[122px] rounded-2xl shadow-subtle hover:border-primary/50 hover:shadow-card transition-all cursor-pointer overflow-hidden bg-surface border border-border"
                  onClick={() => setSelectedEmployee(displayData)}
                >
                  <div className="flex flex-col p-4 gap-2 h-full">
                    {/* Header: Avatar + Add/Update Button */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                      <AgentAvatar
                        src={displayData.avatar || `${import.meta.env.BASE_URL}default.webp`}
                        alt={displayData.name}
                        size={40}
                        onError={(e) => {
                          // 图片加载失败时，使用默认头像
                          e.currentTarget.src = `${import.meta.env.BASE_URL}default.webp`;
                        }}
                      />

                      {/* Employee Name - 与头像同一行展示，最多两行超出才省略号，行高 20px */}
                      <h3 className="text-sm font-medium text-foreground min-w-0 leading-[20px] line-clamp-2">
                        {displayData.name}
                      </h3>
                      </div>

                      {/* Add/Update Button */}
                      {isUpdatable && isAdded ? (
                        <div className="flex items-center" style={{ gap: '4px' }}>
                          {/* 更新按钮 - 带红�?*/}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onShowUpdateConfirm({ show: true, employeeId: employee.id, employeeName: employee.name });
                            }}
                            className="flex items-center justify-center text-primary font-medium transition-all"
                            style={{
                              width: '56px',
                              height: '32px',
                              borderRadius: '18px',
                              fontSize: '14px',
                              lineHeight: '22px',
                              backgroundColor: 'transparent'
                            }}
                            onMouseEnter={(e) => {
                              e.currentTarget.style.backgroundColor = 'rgba(41,74,251,0.1)';
                            }}
                            onMouseLeave={(e) => {
                              e.currentTarget.style.backgroundColor = 'transparent';
                            }}
                          >
                            <span
                                className="relative flex-1 min-w-0 truncate after:content-[''] after:absolute after:top-[2px] after:left-full after:ml-[2px] after:h-2 after:w-2 after:rounded-full after:bg-[#F00E0E] after:border after:border-white"
                                style={{ fontSize: '14px', lineHeight: '22px', color: 'var(--lobster-primary)' }}
                              >
                              更新
                              {/* 红点 - 向下移动贴着"�?字的"�?的撇那一�?*/}
                              </span>
                          </button>
                          {/* 已添加按�?*/}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const agent = allAgents.find(a => a.presetId === `market-${employee.id}` && a.enabled);
                              if (agent) {
                                handleUseInstalledAgent(agent);
                              }
                            }}
                            className="flex items-center justify-center shrink-0 bg-primary/[0.12] dark:bg-surface hover:bg-primary dark:hover:bg-primary text-primary hover:text-white dark:border dark:border-primary font-medium leading-[22px] transition-all rounded-[8px] px-[8px] h-[26px]"
                            style={{ gap: '2px' }}
                          >
                            <span style={{ fontSize: '12px', lineHeight: '22px' }}>使用</span>
                          </button>
                        </div>
                      ) : isAdded ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const agent = allAgents.find(a => a.presetId === `market-${employee.id}` && a.enabled);
                            if (agent) {
                              handleUseInstalledAgent(agent);
                            }
                          }}
                          className="flex items-center justify-center shrink-0 bg-primary/[0.12] dark:bg-surface hover:bg-primary dark:hover:bg-primary text-primary hover:text-white dark:border dark:border-primary font-medium leading-[22px] transition-all rounded-[8px] px-[8px] h-[26px]"
                          style={{ gap: '2px' }}
                        >
                          <span style={{ fontSize: '12px', lineHeight: '22px' }}>使用</span>
                        </button>
                      ) : isHiring ? (
                        <button
                          type="button"
                          disabled
                          className="flex items-center justify-center gap-1 text-muted text-[12px] font-normal leading-[22px]"
                        >
                          创建中...
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleHireEmployee(employee, employee.defaultModel);
                          }}
                          className="flex items-center justify-center shrink-0 bg-primary/[0.12] dark:bg-surface hover:bg-primary dark:hover:bg-primary text-primary hover:text-white dark:border dark:border-primary font-medium leading-[22px] transition-all rounded-[8px] px-[8px] h-[26px]"
                          style={{
                            gap: '2px'
                          }}
                        >
                          <span style={{ fontSize: '12px', lineHeight: '22px' }}>添加</span>
                        </button>
                      )}
                    </div>

                    {/* Employee Description - 限制2�?*/}
                    <MarketCardDescription text={displayData.description} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Employee Detail Modal — portal 到 body + fixed 全屏遮罩，压暗含左侧边栏在内的整屏 */}
      {selectedEmployee && createPortal((
        <div
          className="fixed inset-0 flex items-center justify-center z-[999]"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)' }}
          onClick={() => setSelectedEmployee(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
          >
            <EmployeeDetailPanel
              employee={selectedEmployee}
              onHire={(employee, selectedModel) => {
                handleHireEmployee(employee, selectedModel);
                setSelectedEmployee(null);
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

      {errorModal.show && (
        <div className="absolute inset-0 flex items-center justify-center z-50" style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)' }}>
          <div className="bg-surface rounded-2xl p-8 w-[400px] mx-4 shadow-xl relative">
            <button
              type="button"
              onClick={() => setErrorModal({ show: false, message: '' })}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-muted hover:bg-surface-raised transition-colors"
              aria-label="关闭"
            >
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>

            <div className="flex flex-col items-center text-center pt-2">
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center mb-6"
                style={{ background: '#F00E0E' }}
              >
                <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </div>

              <h3 className="text-[18px] font-semibold mb-3" style={{ color: 'var(--lobster-foreground)' }}>
                添加失败
              </h3>
              <p className="text-[14px] leading-[22px] mb-8" style={{ color: 'var(--lobster-text-secondary)' }}>
                {errorModal.message}
              </p>

              <button
                type="button"
                onClick={() => setErrorModal({ show: false, message: '' })}
                className="text-[14px] font-medium text-white bg-primary hover:bg-primary-hover rounded-lg transition-colors mb-2"
                style={{
                  width: '122px',
                  height: '36px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                知道了
              </button>
            </div>
          </div>
        </div>
      )}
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
  const [selectedModel, setSelectedModel] = useState<string>(employee.defaultModel || '');

  // 当员工改变时，重置选中的模�?
  useEffect(() => {
    setSelectedModel(employee.defaultModel || '');
  }, [employee.id, employee.defaultModel]);

  return (
    <div className="w-[520px] max-h-[80vh] bg-surface rounded-2xl overflow-hidden flex flex-col">
      {/* Close Button - 单独一行，右上�?*/}
      <div className="flex justify-end px-5 pt-4 bg-surface">
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg text-secondary hover:bg-surface-raised transition-colors"
          aria-label="关闭"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Header with avatar, title and button */}
      <div className="px-7 pt-1 pb-6 bg-surface">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <AgentAvatar
              src={employee.avatar || `${import.meta.env.BASE_URL}default.webp`}
              alt={employee.name}
              size={64}
              onError={(e) => {
                // 图片加载失败时，使用默认头像
                e.currentTarget.src = `${import.meta.env.BASE_URL}default.webp`;
              }}
            />
            <h2 className="text-[18px] font-semibold text-foreground mr-3">{employee.name}</h2>
          </div>
          <div className="flex items-center gap-3">
            {!isAdded && !isHiring && (
              <button
                type="button"
                onClick={() => onHire(employee, selectedModel)}
                className="flex items-center justify-center gap-1 text-[14px] font-medium text-white bg-primary hover:bg-primary-hover rounded-lg transition-colors w-[66px] h-[36px] shrink-0"
              >
                <span>添加</span>
              </button>
            )}
            {isAdded && (
              <>
                {/* 已添加 状态（临时注释：flex items-center gap-1 text-secondary） */}
                {/* <div className="flex items-center gap-1 text-secondary">
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M2 7L5.5 10.5L12 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                  <span className="text-[14px]">已添加</span>
                </div> */}
                <button
                  type="button"
                  onClick={() => onUse(employee.id)}
                  className="flex items-center justify-center gap-1 text-[14px] font-medium text-white bg-primary hover:bg-primary-hover rounded-lg transition-colors w-[66px] h-[36px] shrink-0"
                >
                  <span>去使用</span>
                </button>
              </>
            )}
            {isHiring && (
              <button
                type="button"
                disabled
                className="flex items-center justify-center gap-2 px-4 py-1.5 text-[14px] font-normal text-white bg-[#8BA4FB] rounded-lg cursor-not-allowed"
              >
                <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
                <span>创建中</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="px-7 pb-7 space-y-5 overflow-y-auto flex-1 dark:bg-surface">
        {/* 描述 */}
        <div className="bg-surface-raised rounded-xl p-4">
          <h3 className="text-[15px] font-semibold text-foreground mb-1">描述</h3>
          <p className="text-[14px] text-secondary leading-[22px] dark:text-[13px] dark:leading-[24px]">{employee.description}</p>
        </div>

        {/* 使用示例 */}
        {employee.usageExample && (
          <div className="bg-surface-raised rounded-xl p-4 pb-7">
            <h3 className="text-[15px] font-semibold text-foreground mb-1">使用示例</h3>
            <div
              className="text-[14px] leading-[22px]"
              style={{
                color: 'var(--lobster-text-secondary)',
                ['--tw-prose-body' as any]: 'var(--lobster-text-secondary)',
                ['--tw-prose-headings' as any]: 'var(--lobster-text-secondary)',
                ['--tw-prose-bold' as any]: 'var(--lobster-text-secondary)',
                ['--tw-prose-links' as any]: 'var(--lobster-text-secondary)'
              }}
            >
              <MarkdownContent
                content={employee.usageExample}
                className="prose prose-sm dark:prose-invert max-w-none dark:text-[13px] dark:leading-[24px] [&>*]:!text-secondary [&_p]:!text-secondary [&_li]:!text-secondary [&_span]:!text-secondary [&_strong]:!text-secondary [&_em]:!text-secondary [&_code]:!text-secondary"
              />
            </div>
          </div>
        )}

        {/* 安全提示 - 无背景色，增加上下间�?*/}
        <div className="flex items-start gap-2 px-1 py-2">
          <img
            src={`${import.meta.env.BASE_URL}safe.png`}
            alt="安全"
            className="w-4 h-4 flex-shrink-0 mt-0.5"
            draggable={false}
          />
          <p className="text-[12px] text-secondary leading-[18px]">
            已通过安全合规验证，无恶意代码或数据泄漏风险。
          </p>
        </div>
      </div>
    </div>
  );
};

export default AgentsView;
