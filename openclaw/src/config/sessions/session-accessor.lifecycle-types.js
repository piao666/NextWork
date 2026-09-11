export class SessionEntryLifecycleUpsertConflictError extends Error {
    sessionKey;
    constructor(sessionKey) {
        super(`SQLite session entry changed before lifecycle upsert for ${sessionKey}`);
        this.sessionKey = sessionKey;
        this.name = "SessionEntryLifecycleUpsertConflictError";
    }
}
