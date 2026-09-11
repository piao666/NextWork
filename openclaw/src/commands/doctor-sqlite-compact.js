/** Shared doctor-only SQLite compaction mechanics. */
import fs from "node:fs";
import { openNodeSqliteDatabase } from "../infra/node-sqlite.js";
import { assertSqliteIntegrity } from "../infra/sqlite-integrity.js";
import { OPENCLAW_SQLITE_BUSY_TIMEOUT_MS } from "../state/openclaw-state-db.js";
/**
 * Compact one SQLite file during an explicit offline doctor operation.
 *
 * Validation runs before the first checkpoint because checkpointing mutates
 * the database files. A busy checkpoint is a hard failure, never partial
 * success, so VACUUM cannot race an active reader or writer.
 */
export function compactDoctorSqliteFile(options) {
    const database = openNodeSqliteDatabase(options.sqlitePath);
    let operationError;
    let result;
    try {
        database.exec(`PRAGMA busy_timeout = ${options.busyTimeoutMs ?? OPENCLAW_SQLITE_BUSY_TIMEOUT_MS};`);
        database.exec("PRAGMA trusted_schema = OFF;");
        options.validateBeforeMutation?.(database);
        const before = readCompactSnapshot(database, options.sqlitePath);
        assertSqliteIntegrity(database, options.sqlitePath);
        checkpointTruncate(database, options.sqlitePath);
        database.exec("PRAGMA auto_vacuum = INCREMENTAL;");
        // NONE databases need a full rewrite to add pointer maps. Existing auto-vacuum
        // stores can release free pages without repacking; explicit compact still repacks.
        database.exec(options.operation === "import-finalize" && before.autoVacuum !== 0
            ? "PRAGMA incremental_vacuum;"
            : "VACUUM;");
        checkpointTruncate(database, options.sqlitePath);
        const { integrityCheck } = assertSqliteIntegrity(database, options.sqlitePath);
        const after = readCompactSnapshot(database, options.sqlitePath);
        const beforeBytes = before.dbSizeBytes + before.walSizeBytes;
        const afterBytes = after.dbSizeBytes + after.walSizeBytes;
        result = {
            after,
            before,
            integrityCheck,
            reclaimedBytes: Math.max(0, beforeBytes - afterBytes),
        };
    }
    catch (error) {
        operationError = error;
    }
    try {
        database.close();
    }
    catch (error) {
        operationError ??= error;
    }
    if (operationError === undefined && result) {
        try {
            options.afterSuccess?.();
        }
        catch (error) {
            operationError ??= error;
        }
    }
    if (operationError !== undefined) {
        throw operationError instanceof Error
            ? operationError
            : new Error("SQLite compaction failed with a non-Error value.");
    }
    if (!result) {
        throw new Error(`SQLite compaction produced no result for ${options.sqlitePath}.`);
    }
    return result;
}
function checkpointTruncate(database, sqlitePath) {
    const row = database.prepare("PRAGMA wal_checkpoint(TRUNCATE);").get();
    const busy = readFiniteNumber(row?.busy ?? (row ? Object.values(row)[0] : undefined));
    if (busy === undefined) {
        throw new Error(`SQLite checkpoint returned an invalid result for ${sqlitePath}.`);
    }
    if (busy !== 0) {
        throw new Error(`SQLite checkpoint remained busy for ${sqlitePath}. Stop OpenClaw and retry.`);
    }
}
function readCompactSnapshot(database, sqlitePath) {
    return {
        autoVacuum: readPragmaNumber(database, "auto_vacuum"),
        dbSizeBytes: fileSize(sqlitePath),
        freelistPages: readPragmaNumber(database, "freelist_count"),
        pageSizeBytes: readPragmaNumber(database, "page_size"),
        walSizeBytes: fileSize(`${sqlitePath}-wal`),
    };
}
function readPragmaNumber(database, pragmaName) {
    const row = database.prepare(`PRAGMA ${pragmaName};`).get();
    const value = readFiniteNumber(row?.[pragmaName] ?? (row ? Object.values(row)[0] : undefined));
    if (value === undefined) {
        throw new Error(`SQLite PRAGMA ${pragmaName} returned an invalid result.`);
    }
    return value;
}
function readFiniteNumber(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === "bigint") {
        const numberValue = Number(value);
        return Number.isFinite(numberValue) ? numberValue : undefined;
    }
    return undefined;
}
function fileSize(filePath) {
    try {
        return fs.statSync(filePath).size;
    }
    catch (error) {
        if (error.code === "ENOENT") {
            return 0;
        }
        throw error;
    }
}
