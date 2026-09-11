import { sql } from "kysely";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../../infra/kysely-sync.js";
import { runSqliteDeferredTransactionSync } from "../../infra/sqlite-transaction.js";
import { readSqliteTranscriptStoreBatches } from "./session-accessor.sqlite-scope.js";
const SESSION_TITLE_PROBE_MESSAGES = 20;
function getTitleProbeKysely(database) {
    return getNodeSqliteKysely(database.db);
}
function parseEventType(eventJson) {
    if (!eventJson) {
        return undefined;
    }
    try {
        const event = JSON.parse(eventJson);
        return typeof event.type === "string" ? event.type : undefined;
    }
    catch {
        return undefined;
    }
}
function sqliteTranscriptBoundaryEventType() {
    return /* kysely-allow-raw: boundary type lives inside canonical transcript JSON. */ sql `json_extract(boundary_event.event_json, '$.type')`;
}
function readTitleProbeChunk(database, sessionIds) {
    const db = getTitleProbeKysely(database);
    const rows = runSqliteDeferredTransactionSync(database.db, () => executeSqliteQuerySync(database.db, db
        .selectFrom("session_windows as window")
        .leftJoin("session_transcript_index_state as state", "state.session_id", "window.session_id")
        .leftJoin("transcript_rewrite_watermarks as rewrite", "rewrite.session_id", "window.session_id")
        .leftJoin("session_transcript_active_events as active", (join) => join
        .onRef("active.session_id", "=", "window.session_id")
        .on("active.message_position", "is not", null)
        .on((eb) => eb.or([
        eb("active.message_position", "<", SESSION_TITLE_PROBE_MESSAGES),
        eb("active.message_position", ">=", eb("state.active_message_count", "-", SESSION_TITLE_PROBE_MESSAGES)),
    ])))
        .leftJoin("transcript_events as event", (join) => join
        .onRef("event.session_id", "=", "active.session_id")
        .onRef("event.seq", "=", "active.event_seq"))
        .select((eb) => [
        "window.session_id",
        "state.active_message_count",
        "state.indexed_seq",
        "state.needs_rebuild",
        "rewrite.generation",
        "active.message_position",
        "event.event_json",
        eb
            .selectFrom("transcript_events as latest")
            .select("latest.seq")
            .whereRef("latest.session_id", "=", "window.session_id")
            .orderBy("latest.seq", "desc")
            .limit(1)
            .as("latest_seq"),
        eb
            .selectFrom("session_transcript_active_events as boundary")
            .innerJoin("transcript_events as boundary_event", (join) => join
            .onRef("boundary_event.session_id", "=", "boundary.session_id")
            .onRef("boundary_event.seq", "=", "boundary.event_seq"))
            .select("boundary_event.event_json")
            .whereRef("boundary.session_id", "=", "window.session_id")
            .where("boundary.message_position", "is", null)
            // excluding latest-reset sessions prevents pre-reset text from leaking.
            .where(sqliteTranscriptBoundaryEventType(), "in", ["reset", "compaction"])
            .orderBy("boundary.active_position", "desc")
            .limit(1)
            .as("latest_boundary_json"),
    ])
        .where("window.session_id", "in", sessionIds)
        .orderBy("window.session_id", "asc")
        .orderBy("active.message_position", "asc")).rows, { databaseLabel: database.path, operationLabel: "sessions.list.title-probes" });
    const probes = new Map();
    for (const row of rows) {
        const emptyTranscript = row.latest_seq === null;
        const projectionCurrent = row.needs_rebuild === 0 && row.indexed_seq === row.latest_seq;
        if ((!emptyTranscript && !projectionCurrent) ||
            parseEventType(row.latest_boundary_json) === "reset") {
            continue;
        }
        const totalMessages = row.active_message_count ?? 0;
        const probe = probes.get(row.session_id) ?? {
            generation: row.generation ?? null,
            head: [],
            maxSeq: row.latest_seq ?? null,
            tail: [],
            totalMessages,
        };
        if (row.event_json !== null && row.message_position !== null) {
            const event = {
                event: JSON.parse(row.event_json),
                seq: row.message_position + 1,
            };
            if (row.message_position < SESSION_TITLE_PROBE_MESSAGES) {
                probe.head.push(event);
            }
            if (row.message_position >= totalMessages - SESSION_TITLE_PROBE_MESSAGES) {
                probe.tail.push(event);
            }
        }
        probes.set(row.session_id, probe);
    }
    return probes;
}
/** Reads bounded title probes in one statement per opened store (chunked for SQLite limits). */
export function readSessionTranscriptTitleProbeBatch(scopes) {
    return readSqliteTranscriptStoreBatches(scopes, readTitleProbeChunk);
}
