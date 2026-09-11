const RUNTIME_PROMPT_IMAGE_FACT_INDEXES = Symbol.for("openclaw.runtimePromptImageFactIndexes");
export function finalizeRuntimePromptImages(entries) {
    const images = entries.map((entry) => entry.image);
    const imageFactIndexes = entries.map((entry) => entry.factIndex);
    attachRuntimePromptImageFactIndexes(images, imageFactIndexes);
    return { images, imageFactIndexes };
}
/** Carries fact ownership on image blocks without changing provider-visible bytes. */
function attachRuntimePromptImageFactIndexes(images, factIndexes) {
    if (images.length !== factIndexes.length) {
        return;
    }
    Object.defineProperty(images, RUNTIME_PROMPT_IMAGE_FACT_INDEXES, {
        configurable: true,
        value: [...factIndexes],
    });
}
export function readRuntimePromptImageFactIndexes(images) {
    if (!images?.length) {
        return undefined;
    }
    const runtimeImages = images;
    const factIndexes = runtimeImages[RUNTIME_PROMPT_IMAGE_FACT_INDEXES];
    return Array.isArray(factIndexes) &&
        factIndexes.length === images.length &&
        factIndexes.every((entry) => entry === null || (typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 0))
        ? factIndexes
        : undefined;
}
