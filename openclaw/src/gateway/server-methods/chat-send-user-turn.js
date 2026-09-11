import path from "node:path";
import { prepareSessionParticipantInput } from "../../sessions/session-participant-input.js";
import { INTERNAL_MESSAGE_CHANNEL, isOperatorUiClient } from "../../utils/message-channel.js";
import { INLINE_IMAGE_DURABLE_OMISSION_MARKER, persistInboundImagesForTranscript, } from "../chat-attachments.js";
import { resolveCreatorSandbox } from "../operator-role-policy.js";
import { resolveGatewayInputParticipant } from "../session-input-participant.js";
import { isAcpBridgeClient } from "./chat-origin-routing.js";
import { normalizeOptionalChatText } from "./chat-text-normalization.js";
import { resolveOperatorSessionCreation } from "./session-creation-provenance.js";
async function persistChatSendImages(params) {
    if ((params.images.length === 0 && params.offloadedRefs.length === 0) ||
        isAcpBridgeClient(params.client)) {
        return { entries: [], omission: "none" };
    }
    return await persistInboundImagesForTranscript({
        images: params.images,
        offloadedRefs: params.offloadedRefs,
        log: params.logGateway,
        logContext: "chat.send",
    });
}
function resolveChatSendManagedMedia(entries) {
    return entries.map((entry) => ({
        path: entry.path,
        contentType: entry.fact.contentType ?? "application/octet-stream",
    }));
}
export function applyChatSendManagedMedia(ctx, media) {
    if ((!ctx.media || ctx.media.length === 0) && media.length > 0) {
        ctx.media = media;
    }
}
function buildChatSendPromptMedia(attachments) {
    if (!attachments.imageOrder.includes("offloaded")) {
        return undefined;
    }
    const media = attachments.offloadedRefs
        .filter((ref) => ref.mimeType.startsWith("image/"))
        .map((ref) => ({ path: ref.path, url: ref.mediaRef, contentType: ref.mimeType }));
    return media.length > 0 ? media : undefined;
}
function buildChatSendMessageContext(params) {
    const commandBody = params.parsedMessage;
    const commandSource = !params.suppressCommandInterpretation && params.parsedMessage.trim().startsWith("/")
        ? "text"
        : undefined;
    const messageForAgent = params.systemProvenanceReceipt
        ? [params.systemProvenanceReceipt, params.parsedMessage].filter(Boolean).join("\n\n")
        : params.parsedMessage;
    const queuedFollowupOwnerDeviceId = normalizeOptionalChatText(params.client?.connect?.device?.id);
    const queuedFollowupOwnerConnId = normalizeOptionalChatText(params.client?.connId);
    const queuedFollowupOwnerKey = queuedFollowupOwnerDeviceId
        ? `device:${queuedFollowupOwnerDeviceId}`
        : queuedFollowupOwnerConnId
            ? `connection:${queuedFollowupOwnerConnId}`
            : undefined;
    const { originatingChannel, originatingTo, accountId, messageThreadId, explicitDeliverRoute } = params.originatingRoute;
    const creation = resolveOperatorSessionCreation(params.client);
    const sandbox = params.cfg ? resolveCreatorSandbox(params.cfg, creation) : undefined;
    // Current and historical turns must reach the single LLM timestamp boundary
    // with identical bare text. Stamping this live turn would bust the prompt cache.
    const ctx = {
        Body: messageForAgent,
        BodyForAgent: messageForAgent,
        BodyForCommands: commandBody,
        RawBody: params.parsedMessage,
        CommandBody: commandBody,
        InputProvenance: params.systemInputProvenance,
        SessionKey: params.sessionKey,
        AgentId: params.agentId,
        Provider: INTERNAL_MESSAGE_CHANNEL,
        Surface: INTERNAL_MESSAGE_CHANNEL,
        OriginatingChannel: originatingChannel,
        OriginatingTo: originatingTo,
        ExplicitDeliverRoute: explicitDeliverRoute,
        AccountId: accountId,
        MessageThreadId: messageThreadId,
        ChatType: "direct",
        ...(commandSource ? { CommandSource: commandSource } : {}),
        CommandAuthorized: !params.suppressCommandInterpretation,
        CommandTurn: commandSource
            ? {
                kind: "text-slash",
                source: commandSource,
                authorized: true,
                body: commandBody,
            }
            : {
                kind: "normal",
                source: "message",
                authorized: false,
                body: commandBody,
            },
        ...(params.suppressCommandInterpretation ? { CommandInterpretationSuppressed: true } : {}),
        MessageSid: params.clientRunId,
        SessionCreation: { ...creation, ...(sandbox ? { sandbox } : {}) },
        ApprovalReviewerDeviceId: queuedFollowupOwnerDeviceId,
        ...(!isOperatorUiClient(params.clientInfo)
            ? {
                SenderId: params.clientInfo?.id,
                SenderName: params.clientInfo?.displayName,
                SenderUsername: params.clientInfo?.displayName,
            }
            : {}),
        GatewayClientScopes: params.client?.connect?.scopes ?? [],
        GatewayClientCaps: params.client?.connect?.caps ?? [],
        GatewayRunToolBindings: params.toolBindings,
    };
    if (params.mediaPathOffloadPaths.length > 0) {
        // Pre-staged offloads must use structured facts and marker text so the
        // dispatch path renders their prompt note without staging them a second time.
        ctx.media = params.mediaPathOffloadPaths.map((pathValue, index) => ({
            path: pathValue,
            contentType: params.mediaPathOffloadTypes[index],
            workspaceDir: params.mediaPathOffloadWorkspaceDir ?? path.dirname(pathValue),
        }));
    }
    return {
        accountId,
        ctx,
        isInternalTextSlashCommandTurn: commandSource === "text",
        queuedFollowupOwnerKey,
    };
}
/** Assemble transcript media and the portable inbound context after chat.send ACK. */
export function prepareChatSendUserTurn(params) {
    const { request, session, admission, attachments, client, logGateway, userTurn } = params;
    const persistedMediaForTranscriptPromise = persistChatSendImages({
        images: attachments.parsedImages,
        offloadedRefs: attachments.offloadedRefs,
        client,
        logGateway,
    });
    userTurn.setInputPromise(persistedMediaForTranscriptPromise.then((result) => {
        const media = result.entries.map((entry) => entry.fact);
        const slots = result.entries.flatMap((entry, factIndex) => entry.imageKind ? [{ kind: entry.imageKind, factIndex }] : []);
        return {
            ...userTurn.baseInput,
            ...(result.omission === "inline-image-save-failed"
                ? {
                    text: [userTurn.baseInput.text, INLINE_IMAGE_DURABLE_OMISSION_MARKER]
                        .filter(Boolean)
                        .join("\n"),
                }
                : {}),
            ...(media.length > 0 ? { media } : {}),
            ...(slots.length > 0 ? { mediaImageLayout: { slots } } : {}),
        };
    }));
    const pluginBoundMediaPromise = attachments.explicitOriginTargetsPlugin && attachments.parsedImages.length > 0
        ? persistedMediaForTranscriptPromise.then((result) => resolveChatSendManagedMedia(result.entries))
        : Promise.resolve([]);
    void pluginBoundMediaPromise.catch(() => undefined);
    const messageContext = buildChatSendMessageContext({
        agentId: session.agentId,
        cfg: session.cfg,
        client,
        clientInfo: request.clientInfo,
        clientRunId: session.clientRunId,
        mediaPathOffloadPaths: attachments.mediaPathOffloadPaths,
        mediaPathOffloadTypes: attachments.mediaPathOffloadTypes,
        mediaPathOffloadWorkspaceDir: attachments.mediaPathOffloadWorkspaceDir,
        originatingRoute: admission.originatingRoute,
        parsedMessage: attachments.parsedMessage,
        sessionKey: session.sessionKey,
        suppressCommandInterpretation: request.suppressCommandInterpretation,
        systemInputProvenance: request.systemInputProvenance,
        systemProvenanceReceipt: request.systemProvenanceReceipt,
        toolBindings: request.toolBindings,
    });
    const mediaPathOffloadsIncludeImages = attachments.mediaPathOffloadTypes.some((type) => type.startsWith("image/"));
    const participant = resolveGatewayInputParticipant(client, request.systemInputProvenance);
    if (participant) {
        prepareSessionParticipantInput(messageContext.ctx, participant, userTurn.baseInput.timestamp);
    }
    return {
        ...messageContext,
        pluginBoundMediaPromise,
        replyOptionImages: mediaPathOffloadsIncludeImages
            ? undefined
            : attachments.parsedImages.length > 0
                ? attachments.parsedImages
                : undefined,
        replyOptionMedia: buildChatSendPromptMedia(attachments),
    };
}
