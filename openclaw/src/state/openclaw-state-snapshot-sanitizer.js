import { tryParsePersistedExecApprovals } from "../infra/exec-approvals-config.js";
import { projectionValues } from "../infra/exec-approvals-sqlite.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../infra/kysely-sync.js";
const FAIL_CLOSED_EXEC_APPROVALS = {
    version: 1,
    defaults: {
        security: "deny",
        ask: "off",
        askFallback: "deny",
        autoAllowSkills: false,
    },
    agents: {},
};
function tableExists(database, tableName) {
    const row = database // sqlite-allow-raw -- Offline snapshot maintenance boundary.
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(tableName);
    return row?.ok === 1;
}
/** Remove coordination rows that must never survive restore. */
export function sanitizeOpenClawStateLeaseRows(database) {
    if (tableExists(database, "state_leases")) {
        database.prepare("DELETE FROM state_leases").run(); // sqlite-allow-raw -- Offline snapshot maintenance boundary.
    }
}
/** Remove transient rows whose restoration would replay work or extend private-data retention. */
export function sanitizeOpenClawGlobalStateSnapshot(database) {
    // Archive backup can encounter an older database shape, so each optional
    // table is detected before applying the current sanitizer contract.
    sanitizeOpenClawStateLeaseRows(database);
    if (tableExists(database, "delivery_queue_entries")) {
        database.prepare("DELETE FROM delivery_queue_entries").run(); // sqlite-allow-raw -- Offline snapshot maintenance boundary.
    }
    if (tableExists(database, "plugin_blob_entries")) {
        // A TTL marks blob data as transient. Exclude every TTL row, including one
        // that is still live, so restore cannot prolong its original retention.
        database.prepare("DELETE FROM plugin_blob_entries WHERE expires_at IS NOT NULL").run(); // sqlite-allow-raw -- Offline snapshot maintenance boundary.
    }
    if (tableExists(database, "exec_approvals_config")) {
        const stateDb = getNodeSqliteKysely(database);
        const rows = executeSqliteQuerySync(database, stateDb.selectFrom("exec_approvals_config").select(["config_key", "raw_json"])).rows;
        for (const row of rows) {
            let sanitized = FAIL_CLOSED_EXEC_APPROVALS;
            const parsed = tryParsePersistedExecApprovals(row.raw_json);
            if (parsed) {
                sanitized = structuredClone(parsed);
                if (sanitized.socket) {
                    delete sanitized.socket.token;
                }
            }
            executeSqliteQuerySync(database, stateDb
                .updateTable("exec_approvals_config")
                .set({
                raw_json: `${JSON.stringify(sanitized, null, 2)}\n`,
                ...projectionValues(sanitized),
            })
                .where("config_key", "=", row.config_key));
        }
    }
}
