/** Resolves media attachments available to the current agent turn. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { logVerbose } from "../../globals.js";
import { createLazyImportLoader } from "../../shared/lazy-promise.js";
import { resolveRecentInboundHistoryImages, } from "./history-media.js";
import { hasInboundMedia } from "./inbound-media.js";
const agentTurnMediaRuntimeLoader = createLazyImportLoader(() => import("./dispatch-acp-media.runtime.js"));
/** Lazily loads media runtime dependencies for agent-turn attachments. */
export function loadAgentTurnMediaRuntime() {
    return agentTurnMediaRuntimeLoader.load();
}
const AGENT_TURN_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
const AGENT_TURN_ATTACHMENT_TIMEOUT_MS = 1000;
function hasInboundHistoryMedia(ctx) {
    return (Array.isArray(ctx.InboundHistory) &&
        ctx.InboundHistory.some((entry) => Array.isArray(entry.media) && entry.media.length > 0));
}
/** Current-turn image indexes already represented by media-understanding text. */
export function collectDescribedImageAttachmentIndexes(ctx) {
    return new Set(ctx.MediaUnderstanding?.filter((output) => output.kind === "image.description").map((output) => output.attachmentIndex) ?? []);
}
/** Resolves image attachments for the current agent turn and recent image history. */
export async function resolveAgentTurnAttachments(params) {
    const includeRecentHistoryImages = params.includeRecentHistoryImages ?? true;
    if (!hasInboundMedia(params.ctx) &&
        !(includeRecentHistoryImages && hasInboundHistoryMedia(params.ctx))) {
        return { attachments: [], recentHistoryImages: [] };
    }
    const runtime = params.runtime ?? (await loadAgentTurnMediaRuntime());
    const currentAttachments = runtime
        .normalizeAttachments(params.ctx)
        .map((attachment) => normalizeOptionalString(attachment.path)
        ? Object.assign({}, attachment, { url: undefined })
        : attachment);
    const recentHistoryImages = includeRecentHistoryImages
        ? resolveRecentInboundHistoryImages({
            ctx: params.ctx,
            isImageAttachment: runtime.isImageAttachment,
        })
        : [];
    const firstHistoryAttachmentIndex = currentAttachments.reduce((maxIndex, attachment) => Number.isFinite(attachment.index) ? Math.max(maxIndex, attachment.index) : maxIndex, -1) + 1;
    const historyAttachments = recentHistoryImages.map((image, index) => ({
        path: image.path,
        mime: image.contentType,
        kind: image.kind,
        index: firstHistoryAttachmentIndex + index,
    }));
    const historyAttachmentByIndex = new Map(historyAttachments.map((attachment, index) => [attachment.index, recentHistoryImages[index]]));
    const mediaAttachments = [...currentAttachments, ...historyAttachments];
    const cache = new runtime.MediaAttachmentCache(mediaAttachments, {
        localPathRoots: runtime.resolveMediaAttachmentLocalRoots({
            cfg: params.cfg,
            ctx: params.ctx,
        }),
    });
    const results = [];
    const resultIndexes = [];
    const resolvedHistoryImages = [];
    const resolveImageAttachment = async (attachment) => {
        if (!runtime.isImageAttachment(attachment)) {
            return false;
        }
        if (!normalizeOptionalString(attachment.path)) {
            return false;
        }
        try {
            const { buffer, mime: mediaType } = await cache.getBuffer({
                attachmentIndex: attachment.index,
                maxBytes: AGENT_TURN_ATTACHMENT_MAX_BYTES,
                timeoutMs: AGENT_TURN_ATTACHMENT_TIMEOUT_MS,
            });
            // Declared image kind selects the candidate; byte-aware cache detection owns the provider MIME.
            if (!mediaType?.startsWith("image/")) {
                return false;
            }
            results.push({
                mediaType,
                data: buffer.toString("base64"),
            });
            resultIndexes.push(attachment.index);
            const historyImage = historyAttachmentByIndex.get(attachment.index);
            if (historyImage) {
                resolvedHistoryImages.push(historyImage);
            }
            return true;
        }
        catch (error) {
            if (runtime.isMediaUnderstandingSkipError(error)) {
                logVerbose(`agent-turn-attachments: skipping attachment #${attachment.index + 1} (${error.reason})`);
            }
            else {
                const errorName = error instanceof Error ? error.name : typeof error;
                logVerbose(`agent-turn-attachments: failed to read attachment #${attachment.index + 1} (${errorName})`);
            }
            return false;
        }
    };
    const describedImageIndexes = collectDescribedImageAttachmentIndexes(params.ctx);
    let currentImageResolved = false;
    const hasCurrentImageCandidate = currentAttachments.some(runtime.isImageAttachment);
    for (const attachment of currentAttachments) {
        if (describedImageIndexes.has(attachment.index) && runtime.isImageAttachment(attachment)) {
            // A described image satisfies this turn without rehydrating it or reviving image history.
            currentImageResolved = true;
            continue;
        }
        currentImageResolved = (await resolveImageAttachment(attachment)) || currentImageResolved;
    }
    if (includeRecentHistoryImages &&
        !currentImageResolved &&
        (currentAttachments.length === 0 || hasCurrentImageCandidate)) {
        // History images are only used when the current turn did not already provide an image.
        for (const attachment of historyAttachments) {
            await resolveImageAttachment(attachment);
        }
    }
    return {
        attachments: results,
        ...(params.includeAttachmentIndexes ? { attachmentIndexes: resultIndexes } : {}),
        recentHistoryImages: resolvedHistoryImages,
    };
}
/** Converts inline image content into ACP attachment payloads. */
export function resolveInlineAgentImageAttachments(images) {
    if (!Array.isArray(images)) {
        return [];
    }
    return images
        .map((image) => ({
        mediaType: image.mimeType,
        data: image.data,
    }))
        .filter((image) => image.mediaType.startsWith("image/") && image.data.trim().length > 0);
}
