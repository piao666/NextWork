/**
 * Proxy stream function for apps that route LLM calls through a server.
 * The server manages auth and proxies requests to LLM providers.
 */
import { createToolArgumentPreviewSchedule, createSseByteGuard, parseStreamingJson, parseTerminalToolCallArguments, } from "@openclaw/ai/internal/runtime";
import { resolvePositiveTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
import { readResponseWithLimit } from "../../infra/http-body.js";
import { EventStream } from "../../llm/utils/event-stream.js";
const PROXY_ERROR_BODY_MAX_BYTES = 16 * 1024 * 1024;
const PROXY_SSE_STREAM_MAX_BYTES = 16 * 1024 * 1024;
const PROXY_SSE_PENDING_BUFFER_MAX_BYTES = PROXY_SSE_STREAM_MAX_BYTES;
const PROXY_SSE_READ_IDLE_TIMEOUT_MS = 120000;
// Create stream class matching ProxyMessageEventStream
class ProxyMessageEventStream extends EventStream {
    constructor() {
        super((event) => event.type === "done" || event.type === "error", (event) => {
            if (event.type === "done") {
                return event.message;
            }
            if (event.type === "error") {
                return event.error;
            }
            throw new Error("Unexpected event type");
        });
    }
}
/**
 * Stream function that proxies through a server instead of calling LLM providers directly.
 * The server strips the partial field from delta events to reduce bandwidth.
 * We reconstruct the partial message client-side.
 *
 * Use this as the `streamFn` option when creating an Agent that needs to go through a proxy.
 *
 * @example
 * ```typescript
 * const agent = new Agent({
 *   streamFn: (model, context, options) =>
 *     streamProxy(model, context, {
 *       ...options,
 *       authToken: await getAuthToken(),
 *       proxyUrl: "https://genai.example.com",
 *     }),
 * });
 * ```
 */
function buildProxyRequestOptions(options) {
    return {
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        reasoning: options.reasoning,
        cacheRetention: options.cacheRetention,
        sessionId: options.sessionId,
        promptCacheKey: options.promptCacheKey,
        metadata: options.metadata,
        transport: options.transport,
        thinkingBudgets: options.thinkingBudgets,
        maxRetryDelayMs: options.maxRetryDelayMs,
        timeoutMs: options.timeoutMs,
    };
}
function sanitizeProxyModel(model) {
    const { headers: _headers, ...safeModel } = model;
    return safeModel;
}
function resolveProxyReadIdleTimeoutMs(timeoutMs) {
    return resolvePositiveTimerTimeoutMs(timeoutMs, PROXY_SSE_READ_IDLE_TIMEOUT_MS);
}
function createProxyRequestTimeoutError(timeoutMs) {
    const error = new Error(`Proxy request timed out after ${timeoutMs}ms`);
    error.name = "TimeoutError";
    return error;
}
function buildProxyRequestAbort(callerSignal, timeoutMs) {
    const timeoutController = new AbortController();
    const timeoutId = setTimeout(() => {
        timeoutController.abort(createProxyRequestTimeoutError(timeoutMs));
    }, timeoutMs);
    return {
        signal: callerSignal
            ? AbortSignal.any([callerSignal, timeoutController.signal])
            : timeoutController.signal,
        clear: () => {
            clearTimeout(timeoutId);
        },
    };
}
function isProxyRequestTimeoutError(params) {
    if (params.callerSignal?.aborted || !params.requestSignal.aborted) {
        return false;
    }
    if (!(params.error instanceof Error)) {
        return false;
    }
    return (params.error.name === "AbortError" ||
        params.error.name === "TimeoutError" ||
        params.error.message === "Request was aborted");
}
async function readProxyErrorData(response, readIdleTimeoutMs) {
    const bytes = await readResponseWithLimit(response, PROXY_ERROR_BODY_MAX_BYTES, {
        onOverflow: ({ maxBytes }) => new Error(`Proxy error body exceeded ${maxBytes} bytes`),
        chunkTimeoutMs: readIdleTimeoutMs,
        onIdleTimeout: ({ chunkTimeoutMs }) => new Error(`Proxy error body stalled: no data received for ${chunkTimeoutMs}ms`),
    });
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
async function readProxySseChunk(reader, readIdleTimeoutMs, cancel) {
    let timedOut = false;
    return await new Promise((resolve, reject) => {
        const timeoutError = new Error(`Proxy SSE stream stalled: no data received for ${readIdleTimeoutMs}ms`);
        const timeoutId = setTimeout(() => {
            timedOut = true;
            void cancel(timeoutError);
            reject(timeoutError);
        }, readIdleTimeoutMs);
        void reader.read().then((result) => {
            clearTimeout(timeoutId);
            if (!timedOut) {
                resolve(result);
            }
        }, (error) => {
            clearTimeout(timeoutId);
            if (!timedOut) {
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    });
}
function assertProxySsePendingBufferWithinLimit(buffer) {
    const size = new TextEncoder().encode(buffer).byteLength;
    if (size <= PROXY_SSE_PENDING_BUFFER_MAX_BYTES) {
        return;
    }
    throw new Error(`Proxy SSE pending buffer exceeded ${PROXY_SSE_PENDING_BUFFER_MAX_BYTES} bytes`);
}
export function streamProxy(model, context, options) {
    const stream = new ProxyMessageEventStream();
    void (async () => {
        // Initialize the partial message that we'll build up from events
        const partial = {
            role: "assistant",
            stopReason: "stop",
            content: [],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            timestamp: Date.now(),
        };
        let reader;
        let readerReachedEof = false;
        let cancellation;
        let cleanupReason;
        const readIdleTimeoutMs = resolveProxyReadIdleTimeoutMs(options.timeoutMs);
        const cancelReader = (reason) => reader ? (cancellation ??= reader.cancel(reason).catch(() => undefined)) : Promise.resolve();
        const abortHandler = () => void cancelReader("Request aborted by user");
        options.signal?.addEventListener("abort", abortHandler);
        try {
            const requestAbort = buildProxyRequestAbort(options.signal, readIdleTimeoutMs);
            const response = await fetch(`${options.proxyUrl}/api/stream`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${options.authToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    model: sanitizeProxyModel(model),
                    context,
                    options: buildProxyRequestOptions(options),
                }),
                signal: requestAbort.signal,
            })
                .catch((error) => {
                if (isProxyRequestTimeoutError({
                    error,
                    callerSignal: options.signal,
                    requestSignal: requestAbort.signal,
                })) {
                    throw new Error(`Proxy request timed out after ${readIdleTimeoutMs}ms`, {
                        cause: error instanceof Error ? error : undefined,
                    });
                }
                throw error;
            })
                .finally(() => {
                requestAbort.clear();
            });
            if (!response.ok) {
                let errorMessage = `Proxy error: ${response.status} ${response.statusText}`;
                try {
                    const errorData = await readProxyErrorData(response, readIdleTimeoutMs);
                    if (errorData?.error) {
                        errorMessage = `Proxy error: ${errorData.error}`;
                    }
                }
                catch (error) {
                    if (error instanceof Error && error.message.startsWith("Proxy error body")) {
                        throw error;
                    }
                }
                throw new Error(errorMessage);
            }
            reader = response.body.getReader();
            const sseReader = createSseByteGuard(reader, {
                maxBytes: PROXY_SSE_STREAM_MAX_BYTES,
                onOverflow: ({ maxBytes }) => new Error(`Proxy SSE stream exceeded ${maxBytes} bytes`),
            });
            const decoder = new TextDecoder();
            let buffer = "";
            let terminalEventSeen = false;
            const toolArgumentPreviewSchedules = new Map();
            const processSseLine = (line) => {
                // The SSE spec makes the space after "data:" optional; accept both
                // `data:{...}` and `data: {...}`, mirroring provider-transport-fetch.
                if (!line.startsWith("data:")) {
                    return false;
                }
                const data = line.slice("data:".length).trim();
                if (!data) {
                    return false;
                }
                const proxyEvent = JSON.parse(data);
                const event = processProxyEvent(proxyEvent, partial, toolArgumentPreviewSchedules);
                if (!event) {
                    return false;
                }
                stream.push(event);
                return event.type === "done" || event.type === "error";
            };
            while (!terminalEventSeen) {
                const { done, value } = await readProxySseChunk(sseReader, readIdleTimeoutMs, cancelReader);
                if (done) {
                    readerReachedEof = cancellation === undefined;
                    break;
                }
                if (options.signal?.aborted) {
                    throw new Error("Request aborted by user");
                }
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split("\n");
                buffer = lines.pop() || "";
                assertProxySsePendingBufferWithinLimit(buffer);
                for (const line of lines) {
                    terminalEventSeen = processSseLine(line);
                    if (terminalEventSeen) {
                        break;
                    }
                }
            }
            if (options.signal?.aborted) {
                throw new Error("Request aborted by user");
            }
            if (readerReachedEof) {
                buffer += decoder.decode();
                if (buffer.trim()) {
                    terminalEventSeen = processSseLine(buffer);
                }
            }
            if (!terminalEventSeen) {
                throw new Error("Proxy stream ended before terminal event");
            }
            stream.end();
        }
        catch (error) {
            cleanupReason = error;
            const errorMessage = error instanceof Error ? error.message : String(error);
            const reason = options.signal?.aborted ? "aborted" : "error";
            partial.stopReason = reason;
            partial.errorMessage = errorMessage;
            stream.push({
                type: "error",
                reason,
                error: partial,
            });
            stream.end();
        }
        finally {
            try {
                if (reader && !readerReachedEof) {
                    // Upstream cancellation may never settle; it must not prevent reader release.
                    void cancelReader(cleanupReason);
                }
                reader?.releaseLock();
            }
            catch {
                // Stream handling above already pushed the terminal proxy event;
                // cleanup failures must not replace it with a secondary release error.
            }
            options.signal?.removeEventListener("abort", abortHandler);
        }
    })();
    return stream;
}
/**
 * Process a proxy event and update the partial message.
 */
function processProxyEvent(proxyEvent, partial, toolArgumentPreviewSchedules) {
    switch (proxyEvent.type) {
        case "start":
            return { type: "start", partial };
        case "text_start":
            partial.content[proxyEvent.contentIndex] = {
                type: "text",
                text: "",
                ...(proxyEvent.contentSignature !== undefined
                    ? { textSignature: proxyEvent.contentSignature }
                    : {}),
            };
            return { type: "text_start", contentIndex: proxyEvent.contentIndex, partial };
        case "text_delta": {
            const content = partial.content[proxyEvent.contentIndex];
            if (content?.type === "text") {
                content.text += proxyEvent.delta;
                return {
                    type: "text_delta",
                    contentIndex: proxyEvent.contentIndex,
                    delta: proxyEvent.delta,
                    partial,
                };
            }
            throw new Error("Received text_delta for non-text content");
        }
        case "text_end": {
            const content = partial.content[proxyEvent.contentIndex];
            if (content?.type === "text") {
                if (proxyEvent.contentSignature !== undefined) {
                    content.textSignature = proxyEvent.contentSignature;
                }
                return {
                    type: "text_end",
                    contentIndex: proxyEvent.contentIndex,
                    content: content.text,
                    partial,
                };
            }
            throw new Error("Received text_end for non-text content");
        }
        case "thinking_start":
            partial.content[proxyEvent.contentIndex] = { type: "thinking", thinking: "" };
            return { type: "thinking_start", contentIndex: proxyEvent.contentIndex, partial };
        case "thinking_delta": {
            const content = partial.content[proxyEvent.contentIndex];
            if (content?.type === "thinking") {
                content.thinking += proxyEvent.delta;
                return {
                    type: "thinking_delta",
                    contentIndex: proxyEvent.contentIndex,
                    delta: proxyEvent.delta,
                    partial,
                };
            }
            throw new Error("Received thinking_delta for non-thinking content");
        }
        case "thinking_end": {
            const content = partial.content[proxyEvent.contentIndex];
            if (content?.type === "thinking") {
                content.thinkingSignature = proxyEvent.contentSignature;
                return {
                    type: "thinking_end",
                    contentIndex: proxyEvent.contentIndex,
                    content: content.thinking,
                    partial,
                };
            }
            throw new Error("Received thinking_end for non-thinking content");
        }
        case "toolcall_start": {
            const content = {
                type: "toolCall",
                id: proxyEvent.id,
                name: proxyEvent.toolName,
                arguments: {},
                partialJson: "",
            };
            partial.content[proxyEvent.contentIndex] = content;
            toolArgumentPreviewSchedules.set(proxyEvent.contentIndex, createToolArgumentPreviewSchedule());
            return { type: "toolcall_start", contentIndex: proxyEvent.contentIndex, partial };
        }
        case "toolcall_delta": {
            const content = partial.content[proxyEvent.contentIndex];
            if (content?.type === "toolCall") {
                const streamingContent = content;
                streamingContent.partialJson += proxyEvent.delta;
                const previewSchedule = toolArgumentPreviewSchedules.get(proxyEvent.contentIndex);
                if (!previewSchedule) {
                    throw new Error("Received toolcall_delta without a preview schedule");
                }
                if (previewSchedule(streamingContent.partialJson.length)) {
                    content.arguments = parseStreamingJson(streamingContent.partialJson);
                }
                partial.content[proxyEvent.contentIndex] = { ...content }; // Trigger reactivity
                return {
                    type: "toolcall_delta",
                    contentIndex: proxyEvent.contentIndex,
                    delta: proxyEvent.delta,
                    partial,
                };
            }
            throw new Error("Received toolcall_delta for non-toolCall content");
        }
        case "toolcall_end": {
            const content = partial.content[proxyEvent.contentIndex];
            if (content?.type === "toolCall") {
                const streamingContent = content;
                content.arguments = streamingContent.partialJson
                    ? parseTerminalToolCallArguments(streamingContent.partialJson)
                    : {};
                toolArgumentPreviewSchedules.delete(proxyEvent.contentIndex);
                delete content.partialJson;
                return {
                    type: "toolcall_end",
                    contentIndex: proxyEvent.contentIndex,
                    toolCall: content,
                    partial,
                };
            }
            return undefined;
        }
        case "done":
            partial.stopReason = proxyEvent.reason;
            partial.usage = proxyEvent.usage;
            return { type: "done", reason: proxyEvent.reason, message: partial };
        case "error":
            partial.stopReason = proxyEvent.reason;
            partial.errorMessage = proxyEvent.errorMessage;
            partial.usage = proxyEvent.usage;
            return { type: "error", reason: proxyEvent.reason, error: partial };
        default: {
            proxyEvent;
            console.warn(`Unhandled proxy event type: ${proxyEvent.type}`);
            return undefined;
        }
    }
}
