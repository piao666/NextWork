import { normalizeReplyPayloadsForDelivery } from "../../infra/outbound/payloads.js";
import { getReplyPayloadMetadata } from "../reply-payload.js";
import { isSilentReplyPayloadText, isSilentReplyText, SILENT_REPLY_TOKEN, startsWithSilentToken, stripLeadingSilentToken, stripSilentToken, } from "../tokens.js";
import { stripInternalMetadataForDisplay } from "./display-text-sanitize.js";
import { normalizeReplyPayload } from "./normalize-reply.js";
/** Normalize raw final payloads into the channel-agnostic sendable set recovery can mark. */
export function normalizePendingFinalDeliveryPayloads(payloads) {
    return normalizeReplyPayloadsForDelivery(normalizePendingFinalRecoveryPayloads(payloads));
}
/** Normalize raw final payloads for durable recovery without stripping delivery directives. */
export function normalizePendingFinalRecoveryPayloads(payloads) {
    return payloads.flatMap((payload) => {
        const normalized = normalizeReplyPayload(payload, { applyChannelTransforms: false });
        return normalized ? [normalized] : [];
    });
}
/** Build durable recovery text only for payload shapes this marker can replay without loss. */
export function buildRecoverablePendingFinalDeliveryText(payloads) {
    const sendablePayloads = [];
    for (const payload of payloads) {
        if (payload.isReasoning === true) {
            continue;
        }
        const recoveryPayload = payload.replyToId && getReplyPayloadMetadata(payload)?.replyToIdExplicit !== true
            ? { ...payload, replyToId: undefined }
            : payload;
        const deliveryPayloads = normalizeReplyPayloadsForDelivery([recoveryPayload]);
        if (deliveryPayloads.length === 0) {
            continue;
        }
        if (hasUnsupportedDurableRecoveryShape(recoveryPayload) ||
            deliveryPayloads.some(hasUnrecoverableNormalizedDeliveryShape)) {
            return undefined;
        }
        sendablePayloads.push(...deliveryPayloads);
    }
    if (sendablePayloads.length > 1 &&
        sendablePayloads.some((payload) => hasDurableMedia(payload) || hasMediaDirectiveText(payload))) {
        return undefined;
    }
    const recoveryPayloads = [];
    for (const payload of sendablePayloads) {
        const textAndMedia = [
            payload.text,
            ...collectDurableMediaDirectives(payload).map((mediaUrl) => `MEDIA:${mediaUrl}`),
        ]
            .filter((value) => Boolean(value?.trim()))
            .join("\n");
        if (textAndMedia) {
            recoveryPayloads.push({
                ...payload,
                mediaUrl: undefined,
                mediaUrls: undefined,
                text: textAndMedia,
            });
        }
    }
    return buildPendingFinalDeliveryText(recoveryPayloads) || undefined;
}
/** Build the restart-recovery text represented by one or more final payloads. */
function buildPendingFinalDeliveryText(payloads) {
    const text = payloads
        .filter((payload) => payload.isReasoning !== true)
        .map((payload) => payload.text)
        .filter((textLocal) => Boolean(textLocal))
        .join("\n\n");
    return sanitizePendingFinalDeliveryText(text);
}
// A delivered or discarded final must lose the whole record. Keeping this list
// centralized prevents new ownership fields from leaving a phantom pending delivery.
export const PENDING_FINAL_DELIVERY_CLEAR_PATCH = {
    pendingFinalDelivery: undefined,
};
export function resolvePendingFinalDeliveryCompletion(payloads) {
    const completion = payloads
        ?.map((payload) => getReplyPayloadMetadata(payload)?.pendingFinalDeliveryCompletion)
        .find(Boolean);
    return completion ? { kind: "pending-final", ...completion } : undefined;
}
function collectDurableMediaDirectives(payload) {
    if (payload.sensitiveMedia === true) {
        return [];
    }
    const mediaUrls = [...(payload.mediaUrls ?? []), ...(payload.mediaUrl ? [payload.mediaUrl] : [])];
    const seen = new Set();
    return mediaUrls
        .map((mediaUrl) => mediaUrl.trim())
        .filter((mediaUrl) => {
        if (!mediaUrl || seen.has(mediaUrl)) {
            return false;
        }
        seen.add(mediaUrl);
        return true;
    });
}
function hasUnsupportedDurableRecoveryShape(payload) {
    const hasMedia = hasDurableMedia(payload);
    return (payload.sensitiveMedia === true ||
        payload.trustedLocalMedia === true ||
        payload.presentation !== undefined ||
        payload.interactive !== undefined ||
        payload.btw !== undefined ||
        payload.delivery !== undefined ||
        payload.channelData !== undefined ||
        payload.location !== undefined ||
        payload.replyToId !== undefined ||
        payload.replyToTag === true ||
        payload.replyToCurrent === true ||
        payload.audioAsVoice === true ||
        payload.videoAsNote === true ||
        payload.spokenText !== undefined ||
        payload.ttsSupplement !== undefined ||
        (hasMedia && (payload.isCommentary === true || payload.isStatusNotice === true)));
}
function hasDurableMedia(payload) {
    return Boolean(payload.mediaUrl?.trim() || payload.mediaUrls?.some((url) => url.trim()));
}
function hasMediaDirectiveText(payload) {
    return /^\s*MEDIA:/imu.test(payload.text ?? "");
}
function hasUnrecoverableNormalizedDeliveryShape(payload) {
    return (payload.replyToCurrent === true ||
        payload.replyToTag === true ||
        payload.replyToId !== undefined ||
        payload.audioAsVoice === true ||
        payload.videoAsNote === true);
}
/** Sanitizes pending final delivery text before channel-visible output. */
export function sanitizePendingFinalDeliveryText(text) {
    let stripped = stripInternalMetadataForDisplay(text).trim();
    if (isSilentReplyPayloadText(stripped, SILENT_REPLY_TOKEN)) {
        return "";
    }
    if (stripped && !isSilentReplyText(stripped, SILENT_REPLY_TOKEN)) {
        const hasLeadingSilentToken = startsWithSilentToken(stripped, SILENT_REPLY_TOKEN);
        if (hasLeadingSilentToken) {
            stripped = stripLeadingSilentToken(stripped, SILENT_REPLY_TOKEN);
        }
        // Remove stray silent tokens only after confirming the payload is not entirely silent.
        if (hasLeadingSilentToken ||
            stripped.toLowerCase().includes(SILENT_REPLY_TOKEN.toLowerCase())) {
            stripped = stripSilentToken(stripped, SILENT_REPLY_TOKEN);
        }
    }
    if (!stripped.trim()) {
        return "";
    }
    return isSilentReplyPayloadText(stripped, SILENT_REPLY_TOKEN) ? "" : stripped.trim();
}
