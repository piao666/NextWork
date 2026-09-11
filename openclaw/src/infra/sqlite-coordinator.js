import fs from "node:fs";
import { applyPrivateModeSync } from "./private-mode.js";
export class SqliteCoordinatorError extends Error {
    cause;
    constructor(message, cause) {
        super(message);
        this.cause = cause;
        this.name = "SqliteCoordinatorError";
    }
}
export function createSqliteLifecycleAggregateError(errors, message, cause) {
    return new AggregateError(errors, message, { cause });
}
export function runWithSqliteCoordinator(coordinator, operationLabel, operation) {
    let result;
    try {
        result = operation();
        if (result && typeof result.then === "function") {
            throw new SqliteCoordinatorError(`${operationLabel} must remain synchronous`);
        }
    }
    catch (operationError) {
        let releaseFailed = false;
        let releaseError;
        try {
            coordinator.release();
        }
        catch (error) {
            releaseFailed = true;
            releaseError = error;
        }
        if (releaseFailed) {
            throw createSqliteLifecycleAggregateError([operationError, releaseError], `${operationLabel} and coordinator release both failed`, operationError);
        }
        throw operationError;
    }
    try {
        coordinator.release();
    }
    catch (releaseError) {
        throw new SqliteCoordinatorError(`${operationLabel} completed, but releasing its coordinator failed`, releaseError);
    }
    return result;
}
export function ensurePrivateSqliteCoordinatorDirectory(directoryPath, coordinatorLabel) {
    try {
        fs.mkdirSync(directoryPath, { mode: 0o700, recursive: true });
    }
    catch (error) {
        if (error.code !== "EEXIST") {
            throw error;
        }
    }
    const stats = fs.lstatSync(directoryPath);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
        throw new SqliteCoordinatorError(`${coordinatorLabel} directory must be a real directory`);
    }
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
    if (uid !== undefined && stats.uid !== uid) {
        throw new SqliteCoordinatorError(`${coordinatorLabel} directory belongs to another user`);
    }
    if (process.platform !== "win32") {
        applyPrivateModeSync(directoryPath, 0o700);
        const secured = fs.lstatSync(directoryPath);
        if (secured.isSymbolicLink() || !secured.isDirectory() || (secured.mode & 0o077) !== 0) {
            throw new SqliteCoordinatorError(`${coordinatorLabel} directory permissions are not private`);
        }
    }
}
