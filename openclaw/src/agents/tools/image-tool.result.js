import { resolveImageSanitizationLimits } from "../image-sanitization.js";
import { sanitizeToolResultImages } from "../tool-images.js";
export function buildImageToolReferenceDetails(images) {
    const single = images.length === 1 ? images[0] : undefined;
    if (single) {
        return {
            image: single.resolvedImage,
            ...(single.rewrittenFrom ? { rewrittenFrom: single.rewrittenFrom } : {}),
        };
    }
    return {
        images: images.map((image) => ({
            image: image.resolvedImage,
            ...(image.rewrittenFrom ? { rewrittenFrom: image.rewrittenFrom } : {}),
        })),
    };
}
export async function buildNativeImageToolResult(images, config) {
    const result = {
        content: [
            {
                type: "text",
                text: `Loaded ${images.length} image${images.length === 1 ? "" : "s"} into private model context for inspection; not displayed, attached, or sent to the user.`,
            },
            ...images.map((image) => ({
                type: "image",
                data: image.buffer.toString("base64"),
                mimeType: image.mimeType,
            })),
        ],
        details: {
            transport: "native",
            ...buildImageToolReferenceDetails(images),
            media: { outbound: false },
        },
    };
    return await sanitizeToolResultImages(result, "image:native", resolveImageSanitizationLimits(config));
}
