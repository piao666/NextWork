/** Detects inbound media and audio facts in channel message context. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { isMeaningfulMediaFact, normalizeMediaFacts } from "../../media/media-facts.js";
function meaningfulMedia(ctx) {
    return normalizeMediaFacts(ctx.media).filter(isMeaningfulMediaFact);
}
/** Returns true when the context carries current-turn media or sticker data. */
export function hasInboundMedia(ctx) {
    return Boolean(ctx.StickerMediaIncluded || ctx.Sticker || meaningfulMedia(ctx).length > 0);
}
/** Returns true when current-turn media still needs automatic understanding. */
export function hasInboundMediaForUnderstanding(ctx) {
    if (!ctx.SkipStickerMediaUnderstanding) {
        return hasInboundMedia(ctx);
    }
    return meaningfulMedia(ctx).length > 1;
}
function normalizeMediaType(value) {
    const normalized = normalizeOptionalString(value);
    return normalized?.split(";", 1)[0]?.trim().toLowerCase() || undefined;
}
/** Returns true when the current turn carries structured audio media facts. */
export function hasInboundAudio(ctx) {
    const isAudio = (type) => type === "audio" || type?.startsWith("audio/") === true;
    return normalizeMediaFacts(ctx.media).some((media) => media.kind === "audio" || isAudio(normalizeMediaType(media.contentType)));
}
