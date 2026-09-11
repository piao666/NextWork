/** Resolves normalized text for slash/bang command parsing. */
export function resolveCommandContextText(ctx) {
    return ctx.commandText.trim();
}
/** Checks whether the inbound context carries an explicit command prefix. */
export function hasExplicitCommandContextText(ctx) {
    const text = resolveCommandContextText(ctx);
    return text.startsWith("/") || text.startsWith("!");
}
