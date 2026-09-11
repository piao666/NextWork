import { resolveToolResultContextMaxChars } from "../tool-result-limits.js";
import { formatContextLimitTruncationNotice } from "./context-truncation-notice.js";
import { log } from "./logger.js";
import { MidTurnPrecheckSignal } from "./run/midturn-precheck.js";
import { shouldPreemptivelyCompactBeforePrompt, } from "./run/preemptive-compaction.js";
import { TOOL_RESULT_CHARS_PER_TOKEN_ESTIMATE, createMessageCharEstimateCache, estimateMessageCharsCached, getToolResultText, isToolResultMessage, } from "./tool-result-char-estimator.js";
import { truncateToolResultMessage, truncateToolResultText } from "./tool-result-truncation.js";
const TRANSCRIPT_PROMPT_TEXT_KEY = "__openclawTranscriptPromptText";
export function markTranscriptPromptText(message, text) {
    Object.defineProperty(message, TRANSCRIPT_PROMPT_TEXT_KEY, {
        configurable: true,
        enumerable: true,
        value: text,
    });
}
function getTranscriptPromptText(message) {
    const value = Reflect.get(message, TRANSCRIPT_PROMPT_TEXT_KEY);
    return typeof value === "string" ? value : undefined;
}
function restoreTranscriptPromptText(message, cache) {
    const transcriptText = getTranscriptPromptText(message);
    if (transcriptText === undefined || message.role !== "user") {
        return message;
    }
    const cached = cache.get(message);
    if (cached) {
        return cached;
    }
    const content = message.content;
    const messageRest = { ...message };
    Reflect.deleteProperty(messageRest, TRANSCRIPT_PROMPT_TEXT_KEY);
    let restoredMessage = message;
    if (typeof content === "string") {
        restoredMessage = Object.assign(messageRest, { content: transcriptText });
    }
    else if (Array.isArray(content)) {
        let restored = false;
        const nextContent = content.map((block) => {
            if (restored || !block || typeof block !== "object") {
                return block;
            }
            const textBlock = block;
            if (textBlock.type !== "text" || typeof textBlock.text !== "string") {
                return block;
            }
            restored = true;
            return Object.assign({}, block, { text: transcriptText });
        });
        if (restored) {
            restoredMessage = Object.assign(messageRest, { content: nextContent });
        }
    }
    cache.set(message, restoredMessage);
    return restoredMessage;
}
function stripTranscriptPromptMarker(message) {
    if (getTranscriptPromptText(message) === undefined) {
        return message;
    }
    const messageRest = { ...message };
    Reflect.deleteProperty(messageRest, TRANSCRIPT_PROMPT_TEXT_KEY);
    return messageRest;
}
function projectTranscriptPromptMessages(messages, cache) {
    let changed = false;
    const projected = messages.map((message) => {
        const next = restoreTranscriptPromptText(message, cache);
        changed ||= next !== message;
        return next;
    });
    return changed ? projected : messages;
}
function stripTranscriptPromptMarkers(messages) {
    let changed = false;
    const stripped = messages.map((message) => {
        const next = stripTranscriptPromptMarker(message);
        changed ||= next !== message;
        return next;
    });
    return changed ? stripped : messages;
}
function replaceToolResultContent(msg, replacement) {
    const content = msg.content;
    const rest = { ...msg };
    Reflect.deleteProperty(rest, "details");
    return {
        ...rest,
        content: typeof replacement === "string" && !(typeof content === "string" || content === undefined)
            ? [{ type: "text", text: replacement }]
            : replacement,
    };
}
function estimateBudgetToRawChars(maxChars) {
    return Math.max(0, Math.floor(maxChars / TOOL_RESULT_CHARS_PER_TOKEN_ESTIMATE));
}
function truncateToolResultToChars(msg, maxChars, cache) {
    if (!isToolResultMessage(msg)) {
        return msg;
    }
    const estimatedChars = estimateMessageCharsCached(msg, cache);
    if (estimatedChars <= maxChars) {
        return msg;
    }
    const content = msg.content;
    if (Array.isArray(content)) {
        const isImage = (block) => Boolean(block) && typeof block === "object" && block.type === "image";
        const isText = (block) => Boolean(block) &&
            typeof block === "object" &&
            block.type === "text" &&
            typeof block.text === "string";
        const imageCount = content.filter(isImage).length;
        const omissionNotice = (retainedImages) => {
            const omittedImages = imageCount - retainedImages;
            return (`[${omittedImages} image${omittedImages === 1 ? "" : "s"} omitted from context` +
                `${retainedImages === 0 ? "; no images fit the context limit" : ""}; rerun with fewer images]`);
        };
        const projectContent = (retainedContent, noticeText) => {
            const notice = noticeText ? [{ type: "text", text: noticeText }] : [];
            const reservedChars = estimateMessageCharsCached(replaceToolResultContent(msg, [
                ...retainedContent.filter((block) => !isText(block)),
                ...notice,
            ]), cache);
            const bounded = truncateToolResultMessage(replaceToolResultContent(msg, retainedContent), Math.max(0, maxChars - reservedChars), { minimumRawWeight: TOOL_RESULT_CHARS_PER_TOKEN_ESTIMATE });
            return replaceToolResultContent(msg, [
                // SAFETY: Array input is preserved or mapped to another array by truncateToolResultMessage.
                ...bounded.content,
                ...notice,
            ]);
        };
        // Reserve non-text content first. The shared allocator keeps diagnostic tails
        // and short text blocks within the same weighted cap, with or without images.
        for (let retainedImages = imageCount; retainedImages >= 0; retainedImages -= 1) {
            let seenImages = 0;
            const retainedContent = content.filter((block) => !isImage(block) || ++seenImages <= retainedImages);
            const projected = projectContent(retainedContent, retainedImages < imageCount ? omissionNotice(retainedImages) : undefined);
            const projectedContent = projected.content;
            if (retainedContent.some((block, index) => {
                const projectedBlock = projectedContent[index];
                return isText(block) && block.text && (!isText(projectedBlock) || !projectedBlock.text);
            })) {
                continue;
            }
            if (estimateMessageCharsCached(projected, cache) <= maxChars) {
                return projected;
            }
        }
        // Dropping unfit non-text content must not flatten away surviving semantic
        // blocks. Reserve a visible notice even when only omission markers can fit.
        const omittedChars = estimateMessageCharsCached(replaceToolResultContent(msg, content.filter((block) => !isText(block))), cache);
        return projectContent(content.filter(isText), imageCount > 0
            ? omissionNotice(0)
            : formatContextLimitTruncationNotice(Math.max(1, estimateBudgetToRawChars(omittedChars))));
    }
    const truncatedText = truncateToolResultText(getToolResultText(msg), maxChars, {
        minKeepChars: 0,
        minimumRawWeight: TOOL_RESULT_CHARS_PER_TOKEN_ESTIMATE,
    });
    return replaceToolResultContent(msg, truncatedText);
}
function enforceToolResultLimit(params) {
    const { messages, maxSingleToolResultChars } = params;
    const estimateCache = createMessageCharEstimateCache();
    let changed = false;
    const guarded = messages.map((message) => {
        const next = truncateToolResultToChars(message, maxSingleToolResultChars, estimateCache);
        changed ||= next !== message;
        return next;
    });
    return changed ? guarded : messages;
}
function hasNewToolResultAfterFence(params) {
    for (const message of params.messages.slice(params.prePromptMessageCount)) {
        if (isToolResultMessage(message)) {
            return true;
        }
    }
    return false;
}
function toMidTurnPrecheckRequest(result) {
    if (result.route === "fits") {
        return null;
    }
    return {
        route: result.route,
        estimatedPromptTokens: result.estimatedPromptTokens,
        promptBudgetBeforeReserve: result.promptBudgetBeforeReserve,
        overflowTokens: result.overflowTokens,
        toolResultReducibleChars: result.toolResultReducibleChars,
        effectiveReserveTokens: result.effectiveReserveTokens,
    };
}
/**
 * Per-iteration `afterTurn` + `assemble` wrapper for sessions where
 * the context engine owns compaction. Lets the engine compact inside
 * a long tool loop instead of only at end of attempt.
 */
export function installContextEngineLoopHook(params) {
    const { contextEngine, sessionId, sessionKey, sessionFile, tokenBudget, modelId } = params;
    const mutableAgent = params.agent;
    const originalTransformContext = mutableAgent.transformContext;
    let lastSeenLength = null;
    let lastAssembledView = null;
    let lastSourceMessages = null;
    const transcriptProjectionCache = new WeakMap();
    mutableAgent.transformContext = (async (messages, signal) => {
        signal?.throwIfAborted();
        const transformed = originalTransformContext
            ? await originalTransformContext.call(mutableAgent, messages, signal)
            : messages;
        signal?.throwIfAborted();
        const sourceMessages = Array.isArray(transformed) ? transformed : messages;
        const transcriptMessages = projectTranscriptPromptMessages(sourceMessages, transcriptProjectionCache);
        const providerMessages = stripTranscriptPromptMarkers(sourceMessages);
        const checkedPrefixLength = lastSeenLength == null ? 0 : Math.min(lastSeenLength, transcriptMessages.length);
        const sourceHistoryChanged = lastSeenLength != null &&
            lastSourceMessages != null &&
            (transcriptMessages.length < lastSeenLength ||
                (transcriptMessages.length === lastSeenLength &&
                    transcriptMessages
                        .slice(0, checkedPrefixLength)
                        .some((message, index) => message !== lastSourceMessages?.[index])));
        if (sourceHistoryChanged) {
            lastSeenLength = null;
            lastAssembledView = null;
        }
        // Seed the loop fence from the attempt's pre-prompt message count when available.
        // This keeps the first real post-tool-call iteration eligible for compaction even
        // if the hook's first observed call happens after tool results were appended.
        const prePromptMessageCount = Math.max(0, Math.min(transcriptMessages.length, lastSeenLength ?? params.getPrePromptMessageCount?.() ?? transcriptMessages.length));
        const hasNewMessages = transcriptMessages.length > prePromptMessageCount;
        if (!hasNewMessages) {
            lastSeenLength = prePromptMessageCount;
            lastSourceMessages = transcriptMessages;
            return lastAssembledView ?? providerMessages;
        }
        try {
            if (typeof contextEngine.afterTurn === "function") {
                await contextEngine.afterTurn({
                    sessionId,
                    sessionKey,
                    sessionTarget: params.sessionTarget,
                    sessionFile,
                    messages: transcriptMessages,
                    prePromptMessageCount,
                    tokenBudget,
                    runtimeContext: params.getRuntimeContext?.({
                        messages: transcriptMessages,
                        prePromptMessageCount,
                    }),
                    runtimeSettings: params.runtimeSettings,
                    isHeartbeat: params.isHeartbeat,
                });
            }
            else {
                const newMessages = transcriptMessages.slice(prePromptMessageCount);
                if (newMessages.length > 0) {
                    if (typeof contextEngine.ingestBatch === "function") {
                        await contextEngine.ingestBatch({
                            sessionId,
                            sessionKey,
                            messages: newMessages,
                            isHeartbeat: params.isHeartbeat,
                        });
                    }
                    else {
                        for (const message of newMessages) {
                            await contextEngine.ingest({
                                sessionId,
                                sessionKey,
                                message,
                                isHeartbeat: params.isHeartbeat,
                            });
                            signal?.throwIfAborted();
                        }
                    }
                }
            }
            signal?.throwIfAborted();
            lastSeenLength = transcriptMessages.length;
            params.onAfterTurnCheckpoint?.(lastSeenLength);
            lastSourceMessages = transcriptMessages;
            const assembled = await contextEngine.assemble({
                sessionId,
                sessionKey,
                messages: providerMessages.slice(),
                tokenBudget,
                model: modelId,
                runtimeSettings: params.runtimeSettings,
            });
            signal?.throwIfAborted();
            if (assembled && Array.isArray(assembled.messages)) {
                const repairedMessages = params.repairAssembledMessages?.(assembled.messages) ?? assembled.messages;
                if (repairedMessages !== providerMessages || assembled.messages !== providerMessages) {
                    lastAssembledView = repairedMessages;
                    return repairedMessages;
                }
            }
            lastAssembledView = null;
        }
        catch {
            signal?.throwIfAborted();
            // Best-effort: any engine failure falls through to the raw source
            // messages so the tool loop still makes forward progress.
            lastSeenLength = prePromptMessageCount;
            lastAssembledView = null;
            lastSourceMessages = transcriptMessages;
        }
        return providerMessages;
    });
    return () => {
        mutableAgent.transformContext = originalTransformContext;
    };
}
export function installToolResultContextGuard(params) {
    const maxSingleToolResultChars = resolveToolResultContextMaxChars(params.contextWindowTokens);
    // Agent.transformContext is private in session runtime, so access it via a
    // narrow runtime view to keep callsites type-safe while preserving behavior.
    const mutableAgent = params.agent;
    const originalTransformContext = mutableAgent.transformContext;
    let lastSeenLength = null;
    mutableAgent.transformContext = (async (messages, signal) => {
        const transformed = originalTransformContext
            ? await originalTransformContext.call(mutableAgent, messages, signal)
            : messages;
        const sourceMessages = Array.isArray(transformed) ? transformed : messages;
        const contextMessages = enforceToolResultLimit({
            messages: sourceMessages,
            maxSingleToolResultChars,
        });
        if (params.midTurnPrecheck?.enabled) {
            const prePromptMessageCount = Math.max(0, Math.min(contextMessages.length, lastSeenLength ??
                params.midTurnPrecheck.getPrePromptMessageCount?.() ??
                contextMessages.length));
            lastSeenLength = prePromptMessageCount;
            if (hasNewToolResultAfterFence({
                messages: contextMessages,
                prePromptMessageCount,
            })) {
                // Use the same post-truncation view the runtime will send to the next model call.
                // Recovery re-applies truncation to the persisted session manager, so
                // this precheck is only a routing signal, not the source of truth.
                const precheck = shouldPreemptivelyCompactBeforePrompt({
                    replay: params.midTurnPrecheck.getReplay?.(),
                    messages: contextMessages,
                    systemPrompt: params.midTurnPrecheck.getSystemPrompt?.(),
                    // During a tool loop, the active user prompt is already part of messages.
                    prompt: "",
                    contextTokenBudget: params.midTurnPrecheck.contextTokenBudget,
                    reserveTokens: params.midTurnPrecheck.reserveTokens(),
                    toolResultMaxChars: params.midTurnPrecheck.toolResultMaxChars,
                });
                const request = toMidTurnPrecheckRequest(precheck);
                log.debug(`[context-overflow-midturn-precheck] tool-result-guard check route=${precheck.route} ` +
                    `messages=${contextMessages.length} prePromptMessageCount=${prePromptMessageCount} ` +
                    `estimatedPromptTokens=${precheck.estimatedPromptTokens} ` +
                    `promptBudgetBeforeReserve=${precheck.promptBudgetBeforeReserve} ` +
                    `overflowTokens=${precheck.overflowTokens}`);
                if (request) {
                    params.midTurnPrecheck.onMidTurnPrecheck?.(request);
                    throw new MidTurnPrecheckSignal(request);
                }
            }
            lastSeenLength = contextMessages.length;
        }
        return contextMessages;
    });
    return () => {
        mutableAgent.transformContext = originalTransformContext;
    };
}
