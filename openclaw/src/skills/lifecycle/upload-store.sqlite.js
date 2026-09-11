import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../../infra/kysely-sync.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../../state/openclaw-state-db.js";
export const SKILL_UPLOAD_LEASE_SCOPE = "skill-upload-install";
export function resolveSkillUploadDatabaseOptions(options) {
    return {
        ...(options.env ? { env: options.env } : {}),
        ...(options.path ? { path: options.path } : {}),
    };
}
export function openSkillUploadDatabase(options) {
    const database = openOpenClawStateDatabase(options);
    return {
        database,
        kysely: getNodeSqliteKysely(database.db),
    };
}
export function readSkillUploadRow(uploadId, options) {
    const { database, kysely } = openSkillUploadDatabase(options);
    return executeSqliteQueryTakeFirstSync(database.db, kysely.selectFrom("skill_uploads").selectAll().where("upload_id", "=", uploadId));
}
export function deleteSkillUploadState(db, kysely, uploadId) {
    executeSqliteQuerySync(db, kysely
        .deleteFrom("state_leases")
        .where("scope", "=", SKILL_UPLOAD_LEASE_SCOPE)
        .where("lease_key", "=", uploadId));
    executeSqliteQuerySync(db, kysely.deleteFrom("skill_uploads").where("upload_id", "=", uploadId));
}
export function deleteOwnedSkillUpload(uploadId, owner, nowMs, options) {
    return runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = getNodeSqliteKysely(db);
        const upload = executeSqliteQueryTakeFirstSync(db, kysely.selectFrom("skill_uploads").select("upload_id").where("upload_id", "=", uploadId));
        if (!upload) {
            return "missing";
        }
        const lease = executeSqliteQueryTakeFirstSync(db, kysely
            .selectFrom("state_leases")
            .select(["owner", "expires_at"])
            .where("scope", "=", SKILL_UPLOAD_LEASE_SCOPE)
            .where("lease_key", "=", uploadId));
        if (!lease || lease.owner !== owner || lease.expires_at === null || lease.expires_at <= nowMs) {
            return "not-owner";
        }
        deleteSkillUploadState(db, kysely, uploadId);
        return "deleted";
    }, options);
}
export function hasLiveSkillUploadInstallLease(db, kysely, uploadId, nowMs) {
    return Boolean(executeSqliteQueryTakeFirstSync(db, kysely
        .selectFrom("state_leases")
        .select("lease_key")
        .where("scope", "=", SKILL_UPLOAD_LEASE_SCOPE)
        .where("lease_key", "=", uploadId)
        .where("expires_at", ">", nowMs)));
}
export function deleteExpiredSkillUploadUnlessLeased(params) {
    return runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = getNodeSqliteKysely(db);
        const row = executeSqliteQueryTakeFirstSync(db, kysely
            .selectFrom("skill_uploads")
            .select("expires_at")
            .where("upload_id", "=", params.uploadId));
        if (!row) {
            return "missing";
        }
        if (row.expires_at > params.nowMs) {
            return "active";
        }
        if (hasLiveSkillUploadInstallLease(db, kysely, params.uploadId, params.nowMs)) {
            return "leased";
        }
        deleteSkillUploadState(db, kysely, params.uploadId);
        return "deleted";
    }, params.options);
}
export function renewSkillUploadInstallLease(params) {
    return runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = getNodeSqliteKysely(db);
        return (executeSqliteQuerySync(db, kysely
            .updateTable("state_leases")
            .set({
            heartbeat_at: params.heartbeatAt,
            expires_at: params.expiresAt,
            updated_at: params.heartbeatAt,
        })
            .where("scope", "=", SKILL_UPLOAD_LEASE_SCOPE)
            .where("lease_key", "=", params.uploadId)
            .where("owner", "=", params.owner)
            .where("expires_at", ">", params.heartbeatAt)).numAffectedRows === 1n);
    }, params.options);
}
export function readSkillUploadArchiveChunks(uploadId, options) {
    const { database, kysely } = openSkillUploadDatabase(options);
    return executeSqliteQuerySync(database.db, kysely
        .selectFrom("skill_upload_chunks")
        .select(["byte_offset", "size_bytes", "chunk_blob"])
        .where("upload_id", "=", uploadId)
        .orderBy("byte_offset", "asc")).rows;
}
