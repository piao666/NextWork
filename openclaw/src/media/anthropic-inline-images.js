import { canonicalizeBase64, estimateBase64DecodedBytes } from "@openclaw/media-core/base64";
import { detectMime, normalizeMimeType } from "@openclaw/media-core/mime";
import { convertImageToJpeg, convertImageToPng } from "./image-ops.js";
const ANTHROPIC_SUPPORTED_IMAGE_MIMES = [
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/webp",
];
// Match OpenClaw's decoded inbound-image hard cap before any copy or native decode.
const ANTHROPIC_INLINE_IMAGE_DECODE_SAFETY_BYTES = 10 * 1024 * 1024;
const ANTHROPIC_SUPPORTED_IMAGE_MIME_SET = new Set(ANTHROPIC_SUPPORTED_IMAGE_MIMES);
function isAnthropicSupportedImageMime(value) {
    return typeof value === "string" && ANTHROPIC_SUPPORTED_IMAGE_MIME_SET.has(value);
}
async function normalizeAnthropicInlineImage(block) {
    const canonicalData = canonicalizeBase64(block.data) ?? block.data.trim();
    const buffer = Buffer.from(canonicalData, "base64");
    const declaredMime = normalizeMimeType(block.mimeType);
    const detectedMime = normalizeMimeType(await detectMime({ buffer }));
    if (isAnthropicSupportedImageMime(detectedMime)) {
        return { data: canonicalData, mimeType: detectedMime };
    }
    if (!detectedMime && isAnthropicSupportedImageMime(declaredMime)) {
        return { data: canonicalData, mimeType: declaredMime };
    }
    const convertToPng = detectedMime === "image/bmp";
    const normalizedBuffer = convertToPng
        ? await convertImageToPng(buffer)
        : await convertImageToJpeg(buffer);
    if (normalizedBuffer.byteLength > ANTHROPIC_INLINE_IMAGE_DECODE_SAFETY_BYTES) {
        throw new Error("Normalized Anthropic inline image exceeds the 10 MB decoded safety limit.");
    }
    return {
        data: normalizedBuffer.toString("base64"),
        mimeType: convertToPng ? "image/png" : "image/jpeg",
    };
}
export async function normalizeAnthropicInlineContentBlocks(content) {
    for (const block of content) {
        if (block.type !== "image") {
            continue;
        }
        const bytes = estimateBase64DecodedBytes(block.data);
        if (bytes > ANTHROPIC_INLINE_IMAGE_DECODE_SAFETY_BYTES) {
            throw new Error("Anthropic inline image exceeds the 10 MB decoded safety limit.");
        }
    }
    const normalized = [];
    for (const block of content) {
        if (block.type !== "image") {
            normalized.push(block);
            continue;
        }
        normalized.push({
            ...block,
            ...(await normalizeAnthropicInlineImage(block)),
        });
    }
    return normalized;
}
