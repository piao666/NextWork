import { assertSqliteIntegrity, assertSqliteTableIntegrity, isTerminalSqliteIntegrityError, } from "./sqlite-integrity.js";
import { collectSqliteNamedIndexContract, getCanonicalSqliteNamedIndexContracts, getCanonicalSqliteTableNames, } from "./sqlite-schema-contract.js";
const SQLITE_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;
/**
 * Verify the whole file once, then use table scans only to locate repairable
 * index damage. Healthy opens must not multiply integrity work by table count.
 */
export function verifyAndRepairCanonicalSqliteIndexes(db, databaseLabel, schemaSql, options = {}) {
    let integrityFailure;
    try {
        assertSqliteIntegrity(db, databaseLabel);
    }
    catch (error) {
        if (!(error instanceof Error) || !isTerminalSqliteIntegrityError(error)) {
            throw error;
        }
        integrityFailure = error;
    }
    const repairedIndexes = repairCanonicalSqliteIndexes(db, databaseLabel, schemaSql, {
        ...options,
        verifyPhysicalIntegrity: integrityFailure !== undefined,
    });
    // A non-empty repair result already passed table and whole-file integrity
    // checks inside the repair savepoint, so it supersedes the initial failure.
    if (integrityFailure && repairedIndexes.length === 0) {
        throw integrityFailure;
    }
    return repairedIndexes;
}
/**
 * Restore every named index when SQLite's IF NOT EXISTS semantics preserve a
 * same-name definition or b-tree that no longer matches the committed schema.
 */
export function repairCanonicalSqliteIndexes(db, databaseLabel, schemaSql, options = {}) {
    const indexes = getCanonicalSqliteNamedIndexContracts(schemaSql);
    const indexesByTable = new Map();
    const integrityFailuresByTable = new Map();
    const repairIndexes = new Set();
    for (const index of indexes) {
        assertSqliteIdentifier(index.name);
        assertSqliteIdentifier(index.tableName);
        const tableExists = db
            .prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?")
            .get(index.tableName);
        if (!tableExists) {
            continue;
        }
        const tableIndexes = indexesByTable.get(index.tableName) ?? [];
        tableIndexes.push(index);
        indexesByTable.set(index.tableName, tableIndexes);
        const actual = collectSqliteNamedIndexContract(db, index.name);
        if (!isEqual(actual, index.fingerprint)) {
            repairIndexes.add(index);
        }
    }
    assertNoUnexpectedUniqueIndexes(db, databaseLabel, schemaSql, indexesByTable);
    if (options.verifyPhysicalIntegrity !== false) {
        for (const [tableName, tableIndexes] of indexesByTable) {
            try {
                assertSqliteTableIntegrity(db, databaseLabel, tableName);
            }
            catch (error) {
                if (error instanceof Error) {
                    integrityFailuresByTable.set(tableName, error);
                }
                for (const index of tableIndexes) {
                    repairIndexes.add(index);
                }
            }
        }
    }
    if (repairIndexes.size === 0) {
        return [];
    }
    const savepoint = "repair_canonical_indexes";
    let activeIndex;
    db.exec(`SAVEPOINT ${savepoint};`);
    try {
        for (const index of repairIndexes) {
            activeIndex = index;
            const probeName = findUnusedProbeIndexName(db, index.name);
            // Build the canonical constraint first. If existing rows conflict, the
            // wrong same-name index remains in place and the whole repair rolls back.
            try {
                db.exec(createIndexSql(index, probeName, true));
            }
            catch (error) {
                if (options.allowMissingColumns && isMissingColumnError(error)) {
                    repairIndexes.delete(index);
                    continue;
                }
                throw error;
            }
            db.exec(`DROP INDEX IF EXISTS main.${index.name};`);
            db.exec(createIndexSql(index, index.name, true));
            db.exec(`DROP INDEX main.${probeName};`);
        }
        if (repairIndexes.size === 0) {
            db.exec(`RELEASE SAVEPOINT ${savepoint};`);
            return [];
        }
        for (const tableName of indexesByTable.keys()) {
            assertSqliteTableIntegrity(db, databaseLabel, tableName);
        }
        assertSqliteIntegrity(db, databaseLabel);
        options.validateAfterRepair?.();
        db.exec(`RELEASE SAVEPOINT ${savepoint};`);
    }
    catch (error) {
        try {
            db.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
        }
        finally {
            db.exec(`RELEASE SAVEPOINT ${savepoint};`);
        }
        if (error instanceof Error && isTerminalSqliteIntegrityError(error)) {
            throw error;
        }
        const tableIntegrityFailure = activeIndex
            ? integrityFailuresByTable.get(activeIndex.tableName)
            : undefined;
        if (tableIntegrityFailure && isTerminalSqliteIntegrityError(tableIntegrityFailure)) {
            throw tableIntegrityFailure;
        }
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`SQLite canonical index ${activeIndex?.name ?? "repair"} failed for ${databaseLabel}: ${detail}`, { cause: error });
    }
    return [...repairIndexes].map((index) => index.name).toSorted();
}
function assertNoUnexpectedUniqueIndexes(db, databaseLabel, schemaSql, indexesByTable) {
    for (const tableName of getCanonicalSqliteTableNames(schemaSql)) {
        assertSqliteIdentifier(tableName);
        const tableExists = db
            .prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?")
            .get(tableName);
        if (!tableExists) {
            continue;
        }
        const canonicalIndexNames = new Set((indexesByTable.get(tableName) ?? []).map((index) => index.name));
        const unexpected = db.prepare(`PRAGMA main.index_list(${tableName})`).all().find((index) => index.unique === 1 && index.origin === "c" && !canonicalIndexNames.has(index.name));
        if (unexpected) {
            throw new Error(`SQLite schema is incomplete or noncanonical for ${databaseLabel}: unexpected unique index ${unexpected.name}`);
        }
    }
}
function createIndexSql(index, name, qualifyMain) {
    assertSqliteIdentifier(name);
    const create = index.unique ? "CREATE UNIQUE INDEX" : "CREATE INDEX";
    return `${create} ${qualifyMain ? `main.${name}` : name} ${index.definition};`;
}
function findUnusedProbeIndexName(db, canonicalName) {
    const prefix = `openclaw_probe_${canonicalName}`;
    for (let suffix = 0; suffix < 100; suffix += 1) {
        const candidate = suffix === 0 ? prefix : `${prefix}_${suffix}`;
        const row = db
            .prepare("SELECT 1 AS found FROM main.sqlite_schema WHERE name = ?")
            .get(candidate);
        if (!row) {
            return candidate;
        }
    }
    throw new Error(`could not allocate a probe index name for ${canonicalName}`);
}
function assertSqliteIdentifier(identifier) {
    if (!SQLITE_IDENTIFIER_PATTERN.test(identifier)) {
        throw new Error(`invalid SQLite identifier: ${identifier}`);
    }
}
function isMissingColumnError(error) {
    return (error instanceof Error &&
        error.code === "ERR_SQLITE_ERROR" &&
        /^no such column:/iu.test(error.message));
}
function isEqual(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
}
