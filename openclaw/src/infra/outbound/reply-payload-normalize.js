// Reply-payload normalization projects loose tool/agent objects onto the
// outbound-supported reply payload fields.
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { readStringValue } from "@openclaw/normalization-core/string-coerce";
import { normalizeOutboundLocation } from "../../channels/location.js";
/** Extract the supported outbound reply fields from loose tool or agent payload objects. */
export function normalizeOutboundReplyPayloadCore(payload) {
    const text = readStringValue(payload.text);
    const mediaUrls = Array.isArray(payload.mediaUrls)
        ? payload.mediaUrls.filter((entry) => typeof entry === "string" && entry.length > 0)
        : undefined;
    const mediaUrl = readStringValue(payload.mediaUrl);
    const presentation = asOptionalRecord(payload.presentation);
    const presentationTextMode = payload.presentationTextMode === "fallback" ? "fallback" : undefined;
    const interactive = asOptionalRecord(payload.interactive);
    const channelData = asOptionalRecord(payload.channelData);
    const sensitiveMedia = payload.sensitiveMedia === true ? true : undefined;
    const replyToId = readStringValue(payload.replyToId);
    const location = normalizeOutboundLocation(payload.location);
    const videoAsNote = payload.videoAsNote === true ? true : undefined;
    return {
        text,
        mediaUrls,
        mediaUrl,
        presentation,
        ...(presentationTextMode ? { presentationTextMode } : {}),
        interactive,
        channelData,
        sensitiveMedia,
        replyToId,
        ...(location ? { location } : {}),
        ...(videoAsNote ? { videoAsNote: true } : {}),
    };
}
