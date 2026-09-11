/** Public cron store load/save API backed entirely by shared SQLite state. */
import fs from "node:fs";
import path from "node:path";
import { expandHomePrefix } from "../infra/home-dir.js";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { openNodeSqliteDatabase } from "../infra/node-sqlite.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../state/openclaw-state-db.js";
import { resolveOpenClawStateSqlitePath } from "../state/openclaw-state-db.paths.js";
import { resolveConfigDir } from "../utils.js";
import { readCronStoreStatePath } from "./store/config-state.js";
import { cronStoreKey } from "./store/key.js";
import { saveCronQuarantinedJobs } from "./store/quarantine.js";
import { assertCronStoreCanPersist, deleteStaleCronJobFamilyRows, loadedCronStoreFromRows, loadCronRows, replaceCronRows, updateCronRuntimeRows, } from "./store/row-codec.js";
import { loadCronRuntimeAuthorities, repairCronRuntimeAuthorityRows, replaceCronRuntimeAuthorityRows, } from "./store/runtime-authority-store.js";
export { loadCronQuarantinedJobs, saveCronQuarantinedJobs } from "./store/quarantine.js";
const MAX_TRACKED_CRON_STORE_REVISIONS = 64;
const cronStoreRevisions = new Map();
let nextCronStoreRevision = 0;
/** Reads the process-local committed revision for one canonical SQLite partition. */
export function getCronJobsStoreRevision(storePath) {
    return cronStoreRevisions.get(cronStoreKey(storePath)) ?? 0;
}
export function noteCronJobsStoreCommit(storeKey) {
    // A bounded monotonic fact invalidates sibling service snapshots without
    // polling SQLite or discarding the current scheduler's transient run state.
    cronStoreRevisions.delete(storeKey);
    cronStoreRevisions.set(storeKey, ++nextCronStoreRevision);
    pruneMapToMaxSize(cronStoreRevisions, MAX_TRACKED_CRON_STORE_REVISIONS);
}
function resolveDefaultCronDir(env) {
    return path.join(resolveConfigDir(env), "cron");
}
function resolveDefaultCronStorePath(env) {
    return path.join(resolveDefaultCronDir(env), "jobs.json");
}
/** Resolves the cron jobs store path, expanding home-relative user input. */
export function resolveCronJobsStorePath(storePath, env = process.env) {
    const selected = storePath?.trim() || readCronStoreStatePath(env);
    if (selected) {
        const raw = selected.trim();
        if (raw.startsWith("~")) {
            return path.resolve(expandHomePrefix(raw, { env }));
        }
        return path.resolve(raw);
    }
    return resolveDefaultCronStorePath(env);
}
/** Resolves the active cron partition from runtime config and environment. */
export function resolveCronJobsStorePathFromConfig(cfg, env = process.env) {
    const store = cfg.cron?.store;
    return resolveCronJobsStorePath(typeof store === "string" ? store : undefined, env);
}
/** Loads cron jobs plus config/runtime sidecars from the SQLite-backed store. */
export async function loadCronJobsStoreWithConfigJobs(storePath) {
    const resolvedStorePath = path.resolve(storePath);
    const storeKey = cronStoreKey(resolvedStorePath);
    const database = openOpenClawStateDatabase().db;
    const rows = loadCronRows(database, storeKey);
    if (rows.length > 0) {
        const loaded = loadedCronStoreFromRows(rows);
        const authority = loadCronRuntimeAuthorities({
            db: database,
            storeKey,
            jobs: loaded.store.jobs,
        });
        repairLoadedCronRuntimeAuthority({
            storeKey,
            jobIds: authority.repairJobIds,
        });
        return loaded;
    }
    return {
        store: { version: 1, jobs: [] },
        configJobs: [],
        configJobIndexes: [],
        configJobRuntimeEntries: [],
        invalidConfigRows: [],
    };
}
function repairLoadedCronRuntimeAuthority(params) {
    if (params.jobIds.length === 0) {
        return;
    }
    const repaired = runOpenClawStateWriteTransaction(({ db }) => {
        const rows = loadCronRows(db, params.storeKey);
        if (rows.length === 0) {
            return false;
        }
        const loaded = loadedCronStoreFromRows(rows);
        return repairCronRuntimeAuthorityRows({
            db,
            storeKey: params.storeKey,
            jobs: loaded.store.jobs,
            jobIds: params.jobIds,
        });
    }, {}, { operationLabel: "cron.runtime-authority-repair" });
    if (repaired) {
        noteCronJobsStoreCommit(params.storeKey);
    }
}
/** Removes an owned declarative job family left under obsolete absolute store keys. */
export function removeStaleCronJobFamilyRows(storePath, family) {
    const activeStoreKey = cronStoreKey(path.resolve(storePath));
    return runOpenClawStateWriteTransaction(({ db }) => deleteStaleCronJobFamilyRows(db, activeStoreKey, family), {}, { operationLabel: "cron.job-family-adoption" });
}
function emptyLoadedCronStore() {
    return {
        store: { version: 1, jobs: [] },
        configJobs: [],
        configJobIndexes: [],
        configJobRuntimeEntries: [],
        invalidConfigRows: [],
    };
}
function tableExists(db, tableName) {
    return (db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(tableName) !== undefined);
}
/** Loads cron jobs from an existing SQLite store without creating or migrating state. */
export async function loadCronJobsStoreWithConfigJobsReadOnly(storePath, env = process.env) {
    const statePath = resolveOpenClawStateSqlitePath(env);
    if (!fs.existsSync(statePath)) {
        return emptyLoadedCronStore();
    }
    const resolvedStorePath = path.resolve(storePath);
    const storeKey = cronStoreKey(resolvedStorePath);
    const db = openNodeSqliteDatabase(statePath, { readOnly: true });
    try {
        if (!tableExists(db, "cron_jobs")) {
            return emptyLoadedCronStore();
        }
        const rows = loadCronRows(db, storeKey);
        if (rows.length > 0) {
            const loaded = loadedCronStoreFromRows(rows);
            loadCronRuntimeAuthorities({ db, storeKey, jobs: loaded.store.jobs });
            return loaded;
        }
        return emptyLoadedCronStore();
    }
    finally {
        db.close();
    }
}
/** Loads only the persisted cron job store payload. */
export async function loadCronJobsStore(storePath) {
    return (await loadCronJobsStoreWithConfigJobs(storePath)).store;
}
/** Synchronously loads only the persisted cron job store payload. */
export function loadCronJobsStoreSync(storePath) {
    const resolvedStorePath = path.resolve(storePath);
    const storeKey = cronStoreKey(resolvedStorePath);
    const database = openOpenClawStateDatabase().db;
    const rows = loadCronRows(database, storeKey);
    if (rows.length > 0) {
        const loaded = loadedCronStoreFromRows(rows);
        const authority = loadCronRuntimeAuthorities({
            db: database,
            storeKey,
            jobs: loaded.store.jobs,
        });
        repairLoadedCronRuntimeAuthority({
            storeKey,
            jobIds: authority.repairJobIds,
        });
        return loaded.store;
    }
    return { version: 1, jobs: [] };
}
export async function saveCronJobsStore(storePath, store, opts) {
    const resolvedStorePath = path.resolve(storePath);
    const storeKey = cronStoreKey(resolvedStorePath);
    const stateOnly = opts?.stateOnly === true && !opts.quarantine?.entries.length;
    if (!stateOnly) {
        assertCronStoreCanPersist(store);
    }
    runOpenClawStateWriteTransaction((database) => {
        opts?.transactionHooks?.beforeWrite?.(database.db);
        if (opts?.quarantine?.entries.length) {
            saveCronQuarantinedJobs({
                storePath: resolvedStorePath,
                entries: opts.quarantine.entries,
                nowMs: opts.quarantine.nowMs,
                database,
            });
        }
        // Hot-path timer updates mutate runtime columns only; malformed-row
        // quarantine and full replacement commit together or roll back together.
        if (stateOnly) {
            updateCronRuntimeRows(database.db, storeKey, store);
            opts?.transactionHooks?.afterWrite?.(database.db);
            return;
        }
        const normalizedJobs = replaceCronRows(database.db, storeKey, store);
        replaceCronRuntimeAuthorityRows({ db: database.db, storeKey, jobs: normalizedJobs });
        opts?.transactionHooks?.afterWrite?.(database.db);
    });
    // Timeout outcomes may commit before their runner settles. Only after this
    // commit may a deferred receipt terminal request become externally visible.
    opts?.transactionHooks?.afterCommit?.();
    noteCronJobsStoreCommit(storeKey);
}
/** Atomically acquire doctor migration metadata and replace cron rows only for the winner. */
export async function saveCronJobsStoreWithMetadata(storePath, store, acquireMetadata, quarantine) {
    const resolvedStorePath = path.resolve(storePath);
    const storeKey = cronStoreKey(resolvedStorePath);
    assertCronStoreCanPersist(store);
    const committed = runOpenClawStateWriteTransaction((database) => {
        if (!acquireMetadata(database.db)) {
            return false;
        }
        if (quarantine?.entries.length) {
            saveCronQuarantinedJobs({
                storePath: resolvedStorePath,
                entries: quarantine.entries,
                nowMs: quarantine.nowMs,
                database,
            });
        }
        const normalizedJobs = replaceCronRows(database.db, storeKey, store);
        replaceCronRuntimeAuthorityRows({ db: database.db, storeKey, jobs: normalizedJobs });
        return true;
    });
    if (committed) {
        noteCronJobsStoreCommit(storeKey);
    }
    return committed;
}
// Public plugin SDK seam; core callers use the SQLite-backed cron-jobs names above.
/** Resolves the public plugin-SDK cron store path. */
export function resolveCronStorePath(storePath) {
    return resolveCronJobsStorePath(storePath);
}
/** Plugin-SDK alias for loading the cron store. */
export async function loadCronStore(storePath) {
    return await loadCronJobsStore(storePath);
}
/** Plugin-SDK alias for saving the cron store. */
export async function saveCronStore(storePath, store, opts) {
    await saveCronJobsStore(storePath, store, opts);
}
