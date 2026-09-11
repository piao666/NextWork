import { sql } from "kysely";
import { readClosedTranscriptTurn, } from "../../config/sessions/session-accessor.js";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../../infra/kysely-sync.js";
import { ensureContextEngineTurnOutboxSchema } from "../../state/openclaw-agent-context-engine-turn-outbox-schema.js";
const RECOVERED_TURN_MAX_EVENTS = 20000;
const RECOVERED_TURN_MAX_BYTES = 8 * 1024 * 1024;
function outboxEnqueueSequence() {
    return /* kysely-allow-raw: SQLite's implicit rowid is the durable enqueue sequence for this table. */ sql `context_engine_turn_outbox.rowid`;
}
function oldestOutboxEnqueueSequence() {
    return /* kysely-allow-raw: Aggregate the closed implicit-rowid expression used for enqueue order. */ sql `MIN(context_engine_turn_outbox.rowid)`;
}
function outboxPayloadRequiresAdvancement() {
    // Blocked rows are terminal audit evidence, not retryable work. Keep them
    // inspectable without letting them hold later same-session turns behind them.
    return /* kysely-allow-raw: Payload state is owned by the closed outbox union above. */ sql `json_extract(context_engine_turn_outbox.payload_json, '$.state') IS NOT 'blocked'`;
}
export function isRetryableContextEngineTurnReadFailure(kind) {
    return kind === "projection-unavailable";
}
function outboxDb(database) {
    ensureContextEngineTurnOutboxSchema(database.db);
    return getNodeSqliteKysely(database.db);
}
function assertMatchingOutboxOwner(existing, params, advancementKey) {
    if (existing.engine_id !== params.engineId ||
        existing.owner_plugin_id !== (params.ownerPluginId ?? null)) {
        throw new Error(`context-engine advancement key collision: ${advancementKey}`);
    }
}
function writeContextEngineTurnOutboxPayload(params) {
    const db = outboxDb(params.database);
    const admission = params.payload.state === "admitted"
        ? params.payload.admission
        : params.payload.boundary.admission;
    const advancementKey = admission.logicalTurnId;
    const payloadJson = JSON.stringify(params.payload);
    const existing = executeSqliteQueryTakeFirstSync(params.database.db, db
        .selectFrom("context_engine_turn_outbox")
        .select(["engine_id", "owner_plugin_id", "payload_json"])
        .where("advancement_key", "=", advancementKey));
    if (existing) {
        assertMatchingOutboxOwner(existing, params, advancementKey);
        const existingPayload = JSON.parse(existing.payload_json);
        const transitionMatches = (params.payload.state === "accepted" &&
            existingPayload.state === "admitted" &&
            existingPayload.admission.entryId === admission.entryId) ||
            (params.payload.state === "blocked" &&
                existingPayload.state === "accepted" &&
                existingPayload.boundary.admission.entryId === admission.entryId &&
                existingPayload.boundary.terminal.entryId === params.payload.boundary.terminal.entryId) ||
            (params.payload.state === "ready" &&
                existingPayload.state === "accepted" &&
                existingPayload.boundary.admission.entryId === admission.entryId &&
                existingPayload.boundary.terminal.entryId === params.payload.boundary.terminal.entryId);
        if (transitionMatches) {
            executeSqliteQuerySync(params.database.db, db
                .updateTable("context_engine_turn_outbox")
                .set({
                attempt_count: 0,
                last_attempt_at: null,
                last_error: null,
                payload_json: payloadJson,
            })
                .where("advancement_key", "=", advancementKey));
            return;
        }
        if (existing.payload_json !== payloadJson) {
            throw new Error(`context-engine advancement key collision: ${advancementKey}`);
        }
        return;
    }
    executeSqliteQuerySync(params.database.db, db
        .insertInto("context_engine_turn_outbox")
        .values({
        advancement_key: advancementKey,
        engine_id: params.engineId,
        owner_plugin_id: params.ownerPluginId ?? null,
        session_id: admission.sessionId,
        payload_json: payloadJson,
        created_at: Date.now(),
        last_attempt_at: null,
        last_error: null,
    })
        .onConflict((conflict) => conflict.column("advancement_key").doNothing()));
}
export function enqueueContextEngineTurnIntent(params) {
    writeContextEngineTurnOutboxPayload({
        ...params,
        payload: {
            admission: params.admission,
            isHeartbeat: params.isHeartbeat,
            state: "admitted",
        },
    });
}
export function acceptContextEngineTurnIntent(params) {
    writeContextEngineTurnOutboxPayload({
        ...params,
        payload: {
            boundary: params.boundary,
            isHeartbeat: params.isHeartbeat,
            state: "accepted",
        },
    });
}
export function enqueueContextEngineTurnCommit(params) {
    writeContextEngineTurnOutboxPayload({
        ...params,
        payload: { ...params.payload, state: "ready" },
    });
}
export function blockContextEngineTurnIntent(params) {
    writeContextEngineTurnOutboxPayload({
        ...params,
        payload: {
            boundary: params.boundary,
            failure: params.failure,
            isHeartbeat: params.isHeartbeat,
            state: "blocked",
        },
    });
}
export function discardContextEngineTurnIntent(params) {
    const db = outboxDb(params.database);
    executeSqliteQuerySync(params.database.db, db
        .deleteFrom("context_engine_turn_outbox")
        .where("advancement_key", "=", params.admission.logicalTurnId)
        .where("engine_id", "=", params.engineId)
        .where("owner_plugin_id", params.ownerPluginId ? "=" : "is", params.ownerPluginId ?? null));
}
export function recoverContextEngineTurnOutbox(params) {
    const db = outboxDb(params.database);
    const rows = executeSqliteQuerySync(params.database.db, db
        .selectFrom("context_engine_turn_outbox")
        .select(["advancement_key", "payload_json"])
        .where("engine_id", "=", params.engineId)
        .where("owner_plugin_id", params.ownerPluginId ? "=" : "is", params.ownerPluginId ?? null)
        .where("session_id", "=", params.sessionId)
        .orderBy(outboxEnqueueSequence(), "asc")).rows;
    for (const row of rows) {
        const payload = JSON.parse(row.payload_json);
        if (payload.state === "ready") {
            continue;
        }
        if (payload.state === "blocked") {
            params.warn(`[context-engine] durable turn advancement is blocked: ${row.advancement_key}: transcript range is ${payload.failure}`);
            continue;
        }
        if (payload.state === "admitted") {
            // Admission proves provider dispatch only. Without the host-owned accepted
            // transition, later descendants may belong to a rejected fallback attempt.
            discardContextEngineTurnIntent({
                admission: payload.admission,
                database: params.database,
                engineId: params.engineId,
                ownerPluginId: params.ownerPluginId,
            });
            continue;
        }
        const closedTurn = readClosedTranscriptTurn({
            boundary: payload.boundary,
            maxEvents: RECOVERED_TURN_MAX_EVENTS,
            maxBytes: RECOVERED_TURN_MAX_BYTES,
        });
        if (closedTurn.kind !== "ok") {
            if (isRetryableContextEngineTurnReadFailure(closedTurn.kind)) {
                params.warn(`[context-engine] durable turn recovery remains queued: ${row.advancement_key}: transcript range is ${closedTurn.kind}`);
                continue;
            }
            params.warn(`[context-engine] blocked unrecoverable turn advancement: ${row.advancement_key}: transcript range is ${closedTurn.kind}`);
            blockContextEngineTurnIntent({
                boundary: payload.boundary,
                database: params.database,
                engineId: params.engineId,
                failure: closedTurn.kind,
                isHeartbeat: payload.isHeartbeat,
                ownerPluginId: params.ownerPluginId,
            });
            continue;
        }
        enqueueContextEngineTurnCommit({
            database: params.database,
            engineId: params.engineId,
            ownerPluginId: params.ownerPluginId,
            payload: {
                boundary: payload.boundary,
                isHeartbeat: payload.isHeartbeat,
                messages: closedTurn.messages,
            },
        });
    }
}
export async function drainContextEngineTurnOutbox(params) {
    if (typeof params.engine.commitTurn !== "function") {
        return { pending: false };
    }
    let remaining = Math.max(0, params.limit ?? 16);
    if (remaining === 0) {
        return { pending: hasPendingContextEngineTurn(params) };
    }
    const db = outboxDb(params.database);
    let pendingSessionsQuery = db
        .selectFrom("context_engine_turn_outbox")
        .select("session_id")
        // SQLite rowid preserves enqueue order among surviving pending rows.
        // Use it instead of wall-clock timestamps, which can collide.
        .select(oldestOutboxEnqueueSequence().as("oldest_enqueue_sequence"))
        .where("engine_id", "=", params.engineId)
        .where("owner_plugin_id", params.ownerPluginId ? "=" : "is", params.ownerPluginId ?? null)
        .where(outboxPayloadRequiresAdvancement());
    if (params.sessionId) {
        pendingSessionsQuery = pendingSessionsQuery.where("session_id", "=", params.sessionId);
    }
    const pendingSessions = executeSqliteQuerySync(params.database.db, pendingSessionsQuery
        .groupBy("session_id")
        .orderBy("oldest_enqueue_sequence", "asc")
        .limit(remaining)).rows;
    let activeSessionIds = pendingSessions.map(({ session_id }) => session_id);
    while (remaining > 0 && activeSessionIds.length > 0) {
        const continuingSessionIds = [];
        for (const sessionId of activeSessionIds) {
            if (remaining === 0) {
                break;
            }
            const row = executeSqliteQueryTakeFirstSync(params.database.db, db
                .selectFrom("context_engine_turn_outbox")
                .select(["advancement_key", "payload_json", "session_id"])
                .where("engine_id", "=", params.engineId)
                .where("owner_plugin_id", params.ownerPluginId ? "=" : "is", params.ownerPluginId ?? null)
                .where("session_id", "=", sessionId)
                .where(outboxPayloadRequiresAdvancement())
                .orderBy(outboxEnqueueSequence(), "asc")
                .limit(1));
            if (!row) {
                continue;
            }
            remaining -= 1;
            if (await commitPendingContextEngineTurn({ ...params, db, row })) {
                continuingSessionIds.push(sessionId);
            }
        }
        activeSessionIds = continuingSessionIds;
    }
    return { pending: hasPendingContextEngineTurn(params) };
}
function hasPendingContextEngineTurn(params) {
    const db = outboxDb(params.database);
    let query = db
        .selectFrom("context_engine_turn_outbox")
        .select("advancement_key")
        .where("engine_id", "=", params.engineId)
        .where("owner_plugin_id", params.ownerPluginId ? "=" : "is", params.ownerPluginId ?? null)
        .where(outboxPayloadRequiresAdvancement());
    if (params.sessionId) {
        query = query.where("session_id", "=", params.sessionId);
    }
    return executeSqliteQueryTakeFirstSync(params.database.db, query.limit(1)) !== undefined;
}
async function commitPendingContextEngineTurn(params) {
    const { row } = params;
    try {
        const payload = JSON.parse(row.payload_json);
        if (payload.state !== "ready") {
            return false;
        }
        const commonParams = {
            advancementKey: row.advancement_key,
            admission: payload.boundary.admission,
            terminal: payload.boundary.terminal,
            messages: payload.messages,
            sessionId: payload.boundary.admission.sessionId,
            sessionKey: payload.boundary.admission.sessionKey,
            sessionTarget: {
                agentId: payload.boundary.admission.agentId,
                sessionId: payload.boundary.admission.sessionId,
                sessionKey: payload.boundary.admission.sessionKey,
                storePath: payload.boundary.admission.storePath,
            },
            isHeartbeat: payload.isHeartbeat,
        };
        const result = await params.engine.commitTurn?.(commonParams);
        if (!result) {
            throw new Error("context engine does not implement commitTurn");
        }
        if (result.status !== "committed" && result.status !== "duplicate") {
            throw new Error(`invalid commitTurn result status: ${String(result.status)}`);
        }
        executeSqliteQuerySync(params.database.db, params.db
            .deleteFrom("context_engine_turn_outbox")
            .where("advancement_key", "=", row.advancement_key));
        return true;
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        executeSqliteQuerySync(params.database.db, params.db
            .updateTable("context_engine_turn_outbox")
            .set((eb) => ({
            attempt_count: eb("attempt_count", "+", 1),
            last_attempt_at: Date.now(),
            last_error: message,
        }))
            .where("advancement_key", "=", row.advancement_key));
        params.warn(`[context-engine] durable turn advancement remains queued: ${row.advancement_key}: ${message}`);
        return false;
    }
}
