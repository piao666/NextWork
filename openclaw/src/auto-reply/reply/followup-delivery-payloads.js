import { hasOutboundReplyContent } from "openclaw/plugin-sdk/reply-payload";
import { stripHeartbeatToken } from "../heartbeat.js";
import { copyReplyPayloadMetadata, setReplyPayloadMetadata } from "../reply-payload.js";
import { resolveOriginMessageProvider } from "./origin-routing.js";
import { applyReplyTagsToPayload, isRenderablePayload } from "./reply-payloads-base.js";
import { filterMessagingToolReplyPayload } from "./reply-payloads.js";
import { createReplyDeliveryContext, createReplyToModeFilterForChannel, resolveReplyToMode, } from "./reply-threading.js";
/** Strips empty/heartbeat payloads, applies threading, and dedupes message-tool sends. */
export function resolveFollowupDeliveryPayloads(params) {
    const replyMessageProvider = resolveOriginMessageProvider({
        originatingChannel: params.originatingChannel,
        provider: params.messageProvider,
    });
    const replyToChannel = replyMessageProvider;
    const replyToMode = params.originatingReplyToMode ??
        resolveReplyToMode(params.cfg, replyToChannel, params.originatingAccountId, params.originatingChatType);
    const accountId = params.originatingAccountId;
    const replyDelivery = createReplyDeliveryContext(replyToMode, params.originatingChatType);
    const replyDeliverySource = replyMessageProvider
        ? {
            channel: replyMessageProvider,
            ...(accountId ? { accountId } : {}),
        }
        : undefined;
    const deliverablePayloads = params.payloads.filter((payload) => !(payload.isReasoning === true && params.reasoningPayloadsEnabled !== true) &&
        !(payload.isCommentary === true && params.commentaryPayloadsEnabled !== true));
    const sanitizedPayloads = [];
    for (const payload of deliverablePayloads) {
        const text = payload.text;
        const sanitized = text?.includes("HEARTBEAT_OK") === true
            ? copyReplyPayloadMetadata(payload, {
                ...payload,
                text: stripHeartbeatToken(text, { mode: "message" }).text,
            })
            : payload;
        // Normalize before callers decide whether the run was empty. Otherwise a
        // whitespace-only model payload can suppress the interactive fallback.
        if (hasOutboundReplyContent(sanitized, { trimText: true })) {
            sanitizedPayloads.push(sanitized);
        }
    }
    const originatingTo = params.originatingTo;
    const applyReplyToMode = createReplyToModeFilterForChannel(replyToMode, replyToChannel);
    return sanitizedPayloads.flatMap((payload) => filterMessagingToolReplyPayload({
        payload: applyReplyToMode.preview(setReplyPayloadMetadata(applyReplyTagsToPayload(payload), {
            replyDelivery,
            ...(replyDeliverySource ? { replyDeliverySource } : {}),
        })),
        config: params.cfg,
        messageProvider: replyMessageProvider,
        messagingToolSentTargets: params.sentTargets,
        originatingTo,
        originatingThreadId: params.originatingThreadId,
        accountId,
        sentMediaUrls: params.sentMediaUrls,
        sentTexts: params.sentTexts,
    })
        .filter(isRenderablePayload)
        .map(applyReplyToMode));
}
