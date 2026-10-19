import type { McpDingtalkDwsInfo } from '../types/electron';
import type { DingtalkDiagnosticsResult } from '../../shared/diagnostics/constants';
import { McpCategory, McpMarketplaceCategoryInfo, McpMarketplaceServer, McpRegistryEntry, McpServerConfig, McpServerFormData } from '../types/mcp';
import { LogReporterAction, reportYdAnalyzer } from './logReporter';

/**
 * Convert remote marketplace server data to McpRegistryEntry format.
 */
function convertMarketplaceToRegistry(
  servers: McpMarketplaceServer[],
): McpRegistryEntry[] {
  return servers.map((s) => ({
    id: s.id,
    name: s.name,
    name_zh: s.name_zh,
    icon: s.icon,
    descriptionKey: '',
    description_zh: s.description_zh,
    description_en: s.description_en,
    category: s.category as McpCategory,
    categoryKey: '',
    transportType: s.transportType as McpRegistryEntry['transportType'],
    command: s.command,
    defaultArgs: s.defaultArgs,
    requiredEnvKeys: s.requiredEnvKeys,
    optionalEnvKeys: s.optionalEnvKeys,
    kind: s.kind,
  }));
}

/**
 * Last successful marketplace payload, kept so the page's first frame renders
 * the same localized names and entries as the eventual fetch — without it the
 * grid mounts on the bundled English-only registry and visibly renames itself
 * a few seconds later.
 */
const MARKETPLACE_CACHE_KEY = 'mcpMarketplaceCache.v1';

interface MarketplaceCachePayload {
  servers: McpMarketplaceServer[];
  categories: McpMarketplaceCategoryInfo[];
}

function readMarketplaceCache(): MarketplaceCachePayload | null {
  try {
    const raw = window.localStorage.getItem(MARKETPLACE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MarketplaceCachePayload;
    if (!Array.isArray(parsed?.servers) || !Array.isArray(parsed?.categories)) return null;
    return parsed;
  } catch {
    // localStorage unavailable or the cache is corrupt; fetch will repopulate.
    return null;
  }
}

function writeMarketplaceCache(payload: MarketplaceCachePayload): void {
  try {
    window.localStorage.setItem(MARKETPLACE_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Cache is an optimization only; failing to persist must not break fetch.
  }
}

function getMcpAnalyticsSource(server: McpServerConfig): string {
  if (server.isBuiltIn) return 'built_in';
  if (server.registryId) return 'marketplace';
  return 'custom';
}

class McpService {
  private servers: McpServerConfig[] = [];
  private initialized = false;

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.loadServers();
    this.initialized = true;
  }

  async loadServers(): Promise<McpServerConfig[]> {
    try {
      const result = await window.electron.mcp.list();
      if (result.success && result.servers) {
        this.servers = result.servers;
      } else {
        this.servers = [];
      }
      return this.servers;
    } catch (error) {
      console.error('Failed to load MCP servers:', error);
      this.servers = [];
      return this.servers;
    }
  }

  async createServer(data: McpServerFormData): Promise<{ success: boolean; servers?: McpServerConfig[]; error?: string }> {
    try {
      const result = await window.electron.mcp.create(data);
      if (result.success && result.servers) {
        this.servers = result.servers;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create MCP server';
      console.error('Failed to create MCP server:', error);
      return { success: false, error: message };
    }
  }

  async updateServer(id: string, data: Partial<McpServerFormData>): Promise<{ success: boolean; servers?: McpServerConfig[]; error?: string }> {
    try {
      const result = await window.electron.mcp.update(id, data);
      if (result.success && result.servers) {
        this.servers = result.servers;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update MCP server';
      console.error('Failed to update MCP server:', error);
      return { success: false, error: message };
    }
  }

  async deleteServer(id: string): Promise<{ success: boolean; servers?: McpServerConfig[]; error?: string }> {
    try {
      const result = await window.electron.mcp.delete(id);
      if (result.success && result.servers) {
        this.servers = result.servers;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete MCP server';
      console.error('Failed to delete MCP server:', error);
      return { success: false, error: message };
    }
  }

  async deleteByRegistryId(registryId: string): Promise<{ success: boolean; servers?: McpServerConfig[]; error?: string }> {
    try {
      const result = await window.electron.mcp.deleteByRegistryId(registryId);
      if (result.success && result.servers) {
        this.servers = result.servers;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete MCP registry servers';
      console.error('Failed to delete MCP registry servers:', error);
      return { success: false, error: message };
    }
  }

  async setServerEnabled(id: string, enabled: boolean): Promise<McpServerConfig[]> {
    try {
      const previousServer = this.servers.find(server => server.id === id);
      const result = await window.electron.mcp.setEnabled({ id, enabled });
      if (result.success && result.servers) {
        this.servers = result.servers;
        const updatedServer = this.servers.find(server => server.id === id) ?? previousServer;
        if (enabled && previousServer?.enabled !== true && updatedServer) {
          void reportYdAnalyzer({
            action: LogReporterAction.McpEnabled,
            mcpId: updatedServer.id,
            mcpName: updatedServer.name,
            mcpSource: getMcpAnalyticsSource(updatedServer),
            registryId: updatedServer.registryId,
            transportType: updatedServer.transportType,
            isBuiltIn: updatedServer.isBuiltIn,
          });
        }
        return this.servers;
      }
      throw new Error(result.error || 'Failed to update MCP server');
    } catch (error) {
      console.error('Failed to update MCP server:', error);
      throw error;
    }
  }

  async setRegistryEnabled(registryId: string, enabled: boolean): Promise<McpServerConfig[]> {
    try {
      const result = await window.electron.mcp.setEnabledByRegistryId({ registryId, enabled });
      if (result.success && result.servers) {
        this.servers = result.servers;
        return this.servers;
      }
      throw new Error(result.error || 'Failed to update MCP registry servers');
    } catch (error) {
      console.error('Failed to update MCP registry servers:', error);
      throw error;
    }
  }

  async retryLaunchResolution(id: string): Promise<{ success: boolean; servers?: McpServerConfig[]; error?: string }> {
    try {
      const result = await window.electron.mcp.retryLaunchResolution(id);
      if (result.success && result.servers) {
        this.servers = result.servers;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to retry MCP launch resolution';
      console.error('Failed to retry MCP launch resolution:', error);
      return { success: false, error: message };
    }
  }

  async connectQichacha(): Promise<{ success: boolean; servers?: McpServerConfig[]; error?: string }> {
    try {
      const result = await window.electron.mcp.connectQichacha();
      if (result.success && result.servers) {
        this.servers = result.servers;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to connect Qichacha MCP';
      console.error('Failed to connect Qichacha MCP:', error);
      return { success: false, error: message };
    }
  }

  async installDingtalk(): Promise<{ success: boolean; servers?: McpServerConfig[]; error?: string }> {
    try {
      const result = await window.electron.mcp.installDingtalk();
      if (result.success && result.servers) {
        this.servers = result.servers;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to install DingTalk connector';
      console.error('Failed to install DingTalk connector:', error);
      return { success: false, error: message };
    }
  }

  async connectDingtalk(): Promise<{ success: boolean; cancelled?: boolean; servers?: McpServerConfig[]; error?: string; patGranted?: boolean; dws?: McpDingtalkDwsInfo }> {
    try {
      const result = await window.electron.mcp.connectDingtalk();
      if (result.success && result.servers) {
        this.servers = result.servers;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to connect DingTalk MCP';
      console.error('Failed to connect DingTalk MCP:', error);
      return { success: false, error: message };
    }
  }

  async connectDingtalkCli(): Promise<{
    success: boolean;
    authenticated?: boolean;
    code?: 'no_dws' | 'timeout' | 'error';
    message?: string;
  }> {
    try {
      return await window.electron.mcp.connectDingtalkCli();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to start DingTalk CLI login';
      console.error('Failed to start DingTalk CLI login:', error);
      return { success: false, code: 'error', message };
    }
  }

  async dingtalkAuthStatus(): Promise<{
    success: boolean;
    authenticated: boolean;
    serverProbe?: 'connected' | 'revoked' | 'unknown' | 'none';
    revoked?: boolean;
    dwsAuthenticated?: boolean;
    /** 账号信息来源：app=应用内扫码，cli=本机 dws CLI，none=都没有。仅供诊断，
     *  不参与卡片的状态判定（卡片状态只认 A 轨）。 */
    source?: 'app' | 'cli' | 'none';
    corpId?: string;
    corpName?: string;
    userId?: string;
    userName?: string;
    expiresAt?: string;
    refreshExpiresAt?: string;
    expired?: boolean;
    /** 引擎侧是否真的注入了 dingtalk-mcp-gateway。false = 引擎里没有钉钉工具
     *  （tool_search 搜不到 dingtalk_*），卡片一律按未连接处理——本地凭证有效
     *  只说明扫过码，不说明引擎拿到了工具。undefined = 本进程还没同步过（未知）。 */
    engineInjected?: boolean;
    /** 未注入的原因：no-local-token=没扫码/refresh 过期 / no-callback-url=桥服务
     *  未就绪 / resolve-failed=服务器描述解析失败（MCP SDK 缺失）/ injected=已注入。 */
    engineInjectReason?: 'injected' | 'no-callback-url' | 'no-local-token' | 'resolve-failed';
    error?: string;
  }> {
    try {
      return await window.electron.mcp.dingtalkAuthStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to query DingTalk auth status';
      console.error('Failed to query DingTalk auth status:', error);
      return { success: false, authenticated: false, error: message };
    }
  }

  async dingtalkDiagnostics(): Promise<DingtalkDiagnosticsResult> {
    return window.electron.mcp.dingtalkDiagnostics();
  }

  /**
   * 重置钉钉授权（连接器卡片右上角「重置」）。
   * 只清钉钉自己的两条链路凭证（A 轨应用内令牌 + B 轨 dws 令牌），
   * 其他连接器/登录态不受影响。返回清理后的校验回读结果。
   */
  async resetDingtalkAuth(): Promise<{
    success: boolean;
    aTrackAuthenticated?: boolean;
    dwsAuthenticated?: boolean;
    dws?: { loggedOut: boolean; removedLegacyToken: boolean; message: string };
    error?: string;
  }> {
    try {
      return await window.electron.mcp.resetDingtalkAuth();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to reset DingTalk authorization';
      console.error('Failed to reset DingTalk authorization:', error);
      return { success: false, error: message };
    }
  }

  onChanged(callback: () => void): () => void {
    return window.electron.mcp.onChanged(callback);
  }

  getServers(): McpServerConfig[] {
    return this.servers;
  }

  getEnabledServers(): McpServerConfig[] {
    return this.servers.filter(s => s.enabled);
  }

  getServerById(id: string): McpServerConfig | undefined {
    return this.servers.find(s => s.id === id);
  }

  async fetchMarketplace(): Promise<{
    registry: McpRegistryEntry[];
    categories: McpMarketplaceCategoryInfo[];
  } | null> {
    try {
      const result = await window.electron.mcp.fetchMarketplace();
      if (result.success && result.data) {
        writeMarketplaceCache(result.data);
        const registry = convertMarketplaceToRegistry(result.data.servers);
        return { registry, categories: result.data.categories };
      }
      return null;
    } catch (error) {
      console.error('Failed to fetch MCP marketplace:', error);
      return null;
    }
  }

  /** Cached copy of the last fetch, already converted; null on first run. */
  getCachedMarketplace(): {
    registry: McpRegistryEntry[];
    categories: McpMarketplaceCategoryInfo[];
  } | null {
    const cached = readMarketplaceCache();
    if (!cached) return null;
    return {
      registry: convertMarketplaceToRegistry(cached.servers),
      categories: cached.categories,
    };
  }
}

export const mcpService = new McpService();
