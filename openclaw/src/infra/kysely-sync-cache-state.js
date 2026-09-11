export const kyselyByDatabase = new WeakMap();
export const queryErrorHandlerByDatabase = new WeakMap();
// Cached statements retain their database. Per-instance lifecycle wrappers clear
// both caches before the native database handle closes.
export const statementCacheSymbol = Symbol("openclaw.kyselySyncStatementCache");
/** Register the lifecycle owner's handler for synchronous Kysely query failures. */
export function registerNodeSqliteKyselyQueryErrorHandler(db, handler) {
    queryErrorHandlerByDatabase.set(db, handler);
}
/** Drop cached Kysely state for a DatabaseSync. */
export function clearNodeSqliteKyselyCacheForDatabase(db) {
    // Delete the database-owned cache before close so statements release their
    // native database backreferences instead of recreating the WeakMap leak.
    delete db[statementCacheSymbol];
    kyselyByDatabase.delete(db);
    queryErrorHandlerByDatabase.delete(db);
}
