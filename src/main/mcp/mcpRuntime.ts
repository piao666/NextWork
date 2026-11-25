import crypto from 'crypto';
import { app, BrowserWindow } from 'electron';
import path from 'path';

import { ASK_USER_QUESTION_TOOL_NAME, SESSION_AGNOSTIC_PERMISSION_SESSION_ID } from '../../shared/cowork/constants';
import { DINGTALK_REGISTRY_ID, McpIpcChannel } from '../../shared/mcp/constants';
import { type TianwenConfig } from '../../shared/tianwen/constants';
import { isComputerUseKitInstalled } from '../computerUse/computerUseKit';
import { resolveComputerUseMcpServer } from '../computerUse/computerUseMcpServer';
import { installComputerUseRuntime } from '../computerUse/computerUseRuntime';
import { coworkLog } from '../libs/coworkLogger';
import { getElectronNodeRuntimePath } from '../libs/coworkUtil';
import {
  type AskUserRequest,
  type AskUserResponse,
  type BrowserToolRequest,
  type BrowserToolResponse,
  type EditorToolHandler,
  McpBridgeServer,
  type MediaGenerationRequest,
  type MediaGenerationResponse,
  type MemoryWriteRequest,
  type MemoryWriteResponse,
  type WebSearchRequest,
  type WebSearchResponse,
  type WidgetRenderBridgeRequest,
  type WidgetRenderBridgeResponse,
} from '../libs/mcpBridgeServer';
import { OpenClawConfigImpact } from '../libs/openclawConfigImpact';
import type { ResolvedMcpServer } from '../libs/openclawConfigSync';
import { resolveLocalDesktopCoworkSessionIdByOpenClawSessionKey } from '../libs/openclawLocalSessionResolver';
import { resolveStdioCommand } from '../libs/resolveStdioCommand';
import { getTianwenConfig } from '../libs/tianwen/tianwenConfigStore';
import type { SqliteStore } from '../sqliteStore';

/**
 * [2026-11-11 W1-2] 无主脚本 node 守卫的日志去重：config sync 高频跑，
 * 同一个坏 server 只 WARN 一次（进程生命周期内）。
 */
const nodeScriptMissingWarnedServers = new Set<string>();
function warnNodeScriptMissingOnce(serverName: string): void {
  if (nodeScriptMissingWarnedServers.has(serverName)) return;
  nodeScriptMissingWarnedServers.add(serverName);
  console.warn(
    `[MCP] stdio server "${serverName}" 已跳过注入：command 是 node 但没有主脚本参数`
    + '（args 为空或全是选项）——这样的 node 进程会把 STDIN 当程序源读取、说不了'
    + ' MCP 协议（引擎会为它每轮白等 30 秒 initialize 超时）。'
    + '请在该 server 配置里补上脚本参数，例如 command=node、args=["server.js"]。',
  );
}
import { ensureDingtalkUserName, getDingtalkAuthStatus, getValidDingtalkAccessToken, isDefinitiveTokenFailure } from './dingtalkMcpAuth';
import { ensureDingtalkMcpGatewayServerScript, resolveDingtalkMcpGatewayServer } from './dingtalkMcpGatewayServer';
import { clearDingtalkToken, loadDingtalkToken } from './dingtalkTokenStore';
import { createMcpLaunchSourceFingerprint, McpLaunchResolutionStatus } from './mcpLaunchResolution';
import { McpLaunchResolverManager } from './mcpLaunchResolverManager';
import { McpStore } from './mcpStore';
import { resolveTianwenKbMcpServer } from './tianwenKbMcpServer';

export type { AskUserResponse, MediaGenerationRequest, MediaGenerationResponse };

/** 引擎侧 dingtalk-mcp-gateway 注入判定的结果原因（`injected` 为注入成功）。 */
export type DingtalkInjectReason =
  | 'injected'
  /** 桥服务未就绪（拿不到 token 回调 URL）——引擎侧连桥都起不来。 */
  | 'no-callback-url'
  /** 本地 A 轨令牌不存在或 refresh 已过期（没扫过码 / 授权已过期）。 */
  | 'no-local-token'
  /** 令牌有效但服务器描述解析失败（MCP SDK / zod 定位不到）。 */
  | 'resolve-failed';

/**
 * 上一次配置同步对 dingtalk-mcp-gateway 的注入判定结果。
 *
 * 卡片（DingtalkAuthStatus IPC）必须能读到它：本地凭证有效只说明「扫过码」，
 * 不说明引擎真的拿到了钉钉工具，而配置同步只在少数时刻发生（启动 / 扫码 /
 * 安装），凭证完全可能在同步之后才到位。客户机实证：卡片显示「已链接」，引擎
 * 侧同期 resolved 的 builtIn 计数不含该 server，对话里 tool_search 搜不到
 * dingtalk_* 工具 —— 就是这条时间差（相关：[[dingtalk-mcp-layer-split]]）。
 */
export interface DingtalkInjectState {
  /** 判定时刻（Date.now()）。 */
  at: number;
  /** 引擎侧本次是否真的注入了 dingtalk-mcp-gateway。 */
  injected: boolean;
  reason: DingtalkInjectReason;
}

export interface McpRuntimeDeps {
  getStore: () => SqliteStore;
  getAccountOwnerKey: () => string;
  syncOpenClawConfig: (options: {
    reason: string;
    restartGatewayIfRunning?: boolean;
    expectedImpact?: OpenClawConfigImpact;
  }) => Promise<{ success: boolean; changed: boolean }>;
  /** Fired when an AskUserQuestion request is surfaced to the renderer. */
  onAskUserRequested?: (sessionId: string, request: { requestId: string; toolName: string }) => void;
  /** Fired when a pending AskUserQuestion request is dismissed upstream. */
  onAskUserDismissed?: (requestId: string) => void;
  /**
   * Stable bridge secret for the loopback callback endpoints. Persisted by
   * the caller (see stableLoopbackSecret.ts): the secret is injected as
   * LOBSTER_MCP_BRIDGE_SECRET and substituted into the engine's resolved
   * config, so a random-per-boot value flips the engine's migration
   * checkpoint hash every restart. Falls back to a random UUID when not
   * supplied.
   */
  bridgeSecret?: string;
}

export class McpRuntime {
  private mcpStore: McpStore | null = null;
  private launchResolverManager: McpLaunchResolverManager | null = null;
  private bridgeServer: McpBridgeServer | null = null;
  private readonly bridgeSecret: string;
  private resolvedServersCache: ResolvedMcpServer[] = [];
  /** 上一次配置同步的钉钉引擎侧注入判定；null = 本进程还没同步过。 */
  private dingtalkInjectState: DingtalkInjectState | null = null;
  /**
   * 正在进行的解析。启动时的预热调用与紧随其后的配置同步会先后触达这里，
   * 复用它俩才只付一次解析成本 —— 没有这道闸，预热反而让首次解析跑两遍。
   * settle 即清空，所以"每次调用都刷新"的语义不变，只有并发被合并。
   */
  private resolvedServersRefresh: Promise<ResolvedMcpServer[]> | null = null;
  private mediaGenerationHandler:
    | ((request: MediaGenerationRequest) => Promise<MediaGenerationResponse>)
    | null = null;
  private browserToolHandler:
    | ((request: BrowserToolRequest) => Promise<BrowserToolResponse>)
    | null = null;
  private readonly editorToolHandlers = new Map<string, { editorName: string; handler: EditorToolHandler }>();
  private webSearchHandler:
    | ((request: WebSearchRequest) => Promise<WebSearchResponse>)
    | null = null;
  private widgetRenderHandler:
    | ((request: WidgetRenderBridgeRequest, signal: AbortSignal) => Promise<WidgetRenderBridgeResponse>)
    | null = null;
  private memoryWriteHandler:
    | ((request: MemoryWriteRequest) => Promise<MemoryWriteResponse>)
    | null = null;

  constructor(private readonly deps: McpRuntimeDeps) {
    this.bridgeSecret = deps.bridgeSecret ?? crypto.randomUUID();
  }

  getStore(): McpStore {
    if (!this.mcpStore) {
      const sqliteStore = this.deps.getStore();
      this.mcpStore = new McpStore(sqliteStore.getDatabase());
    }
    return this.mcpStore;
  }

  getLaunchResolverManager(): McpLaunchResolverManager {
    if (!this.launchResolverManager) {
      this.launchResolverManager = new McpLaunchResolverManager(
        this.getStore(),
        () => this.broadcastServersChanged(),
        reason => {
          this.deps.syncOpenClawConfig({
            reason,
            expectedImpact: OpenClawConfigImpact.Restart,
          }).catch(err =>
            console.error('[MCP] config sync error after launch resolution:', err),
          );
        },
      );
    }
    return this.launchResolverManager;
  }

  ensureLaunchResolution(serverId: string, reason: string): void {
    this.getLaunchResolverManager().ensureResolved(serverId, reason);
  }

  setMediaGenerationHandler(
    handler: (request: MediaGenerationRequest) => Promise<MediaGenerationResponse>,
  ): void {
    this.mediaGenerationHandler = handler;
  }

  setBrowserToolHandler(
    handler: (request: BrowserToolRequest) => Promise<BrowserToolResponse>,
  ): void {
    this.browserToolHandler = handler;
    this.bridgeServer?.onBrowserTool(handler);
  }

  setEditorToolHandler(route: string, editorName: string, handler: EditorToolHandler): void {
    this.editorToolHandlers.set(route, { editorName, handler });
    this.bridgeServer?.onEditorTool(route, editorName, handler);
  }

  getEditorCallbackUrl(route: string): string | null {
    return this.bridgeServer?.editorCallbackUrl(route) ?? null;
  }

  setWebSearchHandler(
    handler: (request: WebSearchRequest) => Promise<WebSearchResponse>,
  ): void {
    this.webSearchHandler = handler;
    this.bridgeServer?.onWebSearch(handler);
  }

  setWidgetRenderHandler(
    handler: (request: WidgetRenderBridgeRequest, signal: AbortSignal) => Promise<WidgetRenderBridgeResponse>,
  ): void {
    this.widgetRenderHandler = handler;
    this.bridgeServer?.onWidgetRender(handler);
  }

  getWidgetRenderCallbackUrl(): string | null {
    return this.bridgeServer?.widgetRenderCallbackUrl ?? null;
  }

  /**
   * 注入 MEMORY.md 受控写入实现（主进程的 `addMemoryEntry`）。
   *
   * 与其它 handler 一样先存字段再在 bridge 启动时挂上：bootstrap 里
   * `startAskUserServer()` 早于部分 handler 的 setter，两条路径都必须覆盖。
   */
  setMemoryWriteHandler(
    handler: (request: MemoryWriteRequest) => Promise<MemoryWriteResponse>,
  ): void {
    this.memoryWriteHandler = handler;
    this.bridgeServer?.onMemoryWrite(handler);
  }

  getAskUserCallbackUrl(): string | null {
    return this.bridgeServer?.askUserCallbackUrl ?? null;
  }

  getMediaCallbackUrl(): string | null {
    return this.bridgeServer?.mediaCallbackUrl ?? null;
  }

  getBrowserCallbackUrl(): string | null {
    return this.bridgeServer?.browserCallbackUrl ?? null;
  }

  getDingtalkTokenCallbackUrl(): string | null {
    return this.bridgeServer?.dingtalkTokenCallbackUrl ?? null;
  }

  getWebSearchCallbackUrl(): string | null {
    return this.bridgeServer?.webSearchCallbackUrl ?? null;
  }

  getMemoryWriteCallbackUrl(): string | null {
    return this.bridgeServer?.memoryWriteCallbackUrl ?? null;
  }

  getBridgeSecret(): string {
    return this.bridgeSecret;
  }

  getResolvedServersCache(): ResolvedMcpServer[] {
    return this.resolvedServersCache;
  }

  /**
   * 上一次配置同步的钉钉引擎侧注入判定。
   *
   * null = 本进程还没同步过（未知状态）：调用方应保守按「可用」处理，别在刚
   * 启动、同步尚未跑过时就把卡片翻成未连接。有值且 injected=false 时，引擎侧
   * 确实没有钉钉工具，卡片必须如实反映（相关：[[dingtalk-mcp-layer-split]]）。
   */
  getDingtalkInjectState(): DingtalkInjectState | null {
    return this.dingtalkInjectState;
  }

  async refreshResolvedServersCache(): Promise<ResolvedMcpServer[]> {
    if (!this.resolvedServersRefresh) {
      this.resolvedServersRefresh = this.getResolvedServers()
        .then((servers) => {
          this.resolvedServersCache = servers;
          return servers;
        })
        .finally(() => {
          this.resolvedServersRefresh = null;
        });
    }
    return this.resolvedServersRefresh;
  }

  clearResolvedServersCache(): void {
    this.resolvedServersCache = [];
  }

  async startAskUserServer(): Promise<void> {
    if (this.bridgeServer?.port) return;

    if (!this.bridgeServer) {
      this.bridgeServer = new McpBridgeServer(this.bridgeSecret);
    }
    console.log('[AskUser] starting HTTP callback server...');
    await this.bridgeServer.start();

    this.bridgeServer.onAskUser(request => {
      const sessionId = request.sessionKey
        ? resolveLocalDesktopCoworkSessionIdByOpenClawSessionKey(
            this.deps.getStore().getDatabase(),
            request.sessionKey,
          )
        : SESSION_AGNOSTIC_PERMISSION_SESSION_ID;
      if (!sessionId) {
        console.warn('[AskUser] denied request for non-desktop or unknown session:', request.sessionKey);
        this.resolveAskUser(request.requestId, { behavior: 'deny' });
        return;
      }
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (win.isDestroyed()) return;
        try {
          win.webContents.send('cowork:stream:permission', {
            sessionId,
            request: {
              requestId: request.requestId,
              toolName: ASK_USER_QUESTION_TOOL_NAME,
              toolInput: {
                questions: request.questions,
                ...(request.sessionKey ? { sessionKey: request.sessionKey } : {}),
              },
            },
          });
        } catch (error) {
          console.error('[AskUser] failed to send permission request to window:', error);
        }
      });
      this.deps.onAskUserRequested?.(sessionId, {
        requestId: request.requestId,
        toolName: ASK_USER_QUESTION_TOOL_NAME,
      });
    });

    this.bridgeServer.onAskUserDismiss(requestId => {
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (win.isDestroyed()) return;
        try {
          win.webContents.send('cowork:stream:permissionDismiss', { requestId });
        } catch {
          // ignore
        }
      });
      this.deps.onAskUserDismissed?.(requestId);
    });

    this.bridgeServer.onMediaGeneration(async (request) => {
      if (!this.mediaGenerationHandler) {
        return {
          content: [{ type: 'text', text: 'Media generation service is not ready yet.' }],
          isError: true,
        };
      }
      return await this.mediaGenerationHandler(request);
    });

    if (this.browserToolHandler) {
      this.bridgeServer.onBrowserTool(this.browserToolHandler);
    }

    for (const [route, { editorName, handler }] of this.editorToolHandlers) {
      this.bridgeServer.onEditorTool(route, editorName, handler);
    }

    if (this.webSearchHandler) {
      this.bridgeServer.onWebSearch(this.webSearchHandler);
    }

    if (this.widgetRenderHandler) {
      this.bridgeServer.onWidgetRender(this.widgetRenderHandler);
    }

    if (this.memoryWriteHandler) {
      this.bridgeServer.onMemoryWrite(this.memoryWriteHandler);
    }

    // DingTalk mcp-gw bridge: the stdio gateway script POSTs /dingtalk/token
    // (refresh-aware) before every tools/call. Returns the access token PLUS
    // the owner identity (userName/corpName/corpId) so the gateway can label
    // send-message receipts with the account it acted as. A DEFINITIVE token
    // failure (revoked/expired refresh token) drops the stored token and forces
    // an immediate config resync so the dingtalk-mcp-gateway server disappears
    // from the engine config instead of lingering with a dead token.
    this.bridgeServer.onDingtalkToken(async () => {
      let accessToken: string;
      try {
        accessToken = await getValidDingtalkAccessToken();
      } catch (error) {
        // 服务端明确拒收（客户登出/授权被撤销，refresh 失败报 401/invalid_grant）：
        // 这次 tools/call 已经要失败了（会走 401 → 引擎提示重扫），顺手把本地死 token
        // 清掉并广播状态变更，让所有窗口的 MCP 卡片立即从「已链接」翻回「连接」——
        // 否则用户在对话里看到重扫提示、回到 MCP 页却还是假的绿色已链接（见闭环
        // [[dingtalk-mcp-layer-split]]）。网络抖动等非拒收错误保持原样，不赖用户。
        if (isDefinitiveTokenFailure(error)) {
          console.warn('[DingTalk] bridge token fetch rejected by server — clearing token + broadcasting disconnected state.');
          clearDingtalkToken();
          this.broadcastServersChanged();
          // 8.1 特有：清 token 后重同步配置（预期重启网关），让引擎侧钉钉
          // MCP server 注册状态跟卡片一起翻面，而非只改了卡片状态。
          void this.deps.syncOpenClawConfig({
            reason: 'dingtalk-token-revoked',
            expectedImpact: OpenClawConfigImpact.Restart,
          }).catch(err =>
            console.error('[MCP] config sync error after DingTalk token revoke:', err),
          );
        }
        throw error;
      }
      const stored = loadDingtalkToken();
      // The token exchange never returns a userName (login logs: user=undefined),
      // which collapses receipt identity to the bare corp name. Fill it from
      // users/me once per process — logged in the MAIN log (the .mjs can't log:
      // stdout is the MCP protocol channel), so endpoint failures are visible.
      let userName = stored?.userName;
      if (!userName) {
        userName = await ensureDingtalkUserName(accessToken);
      }
      return {
        accessToken,
        expiresAt: stored?.expiresAt ?? 0,
        userName,
        corpName: stored?.corpName,
        corpId: stored?.corpId,
      };
    });
  }

  async askUserInternal(
    questions: AskUserRequest['questions'],
    timeoutMs?: number,
    options?: { sessionKey?: string },
  ): Promise<AskUserResponse | null> {
    if (!this.bridgeServer) return null;
    return await this.bridgeServer.askUserInternal(questions, timeoutMs, options);
  }

  resolveAskUser(requestId: string, response: AskUserResponse): void {
    this.bridgeServer?.resolveAskUser(requestId, response);
  }

  broadcastServersChanged(): void {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(McpIpcChannel.Changed);
      } catch {
        // ignore destroyed windows
      }
    });
  }

  private async getResolvedServers(): Promise<ResolvedMcpServer[]> {
    const startedAt = Date.now();
    const enabledServers = this.getStore().getEnabledServers();
    const resolved: ResolvedMcpServer[] = [];
    let optimizedCount = 0;
    let skippedCount = 0;
    let rawCount = 0;
    let builtInCount = 0;

    const electronPath = getElectronNodeRuntimePath();
    const npmBinDir = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'npm', 'bin')
      : '';
    const buildShimEnv = (): Record<string, string> => {
      const shimEnv: Record<string, string> = {
        LOBSTERAI_ELECTRON_PATH: electronPath,
      };
      if (npmBinDir) {
        shimEnv.LOBSTERAI_NPM_BIN_DIR = npmBinDir;
      }
      return shimEnv;
    };
    const pushRawStdioServer = async (server: typeof enabledServers[number]): Promise<void> => {
      const r = await resolveStdioCommand(server);
      // [2026-11-11 W1-2] 无主脚本的 node 进程不注入引擎：注入了引擎也为它白等
      // 满 30s initialize 超时（1111 现场「委屈」command=node 空args，当天每轮
      // run prep 都被拖 30s）。跳过即恢复该 server 加入前的 prep 速度。日志按
      // server 名去重——config sync 高频跑，不刷屏。
      if (r.nodeScriptMissing) {
        warnNodeScriptMissingOnce(server.name);
        return;
      }
      resolved.push({
        name: server.name,
        transportType: 'stdio',
        command: r.command,
        args: r.args,
        env: { ...buildShimEnv(), ...(r.env || {}) },
      });
    };

    for (const server of enabledServers) {
      // 钉钉连接器在 store 里只是一条「已安装」标记记录（见 handlers 的
      // InstallDingtalk）：它真正的 MCP server 是下面按 A 轨扫码令牌 resolve 注入的
      // dingtalk-mcp-gateway。这条记录不能当普通 server 再注入一次——它的 url 是占位
      // 值，注入后引擎里会多一条打不通的 server，还和 gateway 的能力重复。
      if (server.registryId === DINGTALK_REGISTRY_ID) continue;
      if (server.transportType === 'stdio') {
        const launchResolver = this.getLaunchResolverManager();
        if (launchResolver.canOptimize(server)) {
          const readyResolution = launchResolver.getReadyResolution(server);
          if (readyResolution) {
            optimizedCount++;
            const shimEnv: Record<string, string> = {
              LOBSTERAI_ELECTRON_PATH: electronPath,
            };
            if (npmBinDir) {
              shimEnv.LOBSTERAI_NPM_BIN_DIR = npmBinDir;
            }
            resolved.push({
              name: server.name,
              transportType: 'stdio',
              command: readyResolution.command,
              args: readyResolution.args || [],
              env: { ...shimEnv, ...(readyResolution.env || {}), ...(server.env || {}) },
            });
            continue;
          }

          const fingerprint = createMcpLaunchSourceFingerprint(server);
          const status = server.launchResolution?.sourceFingerprint === fingerprint
            ? server.launchResolution.status
            : McpLaunchResolutionStatus.Pending;
          if (
            status === McpLaunchResolutionStatus.Failed
            && launchResolver.shouldStartResolution(server, status)
          ) {
            skippedCount++;
            console.log(
              `[MCP] retrying stdio server "${server.name}" after recoverable managed launch resolution failure`,
            );
            this.ensureLaunchResolution(server.id, 'config-sync:recoverable-failed');
            continue;
          }
          if (
            status === McpLaunchResolutionStatus.Unsupported
            || status === McpLaunchResolutionStatus.Failed
          ) {
            rawCount++;
            if (status === McpLaunchResolutionStatus.Failed) {
              console.warn(
                `[MCP] using raw stdio command for server "${server.name}" because managed launch resolution failed`,
              );
            }
            await pushRawStdioServer(server);
            continue;
          }

          skippedCount++;
          console.log(
            `[MCP] skipping stdio server "${server.name}" while managed launch resolution is ${status}`,
          );
          if (launchResolver.shouldStartResolution(server, status)) {
            this.ensureLaunchResolution(server.id, `config-sync:${status}`);
          }
          continue;
        }

        rawCount++;
        await pushRawStdioServer(server);
      } else {
        resolved.push({
          name: server.name,
          transportType: server.transportType,
          url: server.url,
          headers: server.headers,
        });
      }
    }

    const askUserCallbackUrl = this.getAskUserCallbackUrl();
    const shouldEnableComputerUse = askUserCallbackUrl !== null
      && isComputerUseKitInstalled(this.deps.getStore());
    if (shouldEnableComputerUse) {
      const installResult = await installComputerUseRuntime();
      if (!installResult.success) {
        console.warn(`[MCP] failed to install Computer Use runtime: ${installResult.error || 'unknown error'}`);
      }
    }

    const computerUseServer = shouldEnableComputerUse
      ? resolveComputerUseMcpServer({
        askUserCallbackUrl,
        bridgeSecret: this.bridgeSecret,
        electronNodePath: electronPath,
      })
      : null;
    if (computerUseServer) {
      resolved.push(computerUseServer);
      builtInCount++;
    }

    // DingTalk mcp-gw bridge (Layer B): injected only while Layer A scan state
    // is connected (authenticated + token resolvable) and the bridge server is
    // up (the gateway script needs /dingtalk/token). A resolve failure (e.g.
    // MCP SDK missing) must not break the whole config sync — it just skips
    // this built-in server.
    try {
      // 无论 A 轨是否已链接，先把最新桥脚本无条件落盘（幂等写，内容不变
      // 不动文件）。之前脚本重写被 token 闸门挡住：token 失效期间拉的新代
      // 码脚本落不了盘，客户机重扫码前一直跑旧桥。写盘是纯本地操作，与
      // token 状态无关。
      ensureDingtalkMcpGatewayServerScript();
      // 只有 A 轨令牌有效（refresh 未过期）才注入 dingtalk-mcp-gateway。
      // 未链接时网关里的 28 个 server 全是空转——每次 tools/call 都拿不到 token
      // 报错，引擎侧代理却可能无视错误谎报「已发送」。工具直接不存在，
      // 发送链路就从根上没有依据，想发必须先回 MCP 市场扫码连接（见
      // [[dingtalk-mcp-layer-split]]）。
      const dingtalkTokenCallbackUrl = this.getDingtalkTokenCallbackUrl();
      const dingtalkAuthStatus = getDingtalkAuthStatus();
      const dingtalkLinked = dingtalkAuthStatus.authenticated;
      // 判定「为什么没注入」，而不是只记「没注入」：no-local-token（没扫码 /
      // refresh 过期）与 no-callback-url / resolve-failed（桥服务 / SDK 缺失）
      // 是三种完全不同的客户现场，卡片状态和事后诊断都要能区分。
      let dingtalkInjectReason: DingtalkInjectReason;
      let dingtalkServer: ResolvedMcpServer | null = null;
      if (!dingtalkTokenCallbackUrl) {
        dingtalkInjectReason = 'no-callback-url';
      } else if (!dingtalkLinked) {
        dingtalkInjectReason = 'no-local-token';
      } else {
        dingtalkServer = resolveDingtalkMcpGatewayServer({
          electronNodePath: electronPath,
          dingtalkTokenCallbackUrl,
          bridgeSecret: this.bridgeSecret,
        });
        dingtalkInjectReason = dingtalkServer ? 'injected' : 'resolve-failed';
      }
      // 这次判定既落盘也留在内存里给卡片读：客户端报「卡片显示已连接、对话里却
      // 说未连接」时，卡片口径与本处不同（卡片看 A||B 两轨，此处只看 A 轨 +
      // 回调 URL），而且配置同步只在少数时刻发生（启动/扫码/安装），凭证完全可能
      // 在同步之后才到位——卡片读不到这次判定，就只能靠「工具列表里没钉钉工具」
      // 反推，于是停在假的「已链接」上（见 [[dingtalk-mcp-layer-split]]）。
      this.dingtalkInjectState = {
        at: Date.now(),
        injected: dingtalkServer !== null,
        reason: dingtalkInjectReason,
      };
      coworkLog(
        'INFO',
        'dingtalk-inject',
        `引擎注入判定：callbackUrl=${dingtalkTokenCallbackUrl ? '有' : '无'} 本地令牌valid=${dingtalkAuthStatus.authenticated} → 注入dingtalk-mcp-gateway=${dingtalkServer ? '是' : '否'}（${dingtalkInjectReason}）`,
      );
      if (dingtalkServer) {
        resolved.push(dingtalkServer);
        builtInCount++;
      }
    } catch (error) {
      console.warn('[MCP] failed to resolve DingTalk mcp-gateway server:', error);
    }

    // ===== 天问知识库内置 MCP Server =====
    // 条件：tianwen_config 中 apiKey + kbId 均就绪时注入 search_knowledge 工具。
    // 仿 dingtalk 模式：ensureScript → resolve（条件判断）→ push。
    try {
      const tianwenConfig: TianwenConfig | undefined = getTianwenConfig(
        this.deps.getStore(),
        this.deps.getAccountOwnerKey(),
      );
      if (tianwenConfig?.apiKey && tianwenConfig?.kbId) {
        const tianwenServer = resolveTianwenKbMcpServer({
          electronNodePath: electronPath,
          config: tianwenConfig,
        });
        if (tianwenServer) {
          resolved.push(tianwenServer);
          builtInCount++;
        }
      }
    } catch (error) {
      console.warn('[MCP] failed to resolve Tianwen KB server:', error);
    }

    console.log(
      `[MCP] resolved ${resolved.length}/${enabledServers.length} enabled server(s) for OpenClaw in ${Date.now() - startedAt}ms; optimized=${optimizedCount}, raw=${rawCount}, skipped=${skippedCount}, builtIn=${builtInCount}`,
    );
    return resolved;
  }
}
