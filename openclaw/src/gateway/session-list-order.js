// Bounded session-list ordering shared by synchronous and asynchronous projections.
const SESSIONS_LIST_TOP_N_LIMIT = 200;
function compareSessionEntryPairs(a, b, sortBy = "updatedAt") {
    if (sortBy !== "lastInteractionAt") {
        const aPinnedAt = a[1]?.pinnedAt ?? 0;
        const bPinnedAt = b[1]?.pinnedAt ?? 0;
        if (aPinnedAt !== bPinnedAt) {
            return bPinnedAt - aPinnedAt;
        }
    }
    const aTimestamp = sortBy === "lastInteractionAt" ? a[1]?.lastInteractionAt : a[1]?.updatedAt;
    const bTimestamp = sortBy === "lastInteractionAt" ? b[1]?.lastInteractionAt : b[1]?.updatedAt;
    const byTimestamp = (bTimestamp ?? 0) - (aTimestamp ?? 0);
    if (byTimestamp !== 0) {
        return byTimestamp;
    }
    // Stable key ties keep offset paging deterministic across calls.
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
}
function selectNewestLimitedEntries(entries, limit, sortBy) {
    const selected = [];
    for (const entry of entries) {
        const first = selected[0];
        const beforeFirst = first && compareSessionEntryPairs(entry, first, sortBy) < 0;
        const worst = selected[limit - 1];
        if (!beforeFirst && worst && compareSessionEntryPairs(entry, worst, sortBy) >= 0) {
            continue;
        }
        const insertAt = beforeFirst
            ? 0
            : selected.findIndex((candidate, index) => index > 0 && compareSessionEntryPairs(entry, candidate, sortBy) < 0);
        if (insertAt >= 0) {
            selected.splice(insertAt, 0, entry);
            if (selected.length > limit) {
                selected.pop();
            }
        }
        else if (selected.length < limit) {
            selected.push(entry);
        }
    }
    return selected;
}
export function sortAndLimitSessionEntries(entries, limit, sortBy) {
    if (limit !== undefined && limit <= SESSIONS_LIST_TOP_N_LIMIT) {
        return selectNewestLimitedEntries(entries, limit, sortBy);
    }
    const sorted = entries.toSorted((a, b) => compareSessionEntryPairs(a, b, sortBy));
    return limit === undefined ? sorted : sorted.slice(0, limit);
}
