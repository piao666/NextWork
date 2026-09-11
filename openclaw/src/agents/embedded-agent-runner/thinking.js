/**
 * Sanitizes reasoning/thinking blocks for replay and recovery.
 */
import { collectErrorGraphCandidates, formatErrorMessage } from "../../infra/errors.js";
import { createAssistantMessageEventStream } from "../../llm/utils/event-stream.js";
import { isAssistantMessageWithContent, isThinkingBlock } from "../thinking-signatures.js";
import { log } from "./logger.js";
const THINKING_BLOCK_ERROR_PATTERN = /(?:thinking|redacted_thinking).*?(?:cannot be modified|signature|invalid|missing|empty|blank)|(?:signature|invalid|missing|empty|blank).*?(?:thinking|redacted_thinking)/i;
const OMITTED_ASSISTANT_REASONING_TEXT = "[assistant reasoning omitted]";
function isToolCallBlock(block) {
    if (!block || typeof block !== "object") {
        return false;
    }
    const type = block.type;
    return type === "toolCall" || type === "tool_use" || type === "function_call";
}
function hasAssistantToolCall(message) {
    return message.content.some((block) => isToolCallBlock(block));
}
function isToolResultMessage(message) {
    return (Boolean(message) &&
        typeof message === "object" &&
        message.role === "toolResult");
}
function isSignedThinkingBlock(block) {
    if (!isThinkingBlock(block)) {
        return false;
    }
    const record = block;
    return (record.type === "redacted_thinking" ||
        record.signature != null ||
        record.thinkingSignature != null ||
        record.thought_signature != null);
}
function hasMeaningfulText(block) {
    if (!block || typeof block !== "object" || block.type !== "text") {
        return false;
    }
    return typeof block.text === "string"
        ? block.text.trim().length > 0
        : false;
}
function buildOmittedAssistantReasoningContent() {
    // Provider converters drop blank text blocks; keep this neutral text non-empty so the assistant turn survives replay.
    return [{ type: "text", text: OMITTED_ASSISTANT_REASONING_TEXT }];
}
function hasReplayableThinkingSignature(block) {
    if (!isThinkingBlock(block)) {
        return false;
    }
    const record = block;
    const candidates = block.type === "redacted_thinking"
        ? [record.data, record.signature, record.thinkingSignature, record.thought_signature]
        : [record.signature, record.thinkingSignature, record.thought_signature];
    return candidates.some((signature) => {
        return typeof signature === "string" && signature.trim().length > 0;
    });
}
/**
 * Strip thinking blocks with clearly invalid replay signatures.
 *
 * Anthropic and Bedrock reject persisted thinking blocks when the signature is
 * absent, empty, or blank. They are also the authority for opaque signature
 * validity, so this intentionally avoids local length or shape heuristics.
 *
 * By default, the latest assistant turn is exempt: providers reject modified
 * latest thinking blocks, so corrupted latest turns must flow through recovery
 * rather than being rewritten before the request. Callers that append a new
 * user turn before provider replay can disable that exemption because the
 * stored assistant turn is no longer latest in the outbound request.
 */
export function stripInvalidThinkingSignatures(messages, options = {}) {
    const preserveLatestAssistant = options.preserveLatestAssistant ?? true;
    let latestAssistantIndex = -1;
    if (preserveLatestAssistant) {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
            const message = messages.at(i);
            if (message && isAssistantMessageWithContent(message)) {
                latestAssistantIndex = i;
                break;
            }
        }
    }
    let touched = false;
    const out = [];
    for (const [i, message] of messages.entries()) {
        if (!isAssistantMessageWithContent(message)) {
            out.push(message);
            continue;
        }
        if (i === latestAssistantIndex) {
            out.push(message);
            continue;
        }
        const nextContent = [];
        let changed = false;
        for (const block of message.content) {
            if (!isThinkingBlock(block) || hasReplayableThinkingSignature(block)) {
                nextContent.push(block);
                continue;
            }
            changed = true;
            touched = true;
        }
        if (!changed) {
            out.push(message);
            continue;
        }
        out.push({
            ...message,
            content: nextContent.length > 0 ? nextContent : buildOmittedAssistantReasoningContent(),
        });
    }
    return touched ? out : messages;
}
/**
 * Strip `type: "thinking"` and `type: "redacted_thinking"` content blocks from
 * all assistant messages except the latest one.
 *
 * Thinking blocks in the latest assistant turn are preserved verbatim so
 * providers that require replay signatures can continue the conversation.
 *
 * If a non-latest assistant message becomes empty after stripping, it is
 * replaced with a synthetic non-empty text block to preserve turn structure
 * through provider adapters that filter blank text blocks.
 *
 * Returns the original array reference when nothing was changed (callers can
 * use reference equality to skip downstream work).
 */
export function dropThinkingBlocks(messages) {
    let latestAssistantIndex = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        const message = messages.at(i);
        if (message && isAssistantMessageWithContent(message)) {
            latestAssistantIndex = i;
            break;
        }
    }
    let touched = false;
    const out = [];
    for (const [i, msg] of messages.entries()) {
        if (!isAssistantMessageWithContent(msg)) {
            out.push(msg);
            continue;
        }
        if (i === latestAssistantIndex) {
            out.push(msg);
            continue;
        }
        const nextContent = [];
        let changed = false;
        for (const block of msg.content) {
            if (isThinkingBlock(block)) {
                touched = true;
                changed = true;
                continue;
            }
            nextContent.push(block);
        }
        if (!changed) {
            out.push(msg);
            continue;
        }
        const content = nextContent.length > 0 ? nextContent : buildOmittedAssistantReasoningContent();
        out.push({ ...msg, content });
    }
    return touched ? out : messages;
}
function shouldPreserveCurrentToolTurnReasoning(messages, index, latestUserIndex) {
    const message = messages.at(index);
    if (!message ||
        index < latestUserIndex ||
        !isAssistantMessageWithContent(message) ||
        !hasAssistantToolCall(message)) {
        return false;
    }
    for (let i = index - 1; i >= 0; i -= 1) {
        const role = messages.at(i)?.role;
        if (role === "user") {
            break;
        }
        if (role === "assistant") {
            return false;
        }
    }
    for (let i = index + 1; i < messages.length; i += 1) {
        const next = messages.at(i);
        const role = next?.role;
        if (next && isToolResultMessage(next)) {
            return true;
        }
        if (role === "user") {
            return false;
        }
    }
    return false;
}
export function shouldPreserveLatestAssistantThinking(messages) {
    let latestAssistantIndex = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages.at(index);
        if (message && isAssistantMessageWithContent(message)) {
            latestAssistantIndex = index;
            break;
        }
    }
    if (latestAssistantIndex < 0) {
        return false;
    }
    if (latestAssistantIndex === messages.length - 1) {
        return true;
    }
    let latestUserIndex = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages.at(index)?.role === "user") {
            latestUserIndex = index;
            break;
        }
    }
    return shouldPreserveCurrentToolTurnReasoning(messages, latestAssistantIndex, latestUserIndex);
}
export function stripThinkingBlocksFromMessage(message) {
    if (!isAssistantMessageWithContent(message)) {
        return message;
    }
    const nextContent = message.content.filter((block) => !isThinkingBlock(block));
    if (nextContent.length === message.content.length) {
        return message;
    }
    return {
        ...message,
        content: nextContent.length > 0 ? nextContent : buildOmittedAssistantReasoningContent(),
    };
}
function stripAllThinkingBlocks(messages) {
    let touched = false;
    const out = [];
    for (const message of messages) {
        const stripped = stripThinkingBlocksFromMessage(message);
        if (stripped === message) {
            out.push(stripped);
            continue;
        }
        touched = true;
        out.push(stripped);
    }
    return touched ? out : messages;
}
export function dropReasoningFromHistory(messages) {
    let latestUserIndex = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages.at(index)?.role === "user") {
            latestUserIndex = index;
            break;
        }
    }
    let touched = false;
    const out = [];
    for (const [index, message] of messages.entries()) {
        if (!isAssistantMessageWithContent(message)) {
            out.push(message);
            continue;
        }
        if (shouldPreserveCurrentToolTurnReasoning(messages, index, latestUserIndex)) {
            out.push(message);
            continue;
        }
        const nextContent = message.content.filter((block) => !isThinkingBlock(block));
        if (nextContent.length === message.content.length) {
            out.push(message);
            continue;
        }
        touched = true;
        out.push({
            ...message,
            content: nextContent.length > 0 ? nextContent : buildOmittedAssistantReasoningContent(),
        });
    }
    return touched ? out : messages;
}
export function assessLastAssistantMessage(message) {
    if (!isAssistantMessageWithContent(message)) {
        return "valid";
    }
    if (message.content.length === 0) {
        return "incomplete-thinking";
    }
    let hasSignedThinking = false;
    let hasUnsignedThinking = false;
    let hasNonThinkingContent = false;
    let hasEmptyTextBlock = false;
    for (const block of message.content) {
        if (!block || typeof block !== "object") {
            return "incomplete-thinking";
        }
        if (isThinkingBlock(block)) {
            if (isSignedThinkingBlock(block)) {
                hasSignedThinking = true;
            }
            else {
                hasUnsignedThinking = true;
            }
            continue;
        }
        hasNonThinkingContent = true;
        if (block.type === "text" && !hasMeaningfulText(block)) {
            hasEmptyTextBlock = true;
        }
    }
    if (hasUnsignedThinking) {
        return "incomplete-thinking";
    }
    if (hasSignedThinking && !hasNonThinkingContent) {
        return "incomplete-text";
    }
    if (hasSignedThinking && hasEmptyTextBlock) {
        return "incomplete-text";
    }
    return "valid";
}
function shouldRecoverAnthropicThinkingError(error, sessionMeta) {
    // Provider detail survives genericization in different carriers across the
    // Anthropic SDK, failover wrapping, and terminal stream messages.
    const candidates = collectErrorGraphCandidates(error, (current) => [
        current.cause,
        current.error,
        current.rawError,
        current.errorMessage,
        current.errorBody,
        current.message,
    ]);
    for (const candidate of candidates) {
        if (typeof candidate === "string" &&
            shouldRecoverAnthropicThinkingErrorMessage(candidate, sessionMeta)) {
            return true;
        }
    }
    return false;
}
function shouldRecoverAnthropicThinkingErrorMessage(message, sessionMeta) {
    if (!THINKING_BLOCK_ERROR_PATTERN.test(message)) {
        return false;
    }
    if (sessionMeta.recoveredAnthropicThinking) {
        log.warn(`[session-recovery] Anthropic thinking recovery already attempted: sessionId=${sessionMeta.id}`);
        return false;
    }
    return true;
}
function isAssistantMessageErrorEvent(event) {
    return (Boolean(event) && typeof event === "object" && event.type === "error");
}
async function notifyRecoveredAnthropicThinking(sessionMeta, recovery) {
    try {
        await sessionMeta.onRecoveredAnthropicThinking?.(recovery);
    }
    catch (error) {
        log.warn(`[session-recovery] Anthropic thinking transcript repair hook failed: sessionId=${sessionMeta.id} error=${formatErrorMessage(error)}`);
    }
}
function isSuccessfulRecoveryRetryResult(message) {
    if (!message) {
        return false;
    }
    return message.stopReason !== "error" && message.stopReason !== "aborted";
}
function wrapRetryStreamWithRecoveryNotification(retryStream, notify) {
    if (retryStream instanceof Promise) {
        return retryStream.then((resolved) => wrapRetryStreamWithRecoveryNotification(resolved, notify));
    }
    const resultMethod = Reflect.get(retryStream, "result");
    if (typeof resultMethod !== "function") {
        return retryStream;
    }
    const result = resultMethod.bind(retryStream);
    let notified = false;
    Reflect.set(retryStream, "result", async () => {
        const message = await result();
        if (!notified && isSuccessfulRecoveryRetryResult(message)) {
            notified = true;
            await notify();
        }
        return message;
    });
    return retryStream;
}
async function retryStreamWithoutThinking(outer, retry, notify) {
    const retryStream = retry();
    const resolvedRetry = retryStream instanceof Promise ? await retryStream : retryStream;
    for await (const chunk of resolvedRetry) {
        outer.push(chunk);
    }
    const result = await resolvedRetry.result?.();
    if (isSuccessfulRecoveryRetryResult(result)) {
        await notify();
    }
    return result;
}
async function pumpStreamWithRecovery(outer, stream, sessionMeta, retry, notify) {
    let yieldedOutput = false;
    try {
        const resolved = stream instanceof Promise ? await stream : stream;
        for await (const chunk of resolved) {
            if (isAssistantMessageErrorEvent(chunk)) {
                if (shouldRecoverAnthropicThinkingError(chunk.error, sessionMeta)) {
                    if (yieldedOutput) {
                        log.warn(`[session-recovery] Anthropic thinking error occurred after streaming began; skipping retry to avoid duplicate chunks: sessionId=${sessionMeta.id}`);
                    }
                    else {
                        sessionMeta.recoveredAnthropicThinking = true;
                        log.warn(`[session-recovery] Anthropic thinking stream error; retrying once without thinking blocks: sessionId=${sessionMeta.id}`);
                        return retryStreamWithoutThinking(outer, retry, notify);
                    }
                }
            }
            else {
                yieldedOutput = true;
            }
            outer.push(chunk);
        }
        const result = await resolved.result?.();
        return result;
    }
    catch (error) {
        if (!shouldRecoverAnthropicThinkingError(error, sessionMeta)) {
            throw error;
        }
        if (yieldedOutput) {
            log.warn(`[session-recovery] Anthropic thinking error occurred after streaming began; skipping retry to avoid duplicate chunks: sessionId=${sessionMeta.id}`);
            throw error;
        }
        sessionMeta.recoveredAnthropicThinking = true;
        log.warn(`[session-recovery] Anthropic thinking error during stream; retrying once without thinking blocks: sessionId=${sessionMeta.id}`);
        return retryStreamWithoutThinking(outer, retry, notify);
    }
}
function createRecoveryStream(stream, sessionMeta, retry, notify) {
    const outer = createAssistantMessageEventStream();
    const finalResultPromise = pumpStreamWithRecovery(outer, stream, sessionMeta, retry, notify).finally(() => {
        outer.end();
    });
    outer.result = () => finalResultPromise;
    return outer;
}
export function wrapAnthropicStreamWithRecovery(innerStreamFn, sessionMeta) {
    return (model, context, options) => {
        const requestMeta = {
            id: sessionMeta.id,
            onRecoveredAnthropicThinking: sessionMeta.onRecoveredAnthropicThinking,
        };
        const originalMessages = Array.isArray(context.messages)
            ? context.messages
            : [];
        const retry = () => {
            const cleanedMessages = stripAllThinkingBlocks(originalMessages);
            const nextContext = {
                ...context,
                messages: cleanedMessages,
            };
            return innerStreamFn(model, nextContext, options);
        };
        const notify = () => notifyRecoveredAnthropicThinking(requestMeta, {
            originalMessages,
            cleanedMessages: stripAllThinkingBlocks(originalMessages),
        });
        const stream = innerStreamFn(model, context, options);
        if (stream instanceof Promise) {
            return stream.then((resolved) => createRecoveryStream(resolved, requestMeta, retry, notify), (error) => {
                if (!shouldRecoverAnthropicThinkingError(error, requestMeta)) {
                    throw error;
                }
                requestMeta.recoveredAnthropicThinking = true;
                log.warn(`[session-recovery] Anthropic thinking request rejected; retrying once without thinking blocks: sessionId=${requestMeta.id}`);
                return wrapRetryStreamWithRecoveryNotification(retry(), notify);
            });
        }
        return createRecoveryStream(stream, requestMeta, retry, notify);
    };
}
