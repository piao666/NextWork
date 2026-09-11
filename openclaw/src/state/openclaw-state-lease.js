// Host-owned SQLite leases serialize trusted work across processes.
import { randomUUID } from "node:crypto";
import { MAX_TIMER_TIMEOUT_MS } from "@openclaw/normalization-core/number-coercion";
import { computeBackoff, sleepWithAbort } from "../infra/backoff.js";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../infra/kysely-sync.js";
import { runWithSqliteBusyTimeout } from "../infra/sqlite-busy-timeout.js";
import { isSqliteLockError } from "../infra/sqlite-transaction.js";
import { loggingState } from "../logging/state.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "./openclaw-state-db.js";
export class OpenClawStateLeaseError extends Error {
    code;
    constructor(message, options) {
        super(message, { cause: options.cause });
        this.name = "OpenClawStateLeaseError";
        this.code = options.code;
    }
}
const ACQUIRE_BACKOFF = {
    initialMs: 25,
    maxMs: 250,
    factor: 1.5,
    jitter: 0.25,
};
const MIN_LEASE_MS = 1000;
const LEASE_DB_BUSY_TIMEOUT_MS = 0;
const RELEASE_RETRY_TIMEOUT_MS = 2000;
const processExitLeaseCleanups = new Set();
let processExitListenerInstalled = false;
function runProcessExitLeaseCleanups() {
    processExitListenerInstalled = false;
    // Exit cleanup runs after CLI output routing is restored (for example after a
    // --json envelope already reached stdout). Lease release reopens the state
    // database and can emit diagnostics, so keep them on stderr to preserve
    // machine-readable stdout for the whole process lifetime.
    const previousForceConsoleToStderr = loggingState.forceConsoleToStderr;
    loggingState.forceConsoleToStderr = true;
    try {
        for (const cleanup of processExitLeaseCleanups) {
            try {
                cleanup();
            }
            catch {
                // Expiry still recovers a lease when synchronous process-exit cleanup loses a DB race.
            }
        }
        processExitLeaseCleanups.clear();
    }
    finally {
        loggingState.forceConsoleToStderr = previousForceConsoleToStderr;
    }
}
function registerProcessExitLeaseCleanup(cleanup) {
    processExitLeaseCleanups.add(cleanup);
    if (!processExitListenerInstalled) {
        process.once("exit", runProcessExitLeaseCleanups);
        processExitListenerInstalled = true;
    }
    return () => {
        processExitLeaseCleanups.delete(cleanup);
        if (processExitLeaseCleanups.size === 0 && processExitListenerInstalled) {
            process.removeListener("exit", runProcessExitLeaseCleanups);
            processExitListenerInstalled = false;
        }
    };
}
function leaseError(code, message, cause) {
    return new OpenClawStateLeaseError(message, {
        code,
        ...(cause === undefined ? {} : { cause }),
    });
}
function invalidInput(message) {
    return leaseError("OPENCLAW_STATE_LEASE_INVALID_INPUT", message);
}
function validateDuration(value, label, minimum, maximum) {
    if (!Number.isInteger(value) || value < minimum || value > maximum) {
        throw invalidInput(`${label} must be an integer between ${minimum} and ${maximum}`);
    }
    return value;
}
function validateNonEmptyString(value, label) {
    if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
        throw invalidInput(`${label} must be a non-empty string without NUL bytes`);
    }
    return value;
}
function validateOptions(options) {
    if (typeof options !== "object" || options === null || Array.isArray(options)) {
        throw invalidInput("state lease options must be an object");
    }
    if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) {
        throw invalidInput("state lease signal must be an AbortSignal");
    }
    const database = options.database;
    if (typeof database !== "object" || database === null || Array.isArray(database)) {
        throw invalidInput("state lease database must be an object");
    }
    if (database.scope !== "shared") {
        throw invalidInput("state lease database scope must be shared");
    }
    const leaseLabel = options.leaseLabel === undefined
        ? "state lease"
        : validateNonEmptyString(options.leaseLabel, "state lease label");
    const operationLabel = options.operationLabel === undefined
        ? "state.lease"
        : validateNonEmptyString(options.operationLabel, "state lease operationLabel");
    return {
        scope: validateNonEmptyString(options.scope, `${leaseLabel} scope`),
        key: validateNonEmptyString(options.key, `${leaseLabel} key`),
        database,
        leaseMs: validateDuration(options.leaseMs, `${leaseLabel} leaseMs`, MIN_LEASE_MS, MAX_TIMER_TIMEOUT_MS),
        waitMs: validateDuration(options.waitMs, `${leaseLabel} waitMs`, 0, MAX_TIMER_TIMEOUT_MS),
        signal: options.signal,
        leaseLabel,
        operationLabel,
    };
}
function withLeaseWriteTransaction(database, operationLabel, operation, busyTimeoutMs = LEASE_DB_BUSY_TIMEOUT_MS) {
    const stateDatabase = openOpenClawStateDatabase(database.options);
    const run = () => runOpenClawStateWriteTransaction(({ db }) => operation(db, getNodeSqliteKysely(db)), database.options, { operationLabel, busyTimeoutMs });
    return runWithSqliteBusyTimeout(stateDatabase.db, busyTimeoutMs, run);
}
function withLeaseRead(database, operation) {
    const sqlite = openOpenClawStateDatabase(database.options).db;
    return operation(sqlite, getNodeSqliteKysely(sqlite));
}
function tryAcquire(params) {
    return withLeaseWriteTransaction(params.database, params.operationLabel, (db, kysely) => {
        // BEGIN IMMEDIATE may wait on SQLite. Sample only after admission so a
        // successful insert never commits an already-expired lease.
        const now = Date.now();
        executeSqliteQuerySync(db, kysely
            .deleteFrom("state_leases")
            .where("scope", "=", params.scope)
            .where("lease_key", "=", params.key)
            .where("expires_at", "<=", now));
        const expiresAt = now + params.leaseMs;
        const inserted = executeSqliteQuerySync(db, kysely
            .insertInto("state_leases")
            .values({
            scope: params.scope,
            lease_key: params.key,
            owner: params.owner,
            expires_at: expiresAt,
            heartbeat_at: now,
            payload_json: null,
            created_at: now,
            updated_at: now,
        })
            .onConflict((conflict) => conflict.columns(["scope", "lease_key"]).doNothing()));
        return inserted.numAffectedRows === 1n ? expiresAt : undefined;
    });
}
function renew(params) {
    return withLeaseWriteTransaction(params.database, params.operationLabel, (db, kysely) => {
        const now = Date.now();
        const expiresAt = now + params.leaseMs;
        const updated = executeSqliteQuerySync(db, kysely
            .updateTable("state_leases")
            .set({ expires_at: expiresAt, heartbeat_at: now, updated_at: now })
            .where("scope", "=", params.scope)
            .where("lease_key", "=", params.key)
            .where("owner", "=", params.owner)
            .where("expires_at", ">", now));
        if (updated.numAffectedRows !== 1n) {
            throw leaseError("OPENCLAW_STATE_LEASE_LOST", `${params.leaseLabel} ${params.scope}/${params.key} was lost`);
        }
        return expiresAt;
    });
}
function assertLeaseOwnedInDatabase(database, kysely, params) {
    const now = Date.now();
    const row = executeSqliteQueryTakeFirstSync(database, kysely
        .selectFrom("state_leases")
        .select("owner")
        .where("scope", "=", params.scope)
        .where("lease_key", "=", params.key)
        .where("owner", "=", params.owner)
        .where("expires_at", ">", now));
    if (!row) {
        throw leaseError("OPENCLAW_STATE_LEASE_LOST", `${params.leaseLabel} ${params.scope}/${params.key} was lost`);
    }
}
function verifyLeaseOwnership(params) {
    try {
        if (params.transaction) {
            assertLeaseOwnedInDatabase(params.transaction, getNodeSqliteKysely(params.transaction), params);
            return;
        }
        if (!params.database) {
            throw new Error("state lease ownership check requires a database");
        }
        withLeaseRead(params.database, (db, kysely) => assertLeaseOwnedInDatabase(db, kysely, params));
    }
    catch (error) {
        if (error instanceof OpenClawStateLeaseError) {
            throw error;
        }
        throw leaseError("OPENCLAW_STATE_LEASE_STORAGE_FAILED", `failed to verify ${params.leaseLabel} ${params.scope}/${params.key}`, error);
    }
}
function release(params) {
    withLeaseWriteTransaction(params.database, params.operationLabel, (db, kysely) => {
        executeSqliteQuerySync(db, kysely
            .deleteFrom("state_leases")
            .where("scope", "=", params.scope)
            .where("lease_key", "=", params.key)
            .where("owner", "=", params.owner));
    });
}
async function releaseBestEffort(params) {
    const deadline = performance.now() + RELEASE_RETRY_TIMEOUT_MS;
    let attempt = 0;
    while (true) {
        try {
            release(params);
            return;
        }
        catch (error) {
            const now = performance.now();
            if (!isSqliteLockError(error) || now >= deadline) {
                return;
            }
            attempt += 1;
            // Lease transactions never block the event loop. Cleanup instead gives
            // ordinary cross-process writers a bounded async window to finish.
            await sleepWithAbort(Math.min(deadline - now, computeBackoff(ACQUIRE_BACKOFF, attempt)));
        }
    }
}
function abortError(signal, label, leaseLabel) {
    return leaseError("OPENCLAW_STATE_LEASE_ABORTED", `${leaseLabel} ${label} was aborted`, signal.reason);
}
/** Run one trusted operation under a host-owned SQLite lease. */
export async function withOpenClawStateLease(options, run) {
    const validated = validateOptions(options);
    if (validated.signal?.aborted) {
        throw abortError(validated.signal, "acquisition", validated.leaseLabel);
    }
    const owner = randomUUID();
    // Acquisition budgets are elapsed-time contracts. Wall-clock changes still
    // affect persisted expiry timestamps, but must not lengthen or shorten waits.
    const deadline = performance.now() + validated.waitMs;
    let attempt = 0;
    let confirmedExpiresAt;
    while (confirmedExpiresAt === undefined) {
        if (validated.signal?.aborted) {
            throw abortError(validated.signal, "acquisition", validated.leaseLabel);
        }
        try {
            confirmedExpiresAt = tryAcquire({
                database: validated.database,
                operationLabel: validated.operationLabel,
                scope: validated.scope,
                key: validated.key,
                owner,
                leaseMs: validated.leaseMs,
                leaseLabel: validated.leaseLabel,
            });
        }
        catch (error) {
            if (error instanceof OpenClawStateLeaseError) {
                throw error;
            }
            if (!isSqliteLockError(error)) {
                throw leaseError("OPENCLAW_STATE_LEASE_STORAGE_FAILED", `failed to acquire ${validated.leaseLabel} ${validated.scope}/${validated.key}`, error);
            }
        }
        const now = performance.now();
        if (confirmedExpiresAt !== undefined) {
            if (validated.signal?.aborted || (validated.waitMs > 0 && now >= deadline)) {
                await releaseBestEffort({
                    database: validated.database,
                    operationLabel: validated.operationLabel,
                    scope: validated.scope,
                    key: validated.key,
                    owner,
                    leaseLabel: validated.leaseLabel,
                });
                if (validated.signal?.aborted) {
                    throw abortError(validated.signal, "acquisition", validated.leaseLabel);
                }
                throw leaseError("OPENCLAW_STATE_LEASE_TIMEOUT", `timed out waiting for ${validated.leaseLabel} ${validated.scope}/${validated.key}`);
            }
            break;
        }
        if (now >= deadline) {
            throw leaseError("OPENCLAW_STATE_LEASE_TIMEOUT", `timed out waiting for ${validated.leaseLabel} ${validated.scope}/${validated.key}`);
        }
        attempt += 1;
        const delayMs = Math.min(deadline - now, computeBackoff(ACQUIRE_BACKOFF, attempt));
        try {
            await sleepWithAbort(delayMs, validated.signal);
        }
        catch (error) {
            if (validated.signal?.aborted) {
                throw abortError(validated.signal, "acquisition", validated.leaseLabel);
            }
            throw error;
        }
    }
    const identity = {
        scope: validated.scope,
        key: validated.key,
        owner,
        leaseLabel: validated.leaseLabel,
    };
    // `process.exit()` skips async `finally` blocks. Release synchronously so a normal CLI error
    // cannot strand the lease until its TTL and block the next lifecycle command.
    const unregisterProcessExitCleanup = registerProcessExitLeaseCleanup(() => {
        release({
            ...identity,
            database: validated.database,
            operationLabel: validated.operationLabel,
        });
    });
    const leaseLost = new AbortController();
    const operationSignal = validated.signal
        ? AbortSignal.any([validated.signal, leaseLost.signal])
        : leaseLost.signal;
    const heartbeatMs = Math.max(250, Math.min(30000, Math.floor(validated.leaseMs / 3)));
    let expiryTimer;
    const abortLost = (cause) => {
        if (!leaseLost.signal.aborted) {
            leaseLost.abort(cause instanceof OpenClawStateLeaseError
                ? cause
                : leaseError("OPENCLAW_STATE_LEASE_LOST", `${validated.leaseLabel} ${validated.scope}/${validated.key} expired`, cause));
        }
    };
    const scheduleExpiry = () => {
        if (expiryTimer) {
            clearTimeout(expiryTimer);
        }
        expiryTimer = setTimeout(() => abortLost(), Math.max(1, (confirmedExpiresAt ?? Date.now()) - Date.now()));
        expiryTimer.unref?.();
    };
    scheduleExpiry();
    const heartbeat = setInterval(() => {
        try {
            confirmedExpiresAt = renew({
                ...identity,
                database: validated.database,
                operationLabel: validated.operationLabel,
                leaseMs: validated.leaseMs,
            });
            scheduleExpiry();
        }
        catch (error) {
            if (error instanceof OpenClawStateLeaseError && error.code === "OPENCLAW_STATE_LEASE_LOST") {
                abortLost(error);
            }
            else if (confirmedExpiresAt !== undefined && Date.now() >= confirmedExpiresAt) {
                abortLost(error);
            }
        }
    }, heartbeatMs);
    heartbeat.unref?.();
    const assertOperationOwned = () => {
        if (leaseLost.signal.aborted) {
            throw leaseLost.signal.reason;
        }
        if (validated.signal?.aborted) {
            throw abortError(validated.signal, "operation", validated.leaseLabel);
        }
        verifyLeaseOwnership({ ...identity, database: validated.database });
    };
    const assertOperationOwnedInTransaction = (database) => {
        if (leaseLost.signal.aborted) {
            throw leaseLost.signal.reason;
        }
        if (validated.signal?.aborted) {
            throw abortError(validated.signal, "operation", validated.leaseLabel);
        }
        verifyLeaseOwnership({ ...identity, transaction: database });
    };
    try {
        let result;
        try {
            // Acquisition and callback entry are separate scheduling points. A
            // suspended process must not enter after its persisted lease expires.
            assertOperationOwned();
            result = await run({
                signal: operationSignal,
                assertOwned: assertOperationOwned,
                assertOwnedInTransaction: assertOperationOwnedInTransaction,
            });
        }
        catch (error) {
            if (leaseLost.signal.aborted) {
                throw leaseLost.signal.reason;
            }
            if (validated.signal?.aborted) {
                throw abortError(validated.signal, "operation", validated.leaseLabel);
            }
            throw error;
        }
        if (leaseLost.signal.aborted) {
            throw leaseLost.signal.reason;
        }
        if (validated.signal?.aborted) {
            throw abortError(validated.signal, "operation", validated.leaseLabel);
        }
        verifyLeaseOwnership({ ...identity, database: validated.database });
        return result;
    }
    finally {
        unregisterProcessExitCleanup();
        clearInterval(heartbeat);
        if (expiryTimer) {
            clearTimeout(expiryTimer);
        }
        await releaseBestEffort({
            ...identity,
            database: validated.database,
            operationLabel: validated.operationLabel,
        });
    }
}
