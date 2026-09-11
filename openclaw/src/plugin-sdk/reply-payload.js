// Reply payload helpers normalize plugin reply targets, text, media, and approval metadata.
import { normalizeLowercaseStringOrEmpty } from "../../packages/normalization-core/src/string-coerce.js";
import { normalizeOutboundReplyPayloadCore as normalizeCoreOutboundReplyPayload } from "../infra/outbound/reply-payload-normalize.js";
import { countOutboundMedia, hasOutboundMedia, hasOutboundText, resolveOutboundMediaUrls, resolveSendableOutboundReplyParts, } from "../infra/outbound/reply-payload-parts.js";
import { createReplyToFanout } from "../infra/outbound/reply-policy.js";
import { hasReplyPayloadContent } from "../interactive/payload.js";
/** @deprecated Inbound contexts use `media`; outbound replies use `ReplyPayload.mediaUrl(s)`. */
export { buildMediaPayload } from "../channels/plugins/media-payload.js";
/** Read bounded Gateway-owned option ordering for one native ask_user question. */
export function resolveAskUserQuestionOptionIndices(payload) {
    const askUser = payload.channelData?.askUser;
    if (!askUser || typeof askUser !== "object" || Array.isArray(askUser)) {
        return undefined;
    }
    // SAFETY: channelData.askUser is an internal record after the object and array checks above.
    const { questionId, optionValues } = askUser;
    if (typeof questionId !== "string" ||
        !questionId ||
        !Array.isArray(optionValues) ||
        optionValues.length < 2 ||
        optionValues.length > 4) {
        return undefined;
    }
    const optionIndices = new Map();
    for (const [optionIndex, optionValue] of optionValues.entries()) {
        if (typeof optionValue !== "string") {
            return undefined;
        }
        const normalizedOptionValue = optionValue.trim().toLowerCase();
        if (!normalizedOptionValue || optionIndices.has(normalizedOptionValue)) {
            return undefined;
        }
        optionIndices.set(normalizedOptionValue, optionIndex);
    }
    return new Map([[questionId, optionIndices]]);
}
/** Match one presented choice to its Gateway-owned option index. */
export function resolveAskUserQuestionOptionIndex(params) {
    return params.questionOptionIndices
        ?.get(params.questionId)
        ?.get(params.optionValue.trim().toLowerCase());
}
export { buildTtsSupplementMediaPayload, FAST_MODE_AUTO_PROGRESS_KIND, getReplyPayloadTtsSupplement, isFastModeAutoProgressPayload, isReplyPayloadNonTerminalToolErrorWarning, isReplyPayloadTtsSupplement, markReplyPayloadAsTtsSupplement, } from "../auto-reply/reply-payload.js";
export { countOutboundMedia, hasOutboundMedia, hasOutboundText, resolveOutboundMediaUrls, resolveSendableOutboundReplyParts, };
const REASONING_PREFIX_RE = /^(?:reasoning:|thinking\.{0,3}(?=\s*(?:>\s*)?_))/u;
function trimLeadingMarkdownQuoteMarkers(text) {
    let candidate = text.trimStart();
    while (candidate.startsWith(">")) {
        candidate = candidate.replace(/^(?:>[ \t]?)+/, "").trimStart();
    }
    return candidate;
}
/** Detect reasoning replies from explicit flags or common reasoning text prefixes. */
export function isReasoningReplyPayload(payload) {
    if (payload.isReasoning === true) {
        return true;
    }
    const text = payload.text;
    if (typeof text !== "string") {
        return false;
    }
    const normalized = normalizeLowercaseStringOrEmpty(text.trimStart());
    if (REASONING_PREFIX_RE.test(normalized)) {
        return true;
    }
    const unquoted = normalizeLowercaseStringOrEmpty(trimLeadingMarkdownQuoteMarkers(text));
    return REASONING_PREFIX_RE.test(unquoted);
}
/** Extract the supported outbound reply fields from loose tool or agent payload objects. */
export function normalizeOutboundReplyPayload(payload) {
    return normalizeCoreOutboundReplyPayload(payload);
}
/** Wrap a deliverer so callers can hand it arbitrary payloads while channels receive normalized data. */
export function createNormalizedOutboundDeliverer(handler) {
    return async (payload) => {
        const normalized = payload && typeof payload === "object"
            ? normalizeOutboundReplyPayload(payload)
            : {};
        await handler(normalized);
    };
}
/** Resolve media URLs from a channel sendPayload context after legacy fallback normalization. */
export function resolvePayloadMediaUrls(payload) {
    return resolveOutboundMediaUrls(payload);
}
/** Check whether an outbound payload includes any sendable text, media, or rich reply content. */
export function hasOutboundReplyContent(payload, options) {
    return hasReplyPayloadContent(payload, { trimText: options?.trimText });
}
/** Preserve caller-provided chunking, but fall back to the full text when chunkers return nothing. */
export function resolveTextChunksWithFallback(text, chunks) {
    if (chunks.length > 0) {
        return [...chunks];
    }
    if (!text) {
        return [];
    }
    return [text];
}
/** Send media-first payloads intact, or chunk text-only payloads through the caller's transport hooks. */
export async function sendPayloadWithChunkedTextAndMedia(params) {
    const payload = params.ctx.payload;
    const text = payload.text ?? "";
    const urls = resolveOutboundMediaUrls(payload);
    if (!text && urls.length === 0) {
        return params.emptyResult;
    }
    const [firstUrl, ...remainingUrls] = urls;
    if (firstUrl !== undefined) {
        // Caption-limited transports get text only on the first media item; the
        // final result still represents the last platform send.
        let lastResult = await params.sendMedia({
            ...params.ctx,
            text,
            mediaUrl: firstUrl,
        });
        await params.onResult?.(lastResult);
        for (const mediaUrl of remainingUrls) {
            lastResult = await params.sendMedia({
                ...params.ctx,
                text: "",
                mediaUrl,
            });
            await params.onResult?.(lastResult);
        }
        return lastResult;
    }
    const limit = params.textChunkLimit;
    const chunkedText = limit && params.chunker ? params.chunker(text, limit) : [text];
    const chunks = resolveTextChunksWithFallback(text, chunkedText);
    const [firstChunk, ...remainingChunks] = chunks;
    if (firstChunk === undefined) {
        return params.emptyResult;
    }
    let lastResult = await params.sendText({ ...params.ctx, text: firstChunk });
    await params.onResult?.(lastResult);
    for (const chunk of remainingChunks) {
        lastResult = await params.sendText({ ...params.ctx, text: chunk });
        await params.onResult?.(lastResult);
    }
    return lastResult;
}
/**
 * Sends non-empty media URLs with caption text on the first actual send.
 * Returns the last send result, or undefined when every URL is empty.
 */
export async function sendPayloadMediaSequence(params) {
    let lastResult;
    let hasSent = false;
    for (let i = 0; i < params.mediaUrls.length; i += 1) {
        const mediaUrl = params.mediaUrls[i];
        if (!mediaUrl) {
            continue;
        }
        const isFirst = !hasSent;
        lastResult = await params.send({
            text: isFirst ? params.text : "",
            mediaUrl,
            index: i,
            isFirst,
        });
        hasSent = true;
        await params.onResult?.(lastResult);
    }
    return lastResult;
}
/** Sends text chunks sequentially and returns the last send result. */
export async function sendPayloadTextChunkSequence(params) {
    let lastResult;
    for (let index = 0; index < params.chunks.length; index += 1) {
        lastResult = await params.send({
            text: params.chunks[index],
            index,
            isFirst: index === 0,
        });
        await params.onResult?.(lastResult);
    }
    return lastResult;
}
/** Sends a media sequence or returns a fallback when no media item is sent. */
export async function sendPayloadMediaSequenceOrFallback(params) {
    let hasSent = false;
    let lastResult = params.fallbackResult;
    await sendPayloadMediaSequence({
        ...params,
        send: async (input) => {
            const result = await params.send(input);
            hasSent = true;
            lastResult = result;
            return result;
        },
    });
    if (hasSent) {
        return lastResult;
    }
    return params.sendNoMedia ? await params.sendNoMedia() : params.fallbackResult;
}
/** Sends media when present, then always runs finalization and returns its result. */
export async function sendPayloadMediaSequenceAndFinalize(params) {
    if (params.mediaUrls.length > 0) {
        await sendPayloadMediaSequence(params);
    }
    return await params.finalize();
}
/** Sends normalized text/media payloads through a channel outbound adapter. */
export async function sendTextMediaPayload(params) {
    const text = params.ctx.payload.text ?? "";
    const urls = resolvePayloadMediaUrls(params.ctx.payload);
    if (!text && urls.length === 0) {
        return { channel: params.channel, messageId: "" };
    }
    // Reply fanout may be single-use for implicit replies, so resolve it exactly
    // once per platform send rather than copying the initial id into every part.
    const nextReplyToId = createReplyToFanout(params.ctx);
    if (urls.length > 0) {
        const audioAsVoice = params.ctx.payload.audioAsVoice ?? params.ctx.audioAsVoice;
        let hasSent = false;
        const lastResult = await sendPayloadMediaSequence({
            text,
            mediaUrls: urls,
            send: async ({ text: textLocal, mediaUrl }) => {
                let childReported = false;
                const result = await params.adapter.sendMedia({
                    ...params.ctx,
                    text: textLocal,
                    mediaUrl,
                    ...(audioAsVoice === undefined ? {} : { audioAsVoice }),
                    replyToId: nextReplyToId(),
                    onDeliveryResult: async (deliveryResult) => {
                        childReported = true;
                        await params.ctx.onDeliveryResult?.(deliveryResult);
                    },
                });
                if (!childReported) {
                    await params.ctx.onDeliveryResult?.(result);
                }
                hasSent = true;
                return result;
            },
        });
        if (hasSent) {
            return lastResult;
        }
    }
    if (!text) {
        return { channel: params.channel, messageId: "" };
    }
    const limit = params.adapter.textChunkLimit;
    const chunkedText = limit && params.adapter.chunker
        ? params.adapter.chunker(text, limit, { formatting: params.ctx.formatting })
        : [text];
    const chunks = resolveTextChunksWithFallback(text, chunkedText);
    let lastResult;
    for (const chunk of chunks) {
        let childReported = false;
        lastResult = await params.adapter.sendText({
            ...params.ctx,
            text: chunk,
            replyToId: nextReplyToId(),
            onDeliveryResult: async (deliveryResult) => {
                childReported = true;
                await params.ctx.onDeliveryResult?.(deliveryResult);
            },
        });
        if (!childReported) {
            await params.ctx.onDeliveryResult?.(lastResult);
        }
    }
    return lastResult;
}
/** Detect numeric-looking target ids for channels that distinguish ids from handles. */
export function isNumericTargetId(raw) {
    const trimmed = raw.trim();
    if (!trimmed) {
        return false;
    }
    return /^\d{3,}$/.test(trimmed);
}
/** Append attachment links to plain text when the channel cannot send media inline. */
export function formatTextWithAttachmentLinks(text, mediaUrls) {
    const trimmedText = text?.trim() ?? "";
    if (!trimmedText && mediaUrls.length === 0) {
        return "";
    }
    const mediaBlock = mediaUrls.length
        ? mediaUrls.map((url) => `Attachment: ${url}`).join("\n")
        : "";
    if (!trimmedText) {
        return mediaBlock;
    }
    if (!mediaBlock) {
        return trimmedText;
    }
    return `${trimmedText}\n\n${mediaBlock}`;
}
/** Send a caption with only the first media item, mirroring caption-limited channel transports. */
export async function sendMediaWithLeadingCaption(params) {
    if (params.mediaUrls.length === 0) {
        return false;
    }
    for (const [index, mediaUrl] of params.mediaUrls.entries()) {
        const isFirst = index === 0;
        const caption = isFirst ? params.caption : undefined;
        try {
            await params.send({ mediaUrl, caption });
        }
        catch (error) {
            if (params.onError) {
                await params.onError({
                    error,
                    mediaUrl,
                    caption,
                    index,
                    isFirst,
                });
                continue;
            }
            throw error;
        }
    }
    return true;
}
/** Deliver media with leading caption when possible, otherwise fall back to chunked text. */
export async function deliverTextOrMediaReply(params) {
    const { mediaUrls } = resolveSendableOutboundReplyParts(params.payload, {
        text: params.text,
    });
    const sentMedia = await sendMediaWithLeadingCaption({
        mediaUrls,
        caption: params.text,
        send: params.sendMedia,
        onError: params.onMediaError,
    });
    if (sentMedia) {
        return "media";
    }
    if (!params.text) {
        return "empty";
    }
    const chunks = resolveTextChunksWithFallback(params.text.trim() ? params.text : "", params.chunkText ? params.chunkText(params.text) : [params.text]);
    let sentText = false;
    for (const chunk of chunks) {
        if (!chunk) {
            continue;
        }
        await params.sendText(chunk);
        sentText = true;
    }
    return sentText ? "text" : "empty";
}
/** Send text with attachment links appended for channels without native media upload. */
export async function deliverFormattedTextWithAttachments(params) {
    const text = formatTextWithAttachmentLinks(params.payload.text, resolveOutboundMediaUrls(params.payload));
    if (!text) {
        return false;
    }
    await params.send({
        text,
        replyToId: params.payload.replyToId,
    });
    return true;
}
