export function isThinkingLikeBlock(block) {
    if (!block || typeof block !== "object") {
        return false;
    }
    const type = block.type;
    return type === "thinking" || type === "redacted_thinking";
}
