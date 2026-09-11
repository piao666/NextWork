import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../../infra/kysely-sync.js";
import { isLockOwnerDefinitelyStale } from "../../infra/stale-lock-file.js";
import { withExistingOpenClawStateDatabaseReadOnly } from "../../state/openclaw-state-db-readonly.js";
import { tableExists } from "../../state/openclaw-state-db-schema-helpers.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../../state/openclaw-state-db.js";
function dbFor(env) {
    return openOpenClawStateDatabase({ env }).db;
}
function kyselyFor(db) {
    return getNodeSqliteKysely(db);
}
function kyselyProvisionedFor(db) {
    return getNodeSqliteKysely(db);
}
function kyselyLeaseFor(db) {
    return getNodeSqliteKysely(db);
}
function parseRunEndCleanup(raw) {
    if (raw == null) {
        return undefined;
    }
    try {
        const parsed = JSON.parse(raw);
        if (!isRecord(parsed) || !Number.isInteger(parsed.at) || parsed.at < 0) {
            return undefined;
        }
        const at = parsed.at;
        switch (parsed.outcome) {
            case "failed":
                return typeof parsed.reason === "string" &&
                    parsed.reason.length > 0 &&
                    parsed.reason.length <= 500
                    ? { outcome: parsed.outcome, at, reason: parsed.reason }
                    : undefined;
            case "removed-lossless":
            case "retained-busy":
            case "retained-dirty":
            case "retained-unpushed":
            case "retained-provisioned-drift":
                return parsed.reason === undefined ? { outcome: parsed.outcome, at } : undefined;
            default:
                return undefined;
        }
    }
    catch {
        return undefined;
    }
}
function rowToRecord(row) {
    const runEndCleanup = parseRunEndCleanup(row.run_end_cleanup_json);
    return {
        id: row.id,
        name: row.path.split(/[\\/]/).at(-1) ?? row.id,
        repoFingerprint: row.repo_fingerprint,
        repoRoot: row.repo_root,
        path: row.path,
        branch: row.branch,
        baseRef: row.base_ref,
        ownerKind: row.owner_kind,
        ...(row.owner_id ? { ownerId: row.owner_id } : {}),
        ...(row.snapshot_ref ? { snapshotRef: row.snapshot_ref } : {}),
        createdAt: row.created_at,
        lastActiveAt: row.last_active_at,
        ...(row.removed_at == null ? {} : { removedAt: row.removed_at }),
        ...(runEndCleanup ? { runEndCleanup } : {}),
    };
}
function recordToRow(record, provisionedPaths) {
    return {
        id: record.id,
        repo_fingerprint: record.repoFingerprint,
        repo_root: record.repoRoot,
        path: record.path,
        branch: record.branch,
        base_ref: record.baseRef,
        owner_kind: record.ownerKind,
        owner_id: record.ownerId ?? null,
        snapshot_ref: record.snapshotRef ?? null,
        created_at: record.createdAt,
        last_active_at: record.lastActiveAt,
        removed_at: record.removedAt ?? null,
        provisioned_paths_json: provisionedPaths === undefined ? null : JSON.stringify(provisionedPaths),
        run_end_cleanup_json: record.runEndCleanup === undefined ? null : JSON.stringify(record.runEndCleanup),
    };
}
function parseProvisionedData(raw) {
    if (raw === null) {
        return undefined;
    }
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return undefined;
        }
        return parsed.every((entry) => typeof entry === "string" ||
            (typeof entry === "object" &&
                entry !== null &&
                typeof entry.path === "string" &&
                (entry.mode === null ||
                    (Number.isInteger(entry.mode) &&
                        entry.mode >= 0 &&
                        entry.mode <= 0o7777)) &&
                Number.isInteger(entry.chunks) &&
                entry.chunks >= 0))
            ? parsed
            : undefined;
    }
    catch {
        return undefined;
    }
}
export function listRegistryWorktrees(env) {
    const db = dbFor(env);
    const query = kyselyFor(db)
        .selectFrom("worktrees")
        .selectAll()
        .orderBy("created_at", "desc")
        .orderBy("id", "asc");
    return executeSqliteQuerySync(db, query).rows.map(rowToRecord);
}
export function listRegistryWorktreesForMigration(env) {
    return (withExistingOpenClawStateDatabaseReadOnly(({ db }) => {
        if (!tableExists(db, "worktrees")) {
            return [];
        }
        const query = kyselyFor(db)
            .selectFrom("worktrees")
            .selectAll()
            .orderBy("created_at", "desc")
            .orderBy("id", "asc");
        return executeSqliteQuerySync(db, query).rows.map(rowToRecord);
    }, { env }) ?? []);
}
export function getRegistryWorktree(env, id) {
    const db = dbFor(env);
    const query = kyselyFor(db).selectFrom("worktrees").selectAll().where("id", "=", id);
    const row = executeSqliteQuerySync(db, query).rows[0];
    return row ? rowToRecord(row) : undefined;
}
export function getRegistryWorktreeProvisionedPaths(env, id) {
    const db = dbFor(env);
    const query = kyselyFor(db)
        .selectFrom("worktrees")
        .select("provisioned_paths_json")
        .where("id", "=", id);
    const row = executeSqliteQuerySync(db, query).rows[0];
    return parseProvisionedData(row?.provisioned_paths_json ?? null)?.map((entry) => typeof entry === "string" ? entry : entry.path);
}
export function hasLegacyRegistryWorktrees(env) {
    const db = dbFor(env);
    const query = kyselyFor(db)
        .selectFrom("worktrees")
        .select("id")
        .where("provisioned_paths_json", "is", null)
        .limit(1);
    return executeSqliteQuerySync(db, query).rows.length > 0;
}
export function discardLegacyRegistryWorktrees(env) {
    const db = dbFor(env);
    return runOpenClawStateWriteTransaction(() => Number(executeSqliteQuerySync(db, 
    // Retire every pre-ledger owner row so next use provisions canonically.
    // The checkout and branch stay untouched; doctor never deletes their user data.
    kyselyFor(db).deleteFrom("worktrees").where("provisioned_paths_json", "is", null)).numAffectedRows ?? 0n), { env });
}
export function rewriteRegistryWorktreePathsForMigration(env, rewrites) {
    if (rewrites.length === 0) {
        return 0;
    }
    const db = dbFor(env);
    // Only the state-migration owner may rewrite persisted worktree identity paths.
    // Runtime updates deliberately keep `path` outside their patch surface.
    return runOpenClawStateWriteTransaction(() => rewrites.reduce((count, rewrite) => count +
        Number(executeSqliteQuerySync(db, kyselyFor(db)
            .updateTable("worktrees")
            .set({ path: rewrite.toPath })
            .where("id", "=", rewrite.id)
            .where("path", "=", rewrite.fromPath)).numAffectedRows ?? 0n), 0), { env });
}
export function getRegistryWorktreeProvisionedState(env, id) {
    const db = dbFor(env);
    const query = kyselyFor(db)
        .selectFrom("worktrees")
        .select("provisioned_paths_json")
        .where("id", "=", id);
    const row = executeSqliteQuerySync(db, query).rows[0];
    const data = row ? parseProvisionedData(row.provisioned_paths_json) : undefined;
    return data?.every((entry) => typeof entry !== "string")
        ? data
        : undefined;
}
export function clearRegistryWorktreeProvisionedChunks(env, worktreeId) {
    const db = dbFor(env);
    runOpenClawStateWriteTransaction(() => {
        executeSqliteQuerySync(db, kyselyProvisionedFor(db)
            .deleteFrom("worktree_provisioned_file_chunks")
            .where("worktree_id", "=", worktreeId));
    });
}
export function insertRegistryWorktreeProvisionedChunk(env, params) {
    const db = dbFor(env);
    runOpenClawStateWriteTransaction(() => {
        executeSqliteQuerySync(db, kyselyProvisionedFor(db).insertInto("worktree_provisioned_file_chunks").values({
            worktree_id: params.worktreeId,
            path: params.path,
            chunk_index: params.chunkIndex,
            data: params.data,
        }));
    });
}
export function getRegistryWorktreeProvisionedChunk(env, params) {
    const db = dbFor(env);
    const query = kyselyProvisionedFor(db)
        .selectFrom("worktree_provisioned_file_chunks")
        .select("data")
        .where("worktree_id", "=", params.worktreeId)
        .where("path", "=", params.path)
        .where("chunk_index", "=", params.chunkIndex);
    return executeSqliteQuerySync(db, query).rows[0]?.data;
}
export function findLiveRegistryWorktreeByPath(env, worktreePath) {
    const db = dbFor(env);
    const query = kyselyFor(db)
        .selectFrom("worktrees")
        .selectAll()
        .where("path", "=", worktreePath)
        .where("removed_at", "is", null)
        .orderBy("created_at", "desc")
        .limit(1);
    const row = executeSqliteQuerySync(db, query).rows[0];
    return row ? rowToRecord(row) : undefined;
}
export function findLiveRegistryWorktreeByOwner(env, ownerKind, ownerId) {
    const db = dbFor(env);
    const query = kyselyFor(db)
        .selectFrom("worktrees")
        .selectAll()
        .where("owner_kind", "=", ownerKind)
        .where("owner_id", "=", ownerId)
        .where("removed_at", "is", null)
        .orderBy("created_at", "desc")
        .limit(1);
    const row = executeSqliteQuerySync(db, query).rows[0];
    return row ? rowToRecord(row) : undefined;
}
export function findRegistryWorktreeByPath(env, worktreePath) {
    const db = dbFor(env);
    const query = kyselyFor(db)
        .selectFrom("worktrees")
        .selectAll()
        .where("path", "=", worktreePath)
        .orderBy("created_at", "desc")
        .limit(1);
    const row = executeSqliteQuerySync(db, query).rows[0];
    return row ? rowToRecord(row) : undefined;
}
export function insertRegistryWorktree(env, record, options = {}) {
    const db = dbFor(env);
    runOpenClawStateWriteTransaction(() => {
        executeSqliteQuerySync(db, kyselyFor(db).insertInto("worktrees").values(recordToRow(record, options.provisionedPaths)));
    });
}
export function updateRegistryWorktree(env, id, patch, options = {}) {
    const db = dbFor(env);
    const values = {};
    if (patch.lastActiveAt !== undefined) {
        values.last_active_at = patch.lastActiveAt;
    }
    if ("removedAt" in patch) {
        values.removed_at = patch.removedAt ?? null;
    }
    if ("snapshotRef" in patch) {
        values.snapshot_ref = patch.snapshotRef ?? null;
    }
    if ("runEndCleanup" in patch) {
        values.run_end_cleanup_json =
            patch.runEndCleanup === undefined ? null : JSON.stringify(patch.runEndCleanup);
    }
    if (patch.repositoryIdentity) {
        values.repo_root = patch.repositoryIdentity.repoRoot;
        values.repo_fingerprint = patch.repositoryIdentity.repoFingerprint;
    }
    if (patch.provisionedState !== undefined) {
        values.provisioned_paths_json = JSON.stringify(patch.provisionedState);
    }
    else if (patch.provisionedPaths !== undefined) {
        values.provisioned_paths_json = JSON.stringify(patch.provisionedPaths);
    }
    runOpenClawStateWriteTransaction(() => {
        let update = kyselyFor(db).updateTable("worktrees").set(values).where("id", "=", id);
        // Busy/retained/failed outcomes are authoritative only for the lifecycle the
        // writer observed: the live condition blocks post-finalization overwrites, and
        // the activity condition blocks prior-lifecycle writes after a concurrent
        // remove-plus-restore revives the row (restore bumps last_active_at).
        if (options.onlyIfLive) {
            update = update.where("removed_at", "is", null);
        }
        if (options.onlyIfActiveAt !== undefined) {
            update = update.where("last_active_at", "=", options.onlyIfActiveAt);
        }
        executeSqliteQuerySync(db, update);
    });
}
export function deleteRegistryWorktree(env, id) {
    const db = dbFor(env);
    runOpenClawStateWriteTransaction(() => {
        executeSqliteQuerySync(db, kyselyProvisionedFor(db)
            .deleteFrom("worktree_provisioned_file_chunks")
            .where("worktree_id", "=", id));
        executeSqliteQuerySync(db, kyselyFor(db).deleteFrom("worktrees").where("id", "=", id));
    });
}
const WORKTREE_RUN_LEASE_SCOPE_PREFIX = "worktree-run:";
const WORKTREE_REMOVING_LEASE_KEY = "__removing__";
export class WorktreeRemovalContentionError extends Error {
    kind;
    constructor(kind, message) {
        super(message);
        this.kind = kind;
        this.name = "WorktreeRemovalContentionError";
    }
}
function worktreeRunLeaseScope(worktreeId) {
    return `${WORKTREE_RUN_LEASE_SCOPE_PREFIX}${worktreeId}`;
}
function parseLeaseOwnerPayload(payloadJson) {
    if (!payloadJson) {
        return {};
    }
    try {
        const parsed = JSON.parse(payloadJson);
        return {
            pid: typeof parsed.pid === "number" ? parsed.pid : undefined,
            starttime: typeof parsed.starttime === "number" ? parsed.starttime : undefined,
        };
    }
    catch {
        return {};
    }
}
function collectLiveRunLeases(db, k, scope, checks) {
    const rows = executeSqliteQuerySync(db, k
        .selectFrom("state_leases")
        .select(["lease_key", "owner", "payload_json"])
        .where("scope", "=", scope)).rows;
    const livePids = [];
    const staleKeys = [];
    let removingToken;
    for (const row of rows) {
        const payload = parseLeaseOwnerPayload(row.payload_json);
        const stale = isLockOwnerDefinitelyStale({
            payload,
            isPidDefinitelyDead: checks.isPidDefinitelyDead,
            getProcessStartTime: checks.getProcessStartTime,
        });
        if (row.lease_key === WORKTREE_REMOVING_LEASE_KEY) {
            // A removal marker whose remover process died before finalize must self-heal,
            // otherwise a still-live worktree stays permanently unadmittable. A live marker
            // carries the owning claim token so a competing remover is rejected.
            if (stale) {
                staleKeys.push(row.lease_key);
            }
            else {
                removingToken = row.owner;
            }
            continue;
        }
        if (stale) {
            staleKeys.push(row.lease_key);
            continue;
        }
        if (payload.pid !== undefined) {
            livePids.push(payload.pid);
        }
    }
    if (staleKeys.length > 0) {
        executeSqliteQuerySync(db, k.deleteFrom("state_leases").where("scope", "=", scope).where("lease_key", "in", staleKeys));
    }
    return { livePids, ...(removingToken !== undefined ? { removingToken } : {}) };
}
export function admitWorktreeRunLeaseRow(env, params) {
    runOpenClawStateWriteTransaction((database) => {
        const db = database.db;
        const k = kyselyLeaseFor(db);
        const scope = worktreeRunLeaseScope(params.worktreeId);
        const record = executeSqliteQuerySync(db, k
            .selectFrom("worktrees")
            .select(["path", "removed_at"])
            .where("id", "=", params.worktreeId)).rows[0];
        const worktreePath = record?.path ?? params.worktreeId;
        if (!record || record.removed_at != null) {
            throw new Error(`managed worktree was removed: ${worktreePath}`);
        }
        const { removingToken } = collectLiveRunLeases(db, k, scope, params.checks ?? {});
        if (removingToken !== undefined) {
            throw new Error(`managed worktree was removed: ${worktreePath}`);
        }
        executeSqliteQuerySync(db, k.insertInto("state_leases").values({
            scope,
            lease_key: params.token,
            owner: `${params.pid}:${params.startTime ?? ""}`,
            expires_at: null,
            heartbeat_at: null,
            payload_json: JSON.stringify({
                pid: params.pid,
                starttime: params.startTime ?? undefined,
            }),
            created_at: params.now,
            updated_at: params.now,
        }));
    }, { env });
}
export function claimWorktreeRemovalRow(env, params) {
    runOpenClawStateWriteTransaction((database) => {
        const db = database.db;
        const k = kyselyLeaseFor(db);
        const scope = worktreeRunLeaseScope(params.worktreeId);
        const record = executeSqliteQuerySync(db, k
            .selectFrom("worktrees")
            .select(["id", "path", "removed_at"])
            .where("id", "=", params.worktreeId)).rows[0];
        if (!record || record.removed_at != null) {
            throw new WorktreeRemovalContentionError("finalized", `managed worktree was removed: ${record?.path ?? params.worktreeId}`);
        }
        const { livePids, removingToken } = collectLiveRunLeases(db, k, scope, params.checks ?? {});
        if (livePids.length > 0) {
            throw new WorktreeRemovalContentionError("busy", `worktree is busy: locked by live pid ${livePids[0]}`);
        }
        // The removal claim is exclusive: a live marker owned by a different token means
        // another remover is mid-operation, so this remover must not enter it too.
        if (removingToken !== undefined && removingToken !== params.token) {
            throw new WorktreeRemovalContentionError("busy", "worktree removal is already in progress");
        }
        const payloadJson = JSON.stringify({
            pid: params.pid,
            starttime: params.startTime ?? undefined,
        });
        executeSqliteQuerySync(db, k
            .insertInto("state_leases")
            .values({
            scope,
            lease_key: WORKTREE_REMOVING_LEASE_KEY,
            owner: params.token,
            expires_at: null,
            heartbeat_at: null,
            payload_json: payloadJson,
            created_at: params.now,
            updated_at: params.now,
        })
            .onConflict((conflict) => conflict.columns(["scope", "lease_key"]).doUpdateSet({
            owner: params.token,
            payload_json: payloadJson,
            updated_at: params.now,
        })));
    }, { env });
}
export function releaseWorktreeRunLeaseRow(env, worktreeId, token) {
    const db = dbFor(env);
    runOpenClawStateWriteTransaction(() => {
        executeSqliteQuerySync(db, kyselyLeaseFor(db)
            .deleteFrom("state_leases")
            .where("scope", "=", worktreeRunLeaseScope(worktreeId))
            .where("lease_key", "=", token));
    }, { env });
}
export function finalizeWorktreeRemovalRows(env, worktreeId) {
    const db = dbFor(env);
    runOpenClawStateWriteTransaction(() => {
        executeSqliteQuerySync(db, kyselyLeaseFor(db)
            .deleteFrom("state_leases")
            .where("scope", "=", worktreeRunLeaseScope(worktreeId)));
    }, { env });
}
export function abortWorktreeRemovalRow(env, worktreeId, token) {
    const db = dbFor(env);
    runOpenClawStateWriteTransaction(() => {
        // Owner-scoped: only the claim that still owns the marker may clear it, so a slow
        // remover cannot delete a marker a newer remover established after replacing it.
        executeSqliteQuerySync(db, kyselyLeaseFor(db)
            .deleteFrom("state_leases")
            .where("scope", "=", worktreeRunLeaseScope(worktreeId))
            .where("lease_key", "=", WORKTREE_REMOVING_LEASE_KEY)
            .where("owner", "=", token));
    }, { env });
}
export function hasLiveWorktreeRunLeaseRow(env, worktreeId, checks) {
    return runOpenClawStateWriteTransaction((database) => {
        const db = database.db;
        const k = kyselyLeaseFor(db);
        const { livePids } = collectLiveRunLeases(db, k, worktreeRunLeaseScope(worktreeId), checks ?? {});
        return livePids.length > 0;
    }, { env });
}
