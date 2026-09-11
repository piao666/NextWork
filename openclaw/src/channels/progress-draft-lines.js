/**
 * Removes a keyed structured progress line while preserving plain text draft lines.
 * Returns the original array when no line is removed so renderers can use identity as a no-op signal.
 */
export function removeChannelProgressDraftLine(lines, id) {
    const lineId = id.trim();
    if (!lineId) {
        return lines;
    }
    const next = lines.filter((line) => typeof line !== "object" || line.id?.trim() !== lineId);
    // Reference equality is part of the caller contract; redraw/delete work only runs after a real removal.
    return next.length === lines.length ? lines : next;
}
