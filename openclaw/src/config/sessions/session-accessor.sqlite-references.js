import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
/** Every transcript generation retained by one canonical logical-session record. */
export function collectSessionStateIdsForEntry(entry) {
    const sessionIds = [];
    const add = (sessionId) => {
        const normalized = sessionId?.trim();
        if (normalized) {
            sessionIds.push(normalized);
        }
    };
    add(entry.sessionId);
    add(entry.previousSessionId);
    for (const sessionId of entry.usageFamilySessionIds ?? []) {
        add(sessionId);
    }
    for (const checkpoint of entry.compactionCheckpoints ?? []) {
        add(checkpoint.sessionId);
        add(checkpoint.preCompaction.sessionId);
        add(checkpoint.postCompaction.sessionId);
    }
    return uniqueStrings(sessionIds);
}
