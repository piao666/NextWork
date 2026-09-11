import { getNodeSqliteKysely } from "./kysely-sync.js";
export function migrationDb(db) {
    return getNodeSqliteKysely(db);
}
