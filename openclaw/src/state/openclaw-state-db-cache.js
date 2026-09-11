import path from "node:path";
import { clearNodeSqliteKyselyCacheForDatabase, registerNodeSqliteKyselyQueryErrorHandler, } from "../infra/kysely-sync-cache-state.js";
import { createSqliteTerminalOpenLatch } from "../infra/sqlite-terminal-open-latch.js";
import { isSqliteCorruptionError } from "../infra/sqlite-transaction.js";
import { isSqliteSchemaVersionError } from "../infra/sqlite-user-version.js";
import { readOpenClawDatabaseQuarantine } from "./openclaw-quarantine-store.js";
import { assertSupportedSchemaVersion, createOpenClawDatabaseVerificationError, } from "./openclaw-state-db-maintenance.js";
const cachedDatabases = new Map();
const cachedDataVersionStatements = new WeakMap();
const cachedDataVersions = new WeakMap();
const databaseLifecycleListeners = new Set();
function notifyOpenClawStateDatabaseLifecycle(event) {
    for (const listener of databaseLifecycleListeners) {
        listener(event);
    }
}
function readSqliteDataVersion(database) {
    let statement = cachedDataVersionStatements.get(database);
    if (!statement) {
        statement = database /* sqlite-allow-raw -- Connection-local schema compatibility counter. */
            .prepare("PRAGMA data_version");
        cachedDataVersionStatements.set(database, statement);
    }
    // SAFETY: SQLite defines this pragma's single-column row; the value is validated below.
    const row = statement.get();
    if (typeof row?.data_version !== "number") {
        throw new Error("SQLite did not return a numeric PRAGMA data_version");
    }
    return row.data_version;
}
export function registerOpenClawStateDatabaseLifecycleListener(listener) {
    databaseLifecycleListeners.add(listener);
    for (const database of cachedDatabases.values()) {
        if (database.db.isOpen) {
            listener({ kind: "opened", database });
        }
    }
    return () => databaseLifecycleListeners.delete(listener);
}
/** Close both physical-handle owners while retaining every cleanup failure. */
function closeOpenClawStateDatabaseHandle(database, options) {
    let caught = false;
    const errors = [];
    try {
        database.walMaintenance.close(options);
    }
    catch (error) {
        caught = true;
        errors.push(error);
    }
    clearNodeSqliteKyselyCacheForDatabase(database.db);
    try {
        if (database.db.isOpen) {
            database.db.close();
        }
    }
    catch (error) {
        caught = true;
        errors.push(error);
    }
    return { caught, errors };
}
function evictCachedOpenClawStateDatabase(database) {
    if (cachedDatabases.get(database.path) !== database) {
        return false;
    }
    // Remove ownership before cleanup. A poisoned native handle can reject close,
    // but it must never remain discoverable as the process-wide shared handle.
    cachedDatabases.delete(database.path);
    notifyOpenClawStateDatabaseLifecycle({ kind: "closed", path: database.path });
    // A poisoned cache owner is not the database lifecycle owner. PASSIVE avoids
    // waiting on readers or resetting recovery frames another connection needs.
    closeOpenClawStateDatabaseHandle(database, { checkpointMode: "PASSIVE" });
    return true;
}
/** Evict an exact cached shared-state owner after a proven corruption read. */
function evictOpenClawStateDatabaseAfterCorruption(database, error) {
    return isSqliteCorruptionError(error) && evictCachedOpenClawStateDatabase(database);
}
const terminalOpenLatch = createSqliteTerminalOpenLatch({
    closeByPath: (pathname) => {
        const cached = cachedDatabases.get(pathname);
        if (cached) {
            evictCachedOpenClawStateDatabase(cached);
        }
    },
});
/** Publish a fully opened handle and bind query corruption to its exact cache owner. */
function publishOpenClawStateDatabase(database) {
    const { db, path: pathname } = database;
    cachedDataVersions.set(db, readSqliteDataVersion(db));
    cachedDatabases.set(pathname, database);
    notifyOpenClawStateDatabaseLifecycle({ kind: "opened", database });
    registerNodeSqliteKyselyQueryErrorHandler(db, (error) => {
        // Write transactions own rollback and evict at their outer boundary.
        if (!db.isTransaction && isSqliteCorruptionError(error)) {
            evictCachedOpenClawStateDatabase(database);
        }
    });
    terminalOpenLatch.clear(pathname);
    return database;
}
/** Revalidate a cached owner after another connection commits to its database. */
function getOpenClawStateDatabaseRuntimeFailure(pathname) {
    const resolvedPath = path.resolve(pathname);
    const latched = terminalOpenLatch.get(resolvedPath);
    if (latched) {
        return latched;
    }
    const cached = cachedDatabases.get(resolvedPath);
    if (!cached?.db.isOpen) {
        return undefined;
    }
    try {
        const dataVersion = readSqliteDataVersion(cached.db);
        if (cachedDataVersions.get(cached.db) === dataVersion) {
            return undefined;
        }
        // data_version is the cheap external-commit trigger. Re-read user_version
        // only when another connection changed the file.
        assertSupportedSchemaVersion(cached.db, resolvedPath);
        cachedDataVersions.set(cached.db, dataVersion);
        return undefined;
    }
    catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        if (isSqliteCorruptionError(failure)) {
            evictCachedOpenClawStateDatabase(cached);
            return undefined;
        }
        if (isSqliteSchemaVersionError(failure)) {
            terminalOpenLatch.record(resolvedPath, failure);
            notifyOpenClawStateDatabaseLifecycle({
                kind: "open-error",
                path: resolvedPath,
                error: failure,
            });
        }
        return failure;
    }
}
function getCachedOpenClawStateDatabase(pathname) {
    const runtimeFailure = getOpenClawStateDatabaseRuntimeFailure(pathname);
    if (runtimeFailure) {
        throw runtimeFailure;
    }
    return cachedDatabases.get(path.resolve(pathname));
}
function getOpenClawStateDatabaseIfOpenAtPath(pathname) {
    const cached = getCachedOpenClawStateDatabase(pathname);
    return cached?.db.isOpen ? cached : undefined;
}
/** Remove a closed cached owner while fresh-open access is held. */
function closeStaleCachedOpenClawStateDatabase(database) {
    if (cachedDatabases.get(database.path) !== database) {
        return;
    }
    database.walMaintenance.close();
    clearNodeSqliteKyselyCacheForDatabase(database.db);
    cachedDatabases.delete(database.path);
    notifyOpenClawStateDatabaseLifecycle({ kind: "closed", path: database.path });
}
/** Latch background verification damage so later opens fail without rescanning. */
export function recordOpenClawStateDatabaseOpenFailure(pathname, error, generation) {
    return terminalOpenLatch.record(pathname, error, generation);
}
/** Clear a terminal open failure after doctor rewrites the database file. */
export function clearOpenClawStateDatabaseOpenFailure(pathname) {
    terminalOpenLatch.clear(pathname);
}
/** Reject shared-state access after a process-local terminal failure. */
function assertOpenClawStateDatabaseOpenAllowed(pathname) {
    const terminalFailure = terminalOpenLatch.get(pathname);
    if (terminalFailure) {
        throw terminalFailure;
    }
}
function recordOpenClawStateDatabaseLifecycleOpenError(pathname, error) {
    notifyOpenClawStateDatabaseLifecycle({ kind: "open-error", path: path.resolve(pathname), error });
}
/** Reject a fresh shared-state open after known corruption until repair clears it. */
function assertOpenClawStateDatabaseFreshOpenAllowedAtPath(pathname, env) {
    assertOpenClawStateDatabaseOpenAllowed(pathname);
    let quarantineFailure;
    try {
        const quarantine = readOpenClawDatabaseQuarantine(pathname, { env });
        if (quarantine) {
            quarantineFailure = createOpenClawDatabaseVerificationError("state", pathname, quarantine.reason);
        }
    }
    catch {
        // A broken quarantine store must not brick every state read.
        // The process latch and daily verifier still cover known damage.
    }
    if (quarantineFailure) {
        throw quarantineFailure;
    }
}
/** Close one cached shared state database handle by exact pathname. */
export function closeOpenClawStateDatabaseByPath(pathname) {
    const resolvedPath = path.resolve(pathname);
    const database = cachedDatabases.get(resolvedPath);
    if (!database) {
        return false;
    }
    database.walMaintenance.close();
    if (database.db.isOpen) {
        database.db.close();
    }
    cachedDatabases.delete(resolvedPath);
    notifyOpenClawStateDatabaseLifecycle({ kind: "closed", path: resolvedPath });
    return true;
}
/** Close all cached shared state database handles. */
export function closeOpenClawStateDatabase(options) {
    for (const database of cachedDatabases.values()) {
        database.walMaintenance.close(options);
        if (database.db.isOpen) {
            database.db.close();
        }
        notifyOpenClawStateDatabaseLifecycle({ kind: "closed", path: database.path });
    }
    cachedDatabases.clear();
}
/** Test whether any cached shared state database handle is still open. */
export function isOpenClawStateDatabaseOpen() {
    return Array.from(cachedDatabases.values()).some((database) => database.db.isOpen);
}
/** Close shared state handles and clear terminal failure latches for test isolation. */
export function closeOpenClawStateDatabaseForTest() {
    closeOpenClawStateDatabase();
    terminalOpenLatch.clearAll();
}
/** Process-wide owner for cached shared-state handles and terminal open failures. */
export const openClawStateDatabaseCache = {
    assertOpenClawStateDatabaseFreshOpenAllowedAtPath,
    assertOpenClawStateDatabaseOpenAllowed,
    clearOpenClawStateDatabaseOpenFailure,
    closeOpenClawStateDatabase,
    closeOpenClawStateDatabaseByPath,
    closeOpenClawStateDatabaseForTest,
    closeOpenClawStateDatabaseHandle,
    closeStaleCachedOpenClawStateDatabase,
    evictCachedOpenClawStateDatabase,
    evictOpenClawStateDatabaseAfterCorruption,
    getCachedOpenClawStateDatabase,
    getOpenClawStateDatabaseRuntimeFailure,
    getOpenClawStateDatabaseIfOpenAtPath,
    isOpenClawStateDatabaseOpen,
    publishOpenClawStateDatabase,
    recordOpenClawStateDatabaseOpenFailure,
    recordOpenClawStateDatabaseLifecycleOpenError,
};
