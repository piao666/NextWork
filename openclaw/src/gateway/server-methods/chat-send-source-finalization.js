import { getReplyPayloadMetadata, isReplyPayloadStatusNotice, } from "../../auto-reply/reply-payload.js";
import { appendLocalMediaParentRoots, getAgentScopedMediaLocalRoots, } from "../../media/local-roots.js";
import { attachManagedOutgoingMediaToMessage } from "../managed-image-attachments.js";
import { loadSessionEntry } from "../session-utils.js";
import { formatForLog } from "../ws-log.js";
import { buildAssistantDisplayContentFromReplyPayloads, extractAssistantDisplayTextFromContent, hasAssistantDisplayMediaContent, hasManagedOutgoingAssistantContent, hasVisibleAssistantFinalMessage, replaceAssistantContentTextBlocks, stripManagedOutgoingAssistantContentBlocks, } from "./chat-assistant-content.js";
import { broadcastChatFinal, isSourceReplyTranscriptMirrorPayload } from "./chat-broadcast.js";
import { normalizeWebchatReplyMediaPathsForDisplay } from "./chat-reply-media.js";
import { buildTranscriptReplyText } from "./chat-send-reply-dispatch.js";
import { assistantTranscriptScope, publishAssistantTranscriptRewrite, rewriteSourceReplyTranscriptMirrors, } from "./chat-transcript-persistence.js";
import { buildWebchatAssistantMessageFromReplyPayloads } from "./chat-webchat-media.js";
function selectChatSendAgentReplyPayloads(params) {
    return params.deliveredReplies
        .filter((entry) => {
        const { payload } = entry;
        if (isSourceReplyTranscriptMirrorPayload(payload)) {
            return entry.kind === "final" && payload.isError !== true;
        }
        return (!params.hasReturnedAgentErrorPayloads &&
            (entry.kind === "block" || entry.kind === "final") &&
            isReplyPayloadStatusNotice(payload));
    })
        .map((entry) => entry.payload);
}
export function createChatSendLateReplyFinalizer(params) {
    return async ({ runId, payloads }) => await finalizeChatSendAgentReplyPayloads({
        ...params,
        emitFirstAssistantServerTiming: () => { },
        payloads,
        session: { ...params.session, clientRunId: runId },
    });
}
async function finalizeChatSendAgentReplyPayloads(params) {
    const { accountId, context, emitFirstAssistantServerTiming, session } = params;
    const { agentId, backingSessionId, cfg, clientRunId, sessionKey, sessionLoadOptions } = session;
    const agentRunReplyPayloads = [...params.payloads];
    if (agentRunReplyPayloads.length === 0) {
        return { kind: "dropped", reason: "no-visible-content" };
    }
    const hasSourceReplyTranscriptMirror = agentRunReplyPayloads.some(isSourceReplyTranscriptMirrorPayload);
    const finalPayloads = await normalizeWebchatReplyMediaPathsForDisplay({
        cfg,
        sessionKey,
        agentId,
        accountId,
        payloads: agentRunReplyPayloads,
    });
    const { storePath: latestStorePath, entry: latestEntry } = loadSessionEntry(sessionKey, sessionLoadOptions);
    const sessionId = latestEntry?.sessionId ?? backingSessionId ?? clientRunId;
    const mediaLocalRoots = appendLocalMediaParentRoots(getAgentScopedMediaLocalRoots(cfg, agentId), latestStorePath ? [latestStorePath] : undefined);
    const buildReplyAssistantContent = async (payloads) => await buildAssistantDisplayContentFromReplyPayloads({
        sessionKey,
        agentId,
        payloads,
        managedMediaLocalRoots: mediaLocalRoots,
        includeSensitiveMedia: false,
        onManagedMediaPrepareError: (message) => {
            context.logGateway.warn(`webchat media embedding skipped attachment: ${message}`);
        },
    });
    const buildReplyMediaMessage = async (payloads) => await buildWebchatAssistantMessageFromReplyPayloads(payloads, {
        localRoots: mediaLocalRoots,
        onLocalAudioAccessDenied: (err) => {
            context.logGateway.warn(`webchat audio embedding denied local path: ${formatForLog(err)}`);
        },
    });
    const combinedAssistantContent = agentRunReplyPayloads.length === 1
        ? await buildReplyAssistantContent(finalPayloads)
        : undefined;
    const combinedMediaMessage = agentRunReplyPayloads.length === 1 ? await buildReplyMediaMessage(finalPayloads) : undefined;
    const sourceReplyContentStates = [];
    const sourceReplyBroadcastContent = [];
    for (const [replyIndex] of agentRunReplyPayloads.entries()) {
        const finalPayload = finalPayloads[replyIndex];
        if (!finalPayload) {
            continue;
        }
        const replyAssistantContent = agentRunReplyPayloads.length === 1
            ? combinedAssistantContent
            : await buildReplyAssistantContent([finalPayload]);
        const replyMediaMessage = agentRunReplyPayloads.length === 1
            ? combinedMediaMessage
            : await buildReplyMediaMessage([finalPayload]);
        const replyBroadcastContent = hasAssistantDisplayMediaContent(replyAssistantContent)
            ? replyAssistantContent
            : hasAssistantDisplayMediaContent(replyMediaMessage?.content)
                ? replyMediaMessage?.content
                : replyAssistantContent;
        const persistedContent = replaceAssistantContentTextBlocks(replyAssistantContent, replyMediaMessage ?? null);
        const state = {
            broadcastContent: replyBroadcastContent ? [...replyBroadcastContent] : [],
            persistedContent: persistedContent ? [...persistedContent] : [],
            hasManagedOutgoingContent: hasManagedOutgoingAssistantContent(persistedContent),
            backedManagedOutgoingContent: false,
        };
        sourceReplyContentStates[replyIndex] = state;
        if (state.broadcastContent.length > 0) {
            sourceReplyBroadcastContent.push(...state.broadcastContent);
        }
    }
    const displayReply = extractAssistantDisplayTextFromContent(sourceReplyBroadcastContent) ??
        buildTranscriptReplyText(finalPayloads);
    if (!sourceReplyBroadcastContent.length && !displayReply) {
        return { kind: "dropped", reason: "no-visible-content" };
    }
    const sourceReplyPersistenceRequests = [];
    for (const [replyIndex, sourceReplyPayload] of agentRunReplyPayloads.entries()) {
        const state = sourceReplyContentStates[replyIndex];
        if (!state || !hasAssistantDisplayMediaContent(state.persistedContent)) {
            continue;
        }
        const mirrorMetadata = getReplyPayloadMetadata(sourceReplyPayload)?.sourceReplyTranscriptMirror;
        const mirrorIdempotencyKey = mirrorMetadata?.idempotencyKey;
        if (typeof mirrorIdempotencyKey !== "string" || mirrorIdempotencyKey.trim().length === 0) {
            continue;
        }
        if (!state.hasManagedOutgoingContent) {
            state.backedManagedOutgoingContent = true;
        }
        sourceReplyPersistenceRequests.push({
            idempotencyKey: mirrorIdempotencyKey,
            metadata: mirrorMetadata,
            state,
        });
    }
    const sourceReplyMirrorCandidates = [];
    for (const [replyIndex, sourceReplyPayload] of agentRunReplyPayloads.entries()) {
        if (!sourceReplyContentStates[replyIndex]) {
            continue;
        }
        const mirrorMetadata = getReplyPayloadMetadata(sourceReplyPayload)?.sourceReplyTranscriptMirror;
        const mirrorIdempotencyKey = mirrorMetadata?.idempotencyKey;
        if (typeof mirrorIdempotencyKey !== "string" ||
            mirrorIdempotencyKey.trim().length === 0 ||
            !mirrorMetadata) {
            continue;
        }
        sourceReplyMirrorCandidates.push({
            idempotencyKey: mirrorIdempotencyKey,
            metadata: mirrorMetadata,
        });
    }
    const attachSourceReplyManagedImages = async (attachParams) => {
        if (!attachParams.request.state.hasManagedOutgoingContent) {
            attachParams.request.state.backedManagedOutgoingContent = true;
            return;
        }
        if (!attachParams.messageId) {
            return;
        }
        attachManagedOutgoingMediaToMessage({
            messageId: attachParams.messageId,
            blocks: attachParams.request.state.persistedContent,
        });
        attachParams.request.state.backedManagedOutgoingContent = true;
    };
    const sourceReplyScope = assistantTranscriptScope({
        sessionId,
        sessionKey,
        storePath: latestStorePath,
        agentId,
    });
    if (sourceReplyScope && sourceReplyPersistenceRequests.length > 0) {
        const rewritten = await rewriteSourceReplyTranscriptMirrors({
            candidates: sourceReplyMirrorCandidates,
            requests: sourceReplyPersistenceRequests,
            scope: sourceReplyScope,
        });
        if (rewritten.length > 0) {
            await publishAssistantTranscriptRewrite({
                scope: sourceReplyScope,
                rewritten,
            });
            for (const target of rewritten) {
                await attachSourceReplyManagedImages({
                    messageId: target.messageId,
                    request: target.request,
                });
            }
        }
    }
    const sourceReplyContent = sourceReplyContentStates
        .flatMap((state) => {
        if (state.hasManagedOutgoingContent && !state.backedManagedOutgoingContent) {
            const stripped = stripManagedOutgoingAssistantContentBlocks(state.broadcastContent);
            return stripped?.length
                ? stripped
                : [{ type: "text", text: "Media reply could not be displayed." }];
        }
        return state.broadcastContent;
    })
        .filter((block) => Boolean(block));
    const sourceReplyTextFromContent = extractAssistantDisplayTextFromContent(sourceReplyContent);
    const sourceReplyText = sourceReplyTextFromContent ?? (sourceReplyContent.length === 0 ? displayReply : undefined);
    const message = {
        role: "assistant",
        ...(sourceReplyContent.length
            ? { content: sourceReplyContent }
            : sourceReplyText
                ? { content: [{ type: "text", text: sourceReplyText }] }
                : {}),
        ...(sourceReplyText ? { text: sourceReplyText } : {}),
        timestamp: Date.now(),
        stopReason: "stop",
        usage: { input: 0, output: 0, totalTokens: 0 },
    };
    // Failed turns retain source media/transcript finalization; chat.error carries no message.
    if (!params.suppressFinal) {
        if (hasVisibleAssistantFinalMessage(message)) {
            emitFirstAssistantServerTiming();
        }
        broadcastChatFinal({
            context,
            runId: clientRunId,
            sessionKey,
            agentId,
            message,
        });
    }
    return { kind: "delivered", hasSourceReplyTranscriptMirror };
}
/** Persist and broadcast agent-run source/status replies that bypass the normal model turn. */
export async function finalizeChatSendSourceReplies(params) {
    const result = await finalizeChatSendAgentReplyPayloads({
        accountId: params.accountId,
        context: params.context,
        emitFirstAssistantServerTiming: params.emitFirstAssistantServerTiming,
        payloads: selectChatSendAgentReplyPayloads(params),
        session: params.session,
        suppressFinal: params.suppressFinal,
    });
    return result.kind === "delivered" && result.hasSourceReplyTranscriptMirror;
}
