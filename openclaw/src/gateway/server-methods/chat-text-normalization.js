export function normalizeOptionalChatText(value) {
    const trimmed = value?.trim();
    return trimmed || undefined;
}
export function normalizeUnknownChatText(value) {
    return typeof value === "string" ? normalizeOptionalChatText(value) : undefined;
}
