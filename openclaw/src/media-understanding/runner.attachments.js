import { MediaAttachmentCache, normalizeAttachments, } from "./attachments.js";
/** Normalizes message context media fields for the media-understanding runner. */
export function normalizeMediaAttachments(ctx) {
    const attachments = normalizeAttachments(ctx);
    // Cached Telegram sticker descriptions already cover the current attachment,
    // but supplemental quote media still needs normal understanding.
    return ctx.SkipStickerMediaUnderstanding
        ? attachments.filter((attachment) => attachment.index !== 0)
        : attachments;
}
/** Creates the lazy attachment cache used by image, audio, video, and document providers. */
export function createMediaAttachmentCache(attachments, options) {
    return new MediaAttachmentCache(attachments, options);
}
