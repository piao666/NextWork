import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveExplicitFinalSourceReplyDeliveryEvidence } from "../delivery-evidence.js";
/** Builds transcript mirrors and completion evidence for message-tool source replies. */
export function buildSourceReplyPayloadState(params) {
    const sourceReplyPayloads = params.payloads ?? [];
    const replyItems = sourceReplyPayloads.flatMap((payload, index) => {
        const text = normalizeOptionalString(payload.text) ?? "";
        const media = (payload.mediaUrls?.length ? payload.mediaUrls : payload.mediaUrl ? [payload.mediaUrl] : []).filter((value) => value.trim().length > 0);
        if (!text &&
            media.length === 0 &&
            !payload.presentation &&
            !payload.interactive &&
            !payload.channelData) {
            return [];
        }
        // These replies were already sent by the tool. Mirror them into the
        // transcript while marking channel delivery to suppress a duplicate send.
        return [
            {
                text,
                ...(payload.mediaUrl ? { mediaUrl: payload.mediaUrl } : {}),
                ...(media.length ? { media } : {}),
                ...(payload.audioAsVoice ? { audioAsVoice: true } : {}),
                ...(payload.attachments?.length ? { attachments: payload.attachments } : {}),
                ...(payload.trustedLocalMedia !== undefined
                    ? { trustedLocalMedia: payload.trustedLocalMedia }
                    : {}),
                ...(payload.presentation ? { presentation: payload.presentation } : {}),
                ...(payload.interactive ? { interactive: payload.interactive } : {}),
                ...(payload.channelData ? { channelData: payload.channelData } : {}),
                sourceReplyMirror: {
                    idempotencyKey: payload.idempotencyKey ??
                        (params.runId ? `${params.runId}:internal-source-reply:${index}` : undefined),
                    ...(payload.transcriptOwner ? { transcriptOwner: true } : {}),
                },
            },
        ];
    });
    const hasSourceReplyPayload = replyItems.length > 0;
    const deliveredSourceReplyViaMessageTool = params.sourceReplyDeliveryMode === "message_tool_only" &&
        params.didDeliverSourceReplyViaMessageTool === true;
    const explicitFinalSourceReply = resolveExplicitFinalSourceReplyDeliveryEvidence({
        messagingToolSentTargets: params.sentTargets,
        messagingToolSourceReplyPayloads: sourceReplyPayloads,
    });
    return {
        replyItems,
        hasSourceReplyPayload,
        deliveredSourceReplyViaMessageTool,
        explicitFinalSourceReply,
        completedSourceReplyViaMessageTool: explicitFinalSourceReply ?? (hasSourceReplyPayload || deliveredSourceReplyViaMessageTool),
    };
}
