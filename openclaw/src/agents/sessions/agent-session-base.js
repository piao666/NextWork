import { cleanupSessionResources } from "@openclaw/ai/internal/runtime";
import { applyAssistantDeliveryDirectives } from "../../config/sessions/transcript-assistant-delivery.js";
import { getStreamLlmRuntime } from "../../llm/model-runtime-binding.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { takeCodeModeResponseSource, prepareCodeModeSourceAppend, } from "../transcript-code-mode-source.js";
import { replaceAgentMessageInPlace } from "./agent-session-utils.js";
import { formatNoApiKeyFoundMessage } from "./auth-guidance.js";
import { getModelRegistryRuntime } from "./model-registry-runtime.js";
import { registerQueuedUserMessageRetirement, retireQueuedUserMessage, } from "./queued-user-message-retirement.js";
import { reportSteeringMessagePersistenceFailure } from "./steering-message-identity.js";
import { buildSystemPrompt } from "./system-prompt.js";
const log = createSubsystemLogger("agents/session");
export class AgentSessionBase {
    agent;
    sessionManager;
    settingsManager;
    scopedModelEntries;
    // Event subscription state
    unsubscribeAgent;
    eventListeners = [];
    /** Tracks pending steering messages for UI display. Removed when delivered. */
    steeringMessages = [];
    /** Tracks pending follow-up messages for UI display. Removed when delivered. */
    followUpMessages = [];
    /** Messages queued to be included with the next user prompt as context ("asides"). */
    pendingNextTurnMessages = [];
    // Compaction state
    compactionAbortController = undefined;
    autoCompactionAbortController = undefined;
    overflowRecoveryAttempts = 0;
    contextOverflowRecoveryOwner;
    // Branch summarization state
    branchSummaryAbortController = undefined;
    extensionModifiedToolResultIds = new Set();
    // Retry state
    retryAbortController = undefined;
    retryCount = 0;
    // Bash execution state
    bashAbortController = undefined;
    pendingBashMessages = [];
    // Extension system
    currentExtensionRunner;
    turnIndex = 0;
    sessionResourceLoader;
    customTools;
    baseToolDefinitions = new Map();
    cwd;
    extensionRunnerRef;
    initialActiveToolNames;
    allowedToolNames;
    disableBuiltInTools;
    baseToolsOverride;
    sessionStartEvent;
    withExternalSessionWriteSettlement;
    extensionUIContext;
    extensionCommandContextActions;
    extensionAbortHandler;
    extensionShutdownHandler;
    extensionErrorListener;
    extensionErrorUnsubscriber;
    cleanupProviderSessionResourcesOnDispose;
    // Model registry for API key resolution
    sessionModelRegistry;
    // Tool registry for extension getTools/setTools
    toolRegistry = new Map();
    toolDefinitions = new Map();
    toolPromptSnippets = new Map();
    toolPromptGuidelines = new Map();
    // Base system prompt (without extension appends) - used to apply fresh appends each turn
    baseSystemPrompt = "";
    baseSystemPromptOptions;
    exactBaseSystemPrompt;
    systemPromptOverride;
    constructor(config) {
        this.agent = config.agent;
        this.sessionManager = config.sessionManager;
        this.settingsManager = config.settingsManager;
        this.scopedModelEntries = config.scopedModels ?? [];
        this.sessionResourceLoader = config.resourceLoader;
        this.customTools = config.customTools ?? [];
        this.cwd = config.cwd;
        this.sessionModelRegistry = config.modelRegistry;
        this.extensionRunnerRef = config.extensionRunnerRef;
        this.initialActiveToolNames = config.initialActiveToolNames;
        this.allowedToolNames = config.allowedToolNames ? new Set(config.allowedToolNames) : undefined;
        this.disableBuiltInTools = config.disableBuiltInTools === true;
        this.baseToolsOverride = config.baseToolsOverride;
        this.sessionStartEvent = config.sessionStartEvent ?? {
            type: "session_start",
            reason: "startup",
        };
        this.withExternalSessionWriteSettlement = config.withSessionWriteSettlement;
        this.contextOverflowRecoveryOwner = config.contextOverflowRecoveryOwner ?? "session";
        this.cleanupProviderSessionResourcesOnDispose =
            config.cleanupProviderSessionResourcesOnDispose ?? true;
    }
    /** Model registry for API key resolution and model discovery */
    get modelRegistry() {
        return this.sessionModelRegistry;
    }
    async getRequiredRequestAuth(model) {
        const result = await this.sessionModelRegistry.getApiKeyAndHeaders(model);
        if (!result.ok) {
            if (result.error.startsWith("No API key found")) {
                throw new Error(formatNoApiKeyFoundMessage(model.provider));
            }
            throw new Error(result.error);
        }
        if (result.apiKey) {
            return { apiKey: result.apiKey, headers: result.headers };
        }
        const isOAuth = this.sessionModelRegistry.isUsingOAuth(model);
        if (isOAuth) {
            throw new Error(`Authentication failed for "${model.provider}". ` +
                `Credentials may have expired or network is unavailable. ` +
                `Run '/login ${model.provider}' to re-authenticate.`);
        }
        throw new Error(formatNoApiKeyFoundMessage(model.provider));
    }
    async getCompactionRequestAuth(model) {
        if (getStreamLlmRuntime(this.agent.streamFn) ===
            getModelRegistryRuntime(this.sessionModelRegistry).llmRuntime) {
            return this.getRequiredRequestAuth(model);
        }
        const result = await this.sessionModelRegistry.getApiKeyAndHeaders(model);
        return result.ok ? { apiKey: result.apiKey, headers: result.headers } : {};
    }
    async runWithSessionWriteSettlement(run) {
        return this.withExternalSessionWriteSettlement
            ? await this.withExternalSessionWriteSettlement(run)
            : await run();
    }
    eventMayWriteSession(event) {
        return event.type === "message_end" || this.currentExtensionRunner.hasHandlers(event.type);
    }
    /**
     * Install tool hooks once on the Agent instance.
     *
     * The callbacks read `this.currentExtensionRunner` at execution time, so extension reload swaps in the
     * new runner without reinstalling hooks. Extension-specific tool wrappers are still used to adapt
     * registered tool execution to the extension context. Tool call and tool result interception now
     * happens here instead of in wrappers.
     */
    installAgentToolHooks() {
        this.agent.beforeToolCall = async ({ toolCall, args }) => {
            const runner = this.currentExtensionRunner;
            return await this.runWithSessionWriteSettlement(async () => {
                if (!runner.hasHandlers("tool_call")) {
                    return undefined;
                }
                try {
                    return await runner.emitToolCall({
                        type: "tool_call",
                        toolName: toolCall.name,
                        toolCallId: toolCall.id,
                        input: args,
                    });
                }
                catch (err) {
                    if (err instanceof Error) {
                        throw err;
                    }
                    throw new Error(`Extension failed, blocking execution: ${String(err)}`, { cause: err });
                }
            });
        };
        this.agent.afterToolCall = async ({ toolCall, args, result, isError }) => {
            const runner = this.currentExtensionRunner;
            if (!runner.hasHandlers("tool_result")) {
                return undefined;
            }
            const hookResult = await this.runWithSessionWriteSettlement(async () => await runner.emitToolResult({
                type: "tool_result",
                toolName: toolCall.name,
                toolCallId: toolCall.id,
                input: args,
                content: result.content,
                details: result.details,
                isError,
                ...(result.terminate !== undefined ? { terminate: result.terminate } : {}),
            }));
            if (!hookResult) {
                return undefined;
            }
            this.extensionModifiedToolResultIds.add(toolCall.id);
            return {
                ...hookResult,
                isError: hookResult.isError ?? isError,
            };
        };
    }
    // =========================================================================
    // Event Subscription
    // =========================================================================
    /** Copy-on-write listener registration keeps dispatch stable without per-event snapshots. */
    emit(event) {
        for (const l of this.eventListeners) {
            void l(event);
        }
    }
    /** Terminal listeners form a barrier before retry, compaction, or queue draining. */
    async emitTerminal(event) {
        const listeners = this.eventListeners;
        for (const listener of listeners) {
            try {
                await listener(event);
            }
            catch (error) {
                log.warn(`agent_end listener failed: ${String(error)}`);
            }
        }
    }
    emitQueueUpdate() {
        this.emit({
            type: "queue_update",
            steering: this.steeringMessages.map((entry) => entry.text),
            followUp: this.followUpMessages.map((entry) => entry.text),
        });
    }
    trackQueuedUserMessage(message, owner, text) {
        const queue = owner === "steering" ? this.steeringMessages : this.followUpMessages;
        const entry = { text };
        queue.push(entry);
        registerQueuedUserMessageRetirement(message, () => {
            if (queue !== this.steeringMessages && queue !== this.followUpMessages) {
                return false;
            }
            const queueIndex = queue.indexOf(entry);
            if (queueIndex === -1) {
                return false;
            }
            queue.splice(queueIndex, 1);
            this.emitQueueUpdate();
            return true;
        });
        this.emitQueueUpdate();
    }
    // Track last assistant message for auto-compaction check
    lastAssistantMessage = undefined;
    lastAssistantEntryId;
    lastRunEndedForTurnHandoff = false;
    /** Internal handler for agent events - shared by subscribe and reconnect */
    handleAgentEvent = async (event, signal) => {
        if (event.type === "agent_end") {
            const reason = signal?.reason;
            this.lastRunEndedForTurnHandoff =
                signal?.aborted === true &&
                    typeof reason === "object" &&
                    reason !== null &&
                    reason.turnHandoff === true;
        }
        if (this.eventMayWriteSession(event)) {
            await this.runWithSessionWriteSettlement(async () => await this.handleAgentEventUnlocked(event));
            return;
        }
        await this.handleAgentEventUnlocked(event);
    };
    async handleAgentEventUnlocked(event) {
        if (event.type === "agent_start") {
            this.lastAssistantEntryId = undefined;
        }
        // Retire the exact queued display entry before publishing message_start.
        if (event.type === "message_start" && event.message.role === "user") {
            this.overflowRecoveryAttempts = 0;
            retireQueuedUserMessage(event.message);
        }
        const sourceSlots = event.type === "message_end" ? takeCodeModeResponseSource(event.message) : undefined;
        // Emit to extensions first
        const messageChanged = await this.emitExtensionEvent(event);
        const publishAfterPersistence = event.type === "message_end" && event.message.role === "user";
        // Notify all listeners
        if (event.type === "agent_end") {
            await this.emitTerminal({
                ...event,
                willRetry: this.willRetryAfterAgentEnd(event),
                ...(this.lastAssistantEntryId ? { assistantEntryId: this.lastAssistantEntryId } : {}),
            });
        }
        else if (!publishAfterPersistence) {
            this.emit(event);
        }
        // Handle session persistence
        if (event.type === "message_end") {
            // Check if this is a custom message from extensions
            if (event.message.role === "custom") {
                // Persist as CustomMessageEntry
                this.sessionManager.appendCustomMessageEntry(event.message.customType, event.message.content, event.message.display, event.message.details);
            }
            else if (event.message.role === "user" ||
                event.message.role === "assistant" ||
                event.message.role === "toolResult") {
                // Regular LLM message - persist as SessionMessageEntry
                const toolResultChangedByExtension = event.message.role === "toolResult" &&
                    this.extensionModifiedToolResultIds.delete(event.message.toolCallId);
                let entryId;
                try {
                    // Normalize live delivery facts before persistence makes its redacted copy.
                    // Stored arguments must never replace the values used for tool execution.
                    applyAssistantDeliveryDirectives(event.message);
                    const appendOptions = {
                        invalidateSerializedPrefixCache: messageChanged || toolResultChangedByExtension,
                    };
                    prepareCodeModeSourceAppend(appendOptions, event.message, sourceSlots);
                    entryId = this.sessionManager.appendMessage(event.message, appendOptions);
                }
                catch (error) {
                    if (event.message.role === "user") {
                        reportSteeringMessagePersistenceFailure(event.message, error);
                    }
                    throw error;
                }
                if (event.message.role === "assistant") {
                    this.lastAssistantEntryId = entryId;
                }
                else if (event.message.role === "user") {
                    // A queued user message_end normally follows a committed append before listeners consume it.
                    // before_message_write suppression marks its recorder blocked first and is terminal without retry.
                    this.emit(event);
                }
            }
            // Other message types (bashExecution, compactionSummary, branchSummary) are persisted elsewhere
            // Track assistant message for auto-compaction (checked on agent_end)
            if (event.message.role === "assistant") {
                this.lastAssistantMessage = event.message;
                const assistantMsg = event.message;
                // A length response may still need overflow recovery in checkCompaction();
                // retryCount is independent and resets for every non-error response below.
                if (assistantMsg.stopReason !== "error" && assistantMsg.stopReason !== "length") {
                    this.overflowRecoveryAttempts = 0;
                }
                // Reset retry counter immediately on successful assistant response
                // This prevents accumulation across multiple LLM calls within a turn
                if (assistantMsg.stopReason !== "error" && this.retryCount > 0) {
                    this.emit({
                        type: "auto_retry_end",
                        success: true,
                        attempt: this.retryCount,
                    });
                    this.retryCount = 0;
                }
            }
        }
    }
    willRetryAfterAgentEnd(event) {
        const settings = this.settingsManager.getRetrySettings();
        if (!settings.enabled || this.retryCount >= settings.maxRetries) {
            return false;
        }
        for (const message of event.messages.toReversed()) {
            if (message.role === "assistant") {
                return this.isRetryableError(message);
            }
        }
        return false;
    }
    /** Find the last assistant message in agent state (including aborted ones) */
    findLastAssistantMessage() {
        const messages = this.agent.state.messages;
        for (const msg of messages.toReversed()) {
            if (msg.role === "assistant") {
                return msg;
            }
        }
        return undefined;
    }
    /** Emit extension events based on agent events */
    async emitExtensionEvent(event) {
        if (event.type === "agent_start") {
            this.turnIndex = 0;
            await this.currentExtensionRunner.emit({ type: "agent_start" });
        }
        else if (event.type === "agent_end") {
            await this.currentExtensionRunner.emit({ type: "agent_end", messages: event.messages });
        }
        else if (event.type === "turn_start") {
            const extensionEvent = {
                type: "turn_start",
                turnIndex: this.turnIndex,
                timestamp: Date.now(),
            };
            await this.currentExtensionRunner.emit(extensionEvent);
        }
        else if (event.type === "turn_end") {
            const extensionEvent = {
                type: "turn_end",
                turnIndex: this.turnIndex,
                message: event.message,
                toolResults: event.toolResults,
            };
            await this.currentExtensionRunner.emit(extensionEvent);
            this.turnIndex++;
        }
        else if (event.type === "message_start") {
            const extensionEvent = {
                type: "message_start",
                message: event.message,
            };
            await this.currentExtensionRunner.emit(extensionEvent);
        }
        else if (event.type === "message_update") {
            const extensionEvent = {
                type: "message_update",
                message: event.message,
                assistantMessageEvent: event.assistantMessageEvent,
            };
            await this.currentExtensionRunner.emit(extensionEvent);
        }
        else if (event.type === "message_end") {
            const extensionEvent = {
                type: "message_end",
                message: event.message,
            };
            const replacement = await this.currentExtensionRunner.emitMessageEnd(extensionEvent);
            if (replacement) {
                replaceAgentMessageInPlace(event.message, replacement);
                return true;
            }
        }
        else if (event.type === "tool_execution_start") {
            const extensionEvent = {
                type: "tool_execution_start",
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                args: event.args,
            };
            await this.currentExtensionRunner.emit(extensionEvent);
        }
        else if (event.type === "tool_execution_update") {
            const extensionEvent = {
                type: "tool_execution_update",
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                args: event.args,
                partialResult: event.partialResult,
            };
            await this.currentExtensionRunner.emit(extensionEvent);
        }
        else if (event.type === "tool_execution_end") {
            const extensionEvent = {
                type: "tool_execution_end",
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                result: event.result,
                isError: event.isError,
            };
            await this.currentExtensionRunner.emit(extensionEvent);
        }
        return false;
    }
    /**
     * Subscribe to agent events.
     * Session persistence is handled internally (saves messages on message_end).
     * Multiple listeners can be added. Returns unsubscribe function for this listener.
     */
    subscribe(listener) {
        this.eventListeners = [...this.eventListeners, listener];
        // Return unsubscribe function for this specific listener
        return () => {
            const index = this.eventListeners.indexOf(listener);
            if (index !== -1) {
                this.eventListeners = this.eventListeners.toSpliced(index, 1);
            }
        };
    }
    /**
     * Temporarily disconnect from agent events.
     * User listeners are preserved and will receive events again after resubscribe().
     * Used internally during operations that need to pause event processing.
     */
    disconnectFromAgent() {
        if (this.unsubscribeAgent) {
            this.unsubscribeAgent();
            this.unsubscribeAgent = undefined;
        }
    }
    /**
     * Reconnect to agent events after disconnectFromAgent().
     * Preserves all existing listeners.
     */
    reconnectToAgent() {
        if (this.unsubscribeAgent) {
            return;
        } // Already connected
        this.unsubscribeAgent = this.agent.subscribe(this.handleAgentEvent);
    }
    /**
     * Remove all listeners and disconnect from agent.
     * Call this when completely done with the session.
     */
    dispose() {
        const abortOperations = [
            () => this.abortRetry(),
            () => this.abortCompaction(),
            () => this.abortBranchSummary(),
            () => this.abortBash(),
            () => this.agent.abort(),
        ];
        for (const abortOperation of abortOperations) {
            try {
                abortOperation();
            }
            catch {
                // One broken abort hook must not prevent the remaining work from being cancelled.
            }
        }
        this.currentExtensionRunner.invalidate("This extension ctx is stale after session replacement or reload. Do not use a captured api or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().");
        this.disconnectFromAgent();
        this.eventListeners = [];
        if (this.cleanupProviderSessionResourcesOnDispose) {
            cleanupSessionResources(this.sessionId);
        }
    }
    // =========================================================================
    // Read-only State Access
    // =========================================================================
    /** Full agent state */
    get state() {
        return this.agent.state;
    }
    /** Current model (may be undefined if not yet selected) */
    get model() {
        return this.agent.state.model;
    }
    /** Current thinking level */
    get thinkingLevel() {
        return this.agent.state.thinkingLevel;
    }
    /** Whether agent is currently streaming a response */
    get isStreaming() {
        return this.agent.state.isStreaming;
    }
    /** Current effective system prompt (includes any per-turn extension modifications) */
    get systemPrompt() {
        return this.agent.state.systemPrompt;
    }
    /** Current retry attempt (0 if not retrying) */
    get retryAttempt() {
        return this.retryCount;
    }
    /**
     * Get the names of currently active tools.
     * Returns the names of tools currently set on the agent.
     */
    getActiveToolNames() {
        return this.agent.state.tools.map((t) => t.name);
    }
    /**
     * Get all configured tools with name, description, parameter schema, and source metadata.
     */
    getAllTools() {
        return Array.from(this.toolDefinitions.values()).map(({ definition, sourceInfo }) => ({
            name: definition.name,
            description: definition.description,
            parameters: definition.parameters,
            sourceInfo,
        }));
    }
    getToolDefinition(name) {
        return this.toolDefinitions.get(name)?.definition;
    }
    /**
     * Set active tools by name.
     * Only tools in the registry can be enabled. Unknown tool names are ignored.
     * Also rebuilds the system prompt to reflect the new tool set.
     * Changes take effect on the next agent turn.
     */
    setActiveToolsByName(toolNames) {
        const tools = [];
        const validToolNames = [];
        for (const name of toolNames) {
            const tool = this.toolRegistry.get(name);
            if (tool) {
                tools.push(tool);
                validToolNames.push(name);
            }
        }
        this.agent.state.tools = tools;
        // Rebuild base system prompt with new tool set
        this.baseSystemPrompt = this.rebuildSystemPrompt(validToolNames);
        this.agent.state.systemPrompt = this.systemPromptOverride ?? this.baseSystemPrompt;
    }
    /** Set an exact base prompt owned by the current runtime. */
    setBaseSystemPrompt(systemPrompt) {
        const { validToolNames, toolSnippets, promptGuidelines } = this.collectActiveToolPromptMetadata(this.getActiveToolNames());
        this.exactBaseSystemPrompt = systemPrompt;
        this.baseSystemPrompt = systemPrompt;
        this.baseSystemPromptOptions = {
            cwd: this.cwd,
            selectedTools: validToolNames,
            toolSnippets,
            promptGuidelines,
            customPrompt: systemPrompt,
        };
        this.agent.state.systemPrompt = systemPrompt;
    }
    /** Whether compaction or branch summarization is currently running */
    get isCompacting() {
        return (this.autoCompactionAbortController !== undefined ||
            this.compactionAbortController !== undefined ||
            this.branchSummaryAbortController !== undefined);
    }
    /** All messages including custom types like BashExecutionMessage */
    get messages() {
        return this.agent.state.messages;
    }
    /** Current steering mode */
    get steeringMode() {
        return this.agent.steeringMode;
    }
    /** Current follow-up mode */
    get followUpMode() {
        return this.agent.followUpMode;
    }
    /** Current persisted transcript target, or undefined for in-memory sessions. */
    get sessionTarget() {
        return this.sessionManager.getSessionTarget();
    }
    /** Current persisted session key, or undefined for in-memory sessions. */
    get sessionKey() {
        return this.sessionTarget?.sessionKey;
    }
    /** @deprecated Compatibility token; returns the session key, not a file path. */
    get sessionFile() {
        return this.sessionKey;
    }
    /** Current session ID */
    get sessionId() {
        return this.sessionManager.getSessionId();
    }
    /** Current session display name, if set */
    get sessionName() {
        return this.sessionManager.getSessionName();
    }
    /** Scoped models for cycling (from --models flag) */
    get scopedModels() {
        return this.scopedModelEntries;
    }
    /** Update scoped models for cycling */
    setScopedModels(scopedModels) {
        this.scopedModelEntries = scopedModels;
    }
    /** File-based prompt templates */
    get promptTemplates() {
        return this.sessionResourceLoader.getPrompts().prompts;
    }
    normalizePromptSnippet(text) {
        if (!text) {
            return undefined;
        }
        const oneLine = text
            .replace(/[\r\n]+/g, " ")
            .replace(/\s+/g, " ")
            .trim();
        return oneLine.length > 0 ? oneLine : undefined;
    }
    normalizePromptGuidelines(guidelines) {
        if (!guidelines || guidelines.length === 0) {
            return [];
        }
        const unique = new Set();
        for (const guideline of guidelines) {
            const normalized = guideline.trim();
            if (normalized.length > 0) {
                unique.add(normalized);
            }
        }
        return Array.from(unique);
    }
    collectActiveToolPromptMetadata(toolNames) {
        const validToolNames = toolNames.filter((name) => this.toolRegistry.has(name));
        const toolSnippets = {};
        const promptGuidelines = [];
        for (const name of validToolNames) {
            const snippet = this.toolPromptSnippets.get(name);
            if (snippet) {
                toolSnippets[name] = snippet;
            }
            const toolGuidelines = this.toolPromptGuidelines.get(name);
            if (toolGuidelines) {
                promptGuidelines.push(...toolGuidelines);
            }
        }
        return { validToolNames, toolSnippets, promptGuidelines };
    }
    rebuildSystemPrompt(toolNames) {
        const { validToolNames, toolSnippets, promptGuidelines } = this.collectActiveToolPromptMetadata(toolNames);
        if (this.exactBaseSystemPrompt !== undefined) {
            this.baseSystemPromptOptions = {
                ...this.baseSystemPromptOptions,
                cwd: this.cwd,
                customPrompt: this.exactBaseSystemPrompt,
                selectedTools: validToolNames,
                toolSnippets,
                promptGuidelines,
            };
            return this.exactBaseSystemPrompt;
        }
        const loaderSystemPrompt = this.sessionResourceLoader.getSystemPrompt();
        const loaderAppendSystemPrompt = this.sessionResourceLoader.getAppendSystemPrompt();
        const appendSystemPrompt = loaderAppendSystemPrompt.length > 0 ? loaderAppendSystemPrompt.join("\n\n") : undefined;
        const loadedSkills = this.sessionResourceLoader.getSkills().skills;
        const loadedContextFiles = this.sessionResourceLoader.getAgentsFiles().agentsFiles;
        this.baseSystemPromptOptions = {
            cwd: this.cwd,
            skills: loadedSkills,
            contextFiles: loadedContextFiles,
            customPrompt: loaderSystemPrompt,
            appendSystemPrompt,
            selectedTools: validToolNames,
            toolSnippets,
            promptGuidelines,
        };
        return buildSystemPrompt(this.baseSystemPromptOptions);
    }
}
