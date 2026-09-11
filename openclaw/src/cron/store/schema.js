import { getNodeSqliteKysely } from "../../infra/kysely-sync.js";
/** Creates the Kysely facade scoped to cron_jobs for synchronous SQLite access. */
export function getCronStoreKysely(db) {
    return getNodeSqliteKysely(db);
}
