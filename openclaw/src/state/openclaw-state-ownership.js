import { existsSync } from "node:fs";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { isGatewayExternallySupervised } from "../infra/gateway-supervision.js";
import { openNodeSqliteDatabase } from "../infra/node-sqlite.js";
import { normalizeSqliteNonNegativeInteger } from "../infra/sqlite-busy-timeout.js";
import { createSqliteLifecycleAggregateError, runWithSqliteCoordinator, } from "../infra/sqlite-coordinator.js";
import { quarantineOrphanedSqliteSidecars } from "../infra/sqlite-files.js";
import { prepareSqliteReadOnlyLocation, prepareSqliteReadOnlyLocationSync, } from "../infra/sqlite-readonly-location.js";
import { isSqliteLockError } from "../infra/sqlite-transaction.js";
import { acquireStateDatabaseCoordinator, StateDatabaseCoordinatorContentionError, } from "../infra/state-database-coordinator.js";
import { OPENCLAW_SQLITE_BUSY_TIMEOUT_MS } from "./openclaw-state-db-contract.js";
import { tableExists } from "./openclaw-state-db-schema-helpers.js";
export const STATE_SUPERVISION_KEY = "gateway.supervision";
const MAX_OWNERSHIP_TIMESTAMP_MS = 8640000000000000;
const MANAGER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
export class OpenClawStateOwnershipError extends Error {
}
export function isOpenClawStateWriteContentionError(error) {
    return error instanceof StateDatabaseCoordinatorContentionError || isSqliteLockError(error);
}
export class OpenClawStateOwnershipMetadataError extends OpenClawStateOwnershipError {
    databasePath;
    constructor(databasePath, message) {
        super(`OpenClaw shared state ownership metadata is invalid at ${databasePath}: ${message}. ` +
            "Repair it with OPENCLAW_SUPERVISOR_MODE=external openclaw database ownership claim --manager <manager-id>.");
        this.databasePath = databasePath;
        this.name = "OpenClawStateOwnershipMetadataError";
    }
}
class OpenClawStateExternalOwnershipError extends OpenClawStateOwnershipError {
    databasePath;
    managerId;
    constructor(databasePath, managerId) {
        super(`OpenClaw shared state database ${databasePath} is externally supervised by ${managerId}. ` +
            "Use that external supervisor with OPENCLAW_SUPERVISOR_MODE=external for writable operations.");
        this.databasePath = databasePath;
        this.managerId = managerId;
        this.name = "OpenClawStateExternalOwnershipError";
    }
}
export function normalizeOpenClawStateManagerId(managerId) {
    const normalized = managerId.trim();
    if (!MANAGER_ID_PATTERN.test(normalized)) {
        throw new Error("External state ownership manager id must be a 1-128 character ASCII identifier.");
    }
    return normalized;
}
function parseExternalOwnership(valueJson, databasePath) {
    let value;
    try {
        value = JSON.parse(valueJson);
    }
    catch {
        throw new OpenClawStateOwnershipMetadataError(databasePath, "reserved value is not valid JSON");
    }
    const record = isRecord(value) ? value : undefined;
    const keys = record ? Object.keys(record).toSorted().join(",") : "";
    const managerId = record?.managerId;
    const claimedAt = record?.claimedAt;
    if (keys !== "claimedAt,managerId,mode,version" ||
        record?.version !== 1 ||
        record?.mode !== "external" ||
        typeof managerId !== "string" ||
        !MANAGER_ID_PATTERN.test(managerId) ||
        typeof claimedAt !== "number" ||
        !Number.isSafeInteger(claimedAt) ||
        claimedAt < 0 ||
        claimedAt > MAX_OWNERSHIP_TIMESTAMP_MS) {
        throw new OpenClawStateOwnershipMetadataError(databasePath, "reserved value does not match the version 1 external ownership contract");
    }
    return {
        version: 1,
        mode: "external",
        managerId,
        claimedAt,
    };
}
/** Inspect the reserved ownership row without entering the shared-state lifecycle. */
export function inspectOpenClawStateOwnershipFromDatabase(database, databasePath, configMachineStateTableReady = false) {
    if (!configMachineStateTableReady && !tableExists(database, "config_machine_state")) {
        return null;
    }
    const row = database
        .prepare("SELECT value_json FROM config_machine_state WHERE state_key = ? LIMIT 1")
        .get(STATE_SUPERVISION_KEY);
    if (!row) {
        return null;
    }
    if (typeof row.value_json !== "string") {
        throw new OpenClawStateOwnershipMetadataError(databasePath, "reserved value is not text");
    }
    return parseExternalOwnership(row.value_json, databasePath);
}
function inspectOwnershipThroughConnection(location, databasePath) {
    const database = openNodeSqliteDatabase(location, { readOnly: true });
    try {
        database.exec(`PRAGMA busy_timeout = ${OPENCLAW_SQLITE_BUSY_TIMEOUT_MS}; PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;`);
        return inspectOpenClawStateOwnershipFromDatabase(database, databasePath);
    }
    finally {
        database.close();
    }
}
function inspectJournalAwarePublicOwnership(databasePath) {
    const prepared = prepareSqliteReadOnlyLocationSync(databasePath);
    try {
        return inspectOwnershipThroughConnection(prepared.location, databasePath);
    }
    finally {
        prepared.cleanup();
    }
}
function inspectOwnershipWhileCoordinatorHeld(databasePath, busyTimeoutMs) {
    const resolvedPath = path.resolve(databasePath);
    if (!existsSync(resolvedPath)) {
        return null;
    }
    // Write admission owns locking and recovery while the coordinator is held.
    // Inspect the live committed view without cloning a potentially busy family.
    const database = openNodeSqliteDatabase(resolvedPath);
    try {
        database.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}; PRAGMA trusted_schema = OFF;`);
        return inspectOpenClawStateOwnershipFromDatabase(database, resolvedPath);
    }
    finally {
        database.close();
    }
}
function acquireOpenClawStateOwnershipCoordinator(databasePath, busyTimeoutMs) {
    return acquireStateDatabaseCoordinator({
        databasePath,
        busyTimeoutMs,
    });
}
export function runWithOpenClawStateOwnershipCoordinator(databasePath, operationLabel, operation) {
    return runWithSqliteCoordinator(acquireOpenClawStateOwnershipCoordinator(databasePath, OPENCLAW_SQLITE_BUSY_TIMEOUT_MS), operationLabel, operation);
}
/** Inspect one resolved state database path without mutating its state tree. */
export function inspectOpenClawStateOwnershipAtPath(databasePath) {
    const resolvedPath = path.resolve(databasePath);
    if (!existsSync(resolvedPath)) {
        return null;
    }
    return inspectJournalAwarePublicOwnership(resolvedPath);
}
function assertOwnershipAllowsWrite(status, databasePath, env) {
    if (status && !isGatewayExternallySupervised(env)) {
        throw new OpenClawStateExternalOwnershipError(databasePath, status.managerId);
    }
}
/** Fence and hold one path-based mutation until its main-file preamble is complete. */
function acquireOpenClawStateWriteAccess(options) {
    const resolvedPath = path.resolve(options.databasePath);
    const busyTimeoutMs = normalizeSqliteNonNegativeInteger(options.busyTimeoutMs ?? OPENCLAW_SQLITE_BUSY_TIMEOUT_MS, "busyTimeoutMs");
    const access = acquireOpenClawStateOwnershipCoordinator(resolvedPath, busyTimeoutMs);
    try {
        quarantineOrphanedSqliteSidecars(resolvedPath);
        assertOwnershipAllowsWrite(inspectOwnershipWhileCoordinatorHeld(resolvedPath, busyTimeoutMs), resolvedPath, options.env ?? process.env);
        return access;
    }
    catch (operationError) {
        let releaseFailed = false;
        let releaseError;
        try {
            access.release();
        }
        catch (error) {
            releaseFailed = true;
            releaseError = error;
        }
        if (releaseFailed) {
            throw createSqliteLifecycleAggregateError([operationError, releaseError], "state ownership inspection and coordinator release both failed", operationError);
        }
        throw operationError;
    }
}
export function runWithOpenClawStateWriteAccess(options, operationLabel, operation) {
    return runWithSqliteCoordinator(acquireOpenClawStateWriteAccess(options), operationLabel, operation);
}
/** Check write admission; callers may defer orphan-sidecar recovery until mutation is certain. */
export async function assertOpenClawStateWriteAllowedAtPath(options) {
    const databasePath = path.resolve(options.databasePath);
    const recoverOrphanedSidecars = options.recoverOrphanedSidecars !== false;
    if (recoverOrphanedSidecars) {
        quarantineOrphanedSqliteSidecars(databasePath);
    }
    if (!existsSync(databasePath)) {
        return;
    }
    const env = options.env ?? process.env;
    if (recoverOrphanedSidecars && isGatewayExternallySupervised(env)) {
        runWithOpenClawStateWriteAccess({ ...options, databasePath }, "shared state write admission", () => undefined);
        return;
    }
    const prepared = await prepareSqliteReadOnlyLocation(databasePath);
    try {
        assertOwnershipAllowsWrite(inspectOwnershipThroughConnection(prepared.location, databasePath), databasePath, env);
    }
    finally {
        prepared.cleanup();
    }
}
/** Fence shared-state writes once an external manager has claimed ownership. */
export function assertOpenClawStateWriteAllowed(options) {
    const resolvedPath = path.resolve(options.databasePath);
    const status = inspectOpenClawStateOwnershipFromDatabase(options.database, resolvedPath, options.schemaReady);
    assertOwnershipAllowsWrite(status, resolvedPath, options.env ?? process.env);
}
