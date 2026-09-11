// Public embedding input contract for text and inline multimodal parts.
/** Build the common text-only embedding input shape. */
export function buildTextEmbeddingInput(text) {
    return { text };
}
/** Return true when a chunk needs structured provider handling, not text splitting. */
export function hasNonTextEmbeddingParts(input) {
    if (!input?.parts?.length) {
        return false;
    }
    return input.parts.some((part) => part.type === "inline-data");
}
