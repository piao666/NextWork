import { randomUUID } from "node:crypto";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../../infra/kysely-sync.js";
import { openOpenClawAgentDatabase, runOpenClawAgentWriteTransaction, } from "../../state/openclaw-agent-db.js";
import { SessionWorkStartInvalidatedError } from "./lifecycle.js";
import { resolveSqliteScope, toDatabaseOptions } from "./session-accessor.sqlite-scope.js";
const MAX_PENDING_SESSION_SUGGESTIONS_PER_AUTHOR = 20;
const MAX_PENDING_SESSION_SUGGESTIONS_PER_SESSION = 100;
const MAX_RETAINED_RESOLVED_SESSION_SUGGESTIONS = 200;
export const SESSION_SUGGESTION_DISPATCH_CLAIM_TTL_MS = 30000;
function resolveDatabaseOptions(scope) {
    return toDatabaseOptions(resolveSqliteScope(scope));
}
function suggestionDb(database) {
    return getNodeSqliteKysely(database.db);
}
function toSuggestion(row) {
    return {
        id: row.id,
        authorId: row.author_id,
        ...(row.author_label ? { authorLabel: row.author_label } : {}),
        text: row.text,
        createdAt: row.created_at,
        state: row.state,
    };
}
function assertSessionInstance(database, sessionKey, expectedSessionId) {
    if (expectedSessionId === undefined) {
        return;
    }
    const row = database.db /* sqlite-allow-raw: sync session-instance check inside the suggestion write transaction */
        .prepare("SELECT current_session_id, entry_json FROM session_nodes WHERE session_key = ?")
        .get(sessionKey);
    let entrySessionId;
    try {
        const entry = row?.entry_json ? JSON.parse(row.entry_json) : undefined;
        const candidate = entry && typeof entry === "object" && !Array.isArray(entry)
            ? entry.sessionId
            : undefined;
        entrySessionId = typeof candidate === "string" ? candidate : undefined;
    }
    catch {
        entrySessionId = undefined;
    }
    if (!row ||
        entrySessionId === undefined ||
        row.current_session_id !== entrySessionId ||
        entrySessionId !== expectedSessionId) {
        throw new SessionWorkStartInvalidatedError("session changed before suggestion mutation");
    }
}
function pruneResolvedSessionSuggestions(database, sessionKey) {
    const db = suggestionDb(database);
    const resolvedRows = executeSqliteQuerySync(database.db, db
        .selectFrom("session_suggestions")
        .select("id")
        .where("session_key", "=", sessionKey)
        .where("state", "!=", "pending")
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")).rows.slice(MAX_RETAINED_RESOLVED_SESSION_SUGGESTIONS);
    if (resolvedRows.length === 0) {
        return;
    }
    executeSqliteQuerySync(database.db, db.deleteFrom("session_suggestions").where("id", "in", resolvedRows.map((row) => row.id)));
}
export function addSessionSuggestion(scope, params) {
    const authorId = params.authorId.trim();
    const authorLabel = params.authorLabel?.trim() || undefined;
    const text = params.text;
    if (!authorId || !text.trim()) {
        throw new Error("suggestion author and text are required");
    }
    const options = resolveDatabaseOptions(scope);
    const sessionKey = resolveSqliteScope(scope).sessionKey;
    const suggestion = {
        id: params.id ?? randomUUID(),
        authorId,
        ...(authorLabel ? { authorLabel } : {}),
        text,
        createdAt: params.createdAt ?? Date.now(),
        state: "pending",
    };
    runOpenClawAgentWriteTransaction((database) => {
        assertSessionInstance(database, sessionKey, params.expectedSessionId);
        const db = suggestionDb(database);
        pruneResolvedSessionSuggestions(database, sessionKey);
        const pendingRows = executeSqliteQuerySync(database.db, db
            .selectFrom("session_suggestions")
            .select("author_id")
            .where("session_key", "=", sessionKey)
            .where("state", "=", "pending")).rows;
        if (pendingRows.length >= MAX_PENDING_SESSION_SUGGESTIONS_PER_SESSION) {
            throw new Error("session pending suggestion limit reached");
        }
        if (pendingRows.filter((row) => row.author_id === suggestion.authorId).length >=
            MAX_PENDING_SESSION_SUGGESTIONS_PER_AUTHOR) {
            throw new Error("author pending suggestion limit reached");
        }
        executeSqliteQuerySync(database.db, db.insertInto("session_suggestions").values({
            id: suggestion.id,
            session_key: sessionKey,
            author_id: suggestion.authorId,
            author_label: suggestion.authorLabel ?? null,
            text: suggestion.text,
            created_at: suggestion.createdAt,
            state: suggestion.state,
            dispatch_token: null,
            dispatch_started_at: null,
            dispatch_resolution: null,
        }));
    }, options);
    return suggestion;
}
export function listSessionSuggestions(scope, params = {}) {
    const options = resolveDatabaseOptions(scope);
    const database = openOpenClawAgentDatabase(options);
    const sessionKey = resolveSqliteScope(scope).sessionKey;
    let query = suggestionDb(database)
        .selectFrom("session_suggestions")
        .select(["id", "author_id", "author_label", "text", "created_at", "state"])
        .where("session_key", "=", sessionKey);
    if (params.authorId?.trim()) {
        query = query.where("author_id", "=", params.authorId.trim());
    }
    if (params.pendingOnly) {
        query = query.where("state", "=", "pending");
    }
    return executeSqliteQuerySync(database.db, query.orderBy("created_at", "asc").orderBy("id", "asc")).rows.map(toSuggestion);
}
export function claimSessionSuggestionDispatch(scope, params) {
    const options = resolveDatabaseOptions(scope);
    const sessionKey = resolveSqliteScope(scope).sessionKey;
    return runOpenClawAgentWriteTransaction((database) => {
        assertSessionInstance(database, sessionKey, params.expectedSessionId);
        const db = suggestionDb(database);
        const row = executeSqliteQueryTakeFirstSync(database.db, db
            .selectFrom("session_suggestions")
            .select([
            "id",
            "author_id",
            "author_label",
            "text",
            "created_at",
            "state",
            "dispatch_token",
            "dispatch_started_at",
            "dispatch_resolution",
        ])
            .where("session_key", "=", sessionKey)
            .where("id", "=", params.id)
            .where("state", "=", "pending"));
        if (!row) {
            return null;
        }
        const now = params.now ?? Date.now();
        const claimTtlMs = params.claimTtlMs ?? SESSION_SUGGESTION_DISPATCH_CLAIM_TTL_MS;
        if (row.dispatch_token &&
            row.dispatch_started_at !== null &&
            now - row.dispatch_started_at < claimTtlMs) {
            return { kind: "busy" };
        }
        if (row.dispatch_resolution && row.dispatch_resolution !== params.resolution) {
            return {
                kind: "mismatch",
                resolution: row.dispatch_resolution,
            };
        }
        const token = randomUUID();
        executeSqliteQuerySync(database.db, db
            .updateTable("session_suggestions")
            .set({
            dispatch_token: token,
            dispatch_started_at: now,
            dispatch_resolution: params.resolution,
        })
            .where("session_key", "=", sessionKey)
            .where("id", "=", params.id)
            .where("state", "=", "pending"));
        return { kind: "claimed", suggestion: toSuggestion(row), token };
    }, options);
}
export function releaseSessionSuggestionDispatch(scope, params) {
    const options = resolveDatabaseOptions(scope);
    const sessionKey = resolveSqliteScope(scope).sessionKey;
    return runOpenClawAgentWriteTransaction((database) => {
        assertSessionInstance(database, sessionKey, params.expectedSessionId);
        const result = executeSqliteQuerySync(database.db, suggestionDb(database)
            .updateTable("session_suggestions")
            .set({ dispatch_token: null, dispatch_started_at: null, dispatch_resolution: null })
            .where("session_key", "=", sessionKey)
            .where("id", "=", params.id)
            .where("state", "=", "pending")
            .where("dispatch_token", "=", params.token));
        return (result.numAffectedRows ?? 0n) > 0n;
    }, options);
}
export function finalizeSessionSuggestionClaim(scope, params) {
    const options = resolveDatabaseOptions(scope);
    const sessionKey = resolveSqliteScope(scope).sessionKey;
    return runOpenClawAgentWriteTransaction((database) => {
        assertSessionInstance(database, sessionKey, params.expectedSessionId);
        const db = suggestionDb(database);
        const row = executeSqliteQueryTakeFirstSync(database.db, db
            .selectFrom("session_suggestions")
            .select(["id", "author_id", "author_label", "text", "created_at", "state"])
            .where("session_key", "=", sessionKey)
            .where("id", "=", params.id)
            .where("state", "=", "pending")
            .where("dispatch_token", "=", params.token));
        if (!row) {
            return null;
        }
        const updated = executeSqliteQuerySync(database.db, db
            .updateTable("session_suggestions")
            .set({
            state: params.state,
            dispatch_token: null,
            dispatch_started_at: null,
            dispatch_resolution: null,
        })
            .where("session_key", "=", sessionKey)
            .where("id", "=", params.id)
            .where("state", "=", "pending")
            .where("dispatch_token", "=", params.token));
        if ((updated.numAffectedRows ?? 0n) === 0n) {
            return null;
        }
        pruneResolvedSessionSuggestions(database, sessionKey);
        return { ...toSuggestion(row), state: params.state };
    }, options);
}
