import { getCodeModeSourceAppend } from "../../agents/transcript-code-mode-source.js";
import { redactTranscriptMessage } from "../../agents/transcript-redact.js";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, } from "../../infra/kysely-sync.js";
import { redactSecrets } from "../../logging/redact.js";
import { canonicalizePersistedUserMessageMedia } from "../../media/media-facts.js";
import { deferOpenClawAgentPostCommitPublication, } from "../../state/openclaw-agent-db.js";
import { findTranscriptEventInDatabase, loadTranscriptEventsFromDatabase, readTranscriptEventId, readTranscriptEventMessage, } from "./session-accessor.sqlite-read.js";
import { getSessionKysely } from "./session-accessor.sqlite-scope.js";
import { advanceTranscriptMutationAtInTransaction, deleteTranscriptEventsInTransaction, ensureTranscriptGenerationInTransaction, ensureTranscriptSessionRoot, readTranscriptGenerationInTransaction, readTranscriptMutationStateInTransaction, readNextTranscriptSeq, rotateTranscriptGenerationInTransaction, touchTranscriptMutationInTransaction, upsertTranscriptSessionWindowInTransaction, } from "./session-accessor.sqlite-transcript-state.js";
import { createTranscriptIndexAppenderInTransaction, deleteSessionTranscriptIndexInTransaction, markSessionTranscriptIndexDirtyInTransaction, reconcileSessionTranscriptIndexInTransaction, shouldRebuildSessionTranscriptIndexSynchronously, } from "./session-transcript-index.js";
import { startSessionTranscriptIndexReconcile } from "./session-transcript-reconcile.js";
import { createSessionTranscriptHeader } from "./transcript-header.js";
import { isSessionTranscriptLeafControl, parseSessionTranscriptTreeEntry, } from "./transcript-tree.js";
import { resolveVisibleTranscriptAppendParentId } from "./transcript-visible-events.js";
export function appendTranscriptEventInTransaction(database, scope, event, options = {}) {
    return appendTranscriptEvent(database, scope, event, options);
}
function appendTranscriptEvent(database, scope, event, options, cursor = {}) {
    const persistedEvent = canonicalizeTranscriptEventMedia(event);
    const db = getSessionKysely(database.db);
    const createdAt = readEventTimestamp(persistedEvent) ?? Date.now();
    if (cursor.initialized) {
        // Even rejected identities update window recency. Only root/generation setup
        // is shared by the synchronous batch; per-attempt writes stay in order.
        upsertTranscriptSessionWindowInTransaction(database, scope, createdAt);
    }
    else {
        ensureTranscriptSessionRoot(database, scope, createdAt, {
            allowStoredAlias: options.allowStoredAlias === true,
        });
        ensureTranscriptGenerationInTransaction(database, scope.sessionId);
        cursor.initialized = true;
    }
    const identity = readTranscriptEventIdentity(persistedEvent);
    if (identity && readTranscriptIdentityByEventId(database, scope.sessionId, identity.eventId)) {
        return false;
    }
    const idempotencyKeyOwner = identity?.messageIdempotencyKey
        ? readIdempotencyKeyOwner(database, scope.sessionId, identity.messageIdempotencyKey)
        : undefined;
    if (idempotencyKeyOwner && options.idempotencyKeyMode === "dedupe") {
        return false;
    }
    const seq = cursor.nextSeq ?? readNextTranscriptSeq(database, scope.sessionId);
    executeSqliteQuerySync(database.db, db.insertInto("transcript_events").values({
        session_id: scope.sessionId,
        seq,
        event_json: JSON.stringify(persistedEvent),
        created_at: createdAt,
    }));
    cursor.nextSeq = seq + 1;
    if (options.touchMutation !== false) {
        touchTranscriptMutationInTransaction(database, scope.sessionId);
    }
    cursor.appendToIndex ??= createTranscriptIndexAppenderInTransaction(database.db, scope.sessionId);
    const projectionNeedsRebuild = cursor.appendToIndex({
        seq,
        event: persistedEvent,
        eventId: identity?.eventId ?? null,
        createdAt,
    });
    if (projectionNeedsRebuild) {
        options.onProjectionReconcileNeeded?.();
    }
    if (identity) {
        // Replayed copies take ownership so later retries resolve on the active branch.
        // scan-assistant preserves a colliding user's ownership instead.
        if (idempotencyKeyOwner && options.idempotencyKeyMode === "relocate-owner") {
            executeSqliteQuerySync(database.db, db
                .updateTable("transcript_event_identities")
                .set({ message_idempotency_key: null })
                .where("session_id", "=", scope.sessionId)
                .where("event_id", "=", idempotencyKeyOwner.eventId));
        }
        const indexedMessageIdempotencyKey = idempotencyKeyOwner && options.idempotencyKeyMode !== "relocate-owner"
            ? undefined
            : identity.messageIdempotencyKey;
        executeSqliteQuerySync(database.db, db
            .insertInto("transcript_event_identities")
            .values({
            session_id: scope.sessionId,
            event_id: identity.eventId,
            seq,
            event_type: identity.eventType,
            parent_id: identity.parentId,
            message_idempotency_key: indexedMessageIdempotencyKey,
            created_at: createdAt,
        })
            .onConflict((conflict) => conflict.columns(["session_id", "event_id"]).doNothing()));
    }
    scheduleTranscriptProjectionReconcile(database, scope.sessionId, projectionNeedsRebuild, options);
    return true;
}
function scheduleTranscriptProjectionReconcile(database, sessionId, projectionNeedsRebuild, options) {
    if (!projectionNeedsRebuild || options.scheduleProjectionReconcile === false) {
        return;
    }
    // Dirty state is durable: a missed post-commit kick is recovered by startup/search reconciliation.
    deferOpenClawAgentPostCommitPublication(database, () => startSessionTranscriptIndexReconcile({
        agentId: database.agentId,
        path: database.path,
        preferredSessionId: sessionId,
    }));
}
export function appendTranscriptEventsInTransaction(database, scope, events, options = {}) {
    let appended = 0;
    let projectionNeedsRebuild = false;
    // Prepared arrays and the import spool cannot mutate the destination between
    // rows. Sequence and projection facts belong only to this synchronous batch.
    const cursor = {};
    const iterator = events[Symbol.iterator]();
    const appendOptions = {
        ...options,
        onProjectionReconcileNeeded: () => {
            projectionNeedsRebuild = true;
        },
        scheduleProjectionReconcile: false,
        touchMutation: false,
    };
    try {
        let next = iterator.next();
        while (!next.done) {
            const inserted = appendTranscriptEvent(database, scope, next.value, appendOptions, cursor);
            if (inserted) {
                appended += 1;
            }
            // Streaming imports acknowledge only inserted rows in their byte-dedupe
            // spool; ordinary array iterators ignore this feedback.
            next = iterator.next(inserted);
        }
    }
    catch (error) {
        try {
            iterator.return?.();
        }
        catch {
            // Preserve the append error if iterator cleanup also fails.
        }
        throw error;
    }
    if (appended > 0) {
        if (options.touchMutation !== false) {
            touchTranscriptMutationInTransaction(database, scope.sessionId);
        }
        scheduleTranscriptProjectionReconcile(database, scope.sessionId, projectionNeedsRebuild, options);
    }
    return appended;
}
function appendTranscriptEventRowInTransaction(database, scope, event, seq, state, createdAtOverride) {
    const persistedEvent = canonicalizeTranscriptEventMedia(event);
    const db = getSessionKysely(database.db);
    const createdAt = createdAtOverride ?? readEventTimestamp(persistedEvent) ?? Date.now();
    const identity = readTranscriptEventIdentity(persistedEvent);
    if (identity && state.seenEventIds.has(identity.eventId)) {
        return false;
    }
    executeSqliteQuerySync(database.db, db.insertInto("transcript_events").values({
        session_id: scope.sessionId,
        seq,
        event_json: JSON.stringify(persistedEvent),
        created_at: createdAt,
    }));
    const appendToIndex = createTranscriptIndexAppenderInTransaction(database.db, scope.sessionId);
    appendToIndex({
        seq,
        event: persistedEvent,
        eventId: identity?.eventId ?? null,
        createdAt,
    });
    if (!identity) {
        return true;
    }
    state.seenEventIds.add(identity.eventId);
    const indexedMessageIdempotencyKey = identity.messageIdempotencyKey &&
        !state.seenMessageIdempotencyKeys.has(identity.messageIdempotencyKey)
        ? identity.messageIdempotencyKey
        : undefined;
    if (indexedMessageIdempotencyKey) {
        state.seenMessageIdempotencyKeys.add(indexedMessageIdempotencyKey);
    }
    executeSqliteQuerySync(database.db, db.insertInto("transcript_event_identities").values({
        session_id: scope.sessionId,
        event_id: identity.eventId,
        seq,
        event_type: identity.eventType,
        parent_id: identity.parentId,
        message_idempotency_key: indexedMessageIdempotencyKey,
        created_at: createdAt,
    }));
    return true;
}
export function ensureTranscriptHeader(database, scope, cwd) {
    const db = getSessionKysely(database.db);
    const existing = executeSqliteQueryTakeFirstSync(database.db, db
        .selectFrom("transcript_events")
        .select("seq")
        .where("session_id", "=", scope.sessionId)
        .limit(1));
    if (existing) {
        return;
    }
    appendTranscriptEventInTransaction(database, scope, createSessionTranscriptHeader({ cwd, sessionId: scope.sessionId }));
}
export function readActiveTranscriptAppendParentId(database, sessionId) {
    const db = getSessionKysely(database.db);
    const latest = executeSqliteQueryTakeFirstSync(database.db, db
        .selectFrom("transcript_event_identities as ti")
        .innerJoin("transcript_events as te", (join) => join.onRef("te.session_id", "=", "ti.session_id").onRef("te.seq", "=", "ti.seq"))
        .select(["ti.event_type", "te.event_json"])
        .where("ti.session_id", "=", sessionId)
        .orderBy("ti.seq", "desc")
        .limit(1));
    if (!latest) {
        return null;
    }
    try {
        const event = JSON.parse(latest.event_json);
        const treeEntry = parseSessionTranscriptTreeEntry(event);
        if (!treeEntry) {
            return resolveVisibleTranscriptAppendParentId(loadTranscriptEventsFromDatabase(database, sessionId));
        }
        if (latest.event_type !== "leaf") {
            return treeEntry.appendParentId;
        }
        const leafReferencesKnown = treeEntry.leafId !== undefined &&
            transcriptTreeReferenceExists(database, sessionId, treeEntry.leafId) &&
            transcriptTreeReferenceExists(database, sessionId, treeEntry.appendParentId);
        if (isSessionTranscriptLeafControl(event) && leafReferencesKnown) {
            return treeEntry.appendParentId;
        }
    }
    catch {
        // Fall through to the tolerant full-tree resolver.
    }
    return resolveVisibleTranscriptAppendParentId(loadTranscriptEventsFromDatabase(database, sessionId));
}
function transcriptTreeReferenceExists(database, sessionId, eventId) {
    return (eventId === null || readTranscriptIdentityByEventId(database, sessionId, eventId) !== undefined);
}
export function replaceSqliteTranscriptEventsInTransaction(database, resolved, events, options = {}) {
    const rebuildSynchronously = events.length > 0 &&
        shouldRebuildSessionTranscriptIndexSynchronously(database.db, resolved.sessionId, events);
    const preservedTranscriptUpdatedAt = options.preserveSessionWindowRecency === true
        ? readTranscriptMutationStateInTransaction(database, resolved.sessionId).updatedAt
        : undefined;
    const previousGeneration = readTranscriptGenerationInTransaction(database, resolved.sessionId);
    const deleted = deleteTranscriptEventsInTransaction(database, resolved.sessionId);
    if (events.length === 0) {
        deleteSessionTranscriptIndexInTransaction(database.db, resolved.sessionId);
        if (deleted || previousGeneration) {
            rotateTranscriptGenerationInTransaction(database, resolved.sessionId);
            recordTranscriptReplacementMutation(database, resolved.sessionId, preservedTranscriptUpdatedAt);
        }
        return;
    }
    if (!deleted || options.preserveSessionWindowRecency !== true) {
        ensureTranscriptSessionRoot(database, resolved, readEventTimestamp(events[0]) ?? Date.now());
    }
    if (deleted || previousGeneration) {
        rotateTranscriptGenerationInTransaction(database, resolved.sessionId);
    }
    else {
        ensureTranscriptGenerationInTransaction(database, resolved.sessionId);
    }
    if (rebuildSynchronously) {
        deleteSessionTranscriptIndexInTransaction(database.db, resolved.sessionId);
    }
    else {
        // Preserve large old FTS rows; the dirty watermark hides them until worker reconciliation.
        markSessionTranscriptIndexDirtyInTransaction(database.db, resolved.sessionId);
    }
    let seq = 0;
    const seenEventIds = new Set();
    const seenMessageIdempotencyKeys = new Set();
    for (const [eventIndex, event] of events.entries()) {
        if (appendTranscriptEventRowInTransaction(database, resolved, event, seq, {
            seenEventIds,
            seenMessageIdempotencyKeys,
        }, options.createdAtByIndex?.[eventIndex])) {
            seq += 1;
        }
    }
    if (deleted || seq > 0) {
        recordTranscriptReplacementMutation(database, resolved.sessionId, preservedTranscriptUpdatedAt);
        if (rebuildSynchronously) {
            reconcileSessionTranscriptIndexInTransaction(database.db, resolved.sessionId);
        }
        else {
            scheduleTranscriptProjectionReconcile(database, resolved.sessionId, true, {});
        }
    }
}
function recordTranscriptReplacementMutation(database, sessionId, preservedUpdatedAt) {
    if (preservedUpdatedAt === undefined || preservedUpdatedAt === null) {
        touchTranscriptMutationInTransaction(database, sessionId);
        return;
    }
    // Maintenance rewrites must invalidate in-flight projections without making an old session
    // look newly active. A one-tick advance preserves ordering while changing the snapshot key.
    advanceTranscriptMutationAtInTransaction(database, sessionId, preservedUpdatedAt, {
        strictly: true,
    });
}
/** Rewrite existing transcript rows exactly, without append-time deduplication. */
export function rewriteSqliteTranscriptEventRowsInTransaction(database, resolved, rows) {
    if (rows.length === 0) {
        return;
    }
    const rebuildSynchronously = shouldRebuildSessionTranscriptIndexSynchronously(database.db, resolved.sessionId);
    const db = getSessionKysely(database.db);
    for (const row of rows) {
        const persistedEvent = canonicalizeTranscriptEventMedia(row.event);
        const result = executeSqliteQuerySync(database.db, db
            .updateTable("transcript_events")
            .set({ event_json: JSON.stringify(persistedEvent) })
            .where("session_id", "=", resolved.sessionId)
            .where("seq", "=", row.seq)
            .where("event_json", "=", row.expectedEventJson));
        if (result.numAffectedRows !== 1n) {
            throw new Error(`Transcript row ${resolved.sessionId}:${row.seq} changed before exact rewrite`);
        }
    }
    rotateTranscriptGenerationInTransaction(database, resolved.sessionId);
    touchTranscriptMutationInTransaction(database, resolved.sessionId);
    if (rebuildSynchronously) {
        deleteSessionTranscriptIndexInTransaction(database.db, resolved.sessionId);
        reconcileSessionTranscriptIndexInTransaction(database.db, resolved.sessionId);
    }
    else {
        markSessionTranscriptIndexDirtyInTransaction(database.db, resolved.sessionId);
        scheduleTranscriptProjectionReconcile(database, resolved.sessionId, true, {});
    }
}
// Text-only transcript repair: rewrites event_json for specific rows in place.
// Preserves seq, created_at, session_key, and session activity recency; rotates the transcript
// generation and rebuilds bounded projections immediately or defers large projections.
export function updateSqliteTranscriptEventJsonInTransaction(database, sessionId, updates) {
    if (updates.length === 0) {
        return;
    }
    const rebuildSynchronously = shouldRebuildSessionTranscriptIndexSynchronously(database.db, sessionId);
    const db = getSessionKysely(database.db);
    for (const { seq, eventJson } of updates) {
        executeSqliteQuerySync(database.db, db
            .updateTable("transcript_events")
            .set({ event_json: eventJson })
            .where("session_id", "=", sessionId)
            .where("seq", "=", seq));
    }
    rotateTranscriptGenerationInTransaction(database, sessionId);
    if (rebuildSynchronously) {
        deleteSessionTranscriptIndexInTransaction(database.db, sessionId);
        reconcileSessionTranscriptIndexInTransaction(database.db, sessionId);
    }
    else {
        markSessionTranscriptIndexDirtyInTransaction(database.db, sessionId);
    }
    // Minimally advance transcript_updated_at (prev+1), NOT to now. This is a one-time maintenance
    // rewrite: bumping to now would reorder legacy sessions to the top of every recency view
    // (sqlite-history.ts orders by transcript_updated_at). But the watermark must still change,
    // because it is the in-flight projection-rebuild worker's stale-snapshot key
    // (session-transcript-projection-rebuild.ts sourceSnapshotMatches) and seq is unchanged here;
    // leaving it identical would let a concurrent worker apply a stale pre-rewrite index. A null
    // watermark (session absent from recency views) has no recency to preserve, so touch to now.
    const currentUpdatedAt = readTranscriptMutationStateInTransaction(database, sessionId).updatedAt;
    if (currentUpdatedAt === null) {
        touchTranscriptMutationInTransaction(database, sessionId);
    }
    else {
        advanceTranscriptMutationAtInTransaction(database, sessionId, currentUpdatedAt, {
            strictly: true,
        });
    }
    scheduleTranscriptProjectionReconcile(database, sessionId, !rebuildSynchronously, {});
}
export function readTranscriptIdentityByEventId(database, sessionId, eventId) {
    const db = getSessionKysely(database.db);
    const row = executeSqliteQueryTakeFirstSync(database.db, db
        .selectFrom("transcript_event_identities")
        .select(["event_id", "parent_id", "seq"])
        .where("session_id", "=", sessionId)
        .where("event_id", "=", eventId));
    return row ? { eventId: row.event_id, parentId: row.parent_id, seq: row.seq } : undefined;
}
function readIdempotencyKeyOwner(database, sessionId, idempotencyKey) {
    const db = getSessionKysely(database.db);
    const row = executeSqliteQueryTakeFirstSync(database.db, db
        .selectFrom("transcript_event_identities")
        .select(["event_id", "seq"])
        .where("session_id", "=", sessionId)
        .where("message_idempotency_key", "=", idempotencyKey)
        .orderBy("seq", "desc")
        .limit(1));
    return row ? { eventId: row.event_id, seq: row.seq } : undefined;
}
function readTranscriptMessageByIdempotencyKey(database, scope, idempotencyKey) {
    const identity = readIdempotencyKeyOwner(database, scope.sessionId, idempotencyKey);
    return identity ? readTranscriptMessageByIdentity(database, scope, identity) : undefined;
}
export function readTranscriptMessageByScopedIdempotencyKey(database, scope, idempotencyKey, lookup) {
    if (lookup !== "scan-assistant") {
        return readTranscriptMessageByIdempotencyKey(database, scope, idempotencyKey);
    }
    const found = findTranscriptEventInDatabase(database, scope.sessionId, (event) => {
        const message = readTranscriptEventMessage(event);
        return message?.role === "assistant" && message.idempotencyKey === idempotencyKey;
    });
    if (!found) {
        return undefined;
    }
    const message = readTranscriptEventMessage(found.event);
    return message
        ? { messageId: readTranscriptEventId(found.event) ?? idempotencyKey, message }
        : undefined;
}
export function readTranscriptMessageByEventId(database, scope, eventId) {
    const identity = readTranscriptIdentityByEventId(database, scope.sessionId, eventId);
    return identity ? readTranscriptMessageByIdentity(database, scope, identity) : undefined;
}
function readTranscriptMessageByIdentity(database, scope, identity) {
    const db = getSessionKysely(database.db);
    const eventRow = executeSqliteQueryTakeFirstSync(database.db, db
        .selectFrom("transcript_events")
        .select(["event_json"])
        .where("session_id", "=", scope.sessionId)
        .where("seq", "=", identity.seq));
    if (!eventRow) {
        return undefined;
    }
    const event = JSON.parse(eventRow.event_json);
    return { messageId: identity.eventId, message: event.message };
}
function readTranscriptEventIdentity(event) {
    if (!event || typeof event !== "object" || Array.isArray(event)) {
        return undefined;
    }
    const record = event;
    const eventId = typeof record.id === "string" && record.id.trim() ? record.id.trim() : undefined;
    return eventId
        ? {
            eventId,
            eventType: typeof record.type === "string" ? record.type : null,
            parentId: typeof record.parentId === "string" ? record.parentId : null,
            messageIdempotencyKey: readMessageIdempotencyKey(record.message),
        }
        : undefined;
}
function canonicalizeTranscriptEventMedia(event) {
    if (!event || typeof event !== "object" || Array.isArray(event)) {
        return event;
    }
    const record = event;
    const message = record.message;
    if (record.type !== "message" ||
        !message ||
        typeof message !== "object" ||
        Array.isArray(message)) {
        return event;
    }
    const canonical = canonicalizePersistedUserMessageMedia(message);
    return canonical.changed ? { ...record, message: canonical.message } : event;
}
export function readMessageIdempotencyKey(message) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
        return null;
    }
    const value = message.idempotencyKey;
    return typeof value === "string" && value.trim() ? value.trim() : null;
}
function readEventTimestamp(event) {
    if (!event || typeof event !== "object" || Array.isArray(event)) {
        return undefined;
    }
    const value = event.timestamp;
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }
    if (typeof value !== "string" || !value.trim()) {
        return undefined;
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
}
export function redactTranscriptMessageForStorage(message, options) {
    return isTranscriptAgentMessage(message)
        ? redactTranscriptMessage(message, options.config, getCodeModeSourceAppend(options))
        : redactSecrets(message);
}
function isTranscriptAgentMessage(value) {
    return (typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        typeof value.role === "string");
}
