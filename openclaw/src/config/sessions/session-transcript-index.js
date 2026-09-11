import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../../infra/kysely-sync.js";
import { visitSessionTranscriptProjection, extractTranscriptIndexEntry, hasTranscriptMessage, hasUnclassifiedSessionTranscriptEvents, shouldProjectActiveEvent, transcriptEventContextEligibility, } from "./session-transcript-projection-rebuild.js";
import { isCanonicalSessionTranscriptEntry, isSessionTranscriptLeafControl, isSessionTranscriptSideAppendEntry, parseSessionTranscriptTreeEntry, } from "./transcript-tree.js";
// FTS rebuilds cost about 60 ms per 1,000 events/1 MiB on dev hardware; cap synchronous
// work near a 250 ms event-loop stall and leave larger projections to the reconcile worker.
export const SYNC_REBUILD_MAX_ROWS = 4000;
export const SYNC_REBUILD_MAX_BYTES = 4 * 1024 * 1024;
function getIndexKysely(db) {
    return getNodeSqliteKysely(db);
}
/** Size the old projection and incoming rows before their owning transaction mutates either. */
export function shouldRebuildSessionTranscriptIndexSynchronously(db, sessionId, events = []) {
    if (events.length > SYNC_REBUILD_MAX_ROWS) {
        return false;
    }
    const stored = executeSqliteQueryTakeFirstSync(db, getIndexKysely(db)
        .selectFrom("transcript_events")
        .select((eb) => [
        eb.fn.countAll().as("event_count"),
        eb.fn.sum(eb.fn("octet_length", ["event_json"])).as("event_bytes"),
    ])
        .where("session_id", "=", sessionId));
    if ((stored?.event_count ?? 0) + events.length > SYNC_REBUILD_MAX_ROWS) {
        return false;
    }
    let bytes = stored?.event_bytes ?? 0;
    if (bytes > SYNC_REBUILD_MAX_BYTES) {
        return false;
    }
    for (const event of events) {
        bytes += Buffer.byteLength(JSON.stringify(event), "utf8");
        if (bytes > SYNC_REBUILD_MAX_BYTES) {
            return false;
        }
    }
    return true;
}
function readSessionTranscriptProjectionState(db, sessionId) {
    const row = executeSqliteQueryTakeFirstSync(db, getIndexKysely(db)
        .selectFrom("session_transcript_index_state")
        .select([
        "active_event_count",
        "active_message_count",
        "indexed_seq",
        "leaf_event_id",
        "needs_rebuild",
    ])
        .where("session_id", "=", sessionId));
    if (!row) {
        return undefined;
    }
    return {
        activeEventCount: row.active_event_count,
        activeMessageCount: row.active_message_count,
        indexedSeq: row.indexed_seq,
        leafEventId: row.leaf_event_id,
        needsRebuild: row.needs_rebuild !== 0,
    };
}
export function sessionTranscriptIndexNeedsReconcile(db, sessionId) {
    const latest = executeSqliteQueryTakeFirstSync(db, getIndexKysely(db)
        .selectFrom("transcript_events")
        .select("seq")
        .where("session_id", "=", sessionId)
        .orderBy("seq", "desc")
        .limit(1));
    if (!latest) {
        return false;
    }
    const state = readSessionTranscriptProjectionState(db, sessionId);
    return (!state ||
        state.needsRebuild ||
        state.indexedSeq !== latest.seq ||
        hasUnclassifiedSessionTranscriptEvents(db, sessionId));
}
function writeWatermark(db, sessionId, watermark, now) {
    executeSqliteQuerySync(db, getIndexKysely(db)
        .insertInto("session_transcript_index_state")
        .values({
        session_id: sessionId,
        active_event_count: watermark.activeEventCount,
        active_message_count: watermark.activeMessageCount,
        indexed_seq: watermark.indexedSeq,
        leaf_event_id: watermark.leafEventId,
        needs_rebuild: watermark.needsRebuild ? 1 : 0,
        updated_at: now,
    })
        .onConflict((conflict) => conflict.column("session_id").doUpdateSet({
        active_event_count: watermark.activeEventCount,
        active_message_count: watermark.activeMessageCount,
        indexed_seq: watermark.indexedSeq,
        leaf_event_id: watermark.leafEventId,
        needs_rebuild: watermark.needsRebuild ? 1 : 0,
        updated_at: now,
    })));
    return watermark;
}
function insertActiveEventRow(db, params) {
    executeSqliteQuerySync(db, getIndexKysely(db).insertInto("session_transcript_active_events").values({
        session_id: params.sessionId,
        active_position: params.activePosition,
        context_eligible: params.contextEligible,
        event_seq: params.eventSeq,
        message_position: params.messagePosition,
    }));
}
function deleteActiveEventRows(db, sessionId) {
    executeSqliteQuerySync(db, getIndexKysely(db)
        .deleteFrom("session_transcript_active_events")
        .where("session_id", "=", sessionId));
}
function insertFtsRow(db, sessionId, entry) {
    executeSqliteQuerySync(db, getIndexKysely(db).insertInto("session_transcript_fts").values({
        text: entry.text,
        session_id: sessionId,
        message_id: entry.messageId,
        role: entry.role,
        // FTS5 aux columns are typeless; the local insert type preserves the
        // numeric timestamp SQLite stores while generated readers stay strings.
        timestamp: entry.timestamp,
    }));
}
function deleteFtsRows(db, sessionId) {
    // session_id is UNINDEXED in FTS5, so this scans the index; transcript
    // deletion and rebuilds are rare lifecycle events.
    executeSqliteQuerySync(db, getIndexKysely(db).deleteFrom("session_transcript_fts").where("session_id", "=", sessionId));
}
/**
 * In-transaction batch appender. Forward-indexes the event when it
 * unambiguously extends the active branch and marks the session for rebuild
 * otherwise. Runs inside the same write transaction as the event insert, so
 * the index can never lag or tear relative to committed transcript rows.
 * Retain only within a synchronous batch whose source cannot mutate this session.
 */
export function createTranscriptIndexAppenderInTransaction(db, sessionId) {
    let watermark = readSessionTranscriptProjectionState(db, sessionId);
    let hasUnclassifiedEvents;
    return (params) => {
        if (!watermark) {
            if (params.seq !== 0) {
                // Pre-existing rows without index state (e.g. doctor-migrated
                // transcripts): stay unindexed until reconcile rebuilds the session.
                return true;
            }
            watermark = applyForwardIndex(db, sessionId, params, {
                activeEventCount: 0,
                activeMessageCount: 0,
                indexedSeq: -1,
                leafEventId: null,
                needsRebuild: false,
            });
            return false;
        }
        if (watermark.needsRebuild) {
            return true;
        }
        if (params.seq !== watermark.indexedSeq + 1 ||
            (hasUnclassifiedEvents ??= hasUnclassifiedSessionTranscriptEvents(db, sessionId))) {
            // Out-of-band or older writers left incomplete projection facts. Once checked,
            // this batch's own forward rows all carry an explicit context classification.
            watermark = markSessionTranscriptIndexDirtyInTransaction(db, sessionId);
            return true;
        }
        if (isSessionTranscriptLeafControl(params.event) ||
            isSessionTranscriptSideAppendEntry(params.event)) {
            // Leaf controls repoint the active branch and side appends attach off
            // the main chain; the visible path must be re-resolved rather than
            // guessed at append time.
            watermark = markSessionTranscriptIndexDirtyInTransaction(db, sessionId);
            return true;
        }
        const isCanonicalEvent = isCanonicalSessionTranscriptEntry(params.event);
        if (isCanonicalEvent && watermark.leafEventId === null && watermark.activeEventCount > 0) {
            // A canonical tree supersedes legacy flat message rows. Re-resolve once
            // instead of retaining rows that are no longer on the selected path.
            watermark = markSessionTranscriptIndexDirtyInTransaction(db, sessionId);
            return true;
        }
        const treeEntry = parseSessionTranscriptTreeEntry(params.event);
        if (!isCanonicalEvent &&
            watermark.leafEventId !== null &&
            shouldProjectActiveEvent(params.event)) {
            // A noncanonical row after a tracked tree cursor may be a flat fallback or
            // an opaque append ancestor. Only the full resolver can decide visibility.
            watermark = markSessionTranscriptIndexDirtyInTransaction(db, sessionId);
            return true;
        }
        if (treeEntry && treeEntry.parentId !== watermark.leafEventId) {
            watermark = markSessionTranscriptIndexDirtyInTransaction(db, sessionId);
            return true;
        }
        watermark = applyForwardIndex(db, sessionId, params, watermark);
        return false;
    };
}
function applyForwardIndex(db, sessionId, params, watermark) {
    const entry = extractTranscriptIndexEntry(params.event, params.createdAt);
    if (entry) {
        insertFtsRow(db, sessionId, entry);
    }
    const projectsActiveEvent = shouldProjectActiveEvent(params.event);
    const projectsMessage = projectsActiveEvent && hasTranscriptMessage(params.event);
    if (projectsActiveEvent) {
        insertActiveEventRow(db, {
            activePosition: watermark.activeEventCount,
            contextEligible: transcriptEventContextEligibility(params.event),
            eventSeq: params.seq,
            messagePosition: projectsMessage ? watermark.activeMessageCount : null,
            sessionId,
        });
    }
    // Mirror scanSessionTranscriptTree's leaf advancement: canonical entries
    // (parent-linked or parentless) become the tip the next append chains to;
    // headers and unknown control rows leave the tip untouched.
    const advancesLeaf = params.eventId !== null && isCanonicalSessionTranscriptEntry(params.event);
    return writeWatermark(db, sessionId, {
        activeEventCount: watermark.activeEventCount + (projectsActiveEvent ? 1 : 0),
        activeMessageCount: watermark.activeMessageCount + (projectsMessage ? 1 : 0),
        indexedSeq: params.seq,
        leafEventId: advancesLeaf ? params.eventId : watermark.leafEventId,
        needsRebuild: false,
    }, params.createdAt);
}
/** Marks one session for lazy rebuild without touching its FTS rows. */
export function markSessionTranscriptIndexDirtyInTransaction(db, sessionId) {
    const now = Date.now();
    const watermark = readSessionTranscriptProjectionState(db, sessionId);
    return writeWatermark(db, sessionId, {
        activeEventCount: watermark?.activeEventCount ?? 0,
        activeMessageCount: watermark?.activeMessageCount ?? 0,
        indexedSeq: watermark?.indexedSeq ?? -1,
        leafEventId: watermark?.leafEventId ?? null,
        needsRebuild: true,
    }, now);
}
/** In-transaction delete hook: drops index rows alongside transcript rows. */
export function deleteSessionTranscriptIndexInTransaction(db, sessionId) {
    deleteFtsRows(db, sessionId);
    deleteActiveEventRows(db, sessionId);
    executeSqliteQuerySync(db, getIndexKysely(db)
        .deleteFrom("session_transcript_index_state")
        .where("session_id", "=", sessionId));
}
/**
 * Rebuilds one session's index from its full event set: drops existing FTS
 * rows, indexes the resolved active branch, and resets the watermark to the
 * same append parent the accessor's next append will resolve.
 */
function rebuildSessionTranscriptIndexInTransaction(db, sessionId) {
    deleteFtsRows(db, sessionId);
    deleteActiveEventRows(db, sessionId);
    const projection = visitSessionTranscriptProjection(db, sessionId, {
        activeRow: (row) => insertActiveEventRow(db, { ...row, sessionId }),
        ftsRow: (entry) => insertFtsRow(db, sessionId, entry),
    });
    if (!projection) {
        return;
    }
    writeWatermark(db, sessionId, {
        activeEventCount: projection.activeEventCount,
        activeMessageCount: projection.activeMessageCount,
        indexedSeq: projection.sourceIndexedSeq,
        leafEventId: projection.leafEventId,
        needsRebuild: false,
    }, Date.now());
}
/** Rebuilds one lagging projection under its current write transaction. */
export function reconcileSessionTranscriptIndexInTransaction(db, sessionId) {
    const latest = executeSqliteQueryTakeFirstSync(db, getIndexKysely(db)
        .selectFrom("transcript_events")
        .select("seq")
        .where("session_id", "=", sessionId)
        .orderBy("seq", "desc")
        .limit(1));
    if (!latest) {
        deleteSessionTranscriptIndexInTransaction(db, sessionId);
        return false;
    }
    if (!sessionTranscriptIndexNeedsReconcile(db, sessionId)) {
        return false;
    }
    rebuildSessionTranscriptIndexInTransaction(db, sessionId);
    return true;
}
/**
 * Sessions whose index needs reconcile work: flagged rebuilds, transcripts
 * that gained rows without index state (doctor imports), and watermarks
 * behind the newest row. Ordered for deterministic reconcile passes.
 */
export function listSessionsNeedingTranscriptIndexReconcile(db) {
    const kysely = getIndexKysely(db);
    const rows = executeSqliteQuerySync(db, kysely
        .selectFrom("session_windows")
        .innerJoin("transcript_events as latest", (join) => join
        .onRef("latest.session_id", "=", "session_windows.session_id")
        .on((eb) => eb("latest.seq", "=", eb
        .selectFrom("transcript_events as candidate")
        .select("candidate.seq")
        .whereRef("candidate.session_id", "=", "session_windows.session_id")
        .orderBy("candidate.seq", "desc")
        .limit(1))))
        .leftJoin("session_transcript_index_state as st", "st.session_id", "session_windows.session_id")
        .select("session_windows.session_id")
        .where((eb) => eb.or([
        eb(eb.fn.coalesce("st.needs_rebuild", eb.val(1)), "!=", 0),
        eb("latest.seq", ">", eb.fn.coalesce("st.indexed_seq", eb.val(-1))),
        eb.exists(eb
            .selectFrom("session_transcript_active_events as pending")
            .select("pending.session_id")
            .whereRef("pending.session_id", "=", "session_windows.session_id")
            .where("pending.context_eligible", "is", null)),
    ]))
        // The transcript PK makes the correlated latest-row lookup one index seek per session.
        // Grouping transcript_events here made every healthy search rescan the entire history.
        .orderBy("session_windows.session_id")).rows;
    return rows.flatMap((row) => (typeof row.session_id === "string" ? [row.session_id] : []));
}
/** Drops index rows for sessions whose transcript rows are gone. */
export function deleteOrphanedTranscriptIndexRowsInTransaction(db) {
    const kysely = getIndexKysely(db);
    executeSqliteQuerySync(db, kysely
        .deleteFrom("session_transcript_active_events")
        .where("session_id", "not in", kysely.selectFrom("transcript_events").select("session_id").distinct()));
    executeSqliteQuerySync(db, kysely
        .deleteFrom("session_transcript_fts")
        .where("session_id", "not in", kysely.selectFrom("transcript_events").select("session_id").distinct()));
    executeSqliteQuerySync(db, kysely
        .deleteFrom("session_transcript_index_state")
        .where("session_id", "not in", kysely.selectFrom("transcript_events").select("session_id").distinct()));
}
