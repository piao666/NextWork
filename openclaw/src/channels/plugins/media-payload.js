import { projectMediaFacts, } from "../../media/media-facts.js";
/**
 * Builds single-item and list legacy media fields.
 * @deprecated Inbound contexts use `media`; outbound replies use lowercase
 * `ReplyPayload.mediaUrl`/`mediaUrls`.
 */
export function buildMediaPayload(mediaList, opts) {
    const projected = projectMediaFacts(mediaList, "compact");
    return opts?.preserveMediaTypeCardinality
        ? {
            ...projected,
            MediaTypes: mediaList.map((entry) => entry.contentType ?? ""),
        }
        : projected;
}
