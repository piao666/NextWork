export function stripExtractedFileImageMetadata(image) {
    return {
        type: "image",
        data: image.data,
        mimeType: image.mimeType,
    };
}
