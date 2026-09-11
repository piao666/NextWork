import path from "node:path";
import { clearNodeSqliteKyselyCacheForDatabase, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../../infra/kysely-sync.js";
import { openNodeSqliteDatabase } from "../../infra/node-sqlite.js";
import { createNewerSqliteSchemaVersionError, readSqliteUserVersion, } from "../../infra/sqlite-user-version.js";
import { OPENCLAW_SQLITE_BUSY_TIMEOUT_MS, OPENCLAW_STATE_SCHEMA_VERSION, } from "../../state/openclaw-state-db-contract.js";
import { resolveOpenClawStateSqlitePath } from "../../state/openclaw-state-db.paths.js";
import { readNativeHookRelayBridgeRecordRow, } from "./native-hook-relay-bridge-record.js";
function assertSupportedSchemaVersion(db, pathname) {
    const userVersion = readSqliteUserVersion(db);
    if (userVersion > OPENCLAW_STATE_SCHEMA_VERSION) {
        throw createNewerSqliteSchemaVersionError("OpenClaw state database", pathname, userVersion, OPENCLAW_STATE_SCHEMA_VERSION);
    }
}
/** Read one native relay locator without loading the shared-state writer lifecycle. */
export function readNativeHookRelayClientBridgeRecord(params) {
    const pathname = path.resolve(params.stateDbPath ?? resolveOpenClawStateSqlitePath());
    const db = openNodeSqliteDatabase(pathname, { readOnly: true });
    try {
        db.exec(`PRAGMA busy_timeout = ${OPENCLAW_SQLITE_BUSY_TIMEOUT_MS};`);
        assertSupportedSchemaVersion(db, pathname);
        const query = getNodeSqliteKysely(db)
            .selectFrom("native_hook_relay_bridges")
            .selectAll()
            .where("relay_id", "=", params.relayId);
        return readNativeHookRelayBridgeRecordRow(executeSqliteQueryTakeFirstSync(db, query));
    }
    finally {
        clearNodeSqliteKyselyCacheForDatabase(db);
        db.close();
    }
}
