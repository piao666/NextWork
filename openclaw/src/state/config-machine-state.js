// Machine-owned values retired from openclaw.json live in the shared state database.
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../infra/kysely-sync.js";
import { withExistingOpenClawStateDatabaseReadOnly } from "./openclaw-state-db-readonly.js";
import { tableExists } from "./openclaw-state-db-schema-helpers.js";
import { runOpenClawStateWriteTransaction, } from "./openclaw-state-db.js";
function normalizeStateKey(key) {
    const normalized = key.trim();
    if (!normalized) {
        throw new Error("config machine state key must not be empty");
    }
    return normalized;
}
function serializeStateValue(value) {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
        throw new Error("config machine state value must be JSON-serializable");
    }
    return serialized;
}
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Callers own the JSON shape for open-ended state keys.
export function readConfigMachineStateWithMetadata(key, options = {}) {
    return withExistingOpenClawStateDatabaseReadOnly(({ db: database }) => {
        if (!tableExists(database, "config_machine_state")) {
            return undefined;
        }
        const db = getNodeSqliteKysely(database);
        const row = executeSqliteQueryTakeFirstSync(database, db
            .selectFrom("config_machine_state")
            .select(["value_json", "updated_at_ms"])
            .where("state_key", "=", normalizeStateKey(key)));
        return row
            ? { value: JSON.parse(row.value_json), updatedAtMs: row.updated_at_ms }
            : undefined;
    }, options);
}
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Callers own the JSON shape for open-ended state keys.
export function readConfigMachineState(key, options = {}) {
    return readConfigMachineStateWithMetadata(key, options)?.value;
}
export function writeConfigMachineState(key, value, options = {}) {
    const stateKey = normalizeStateKey(key);
    const valueJson = serializeStateValue(value);
    const now = Date.now();
    runOpenClawStateWriteTransaction((database) => {
        const db = getNodeSqliteKysely(database.db);
        executeSqliteQuerySync(database.db, db
            .insertInto("config_machine_state")
            .values({ state_key: stateKey, value_json: valueJson, updated_at_ms: now })
            .onConflict((conflict) => conflict.column("state_key").doUpdateSet({ value_json: valueJson, updated_at_ms: now })));
    }, options, { operationLabel: "config-machine-state.write" });
}
export function updateConfigMachineState(key, update, options = {}) {
    const stateKey = normalizeStateKey(key);
    const now = Date.now();
    return runOpenClawStateWriteTransaction((database) => {
        const db = getNodeSqliteKysely(database.db);
        const row = executeSqliteQueryTakeFirstSync(database.db, db
            .selectFrom("config_machine_state")
            .select("value_json")
            .where("state_key", "=", stateKey));
        const value = update(row ? JSON.parse(row.value_json) : undefined);
        if (value === undefined) {
            if (row) {
                executeSqliteQuerySync(database.db, db.deleteFrom("config_machine_state").where("state_key", "=", stateKey));
            }
            return undefined;
        }
        const valueJson = serializeStateValue(value);
        executeSqliteQuerySync(database.db, db
            .insertInto("config_machine_state")
            .values({ state_key: stateKey, value_json: valueJson, updated_at_ms: now })
            .onConflict((conflict) => conflict.column("state_key").doUpdateSet({ value_json: valueJson, updated_at_ms: now })));
        return value;
    }, options, { operationLabel: "config-machine-state.update" });
}
/** Delete one machine-state value, reporting whether a stored value existed. */
export function deleteConfigMachineState(key, options = {}) {
    const stateKey = normalizeStateKey(key);
    return runOpenClawStateWriteTransaction((database) => {
        const db = getNodeSqliteKysely(database.db);
        const result = executeSqliteQuerySync(database.db, db.deleteFrom("config_machine_state").where("state_key", "=", stateKey));
        return (result.numAffectedRows ?? 0n) > 0n;
    }, options, { operationLabel: "config-machine-state.delete" });
}
/** Import retired config values without replacing newer canonical database state. */
export function importConfigMachineState(entries, options = {}) {
    if (entries.length === 0) {
        return { imported: [], kept: [] };
    }
    const normalized = entries.map(([key, value]) => ({
        key: normalizeStateKey(key),
        valueJson: serializeStateValue(value),
    }));
    const now = Date.now();
    return runOpenClawStateWriteTransaction((database) => {
        const db = getNodeSqliteKysely(database.db);
        const imported = [];
        const kept = [];
        for (const entry of normalized) {
            const existing = executeSqliteQueryTakeFirstSync(database.db, db
                .selectFrom("config_machine_state")
                .select("state_key")
                .where("state_key", "=", entry.key));
            if (existing) {
                kept.push(entry.key);
                continue;
            }
            executeSqliteQuerySync(database.db, db.insertInto("config_machine_state").values({
                state_key: entry.key,
                value_json: entry.valueJson,
                updated_at_ms: now,
            }));
            imported.push(entry.key);
        }
        return { imported, kept };
    }, options, { operationLabel: "config-machine-state.import" });
}
