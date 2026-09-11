import { SSEClientTransport, SseError, } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport, StreamableHTTPError, } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const STREAM_RETRY_EXHAUSTED_RE = /^Maximum reconnection attempts \(\d+\) exceeded\.$/;
const SESSION_TERMINATION_TIMEOUT_MS = 5000;
class OpenClawMcpHttpTransport {
    onclose;
    onerror;
    onmessage;
    closed = false;
    closeEmitted = false;
    emitClose() {
        if (this.closeEmitted) {
            return;
        }
        this.closeEmitted = true;
        this.onclose?.();
    }
    emitError(error) {
        if (!this.closed) {
            this.onerror?.(error);
        }
    }
}
/** Converts legacy SSE terminal HTTP failures into the lifecycle close the SDK omits. */
export class OpenClawSSEClientTransport extends OpenClawMcpHttpTransport {
    transport;
    constructor(url, options) {
        super();
        this.transport = new SSEClientTransport(url, options);
    }
    async start() {
        // The SDK transport exposes callback properties rather than EventTarget listeners.
        // oxlint-disable-next-line unicorn/prefer-add-event-listener
        this.transport.onmessage = (message) => this.onmessage?.(message);
        // oxlint-disable-next-line unicorn/prefer-add-event-listener
        this.transport.onclose = () => this.emitClose();
        // oxlint-disable-next-line unicorn/prefer-add-event-listener
        this.transport.onerror = (error) => {
            this.emitError(error);
            if (error instanceof SseError && error.code !== undefined) {
                void this.close();
            }
        };
        await this.transport.start();
    }
    async close() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        await this.transport.close();
        this.emitClose();
    }
    async send(message) {
        if (this.closed) {
            throw new Error("MCP SSE transport is closed");
        }
        await this.transport.send(message);
    }
    setProtocolVersion(version) {
        this.transport.setProtocolVersion(version);
    }
}
/** Owns Streamable HTTP notification recovery and stateful cleanup around SDK 1.30.0. */
export class OpenClawStreamableHTTPClientTransport extends OpenClawMcpHttpTransport {
    transport;
    url;
    cleanupFetch;
    requestInit;
    pendingExpiredNotificationGet = false;
    terminatedSessionId;
    constructor(url, options = {}) {
        super();
        this.url = url;
        this.cleanupFetch = options.fetch ?? fetch;
        this.requestInit = options.requestInit;
        const runtimeFetch = async (input, init) => {
            if (this.closed) {
                throw new Error("MCP Streamable HTTP transport is closed");
            }
            const response = await this.cleanupFetch(input, init);
            if (init?.method === "GET" && response.status === 404 && this.sessionId !== undefined) {
                this.pendingExpiredNotificationGet = true;
            }
            return response;
        };
        this.transport = new StreamableHTTPClientTransport(url, {
            ...options,
            fetch: runtimeFetch,
        });
    }
    get sessionId() {
        return this.transport.sessionId;
    }
    get protocolVersion() {
        return this.transport.protocolVersion;
    }
    async start() {
        // The SDK transport exposes callback properties rather than EventTarget listeners.
        // oxlint-disable-next-line unicorn/prefer-add-event-listener
        this.transport.onmessage = (message) => this.onmessage?.(message);
        // oxlint-disable-next-line unicorn/prefer-add-event-listener
        this.transport.onclose = () => this.emitClose();
        // oxlint-disable-next-line unicorn/prefer-add-event-listener
        this.transport.onerror = (error) => {
            if (this.closed) {
                // SDK reconnect callbacks can finish after close() cleared their old timer.
                // Defer a second close so any timer armed later in that callback is cancelled.
                setTimeout(() => void this.transport.close(), 0).unref?.();
                return;
            }
            this.emitError(error);
            const sessionExpired = this.pendingExpiredNotificationGet &&
                error instanceof StreamableHTTPError &&
                error.code === 404;
            if (sessionExpired) {
                this.pendingExpiredNotificationGet = false;
            }
            if (sessionExpired || STREAM_RETRY_EXHAUSTED_RE.test(error.message)) {
                void this.close();
            }
        };
        await this.transport.start();
    }
    async close() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        await this.transport.close();
        this.emitClose();
    }
    async send(message, options) {
        await this.transport.send(message, options);
    }
    setProtocolVersion(version) {
        this.transport.setProtocolVersion(version);
    }
    /** Uses a fresh request signal because failed initialization makes the SDK's signal unusable. */
    async terminateSession() {
        const sessionId = this.sessionId;
        if (!sessionId || sessionId === this.terminatedSessionId) {
            return;
        }
        const headers = new Headers(this.requestInit?.headers);
        headers.set("mcp-session-id", sessionId);
        if (this.protocolVersion) {
            headers.set("mcp-protocol-version", this.protocolVersion);
        }
        const response = await this.cleanupFetch(this.url, {
            ...this.requestInit,
            method: "DELETE",
            headers,
            signal: AbortSignal.timeout(SESSION_TERMINATION_TIMEOUT_MS),
        });
        await response.body?.cancel();
        if (!response.ok && response.status !== 405) {
            throw new StreamableHTTPError(response.status, `Failed to terminate session: ${response.statusText}`);
        }
        this.terminatedSessionId = sessionId;
    }
}
