import crypto from 'crypto';
import { app, BrowserWindow } from 'electron';
import path from 'path';

import { ASK_USER_QUESTION_TOOL_NAME, SESSION_AGNOSTIC_PERMISSION_SESSION_ID } from '../../shared/cowork/constants';
import { McpIpcChannel } from '../../shared/mcp/constants';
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
  McpBridgeServer,
  type MediaGenerationRequest,
  type MediaGenerationResponse,
  type WebSearchRequest,
  type WebSearchResponse,
} from '../libs/mcpBridgeServer';
import { OpenClawConfigImpact } from '../libs/openclawConfigImpact';
import type { ResolvedMcpServer } from '../libs/openclawConfigSync';
import { resolveLocalDesktopCoworkSessionIdByOpenClawSessionKey } from '../libs/openclawLocalSessionResolver';
import { resolveStdioCommand } from '../libs/resolveStdioCommand';
import type { SqliteStore } from '../sqliteStore';
import { ensureDingtalkUserName, getDingtalkAuthStatus, getValidDingtalkAccessToken, isDefinitiveTokenFailure } from './dingtalkMcpAuth';
import { ensureDingtalkMcpGatewayServerScript, resolveDingtalkMcpGatewayServer } from './dingtalkMcpGatewayServer';
import { clearDingtalkToken, loadDingtalkToken } from './dingtalkTokenStore';
import { createMcpLaunchSourceFingerprint, McpLaunchResolutionStatus } from './mcpLaunchResolution';
import { McpLaunchResolverManager } from './mcpLaunchResolverManager';
import { McpStore } from './mcpStore';

export type { AskUserResponse, MediaGenerationRequest, MediaGenerationResponse };

export interface McpRuntimeDeps {
  getStore: () => SqliteStore;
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
  private mediaGenerationHandler:
    | ((request: MediaGenerationRequest) => Promise<MediaGenerationResponse>)
    | null = null;
  private browserToolHandler:
    | ((request: BrowserToolRequest) => Promise<BrowserToolResponse>)
    | null = null;
  private webSearchHandler:
    | ((request: WebSearchRequest) => Promise<WebSearchResponse>)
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

  setWebSearchHandler(
    handler: (request: WebSearchRequest) => Promise<WebSearchResponse>,
  ): void {
    this.webSearchHandler = handler;
    this.bridgeServer?.onWebSearch(handler);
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

  getBridgeSecret(): string {
    return this.bridgeSecret;
  }

  getResolvedServersCache(): ResolvedMcpServer[] {
    return this.resolvedServersCache;
  }

  async refreshResolvedServersCache(): Promise<ResolvedMcpServer[]> {
    this.resolvedServersCache = await this.getResolvedServers();
    return this.resolvedServersCache;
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

    if (this.webSearchHandler) {
      this.bridgeServer.onWebSearch(this.webSearchHandler);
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
      resolved.push({
        name: server.name,
        transportType: 'stdio',
        command: r.command,
        args: r.args,
        env: { ...buildShimEnv(), ...(r.env || {}) },
      });
    };

    for (const server of enabledServers) {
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
      const dingtalkServer = dingtalkTokenCallbackUrl && dingtalkLinked
        ? resolveDingtalkMcpGatewayServer({
          electronNodePath: electronPath,
          dingtalkTokenCallbackUrl,
          bridgeSecret: this.bridgeSecret,
        })
        : null;
      // 引擎侧注入判定落盘：客户端报「卡片显示已连接、对话里却说未连接」时，
      // 卡片口径与本处不同（卡片看 A||B 两轨，此处只看 A 轨 + 回调 URL），
      // 日志里必须能对上这次同步到底注没注入 dingtalk-mcp-gateway ——
      // 没这行就只能靠「工具列表里没钉钉工具」反推。
      coworkLog(
        'INFO',
        'dingtalk-inject',
        `引擎注入判定：callbackUrl=${dingtalkTokenCallbackUrl ? '有' : '无'} 本地令牌valid=${dingtalkAuthStatus.authenticated} → 注入dingtalk-mcp-gateway=${dingtalkServer ? '是' : '否'}`,
      );
      if (dingtalkServer) {
        resolved.push(dingtalkServer);
        builtInCount++;
      }
    } catch (error) {
      console.warn('[MCP] failed to resolve DingTalk mcp-gateway server:', error);
    }

    console.log(
      `[MCP] resolved ${resolved.length}/${enabledServers.length} enabled server(s) for OpenClaw in ${Date.now() - startedAt}ms; optimized=${optimizedCount}, raw=${rawCount}, skipped=${skippedCount}, builtIn=${builtInCount}`,
    );
    return resolved;
  }
}
