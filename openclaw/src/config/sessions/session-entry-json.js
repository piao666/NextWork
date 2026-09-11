export function hasValidSessionEntryIdentity(entry) {
    return (typeof entry.sessionId === "string" &&
        typeof entry.updatedAt === "number" &&
        Number.isFinite(entry.updatedAt));
}
export function parseSqliteSessionEntryRecord(row) {
    try {
        const parsed = JSON.parse(row.entry_json);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return null;
        }
        const record = parsed;
        if (!hasValidSessionEntryIdentity(record)) {
            return null;
        }
        if ((row.current_session_id !== undefined && row.current_session_id !== record.sessionId) ||
            (row.updated_at !== undefined && row.updated_at !== record.updatedAt)) {
            return null;
        }
        return record;
    }
    catch {
        return null;
    }
}
