/**
 * Projects provider assistant messages into ordered visible stream state.
 */
import { asOptionalRecord as asRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveSendableOutboundReplyParts } from "openclaw/plugin-sdk/reply-payload";
import { parseReplyDirectives, } from "../auto-reply/reply/reply-directives.js";
import { splitTrailingDirective } from "../auto-reply/reply/streaming-directives.js";
import { parseAssistantTextSignature, } from "../shared/chat-message-content.js";
import { normalizeTextForComparison } from "./embedded-agent-helpers.js";
import { runBestEffortCallback } from "./embedded-agent-subscribe.callback.js";
import { hasReplyDirectiveMetadata } from "./embedded-agent-subscribe.handlers.messages.replies.js";
import { extractAssistantCommentaryText } from "./embedded-agent-utils.js";
export function isSubscribeTranscriptOnlyOpenClawAssistantMessage(message) {
    if (!message || message.role !== "assistant") {
        return false;
    }
    const provider = normalizeOptionalString(message.provider) ?? "";
    const model = normalizeOptionalString(message.model) ?? "";
    return provider === "openclaw" && (model === "delivery-mirror" || model === "gateway-injected");
}
const RESPONSES_API_IDS = new Set([
    "openai-responses",
    "openai-chatgpt-responses",
    "azure-openai-responses",
    "openclaw-openai-responses-transport",
    "openclaw-openai-chatgpt-responses-transport",
    "openclaw-azure-openai-responses-transport",
]);
export function isResponsesApiAssistantMessage(message) {
    if (!message || message.role !== "assistant") {
        return false;
    }
    const api = normalizeOptionalString(message.api) ?? "";
    return RESPONSES_API_IDS.has(api);
}
export function isAnthropicAssistantMessage(message) {
    if (!message || message.role !== "assistant") {
        return false;
    }
    const api = normalizeOptionalString(message.api) ?? "";
    return api === "anthropic-messages";
}
export function isOpenAiCompletionsAssistantMessage(message) {
    if (!message || message.role !== "assistant") {
        return false;
    }
    const api = normalizeOptionalString(message.api) ?? "";
    return api === "openai-completions" || api === "openclaw-openai-completions-transport";
}
export function extractStandaloneMessageToolText(text, params = {}) {
    try {
        if (!params.allowCurrentSourceReply && !params.allowRoutedReply) {
            return undefined;
        }
        const trimmed = text.trim();
        if (!trimmed.startsWith("{")) {
            return undefined;
        }
        const record = asRecord(JSON.parse(trimmed));
        const args = asRecord(record?.arguments);
        const hasRoute = Boolean(normalizeOptionalString(args?.target) ||
            normalizeOptionalString(args?.to) ||
            normalizeOptionalString(args?.channel) ||
            normalizeOptionalString(args?.accountId) ||
            Array.isArray(args?.targets));
        if (normalizeOptionalString(record?.name) !== "message" ||
            normalizeOptionalString(args?.action) !== "send" ||
            (hasRoute ? !params.allowRoutedReply : !params.allowCurrentSourceReply)) {
            return undefined;
        }
        return normalizeOptionalString(args?.message);
    }
    catch {
        return undefined;
    }
}
export function resolveAssistantStreamItemId(params) {
    const content = params.message?.content;
    if (!Array.isArray(content)) {
        return undefined;
    }
    const contentIndex = typeof params.contentIndex === "number" &&
        Number.isInteger(params.contentIndex) &&
        params.contentIndex >= 0
        ? params.contentIndex
        : undefined;
    const indexedBlock = contentIndex !== undefined ? content[contentIndex] : undefined;
    const indexedRecord = indexedBlock && typeof indexedBlock === "object"
        ? indexedBlock
        : undefined;
    const hasIndexedTextBlock = indexedRecord?.type === "text";
    const candidateStart = hasIndexedTextBlock && contentIndex !== undefined ? contentIndex : content.length - 1;
    const candidateEnd = hasIndexedTextBlock ? candidateStart : 0;
    for (let index = candidateStart; index >= candidateEnd; index -= 1) {
        const block = content[index];
        if (!block || typeof block !== "object") {
            continue;
        }
        const record = block;
        if (record.type !== "text") {
            continue;
        }
        const signature = parseAssistantTextSignature(record);
        if (signature?.id) {
            return signature.id;
        }
    }
    return undefined;
}
export function resolveAssistantStreamContentIndex(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}
export function scopeAssistantMessageToStreamBlock(message, contentIndex, itemId) {
    if (!Array.isArray(message.content)) {
        return message;
    }
    const indexedBlock = contentIndex === undefined ? undefined : message.content[contentIndex];
    let block = indexedBlock && typeof indexedBlock === "object" && indexedBlock.type === "text"
        ? indexedBlock
        : undefined;
    if (!block && itemId) {
        for (let index = message.content.length - 1; index >= 0; index -= 1) {
            const candidate = message.content[index];
            if (candidate &&
                typeof candidate === "object" &&
                candidate.type === "text" &&
                parseAssistantTextSignature(candidate)?.id === itemId) {
                block = candidate;
                break;
            }
        }
    }
    if (!block) {
        return message;
    }
    // Provider partials are cumulative across content blocks. Once a content
    // index becomes a logical reply boundary, downstream snapshots must be
    // cumulative only within that block or earlier text is replayed.
    return { ...message, content: [block] };
}
export function emitAssistantCommentaryStreamData(ctx, message) {
    const isResponsesCommentary = isResponsesApiAssistantMessage(message);
    const { lastAssistantStreamContentIndex: index, lastAssistantStreamItemId: itemId } = ctx.state;
    // Non-text updates carry prior Responses items too; publish only the active item.
    const commentaryMessage = isResponsesCommentary
        ? scopeAssistantMessageToStreamBlock(message, index, itemId)
        : message;
    const text = extractAssistantCommentaryText(commentaryMessage);
    if (text && (!isResponsesCommentary || ctx.state.deltaBuffer !== text)) {
        ctx.emitAssistantStreamData(buildAssistantStreamData({
            text,
            replace: true,
            phase: "commentary",
            itemId: isResponsesCommentary ? itemId : undefined,
        }));
    }
}
export function emitReasoningEnd(ctx) {
    if (!ctx.state.reasoningStreamOpen) {
        return;
    }
    ctx.state.reasoningStreamOpen = false;
    runBestEffortCallback({
        label: "reasoning end",
        log: ctx.log,
        callback: () => ctx.params.onReasoningEnd?.(),
    });
}
export function emitAssistantMessageStart(ctx) {
    runBestEffortCallback({
        label: "assistant message start",
        log: ctx.log,
        callback: () => ctx.params.onAssistantMessageStart?.(),
    });
}
export function openReasoningStream(ctx) {
    ctx.state.reasoningStreamOpen = true;
}
export function shouldSuppressDeterministicApprovalOutput(state) {
    return state.deterministicApprovalPromptPending || state.deterministicApprovalPromptSent;
}
export function hasMessageToolOnlySourceDelivery(ctx) {
    return (ctx.params.sourceReplyDeliveryMode === "message_tool_only" &&
        (ctx.state.messageToolOnlySourceReplyDelivered ||
            ctx.params.hasDeliveredMessageToolOnlySourceReply?.() === true ||
            (ctx.state.messagingToolSourceReplyPayloads?.length ?? 0) > 0));
}
export function resolveCurrentSourceMessagingToolPartial(state, params) {
    const held = state.currentSourceMessagingToolHeldPartial;
    const text = held && params.evtType === "text_delta" && !params.text.startsWith(held)
        ? `${held}${params.visibleDelta || params.text}`
        : params.text;
    const normalized = state.currentSourceMessagingToolSentTextsNormalized.length
        ? normalizeTextForComparison(text)
        : "";
    if (!normalized) {
        state.currentSourceMessagingToolHeldPartial = undefined;
        return { hold: false, text };
    }
    // A confirmed current-source tool send already made this prefix visible.
    // Hold it until the assistant either repeats the sent text or diverges with new content.
    const hold = state.currentSourceMessagingToolSentTextsNormalized.some((sentText) => sentText === normalized || sentText.startsWith(normalized));
    state.currentSourceMessagingToolHeldPartial = hold ? text : undefined;
    return { hold, text };
}
export function appendBlockReplyChunk(ctx, chunk) {
    if (ctx.blockChunker) {
        ctx.blockChunker.append(chunk);
        return;
    }
    ctx.state.blockBuffer += chunk;
}
export function replaceBlockReplyBuffer(ctx, text) {
    if (ctx.blockChunker) {
        ctx.blockChunker.reset();
        ctx.blockChunker.append(text);
        return;
    }
    ctx.state.blockBuffer = text;
}
export function resolveAssistantTextChunk(params) {
    const { evtType, delta, content, accumulatedText } = params;
    if (evtType === "text_delta") {
        return delta;
    }
    if (delta) {
        return delta;
    }
    if (!content) {
        return "";
    }
    // KNOWN: Some providers resend full content on `text_end`.
    // We only append a suffix (or nothing) to keep output monotonic.
    if (content.startsWith(accumulatedText)) {
        return content.slice(accumulatedText.length);
    }
    if (accumulatedText.startsWith(content)) {
        return "";
    }
    if (!accumulatedText.includes(content)) {
        return content;
    }
    return "";
}
export function resolveStreamVisibleText(params) {
    if (params.finalText !== undefined) {
        const rawText = params.finalText;
        return { rawText, visibleText: rawText.trim() };
    }
    const rawText = `${params.previousRawText}${params.visibleDelta}`;
    return { rawText, visibleText: rawText.trim() };
}
export function resolveTextAppendDelta(previousText, nextText) {
    if (!nextText) {
        return "";
    }
    if (!previousText) {
        return nextText;
    }
    if (nextText.startsWith(previousText)) {
        return nextText.slice(previousText.length);
    }
    if (previousText.startsWith(nextText)) {
        return "";
    }
    return nextText;
}
export function copyPartialBlockState(target, source) {
    const copyFenceState = (fence) => fence
        ? {
            atLineStart: fence.atLineStart,
            ...(fence.open ? { open: { ...fence.open } } : {}),
        }
        : undefined;
    target.thinking = source.thinking;
    target.final = source.final;
    target.inlineCode = { ...source.inlineCode };
    target.fence = copyFenceState(source.fence);
    target.reasoningInlineCode = source.reasoningInlineCode
        ? { ...source.reasoningInlineCode }
        : undefined;
    target.reasoningFence = copyFenceState(source.reasoningFence);
    target.reasoningPendingFenceFragment = source.reasoningPendingFenceFragment;
    target.finalInlineCode = source.finalInlineCode ? { ...source.finalInlineCode } : undefined;
    target.finalFence = copyFenceState(source.finalFence);
    target.pendingFenceFragment = source.pendingFenceFragment;
    target.pendingTagFragment = source.pendingTagFragment;
}
function containsCompleteMediaDirectiveLine(text) {
    return /(?:^|\n)\s*MEDIA:\s*\S[^\n]*(?:\n|$)/i.test(text);
}
function resolveIncrementalStreamingReplyText(params) {
    if (params.evtType === "text_end" ||
        !params.parsedStreamDirectives ||
        params.parsedStreamDirectives.isSilent ||
        hasReplyDirectiveMetadata(params.parsedStreamDirectives) ||
        containsCompleteMediaDirectiveLine(params.visibleDelta) ||
        params.parsedStreamDirectives.text !== params.visibleDelta) {
        return undefined;
    }
    if (!params.shouldUsePhaseAwareBlockReply &&
        params.previousCleaned === params.previousRawText.trim()) {
        return params.next;
    }
    const cleanedCandidate = `${params.previousCleaned}${params.parsedStreamDirectives.text}`.trim();
    return cleanedCandidate === params.next ? cleanedCandidate : undefined;
}
export function resolveStreamingReplyText(params) {
    if (!params.parsedStreamDirectives && params.evtType === "text_delta") {
        return params.previousCleaned;
    }
    return (resolveIncrementalStreamingReplyText(params) ??
        parseReplyDirectives(params.evtType === "text_end" ? params.next : splitTrailingDirective(params.next).text).text);
}
export function buildAssistantStreamData(params) {
    const mediaUrls = resolveSendableOutboundReplyParts(params).mediaUrls;
    return {
        text: params.text ?? "",
        delta: params.delta ?? "",
        replace: params.replace ? true : undefined,
        mediaUrls: mediaUrls.length ? mediaUrls : undefined,
        managedMediaUrls: params.managedMediaUrls?.length ? params.managedMediaUrls : undefined,
        phase: params.phase,
        itemId: params.itemId,
    };
}
