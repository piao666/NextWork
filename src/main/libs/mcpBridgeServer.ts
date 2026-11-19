/**
 * McpBridgeServer — authenticated loopback callbacks shared by OpenClaw integrations.
 *
 * Provides AskUser, media-generation, and in-app browser endpoints. Binds to
 * 127.0.0.1 only and requires the per-process bridge secret.
 */
import crypto from 'crypto';
import http from 'http';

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

/**
 * MEMORY.md 受控写入请求。
 *
 * `text` 是模型给出的「一条事实」，主进程调用 `addMemoryEntry` 走完整的语义
 * 去重 gate（阈值 / 只差数字否决 / 长度下限都在那边）。这里刻意不接受
 * 「整份文件内容」或条目 id——agent 只有追加一条记忆这一种写入能力，改、删
 * 仍由用户通过设置页操作。
 *
 * **不接受 `section`**：`addMemoryEntry` 按文件尾部现存 heading 分组，没有
 * 「指定分组」这个参数。曾经透传过一个 `section` 字段，但它在这里被丢弃、
 * 永不生效——留着一个骗模型的参数比没有更糟。
 */
export type MemoryWriteRequest = {
  text: string;
};

export type MemoryWriteResponse = {
  success: boolean;
  /** 本次是否真的新增了一条（false 且 success=true 表示命中判重）。 */
  written?: boolean;
  /** 命中判重时已有的那条（`OpenClawMemoryEntry` 形状）。 */
  entry?: {
    id: string;
    text: string;
    section?: string;
  } | null;
  /** 命中判重时的相似度（0–1）。 */
  matchScore?: number;
  duplicate?: boolean;
  /** 文件在读写窗口内被别的写入方改动，调用方应重试。 */
  conflict?: boolean;
  error?: string;
};

export class McpBridgeServer {
  private server: http.Server | null = null;
  private _port: number | null = null;
  private readonly secret: string;
  private readonly pendingAskUser = new Map<string, PendingAskUser>();
  private onAskUserCallback: ((request: AskUserRequest) => void) | null = null;
  private onAskUserDismissCallback: ((requestId: string) => void) | null = null;
  private onMediaGenerationCallback: ((request: MediaGenerationRequest) => Promise<MediaGenerationResponse>) | null = null;
  private onBrowserToolCallback: ((request: BrowserToolRequest) => Promise<BrowserToolResponse>) | null = null;
  private onDingtalkTokenCallback: (() => Promise<DingtalkTokenResponse>) | null = null;
  private onWebSearchCallback: ((request: WebSearchRequest) => Promise<WebSearchResponse>) | null = null;
  private onMemoryWriteCallback: ((request: MemoryWriteRequest) => Promise<MemoryWriteResponse>) | null = null;

  constructor(secret: string) {
    this.secret = secret;
    log('INFO', `McpBridgeServer created, secret prefix="${secret.slice(0, 8)}…"`);
  }

  get port(): number | null {
    return this._port;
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

  get dingtalkTokenCallbackUrl(): string | null {
    return this._port ? `http://127.0.0.1:${this._port}/dingtalk/token` : null;
  }

  get webSearchCallbackUrl(): string | null {
    return this._port ? `http://127.0.0.1:${this._port}/web-search` : null;
  }

  get memoryWriteCallbackUrl(): string | null {
    return this._port ? `http://127.0.0.1:${this._port}/memory/write` : null;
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

  onWebSearch(callback: (request: WebSearchRequest) => Promise<WebSearchResponse>): void {
    this.onWebSearchCallback = callback;
  }

  /**
   * MEMORY.md 受控接入口。
   *
   * 回调由主进程注入（`addMemoryEntry`），插件侧只负责转发——判重逻辑必须
   * 只有一份实现，不能复制到网关进程。
   */
  onMemoryWrite(callback: (request: MemoryWriteRequest) => Promise<MemoryWriteResponse>): void {
    this.onMemoryWriteCallback = callback;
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

    if (req.url?.startsWith('/dingtalk/token')) {
      await this.handleDingtalkToken(req, res);
      return;
    }

    if (req.url?.startsWith('/web-search')) {
      await this.handleWebSearch(req, res);
      return;
    }

    if (req.url?.startsWith('/memory/write')) {
      await this.handleMemoryWrite(req, res);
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

  private async handleMemoryWrite(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const startedAt = Date.now();
    try {
      const body = await this.readBody(req);
      const input = JSON.parse(body) as Partial<MemoryWriteRequest>;
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      if (!text) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'memory text is required' }));
        return;
      }
      if (!this.onMemoryWriteCallback) {
        // 503 而不是 200+error：工具侧据此走 isError 分支，模型会看到「记忆服务
        // 未就绪」而不是把一次未落盘的写入当成成功。
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'memory write service is not ready' }));
        return;
      }

      const result = await this.onMemoryWriteCallback({ text });
      log(
        'INFO',
        `Memory write ${result.success ? (result.duplicate ? 'duplicate' : 'saved') : 'failed'} `
        + `in ${Date.now() - startedAt}ms, written=${result.written === true}`,
      );
      res.writeHead(result.success ? 200 : 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log('ERROR', `Memory write failed after ${Date.now() - startedAt}ms: ${message}`);
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: message }));
      }
    }
  }

  private readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }
}
