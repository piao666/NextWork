import { asPositiveFiniteNumber as normalizePairingQrExpiresAtMs } from "@openclaw/normalization-core/number-coercion";
import { readNonBlankString, readNonBlankString as normalizeTtsSupplementSpokenText, } from "@openclaw/normalization-core/string-coerce";
export function readAskUserQuestionId(payload) {
    const askUser = payload.channelData?.askUser;
    if (!askUser || typeof askUser !== "object" || Array.isArray(askUser)) {
        return undefined;
    }
    const questionId = askUser.questionId;
    return typeof questionId === "string" && questionId ? questionId : undefined;
}
// Private device-pair -> Gateway live-display envelope key. Do not re-export
// through Plugin SDK; this is not a third-party plugin contract.
const PAIRING_QR_REPLY_CHANNEL_DATA_KEY = "openclawPairingQr";
export function readPairingQrReplyChannelData(payload) {
    const raw = payload.channelData?.[PAIRING_QR_REPLY_CHANNEL_DATA_KEY];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return undefined;
    }
    const record = raw;
    const setupCode = readNonBlankString(record.setupCode);
    const expiresAtMs = normalizePairingQrExpiresAtMs(record.expiresAtMs);
    return setupCode && expiresAtMs ? { setupCode, expiresAtMs } : undefined;
}
/** Metadata for fast-auto progress notices. */
export const FAST_MODE_AUTO_PROGRESS_KIND = "fast-mode-auto";
export function isFastModeAutoProgressPayload(payload) {
    return payload.channelData?.openclawProgressKind === FAST_MODE_AUTO_PROGRESS_KIND;
}
const REPLY_MEDIA_FAILURE_MESSAGES = {
    "file-not-found": "File not found. Check the path and try again.",
    "unsupported-format": "Rejected by the local attachment allowlist. Send a supported file type.",
    "delivery-failed": "Delivery failed. Try sending this file again.",
};
function formatReplyMediaFailures(failures) {
    return failures
        .map((failure) => `⚠️ ${failure.label}: ${REPLY_MEDIA_FAILURE_MESSAGES[failure.code]}`)
        .join("\n");
}
/** Appends one named, actionable fallback receipt per failed attachment. */
export function appendReplyMediaFailures(text, failures) {
    if (failures.length === 0) {
        return text;
    }
    const receipt = formatReplyMediaFailures(failures);
    return text?.trim() ? `${text}\n${receipt}` : receipt;
}
/** Removes producer-authored fallback receipts when structured display cards supersede them. */
export function stripReplyMediaFailureFallback(text, failures) {
    if (!text || failures.length === 0) {
        return text;
    }
    const receipt = formatReplyMediaFailures(failures);
    if (text === receipt) {
        return undefined;
    }
    const suffix = `\n${receipt}`;
    return text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}
function hasReplyPayloadMedia(payload) {
    return Boolean(readNonBlankString(payload.mediaUrl) ||
        (Array.isArray(payload.mediaUrls) && payload.mediaUrls.some(readNonBlankString)));
}
/** Returns normalized TTS supplement metadata only when the payload has media to carry it. */
export function getReplyPayloadTtsSupplement(payload) {
    const spokenText = normalizeTtsSupplementSpokenText(payload.ttsSupplement?.spokenText);
    if (!spokenText || !hasReplyPayloadMedia(payload)) {
        return undefined;
    }
    return {
        spokenText,
        ...(payload.ttsSupplement?.visibleTextAlreadyDelivered === true
            ? { visibleTextAlreadyDelivered: true }
            : {}),
    };
}
/** Returns true when the payload is a valid TTS supplement media payload. */
export function isReplyPayloadTtsSupplement(payload) {
    return Boolean(getReplyPayloadTtsSupplement(payload));
}
/** Marks a reply payload as supplemental TTS media while preserving the original shape. */
export function markReplyPayloadAsTtsSupplement(payload, spokenText = payload.spokenText ?? payload.text ?? "", options) {
    const normalizedSpokenText = normalizeTtsSupplementSpokenText(spokenText);
    if (!normalizedSpokenText) {
        return payload;
    }
    return {
        ...payload,
        spokenText: normalizedSpokenText,
        ttsSupplement: {
            spokenText: normalizedSpokenText,
            ...(options?.visibleTextAlreadyDelivered === true
                ? { visibleTextAlreadyDelivered: true }
                : {}),
        },
    };
}
/** Removes visible-only fields from a payload that should be delivered as TTS supplement media. */
export function buildTtsSupplementMediaPayload(payload) {
    const supplement = getReplyPayloadTtsSupplement(payload);
    if (!supplement) {
        return payload;
    }
    const { text: _text, presentation: _presentation, interactive: _interactive, btw: _btw, ...mediaPayload } = payload;
    return {
        ...mediaPayload,
        spokenText: supplement.spokenText,
        ttsSupplement: supplement,
    };
}
const replyPayloadMetadata = new WeakMap();
/** Adds internal metadata to a reply payload object. */
export function setReplyPayloadMetadata(payload, metadata) {
    const previous = replyPayloadMetadata.get(payload);
    replyPayloadMetadata.set(payload, { ...previous, ...metadata });
    return payload;
}
/** Reads internal metadata attached to a reply payload object. */
export function getReplyPayloadMetadata(payload) {
    return replyPayloadMetadata.get(payload);
}
/** Returns true when a payload is the synthesized warning for a non-terminal tool error. */
export function isReplyPayloadNonTerminalToolErrorWarning(payload) {
    return getReplyPayloadMetadata(payload)?.nonTerminalToolErrorWarning === true;
}
/** Copies internal payload metadata when cloning or transforming payload objects. */
export function copyReplyPayloadMetadata(source, payload) {
    const metadata = getReplyPayloadMetadata(source);
    return metadata ? setReplyPayloadMetadata(payload, metadata) : payload;
}
/** Marks a host-owned payload as deliverable even when normal source replies are suppressed. */
export function markReplyPayloadForSourceSuppressionDelivery(payload) {
    return setReplyPayloadMetadata(payload, {
        deliverDespiteSourceReplySuppression: true,
    });
}
export function markCommandReplyForDelivery(reply) {
    const markPayload = (payload) => setReplyPayloadMetadata(markReplyPayloadForSourceSuppressionDelivery(payload), {
        commandReply: true,
    });
    if (!reply) {
        return reply;
    }
    if (Array.isArray(reply)) {
        return reply.map(markPayload);
    }
    return markPayload(reply);
}
/** Returns true only when a command owner produced every payload in a non-empty reply. */
export function isCommandReplyForDelivery(reply) {
    const payloads = Array.isArray(reply) ? reply : reply ? [reply] : [];
    return (payloads.length > 0 &&
        payloads.every((payload) => getReplyPayloadMetadata(payload)?.commandReply === true));
}
/** Returns true for internal status/notice payloads, not assistant answer content. */
export function isReplyPayloadStatusNotice(payload) {
    return Boolean(payload.isCompactionNotice || payload.isFallbackNotice || payload.isStatusNotice);
}
/** Returns whether a payload carries terminal assistant content rather than a supplemental lane. */
export const isReplyPayloadTerminalContent = (payload) => payload.isReasoning !== true &&
    payload.isCommentary !== true &&
    !isReplyPayloadStatusNotice(payload) &&
    !isReplyPayloadTtsSupplement(payload);
