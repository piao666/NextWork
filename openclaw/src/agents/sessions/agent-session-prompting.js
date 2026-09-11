import { readFileSync } from "node:fs";
import { attachRuntimePromptMediaFacts } from "../../media/media-facts.js";
import { readRuntimePromptImageFactIndexes } from "../../media/runtime-prompt-image-provenance.js";
import { attachRuntimeUserTurnTranscriptContext } from "../../sessions/user-turn-transcript-runtime-context.js";
import { stripFrontmatter } from "../utils/frontmatter.js";
import { AgentSessionBase } from "./agent-session-base.js";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "./auth-guidance.js";
import { expandPromptTemplate } from "./prompt-templates.js";
import { setSteeringMessageIdentity } from "./steering-message-identity.js";
function rethrowPromptFinalizationFailure(failed, error) {
    if (failed) {
        throw error;
    }
}
export class AgentSessionPrompting extends AgentSessionBase {
    logicalPromptActive = false;
    // =========================================================================
    // Prompting
    // =========================================================================
    async runAgentPrompt(messages) {
        if (this.logicalPromptActive) {
            throw new Error("Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion.");
        }
        // Retry and compaction gaps briefly make the core idle, but the logical prompt
        // still owns continuation and its one terminal fact until this scope closes.
        this.logicalPromptActive = true;
        let endedForTurnHandoff = false;
        try {
            await this.agent.prompt(messages);
            while (true) {
                const action = await this.handlePostAgentRun();
                if (action !== "continue") {
                    endedForTurnHandoff = action === "handoff";
                    break;
                }
                await this.agent.continue();
            }
        }
        finally {
            this.systemPromptOverride = undefined;
            let flushFailed = false;
            let flushError;
            try {
                this.flushPendingBashMessages();
            }
            catch (error) {
                flushFailed = true;
                flushError = error;
            }
            this.logicalPromptActive = false;
            let terminalFailed = false;
            let terminalError;
            try {
                // Consume handoff state before callbacks can start a nested run and set it again.
                endedForTurnHandoff ||= this.lastRunEndedForTurnHandoff;
                this.lastRunEndedForTurnHandoff = false;
                // Failed or aborted runs can still be idle; only handoff leaves external delivery pending.
                if (endedForTurnHandoff) {
                    this.emit({ type: "agent_handoff" });
                }
                else {
                    this.emit({ type: "agent_settled" });
                    await this.currentExtensionRunner.emit({ type: "agent_settled" });
                }
            }
            catch (error) {
                terminalFailed = true;
                terminalError = error;
            }
            rethrowPromptFinalizationFailure(flushFailed, flushError);
            rethrowPromptFinalizationFailure(terminalFailed, terminalError);
        }
    }
    async handlePostAgentRun() {
        const msg = this.lastAssistantMessage;
        this.lastAssistantMessage = undefined;
        const endedForTurnHandoff = this.lastRunEndedForTurnHandoff;
        this.lastRunEndedForTurnHandoff = false;
        if (endedForTurnHandoff) {
            // External delivery owns the next run after a deliberate turn handoff.
            return "handoff";
        }
        if (!msg || msg.stopReason === "aborted") {
            return "settled";
        }
        if (this.isRetryableError(msg) && (await this.prepareRetry(msg))) {
            return "continue";
        }
        if (msg.stopReason === "error" && this.retryCount > 0) {
            this.emit({
                type: "auto_retry_end",
                success: false,
                attempt: this.retryCount,
                finalError: msg.errorMessage,
            });
            this.retryCount = 0;
        }
        if (await this.checkCompaction(msg)) {
            return "continue";
        }
        // Messages queued by agent_end handlers arrive after the loop's final queue drain.
        return this.agent.hasQueuedMessages() ? "continue" : "settled";
    }
    createUserContent(text, images) {
        return [{ type: "text", text }, ...(images ?? [])];
    }
    createUserMessage(text, images) {
        const message = {
            role: "user",
            content: this.createUserContent(text, images),
            timestamp: Date.now(),
        };
        const imageFactIndexes = readRuntimePromptImageFactIndexes(images);
        return imageFactIndexes
            ? Object.assign({}, message, {
                ...message,
                __openclaw: { mediaImageBlockFactIndexes: imageFactIndexes },
            })
            : message;
    }
    /**
     * Send a prompt to the agent.
     * - Handles extension commands immediately, even during streaming
     * - Expands file-based prompt templates by default
     * - During streaming, queues via steer() or followUp() based on streamingBehavior option
     * - Validates model and API key before sending (when not streaming)
     * @throws Error if streaming and no streamingBehavior specified
     * @throws Error if no model selected or no API key available (when not streaming)
     */
    async prompt(text, options) {
        const expandPromptTemplates = options?.expandPromptTemplates ?? true;
        const preflightResult = options?.preflightResult;
        let messages;
        try {
            // Handle extension commands first (execute immediately, even during streaming)
            // Extension commands manage their own LLM interaction via the session API.
            if (expandPromptTemplates && text.startsWith("/")) {
                const handled = await this.tryExecuteExtensionCommand(text);
                if (handled) {
                    // Extension command executed, no prompt to send
                    preflightResult?.(true);
                    return;
                }
            }
            // Emit input event for extension interception (before skill/template expansion)
            let currentText = text;
            let currentImages = options?.images;
            if (this.currentExtensionRunner.hasHandlers("input")) {
                const inputResult = await this.currentExtensionRunner.emitInput(currentText, currentImages, options?.source ?? "interactive");
                if (inputResult.action === "handled") {
                    preflightResult?.(true);
                    return;
                }
                if (inputResult.action === "transform") {
                    currentText = inputResult.text;
                    currentImages = inputResult.images ?? currentImages;
                }
            }
            // Expand skill commands (/skill:name args) and prompt templates (/template args)
            let expandedText = currentText;
            if (expandPromptTemplates) {
                expandedText = this.expandSkillCommand(expandedText);
                expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);
            }
            // If streaming, queue via steer() or followUp() based on option
            if (this.isStreaming || this.logicalPromptActive) {
                if (!options?.streamingBehavior) {
                    throw new Error("Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.");
                }
                if (options.streamingBehavior === "followUp") {
                    await this.queueFollowUp(expandedText, currentImages);
                }
                else {
                    await this.queueSteer(expandedText, currentImages);
                }
                preflightResult?.(true);
                return;
            }
            // Flush any pending bash messages before the new prompt
            this.flushPendingBashMessages();
            // Validate model
            if (!this.model) {
                throw new Error(formatNoModelSelectedMessage());
            }
            if (!this.sessionModelRegistry.hasConfiguredAuth(this.model)) {
                const isOAuth = this.sessionModelRegistry.isUsingOAuth(this.model);
                if (isOAuth) {
                    throw new Error(`Authentication failed for "${this.model.provider}". ` +
                        `Credentials may have expired or network is unavailable. ` +
                        `Run '/login ${this.model.provider}' to re-authenticate.`);
                }
                throw new Error(formatNoApiKeyFoundMessage(this.model.provider));
            }
            // Check if we need to compact before sending (catches aborted responses).
            // The pending user prompt below starts the next run; no intermediate continuation is needed.
            const lastAssistant = this.findLastAssistantMessage();
            if (lastAssistant) {
                await this.checkCompaction(lastAssistant, false);
            }
            const persistedUserIdempotencyKey = options?.persistedUserIdempotencyKey;
            const activeTail = this.agent.state.messages.at(-1);
            if (persistedUserIdempotencyKey &&
                activeTail?.role === "user" &&
                "idempotencyKey" in activeTail &&
                activeTail.idempotencyKey === persistedUserIdempotencyKey) {
                // Compaction can restore the durable current user after the runner removed its replay.
                // The prompt below supplies that exact turn, so keep one provider-visible copy.
                this.agent.state.messages = this.agent.state.messages.slice(0, -1);
            }
            // Build messages array (custom message if any, then user message)
            messages = [];
            // Add user message
            messages.push(this.createUserMessage(expandedText, currentImages));
            // Inject any pending "nextTurn" messages as context alongside the user message
            for (const msg of this.pendingNextTurnMessages) {
                messages.push(msg);
            }
            this.pendingNextTurnMessages = [];
            // Emit before_agent_start extension event
            const result = await this.currentExtensionRunner.emitBeforeAgentStart(expandedText, currentImages, this.baseSystemPrompt, this.baseSystemPromptOptions);
            // Add all custom messages from extensions
            if (result?.messages) {
                for (const msg of result.messages) {
                    messages.push({
                        role: "custom",
                        customType: msg.customType,
                        content: msg.content,
                        display: msg.display,
                        details: msg.details,
                        timestamp: Date.now(),
                    });
                }
            }
            // Apply extension-modified system prompt, or reset to base
            if (result?.systemPrompt !== undefined) {
                this.systemPromptOverride = result.systemPrompt;
                this.agent.state.systemPrompt = result.systemPrompt;
            }
            else {
                // Ensure we're using the base prompt (in case previous turn had modifications)
                this.systemPromptOverride = undefined;
                this.agent.state.systemPrompt = this.baseSystemPrompt;
            }
        }
        catch (error) {
            preflightResult?.(false);
            throw error;
        }
        if (!messages) {
            return;
        }
        preflightResult?.(true);
        await this.runAgentPrompt(messages);
    }
    /**
     * Try to execute an extension command. Returns true if command was found and executed.
     */
    async tryExecuteExtensionCommand(text) {
        // Parse command name and args
        const spaceIndex = text.indexOf(" ");
        const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
        const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1);
        const command = this.currentExtensionRunner.getCommand(commandName);
        if (!command) {
            return false;
        }
        // Get command context from extension runner (includes session control methods)
        const ctx = this.currentExtensionRunner.createCommandContext();
        try {
            await command.handler(args, ctx);
            return true;
        }
        catch (err) {
            // Emit error via extension runner
            this.currentExtensionRunner.emitError({
                extensionPath: `command:${commandName}`,
                event: "command",
                error: err instanceof Error ? err.message : String(err),
            });
            return true;
        }
    }
    /**
     * Expand skill commands (/skill:name args) to their full content.
     * Returns the expanded text, or the original text if not a skill command or skill not found.
     * Emits errors via extension runner if file read fails.
     */
    expandSkillCommand(text) {
        if (!text.startsWith("/skill:")) {
            return text;
        }
        const spaceIndex = text.indexOf(" ");
        const skillName = spaceIndex === -1 ? text.slice(7) : text.slice(7, spaceIndex);
        const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1).trim();
        const skill = this.sessionResourceLoader.getSkills().skills.find((s) => s.name === skillName);
        if (!skill) {
            return text;
        } // Unknown skill, pass through
        try {
            const content = readFileSync(skill.filePath, "utf-8");
            const body = stripFrontmatter(content).trim();
            const skillBlock = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
            return args ? `${skillBlock}\n\n${args}` : skillBlock;
        }
        catch (err) {
            // Emit error like extension commands do
            this.currentExtensionRunner.emitError({
                extensionPath: skill.filePath,
                event: "skill_expansion",
                error: err instanceof Error ? err.message : String(err),
            });
            return text; // Return original on error
        }
    }
    /**
     * Queue a steering message while the agent is running.
     * Delivered before the next unstarted tool launch or model call. Running tools
     * continue; suppressed calls receive paired synthetic results.
     * Expands skill commands and prompt templates. Errors on extension commands.
     * @param images Optional image attachments to include with the message
     * @param userTurnTranscriptRecorder Prepared channel fields for transcript-only persistence
     * @throws Error if text is an extension command
     */
    async steer(text, images, userTurnTranscriptRecorder, media, imageOrder, queueIdentity, canInject) {
        // Check for extension commands (cannot be queued)
        if (text.startsWith("/")) {
            this.throwIfExtensionCommand(text);
        }
        // Expand skill commands and prompt templates
        let expandedText = this.expandSkillCommand(text);
        expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);
        const preparedMessage = await userTurnTranscriptRecorder?.resolveMessage();
        // Transcript preparation may outlive the captured attempt. Recheck its owner
        // fence immediately before enqueue so a successor cannot inherit this steer.
        if (canInject && !canInject()) {
            throw new Error("active session is finalizing");
        }
        await this.queueSteer(expandedText, images, preparedMessage && userTurnTranscriptRecorder
            ? { message: preparedMessage, recorder: userTurnTranscriptRecorder }
            : undefined, media, imageOrder, queueIdentity);
    }
    /**
     * Queue a follow-up message to be processed after the agent finishes.
     * Delivered only when agent has no more tool calls or steering messages.
     * Expands skill commands and prompt templates. Errors on extension commands.
     * @param images Optional image attachments to include with the message
     * @throws Error if text is an extension command
     */
    async followUp(text, images) {
        // Check for extension commands (cannot be queued)
        if (text.startsWith("/")) {
            this.throwIfExtensionCommand(text);
        }
        // Expand skill commands and prompt templates
        let expandedText = this.expandSkillCommand(text);
        expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);
        await this.queueFollowUp(expandedText, images);
    }
    /**
     * Internal: Queue a steering message (already expanded, no extension command check).
     */
    async queueSteer(text, images, transcriptContext, media, imageOrder, queueIdentity) {
        const runtimeMessage = this.createUserMessage(text, images);
        const promptMessage = media?.length
            ? attachRuntimePromptMediaFacts(runtimeMessage, media, imageOrder)
            : runtimeMessage;
        setSteeringMessageIdentity(promptMessage, queueIdentity);
        this.trackQueuedUserMessage(promptMessage, "steering", text);
        this.agent.steer(transcriptContext
            ? attachRuntimeUserTurnTranscriptContext(promptMessage, transcriptContext)
            : promptMessage);
    }
    /**
     * Internal: Queue a follow-up message (already expanded, no extension command check).
     */
    async queueFollowUp(text, images) {
        const message = this.createUserMessage(text, images);
        this.trackQueuedUserMessage(message, "followUp", text);
        this.agent.followUp(message);
    }
    /**
     * Throw an error if the text is an extension command.
     */
    throwIfExtensionCommand(text) {
        const spaceIndex = text.indexOf(" ");
        const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
        const command = this.currentExtensionRunner.getCommand(commandName);
        if (command) {
            throw new Error(`Extension command "/${commandName}" cannot be queued. Use prompt() or execute the command when not streaming.`);
        }
    }
    /**
     * Send a custom message to the session. Creates a CustomMessageEntry.
     *
     * Handles three cases:
     * - Streaming: queues message, processed when loop pulls from queue
     * - Not streaming + triggerTurn: appends to state/session, starts new turn
     * - Not streaming + no trigger: appends to state/session, no turn
     *
     * @param message Custom message with customType, content, display, details
     * @param options.triggerTurn If true and not streaming, triggers a new LLM turn
     * @param options.deliverAs Delivery mode: "steer", "followUp", or "nextTurn"
     */
    async sendCustomMessage(message, options) {
        const appMessage = {
            role: "custom",
            customType: message.customType,
            content: message.content,
            display: message.display,
            details: message.details,
            timestamp: Date.now(),
        };
        if (options?.deliverAs === "nextTurn") {
            this.pendingNextTurnMessages.push(appMessage);
        }
        else if (this.isStreaming) {
            if (options?.deliverAs === "followUp") {
                this.agent.followUp(appMessage);
            }
            else {
                this.agent.steer(appMessage);
            }
        }
        else if (options?.triggerTurn) {
            await this.runAgentPrompt(appMessage);
        }
        else {
            this.agent.state.messages.push(appMessage);
            this.sessionManager.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
            this.emit({ type: "message_start", message: appMessage });
            this.emit({ type: "message_end", message: appMessage });
        }
    }
    /**
     * Send a user message to the agent. Always triggers a turn.
     * When the agent is streaming, use deliverAs to specify how to queue the message.
     *
     * @param content User message content (string or content array)
     * @param options.deliverAs Delivery mode when streaming: "steer" or "followUp"
     */
    async sendUserMessage(content, options) {
        // Normalize content to text string + optional images
        let text;
        let images;
        if (typeof content === "string") {
            text = content;
        }
        else {
            const textParts = [];
            images = [];
            for (const part of content) {
                if (part.type === "text") {
                    textParts.push(part.text);
                }
                else {
                    images.push(part);
                }
            }
            text = textParts.join("\n");
            if (images.length === 0) {
                images = undefined;
            }
        }
        // Use prompt() with expandPromptTemplates: false to skip command handling and template expansion
        await this.prompt(text, {
            expandPromptTemplates: false,
            streamingBehavior: options?.deliverAs,
            images,
            source: "extension",
        });
    }
    /**
     * Clear all queued messages and return them.
     * Useful for restoring to editor when user aborts.
     * @returns Object with steering and followUp arrays
     */
    clearQueue() {
        const steering = this.steeringMessages.map((entry) => entry.text);
        const followUp = this.followUpMessages.map((entry) => entry.text);
        this.steeringMessages = [];
        this.followUpMessages = [];
        this.agent.clearAllQueues();
        this.emitQueueUpdate();
        return { steering, followUp };
    }
    /** Number of pending messages (includes both steering and follow-up) */
    get pendingMessageCount() {
        return this.steeringMessages.length + this.followUpMessages.length;
    }
    /** Get pending steering messages (read-only) */
    getSteeringMessages() {
        return this.steeringMessages.map((entry) => entry.text);
    }
    /** Get pending follow-up messages (read-only) */
    getFollowUpMessages() {
        return this.followUpMessages.map((entry) => entry.text);
    }
    get resourceLoader() {
        return this.sessionResourceLoader;
    }
    /** Abort the current run; yield callers pass a turnHandoff reason to skip interruption guidance. */
    async abort(reason) {
        this.abortRetry();
        this.agent.abort(reason);
        await this.agent.waitForIdle();
    }
}
