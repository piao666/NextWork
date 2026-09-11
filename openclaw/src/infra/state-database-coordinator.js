// Coordinates Gateway presence and shared-state lifecycle operations outside removable state.
import os from "node:os";
import path from "node:path";
import { resolvePathViaExistingAncestorSync } from "./boundary-path.js";
import { sha256HexPrefixCore } from "./crypto-digest.js";
import { tryAcquireExclusiveSqliteCoordinator } from "./node-sqlite.js";
import { ensurePrivateSqliteCoordinatorDirectory, runWithSqliteCoordinator, SqliteCoordinatorError, } from "./sqlite-coordinator.js";
const heldCoordinators = new Map();
export class StateDatabaseCoordinatorContentionError extends SqliteCoordinatorError {
    constructor(family) {
        super(`another OpenClaw process owns ${family}`);
        this.name = "StateDatabaseCoordinatorContentionError";
    }
}
class StateSchemaMutationConflictError extends SqliteCoordinatorError {
    constructor(databasePath, cause) {
        super(`OpenClaw refused shared state schema mutation at ${databasePath} because another Gateway owns that state directory. Stop that Gateway or perform the update through its managed restart path, then retry.`, cause);
        this.name = "StateSchemaMutationConflictError";
    }
}
export function resolveStateLifecycleRuntimeDirectory() {
    return process.platform === "win32"
        ? path.join(os.homedir(), "AppData", "Local", "OpenClaw", "locks")
        : "/tmp";
}
function resolveLifecycleCoordinatorPath(family, params) {
    const canonicalDatabasePath = resolvePathViaExistingAncestorSync(params.databasePath);
    const canonicalRuntimeDirectory = resolvePathViaExistingAncestorSync(params.runtimeDirectory);
    // The predecessor state-local coordinator shipped only in v2026.8.1-beta.2.
    // Keep one current stable runtime path; beta-only peers are not upgrade-compatible.
    const suffix = params.uid === undefined ? "openclaw-state-locks" : `openclaw-state-locks-${params.uid}`;
    return path.join(canonicalRuntimeDirectory, suffix, `${family}.${sha256HexPrefixCore(canonicalDatabasePath, 8)}.lock.sqlite`);
}
export function resolveStateDatabaseCoordinatorPath(params) {
    return resolveLifecycleCoordinatorPath("state-lifecycle", params);
}
function acquireLifecycleCoordinator(family, params) {
    const coordinatorPath = params.coordinatorPath ??
        resolveLifecycleCoordinatorPath(family, {
            databasePath: params.databasePath,
            runtimeDirectory: params.runtimeDirectory ?? resolveStateLifecycleRuntimeDirectory(),
            uid: params.uid ?? (typeof process.getuid === "function" ? process.getuid() : undefined),
        });
    const held = heldCoordinators.get(coordinatorPath);
    if (held) {
        held.references += 1;
    }
    else {
        ensurePrivateSqliteCoordinatorDirectory(path.dirname(coordinatorPath), `${family} coordinator`);
        const coordinator = tryAcquireExclusiveSqliteCoordinator(coordinatorPath, {
            busyTimeoutMs: params.busyTimeoutMs,
        });
        if (!coordinator) {
            throw new StateDatabaseCoordinatorContentionError(family);
        }
        heldCoordinators.set(coordinatorPath, { coordinator, references: 1 });
    }
    let released = false;
    return {
        path: coordinatorPath,
        release: () => {
            if (released) {
                return;
            }
            released = true;
            const current = heldCoordinators.get(coordinatorPath);
            if (!current) {
                return;
            }
            current.references -= 1;
            if (current.references > 0) {
                return;
            }
            heldCoordinators.delete(coordinatorPath);
            try {
                current.coordinator.release();
            }
            catch (error) {
                throw new SqliteCoordinatorError(`failed to release ${family} coordinator`, error);
            }
        },
    };
}
export function acquireGatewayLifecycleCoordinator(params) {
    return acquireLifecycleCoordinator("gateway-lifecycle", params);
}
export function acquireStateDatabaseCoordinator(params) {
    return acquireLifecycleCoordinator("state-lifecycle", params);
}
/** Fence schema mutation against another process's live Gateway owner. */
export function withStateSchemaFence(params, operation) {
    let coordinator;
    try {
        // Never wait while the caller holds the state-lifecycle coordinator. A
        // running Gateway must win immediately so lock ordering cannot deadlock.
        coordinator = acquireGatewayLifecycleCoordinator({
            ...params,
            busyTimeoutMs: 0,
        });
    }
    catch (error) {
        if (error instanceof StateDatabaseCoordinatorContentionError) {
            throw new StateSchemaMutationConflictError(params.databasePath, error);
        }
        throw error;
    }
    return runWithSqliteCoordinator(coordinator, "state schema mutation", operation);
}
