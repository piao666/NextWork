import { AsyncLocalStorage } from "node:async_hooks";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { isAgentEventLifecycleGenerationCurrent, registerAgentEventLifecycleRotationHandler, } from "../../infra/agent-events.js";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, } from "../../infra/kysely-sync.js";
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
import { ensureSessionPendingInputsSchema, hasSessionPendingInputsSchema, } from "../../state/openclaw-agent-pending-inputs-schema.js";
import { getSessionKysely } from "./session-accessor.sqlite-scope.js";
const owners = resolveGlobalSingleton(Symbol.for("openclaw.sessionPendingInputOwners"), () => ({
    live: new Map(),
    current: new AsyncLocalStorage(),
}));
registerAgentEventLifecycleRotationHandler("session-pending-inputs", () => {
    const failures = [];
    for (const owner of owners.live.values()) {
        try {
            owner.finish("interrupted");
        }
        catch (error) {
            failures.push(error);
        }
    }
    if (failures.length) {
        throw new AggregateError(failures, "Failed to record interrupted pending inputs");
    }
});
export function registerSessionPendingInputOwner(owner) {
    if (owners.live.has(owner.inputId)) {
        throw new Error("Pending input already has a live owner");
    }
    owners.live.set(owner.inputId, owner);
}
export function releaseSessionPendingInputOwner(owner) {
    if (owners.live.get(owner.inputId) === owner) {
        owners.live.delete(owner.inputId);
    }
}
function assertPendingInputOwnerCurrent(owner) {
    if (owners.live.get(owner.inputId) !== owner ||
        !isAgentEventLifecycleGenerationCurrent(owner.lifecycleGeneration)) {
        throw new Error("Pending input ownership ended; submit a new turn to continue");
    }
    owner.assertCurrent();
}
export function runWithSessionPendingInput(owner, run) {
    assertPendingInputOwnerCurrent(owner);
    return owners.current.run(owner, run);
}
export function isSessionPendingInputRowLive(database, row) {
    const owner = readSessionPendingInputOwner(database, row);
    if (!owner) {
        return false;
    }
    try {
        assertPendingInputOwnerCurrent(owner);
        return true;
    }
    catch {
        return false;
    }
}
export function hasSessionPendingInputOwner(database, row) {
    return readSessionPendingInputOwner(database, row) !== undefined;
}
function readSessionPendingInputOwner(database, row) {
    const owner = owners.live.get(row.input_id);
    if (!owner ||
        owner.databasePath !== database.path ||
        owner.sessionId !== row.session_id ||
        owner.sessionKey !== row.session_key ||
        owner.lifecycleGeneration !== row.lifecycle_generation ||
        !isAgentEventLifecycleGenerationCurrent(owner.lifecycleGeneration)) {
        return undefined;
    }
    const session = executeSqliteQueryTakeFirstSync(database.db, getSessionKysely(database.db)
        .selectFrom("session_nodes")
        .select("current_session_id")
        .where("session_key", "=", row.session_key));
    if (session?.current_session_id !== row.session_id) {
        return undefined;
    }
    return owner;
}
export function parseSessionPendingInputMessage(messageJson) {
    const value = JSON.parse(messageJson);
    if (asOptionalRecord(value)?.role !== "user") {
        throw new Error("Pending input has an invalid persisted user message");
    }
    // SAFETY: only typed admission writes this JSON; parsing preserves its canonical message shape.
    return value;
}
export function projectSessionPendingInput(row) {
    if (row.state !== "queued" && row.state !== "interrupted" && row.state !== "cancelled") {
        throw new Error("Pending input has an invalid disposition");
    }
    return {
        id: row.input_id,
        runId: row.run_id,
        message: parseSessionPendingInputMessage(row.message_json),
        acceptedAt: row.accepted_at,
        state: row.state,
    };
}
/** Query only the exact physical transcript; copied keys cannot adopt another generation. */
export function readSessionPendingInputByKey(database, scope, idempotencyKey) {
    if (!hasSessionPendingInputsSchema(database.db)) {
        return undefined;
    }
    return executeSqliteQueryTakeFirstSync(database.db, getSessionKysely(database.db)
        .selectFrom("session_pending_inputs")
        .selectAll()
        .where("session_id", "=", scope.sessionId)
        .where("session_key", "=", scope.sessionKey)
        .where("idempotency_key", "=", idempotencyKey));
}
/** The private call-path owner, not a copied id or durable row, permits promotion. */
export function resolveSessionPendingInputAppend(database, scope, message) {
    const record = asOptionalRecord(message);
    if (record?.role !== "user" || typeof record.idempotencyKey !== "string") {
        return undefined;
    }
    const idempotencyKey = record.idempotencyKey.trim();
    const row = readSessionPendingInputByKey(database, scope, idempotencyKey);
    const owner = owners.current.getStore();
    const ownsInput = owner?.idempotencyKey === idempotencyKey;
    if (!row && !ownsInput) {
        return undefined;
    }
    if (!owner ||
        !ownsInput ||
        owner.databasePath !== database.path ||
        owner.sessionId !== scope.sessionId ||
        owner.sessionKey !== scope.sessionKey ||
        (row &&
            (row.input_id !== owner.inputId ||
                row.state !== "queued" ||
                row.lifecycle_generation !== owner.lifecycleGeneration))) {
        throw new Error("Pending input cannot be appended outside its admitted turn");
    }
    // Terminal mirroring may replay a consumed input after cancellation. The caller
    // must prove the existing message; this never permits a new append.
    if (row) {
        assertPendingInputOwnerCurrent(owner);
    }
    return {
        inputId: owner.inputId,
        message: parseSessionPendingInputMessage(row?.message_json ?? owner.messageJson),
        alreadyPromoted: !row,
    };
}
export function consumeSessionPendingInput(database, pending) {
    if (!pending.alreadyPromoted) {
        executeSqliteQuerySync(database.db, getSessionKysely(database.db)
            .deleteFrom("session_pending_inputs")
            .where("input_id", "=", pending.inputId)
            .where("state", "=", "queued"));
    }
}
/** Logical deletion also clears custody when transcript windows are retained. */
export function deleteSessionPendingInputs(database, sessionKey) {
    if (hasSessionPendingInputsSchema(database.db)) {
        executeSqliteQuerySync(database.db, getSessionKysely(database.db)
            .deleteFrom("session_pending_inputs")
            .where("session_key", "=", sessionKey));
    }
}
/** Canonical repair preserves accepted text without transferring its old execution authority. */
export function copySessionPendingInputsForRepair(source, destination, sourceKeys, canonicalKey) {
    if (!hasSessionPendingInputsSchema(source.db)) {
        return;
    }
    const rows = executeSqliteQuerySync(source.db, getSessionKysely(source.db)
        .selectFrom("session_pending_inputs")
        .selectAll()
        .where("session_key", "in", sourceKeys)
        .orderBy("seq", "asc")).rows;
    if (!rows.length) {
        return;
    }
    ensureSessionPendingInputsSchema(destination.db);
    const db = getSessionKysely(destination.db);
    for (const row of rows) {
        if (source.db === destination.db) {
            executeSqliteQuerySync(destination.db, db
                .updateTable("session_pending_inputs")
                .set({
                session_key: canonicalKey,
                state: row.state === "cancelled" ? "cancelled" : "interrupted",
            })
                .where("input_id", "=", row.input_id));
            continue;
        }
        const existing = readSessionPendingInputByKey(destination, { sessionKey: canonicalKey, sessionId: row.session_id }, row.idempotency_key);
        if (existing) {
            if (existing.request_hash !== row.request_hash ||
                existing.message_json !== row.message_json ||
                existing.run_id !== row.run_id) {
                throw new Error("Canonical repair found conflicting accepted inputs");
            }
            executeSqliteQuerySync(destination.db, db
                .updateTable("session_pending_inputs")
                .set({
                state: existing.state === "cancelled" || row.state === "cancelled"
                    ? "cancelled"
                    : "interrupted",
            })
                .where("input_id", "=", existing.input_id));
            continue;
        }
        const { seq: _seq, ...record } = row;
        executeSqliteQuerySync(destination.db, db.insertInto("session_pending_inputs").values({
            ...record,
            session_key: canonicalKey,
            state: row.state === "cancelled" ? "cancelled" : "interrupted",
        }));
    }
}
