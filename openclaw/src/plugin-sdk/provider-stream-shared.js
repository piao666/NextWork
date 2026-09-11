// Provider stream shared helpers implement reusable stream wrappers and payload policies.
import { resolveOpenAIReasoningEffortForModel } from "@openclaw/ai/internal/openai";
import { createEmptyTransportUsage, resolveOpenAIReasoningEffortMap, } from "@openclaw/ai/transports";
import { asOptionalObjectRecord } from "@openclaw/normalization-core/record-coerce";
import { createPromotedPlainTextToolCallBlock, createPromotedPlainTextToolCallEvents, normalizePlainTextToolCallStreamEvents, projectScrubbedPlainTextToolCallMessage, projectStandalonePlainTextToolCallMessage, } from "../../packages/tool-call-repair/src/index.js";
import { sanitizeGoogleThinkingPayload, } from "../llm/providers/stream-wrappers/google-thinking-payload.js";
import { mapThinkingLevelToReasoningEffort } from "../llm/providers/stream-wrappers/reasoning-effort-utils.js";
import { streamWithPayloadPatch } from "../llm/providers/stream-wrappers/stream-payload-utils.js";
import { streamSimple } from "../llm/stream.js";
import { createAssistantMessageEventStream } from "../llm/utils/event-stream.js";
import { findCodeRegions } from "../shared/text/code-regions.js";
import { assertProviderStreamEvent } from "./provider-stream-event-normalization.js";
export { applyAnthropicRefusal, isAnthropicOAuthApiKey, resolveAnthropicServerCompactionPlan, } from "@openclaw/ai/internal/anthropic";
export { createDeferredEventBuffer } from "@openclaw/ai/internal/runtime";
export { notifyLlmRequestActivity, onLlmRequestActivity } from "@openclaw/ai/internal/runtime";
/** Compose stream wrapper factories from left to right around a base stream function. */
export function composeProviderStreamWrappers(
/** Base provider stream function to pass through the wrapper chain. */
baseStreamFn, 
/** Ordered wrapper factories; falsey entries are skipped. */
...wrappers) {
    return wrappers.reduce((streamFn, wrapper) => (wrapper ? wrapper(streamFn) : streamFn), baseStreamFn);
}
function resolveContextToolNames(context) {
    const tools = context.tools;
    if (!Array.isArray(tools)) {
        return new Set();
    }
    const names = tools
        .map((tool) => {
        const record = asOptionalObjectRecord(tool);
        return typeof record?.name === "string" && record.name.trim() ? record.name : undefined;
    })
        .filter((name) => Boolean(name));
    return new Set(names);
}
function promotePlainTextToolCalls(message, toolNames) {
    const messageRecord = asOptionalObjectRecord(message);
    if (Array.isArray(messageRecord?.content) &&
        messageRecord.content.some((block) => asOptionalObjectRecord(block)?.type === "toolCall")) {
        return undefined;
    }
    return projectStandalonePlainTextToolCallMessage({
        allowedToolNames: toolNames,
        createToolCallBlock: createPromotedPlainTextToolCallBlock,
        isRetainableNonTextBlock: () => true,
        message,
        resolveProtectedRanges: findCodeRegions,
    });
}
function createProviderToolNameMatcher(toolNames) {
    return {
        hasExactName: (name) => toolNames.has(name),
        hasNamePrefix: (prefix) => {
            for (const toolName of toolNames) {
                if (toolName.startsWith(prefix)) {
                    return true;
                }
            }
            return false;
        },
    };
}
function normalizeProviderDoneMessage(message, allowPromotion, toolNames, matcher, preserveEmptyTextBlocks = false) {
    const scrubbedMessage = scrubProviderTerminalMessage(message, matcher, preserveEmptyTextBlocks);
    if (scrubbedMessage) {
        return { kind: "scrubbed", ...scrubbedMessage };
    }
    // Token-limit and error terminals can leave complete-looking tool syntax.
    // Only normal completion or explicit tool use may promote it into an executable call.
    if (!allowPromotion) {
        return undefined;
    }
    const promotedMessage = promotePlainTextToolCalls(message, toolNames);
    return promotedMessage ? { kind: "promoted", ...promotedMessage } : undefined;
}
function scrubProviderTerminalMessage(message, matcher, preserveEmptyTextBlocks = false, forceKnownCandidates = false) {
    return projectScrubbedPlainTextToolCallMessage({
        forceKnownCandidates,
        matcher,
        message,
        preserveEmptyTextBlocks,
        resolveProtectedRanges: findCodeRegions,
    });
}
function wrapPlainTextToolCallStream(source, context, model) {
    const toolNames = resolveContextToolNames(context);
    if (toolNames.size === 0) {
        return source;
    }
    const matcher = createProviderToolNameMatcher(toolNames);
    const output = createAssistantMessageEventStream();
    void (async () => {
        let ended = false;
        const endStream = () => {
            if (!ended) {
                ended = true;
                output.end();
            }
        };
        try {
            const normalizedEvents = normalizePlainTextToolCallStreamEvents(source, {
                createPromotedToolCallEvents: createPromotedPlainTextToolCallEvents,
                matcher,
                normalizeTerminalMessage: ({ allowPromotion, message, preserveEmptyTextBlocks }) => normalizeProviderDoneMessage(message, allowPromotion, toolNames, matcher, preserveEmptyTextBlocks),
                // findCodeRegions resolves exactly the CommonMark fenced/indented/inline code shapes
                // the carried fence scan models (and yields to the full parse for the rest), so its
                // protection is safe to trust from the fast path.
                protectedRangesFenceCompatible: true,
                resolveProtectedRanges: findCodeRegions,
                stopAfterDone: true,
            });
            for await (const normalizedEvent of normalizedEvents) {
                assertProviderStreamEvent(normalizedEvent, model);
                output.push(normalizedEvent);
            }
        }
        catch (error) {
            output.push({
                type: "error",
                reason: "error",
                error: {
                    role: "assistant",
                    content: [],
                    api: model.api,
                    provider: model.provider,
                    model: model.id,
                    usage: createEmptyTransportUsage(),
                    stopReason: "error",
                    errorMessage: error instanceof Error ? error.message : String(error),
                    timestamp: Date.now(),
                },
            });
        }
        finally {
            endStream();
        }
    })();
    return output;
}
/**
 * Provider stream wrapper for local/proxy providers that sometimes emit a
 * standalone textual tool-call block even when native tool calling is enabled.
 */
export function createPlainTextToolCallCompatWrapper(
/** Provider stream function to wrap; defaults to the simple stream implementation. */
baseStreamFn) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        const maybeStream = underlying(model, context, options);
        if (maybeStream && typeof maybeStream === "object" && "then" in maybeStream) {
            return Promise.resolve(maybeStream).then((stream) => wrapPlainTextToolCallStream(stream, context, model));
        }
        return wrapPlainTextToolCallStream(maybeStream, context, model);
    };
}
/** @deprecated Bundled provider stream helper; do not use from third-party plugins. */
export function defaultToolStreamExtraParams(
/** Existing provider extra params; explicit tool_stream values are preserved. */
extraParams) {
    if (extraParams?.tool_stream !== undefined) {
        return extraParams;
    }
    return {
        ...extraParams,
        tool_stream: true,
    };
}
/** Wrap a provider stream so callers can patch the outbound provider payload once. */
export function createPayloadPatchStreamWrapper(
/** Provider stream function whose outbound payload should be patched. */
baseStreamFn, patchPayload, wrapperOptions) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        if (wrapperOptions?.shouldPatch && !wrapperOptions.shouldPatch({ model, context, options })) {
            return underlying(model, context, options);
        }
        return streamWithPayloadPatch(underlying, model, context, options, (payload) => patchPayload({ payload, model, context, options }));
    };
}
/**
 * Applies explicit disabled-thinking intent to OpenAI-compatible Chat
 * Completions payloads without changing enabled reasoning levels.
 */
export function createOpenAICompatibleCompletionsThinkingOffWrapper(baseStreamFn, thinkingLevel) {
    const underlying = baseStreamFn ?? streamSimple;
    if (thinkingLevel !== "off") {
        return underlying;
    }
    return (model, context, options) => {
        if (model.api !== "openai-completions") {
            return underlying(model, context, options);
        }
        return streamWithPayloadPatch(underlying, model, context, options, (payload) => {
            if (!("reasoning_effort" in payload)) {
                return;
            }
            const disabled = resolveOpenAIReasoningEffortForModel({
                model,
                effort: "none",
                fallbackMap: resolveOpenAIReasoningEffortMap({
                    provider: typeof model.provider === "string" ? model.provider : null,
                    id: typeof model.id === "string" ? model.id : null,
                    compat: model.compat,
                }),
            });
            if (disabled) {
                payload.reasoning_effort = disabled;
            }
            else {
                delete payload.reasoning_effort;
            }
        });
    };
}
function isAnthropicThinkingEnabled(payload) {
    const thinking = payload.thinking;
    if (!thinking || typeof thinking !== "object") {
        return false;
    }
    return thinking.type !== "disabled";
}
function assistantMessageHasAnthropicToolUse(message) {
    if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
        return true;
    }
    const content = message.content;
    if (!Array.isArray(content)) {
        return false;
    }
    return content.some((block) => block &&
        typeof block === "object" &&
        (block.type === "tool_use" ||
            block.type === "toolCall"));
}
function stripTrailingAssistantPrefillMessages(payload) {
    if (!Array.isArray(payload.messages)) {
        return 0;
    }
    let stripped = 0;
    while (payload.messages.length > 0) {
        const finalMessage = payload.messages[payload.messages.length - 1];
        if (!finalMessage || typeof finalMessage !== "object") {
            break;
        }
        const message = finalMessage;
        if (message.role !== "assistant" || assistantMessageHasAnthropicToolUse(message)) {
            break;
        }
        payload.messages.pop();
        stripped += 1;
    }
    return stripped;
}
/** @deprecated Anthropic-family provider stream helper; do not use from third-party plugins. */
export function stripTrailingAnthropicAssistantPrefillWhenThinking(payload) {
    if (!isAnthropicThinkingEnabled(payload)) {
        return 0;
    }
    return stripTrailingAssistantPrefillMessages(payload);
}
/** @deprecated Anthropic-family provider stream helper; do not use from third-party plugins. */
export function createAnthropicThinkingPrefillPayloadWrapper(baseStreamFn, onStripped, wrapperOptions) {
    return createPayloadPatchStreamWrapper(baseStreamFn, ({ payload }) => {
        const stripped = stripTrailingAnthropicAssistantPrefillWhenThinking(payload);
        if (stripped > 0) {
            onStripped?.(stripped);
        }
    }, wrapperOptions);
}
/** @deprecated OpenAI-compatible provider stream helper; do not use from third-party plugins. */
export function isOpenAICompatibleThinkingEnabled(params) {
    const options = (params.options ?? {});
    const raw = options.reasoningEffort ?? options.reasoning ?? params.thinkingLevel ?? "high";
    if (typeof raw !== "string") {
        return true;
    }
    const normalized = raw.trim().toLowerCase();
    return normalized !== "off" && normalized !== "none";
}
/** Applies the shared reasoning payload policy used by OpenAI-compatible proxy providers. */
export function normalizeOpenAICompatibleReasoningPayload(payload, thinkingLevel) {
    delete payload.reasoning_effort;
    if (!thinkingLevel || thinkingLevel === "off") {
        return;
    }
    const existingReasoning = payload.reasoning;
    if (existingReasoning &&
        typeof existingReasoning === "object" &&
        !Array.isArray(existingReasoning)) {
        const reasoning = existingReasoning;
        if (!("max_tokens" in reasoning) && !("effort" in reasoning)) {
            reasoning.effort = mapThinkingLevelToReasoningEffort(thinkingLevel);
        }
    }
    else if (!existingReasoning) {
        payload.reasoning = {
            effort: mapThinkingLevelToReasoningEffort(thinkingLevel),
        };
    }
}
/** Applies Qwen chat-template thinking flags without discarding provider-specific kwargs. */
export function setQwenChatTemplateThinking(payload, enabled) {
    const existing = payload.chat_template_kwargs;
    if (existing && typeof existing === "object" && !Array.isArray(existing)) {
        const next = {
            ...existing,
            enable_thinking: enabled,
        };
        if (!Object.hasOwn(next, "preserve_thinking")) {
            next.preserve_thinking = true;
        }
        payload.chat_template_kwargs = next;
        return;
    }
    payload.chat_template_kwargs = {
        enable_thinking: enabled,
        preserve_thinking: true,
    };
}
function isDisabledDeepSeekV4ThinkingLevel(thinkingLevel) {
    const normalized = typeof thinkingLevel === "string" ? thinkingLevel.toLowerCase() : "";
    return normalized === "off" || normalized === "none";
}
function resolveDeepSeekV4ReasoningEffort(thinkingLevel) {
    return thinkingLevel === "xhigh" || thinkingLevel === "max" ? "max" : "high";
}
/** Normalizes assistant reasoning replay shared by OpenAI-compatible provider families. */
export function normalizeOpenAICompatibleReasoningReplay(payload, params) {
    if (!Array.isArray(payload.messages)) {
        return;
    }
    for (const message of payload.messages) {
        if (!message || typeof message !== "object") {
            continue;
        }
        const record = message;
        if (!params.thinkingEnabled) {
            if (!params.stripAssistantMessagesOnly || record.role === "assistant") {
                delete record.reasoning_content;
            }
            continue;
        }
        if (record.role !== "assistant" ||
            (params.shouldBackfillAssistantMessage && !params.shouldBackfillAssistantMessage(record))) {
            continue;
        }
        if (!("reasoning_content" in record) ||
            (params.replaceNullReasoningContent && record.reasoning_content == null)) {
            record.reasoning_content = "";
        }
    }
}
/** @deprecated DeepSeek provider stream helper; do not use from third-party plugins. */
export function createDeepSeekV4OpenAICompatibleThinkingWrapper(params) {
    if (!params.baseStreamFn) {
        return undefined;
    }
    const underlying = params.baseStreamFn;
    const resolveReasoningEffort = params.resolveReasoningEffort ?? resolveDeepSeekV4ReasoningEffort;
    return (model, context, options) => {
        if (!params.shouldPatchModel(model)) {
            return underlying(model, context, options);
        }
        return streamWithPayloadPatch(underlying, model, context, options, (payload) => {
            if (isDisabledDeepSeekV4ThinkingLevel(params.thinkingLevel)) {
                payload.thinking = { type: "disabled" };
                delete payload.reasoning_effort;
                delete payload.reasoning;
                normalizeOpenAICompatibleReasoningReplay(payload, { thinkingEnabled: false });
                return;
            }
            payload.thinking = { type: "enabled" };
            payload.reasoning_effort = resolveReasoningEffort(params.thinkingLevel);
            normalizeOpenAICompatibleReasoningReplay(payload, {
                thinkingEnabled: true,
                shouldBackfillAssistantMessage: params.shouldBackfillAssistantReasoningContent,
            });
        });
    };
}
function promoteThinkingOnlyFinalOutputToText(message) {
    if (!message || typeof message !== "object") {
        return;
    }
    const record = message;
    if (record.stopReason !== "stop" && record.stopReason !== "length") {
        return;
    }
    if (!Array.isArray(record.content) || record.content.length === 0) {
        return;
    }
    let hasVisibleText = false;
    let hasToolCall = false;
    let hasVisibleThinking = false;
    for (const block of record.content) {
        if (!block || typeof block !== "object") {
            continue;
        }
        const typedBlock = block;
        if (typedBlock.type === "text" &&
            typeof typedBlock.text === "string" &&
            typedBlock.text.trim()) {
            hasVisibleText = true;
        }
        if (typedBlock.type === "toolCall" || typedBlock.type === "tool_use") {
            hasToolCall = true;
        }
        if (typedBlock.type === "thinking" &&
            typeof typedBlock.thinking === "string" &&
            typedBlock.thinking.trim()) {
            hasVisibleThinking = true;
        }
    }
    if (hasVisibleText || hasToolCall || !hasVisibleThinking) {
        return;
    }
    record.content = record.content.map((block) => {
        if (!block || typeof block !== "object") {
            return block;
        }
        const typedBlock = block;
        if (typedBlock.type !== "thinking" ||
            typeof typedBlock.thinking !== "string" ||
            !typedBlock.thinking.trim()) {
            return block;
        }
        return { type: "text", text: typedBlock.thinking };
    });
}
function wrapThinkingOnlyFinalTextStream(stream) {
    const originalResult = stream.result.bind(stream);
    stream.result = async () => {
        const message = await originalResult();
        promoteThinkingOnlyFinalOutputToText(message);
        return message;
    };
    const originalAsyncIterator = stream[Symbol.asyncIterator].bind(stream);
    stream[Symbol.asyncIterator] =
        function () {
            const iterator = originalAsyncIterator();
            return {
                async next() {
                    const result = await iterator.next();
                    if (!result.done && result.value && typeof result.value === "object") {
                        const event = result.value;
                        promoteThinkingOnlyFinalOutputToText(event.partial);
                        promoteThinkingOnlyFinalOutputToText(event.message);
                    }
                    return result;
                },
                async return(value) {
                    return iterator.return?.(value) ?? { done: true, value: undefined };
                },
                async throw(error) {
                    return iterator.throw?.(error) ?? { done: true, value: undefined };
                },
                [Symbol.asyncIterator]() {
                    return this;
                },
            };
        };
    return stream;
}
/** @deprecated OpenAI-compatible provider stream helper; do not use from third-party plugins. */
export function createThinkingOnlyFinalTextWrapper(params) {
    if (!params.baseStreamFn) {
        return undefined;
    }
    const underlying = params.baseStreamFn;
    return (model, context, options) => {
        const maybeStream = underlying(model, context, options);
        if (!params.shouldPatchModel(model)) {
            return maybeStream;
        }
        if (maybeStream && typeof maybeStream === "object" && "then" in maybeStream) {
            return Promise.resolve(maybeStream).then((stream) => wrapThinkingOnlyFinalTextStream(stream));
        }
        return wrapThinkingOnlyFinalTextStream(maybeStream);
    };
}
export { isGoogleGemini25ThinkingBudgetModel, isGoogleGemini3FlashModel, isGoogleGemini3ProModel, isGoogleGemini3ThinkingLevelModel, isGoogleThinkingRequiredModel, resolveGoogleGemini3ThinkingLevel, sanitizeGoogleThinkingPayload, stripInvalidGoogleThinkingBudget, } from "../llm/providers/stream-wrappers/google-thinking-payload.js";
/** @deprecated Google provider-owned stream helper; do not use from third-party plugins. */
export function createGoogleThinkingPayloadWrapper(baseStreamFn, thinkingLevel) {
    return createPayloadPatchStreamWrapper(baseStreamFn, ({ payload, model }) => {
        if (model.api === "google-generative-ai") {
            sanitizeGoogleThinkingPayload({
                payload,
                modelId: model.id,
                thinkingLevel,
            });
        }
    });
}
/** @deprecated Google provider-owned stream helper; do not use from third-party plugins. */
export function createGoogleThinkingStreamWrapper(ctx) {
    return createGoogleThinkingPayloadWrapper(ctx.streamFn, ctx.thinkingLevel);
}
export { applyAnthropicPayloadPolicyToParams, resolveAnthropicPayloadPolicy, } from "@openclaw/ai/transports";
export { applyAnthropicEphemeralCacheControlMarkers } from "../llm/providers/stream-wrappers/anthropic-cache-control-payload.js";
export { createMoonshotThinkingWrapper, resolveMoonshotThinkingKeep, resolveMoonshotThinkingType, } from "../llm/providers/stream-wrappers/moonshot-thinking.js";
export { streamWithPayloadPatch };
export { createToolStreamWrapper } from "../llm/providers/stream-wrappers/zai.js";
