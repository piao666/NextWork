import { XCircleIcon as XCircleIconSolid } from '@heroicons/react/20/solid';
import { CheckCircleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback,useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { DINGTALK_REGISTRY_ID } from '../../../shared/mcp/constants';
import { mcpCategories,mcpRegistry } from '../../data/mcpRegistry';
import { i18nService } from '../../services/i18n';
import { mcpService } from '../../services/mcp';
import {
  buildInitialMarketplacePresentation,
  buildInstalledMcpItems,
  McpInstalledItem,
  mergeMarketplaceRegistry,
} from '../../services/mcpRegistryPresentation';
import { RootState } from '../../store';
import { setMcpServers } from '../../store/slices/mcpSlice';
import { McpMarketplaceCategoryInfo,McpRegistryEntry, McpServerConfig, McpServerFormData } from '../../types/mcp';
import Modal from '../common/Modal';
import ErrorMessage from '../ErrorMessage';
import ConnectorIcon from '../icons/ConnectorIcon';
import EditIcon from '../icons/EditIcon';
import SearchIcon from '../icons/SearchIcon';
import TrashIcon from '../icons/TrashIcon';
import {
  getFormAnalyticsParams,
  getRegistryAnalyticsParams,
  getServerAnalyticsParams,
  reportMcpAction,
} from './analytics';
import McpServerFormModal from './McpServerFormModal';

const TRANSPORT_BADGE_COLORS: Record<string, string> = {
  stdio: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  sse: 'bg-green-500/10 text-green-600 dark:text-green-400',
  http: 'bg-purple-500/10 text-purple-600 dark:text-purple-400',
};

const LAUNCH_STATUS_COLORS: Record<string, string> = {
  pending: 'bg-surface-raised text-secondary',
  installing: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  ready: 'bg-green-500/10 text-green-600 dark:text-green-400',
  failed: 'bg-red-500/10 text-red-600 dark:text-red-400',
  unsupported: 'bg-surface-raised text-secondary',
};

type McpTab = 'installed' | 'marketplace' | 'custom';

const isQichachaRegistryEntry = (entry: McpRegistryEntry): boolean =>
  entry.oauthProvider === 'qichacha';

const isDingtalkRegistryEntry = (entry: McpRegistryEntry): boolean =>
  entry.oauthProvider === 'dingtalk';

// Registry entries whose install is an app-managed OAuth flow (connect button, not a form install).
const isOAuthRegistryEntry = (entry: McpRegistryEntry): boolean =>
  isQichachaRegistryEntry(entry) || isDingtalkRegistryEntry(entry);

type RegistryGroupItem = Extract<McpInstalledItem, { kind: 'registryGroup' }>;

type DeleteTarget =
  | { kind: 'server'; id: string; name: string; server: McpServerConfig }
  | {
    kind: 'registryGroup';
    id: string;
    name: string;
    registryId: string;
    servers: McpServerConfig[];
    registryEntry?: McpRegistryEntry;
  };

/**
 * Text with line-clamp-2 that shows a popover above the text when truncated.
 */
const ClampedText: React.FC<{ text: string; className?: string }> = ({ text, className = '' }) => {
  const textRef = useRef<HTMLParagraphElement>(null);
  const [isClamped, setIsClamped] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  const checkClamp = useCallback(() => {
    const el = textRef.current;
    if (el) setIsClamped(el.scrollHeight > el.clientHeight + 1);
  }, []);

  useEffect(() => {
    checkClamp();
    window.addEventListener('resize', checkClamp);
    return () => window.removeEventListener('resize', checkClamp);
  }, [text, checkClamp]);

  const handleEnter = () => {
    if (!isClamped) return;
    timerRef.current = setTimeout(() => setShowFull(true), 400);
  };

  const handleLeave = () => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    setShowFull(false);
  };

  return (
    <div className="relative" onMouseEnter={handleEnter} onMouseLeave={handleLeave}>
      <p ref={textRef} className={`line-clamp-2 ${className}`}>{text}</p>
      {showFull && (
        <div className="absolute bottom-full left-0 right-0 mb-1 z-50
          rounded-lg px-3 py-2 text-xs leading-relaxed
          bg-surface-raised text-foreground
          shadow-xl border border-border"
        >
          {text}
        </div>
      )}
    </div>
  );
};

const McpManager: React.FC<{ onOpenAgentConversation?: () => void }> = ({ onOpenAgentConversation }) => {
  const dispatch = useDispatch();
  const servers = useSelector((state: RootState) => state.mcp.servers);
  // 换账号要重拉：MCP 服务器在主进程已按 owner_account_key 隔离，而这份列表是常驻
  // 内存的 —— 根 reducer 会在 accountGeneration 变化时把它清空（见 store/index.ts），
  // 但已挂载的组件不会因此再拉一次，不补这个依赖就会停在空列表。
  const accountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);

  const [activeTab, setActiveTab] = useState<McpTab>('installed');
  const [searchQuery, setSearchQuery] = useState('');
  const [actionError, setActionError] = useState('');
  /** 两轨都连接失败时弹出的强提示（A轨扫码 + B轨dws授权都走不通才触发）。 */
  const [dingtalkConnectFailed, setDingtalkConnectFailed] = useState('');
  const [pendingDelete, setPendingDelete] = useState<DeleteTarget | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<McpServerConfig | null>(null);
  const [installingRegistry, setInstallingRegistry] = useState<McpRegistryEntry | null>(null);
  const [connectingRegistryId, setConnectingRegistryId] = useState<string | null>(null);
  // 钉钉「安装」的动作态：只往 store 落一条记录（不扫码），与 connectingRegistryId
  // （扫码连接的等待态）分开，两者在卡片上是不同的按钮。
  const [isInstallingDingtalk, setIsInstallingDingtalk] = useState(false);
  // 钉钉卡片右上角的「重置」：悬停已链接卡片时出现，点了直接清本机 A/B 两轨
  // 授权数据（产品要求一键直达，不做二次确认弹窗）。
  const [isResettingDingtalk, setIsResettingDingtalk] = useState(false);
  // DingTalk's mcp-gateway server is injected at resolve time (gated on the
  // scan token) and is NOT persisted to the store with a registryId, so the
  // card's linked state can't come from `installedRegistryIds` like qichacha.
  // Use the auth-status IPC (token present + refresh valid) as the source of
  // truth for the DingTalk card's linked / not-linked affordance.
  const [dingtalkLinked, setDingtalkLinked] = useState(false);
  // 「过期」= token 文件还在但 refresh 已死（时间结束判定）。区别于从未扫码：
  // 文件不存在时是首次连接，卡在「连接」；文件在但 refresh 死时是「重新连接」。
  const [dingtalkExpired, setDingtalkExpired] = useState(false);
  const refreshDingtalkAuth = useCallback(async () => {
    try {
      const status = await mcpService.dingtalkAuthStatus();
      setDingtalkLinked(status.success && status.authenticated);
      setDingtalkExpired(Boolean(status.success && status.expired));
    } catch {
      // ignore — card stays in the not-linked state
    }
  }, []);
  const [activeCategory, setActiveCategory] = useState('all');
  const [cachedMarketplace] = useState(() => mcpService.getCachedMarketplace());
  const [initialMarketplace] = useState(() => buildInitialMarketplacePresentation(
    cachedMarketplace?.registry ?? null,
    mcpRegistry,
  ));
  const [dynamicRegistry, setDynamicRegistry] = useState<McpRegistryEntry[]>(initialMarketplace.registry);
  const [isMarketplaceResolved, setIsMarketplaceResolved] = useState(initialMarketplace.isResolved);
  const [dynamicCategories, setDynamicCategories] = useState<ReadonlyArray<{ id: string; key: string; name_zh?: string; name_en?: string }>>(() =>
    cachedMarketplace
      ? [
        { id: 'all', key: 'mcpCategoryAll' },
        ...cachedMarketplace.categories
          .filter(category => category.id !== 'all')
          .map(category => ({
            id: category.id,
            key: '',
            name_zh: category.name_zh,
            name_en: category.name_en,
          })),
      ]
      : mcpCategories,
  );
  const currentLanguage = i18nService.getLanguage();

  useEffect(() => {
    let isActive = true;
    const loadServers = async () => {
      const loaded = await mcpService.loadServers();
      if (!isActive) return;
      dispatch(setMcpServers(loaded));
    };
    loadServers();
    return () => { isActive = false; };
  }, [dispatch, accountGeneration]);

  useEffect(() => {
    return mcpService.onChanged(async () => {
      const loaded = await mcpService.loadServers();
      dispatch(setMcpServers(loaded));
      refreshDingtalkAuth();
    });
  }, [dispatch, refreshDingtalkAuth]);

  // Resolve the DingTalk linked state on mount (and whenever the bridge
  // notifies of server config changes, via the onChanged effect above).
  useEffect(() => {
    refreshDingtalkAuth();
  }, [refreshDingtalkAuth]);

  // 实时监控链接状态：用户可能绕过应用内扫码，随时在外部用 dws CLI 授权/撤销，
  // 卡片必须能自己拖回来。轻量轮询——dws 侧有 30s TTL 缓存，app token 只读文件。
  useEffect(() => {
    const timer = setInterval(() => refreshDingtalkAuth(), 15_000);
    return () => clearInterval(timer);
  }, [refreshDingtalkAuth]);

  useEffect(() => {
    let isActive = true;
    const fetchMarketplace = async () => {
      const result = await mcpService.fetchMarketplace();
      if (!isActive || !result) return;
      setDynamicRegistry(mergeMarketplaceRegistry(result.registry, mcpRegistry));
      setIsMarketplaceResolved(true);
      const cats: Array<{ id: string; key: string; name_zh?: string; name_en?: string }> = [
        { id: 'all', key: 'mcpCategoryAll' },
        ...result.categories
          .filter((c: McpMarketplaceCategoryInfo) => c.id !== 'all')
          .map((c: McpMarketplaceCategoryInfo) => ({
            id: c.id,
            key: '',
            name_zh: c.name_zh,
            name_en: c.name_en,
          })),
      ];
      setDynamicCategories(cats);
    };
    fetchMarketplace();
    return () => { isActive = false; };
  }, []);

  const installedRegistryIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of servers) {
      if (s.registryId) ids.add(s.registryId);
    }
    return ids;
  }, [servers]);

  // DingTalk's linked state comes from the auth-status IPC, not the store.
  const isEntryLinked = useCallback((entry: McpRegistryEntry): boolean =>
    isDingtalkRegistryEntry(entry) ? dingtalkLinked : installedRegistryIds.has(entry.id),
  [dingtalkLinked, installedRegistryIds]);

  const getRegistryEntryDescription = useCallback((entry: McpRegistryEntry): string => {
    const remoteDescription = currentLanguage === 'zh' ? entry.description_zh : entry.description_en;
    if (remoteDescription) return remoteDescription;
    if (entry.descriptionKey) return i18nService.t(entry.descriptionKey);
    return '';
  }, [currentLanguage]);

  const getStdioCommandSummary = (command?: string, args?: string[]): string => {
    if (!command) return '';
    if (!args || args.length === 0) return command;
    return `${command} ${args[args.length - 1]}`;
  };

  const getRegistryEntryForServer = useCallback((server: McpServerConfig): McpRegistryEntry | undefined => {
    if (server.registryId) {
      return dynamicRegistry.find(entry => entry.id === server.registryId);
    }
    if (!server.isBuiltIn) return undefined;
    return dynamicRegistry.find((entry) => (
      entry.name.toLowerCase() === server.name.toLowerCase()
      && entry.transportType === server.transportType
      && entry.command === server.command
    ));
  }, [dynamicRegistry]);

  const getTransportSummary = (server: McpServerConfig): string => {
    if (server.transportType === 'stdio') {
      const parts = [server.command || ''];
      if (server.args && server.args.length > 0) {
        parts.push(server.args[0]);
        if (server.args.length > 1) parts.push('...');
      }
      return parts.join(' ');
    }
    return server.url || '';
  };

  const getLaunchStatusLabel = (server: McpServerConfig): string | null => {
    if (server.transportType !== 'stdio') return null;
    const command = (server.command || '').trim().toLowerCase();
    const isManagedCandidate = command === 'npx' || command === 'npx.cmd';
    if (!server.launchResolution && !isManagedCandidate) return null;
    const status = server.launchResolution?.status;
    if (!status) return i18nService.t('mcpLaunchPending');
    if (status === 'pending') return i18nService.t('mcpLaunchPending');
    if (status === 'installing') return i18nService.t('mcpLaunchInstalling');
    if (status === 'ready') return i18nService.t('mcpLaunchReady');
    if (status === 'failed') return i18nService.t('mcpLaunchFailed');
    if (status === 'unsupported') return i18nService.t('mcpLaunchUnsupported');
    return null;
  };

  const getLaunchStatusClass = (server: McpServerConfig): string => {
    const status = server.launchResolution?.status || 'pending';
    return LAUNCH_STATUS_COLORS[status] || LAUNCH_STATUS_COLORS.pending;
  };

  const getInstalledDescription = useCallback((server: McpServerConfig): string => {
    const persistedDescription = server.description?.trim();
    if (persistedDescription) return persistedDescription;
    const registryEntry = getRegistryEntryForServer(server);
    if (registryEntry) {
      const registryDescription = getRegistryEntryDescription(registryEntry).trim();
      if (registryDescription) return registryDescription;
    }
    return getTransportSummary(server);
  }, [getRegistryEntryDescription, getRegistryEntryForServer]);

  const installedItems = useMemo(
    () => buildInstalledMcpItems(servers, dynamicRegistry),
    [dynamicRegistry, servers],
  );

  // 钉钉的「已安装」状态来自 store 里的那条标记记录：市场 tab 点「安装」写入
  // （IPC InstallDingtalk），它只落一条记录、不注入引擎——钉钉真正的 MCP server
  // 由主进程按 A 轨扫码令牌在配置同步时 resolve 注入。已安装 tab 因此会把它自然
  // 渲染成一张 registryGroup 卡（entry.kind = Bundle），下面按 registryId 特判，
  // 把开关换成「连接 / 已链接」，让连接动作就落在已安装里做。
  const dingtalkInstalled = installedRegistryIds.has(DINGTALK_REGISTRY_ID);

  const isDingtalkGroup = (item: RegistryGroupItem): boolean =>
    item.registryId === DINGTALK_REGISTRY_ID;

  // 自愈：已链接但 store 里还没有那条记录（「安装」按钮上线前就扫过码、或从老版本
  // 升级上来的用户）→ 主动补一条，否则他们「已安装」tab 里看不到钉钉，只能在市场里
  // 操作。主进程的 ConnectDingtalk 成功分支也会补，这里只是让不经过连接动作的机器
  // （本次启动时令牌本就有效）也能对齐。installDingtalk 幂等，补完 dingtalkInstalled
  // 变 true，本 effect 不再跑。
  //
  // 这条件**不认识**「用户刚把钉钉卸载了」——所以卸载连接器必须连带清掉 A 轨令牌
  // （见主进程 DeleteByRegistryId 分支）。只要令牌还在，这个 effect 就会把记录原样
  // 补回来，用户看到的是「删了还在、反复删反复回来」。
  useEffect(() => {
    if (!dingtalkLinked || dingtalkInstalled) return;
    let active = true;
    void mcpService
      .installDingtalk()
      .then((result) => {
        if (active && result.success && result.servers) {
          dispatch(setMcpServers(result.servers));
        }
      })
      .catch(() => {
        // 补记录失败不影响连接状态本身，下轮状态刷新会再试。
      });
    return () => {
      active = false;
    };
  }, [dingtalkLinked, dingtalkInstalled, dispatch]);

  const getRegistryGroupName = useCallback((item: RegistryGroupItem): string => {
    return item.registryEntry?.name || item.registryId;
  }, []);

  const getRegistryGroupDescription = useCallback((item: RegistryGroupItem): string => {
    if (item.registryEntry) {
      const description = getRegistryEntryDescription(item.registryEntry).trim();
      if (description) return description;
    }
    return item.servers.map(server => server.description).filter(Boolean).join(' / ');
  }, [getRegistryEntryDescription]);

  const getRegistryGroupTransportType = (item: RegistryGroupItem): string | null => {
    const transportTypes = new Set(item.servers.map(server => server.transportType));
    if (transportTypes.size !== 1) return null;
    return transportTypes.values().next().value ?? null;
  };

  const getRegistryGroupSummary = (item: RegistryGroupItem): string => {
    const registryCommand = item.registryEntry?.command?.trim();
    if (registryCommand) {
      return item.registryEntry?.transportType === 'stdio'
        ? getStdioCommandSummary(registryCommand, item.registryEntry.defaultArgs)
        : registryCommand;
    }
    const summaries = new Set(item.servers.map(getTransportSummary).filter(Boolean));
    return summaries.size === 1 ? summaries.values().next().value ?? '' : '';
  };

  const filteredInstalled = useMemo(() => {
    const query = searchQuery.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!query) return installedItems;
    return installedItems.filter(item => {
      if (item.kind === 'server') {
        return item.server.name.toLowerCase().includes(query)
          || getInstalledDescription(item.server).toLowerCase().includes(query);
      }
      return getRegistryGroupName(item).toLowerCase().includes(query)
        || getRegistryGroupDescription(item).toLowerCase().includes(query)
        || item.servers.some(server =>
          server.name.toLowerCase().includes(query)
          || getInstalledDescription(server).toLowerCase().includes(query),
        );
    });
  }, [
    getInstalledDescription,
    getRegistryGroupDescription,
    getRegistryGroupName,
    installedItems,
    searchQuery,
  ]);

  const filteredCustom = useMemo(() => {
    const custom = servers.filter(s => !s.isBuiltIn);
    const query = searchQuery.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!query) return custom;
    return custom.filter(s =>
      s.name.toLowerCase().includes(query)
      || s.description.toLowerCase().includes(query)
    );
  }, [servers, searchQuery]);

  const filteredMarketplace = useMemo(() => {
    const query = searchQuery.trim().replace(/\s+/g, ' ').toLowerCase();
    let entries = [...dynamicRegistry];
    if (query) {
      entries = entries.filter(e =>
        e.name.toLowerCase().includes(query)
        || getRegistryEntryDescription(e).toLowerCase().includes(query)
      );
    }
    if (activeCategory !== 'all') {
      entries = entries.filter(e => e.category === activeCategory);
    }
    return entries;
  }, [searchQuery, activeCategory, dynamicRegistry, getRegistryEntryDescription]);

  useEffect(() => {
    const query = searchQuery.trim();
    if (!query) return undefined;
    const resultCount = activeTab === 'marketplace'
      ? filteredMarketplace.length
      : activeTab === 'custom'
        ? filteredCustom.length
        : filteredInstalled.length;
    const timer = window.setTimeout(() => {
      reportMcpAction('search', {
        source: 'mcp_manager',
        activeTab,
        activeCategory,
        searchKeywordLength: query.length,
        resultCount,
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    activeCategory,
    activeTab,
    filteredCustom.length,
    filteredInstalled.length,
    filteredMarketplace.length,
    searchQuery,
  ]);

  const handleToggleEnabled = async (serverId: string) => {
    const targetServer = servers.find(s => s.id === serverId);
    if (!targetServer) return;
    const registryEntry = getRegistryEntryForServer(targetServer);
    const targetEnabled = !targetServer.enabled;
    reportMcpAction('toggle_enabled', {
      source: 'mcp_manager',
      activeTab,
      targetEnabled,
      ...getServerAnalyticsParams(targetServer, registryEntry),
    });
    try {
      const updatedServers = await mcpService.setServerEnabled(serverId, targetEnabled);
      dispatch(setMcpServers(updatedServers));
      setActionError('');
      reportMcpAction('toggle_enabled_success', {
        source: 'mcp_manager',
        activeTab,
        targetEnabled,
        result: 'success',
        ...getServerAnalyticsParams(targetServer, registryEntry),
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : i18nService.t('mcpUpdateFailed'));
      reportMcpAction('toggle_enabled_failed', {
        source: 'mcp_manager',
        activeTab,
        targetEnabled,
        result: 'failed',
        errorCode: 'toggle_failed',
        ...getServerAnalyticsParams(targetServer, registryEntry),
      });
    }
  };

  const handleRetryLaunchResolution = async (serverId: string) => {
    const targetServer = servers.find(s => s.id === serverId);
    const registryEntry = targetServer ? getRegistryEntryForServer(targetServer) : undefined;
    setActionError('');
    if (targetServer) {
      reportMcpAction('launch_retry_submit', {
        source: 'mcp_manager',
        activeTab,
        ...getServerAnalyticsParams(targetServer, registryEntry),
      });
    }
    const result = await mcpService.retryLaunchResolution(serverId);
    if (!result.success) {
      setActionError(result.error || i18nService.t('mcpUpdateFailed'));
      if (targetServer) {
        reportMcpAction('launch_retry_failed', {
          source: 'mcp_manager',
          activeTab,
          result: 'failed',
          errorCode: 'launch_retry_failed',
          ...getServerAnalyticsParams(targetServer, registryEntry),
        });
      }
      return;
    }
    if (result.servers) {
      dispatch(setMcpServers(result.servers));
    }
    if (targetServer) {
      reportMcpAction('launch_retry_success', {
        source: 'mcp_manager',
        activeTab,
        result: 'success',
        ...getServerAnalyticsParams(targetServer, registryEntry),
      });
    }
  };

  const handleRequestDelete = (server: McpServerConfig) => {
    setActionError('');
    reportMcpAction('delete_confirm_open', {
      source: 'mcp_manager',
      activeTab,
      ...getServerAnalyticsParams(server, getRegistryEntryForServer(server)),
    });
    setPendingDelete({ kind: 'server', id: server.id, name: server.name, server });
  };

  const handleRequestDeleteRegistry = (
    registryId: string,
    name: string,
    registryServers: McpServerConfig[],
    registryEntry?: McpRegistryEntry,
  ) => {
    setActionError('');
    reportMcpAction('delete_confirm_open', {
      source: 'mcp_manager',
      activeTab,
      ...(registryEntry
        ? getRegistryAnalyticsParams(registryEntry)
        : { registryId, mcpName: name }),
    });
    setPendingDelete({
      kind: 'registryGroup',
      id: registryId,
      name,
      registryId,
      servers: registryServers,
      registryEntry,
    });
  };

  const handleCancelDelete = () => {
    if (isDeleting) return;
    if (pendingDelete) {
      reportMcpAction('delete_confirm_cancel', {
        source: 'mcp_manager',
        activeTab,
        ...(pendingDelete.kind === 'server'
          ? getServerAnalyticsParams(pendingDelete.server, getRegistryEntryForServer(pendingDelete.server))
          : pendingDelete.registryEntry
            ? getRegistryAnalyticsParams(pendingDelete.registryEntry)
            : { registryId: pendingDelete.registryId, mcpName: pendingDelete.name }),
      });
    }
    setPendingDelete(null);
  };

  const handleResetDingtalkAuth = async () => {
    if (isResettingDingtalk) return;
    setIsResettingDingtalk(true);
    setActionError('');
    const result = await mcpService.resetDingtalkAuth();
    setIsResettingDingtalk(false);
    if (!result.success) {
      // 失败不上面：IPC 层会吐 "Error invoking remote method …"、
      // "No handler registered" 这类工程细节，用户看不懂也不该看——只留控制台
      // 与主进程 cowork.log（那边有 dingtalk-connect 的清理明细可查）。
      console.error('[DingTalk] reset auth failed:', result.error);
      return;
    }
    // 回读校验：后端清完会带回 A/B 两轨的真实状态，这里刷新卡片，
    // 让「已链接」当场翻回「连接」（失败/残留的情况后端也已如实回读）。
    refreshDingtalkAuth();
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || isDeleting) return;
    setIsDeleting(true);
    setActionError('');
    const isDingtalkUninstall = pendingDelete.kind === 'registryGroup'
      && pendingDelete.registryId === DINGTALK_REGISTRY_ID;
    // 乐观移除：点下「确认删除」就当场把卡片从列表摘掉、并把弹窗关掉，不等主进程
    // 那句 await 回来。卸载钉钉时主进程要登出 B 轨 dws（`dws auth logout` 超时上限
    // 15s）+ 清 A 轨令牌 + 重算引擎配置（同步会重启网关），IPC 往返动辄十几秒；
    // 此前整个过程中界面纹丝不动、确认按钮还变灰，用户判定「没删掉」，只好再点一次
    // ——这就是「删两次」。
    //
    // dingtalkLinked 必须**同时**落到 false：下面那条自愈 effect 的条件是「已链接
    // 却没有记录」，列表刚空那一刻它若还看着旧的 true，会立刻把记录补回来，卡片
    // 原样复活。两个 setState 在同一个批次里，effect 只会看到收敛后的值。
    const rollbackServers = servers;
    const rollbackLinked = dingtalkLinked;
    if (isDingtalkUninstall) setDingtalkLinked(false);
    dispatch(setMcpServers(
      pendingDelete.kind === 'server'
        ? servers.filter(server => server.id !== pendingDelete.id)
        : servers.filter(server => server.registryId !== pendingDelete.registryId),
    ));
    setPendingDelete(null);
    // 弹窗已经关了，isDeleting 再挂十几秒只会静默拦住用户点下一个删除（守卫在
    // handleConfirmDelete 开头）。防重入此刻由 pendingDelete=null 承担，这里放开。
    setIsDeleting(false);

    const result = pendingDelete.kind === 'server'
      ? await mcpService.deleteServer(pendingDelete.id)
      : await mcpService.deleteByRegistryId(pendingDelete.registryId);
    if (!result.success) {
      // 删失败：把乐观摘掉的卡片原样放回去，钉钉的连接状态也重新问一次真值
      // （不能停在乐观的「未链接」上——那是我们猜的，不是后端的事实）。
      dispatch(setMcpServers(rollbackServers));
      if (isDingtalkUninstall) {
        setDingtalkLinked(rollbackLinked);
        refreshDingtalkAuth();
      }
      setActionError(result.error || i18nService.t('mcpDeleteFailed'));
      setIsDeleting(false);
      reportMcpAction('delete_failed', {
        source: 'mcp_manager',
        activeTab,
        result: 'failed',
        errorCode: 'delete_failed',
        ...(pendingDelete.kind === 'server'
          ? getServerAnalyticsParams(pendingDelete.server, getRegistryEntryForServer(pendingDelete.server))
          : pendingDelete.registryEntry
            ? getRegistryAnalyticsParams(pendingDelete.registryEntry)
            : { registryId: pendingDelete.registryId, mcpName: pendingDelete.name }),
      });
      return;
    }
    if (result.servers) {
      // 主进程回传的是删除后的权威列表，直接落地（钉钉那条此刻已经不在里面，
      // 和上面乐观摘掉的结果一致）。
      dispatch(setMcpServers(result.servers));
    }
    // 卸载钉钉连接器时主进程会连带清掉 A/B 两轨授权。这里的回读只是**校正**：
    // dingtalkLinked 早在点确认那一刻就乐观置 false 了（自愈 effect 的护栏），
    // 授权清理也已经走完（主进程是 await 完才返回的），所以不再需要卡在响应
    // 路径上等它——那正是「点了十几秒没反应」的来源。
    if (isDingtalkUninstall) refreshDingtalkAuth();
    reportMcpAction('delete_success', {
      source: 'mcp_manager',
      activeTab,
      result: 'success',
      ...(pendingDelete.kind === 'server'
        ? getServerAnalyticsParams(pendingDelete.server, getRegistryEntryForServer(pendingDelete.server))
        : pendingDelete.registryEntry
          ? getRegistryAnalyticsParams(pendingDelete.registryEntry)
          : { registryId: pendingDelete.registryId, mcpName: pendingDelete.name }),
    });
    setIsDeleting(false);
  };

  const handleToggleRegistryEnabled = async (
    registryId: string,
    registryServers: McpServerConfig[],
    registryEntry?: McpRegistryEntry,
  ) => {
    const targetEnabled = !registryServers.some(server => server.enabled);
    reportMcpAction('toggle_enabled', {
      source: 'mcp_manager',
      activeTab,
      targetEnabled,
      ...(registryEntry
        ? getRegistryAnalyticsParams(registryEntry)
        : { registryId, mcpName: registryId }),
    });
    try {
      const updatedServers = await mcpService.setRegistryEnabled(registryId, targetEnabled);
      dispatch(setMcpServers(updatedServers));
      setActionError('');
      reportMcpAction('toggle_enabled_success', {
        source: 'mcp_manager',
        activeTab,
        targetEnabled,
        result: 'success',
        ...(registryEntry
          ? getRegistryAnalyticsParams(registryEntry)
          : { registryId, mcpName: registryId }),
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : i18nService.t('mcpUpdateFailed'));
      reportMcpAction('toggle_enabled_failed', {
        source: 'mcp_manager',
        activeTab,
        targetEnabled,
        result: 'failed',
        errorCode: 'toggle_failed',
        ...(registryEntry
          ? getRegistryAnalyticsParams(registryEntry)
          : { registryId, mcpName: registryId }),
      });
    }
  };

  const handleOpenEditForm = (server: McpServerConfig) => {
    reportMcpAction('edit_open', {
      source: 'mcp_manager',
      activeTab,
      ...getServerAnalyticsParams(server, getRegistryEntryForServer(server)),
    });
    setEditingServer(server);
    setInstallingRegistry(getRegistryEntryForServer(server) ?? null);
    setIsFormOpen(true);
  };

  /**
   * 钉钉的「安装」：只把它落进 MCP store（「已安装」tab 里立刻出现一张卡），
   * 不当场扫码——连接是那张卡上的独立动作。市场 tab 的「安装」按钮走这里，
   * 「连接 / 已链接」按钮走 handleInstallFromRegistry。
   */
  const handleInstallDingtalkConnector = async (entry: McpRegistryEntry) => {
    if (isInstallingDingtalk) return;
    reportMcpAction('dingtalk_install_submit', {
      source: 'mcp_manager',
      activeTab,
      activeCategory,
      ...getRegistryAnalyticsParams(entry),
    });
    setActionError('');
    setIsInstallingDingtalk(true);
    const result = await mcpService.installDingtalk();
    setIsInstallingDingtalk(false);
    if (!result.success) {
      setActionError(result.error || i18nService.t('mcpCreateFailed'));
      reportMcpAction('dingtalk_install_failed', {
        source: 'mcp_manager',
        activeTab,
        activeCategory,
        result: 'failed',
        errorCode: 'dingtalk_install_failed',
        ...getRegistryAnalyticsParams(entry),
      });
      return;
    }
    if (result.servers) {
      dispatch(setMcpServers(result.servers));
    }
    reportMcpAction('dingtalk_install_success', {
      source: 'mcp_manager',
      activeTab,
      activeCategory,
      result: 'success',
      ...getRegistryAnalyticsParams(entry),
    });
  };

  const handleInstallFromRegistry = (entry: McpRegistryEntry) => {
    reportMcpAction('marketplace_install_open', {
      source: 'mcp_manager',
      activeTab,
      activeCategory,
      ...getRegistryAnalyticsParams(entry),
    });
    if (isOAuthRegistryEntry(entry)) {
      const isDingtalk = isDingtalkRegistryEntry(entry);
      const connectFn = isDingtalk ? () => mcpService.connectDingtalk() : () => mcpService.connectQichacha();
      const failedKey = isDingtalk ? 'mcpDingtalkConnectFailed' : 'mcpQichachaConnectFailed';
      const actionBase = isDingtalk ? 'dingtalk_connect' : 'qichacha_connect';
      setActionError('');
      setConnectingRegistryId(entry.id);
      connectFn().then(result => {
        if (!result.success) {
          // OAuth connect backed out or hit a transient network hiccup (auth
          // window failed to load login.dingtalk.com, scan cancelled, token
          // endpoint unreachable through the system proxy, etc.). The card's
          // linked / not-linked state already reflects the outcome, so we
          // deliberately do NOT pop the red error banner here — the user has
          // asked repeatedly for the scan-cancel case to stay quiet, and the
          // transient first-connect fetch/load failures self-resolve on retry.
          // Real errors are logged + reported for debugging.
          console.error(`[MCP] ${actionBase} failed:`, result.error ?? failedKey);
          reportMcpAction(`${actionBase}_failed`, {
            source: 'mcp_manager',
            activeTab,
            activeCategory,
            result: 'failed',
            errorCode: `${actionBase}_failed`,
            ...getRegistryAnalyticsParams(entry),
          });
          // 钉钉两轨（应用扫码 + dws CLI 授权）全部走不通时，光靠卡片状态
          // 用户不知道为什么连不上——弹出强提示说明两条路的结果，并给出重试/
          // 换浏览器授权入口。扫码主动取消（cancelled）除外，那是正常退出。
          if (isDingtalk && !(result as { cancelled?: boolean }).cancelled) {
            setDingtalkConnectFailed(
              `两种方式都没连上：\n· 应用内扫码：${result.error || failedKey}\n· dws 工作台授权：未完成\n\n可稍后重试连接；网络走代理时请检查代理是否可用。`,
            );
          }
          return;
        }
        if (result.servers) {
          dispatch(setMcpServers(result.servers));
        }
        // DingTalk's linked state lives in the auth-status IPC, not the store —
        // refresh it so the card flips to "已链接" immediately after a scan.
        if (isDingtalk) refreshDingtalkAuth();
        // 钉钉工作台 CLI（dws，B 轨 skill 运行时）自动下载/授权结果：
        // 授权动作现在随连接连续弹窗（一次连接把两轨授权做完），说明也写在
        // 第二个授权窗顶部横幅里（见 dingtalkDwsInstall），这里不再单独弹任何
        // 提示条——需要的话用户下次在卡片上点「浏览器授权」即可补齐。
        // 下载失败（present:false）同样不弹：钉钉本身已经连上（A 轨扫码成功），
        // 只是听记/日历这类辅助能力没装上；曾在这里弹过橙色横幅并把 npm 的
        // EACCES 原文整段糊给用户（用户反馈「这个报错不要展示」）。失败原因由
        // 主进程 coworkLog 落盘，这里只留控制台一行。
        const dwsInfo = (result as { dws?: { present: boolean; installed: boolean; authenticated?: boolean; performed?: boolean; message: string } }).dws;
        if (isDingtalk && dwsInfo) {
          if (!dwsInfo.present) {
            console.warn(`[MCP] dws unavailable:`, dwsInfo.message);
          } else if (dwsInfo.authenticated === false) {
            console.log(`[MCP] dws authorization incomplete (details in the auth window banner):`, dwsInfo.message);
          }
        }
        // A 轨扫码后 PAT 组织数据权限未拿到（只有身份，无写数据权限）：
        // 连接本身成功、卡片照常绿，但发消息/待办/文档等会缺权限报错——
        // 此时明确提示用户后续可用「浏览器授权」补齐，避免功能瘸腿却不自知。
        const patGranted = (result as { patGranted?: boolean }).patGranted;
        if (isDingtalk && patGranted === false) {
          setActionError(`钉钉已连接，但本次扫码只拿到身份权限。组织数据权限（发消息/待办/文档)未批准，后续可在卡片上点「浏览器授权」补齐后再使用。`);
        }
        reportMcpAction(`${actionBase}_success`, {
          source: 'mcp_manager',
          activeTab,
          activeCategory,
          result: 'success',
          ...getRegistryAnalyticsParams(entry),
        });
      }).catch(error => {
        console.error(`[MCP] ${actionBase} error:`, error);
      }).finally(() => {
        setConnectingRegistryId(null);
      });
      return;
    }
    setEditingServer(null);
    setInstallingRegistry(entry);
    setIsFormOpen(true);
  };

  const handleCloseForm = () => {
    reportMcpAction('form_close', {
      source: 'mcp_manager',
      activeTab,
      mode: editingServer ? 'edit' : installingRegistry ? 'marketplace_install' : 'create',
      ...(editingServer
        ? getServerAnalyticsParams(editingServer, getRegistryEntryForServer(editingServer))
        : installingRegistry
          ? getRegistryAnalyticsParams(installingRegistry)
          : {}),
    });
    setIsFormOpen(false);
    setEditingServer(null);
    setInstallingRegistry(null);
  };

  const handleSaveForm = async (data: McpServerFormData) => {
    setActionError('');
    if (editingServer && editingServer.id) {
      reportMcpAction('edit_submit', {
        source: 'mcp_manager',
        activeTab,
        ...getServerAnalyticsParams(editingServer, getRegistryEntryForServer(editingServer)),
        ...getFormAnalyticsParams(data, installingRegistry),
      });
      const result = await mcpService.updateServer(editingServer.id, data);
      if (!result.success) {
        setActionError(result.error || i18nService.t('mcpUpdateFailed'));
        reportMcpAction('edit_failed', {
          source: 'mcp_manager',
          activeTab,
          result: 'failed',
          errorCode: 'edit_failed',
          ...getServerAnalyticsParams(editingServer, getRegistryEntryForServer(editingServer)),
          ...getFormAnalyticsParams(data, installingRegistry),
        });
        return;
      }
      if (result.servers) {
        dispatch(setMcpServers(result.servers));
      }
      reportMcpAction('edit_success', {
        source: 'mcp_manager',
        activeTab,
        result: 'success',
        ...getServerAnalyticsParams(editingServer, getRegistryEntryForServer(editingServer)),
        ...getFormAnalyticsParams(data, installingRegistry),
      });
    } else {
      reportMcpAction('create_submit', {
        source: 'mcp_manager',
        activeTab,
        ...getFormAnalyticsParams(data, installingRegistry),
      });
      const result = await mcpService.createServer(data);
      if (!result.success) {
        setActionError(result.error || i18nService.t('mcpCreateFailed'));
        reportMcpAction('create_failed', {
          source: 'mcp_manager',
          activeTab,
          result: 'failed',
          errorCode: 'create_failed',
          ...getFormAnalyticsParams(data, installingRegistry),
        });
        return;
      }
      if (result.servers) {
        dispatch(setMcpServers(result.servers));
      }
      reportMcpAction('create_success', {
        source: 'mcp_manager',
        activeTab,
        result: 'success',
        ...getFormAnalyticsParams(data, installingRegistry),
      });
    }
    handleCloseForm();
  };

  const handleImportJsonServers = async (
    list: McpServerFormData[],
  ): Promise<{ success: boolean; error?: string }> => {
    setActionError('');
    reportMcpAction('json_import_submit', {
      source: 'mcp_manager',
      activeTab,
      serverCount: list.length,
    });
    let latestServers: McpServerConfig[] | undefined;
    for (const data of list) {
      const result = await mcpService.createServer(data);
      if (!result.success) {
        // Keep the servers created before the failure visible in the UI.
        if (latestServers) dispatch(setMcpServers(latestServers));
        reportMcpAction('json_import_failed', {
          source: 'mcp_manager',
          activeTab,
          result: 'failed',
          errorCode: 'json_import_failed',
          serverCount: list.length,
        });
        return {
          success: false,
          error: `${data.name}: ${result.error || i18nService.t('mcpCreateFailed')}`,
        };
      }
      latestServers = result.servers ?? latestServers;
    }
    if (latestServers) dispatch(setMcpServers(latestServers));
    reportMcpAction('json_import_success', {
      source: 'mcp_manager',
      activeTab,
      result: 'success',
      serverCount: list.length,
    });
    handleCloseForm();
    return { success: true };
  };

  const handleOpenCreateForm = () => {
    reportMcpAction('custom_create_open', {
      source: 'mcp_manager',
      activeTab,
    });
    setEditingServer(null);
    setInstallingRegistry(null);
    setIsFormOpen(true);
  };

  const existingNames = useMemo(() => servers.map(s => s.name), [servers]);

  /**
   * 钉钉的「连接 / 已链接」状态按钮 —— 只在「已安装」tab 的钉钉卡片上用。
   *
   * 这套交互原先是长在**市场**卡片上的，现在整体搬到「已安装」：市场里只留
   * 「安装 / 已安装」两个静态状态（安装完了就是一枚绿标签，不带 hover），
   * 连接（扫码）和它的全部悬停效果都在已安装那张卡上做，不用每次跑回市场。
   * 三态：
   *   - 已链接：绿色胶囊，悬停变「去对话」
   *   - 授权已过期：琥珀色「重新连接」
   *   - 未链接：主色「连接」/ 连接中
   * `extra` 用于在同一个容器里再挂一颗按钮，`withReset` 打开时已链接态在容器
   * 右上角挂「重置授权」小圆钮（悬停才显形）。
   */
  const renderDingtalkAffordance = (
    entry: McpRegistryEntry,
    options?: { withReset?: boolean; extra?: React.ReactNode },
  ) => {
    const linked = isEntryLinked(entry);
    const connecting = connectingRegistryId === entry.id;
    return (
      <div className="group/dingtalk-reset relative flex items-center gap-1.5 flex-shrink-0">
        {linked ? (
          <button
            type="button"
            onClick={() => onOpenAgentConversation?.()}
            className="group relative inline-flex items-center gap-1 px-[8px] py-1 text-xs font-medium rounded-lg text-green-600 dark:text-green-400 bg-green-500/10 hover:bg-primary hover:text-white transition-colors"
          >
            <span className="inline-flex items-center gap-1 group-hover:opacity-0 transition-opacity">
              <CheckCircleIcon className="h-3.5 w-3.5" />
              {i18nService.t('mcpLinked')}
            </span>
            <span className="absolute inset-0 inline-flex items-center justify-center px-[8px] opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
              {i18nService.t('mcpGoToChat')}
            </span>
          </button>
        ) : dingtalkExpired ? (
          <button
            type="button"
            onClick={() => handleInstallFromRegistry(entry)}
            disabled={connecting}
            className="px-[8px] py-1 text-xs rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500 hover:text-white dark:hover:bg-amber-500 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {i18nService.t('mcpDingtalkAuthExpired')}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => handleInstallFromRegistry(entry)}
            disabled={connecting}
            className="px-[8px] py-1 text-xs rounded-lg bg-primary/[0.12] dark:bg-surface text-primary hover:bg-primary dark:hover:bg-primary hover:text-white dark:border dark:border-primary transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {connecting ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 inline-block animate-spin rounded-full border-2 border-primary/30 border-t-[#294AFB] dark:border-white/20 dark:border-t-white" />
                {i18nService.t('mcpDingtalkConnecting')}
              </span>
            ) : (
              i18nService.t('mcpDingtalkConnect')
            )}
          </button>
        )}
        {options?.extra}
        {linked && options?.withReset && (
          <button
            type="button"
            onClick={() => handleResetDingtalkAuth()}
            disabled={isResettingDingtalk}
            title={i18nService.t('mcpDingtalkReset')}
            aria-label={i18nService.t('mcpDingtalkReset')}
            className="absolute -right-1.5 -top-1.5 z-10 inline-flex h-3 w-3 items-center justify-center rounded-full border border-border bg-surface text-secondary opacity-0 shadow-subtle transition-opacity group-hover/dingtalk-reset:opacity-100"
          >
            <XMarkIcon className="h-2 w-2" />
          </button>
        )}
      </div>
    );
  };

  /**
   * Listen for MCP bridge sync events from the main process.
   * Main process broadcasts syncStart/syncDone after server config changes.
   */
  const marketplaceCount = useMemo(
    () => isMarketplaceResolved ? dynamicRegistry.length : null,
    [dynamicRegistry, isMarketplaceResolved]
  );

  const customCount = useMemo(
    () => servers.filter(s => !s.isBuiltIn).length,
    [servers]
  );

  const tabClass = (tab: McpTab) =>
    `relative px-2.5 pb-2.5 pt-0.5 text-[13px] font-semibold transition-colors ${
      activeTab === tab
        ? 'text-foreground'
        : 'text-secondary hover:text-foreground'
    }`;

  const tabIndicatorClass = (tab: McpTab) =>
    `absolute bottom-[-1px] left-0 right-0 h-0.5 rounded-full transition-colors ${
      activeTab === tab ? 'bg-[var(--lobster-tab-indicator)]' : 'bg-transparent'
    }`;

  return (
    <div className="relative space-y-4">
      {actionError && (
        <ErrorMessage
          message={actionError}
          onClose={() => setActionError('')}
        />
      )}

      {/* Sticky toolbar: Description + Search + Tabs + Category pills */}
      <div
        data-skin-management-toolbar="true"
        className="sticky top-0 z-10 space-y-4 bg-background pb-4"
      >
        {/* Description */}
        <p className="text-sm text-secondary">
          {i18nService.t('mcpDescription')}
        </p>

        {/* Search */}
        <div className="flex items-center gap-3">
          <div className="relative flex-1">
            <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-secondary" />
            <input
              type="text"
              placeholder={i18nService.t('searchMcpServers')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-8 py-2 text-sm rounded-xl bg-surface text-foreground placeholder-secondary border border-border focus:outline-none focus:ring-2 focus:ring-primary"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  reportMcpAction('clear_search', {
                    source: 'mcp_manager',
                    activeTab,
                    activeCategory,
                    searchKeywordLength: searchQuery.trim().length,
                    resultCount: activeTab === 'marketplace'
                      ? filteredMarketplace.length
                      : activeTab === 'custom'
                        ? filteredCustom.length
                        : filteredInstalled.length,
                  });
                  setSearchQuery('');
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-secondary hover:text-primary transition-colors"
              >
                <XCircleIconSolid className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center border-b border-border">
          <button
            type="button"
            onClick={() => {
              reportMcpAction('tab_change', {
                source: 'mcp_manager',
                activeTab,
                targetTab: 'installed',
              });
              setActiveTab('installed');
            }}
            className={tabClass('installed')}
          >
            {i18nService.t('mcpInstalled')}
            {installedItems.length > 0 && (
              <span className="ml-1.5 rounded-full bg-surface-raised px-1.5 py-0.5 text-[10px] font-medium text-secondary">
                {installedItems.length}
              </span>
            )}
            <div className={tabIndicatorClass('installed')} />
          </button>
          <button
            type="button"
            onClick={() => {
              reportMcpAction('tab_change', {
                source: 'mcp_manager',
                activeTab,
                targetTab: 'marketplace',
              });
              setActiveTab('marketplace');
            }}
            className={tabClass('marketplace')}
          >
            {i18nService.t('mcpMarketplace')}
            {marketplaceCount !== null && marketplaceCount > 0 && (
              <span className="ml-1.5 rounded-full bg-surface-raised px-1.5 py-0.5 text-[10px] font-medium text-secondary">
                {marketplaceCount}
              </span>
            )}
            <div className={tabIndicatorClass('marketplace')} />
          </button>
          <button
            type="button"
            onClick={() => {
              reportMcpAction('tab_change', {
                source: 'mcp_manager',
                activeTab,
                targetTab: 'custom',
              });
              setActiveTab('custom');
            }}
            className={tabClass('custom')}
          >
            {i18nService.t('mcpCustom')}
            {customCount > 0 && (
              <span className="ml-1.5 rounded-full bg-surface-raised px-1.5 py-0.5 text-[10px] font-medium text-secondary">
                {customCount}
              </span>
            )}
            <div className={tabIndicatorClass('custom')} />
          </button>
        </div>

        {/* Category filter pills (Marketplace only) */}
        {activeTab === 'marketplace' && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {dynamicCategories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  reportMcpAction('category_change', {
                    source: 'mcp_manager',
                    activeTab,
                    activeCategory,
                    targetCategory: cat.id,
                    resultCount: filteredMarketplace.length,
                  });
                  setActiveCategory(cat.id);
                }}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  activeCategory === cat.id
                    ? 'bg-primary text-white'
                    : 'bg-surface-raised text-secondary hover:text-foreground'
                }`}
              >
                {(i18nService.getLanguage() === 'zh' ? cat.name_zh : cat.name_en) || i18nService.t(cat.key)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
      {/* ── Tab: Installed ──────────────────────────────── */}
      {activeTab === 'installed' && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
          {filteredInstalled.length === 0 ? (
            <div className="col-span-full text-center py-12 text-sm text-secondary">
              {i18nService.t('mcpNoInstalledServers')}
            </div>
          ) : (
            filteredInstalled.map((item) => {
              if (item.kind === 'registryGroup') {
                const groupName = getRegistryGroupName(item);
                const groupDescription = getRegistryGroupDescription(item);
                const groupTransportType = getRegistryGroupTransportType(item);
                const groupSummary = getRegistryGroupSummary(item);
                const groupEnabled = item.servers.some(server => server.enabled);
                return (
                  <div
                    key={item.id}
                    className="flex flex-col rounded-xl border border-border bg-surface p-4 shadow-subtle transition-all hover:border-primary/50 hover:shadow-card"
                  >
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                          <ConnectorIcon className="h-4 w-4 text-primary" />
                        </div>
                        <span className="text-sm font-medium text-foreground truncate">
                          {groupName}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <button
                          type="button"
                          onClick={() => handleRequestDeleteRegistry(
                            item.registryId,
                            groupName,
                            item.servers,
                            item.registryEntry,
                          )}
                          className="p-1 rounded-lg text-secondary hover:text-red-500 dark:hover:text-red-400 transition-colors"
                          title={i18nService.t('mcpUninstall')}
                        >
                          <TrashIcon className="h-3.5 w-3.5" />
                        </button>
                        {isDingtalkGroup(item) ? (
                          // 钉钉的连接状态由 A 轨扫码令牌决定，与 store 里的开关无关，
                          // 所以这张卡不给开关，只给「连接 / 已链接」（悬停可重置授权）。
                          item.registryEntry
                            ? renderDingtalkAffordance(item.registryEntry, { withReset: true })
                            : null
                        ) : (
                          <div
                            className={`w-9 h-5 rounded-full flex items-center transition-colors cursor-pointer flex-shrink-0 ${
                              groupEnabled ? 'bg-primary' : 'bg-gray-400 dark:bg-gray-600'
                            }`}
                            onClick={() => handleToggleRegistryEnabled(
                              item.registryId,
                              item.servers,
                              item.registryEntry,
                            )}
                          >
                            <div
                              className={`w-3.5 h-3.5 rounded-full bg-surface shadow-md transform transition-transform ${
                                groupEnabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                              }`}
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    <ClampedText text={groupDescription} className="text-[12px] leading-[22px] text-secondary mb-3" />

                    <div className="mt-auto flex items-center gap-2 text-[11px] text-secondary min-w-0">
                      {groupTransportType && (
                        <span className={`shrink-0 px-1.5 py-0.5 rounded font-medium ${TRANSPORT_BADGE_COLORS[groupTransportType] || ''}`}>
                          {groupTransportType}
                        </span>
                      )}
                      <span className="shrink-0 px-1.5 py-0.5 rounded bg-surface-raised">
                        {i18nService.t('mcpServersCount').replace('{count}', String(item.servers.length))}
                      </span>
                      {groupSummary && (
                        <>
                          <span className="shrink-0">·</span>
                          <span className="truncate min-w-0">{groupSummary}</span>
                        </>
                      )}
                    </div>
                  </div>
                );
              }
              const server = item.server;
              const registryEntry = getRegistryEntryForServer(server);
              const installedDescription = getInstalledDescription(server);
              const launchStatusLabel = getLaunchStatusLabel(server);
              return (
                <div
                  key={server.id}
                  className="flex flex-col rounded-xl border border-border bg-surface p-4 shadow-subtle transition-all hover:border-primary/50 hover:shadow-card"
                >
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                        <ConnectorIcon className="h-4 w-4 text-primary" />
                      </div>
                      <span className="text-sm font-medium text-foreground truncate">
                        {server.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenEditForm(server)}
                        className="p-1 rounded-lg text-secondary hover:text-primary dark:hover:text-primary transition-colors"
                        title={i18nService.t('editMcpServer')}
                      >
                        <EditIcon className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRequestDelete(server)}
                        className="p-1 rounded-lg text-secondary hover:text-red-500 dark:hover:text-red-400 transition-colors"
                        title={i18nService.t('deleteMcpServer')}
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                      </button>
                      <div
                        className={`w-9 h-5 rounded-full flex items-center transition-colors cursor-pointer flex-shrink-0 ${
                          server.enabled ? 'bg-primary' : 'bg-gray-400 dark:bg-gray-600'
                        }`}
                        onClick={() => handleToggleEnabled(server.id)}
                      >
                        <div
                          className={`w-3.5 h-3.5 rounded-full bg-surface shadow-md transform transition-transform ${
                            server.enabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                          }`}
                        />
                      </div>
                    </div>
                  </div>

                  <ClampedText text={installedDescription} className="text-[12px] leading-[22px] text-secondary mb-3" />

                  <div className="mt-auto flex items-center gap-2 text-[11px] text-secondary min-w-0">
                    <span className={`shrink-0 px-1.5 py-0.5 rounded font-medium ${TRANSPORT_BADGE_COLORS[server.transportType] || ''}`}>
                      {server.transportType}
                    </span>
                    {launchStatusLabel && (
                      <span
                        className={`shrink-0 px-1.5 py-0.5 rounded font-medium ${getLaunchStatusClass(server)}`}
                        title={server.launchResolution?.error || ''}
                      >
                        {launchStatusLabel}
                      </span>
                    )}
                    {server.launchResolution?.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => handleRetryLaunchResolution(server.id)}
                        className="shrink-0 px-1.5 py-0.5 rounded bg-surface-raised text-primary hover:bg-primary/10 transition-colors"
                      >
                        {i18nService.t('mcpLaunchRetry')}
                      </button>
                    )}
                    {server.transportType === 'stdio' && server.command && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="truncate min-w-0">{getStdioCommandSummary(server.command, server.args)}</span>
                      </>
                    )}
                    {(server.transportType === 'sse' || server.transportType === 'http') && server.url && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="truncate min-w-0">{server.url}</span>
                      </>
                    )}
                    {registryEntry?.requiredEnvKeys && registryEntry.requiredEnvKeys.length > 0 && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="shrink-0 text-amber-500 dark:text-amber-400">
                          {registryEntry.requiredEnvKeys.length} key{registryEntry.requiredEnvKeys.length > 1 ? 's' : ''}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ── Tab: Marketplace ────────────────────────────── */}
      {activeTab === 'marketplace' && (
        <div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
            {filteredMarketplace.length === 0 ? (
              <div className="col-span-full text-center py-12 text-sm text-secondary">
                {i18nService.t('noMcpServersAvailable')}
              </div>
            ) : (
              filteredMarketplace.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-col rounded-xl border border-border bg-surface p-4 shadow-subtle transition-all hover:border-primary/50 hover:shadow-card"
                >
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                        <ConnectorIcon className="h-4 w-4 text-primary" />
                      </div>
                      <span className="text-sm font-medium text-foreground truncate">
                        {entry.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      {isDingtalkRegistryEntry(entry) ? (
                        // 钉钉的安装与连接是两个动作：市场里只负责「安装 / 已安装」，
                        // 安装（落进 store）后这里就只剩一个静态的「已安装」标签——
                        // 连接（扫码）与它的全部 hover 交互都在「已安装」tab 那张卡上，
                        // 不在市场里重复一遍。
                        dingtalkInstalled ? (
                          <span className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-medium rounded-lg text-green-600 dark:text-green-400 bg-green-500/10">
                            <CheckCircleIcon className="h-3.5 w-3.5" />
                            {i18nService.t('mcpInstalled')}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleInstallDingtalkConnector(entry)}
                            disabled={isInstallingDingtalk}
                            className="px-[8px] py-1 text-xs rounded-lg bg-primary/[0.12] dark:bg-surface text-primary hover:bg-primary dark:hover:bg-primary hover:text-white dark:border dark:border-primary transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                          >
                            {isInstallingDingtalk ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span className="h-3 w-3 inline-block animate-spin rounded-full border-2 border-primary/30 border-t-[#294AFB] dark:border-white/20 dark:border-t-white" />
                                {i18nService.t('mcpInstalling')}
                              </span>
                            ) : (
                              i18nService.t('mcpInstall')
                            )}
                          </button>
                        )
                      ) : isEntryLinked(entry) ? (
                        isOAuthRegistryEntry(entry) ? (
                          <button
                            type="button"
                            onClick={() => onOpenAgentConversation?.()}
                            className="group relative inline-flex items-center gap-1 px-[8px] py-1 text-xs font-medium rounded-lg text-green-600 dark:text-green-400 bg-green-500/10 hover:bg-primary hover:text-white transition-colors"
                          >
                            <span className="inline-flex items-center gap-1 group-hover:opacity-0 transition-opacity">
                              <CheckCircleIcon className="h-3.5 w-3.5" />
                              {i18nService.t('mcpLinked')}
                            </span>
                            <span className="absolute inset-0 inline-flex items-center justify-center px-[8px] opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
                              {i18nService.t('mcpGoToChat')}
                            </span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-medium rounded-lg text-green-600 dark:text-green-400 bg-green-500/10">
                            <CheckCircleIcon className="h-3.5 w-3.5" />
                            {i18nService.t('mcpInstalled')}
                          </span>
                        )
                      ) : isOAuthRegistryEntry(entry) ? (
                        <button
                          type="button"
                          onClick={() => handleInstallFromRegistry(entry)}
                          disabled={connectingRegistryId === entry.id}
                          className="px-[8px] py-1 text-xs rounded-lg bg-primary/[0.12] dark:bg-surface text-primary hover:bg-primary dark:hover:bg-primary hover:text-white dark:border dark:border-primary transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          {connectingRegistryId === entry.id ? (
                            <span className="inline-flex items-center gap-1.5">
                              <span className="h-3 w-3 inline-block animate-spin rounded-full border-2 border-primary/30 border-t-[#294AFB] dark:border-white/20 dark:border-t-white" />
                              {i18nService.t('mcpQichachaConnecting')}
                            </span>
                          ) : (
                            i18nService.t('mcpQichachaConnect')
                          )}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleInstallFromRegistry(entry)}
                          className="px-[8px] py-1 text-xs rounded-lg bg-primary/[0.12] dark:bg-surface text-primary hover:bg-primary dark:hover:bg-primary hover:text-white dark:border dark:border-primary transition-colors"
                        >
                          {i18nService.t('mcpInstall')}
                        </button>
                      )}
                    </div>
                  </div>

                  <ClampedText text={getRegistryEntryDescription(entry)} className="text-[12px] leading-[22px] text-secondary mb-3" />

                  <div className="mt-auto flex items-center gap-2 text-[11px] text-secondary min-w-0">
                    <span className={`shrink-0 px-1.5 py-0.5 rounded font-medium ${TRANSPORT_BADGE_COLORS[entry.transportType] || ''}`}>
                      {entry.transportType}
                    </span>
                    <span className="shrink-0">·</span>
                    <span className="truncate min-w-0">{getStdioCommandSummary(entry.command, entry.defaultArgs)}</span>
                    {entry.requiredEnvKeys && entry.requiredEnvKeys.length > 0 && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="shrink-0 text-amber-500 dark:text-amber-400">
                          {entry.requiredEnvKeys.length} key{entry.requiredEnvKeys.length > 1 ? 's' : ''}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ── Tab: Custom ─────────────────────────────────── */}
      {activeTab === 'custom' && (
        <div className="space-y-6">
          {/* Custom servers grid (server cards + trailing add button) */}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
            {filteredCustom.map((server) => {
              const launchStatusLabel = getLaunchStatusLabel(server);
              return (
                <div
                  key={server.id}
                  className="flex flex-col rounded-xl border border-border bg-surface p-4 shadow-subtle transition-all hover:border-primary/50 hover:shadow-card"
                >
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                        <ConnectorIcon className="h-4 w-4 text-primary" />
                      </div>
                      <span className="text-sm font-medium text-foreground truncate">
                        {server.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenEditForm(server)}
                        className="p-1 rounded-lg text-secondary hover:text-primary dark:hover:text-primary transition-colors"
                        title={i18nService.t('editMcpServer')}
                      >
                        <EditIcon className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRequestDelete(server)}
                        className="p-1 rounded-lg text-secondary hover:text-red-500 dark:hover:text-red-400 transition-colors"
                        title={i18nService.t('deleteMcpServer')}
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                      </button>
                      <div
                        className={`w-9 h-5 rounded-full flex items-center transition-colors cursor-pointer flex-shrink-0 ${
                          server.enabled ? 'bg-primary' : 'bg-gray-400 dark:bg-gray-600'
                        }`}
                        onClick={() => handleToggleEnabled(server.id)}
                      >
                        <div
                          className={`w-3.5 h-3.5 rounded-full bg-surface shadow-md transform transition-transform ${
                            server.enabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                          }`}
                        />
                      </div>
                    </div>
                  </div>

                  <ClampedText text={server.description || getTransportSummary(server)} className="text-[12px] leading-[22px] text-secondary mb-3" />

                  <div className="mt-auto flex items-center gap-2 text-[11px] text-secondary min-w-0">
                    <span className={`shrink-0 px-1.5 py-0.5 rounded font-medium ${TRANSPORT_BADGE_COLORS[server.transportType] || ''}`}>
                      {server.transportType}
                    </span>
                    {launchStatusLabel && (
                      <span
                        className={`shrink-0 px-1.5 py-0.5 rounded font-medium ${getLaunchStatusClass(server)}`}
                        title={server.launchResolution?.error || ''}
                      >
                        {launchStatusLabel}
                      </span>
                    )}
                    {server.launchResolution?.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => handleRetryLaunchResolution(server.id)}
                        className="shrink-0 px-1.5 py-0.5 rounded bg-surface-raised text-primary hover:bg-primary/10 transition-colors"
                      >
                        {i18nService.t('mcpLaunchRetry')}
                      </button>
                    )}
                    {server.transportType === 'stdio' && server.command && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="truncate min-w-0">{server.command}</span>
                      </>
                    )}
                    {(server.transportType === 'sse' || server.transportType === 'http') && server.url && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="truncate min-w-0">{server.url}</span>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
            {/* Add custom server card (kept last so existing servers lead) */}
            <button
              type="button"
              onClick={handleOpenCreateForm}
              className="flex min-h-[120px] items-center justify-center gap-1 rounded-xl border border-dashed border-border text-sm text-secondary transition-colors hover:border-primary/50 hover:bg-primary/10 hover:text-primary"
            >
              + {i18nService.t('addMcpServer')}
            </button>
          </div>
        </div>
      )}
      </div>

      {/* 钉钉两轨连接全失败弹窗：A轨扫码 + B轨dws授权都没通时的强提示，
          给用户原因和下一步动作，别让卡片卡在"未链接"上毫无解释。 */}
      {dingtalkConnectFailed && (
        <Modal
          onClose={() => setDingtalkConnectFailed('')}
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
          className="w-full max-w-sm mx-4 rounded-2xl bg-surface border border-border shadow-2xl p-5"
        >
          <div className="text-lg font-semibold text-foreground">钉钉连接失败</div>
          <p className="mt-2 text-xs text-secondary whitespace-pre-wrap leading-5">
            {dingtalkConnectFailed}
          </p>
          <div className="mt-4 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setDingtalkConnectFailed('')}
              className="px-3 py-1.5 text-xs rounded-lg bg-primary text-white hover:bg-primary/90 transition-colors"
            >
              知道了
            </button>
          </div>
        </Modal>
      )}

      {/* Delete confirmation modal */}
      {pendingDelete && (
        <Modal onClose={handleCancelDelete} overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/60" className="w-full max-w-sm mx-4 rounded-2xl bg-surface border border-border shadow-2xl p-5">
            <div className="text-lg font-semibold text-foreground">
              {pendingDelete.kind === 'registryGroup'
                ? i18nService.t('mcpUninstall')
                : i18nService.t('deleteMcpServer')}
            </div>
            <p className="mt-2 text-sm text-secondary">
              {(pendingDelete.kind === 'registryGroup'
                ? i18nService.t('mcpRegistryDeleteConfirm')
                : i18nService.t('mcpDeleteConfirm')).replace('{name}', pendingDelete.name)}
            </p>
            {actionError && (
              <div className="mt-3 text-xs text-red-500">
                {actionError}
              </div>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleCancelDelete}
                disabled={isDeleting}
                className="px-3 py-1.5 text-xs rounded-lg border border-border text-secondary hover:bg-surface-raised transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={isDeleting}
                className="px-3 py-1.5 text-xs rounded-lg bg-red-500 text-white hover:bg-red-600 dark:bg-red-500 dark:hover:bg-red-400 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {i18nService.t('confirmDelete')}
              </button>
            </div>
        </Modal>
      )}

      {/* Edit / Registry-install form modal */}
      <McpServerFormModal
        isOpen={isFormOpen}
        server={editingServer}
        registryEntry={installingRegistry}
        existingNames={existingNames}
        onClose={handleCloseForm}
        onSave={handleSaveForm}
        onImportJson={handleImportJsonServers}
      />
    </div>
  );
};

export default McpManager;
