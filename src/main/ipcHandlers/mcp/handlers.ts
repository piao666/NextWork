import { app, BrowserWindow, ipcMain } from 'electron';
import { existsSync } from 'fs';
import https from 'https';

import { DingtalkDiagnosticsIpcChannel } from '../../../shared/diagnostics/constants';
import { DINGTALK_REGISTRY_ID, McpIpcChannel } from '../../../shared/mcp/constants';
import { normalizeMcpServerUrlInput } from '../../../shared/mcp/url';
import { coworkLog } from '../../libs/coworkLogger';
import { collectDingtalkDiagnostics } from '../../libs/dingtalkDiagnostics';
import { type DingtalkDwsResetResult, ensureDingtalkDws, ensureDingtalkDwsAuth, getDingtalkDwsAuth, getDwsBinaryPath, getPathDwsVersion, resetDingtalkDwsAuth, runDingtalkCliLogin } from '../../libs/dingtalkDwsInstall';
import { nodeLaunchMissingScript } from '../../libs/nodeScriptGuard';
import type { OpenClawConfigImpact } from '../../libs/openclawConfigImpact';
import {
  DINGTALK_AUTH_CANCELLED,
  getDingtalkAuthStatus,
  probeDingtalkServerAuth,
  startDingtalkLogin,
} from '../../mcp/dingtalkMcpAuth';
import { clearDingtalkToken, hasDingtalkToken, loadDingtalkToken } from '../../mcp/dingtalkTokenStore';
import type { McpRuntime } from '../../mcp/mcpRuntime';
import type { McpServerFormData, McpStore } from '../../mcp/mcpStore';
import { startQichachaMcpApiKeyLogin } from '../../mcp/qichachaMcpAuth';

export interface McpHandlerDeps {
  getMcpRuntime: () => McpRuntime;
  syncOpenClawConfig: (options: {
    reason: string;
    restartGatewayIfRunning?: boolean;
    expectedImpact?: OpenClawConfigImpact;
  }) => Promise<{ success: boolean; changed: boolean }>;
}

function fetchText(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 10000 }, res => {
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`));
        res.resume();
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => resolve(body));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

function syncMcpConfig(
  syncOpenClawConfig: McpHandlerDeps['syncOpenClawConfig'],
  reason: string,
): void {
  // 不传 expectedImpact（= None）：引擎 reload 表（openclaw/src/gateway/config-reload-plan.ts）
  // 里 mcp 段整体是 hot（dispose-mcp-runtimes），agents.defaults.sessionStore / agents.defaults
  // 也是 hot——全表唯一 restart 的 MCP 相关段是 mcp.apps（专用 HTTP listener），本文件所有
  // 路径都不写它。此前固定传 Restart 与 10-28 工坊病灶同款：`expectedImpact: Restart` 的
  // 真实语义是「换网关进程」，不是「确保引擎拿最新配置」——2026-11-02 dingtalk-mcp-connected
  // 现场即其爆雷形态：首次同步 changed=true + expectedRestart=true → needsHardRestart →
  // 长任务 defer → 5 分钟硬超时穿透守卫强杀健康网关（SIGTERM 掐 2 条在跑轮次）。
  // 判据：sync 实录 restartImpact=none 时，MCP 变更全部是 hot 段，热下发
  // （config.set / 文件监听 + dispose-mcp-runtimes）就正面收敛，无需整网关换进程。
  // 验收：MCP 路径 sync 日志零 `RESTART DEFERRED` / `max wait exceeded` / `gateway teardown`。
  syncOpenClawConfig({
    reason,
  }).catch(err =>
    console.error('[MCP] config sync error:', err),
  );
}

function normalizeMcpServerInput(data: Partial<McpServerFormData>): Partial<McpServerFormData> {
  if (
    (data.transportType === 'sse' || data.transportType === 'http')
    && data.url !== undefined
  ) {
    const normalized = normalizeMcpServerUrlInput(data.url);
    if (!normalized.ok) {
      throw new Error('MCP server URL must be an absolute HTTP or HTTPS URL.');
    }
    return { ...data, url: normalized.url };
  }
  // [2026-11-11 W1-2] stdio 保存期校验：node 家族命令必须带主脚本参数。1111 现场
  // 「委屈」（command=node, args=[]）真实落地过——运行期的兜底（mcpRuntime 跳过
  // 注入 / mcpServerManager 拒绝启动）只止损，这里把坏配置挡在源头。
  if (data.transportType === 'stdio') {
    const command = (data.command || '').trim();
    if (command && nodeLaunchMissingScript(command, data.args || [])) {
      throw new Error(
        'Node 命令需要主脚本参数：当前配置（args 为空或全是选项）会让 node 进程把 STDIN '
        + '当程序源读取，永远建立不了 MCP 连接。请在参数里提供脚本路径，例如 '
        + 'command=node、args=["server.js"]。',
      );
    }
  }
  return data;
}

const QICHACHA_REGISTRY_ID = 'qichacha';

const QICHACHA_MCP_SERVERS: Array<{
  name: string;
  description: string;
  url: string;
}> = [
  {
    name: 'qcc-company',
    description: 'Qichacha company data MCP server',
    url: 'https://agent.qcc.com/mcp/company/stream',
  },
  {
    name: 'qcc-risk',
    description: 'Qichacha risk data MCP server',
    url: 'https://agent.qcc.com/mcp/risk/stream',
  },
  {
    name: 'qcc-ipr',
    description: 'Qichacha intellectual property data MCP server',
    url: 'https://agent.qcc.com/mcp/ipr/stream',
  },
  {
    name: 'qcc-operation',
    description: 'Qichacha operation data MCP server',
    url: 'https://agent.qcc.com/mcp/operation/stream',
  },
  {
    name: 'qcc-executive',
    description: 'Qichacha executive data MCP server',
    url: 'https://agent.qcc.com/mcp/executive/stream',
  },
  {
    name: 'qcc-history',
    description: 'Qichacha historical archive data MCP server',
    url: 'https://agent.qcc.com/mcp/history/stream',
  },
];

function buildQichachaServerData(
  server: typeof QICHACHA_MCP_SERVERS[number],
  apiKey: string,
): McpServerFormData {
  return {
    name: server.name,
    description: server.description,
    transportType: 'http',
    url: server.url,
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    isBuiltIn: true,
    registryId: QICHACHA_REGISTRY_ID,
  };
}

/**
 * 保证 store 里存在钉钉那条「已安装」标记记录（幂等）。市场点「安装」和扫码连接
 * 成功两条路都会调用它——后者是给「安装」功能上线前就连接过的机器、以及从老版本
 * 升级上来的用户兜底，否则他们已链接却在「已安装」tab 看不到钉钉。
 *
 * 展示名/描述由渲染端的本地 registry 条目提供（「已安装」tab 按 registryId 分组后
 * 用 entry 的名称与多语言描述渲染），这里的 name 只是兜底。command/url 是占位值：
 * 这条记录在 mcpRuntime.getResolvedServers 里被跳过，不会进引擎配置（钉钉真正的
 * server 是按 A 轨令牌现算注入的 dingtalk-mcp-gateway）。
 */
function ensureDingtalkConnectorRecord(store: McpStore): void {
  const exists = store
    .listServers()
    .some(server => server.registryId === DINGTALK_REGISTRY_ID);
  if (exists) return;
  store.createServer({
    name: '钉钉',
    description: '',
    transportType: 'http',
    url: 'dingtalk-mcp',
    isBuiltIn: true,
    registryId: DINGTALK_REGISTRY_ID,
  });
}

export function registerMcpHandlers(deps: McpHandlerDeps): void {
  const { getMcpRuntime, syncOpenClawConfig } = deps;

  /**
   * 钉钉的「重置授权」与「卸载连接器」是同一个动作：把本机两条链路的授权数据一次清干净。
   *   A 轨 = <userData>/dingtalk-token.enc —— clearDingtalkToken 只 unlink 这一个文件；
   *   B 轨 = dws 自己的令牌存储（dws auth logout + 旧版 ~/.dws/.data）。
   * 登录态、其他连接器配置（mcpStore）、技能、云端缓存一概不动。
   *
   * 卸载必须走这里，不能只删 store 里那条标记记录：记录删了、A 轨令牌还在，
   * 渲染端「已链接但没记录」的自愈逻辑会立刻把记录补回来（用户看到的就是
   * 「删了还在」）；引擎侧也会继续按令牌注入 dingtalk-mcp-gateway，
   * 界面卸载了、对话里钉钉工具却还活着。
   *
   * 回读校验：清完立刻重新探测，把**真实**状态交给调用方，不做假定。
   */
  const disconnectDingtalkAuthTracks = async (reason: string) => {
    // 三步各自容错：清 A 轨令牌 → 登出 B 轨 dws → 重算引擎配置。任何一步失败都
    // 只记账、**不抛出**。因为「卸载连接器」那条路在调这里之前就把 store 里那条
    // 记录删掉了：若这里把异常抛出去，DeleteByRegistryId 的 catch 会把整个响应
    // 判成 success:false，渲染端于是认为「没删掉」、把卡片放回「已安装」，用户
    // 只能再点一次删除（客户看到的就是「一个删除要删两次」）。失败如实写日志，
    // 并由下面的回读校验把真实状态透出。
    try {
      clearDingtalkToken();
    } catch (error) {
      coworkLog(
        'ERROR',
        'dingtalk-connect',
        `${reason}：清 A 轨令牌失败（已跳过，不影响本次卸载/重置的结论）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    let dwsReset: DingtalkDwsResetResult;
    try {
      dwsReset = await resetDingtalkDwsAuth();
    } catch (error) {
      dwsReset = {
        loggedOut: false,
        removedLegacyToken: false,
        message: `dws 登出调用异常：${error instanceof Error ? error.message : String(error)}`,
      };
      coworkLog('ERROR', 'dingtalk-connect', `${reason}：${dwsReset.message}`);
    }
    // 重算配置：A 轨没了就不再注入 dingtalk-mcp-gateway，引擎侧钉钉工具随即消失。
    try {
      syncMcpConfig(syncOpenClawConfig, reason);
    } catch (error) {
      coworkLog(
        'ERROR',
        'dingtalk-connect',
        `${reason}：重算引擎配置失败（授权已清，下次配置同步会再对齐）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const aAfter = getDingtalkAuthStatus();
    const dwsAfter = getDingtalkDwsAuth();
    coworkLog(
      'INFO',
      'dingtalk-connect',
      `${reason}：A轨令牌已清 → 校验 authenticated=${aAfter.authenticated} | B轨 ${dwsReset.message} → 校验 authenticated=${dwsAfter.authenticated}`,
    );
    return {
      aTrackAuthenticated: aAfter.authenticated,
      dwsAuthenticated: dwsAfter.authenticated,
      dws: dwsReset,
    };
  };

  ipcMain.handle(McpIpcChannel.List, () => {
    try {
      const servers = getMcpRuntime().getStore().listServers();
      return { success: true, servers };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list MCP servers',
      };
    }
  });

  ipcMain.handle(
    McpIpcChannel.Create,
    async (
      _event,
      data: {
        name: string;
        description: string;
        transportType: string;
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        url?: string;
        headers?: Record<string, string>;
      },
    ) => {
      try {
        const mcpRuntime = getMcpRuntime();
        const normalizedData = normalizeMcpServerInput(data as McpServerFormData) as McpServerFormData;
        const server = mcpRuntime.getStore().createServer(normalizedData);
        if (server.enabled) {
          mcpRuntime.ensureLaunchResolution(server.id, 'mcp-server-created');
        }
        const servers = mcpRuntime.getStore().listServers();
        syncMcpConfig(syncOpenClawConfig, 'mcp-server-created');
        return { success: true, servers };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to create MCP server',
        };
      }
    },
  );

  ipcMain.handle(
    McpIpcChannel.Update,
    async (
      _event,
      id: string,
      data: {
        name?: string;
        description?: string;
        transportType?: string;
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        url?: string;
        headers?: Record<string, string>;
      },
    ) => {
      try {
        const mcpRuntime = getMcpRuntime();
        const normalizedData = normalizeMcpServerInput(data as Partial<McpServerFormData>);
        const server = mcpRuntime.getStore().updateServer(id, normalizedData);
        if (server?.enabled) {
          mcpRuntime.ensureLaunchResolution(server.id, 'mcp-server-updated');
        }
        const servers = mcpRuntime.getStore().listServers();
        syncMcpConfig(syncOpenClawConfig, 'mcp-server-updated');
        return { success: true, servers };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update MCP server',
        };
      }
    },
  );

  ipcMain.handle(McpIpcChannel.Delete, async (_event, id: string) => {
    try {
      const mcpRuntime = getMcpRuntime();
      const store = mcpRuntime.getStore();
      // 删之前先认一下删的是不是钉钉那条标记记录：是的话删完要连带断两轨授权，
      // 否则记录会被渲染端自愈逻辑补回来、引擎侧也仍在注入钉钉工具。
      const target = store.listServers().find(server => server.id === id);
      store.deleteServer(id);
      const servers = store.listServers();
      if (target?.registryId === DINGTALK_REGISTRY_ID) {
        await disconnectDingtalkAuthTracks('dingtalk-mcp-uninstalled');
      } else {
        syncMcpConfig(syncOpenClawConfig, 'mcp-server-deleted');
      }
      return { success: true, servers };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete MCP server',
      };
    }
  });

  ipcMain.handle(McpIpcChannel.DeleteByRegistryId, async (_event, registryId: string) => {
    try {
      const normalizedRegistryId = registryId.trim();
      if (!normalizedRegistryId) {
        throw new Error('MCP registry id is required');
      }
      const mcpRuntime = getMcpRuntime();
      const store = mcpRuntime.getStore();
      const matchingServers = store
        .listServers()
        .filter(server => server.registryId === normalizedRegistryId);
      for (const server of matchingServers) {
        store.deleteServer(server.id);
      }
      const servers = store.listServers();
      // 「已安装」tab 里把钉钉整卡卸载走的就是这条：把卡片代表的连接器一次删干净，
      // 连带断两轨授权，否则删了还会被自愈逻辑补回来。
      if (normalizedRegistryId === DINGTALK_REGISTRY_ID) {
        await disconnectDingtalkAuthTracks('dingtalk-mcp-uninstalled');
      } else {
        syncMcpConfig(syncOpenClawConfig, 'mcp-registry-deleted');
      }
      return { success: true, servers };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete MCP registry servers',
      };
    }
  });

  ipcMain.handle(McpIpcChannel.SetEnabled, async (_event, options: { id: string; enabled: boolean }) => {
    try {
      const mcpRuntime = getMcpRuntime();
      mcpRuntime.getStore().setEnabled(options.id, options.enabled);
      if (options.enabled) {
        mcpRuntime.ensureLaunchResolution(options.id, 'mcp-server-enabled');
      }
      const servers = mcpRuntime.getStore().listServers();
      syncMcpConfig(syncOpenClawConfig, 'mcp-server-toggled');
      return { success: true, servers };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update MCP server',
      };
    }
  });

  ipcMain.handle(
    McpIpcChannel.SetEnabledByRegistryId,
    async (_event, options: { registryId: string; enabled: boolean }) => {
      try {
        const normalizedRegistryId = options.registryId.trim();
        if (!normalizedRegistryId) {
          throw new Error('MCP registry id is required');
        }
        const mcpRuntime = getMcpRuntime();
        const store = mcpRuntime.getStore();
        const matchingServers = store
          .listServers()
          .filter(server => server.registryId === normalizedRegistryId);
        for (const server of matchingServers) {
          store.setEnabled(server.id, options.enabled);
          if (options.enabled) {
            mcpRuntime.ensureLaunchResolution(server.id, 'mcp-registry-enabled');
          }
        }
        const servers = store.listServers();
        syncMcpConfig(syncOpenClawConfig, 'mcp-registry-toggled');
        return { success: true, servers };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update MCP registry servers',
        };
      }
    },
  );

  ipcMain.handle(McpIpcChannel.RetryLaunchResolution, async (_event, id: string) => {
    try {
      const mcpRuntime = getMcpRuntime();
      await mcpRuntime.getLaunchResolverManager().retry(id);
      const servers = mcpRuntime.getStore().listServers();
      syncMcpConfig(syncOpenClawConfig, 'mcp-launch-manual-retry');
      return { success: true, servers };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to retry MCP launch resolution',
      };
    }
  });

  ipcMain.handle(McpIpcChannel.ConnectQichacha, async (event) => {
    try {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      const apiKey = await startQichachaMcpApiKeyLogin(ownerWindow);
      const mcpRuntime = getMcpRuntime();
      const store = mcpRuntime.getStore();
      const existingServers = store.listServers();

      for (const qichachaServer of QICHACHA_MCP_SERVERS) {
        const data = buildQichachaServerData(qichachaServer, apiKey);
        const existing = existingServers.find(server =>
          server.registryId === QICHACHA_REGISTRY_ID
          && server.name === qichachaServer.name,
        );
        if (existing) {
          store.updateServer(existing.id, data);
        } else {
          store.createServer(data);
        }
      }

      const servers = store.listServers();
      syncMcpConfig(syncOpenClawConfig, 'qichacha-mcp-connected');
      return { success: true, servers };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to connect Qichacha MCP',
      };
    }
  });

  // 钉钉的「安装」：和普通 MCP 一样先落进「已安装」（用户随后在那里点「连接」扫
  // 码），而不是每次都要跑回市场。这里只写一条**标记记录**——钉钉真正的 MCP
  // server 由 A 轨扫码令牌驱动、在配置同步时现算注入（resolveDingtalkMcpGatewayServer），
  // 所以这条记录不需要 command/url，且在引擎侧会被 mcpRuntime 跳过。也因此安装
  // 本身不改变引擎配置，不触发 resync（省一次网关重启），只广播列表变更。
  ipcMain.handle(McpIpcChannel.InstallDingtalk, async () => {
    try {
      const mcpRuntime = getMcpRuntime();
      const store = mcpRuntime.getStore();
      ensureDingtalkConnectorRecord(store);
      const servers = store.listServers();
      mcpRuntime.broadcastServersChanged();
      return { success: true, servers };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to install DingTalk connector',
      };
    }
  });

  ipcMain.handle(McpIpcChannel.ConnectDingtalk, async (event) => {
    try {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      // handler 入口埋点：客户端「点连接没有任何弹窗」时，第一件事就是确认点击
      // 到底有没有走到主进程。没有这行就只能靠猜是不是前端拦掉了。
      coworkLog(
        'INFO',
        'dingtalk-connect',
        `收到连接请求（ownerWindow=${ownerWindow ? '有' : '无'}）`,
      );

      // 0. 要点钉钉就先把 B 轨技能的 CLI 运行时 dws 检查/装好（A 轨 mcp-gw 不依赖它，
      //    装失败不阻断登录，只把结果带给渲染端）。装完由下面 syncMcpConfig 触发的
      //    配置同步带新 PATH（引擎 dispose-mcp-runtimes 热动作重挂 MCP 运行时），
      //    B 轨技能即恢复可用——不再依赖整网关换进程（见 syncMcpConfig 注释）。
      const dws = await ensureDingtalkDws();
      coworkLog(
        'INFO',
        'dingtalk-dws',
        `连接动作定位 dws：` +
          `${existsSync(getDwsBinaryPath()) ? `内置版（${getDwsBinaryPath()}）` : `未装内置版，PATH=${
            getPathDwsVersion() ?? '无'
          }`} present=${dws.present} installed=${dws.installed}`,
      );

      // 1. A 轨：应用内扫码授权（dingtalk-token.enc）。这一步是「mcp-gw 网关」这条
      //    主链路的令牌来源，没它 -> 28 个 server 目录空了。
      //    已认证（refresh 未过期）就直接认定成功，不重复弹扫码窗——用户已经扫过
      //    码、连续好几周有效，没必要每次点连接都再扫一次。
      //    注意：用户也可能跳过扫码（组织策略挡了 / 客户已经在外部 dws auth login 过），
      //    我们不因此中断——A 轨失败只是少一条路，B 轨还可以兜底，见 catch 分支。
      let aTrackAuthed = false;
      let aTrackError: { code?: string; message?: string } | null = null;
      // 扫码后组织数据权限是否拿到（PAT）。true=一次授权即全功能；false=只有
      // 身份、功能缺数据权限，需 dws CLI 授权补齐——透传给渲染端提示。
      // 已认证秒回分支从持久化 token 读回（可能为 undefined=旧 token 无记录，
      // 视为有权限不再多弹一次窗打扰老用户）。
      let aTrackPatGranted = loadDingtalkToken()?.patGranted ?? true;
      try {
        const aStatus = getDingtalkAuthStatus();
        if (aStatus.authenticated) {
          aTrackAuthed = true;
          // 「秒回」必须记账：客户端点连接后屏幕上没有任何窗口时，要靠这行区分
          // 是「A 轨本就有效、按设计跳过了扫码窗」还是「该弹却没弹」。
          coworkLog(
            'INFO',
            'dingtalk-connect',
            `A轨本地令牌有效（refreshExpiresAt=${
              aStatus.refreshExpiresAt ? new Date(aStatus.refreshExpiresAt).toISOString() : '?'
            }）→ 跳过扫码窗，直接算已连接`,
          );
        } else {
          coworkLog('INFO', 'dingtalk-connect', 'A轨本地无有效令牌 → 弹应用内扫码窗');
          const account = await startDingtalkLogin(ownerWindow);
          aTrackAuthed = true;
          aTrackPatGranted = account.patGranted;
          coworkLog('INFO', 'dingtalk-connect', `A轨扫码完成 patGranted=${aTrackPatGranted}`);
        }
      } catch (error) {
        // 记住 A 轨失败原因（是否用户主动取消/关窗），结束后统一返回给渲染端提示。
        aTrackError = (error ?? {}) as { code?: string; message?: string };
        // 失败原因以前只透传渲染端（而渲染端对 cancelled 是静默的），日志里查不到，
        // 客户机报「点了没反应」时无从判断是关窗、加载失败还是超时。
        coworkLog(
          'WARN',
          'dingtalk-connect',
          `A轨未完成：code=${aTrackError.code ?? '(无)'} · message=${aTrackError.message ?? '(无)'}`,
        );
      }

      // 1.5 B 轨：dws 是独立的一套钉钉 OAuth，为本机 dingtalk-* 技能（听记/纪要/
      //    日历/待办/聊天…）提供权限。触发条件只看 dws 自己是否已认证，跟 A 轨
      //    PAT 无关：
      //      · dws 已认证 → 秒回（ensureDingtalkDwsAuth 内已处理 refresh 临期续期），
      //        不弹授权窗；
      //      · dws 未认证 → 弹一次浏览器授权窗，否则 B 轨技能全挂（典型症状：
      //        "dws 缺少认证数据文件，无法访问日历"）。
      //    用户主动取消（关窗/放弃）仍不弹，尊重退出意图。
      let dwsAuth = { authenticated: false, performed: false, message: '未尝试授权' };
      const aTrackCancelled = aTrackError?.code === DINGTALK_AUTH_CANCELLED;
      const dwsAuthed = getDingtalkDwsAuth().authenticated;
      const bTrackNeeded = !aTrackCancelled && dws.present && !dwsAuthed;
      if (bTrackNeeded) {
        dwsAuth = await ensureDingtalkDwsAuth(ownerWindow);
      }
      coworkLog(
        'INFO',
        'dingtalk-connect',
        `A轨 authed=${aTrackAuthed} patGranted=${aTrackPatGranted} cancel=${aTrackCancelled} | B轨 dws present=${dws.present} authed=${dwsAuthed} needed=${bTrackNeeded} performed=${dwsAuth.performed} auth=${dwsAuth.authenticated}` +
          // B 轨失败原因一定要落盘：授权窗没弹出来（dws 进程启动即退）时，
          // 用户看到的是「点了连接什么都没发生」，没有 message 就只能靠猜。
          ` | B轨说明=${dwsAuth.message}`,
      );

      // 1.6 两轨都失败 / 用户只想要一条能用的路时的兜底判断：
      //    「已链接」= A 轨令牌有效 或 B 轨 dws 已认证，任一成立这次连接就算成功。
      //    （客户机常见场景：应用内扫码被管理员关掉，但 dws auth login 浏览器授权是通的，
      //     此时 A 轨 0 分、B 轨满分——卡片必须照样显示已链接。）
      const eitherTrackAuthed = aTrackAuthed || dwsAuth.authenticated;
      if (!eitherTrackAuthed) {
        // 两轨都没有连接上，把 A 轨的真实失败原因透出去（取消/关窗 -> cancelled 标记，
        // 渲染端据此抑制红色报错横幅；其余错误给具体文案）。
        const cancelled = aTrackError?.code === DINGTALK_AUTH_CANCELLED;
        coworkLog(
          'WARN',
          'dingtalk-connect',
          `两轨都没连上 → 返回成功=false cancelled=${cancelled} · A轨=${aTrackError?.message ?? '(无错误)'} · B轨=${dwsAuth.message}`,
        );
        return {
          success: false,
          cancelled,
          error: cancelled
            ? undefined
            : (aTrackError?.message ?? 'Failed to connect DingTalk MCP'),
        };
      }

      // 2. The mcp-gateway stdio MCP server is injected by mcpRuntime at resolve
      //    time (gated on the token we just stored), so there are no marketplace
      //    MCP URLs to register here. Trigger a config resync so OpenClaw picks
      //    up the now-injected dingtalk-mcp-gateway server.
      const mcpRuntime = getMcpRuntime();
      // 连上就意味着它应当出现在「已安装」里：补上那条标记记录（幂等）。覆盖
      // 两类用户——「安装」按钮上线前就扫过码的机器，和从老版本升级上来的用户，
      // 他们已链接却没有记录，卡片只会在市场里出现，「已安装」tab 是空的。
      ensureDingtalkConnectorRecord(mcpRuntime.getStore());
      const servers = mcpRuntime.getStore().listServers();
      // 先把「引擎侧有没有注入 dingtalk-mcp-gateway」这个判定就地重算一次，再触发
      // 配置同步。dingtalkInjectState 只在配置同步时才算，而同步要等网关重启跑完
      // （实测 11:26:16 连接成功 → 11:26:33 才重算）。渲染端是在连接成功的 then 里
      // 立刻刷卡片的——不先算这一次，它读到的还是上一轮的旧判定（reason=
      // no-local-token，即「那次同步跑的时候本地还没有有效令牌」），刚扫码成功的
      // 卡片当场就翻回「连接」，用户以为白扫了（客户机实测复现）。
      //
      // 调两次是有意的：refreshResolvedServersCache 会把并发调用合并成同一轮解析，
      // 而此刻可能正挂着一轮「令牌写进来之前」启动的解析（点重置授权时触发的那次
      // 就是），await 它等于复用那条过时判定，白改。settle 之后闸门清空，第二次调用
      // 必然是当场重算，拿到的才是「令牌已就位」的结论。第二次调用命中已解析的
      // 服务器列表，成本是几十毫秒的一次本地遍历。
      try {
        const injectRecomputeStartedAt = Date.now();
        await mcpRuntime.refreshResolvedServersCache();
        await mcpRuntime.refreshResolvedServersCache();
        // [临时调试] 渲染端会在本次 IPC 返回的 then 里立刻读这个判定——这一行就是
        // 它当时会读到的值。若这里已是 injected，卡片却不翻，问题在渲染端读的时机；
        // 若这里仍是 no-local-token，说明重算没生效。
        coworkLog(
          'INFO',
          'dingtalk-connect',
          `注入判定就地重算完成（${Date.now() - injectRecomputeStartedAt}ms）· 返回前状态=${JSON.stringify(mcpRuntime.getDingtalkInjectState())}`,
        );
      } catch (error) {
        // 重算失败不影响连接本身：下面 syncMcpConfig 还会再算一次并覆盖。
        coworkLog(
          'WARN',
          'dingtalk-connect',
          `注入判定就地重算失败（不影响本次连接）：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      syncMcpConfig(syncOpenClawConfig, 'dingtalk-mcp-connected');
      // 成功返回也记账：客户端报「卡片显示已连接但对话里说未连接」时，要能对上
      // 本次连接到底通了哪条轨、dws 授权是否真的完成。
      coworkLog(
        'INFO',
        'dingtalk-connect',
        `连接返回 成功=true · A轨=${aTrackAuthed} · B轨=${dwsAuth.authenticated}（performed=${dwsAuth.performed}）· dws=${dws.present ? 'present' : 'absent'}`,
      );
      return {
        success: true,
        servers,
        // 透传 A 轨 PAT 结果给渲染端：false = 只有身份、数据权限缺，
        // 提示用户后续可「浏览器授权」补齐。
        patGranted: aTrackPatGranted,
        // dws 安装失败（present:false）时用 dws.message（一句给用户看的话；npm 报错
        // 原文、绝对路径只进主进程 coworkLog），不能让授权步骤的默认文案「未尝试
        // 授权」把它覆盖——装都没装上，授权本来就不会尝试，覆盖只会把「其实是下载
        // 失败」这条事实吞掉。渲染端对 present:false 已不再弹横幅（见 McpManager），
        // 这句 message 仍会经「CLI 授权」这条 IPC 回到界面，所以不能退回 npm 原文。
        dws: {
          ...dws,
          authenticated: dwsAuth.authenticated,
          performed: dwsAuth.performed,
          message: dws.present ? dwsAuth.message : dws.message,
        },
      };
    } catch (error) {
      // User closed the auth window or let it time out — not a real failure.
      // Flag it so the renderer can suppress the red error banner.
      const cancelled = (error as { code?: string } | null)?.code === DINGTALK_AUTH_CANCELLED;
      return {
        success: false,
        cancelled,
        error: cancelled ? undefined : (error instanceof Error ? error.message : 'Failed to connect DingTalk MCP'),
      };
    }
  });

  ipcMain.handle(McpIpcChannel.DingtalkAuthStatus, async () => {
    try {
      // 链接状态：两轨（应用内扫码 dingtalk-token.enc / 本机 dws CLI）都有效才算
      // 「已链接」；任一轨断开即「未连接」，让用户能重新授权（见下方 needsReauth）。
      const status = getDingtalkAuthStatus();
      const dwsStatus = getDingtalkDwsAuth();
      // 「已过期」= 应用扫码令牌文件还在、但 refresh 已死（时间结束判定）——
      // 区别于「从没扫过码」（文件不存在）。渲染端据此把卡片从「连接」升级成
      // 「授权已过期，请重新连接」，让过时状态肉眼可见，不再和首次连接混淆。
      const appExpired = hasDingtalkToken() && !status.authenticated;

      // 断开检测：本机 token 文件在且 refresh 未过期时，向钉钉服务端做一次真实
      // refresh 探活——客户在钉钉侧登出/被回收授权时本地时钟毫无感知（refresh 只
      // 有 30d 本地窗口），只有服务端握手能看穿。服务端明确拒收时清掉本地死 token，
      // 状态会以「未连接」返回，MCP 卡片随即翻回「连接」按钮让用户能重新扫码；
      // 网络抖动（未知）则保守保持已连接，绝不误登出。
      const serverProbe = await probeDingtalkServerAuth();
      if (serverProbe === 'revoked') {
        console.warn('[DingTalk] server probe revoked our token — clearing local token so the card can re-connect.');
        clearDingtalkToken();
        // A 轨 token 已被服务端撤销并清除 → 应用内钉钉能力必然不可用，状态一律
        // 返回未连接，卡片翻回「连接」让用户能重新扫码。B 轨 dws 是独立 OAuth 可能
        // 仍有效，但只作 dwsAuthenticated 诊断透出，不顶显示。
        const after = getDingtalkAuthStatus();
        const dwsAfter = getDingtalkDwsAuth();
        return {
          success: true,
          ...after,
          authenticated: false,
          revoked: true,
          serverProbe: 'revoked',
          dwsAuthenticated: dwsAfter.authenticated,
          corpId: after.corpId ?? dwsAfter.corpId,
          corpName: after.corpName ?? dwsAfter.corpName,
          userId: after.userId ?? dwsAfter.userId,
          userName: after.userName ?? dwsAfter.userName,
          expiresAt: undefined,
          refreshExpiresAt: undefined,
          source: 'none',
          error: '钉钉授权已被服务端撤销，请重新扫码连接',
        };
      }

      // 引擎侧可用性：本地凭证有效 ≠ 引擎真的拿到了钉钉工具。
      // 配置同步只在少数时刻发生（启动 / 扫码 / 安装），而令牌完全可能在同步之后
      // 才到位（重新扫码、老 home 接管完成）——客户机实证：卡片按凭证显示「已链接」，
      // 引擎侧同期 resolved 的 builtIn 计数不含 dingtalk-mcp-gateway，对话里
      // tool_search 搜不到 dingtalk_* 工具。所以 A 轨「可用」= 凭证有效 且 引擎侧
      // 确实注入了；未注入时卡片翻回「连接」，用户点一下即触发重同步（A 轨令牌
      // 有效时秒回，不弹扫码窗）。同步还没跑过（null）= 未知，保守按可用处理，
      // 别在刚启动、同步尚未跑过时就把卡片闪成「未连接」（[[dingtalk-mcp-layer-split]]）。
      const injectState = getMcpRuntime().getDingtalkInjectState();
      const engineInjected = injectState === null || injectState.injected;
      const appTrackUsable = status.authenticated && engineInjected;

      // 需要重新授权 → 连接器状态重置。
      // 两轨（A 应用内扫码 / B 本机 dws CLI）任一断开都算「未连接」：不同用户依赖
      // 的轨不同（有的权限在 A、有的日志/日报全在 B），断哪条都有人的功能失效，
      // 必须让用户能重新授权。此时卡片翻回「连接」——否则模型提示重连、卡片却说
      // 已链接，用户找不到连接按钮，功能卡死。两轨都有效才显示「已链接」。
      const eitherTrackAuthed = appTrackUsable || dwsStatus.authenticated;
      const needsReauth = !(appTrackUsable && dwsStatus.authenticated);

      return {
        success: true,
        ...status,
        authenticated: needsReauth ? false : eitherTrackAuthed,
        // 引擎侧注入判定透出：卡片只有二态，但排查时必须能一眼看出「凭证有效却
        // 未注入」是哪一种（no-local-token / resolve-failed / no-callback-url）。
        engineInjected,
        engineInjectReason: injectState?.reason,
        expired: appExpired,
        dwsAuthenticated: dwsStatus.authenticated,
        serverProbe,
        // 账号信息：A 轨有就用 A 轨，没有则用 CLI 侧兜底展示
        corpId: status.corpId ?? dwsStatus.corpId,
        corpName: status.corpName ?? dwsStatus.corpName,
        userId: status.userId ?? dwsStatus.userId,
        userName: status.userName ?? dwsStatus.userName,
        expiresAt: status.expiresAt !== undefined ? new Date(status.expiresAt).toISOString() : dwsStatus.expiresAt,
        // 标记账号信息来源，供诊断（不再用于卡片状态细分）
        source: status.authenticated ? 'app' : dwsStatus.authenticated ? 'cli' : 'none',
      };
    } catch (error) {
      return {
        success: false,
        authenticated: false,
        error: error instanceof Error ? error.message : 'Failed to query DingTalk auth status',
      };
    }
  });

  ipcMain.handle(McpIpcChannel.DingtalkConnectCli, async () => {
    try {
      return await runDingtalkCliLogin();
    } catch (error) {
      return {
        success: false,
        code: 'error',
        message: error instanceof Error ? error.message : 'Failed to start DingTalk CLI login',
      };
    }
  });

  ipcMain.handle(DingtalkDiagnosticsIpcChannel.Run, async () => {
    try {
      return await collectDingtalkDiagnostics();
    } catch (error) {
      coworkLog(
        'ERROR',
        'dingtalk-dws',
        `诊断采集失败：${error instanceof Error ? error.stack || error.message : String(error)}`,
      );
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to collect DingTalk diagnostics',
        collectedAt: Date.now(),
      };
    }
  });

  ipcMain.handle(McpIpcChannel.ResetDingtalkAuth, async () => {
    // 连接器卡片右上角「重置」（仅已链接 + hover 时出现）——上线救援入口：
    // 把本机两条钉钉链路的授权数据一次清干净，让卡片回到「连接」、用户能重新扫码。
    // 清理范围、同步配置与回读校验都在 disconnectDingtalkAuthTracks 里
    // （「已安装」tab 卸载钉钉走的是同一段）。B 轨 dws 若无 auth logout 子命令，
    // 它会如实带回 dwsAuthenticated=true，卡片与已清掉的 A 轨一起决定最终显示。
    try {
      const tracks = await disconnectDingtalkAuthTracks('dingtalk-mcp-auth-reset');
      return {
        success: true,
        aTrackAuthenticated: tracks.aTrackAuthenticated,
        dwsAuthenticated: tracks.dwsAuthenticated,
        dws: tracks.dws,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      coworkLog('ERROR', 'dingtalk-connect', `重置钉钉授权失败：${message}`);
      return { success: false, error: message };
    }
  });

  ipcMain.handle(McpIpcChannel.FetchMarketplace, async () => {
    const url = app.isPackaged
      ? 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/prod/mcp-marketplace'
      : 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/test/mcp-marketplace';
    try {
      const data = await fetchText(url);
      const json = JSON.parse(data);
      const value = json?.data?.value;
      if (!value) {
        return { success: false, error: 'Invalid response: missing data.value' };
      }
      const marketplace = typeof value === 'string' ? JSON.parse(value) : value;
      return { success: true, data: marketplace };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to fetch marketplace',
      };
    }
  });
}
