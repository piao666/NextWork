/**
 * McpBridgeServer — authenticated loopback callbacks shared by OpenClaw integrations.
 *
 * Provides AskUser, media-generation, and in-app browser endpoints. Binds to
 * 127.0.0.1 only and requires the per-process bridge secret.
 */
import crypto from 'crypto';
import http from 'http';

import { MemoryErrorCode, MemoryWrite, type MemoryWriteRequest, type MemoryWriteResponse } from '../../shared/memory/constants';
import { MemoryFileError } from './memoryFileAtomic';
export type { MemoryWriteRequest, MemoryWriteResponse } from '../../shared/memory/constants';

import {
  listenWithLoopbackPortCandidates,
  LOOPBACK_FIXED_PORT_BASES,
  loopbackPortCandidates,
} from './loopbackFixedPort';
import { serializeForLog } from './sanitizeForLog';

const log = (level: string, msg: string) => {
  const formatted = `[McpBridge:HTTP][${level}] ${msg}`;
  if (level === 'ERROR') {
    console.error(formatted);
  } else if (level === 'WARN') {
    console.warn(formatted);
  } else if (level === 'DEBUG') {
    console.debug(formatted);
  } else {
    console.log(formatted);
  }
};

export type AskUserRequest = {
  requestId: string;
  sessionKey?: string;
  questions: Array<{
    /**
     * 渲染端 answers 的 key（`getAnswerKey = id ?? question`）。正文留空的提问
     * （如视频生成确认）必须给 id，否则 answers 的 key 会退化成空字符串。
     */
    id?: string;
    question: string;
    header?: string;
    title?: string;
    subtitle?: string;
    options: Array<{ label: string; description?: string }>;
    multiSelect?: boolean;
  }>;
};

export type AskUserResponse = {
  behavior: 'allow' | 'deny';
  answers?: Record<string, string>;
  /**
   * 超时兜底产生的 deny（无人应答），与用户主动拒绝/关卡片区分开：
   * 调用方据此说「确认超时」而不是「用户取消」，免得把系统兜底说成用户意图。
   */
  timedOut?: boolean;
};

type PendingAskUser = {
  requestId: string;
  resolve: (response: AskUserResponse) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type MediaGenerationRequest = {
  tool: string;
  args: Record<string, unknown>;
  context: {
    sessionKey: string;
    toolCallId: string;
  };
};

export type MediaGenerationResponse = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  details?: Record<string, unknown>;
};

export type BrowserToolRequest = {
  tool: string;
  args: Record<string, unknown>;
};

export type BrowserToolResponse = {
  content: Array<Record<string, unknown>>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export type EditorToolRequest = BrowserToolRequest;
export type EditorToolResponse = BrowserToolResponse;
export type EditorToolHandler = (request: EditorToolRequest) => Promise<EditorToolResponse>;

export type DingtalkTokenResponse = {
  accessToken: string;
  expiresAt: number;
  /** Owner identity (non-secret) — the gateway labels send receipts with it. */
  userName?: string;
  corpName?: string;
  corpId?: string;
};

export type WebSearchRequest = {
  query: string;
  count?: number;
  language?: string;
  country?: string;
  freshness?: string;
};

export type WebSearchResponse = Record<string, unknown> & {
  success: boolean;
};

/** nextwork-widget-renderer 插件的出图回调（见 widgetRenderService.ts）。 */
export type WidgetRenderBridgeRequest = {
  sessionKey: string;
  runId?: string;
  toolCallId?: string;
  title?: string;
  widgetCode: string;
};

export type WidgetRenderBridgeResponse =
  | { action: 'replace'; widgetCode: string; model: string }
  | { action: 'passthrough' }
  | { action: 'block'; reason: string };

export class McpBridgeServer {
  private server: http.Server | null = null;
  private _port: number | null = null;
  private readonly secret: string;
  private readonly pendingAskUser = new Map<string, PendingAskUser>();
  private onAskUserCallback: ((request: AskUserRequest) => void) | null = null;
  private onAskUserDismissCallback: ((requestId: string) => void) | null = null;
  private onMediaGenerationCallback: ((request: MediaGenerationRequest) => Promise<MediaGenerationResponse>) | null = null;
  private onBrowserToolCallback: ((request: BrowserToolRequest) => Promise<BrowserToolResponse>) | null = null;
  private readonly editorTools = new Map<string, { editorName: string; handler: EditorToolHandler }>();
  private onDingtalkTokenCallback: (() => Promise<DingtalkTokenResponse>) | null = null;
  private onWebSearchCallback: ((request: WebSearchRequest) => Promise<WebSearchResponse>) | null = null;
  private onWidgetRenderCallback:
    | ((request: WidgetRenderBridgeRequest, signal: AbortSignal) => Promise<WidgetRenderBridgeResponse>)
    | null = null;

  private onMemoryWriteCallback: ((request: MemoryWriteRequest) => Promise<MemoryWriteResponse>) | null = null;

  constructor(secret: string) {
    this.secret = secret;
    log('INFO', `McpBridgeServer created, secret prefix="${secret.slice(0, 8)}…"`);
  }

  get port(): number | null {
    return this._port;
  }

  get memoryWriteCallbackUrl(): string | null {
    return this._port ? 'http://127.0.0.1:' + this._port + MemoryWrite.BridgePath : null;
  }

  onMemoryWrite(callback: (request: MemoryWriteRequest) => Promise<MemoryWriteResponse>): void {
    this.onMemoryWriteCallback = callback;
  }

  get askUserCallbackUrl(): string | null {
    return this._port ? `http://127.0.0.1:${this._port}/askuser` : null;
  }

  get mediaCallbackUrl(): string | null {
    return this._port ? `http://127.0.0.1:${this._port}/media-generation/tool` : null;
  }

  get browserCallbackUrl(): string | null {
    return this._port ? `http://127.0.0.1:${this._port}/browser/tool` : null;
  }

  editorCallbackUrl(route: string): string | null {
    return this._port ? `http://127.0.0.1:${this._port}/${route}/tool` : null;
  }

  get dingtalkTokenCallbackUrl(): string | null {
    return this._port ? `http://127.0.0.1:${this._port}/dingtalk/token` : null;
  }

  get webSearchCallbackUrl(): string | null {
    return this._port ? `http://127.0.0.1:${this._port}/web-search` : null;
  }

  get widgetRenderCallbackUrl(): string | null {
    return this._port ? `http://127.0.0.1:${this._port}/widget-render` : null;
  }

  /**
   * Register a callback that fires when an AskUserQuestion request arrives.
   * The callback should show a modal and eventually call resolveAskUser().
   */
  onAskUser(callback: (request: AskUserRequest) => void): void {
    this.onAskUserCallback = callback;
  }

  /**
   * Register a callback that fires when an AskUser request is dismissed (timeout or resolved).
   * The callback should close the modal in the renderer.
   */
  onAskUserDismiss(callback: (requestId: string) => void): void {
    this.onAskUserDismissCallback = callback;
  }

  /**
   * Register a callback for media generation tool requests.
   * The callback should call lobsterai-server and return the result.
   */
  onMediaGeneration(callback: (request: MediaGenerationRequest) => Promise<MediaGenerationResponse>): void {
    this.onMediaGenerationCallback = callback;
  }

  onBrowserTool(callback: (request: BrowserToolRequest) => Promise<BrowserToolResponse>): void {
    this.onBrowserToolCallback = callback;
  }

  onEditorTool(route: string, editorName: string, handler: EditorToolHandler): void {
    this.editorTools.set(route, { editorName, handler });
  }

  onWebSearch(callback: (request: WebSearchRequest) => Promise<WebSearchResponse>): void {
    this.onWebSearchCallback = callback;
  }

  onWidgetRender(
    callback: (request: WidgetRenderBridgeRequest, signal: AbortSignal) => Promise<WidgetRenderBridgeResponse>,
  ): void {
    this.onWidgetRenderCallback = callback;
  }

  /**
   * Register the DingTalk access-token provider. The dingtalk-mcp-gateway stdio
   * server (userData/mcp-bridge/bin) POSTs /dingtalk/token before every
   * tools/call; the provider returns a valid access token (refreshing as
   * needed) plus the owner identity, and throws when the user must re-scan
   * (refresh token expired).
   */
  onDingtalkToken(callback: () => Promise<DingtalkTokenResponse>): void {
    this.onDingtalkTokenCallback = callback;
  }

  /**
   * Resolve a pending AskUserQuestion request (called when user clicks in the modal).
   */
  resolveAskUser(requestId: string, response: AskUserResponse): void {
    const pending = this.pendingAskUser.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingAskUser.delete(requestId);
    pending.resolve(response);
  }

  /**
   * Programmatic ask-user request from within the main process.
   * Reuses the same pending/resolve/callback infrastructure as the HTTP endpoint
   * but skips HTTP and authentication.
   */
  async askUserInternal(
    questions: AskUserRequest['questions'],
    timeoutMs = 120_000,
    options: { sessionKey?: string } = {},
  ): Promise<AskUserResponse> {
    const requestId = crypto.randomUUID();
    const sessionKey = options.sessionKey?.trim() || undefined;
    log('INFO', `AskUser (internal) request, requestId=${requestId}`);

    return new Promise<AskUserResponse>((resolve) => {
      const timer = setTimeout(() => {
        log('INFO', `AskUser (internal) timeout, requestId=${requestId}`);
        this.pendingAskUser.delete(requestId);
        this.onAskUserDismissCallback?.(requestId);
        resolve({ behavior: 'deny', timedOut: true });
      }, timeoutMs);

      this.pendingAskUser.set(requestId, { requestId, resolve, timer });

      if (this.onAskUserCallback) {
        this.onAskUserCallback({ requestId, questions, sessionKey });
      } else {
        log('WARN', 'AskUser callback not registered, denying (internal)');
        clearTimeout(timer);
        this.pendingAskUser.delete(requestId);
        resolve({ behavior: 'deny' });
      }
    });
  }

  /**
   * Start the HTTP callback server.
   *
   * Binds fixed candidate ports first so the callbackUrl written into the
   * engine's openclaw.json stays byte-identical across app restarts (random
   * ports re-triggered the engine's full startup preflight every boot). Busy
   * candidates fall through to an OS-assigned port.
   */
  async start(): Promise<number> {
    if (this.server) {
      throw new Error('McpBridgeServer is already running');
    }

    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        this.handleRequest(req, res).catch((err) => {
          log('ERROR', `Unhandled error in handleRequest: ${err instanceof Error ? err.message : String(err)}`);
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Internal server error' }));
          }
        });
      });

      listenWithLoopbackPortCandidates(
        srv,
        '127.0.0.1',
        loopbackPortCandidates(LOOPBACK_FIXED_PORT_BASES.mcpBridge),
      ).then(
        (port) => {
          srv.on('error', (err) => {
            log('ERROR', `HTTP server error: ${err instanceof Error ? err.message : String(err)}`);
          });
          this._port = port;
          this.server = srv;
          log('INFO', `McpBridgeServer listening on http://127.0.0.1:${port}`);
          resolve(port);
        },
        (err) => {
          log('ERROR', `HTTP server error: ${err instanceof Error ? err.message : String(err)}`);
          reject(err);
        },
      );
    });
  }

  /**
   * Stop the HTTP callback server.
   */
  async stop(): Promise<void> {
    if (!this.server) return;

    return new Promise((resolve) => {
      this.server!.close(() => {
        log('INFO', 'McpBridgeServer stopped');
        this.server = null;
        this._port = null;
        resolve();
      });
      // Force-close open connections after a short timeout
      setTimeout(() => {
        this.server?.closeAllConnections?.();
      }, 2000);
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    log('DEBUG', `HTTP ${req.method} ${req.url}`);

    if (req.method !== 'POST') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    // Verify secret token (accept any of the known header name for backwards compats)
    const authHeader = req.headers['x-mcp-bridge-secret'] || req.headers['x-ask-user-secret'] || req.headers['x-lobster-media-secret'];
    if (authHeader !== this.secret) {
      log('WARN', `Auth rejected for ${req.url}: header=${authHeader ? 'present-but-mismatch' : 'missing'}`);
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    if (req.url === MemoryWrite.BridgePath) {
      await this.handleMemoryWrite(req, res);
      return;
    }

    if (req.url?.startsWith('/askuser')) {
      await this.handleAskUser(req, res);
      return;
    }

    if (req.url?.startsWith('/media-generation/tool')) {
      await this.handleMediaGeneration(req, res);
      return;
    }

    if (req.url?.startsWith('/browser/tool')) {
      await this.handleBrowserTool(req, res);
      return;
    }

    const editorRoute = /^\/([a-z][a-z0-9-]*)\/tool(?:[/?]|$)/.exec(req.url ?? '')?.[1];
    const editorTool = editorRoute ? this.editorTools.get(editorRoute) : undefined;
    if (editorTool) {
      await this.handleEditorTool(req, res, editorTool.handler, editorTool.editorName);
      return;
    }

    if (req.url?.startsWith('/dingtalk/token')) {
      await this.handleDingtalkToken(req, res);
      return;
    }

    if (req.url?.startsWith('/web-search')) {
      await this.handleWebSearch(req, res);
      return;
    }

    if (req.url?.startsWith('/widget-render')) {
      await this.handleWidgetRender(req, res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  }

  private async handleAskUser(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const ASKUSER_TIMEOUT_MS = 120_000;

    try {
      const body = await this.readBody(req);
      const input = JSON.parse(body) as { questions?: unknown[]; sessionKey?: unknown };
      const sessionKey = typeof input.sessionKey === 'string' && input.sessionKey.trim()
        ? input.sessionKey.trim()
        : undefined;
      log('INFO', `AskUser request received, questions=${Array.isArray(input.questions) ? input.questions.length : 0}`);

      if (!Array.isArray(input.questions) || input.questions.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing or empty "questions" field' }));
        return;
      }

      const requestId = crypto.randomUUID();
      log('INFO', `AskUser waiting for user response, requestId=${requestId}`);

      // Create a Promise that resolves when the user responds or timeout
      const userResponse = await new Promise<AskUserResponse>((resolve) => {
        const timer = setTimeout(() => {
          log('INFO', `AskUser timeout, requestId=${requestId}`);
          this.pendingAskUser.delete(requestId);
          this.onAskUserDismissCallback?.(requestId);
          resolve({ behavior: 'deny' });
        }, ASKUSER_TIMEOUT_MS);

        this.pendingAskUser.set(requestId, { requestId, resolve, timer });

        // Notify LobsterAI to show the modal
        if (this.onAskUserCallback) {
          this.onAskUserCallback({
            requestId,
            sessionKey,
            questions: input.questions as AskUserRequest['questions'],
          });
        } else {
          log('WARN', 'AskUser callback not registered, denying');
          clearTimeout(timer);
          this.pendingAskUser.delete(requestId);
          resolve({ behavior: 'deny' });
        }
      });

      log('INFO', `AskUser resolved, requestId=${requestId} behavior=${userResponse.behavior}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(userResponse));
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      log('ERROR', `AskUser request error: ${errMsg}`);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ behavior: 'deny' }));
    }
  }

  private async handleMediaGeneration(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const t0 = Date.now();
    try {
      const body = await this.readBody(req);
      const request = JSON.parse(body) as MediaGenerationRequest;
      const action = typeof request.args?.action === 'string' ? request.args.action : 'generate';
      const model = typeof request.args?.model === 'string' ? request.args.model : '';
      const prompt = typeof request.args?.prompt === 'string' ? request.args.prompt : '';
      log('INFO', `Media generation request received for tool="${request.tool}" action="${action}" toolCallId="${request.context?.toolCallId ?? ''}" sessionKey="${request.context?.sessionKey?.slice(0, 30)}…" args=${serializeForLog({
        action,
        model,
        promptLength: prompt.length,
        hasImage: typeof request.args?.image === 'string',
        imageCount: Array.isArray(request.args?.images) ? request.args.images.length : undefined,
        hasVideo: typeof request.args?.video === 'string',
        videoCount: Array.isArray(request.args?.videos) ? request.args.videos.length : undefined,
        aspectRatio: request.args?.aspectRatio,
        resolution: request.args?.resolution,
        size: request.args?.size,
        count: request.args?.count,
        durationSeconds: request.args?.durationSeconds,
        // 2026-12-03 现场 902972c1：模型把时长写成 `duration`，这行日志里看不到它，
        // 排查时误以为「模型没要求时长」。把常见错名和归一后的值一并打出来。
        durationAlias: request.args?.duration ?? request.args?.duration_seconds,
      })}`);

      if (!request.tool || !request.context?.sessionKey) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ content: [{ type: 'text', text: 'Missing tool or context.sessionKey' }], isError: true }));
        return;
      }

      if (!this.onMediaGenerationCallback) {
        log('WARN', 'Media generation callback not registered');
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ content: [{ type: 'text', text: 'Media generation service not available.' }], isError: true }));
        return;
      }

      const result = await this.onMediaGenerationCallback(request);
      const contentPreview = serializeForLog(result.content);
      log('INFO', `Media generation completed for tool="${request.tool}" in ${Date.now() - t0}ms with isError=${result.isError ?? false}. Details=${serializeForLog(result.details ?? {})} Result=${contentPreview}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      log('ERROR', `Media generation request failed after ${Date.now() - t0}ms: ${errMsg}`);
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ content: [{ type: 'text', text: `Media generation error: ${errMsg}` }], isError: true }));
      }
    }
  }

  private async handleBrowserTool(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const startedAt = Date.now();
    try {
      const body = await this.readBody(req);
      const request = JSON.parse(body) as BrowserToolRequest;
      if (typeof request.tool !== 'string' || !request.tool.trim()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          content: [{ type: 'text', text: 'Missing browser tool name.' }],
          isError: true,
        }));
        return;
      }
      if (!this.onBrowserToolCallback) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          content: [{ type: 'text', text: 'LobsterAI in-app browser is not ready.' }],
          isError: true,
        }));
        return;
      }

      const result = await this.onBrowserToolCallback({
        tool: request.tool,
        args: request.args && typeof request.args === 'object' && !Array.isArray(request.args)
          ? request.args
          : {},
      });
      log('DEBUG', `Browser tool "${request.tool}" completed in ${Date.now() - startedAt}ms`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log('ERROR', `Browser tool request failed after ${Date.now() - startedAt}ms: ${message}`);
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          content: [{ type: 'text', text: `LobsterAI browser error: ${message}` }],
          isError: true,
        }));
      }
    }
  }

  private async handleEditorTool(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    callback: EditorToolHandler,
    editorName: string,
  ): Promise<void> {
    const startedAt = Date.now();
    const reply = (status: number, payload: BrowserToolResponse): void => {
      if (res.writableEnded) return;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    try {
      const request = JSON.parse(await this.readBody(req)) as EditorToolRequest;
      if (typeof request.tool !== 'string' || !request.tool.trim()) {
        reply(400, { content: [{ type: 'text', text: `Missing ${editorName} tool name.` }], isError: true });
        return;
      }
      const result = await callback({
        tool: request.tool,
        args: request.args && typeof request.args === 'object' && !Array.isArray(request.args)
          ? request.args
          : {},
      });
      log('INFO', `${editorName} tool ${request.tool} completed in ${Date.now() - startedAt}ms with isError=${result.isError ?? false}`);
      reply(200, result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log('ERROR', `${editorName} tool request failed after ${Date.now() - startedAt}ms: ${message}`);
      reply(500, {
        content: [{ type: 'text', text: `LobsterAI ${editorName} editor error: ${message}` }],
        isError: true,
      });
    }
  }

  private async handleDingtalkToken(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      // Consume the (empty) request body so the socket is not left dangling.
      await this.readBody(req);

      if (!this.onDingtalkTokenCallback) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'DingTalk token provider not registered' }));
        return;
      }

      const token = await this.onDingtalkTokenCallback();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(token));
    } catch (error) {
      // Not logged in / refresh token expired. 401 (not 503) so the gateway
      // .mjs surfaces its 'please re-scan' error — the auth is definitively
      // dead, not a transient service outage.
      const errMsg = error instanceof Error ? error.message : String(error);
      log('WARN', `DingTalk token request failed: ${errMsg}`);
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'DingTalk token unavailable', detail: errMsg }));
    }
  }

  private async handleWebSearch(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const startedAt = Date.now();
    try {
      const body = await this.readBody(req);
      const input = JSON.parse(body) as Partial<WebSearchRequest>;
      if (typeof input.query !== 'string' || !input.query.trim()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: false,
          error: { code: 'INVALID_QUERY', message: 'query is required', retryable: false },
        }));
        return;
      }
      if (!this.onWebSearchCallback) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: false,
          error: { code: 'DOUBAO_UNAVAILABLE', message: 'Web search is not ready', retryable: true },
        }));
        return;
      }

      const result = await this.onWebSearchCallback(input as WebSearchRequest);
      log('INFO', `Web search completed in ${Date.now() - startedAt}ms, success=${result.success}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log('ERROR', `Web search failed after ${Date.now() - startedAt}ms: ${message}`);
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Web search request failed', retryable: true },
        }));
      }
    }
  }

  /**
   * 出图回调。处理器未注册时回 passthrough（插件放行原参数，主模型写的若是说明书
   * 会被 show_widget 当文本渲染 —— 只在启动窗口内可能发生，比整轮拦死好）。
   * 插件断开连接（工具调用被取消）时中止生成。
   */
  private async handleWidgetRender(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const startedAt = Date.now();
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const body = await this.readBody(req);
      const input = JSON.parse(body) as Partial<WidgetRenderBridgeRequest>;
      if (typeof input.sessionKey !== 'string' || typeof input.widgetCode !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'sessionKey and widgetCode are required' }));
        return;
      }
      if (!this.onWidgetRenderCallback) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ action: 'passthrough' }));
        return;
      }
      const result = await this.onWidgetRenderCallback(input as WidgetRenderBridgeRequest, controller.signal);
      log('INFO', `Widget render ${result.action} in ${Date.now() - startedAt}ms`);
      if (!res.writableEnded) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log('ERROR', `Widget render failed after ${Date.now() - startedAt}ms: ${message}`);
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Widget render failed' }));
      }
    }
  }

  private async handleMemoryWrite(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let dispatching = false;
    try {
      const body = await this.readBody(req, MemoryWrite.MaxRequestBodyBytes, 10_000);
      const input = JSON.parse(body) as Partial<MemoryWriteRequest> | null;
      if (!input || typeof input.text !== 'string' || !input.text.trim()
        || typeof input.agentId !== 'string' || !input.agentId.trim()
        || typeof input.sessionKey !== 'string' || !input.sessionKey.trim()
        || (input.trigger !== undefined && typeof input.trigger !== 'string')) {
        throw new MemoryFileError(MemoryErrorCode.InvalidInput, 'Text and trusted session identity are required.');
      }
      if (!this.onMemoryWriteCallback) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, code: MemoryErrorCode.Unavailable, error: 'Memory service is unavailable.' }));
        return;
      }
      dispatching = true;
      const trigger = input.trigger?.trim();
      const result = await this.onMemoryWriteCallback({
        text: input.text,
        agentId: input.agentId,
        sessionKey: input.sessionKey,
        ...(trigger ? { trigger } : {}),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (error) {
      const code = error instanceof MemoryFileError ? error.code : dispatching ? MemoryErrorCode.Io : MemoryErrorCode.InvalidInput;
      if (dispatching) console.error('[MemoryBridge] Write handler failed.', error);
      res.writeHead(dispatching ? 500 : code === MemoryErrorCode.TooLarge ? 413 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, code, error: dispatching ? 'Memory write failed.' : 'Invalid memory write request.' }));
    }
  }

  private readBody(req: http.IncomingMessage, maxBytes = Infinity, timeoutMs?: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      let failed = false;
      const fail = (error: Error) => {
        failed = true;
        chunks.length = 0;
        if (timer) clearTimeout(timer);
        reject(error);
      };
      const timer = timeoutMs ? setTimeout(() => fail(new Error('Request body timeout.')), timeoutMs) : undefined;
      req.on('data', (chunk: Buffer) => {
        if (failed) return;
        bytes += chunk.length;
        if (bytes > maxBytes) {
          fail(new MemoryFileError(MemoryErrorCode.TooLarge, 'Request body is too large.'));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (timer) clearTimeout(timer);
        if (!failed) resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', fail);
      req.on('aborted', () => fail(new Error('Request aborted.')));
    });
  }
}
