/** Cron store key normalization for SQLite partitions. */
import path from "node:path";
/** Returns the canonical per-file SQLite partition key for cron store rows. */
export function cronStoreKey(storePath) {
    return path.resolve(storePath);
}
