import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../infra/kysely-sync.js";
import { ensureColumn, tableExists, tableHasColumn } from "./openclaw-state-db-schema-helpers.js";
import { SESSION_WATCH_PROVENANCE_AMBIENT_GROUP, SESSION_WATCH_PROVENANCE_EXPLICIT, } from "./session-watch-cursor-provenance.js";
const SESSION_WATCH_PROVENANCE_SCHEMA_VERSION = 4;
const LEGACY_AMBIENT_GROUP_WATCH_MARKER_PREFIX = "ambient-group-watch:";
const SESSION_WATCH_PROVENANCE_COLUMN_SQL = `provenance TEXT NOT NULL DEFAULT '${SESSION_WATCH_PROVENANCE_EXPLICIT}' ` +
    `CHECK (provenance IN ('${SESSION_WATCH_PROVENANCE_EXPLICIT}', '${SESSION_WATCH_PROVENANCE_AMBIENT_GROUP}'))`;
function getSessionWatchCursorKysely(db) {
    return getNodeSqliteKysely(db);
}
function hasLegacyAmbientWatchSentinels(db) {
    if (!tableExists(db, "session_watch_cursors")) {
        return false;
    }
    return (executeSqliteQueryTakeFirstSync(db, getSessionWatchCursorKysely(db)
        .selectFrom("session_watch_cursors")
        .select("watcher_session_key")
        .where("watcher_session_key", "like", `${LEGACY_AMBIENT_GROUP_WATCH_MARKER_PREFIX}%`)
        .limit(1)) !== undefined);
}
export function needsSessionWatchCursorProvenanceMigration(db, userVersion) {
    if (!tableExists(db, "session_watch_cursors")) {
        return false;
    }
    return (userVersion < SESSION_WATCH_PROVENANCE_SCHEMA_VERSION ||
        !tableHasColumn(db, "session_watch_cursors", "provenance") ||
        hasLegacyAmbientWatchSentinels(db));
}
function decodeLegacyAmbientWatchMarkerKey(markerKey) {
    const encoded = markerKey.slice(LEGACY_AMBIENT_GROUP_WATCH_MARKER_PREFIX.length);
    if (!encoded || encoded.length % 2 !== 0 || !/^[0-9a-f]+$/.test(encoded)) {
        return undefined;
    }
    try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(encoded, "hex"));
    }
    catch {
        return undefined;
    }
}
export function migrateSessionWatchCursorProvenance(db) {
    if (!tableExists(db, "session_watch_cursors")) {
        return { addedColumn: false, migratedAmbientWatches: 0, removedLegacySentinels: 0 };
    }
    const addedColumn = ensureColumn(db, "session_watch_cursors", SESSION_WATCH_PROVENANCE_COLUMN_SQL);
    const kysely = getSessionWatchCursorKysely(db);
    const legacyMarkers = executeSqliteQuerySync(db, kysely
        .selectFrom("session_watch_cursors")
        .select(["watcher_session_key", "target_session_key", "updated_at"])
        .where("watcher_session_key", "like", `${LEGACY_AMBIENT_GROUP_WATCH_MARKER_PREFIX}%`)).rows;
    let migratedAmbientWatches = 0;
    for (const marker of legacyMarkers) {
        const watcherSessionKey = decodeLegacyAmbientWatchMarkerKey(marker.watcher_session_key);
        if (watcherSessionKey) {
            // Startup and doctor callers hold BEGIN IMMEDIATE across this migration,
            // so the paired timestamp read and update cannot lose a concurrent write.
            const watch = executeSqliteQueryTakeFirstSync(db, kysely
                .selectFrom("session_watch_cursors")
                .select("updated_at")
                .where("watcher_session_key", "=", watcherSessionKey)
                .where("target_session_key", "=", marker.target_session_key));
            if (watch) {
                const promoted = executeSqliteQuerySync(db, kysely
                    .updateTable("session_watch_cursors")
                    .set({
                    provenance: SESSION_WATCH_PROVENANCE_AMBIENT_GROUP,
                    updated_at: Math.max(watch.updated_at, marker.updated_at),
                })
                    .where("watcher_session_key", "=", watcherSessionKey)
                    .where("target_session_key", "=", marker.target_session_key));
                migratedAmbientWatches += Number(promoted.numAffectedRows ?? 0n);
            }
        }
        executeSqliteQuerySync(db, kysely
            .deleteFrom("session_watch_cursors")
            .where("watcher_session_key", "=", marker.watcher_session_key)
            .where("target_session_key", "=", marker.target_session_key));
    }
    return {
        addedColumn,
        migratedAmbientWatches,
        removedLegacySentinels: legacyMarkers.length,
    };
}
