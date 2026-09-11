import { runAgentLoop, runAgentLoopContinue } from "./agent-loop.js";
import { TranscriptNotContinuableError } from "./errors.js";
import { attachInternalSyncSteeringGetter, getInternalBeforeToolBatch } from "./internal-hooks.js";
import { resolveAgentReasoningOption } from "./reasoning.js";
import { resolveAgentCoreStreamFn } from "./runtime-deps.js";
import { appendInterruptedTurnMessage, createFailureMessage, isTurnHandoffAbort, } from "./turn-interruption.js";
function defaultConvertToLlm(messages) {
    return messages.filter((message) => message.role === "user" || message.role === "assistant" || message.role === "toolResult");
}
const DEFAULT_MODEL = {
    id: "unknown",
    name: "unknown",
    api: "unknown",
    provider: "unknown",
    baseUrl: "",
    reasoning: false,
    input: [],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 0,
    maxTokens: 0,
};
function createMutableAgentState(initialState) {
    let tools = initialState?.tools?.slice() ?? [];
    let messages = initialState?.messages?.slice() ?? [];
    return {
        systemPrompt: initialState?.systemPrompt ?? "",
        model: initialState?.model ?? DEFAULT_MODEL,
        thinkingLevel: initialState?.thinkingLevel ?? "off",
        get tools() {
            return tools;
        },
        set tools(nextTools) {
            tools = nextTools.slice();
        },
        get messages() {
            return messages;
        },
        set messages(nextMessages) {
            messages = nextMessages.slice();
        },
        isStreaming: false,
        streamingMessage: undefined,
        pendingToolCalls: new Set(),
        errorMessage: undefined,
    };
}
class PendingMessageQueue {
    messages = [];
    // Drained messages stay owned here until message_end commits them.
    // A failed run restores them ahead of messages accepted later.
    inFlight = [];
    cancelled = new WeakSet();
    mode;
    constructor(mode) {
        this.mode = mode;
    }
    enqueue(message) {
        this.messages.push(message);
    }
    hasItems() {
        return this.messages.length > 0;
    }
    drain() {
        const count = this.mode === "all" ? this.messages.length : 1;
        const drained = this.messages.splice(0, count);
        this.inFlight.push(...drained);
        return drained;
    }
    commit(message) {
        this.cancelled.delete(message);
        const index = this.inFlight.indexOf(message);
        if (index >= 0) {
            this.inFlight.splice(index, 1);
        }
    }
    restore() {
        this.messages = [...this.inFlight, ...this.messages];
        this.inFlight = [];
    }
    cancelFirst(predicate) {
        const pendingIndex = this.messages.findIndex(predicate);
        if (pendingIndex >= 0) {
            return this.messages.splice(pendingIndex, 1)[0];
        }
        const inFlightIndex = this.inFlight.findIndex(predicate);
        if (inFlightIndex < 0) {
            return undefined;
        }
        const message = this.inFlight.splice(inFlightIndex, 1)[0];
        if (message) {
            // The loop may already hold this object after draining; retain a cancellation
            // fact until its next injection checkpoint so it cannot outlive queue ownership.
            this.cancelled.add(message);
        }
        return message;
    }
    consumeCancellation(message) {
        return this.cancelled.delete(message);
    }
    clear() {
        this.messages = [];
        this.inFlight = [];
        this.cancelled = new WeakSet();
    }
}
/**
 * Stateful wrapper around the low-level agent loop.
 *
 * `Agent` owns the current transcript, emits lifecycle events, executes tools,
 * and exposes queueing APIs for steering and follow-up messages.
 */
export class Agent {
    mutableState;
    listeners = new Set();
    steeringQueue;
    followUpQueue;
    toolLoopRecoveryState = { criticalToolLoopSeen: false };
    convertToLlm;
    transformContext;
    runtime;
    streamFn;
    getApiKey;
    onPayload;
    onResponse;
    beforeToolCall;
    resolveDeferredTool;
    afterToolCall;
    afterToolOutcome;
    prepareNextTurn;
    prepareNextTurnWithContext;
    activeRun;
    /** Session identifier forwarded to providers for cache-aware backends. */
    sessionId;
    /** Optional per-level thinking token budgets forwarded to the stream function. */
    thinkingBudgets;
    /** Preferred transport forwarded to the stream function. */
    transport;
    /** Optional cap for provider-requested retry delays. */
    maxRetryDelayMs;
    /** Tool execution strategy for assistant messages that contain multiple tool calls. */
    toolExecution;
    constructor(options = {}) {
        this.mutableState = createMutableAgentState(options.initialState);
        this.convertToLlm = options.convertToLlm ?? defaultConvertToLlm;
        this.transformContext = options.transformContext;
        this.runtime = options.runtime;
        this.streamFn = resolveAgentCoreStreamFn(options.runtime, options.streamFn);
        this.getApiKey = options.getApiKey;
        this.onPayload = options.onPayload;
        this.onResponse = options.onResponse;
        this.beforeToolCall = options.beforeToolCall;
        this.resolveDeferredTool = options.resolveDeferredTool;
        this.afterToolCall = options.afterToolCall;
        this.afterToolOutcome = options.afterToolOutcome;
        this.prepareNextTurn = options.prepareNextTurn;
        this.prepareNextTurnWithContext = options.prepareNextTurnWithContext;
        this.steeringQueue = new PendingMessageQueue(options.steeringMode ?? "one-at-a-time");
        this.followUpQueue = new PendingMessageQueue(options.followUpMode ?? "one-at-a-time");
        this.sessionId = options.sessionId;
        this.thinkingBudgets = options.thinkingBudgets;
        this.transport = options.transport ?? "auto";
        this.maxRetryDelayMs = options.maxRetryDelayMs;
        this.toolExecution = options.toolExecution ?? "parallel";
    }
    /**
     * Subscribe to agent lifecycle events.
     *
     * Listener promises are awaited in subscription order and are included in
     * the current run's settlement. Listeners also receive the active abort
     * signal for the current run.
     *
     * `agent_end` is the final emitted event for a run, but the agent does not
     * become idle until all awaited listeners for that event have settled.
     */
    subscribe(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    /**
     * Current agent state.
     *
     * Assigning `state.tools` or `state.messages` copies the provided top-level array.
     */
    get state() {
        return this.mutableState;
    }
    /** Controls how queued steering messages are drained. */
    set steeringMode(mode) {
        this.steeringQueue.mode = mode;
    }
    get steeringMode() {
        return this.steeringQueue.mode;
    }
    /** Controls how queued follow-up messages are drained. */
    set followUpMode(mode) {
        this.followUpQueue.mode = mode;
    }
    get followUpMode() {
        return this.followUpQueue.mode;
    }
    /**
     * Queue a message for the active run. Running tools finish, while sequential
     * tail calls or a parallel batch that has not launched yet are skipped.
     */
    steer(message) {
        this.steeringQueue.enqueue(message);
    }
    /** Cancel the first matching steering message, including one already drained for injection. */
    cancelSteeringMessage(predicate) {
        return this.steeringQueue.cancelFirst(predicate);
    }
    /** Queue a message to run only after the agent would otherwise stop. */
    followUp(message) {
        this.followUpQueue.enqueue(message);
    }
    /** Remove all queued steering messages. */
    clearSteeringQueue() {
        this.steeringQueue.clear();
    }
    /** Remove all queued follow-up messages. */
    clearFollowUpQueue() {
        this.followUpQueue.clear();
    }
    /** Remove all queued steering and follow-up messages. */
    clearAllQueues() {
        this.clearSteeringQueue();
        this.clearFollowUpQueue();
    }
    /** Returns true when either queue still contains pending messages. */
    hasQueuedMessages() {
        return this.steeringQueue.hasItems() || this.followUpQueue.hasItems();
    }
    /** Active abort signal for the current run, if any. */
    get signal() {
        return this.activeRun?.abortController.signal;
    }
    /** Abort the current run, if one is active. */
    abort(reason) {
        this.activeRun?.abortController.abort(reason);
    }
    /**
     * Resolve when the current run and all awaited event listeners have finished.
     *
     * This resolves after `agent_end` listeners settle.
     */
    waitForIdle() {
        return this.activeRun?.promise ?? Promise.resolve();
    }
    /** Clear transcript state, runtime state, and queued messages. */
    reset() {
        this.mutableState.messages = [];
        this.mutableState.isStreaming = false;
        this.mutableState.streamingMessage = undefined;
        this.mutableState.pendingToolCalls = new Set();
        this.mutableState.errorMessage = undefined;
        this.toolLoopRecoveryState.criticalToolLoopSeen = false;
        this.clearAllQueues();
    }
    async prompt(input, images) {
        if (this.activeRun) {
            throw new Error("Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion.");
        }
        this.toolLoopRecoveryState.criticalToolLoopSeen = false;
        const messages = this.normalizePromptInput(input, images);
        await this.runPromptMessages(messages);
    }
    /** Continue from the current transcript. The last message must be a user or tool-result message. */
    async continue() {
        if (this.activeRun) {
            throw new Error("Agent is already processing. Wait for completion before continuing.");
        }
        const lastMessage = this.mutableState.messages[this.mutableState.messages.length - 1];
        if (!lastMessage) {
            throw new Error("No messages to continue from");
        }
        if (lastMessage.role === "assistant" || lastMessage.role === "toolResult") {
            const queuedSteering = this.steeringQueue.drain();
            if (queuedSteering.length > 0) {
                await this.runPromptMessages(queuedSteering, { skipInitialSteeringPoll: true });
                return;
            }
            const queuedFollowUps = this.followUpQueue.drain();
            if (queuedFollowUps.length > 0) {
                await this.runPromptMessages(queuedFollowUps);
                return;
            }
        }
        if (lastMessage.role === "assistant") {
            throw new TranscriptNotContinuableError(lastMessage.role);
        }
        await this.runContinuation();
    }
    normalizePromptInput(input, images) {
        if (Array.isArray(input)) {
            return input;
        }
        if (typeof input !== "string") {
            return [input];
        }
        const content = [{ type: "text", text: input }];
        if (images && images.length > 0) {
            content.push(...images);
        }
        return [{ role: "user", content, timestamp: Date.now() }];
    }
    async runPromptMessages(messages, options = {}) {
        await this.runWithLifecycle(async (signal) => {
            await runAgentLoop(messages, this.createContextSnapshot(), this.createLoopConfig(options), (event) => this.processEvents(event), signal, this.streamFn);
        });
    }
    async runContinuation() {
        await this.runWithLifecycle(async (signal) => {
            await runAgentLoopContinue(this.createContextSnapshot(), this.createLoopConfig(), (event) => this.processEvents(event), signal, this.streamFn);
        });
    }
    createContextSnapshot() {
        return {
            systemPrompt: this.mutableState.systemPrompt,
            messages: this.mutableState.messages.slice(),
            tools: this.mutableState.tools.slice(),
        };
    }
    createLoopConfig(options = {}) {
        let skipInitialSteeringPoll = options.skipInitialSteeringPoll === true;
        const drainSteeringMessages = () => {
            if (skipInitialSteeringPoll) {
                skipInitialSteeringPoll = false;
                return [];
            }
            return this.steeringQueue.drain();
        };
        const getSteeringMessages = attachInternalSyncSteeringGetter(async () => drainSteeringMessages(), drainSteeringMessages);
        return {
            model: this.mutableState.model,
            thinkingLevel: this.mutableState.thinkingLevel,
            reasoning: resolveAgentReasoningOption(this.mutableState.model, this.mutableState.thinkingLevel),
            sessionId: this.sessionId,
            onPayload: this.onPayload,
            onResponse: this.onResponse,
            transport: this.transport,
            thinkingBudgets: this.thinkingBudgets,
            maxRetryDelayMs: this.maxRetryDelayMs,
            toolExecution: this.toolExecution,
            beforeToolCall: this.beforeToolCall,
            beforeToolBatch: getInternalBeforeToolBatch(this),
            toolLoopRecoveryState: this.toolLoopRecoveryState,
            resolveDeferredTool: this.resolveDeferredTool,
            afterToolCall: this.afterToolCall,
            afterToolOutcome: this.afterToolOutcome,
            prepareNextTurn: this.prepareNextTurnWithContext || this.prepareNextTurn
                ? async (context) => {
                    if (this.prepareNextTurnWithContext) {
                        return await this.prepareNextTurnWithContext(context, this.signal);
                    }
                    return await this.prepareNextTurn?.(this.signal);
                }
                : undefined,
            convertToLlm: this.convertToLlm,
            transformContext: this.transformContext,
            getApiKey: this.getApiKey,
            getSteeringMessages,
            getFollowUpMessages: async () => this.followUpQueue.drain(),
            consumeQueuedMessageCancellation: (message) => this.steeringQueue.consumeCancellation(message) ||
                this.followUpQueue.consumeCancellation(message),
        };
    }
    async runWithLifecycle(executor) {
        if (this.activeRun) {
            throw new Error("Agent is already processing.");
        }
        const abortController = new AbortController();
        let resolvePromise = () => { };
        const promise = new Promise((resolve) => {
            resolvePromise = resolve;
        });
        this.activeRun = { promise, resolve: resolvePromise, abortController };
        this.mutableState.isStreaming = true;
        this.mutableState.streamingMessage = undefined;
        this.mutableState.errorMessage = undefined;
        try {
            await executor(abortController.signal);
        }
        catch (error) {
            await this.handleRunFailure(error, abortController.signal.aborted);
        }
        finally {
            this.finishRun();
        }
    }
    async handleRunFailure(error, aborted) {
        const failureMessage = createFailureMessage(this.mutableState.model, error, aborted);
        await this.processEvents({ type: "message_start", message: failureMessage });
        await this.processEvents({ type: "message_end", message: failureMessage });
        await this.processEvents({ type: "turn_end", message: failureMessage, toolResults: [] });
        const messages = [failureMessage];
        if (aborted && !isTurnHandoffAbort(this.signal)) {
            await appendInterruptedTurnMessage(messages, (event) => this.processEvents(event));
        }
        await this.processEvents({ type: "agent_end", messages });
    }
    finishRun() {
        this.steeringQueue.restore();
        this.followUpQueue.restore();
        this.mutableState.isStreaming = false;
        this.mutableState.streamingMessage = undefined;
        this.mutableState.pendingToolCalls = new Set();
        this.activeRun?.resolve();
        this.activeRun = undefined;
    }
    /**
     * Reduce internal state for a loop event, then await listeners.
     *
     * `agent_end` only means no further loop events will be emitted. The run is
     * considered idle later, after all awaited listeners for `agent_end` finish
     * and `finishRun()` clears runtime-owned state.
     */
    async processEvents(event) {
        switch (event.type) {
            case "agent_start":
            case "turn_start":
            case "tool_execution_update":
                break;
            case "message_start":
                this.mutableState.streamingMessage = event.message;
                break;
            case "message_update":
                this.mutableState.streamingMessage = event.message;
                break;
            case "message_end":
                this.mutableState.streamingMessage = undefined;
                this.mutableState.messages.push(event.message);
                this.steeringQueue.commit(event.message);
                this.followUpQueue.commit(event.message);
                break;
            case "tool_execution_start": {
                const pendingToolCalls = new Set(this.mutableState.pendingToolCalls);
                pendingToolCalls.add(event.toolCallId);
                this.mutableState.pendingToolCalls = pendingToolCalls;
                break;
            }
            case "tool_execution_end": {
                const pendingToolCalls = new Set(this.mutableState.pendingToolCalls);
                pendingToolCalls.delete(event.toolCallId);
                this.mutableState.pendingToolCalls = pendingToolCalls;
                break;
            }
            case "turn_end":
                if (event.message.role === "assistant" && event.message.errorMessage) {
                    this.mutableState.errorMessage = event.message.errorMessage;
                }
                break;
            case "agent_end":
                this.mutableState.streamingMessage = undefined;
                break;
        }
        const signal = this.activeRun?.abortController.signal;
        if (!signal) {
            throw new Error("Agent listener invoked outside active run");
        }
        for (const listener of this.listeners) {
            await listener(event, signal);
        }
    }
}
