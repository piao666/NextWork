import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../../infra/kysely-sync.js";
import { withOpenClawStateDatabaseReadOnly } from "../../state/openclaw-state-db-readonly.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../../state/openclaw-state-db.js";
import { readNativeHookRelayBridgeRecordRow, } from "./native-hook-relay-bridge-record.js";
function readNativeHookRelayBridgeSnapshot(row) {
    const record = readNativeHookRelayBridgeRecordRow(row);
    if (!record || !row || !Number.isSafeInteger(row.updated_at_ms)) {
        return undefined;
    }
    return {
        record,
        updatedAtMs: row.updated_at_ms,
    };
}
function readNativeHookRelayBridgeSnapshotFromDatabase(params) {
    const db = getNodeSqliteKysely(params.database.db);
    return readNativeHookRelayBridgeSnapshot(executeSqliteQueryTakeFirstSync(params.database.db, db.selectFrom("native_hook_relay_bridges").selectAll().where("relay_id", "=", params.relayId)));
}
function sameNativeHookRelayBridgeSnapshot(left, right) {
    return (left.updatedAtMs === right.updatedAtMs &&
        left.record.relayId === right.record.relayId &&
        left.record.pid === right.record.pid &&
        left.record.hostname === right.record.hostname &&
        left.record.port === right.record.port &&
        left.record.token === right.record.token &&
        left.record.expiresAtMs === right.record.expiresAtMs);
}
export function readNativeHookRelayBridgeRecord(params) {
    return withOpenClawStateDatabaseReadOnly((database) => readNativeHookRelayBridgeSnapshotFromDatabase({
        database,
        relayId: params.relayId,
    })?.record, { path: params.stateDbPath });
}
export function writeNativeHookRelayBridgeRecord(params) {
    const updatedAtMs = params.updatedAtMs ?? Date.now();
    const record = params.record;
    const { token } = record;
    runOpenClawStateWriteTransaction((database) => {
        const db = getNodeSqliteKysely(database.db);
        executeSqliteQuerySync(database.db, db
            .insertInto("native_hook_relay_bridges")
            .values({
            relay_id: record.relayId,
            pid: record.pid,
            hostname: record.hostname,
            port: record.port,
            token,
            expires_at_ms: record.expiresAtMs,
            updated_at_ms: updatedAtMs,
        })
            .onConflict((conflict) => conflict.column("relay_id").doUpdateSet({
            pid: record.pid,
            hostname: record.hostname,
            port: record.port,
            token,
            expires_at_ms: record.expiresAtMs,
            updated_at_ms: updatedAtMs,
        })));
    }, { path: params.stateDbPath });
}
export function renewOrRestoreNativeHookRelayBridgeRecord(params) {
    const { record } = params;
    const { token } = record;
    const updatedAtMs = params.updatedAtMs ?? Date.now();
    return runOpenClawStateWriteTransaction((database) => {
        const db = getNodeSqliteKysely(database.db);
        const current = readNativeHookRelayBridgeSnapshotFromDatabase({
            database,
            relayId: record.relayId,
        });
        if (!current) {
            const result = executeSqliteQuerySync(database.db, db
                .insertInto("native_hook_relay_bridges")
                .values({
                relay_id: record.relayId,
                pid: record.pid,
                hostname: record.hostname,
                port: record.port,
                token,
                expires_at_ms: record.expiresAtMs,
                updated_at_ms: updatedAtMs,
            })
                .onConflict((conflict) => conflict.column("relay_id").doNothing()));
            return result.numAffectedRows === 1n;
        }
        if (current.record.pid !== record.pid || current.record.token !== token) {
            return false;
        }
        const result = executeSqliteQuerySync(database.db, db
            .updateTable("native_hook_relay_bridges")
            .set({
            hostname: record.hostname,
            port: record.port,
            expires_at_ms: record.expiresAtMs,
            updated_at_ms: updatedAtMs,
        })
            .where("relay_id", "=", record.relayId)
            .where("pid", "=", record.pid)
            .where("token", "=", token)
            .where("updated_at_ms", "=", current.updatedAtMs));
        return result.numAffectedRows === 1n;
    }, { path: params.stateDbPath });
}
export function deleteNativeHookRelayBridgeRecordIfOwned(params) {
    return runOpenClawStateWriteTransaction((database) => {
        const current = readNativeHookRelayBridgeSnapshotFromDatabase({
            database,
            relayId: params.relayId,
        });
        if (!current || current.record.pid !== params.pid || current.record.token !== params.token) {
            return false;
        }
        const db = getNodeSqliteKysely(database.db);
        const result = executeSqliteQuerySync(database.db, db
            .deleteFrom("native_hook_relay_bridges")
            .where("relay_id", "=", params.relayId)
            .where("pid", "=", params.pid)
            .where("token", "=", params.token)
            .where("updated_at_ms", "=", current.updatedAtMs));
        return result.numAffectedRows === 1n;
    }, { path: params.stateDbPath });
}
export function pruneNativeHookRelayBridgeRecords(params) {
    const nowMs = params.nowMs ?? Date.now();
    const database = openOpenClawStateDatabase({ path: params.stateDbPath });
    const db = getNodeSqliteKysely(database.db);
    const snapshots = executeSqliteQuerySync(database.db, db.selectFrom("native_hook_relay_bridges").selectAll()).rows.flatMap((row) => {
        const snapshot = readNativeHookRelayBridgeSnapshot(row);
        return snapshot ? [snapshot] : [];
    });
    const candidates = [];
    for (const snapshot of snapshots) {
        if (nowMs > snapshot.record.expiresAtMs) {
            candidates.push({ snapshot, reason: "expired" });
            continue;
        }
        if (snapshot.record.pid !== params.currentPid && params.isPidDead(snapshot.record.pid)) {
            candidates.push({ snapshot, reason: "dead-pid" });
        }
    }
    if (candidates.length === 0) {
        return [];
    }
    return runOpenClawStateWriteTransaction((writeDatabase) => {
        const writeDb = getNodeSqliteKysely(writeDatabase.db);
        const pruned = [];
        for (const candidate of candidates) {
            const current = readNativeHookRelayBridgeSnapshotFromDatabase({
                database: writeDatabase,
                relayId: candidate.snapshot.record.relayId,
            });
            if (!current ||
                !sameNativeHookRelayBridgeSnapshot(current, candidate.snapshot) ||
                (candidate.reason === "expired" && nowMs <= current.record.expiresAtMs)) {
                continue;
            }
            const result = executeSqliteQuerySync(writeDatabase.db, writeDb
                .deleteFrom("native_hook_relay_bridges")
                .where("relay_id", "=", current.record.relayId)
                .where("token", "=", current.record.token)
                .where("updated_at_ms", "=", current.updatedAtMs));
            if (result.numAffectedRows === 1n) {
                pruned.push({
                    relayId: current.record.relayId,
                    pid: current.record.pid,
                    reason: candidate.reason,
                });
            }
        }
        return pruned;
    }, { path: params.stateDbPath });
}
export function clearNativeHookRelayBridgeRecordsForTests(options = {}) {
    runOpenClawStateWriteTransaction((database) => {
        const db = getNodeSqliteKysely(database.db);
        executeSqliteQuerySync(database.db, db.deleteFrom("native_hook_relay_bridges"));
    }, { path: options.stateDbPath });
}
