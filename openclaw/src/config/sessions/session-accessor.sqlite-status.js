import { executeSqliteQuerySync, getNodeSqliteKysely } from "../../infra/kysely-sync.js";
import { projectSqliteSessionOwner, } from "./session-accessor.sqlite-owner-projection.js";
import { hasValidSessionEntryIdentity, parseSqliteSessionEntryRecord, } from "./session-entry-json.js";
import { projectCanonicalSessionEntryShape } from "./store-entry-shape.js";
export function normalizeStatus(value) {
    return value === "running" ||
        value === "done" ||
        value === "failed" ||
        value === "killed" ||
        value === "timeout"
        ? value
        : null;
}
export { hasValidSessionEntryIdentity };
export function parseSessionEntryJson(row) {
    const record = parseSqliteSessionEntryRecord(row);
    return record ? projectSqliteSessionOwner(projectCanonicalSessionEntryShape(record), row) : null;
}
export function readSessionEntriesByStatus(database, statuses, sessionKeys) {
    const selectedStatuses = [...new Set(statuses)];
    const selectedSessionKeys = sessionKeys ? [...new Set(sessionKeys)] : undefined;
    if (selectedStatuses.length === 0 || selectedSessionKeys?.length === 0) {
        return [];
    }
    const db = getNodeSqliteKysely(database.db);
    let query = db.selectFrom("session_nodes").selectAll().where("status", "in", selectedStatuses);
    if (selectedSessionKeys) {
        query = query.where("session_key", "in", selectedSessionKeys);
    }
    return executeSqliteQuerySync(database.db, query)
        .rows.flatMap((row) => {
        const entry = parseSessionEntryJson(row);
        return entry ? [{ entry, sessionKey: row.session_key }] : [];
    })
        .toSorted((a, b) => a.sessionKey.localeCompare(b.sessionKey));
}
