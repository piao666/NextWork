import { resolveExpiresAtMsFromDurationMs } from "@openclaw/normalization-core/number-coercion";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../infra/kysely-sync.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../state/openclaw-state-db.js";
import { resolveOpenClawStateSqlitePath } from "../state/openclaw-state-db.paths.js";
import { PluginBlobStoreError } from "./plugin-blob-store.types.js";
export const MAX_PLUGIN_BLOB_BYTES_PER_ENTRY = 100 * 1024 * 1024;
export const MAX_PLUGIN_BLOB_BYTES_PER_PLUGIN = 512 * 1024 * 1024;
export const MAX_PLUGIN_BLOB_ENTRIES_PER_PLUGIN = 50000;
function createError(params) {
    return new PluginBlobStoreError(params.message, {
        code: params.code,
        operation: params.operation,
        path: resolveOpenClawStateSqlitePath(params.env ?? process.env),
        cause: params.cause,
    });
}
function wrapError(error, operation, fallbackCode, message, env) {
    return error instanceof PluginBlobStoreError
        ? error
        : createError({ code: fallbackCode, operation, message, env, cause: error });
}
function openDatabase(operation, env) {
    try {
        const database = openOpenClawStateDatabase(env ? { env } : {});
        return database;
    }
    catch (error) {
        throw wrapError(error, operation, "PLUGIN_BLOB_OPEN_FAILED", "Failed to open plugin blob store.", env);
    }
}
function kysely(db) {
    return getNodeSqliteKysely(db);
}
function selectLiveBlob(db, params) {
    return executeSqliteQueryTakeFirstSync(db, kysely(db)
        .selectFrom("plugin_blob_entries")
        .select(["entry_key", "metadata_json", "blob", "created_at", "expires_at"])
        .select((eb) => eb.fn("length", ["blob"]).as("size_bytes"))
        .where("plugin_id", "=", params.pluginId)
        .where("namespace", "=", params.namespace)
        .where("entry_key", "=", params.key)
        .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", params.now)])));
}
function blobKeyExists(db, params) {
    return (executeSqliteQueryTakeFirstSync(db, kysely(db)
        .selectFrom("plugin_blob_entries")
        .select("entry_key")
        .where("plugin_id", "=", params.pluginId)
        .where("namespace", "=", params.namespace)
        .where("entry_key", "=", params.key)) !== undefined);
}
function selectLiveInfo(db, params) {
    return executeSqliteQuerySync(db, kysely(db)
        .selectFrom("plugin_blob_entries")
        .select(["entry_key", "metadata_json", "created_at", "expires_at"])
        .select((eb) => eb.fn("length", ["blob"]).as("size_bytes"))
        .where("plugin_id", "=", params.pluginId)
        .where("namespace", "=", params.namespace)
        .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", params.now)]))
        .orderBy("created_at", "asc")
        .orderBy("entry_key", "asc")).rows;
}
function selectExpiredKeyInfo(db, params) {
    return executeSqliteQueryTakeFirstSync(db, kysely(db)
        .selectFrom("plugin_blob_entries")
        .select(["entry_key", "metadata_json", "created_at", "expires_at"])
        .select((eb) => eb.fn("length", ["blob"]).as("size_bytes"))
        .where("plugin_id", "=", params.pluginId)
        .where("namespace", "=", params.namespace)
        .where("entry_key", "=", params.key)
        .where("expires_at", "is not", null)
        .where("expires_at", "<=", params.now));
}
function selectLiveDescriptors(db, params) {
    let query = kysely(db)
        .selectFrom("plugin_blob_entries")
        .select(["entry_key", "namespace", "created_at"])
        .select((eb) => eb.fn("length", ["blob"]).as("size_bytes"))
        .where("plugin_id", "=", params.pluginId)
        .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", params.now)]));
    if (params.namespace !== undefined) {
        query = query.where("namespace", "=", params.namespace);
    }
    if (params.excludeKey !== undefined) {
        query = query.where("entry_key", "!=", params.excludeKey);
    }
    return executeSqliteQuerySync(db, query.orderBy("created_at", "asc").orderBy("entry_key", "asc"))
        .rows;
}
function selectStoredDescriptors(db, params) {
    let query = kysely(db)
        .selectFrom("plugin_blob_entries")
        .select(["entry_key", "namespace", "created_at"])
        .select((eb) => eb.fn("length", ["blob"]).as("size_bytes"))
        .where("plugin_id", "=", params.pluginId);
    if (params.namespace !== undefined) {
        query = query.where("namespace", "=", params.namespace);
    }
    return executeSqliteQuerySync(db, query.orderBy("created_at", "asc").orderBy("entry_key", "asc"))
        .rows;
}
function selectStoredKeyDescriptor(db, params) {
    return executeSqliteQueryTakeFirstSync(db, kysely(db)
        .selectFrom("plugin_blob_entries")
        .select(["entry_key", "namespace", "created_at"])
        .select((eb) => eb.fn("length", ["blob"]).as("size_bytes"))
        .where("plugin_id", "=", params.pluginId)
        .where("namespace", "=", params.namespace)
        .where("entry_key", "=", params.key));
}
function deleteKey(db, params) {
    const result = executeSqliteQuerySync(db, kysely(db)
        .deleteFrom("plugin_blob_entries")
        .where("plugin_id", "=", params.pluginId)
        .where("namespace", "=", params.namespace)
        .where("entry_key", "=", params.key));
    return Number(result.numAffectedRows ?? 0);
}
function deleteKeys(db, params) {
    // Stay below conservative SQLite bind-variable limits while avoiding one
    // DELETE and one array rebuild per evicted row inside the write transaction.
    const batchSize = 500;
    for (let offset = 0; offset < params.keys.length; offset += batchSize) {
        const keys = params.keys.slice(offset, offset + batchSize);
        executeSqliteQuerySync(db, kysely(db)
            .deleteFrom("plugin_blob_entries")
            .where("plugin_id", "=", params.pluginId)
            .where("namespace", "=", params.namespace)
            .where("entry_key", "in", keys));
    }
}
function deleteExpiredNamespace(db, params) {
    const result = executeSqliteQuerySync(db, kysely(db)
        .deleteFrom("plugin_blob_entries")
        .where("plugin_id", "=", params.pluginId)
        .where("namespace", "=", params.namespace)
        .where("expires_at", "is not", null)
        .where("expires_at", "<=", params.now));
    return Number(result.numAffectedRows ?? 0);
}
function totalBytes(rows) {
    return rows.reduce((total, row) => total + Number(row.size_bytes), 0);
}
function limitError(message, env) {
    return createError({
        code: "PLUGIN_BLOB_LIMIT_EXCEEDED",
        operation: "register",
        message,
        env,
    });
}
function assertProjectedLimits(params) {
    // Expired rows remain physically stored until their owner claims cleanup
    // metadata, so hard storage fuses must count them even though reads hide them.
    const namespaceRows = selectStoredDescriptors(params.db, {
        pluginId: params.write.pluginId,
        namespace: params.write.namespace,
    });
    const pluginRows = selectStoredDescriptors(params.db, {
        pluginId: params.write.pluginId,
    });
    const previousBytes = params.existing ? Number(params.existing.size_bytes) : 0;
    const rowDelta = params.existing ? 0 : 1;
    if (namespaceRows.length + rowDelta > params.write.maxEntries) {
        throw limitError("Plugin blob namespace reached its stored row limit.", params.write.env);
    }
    if (totalBytes(namespaceRows) - previousBytes + params.write.bytes.byteLength >
        params.write.maxBytesPerNamespace) {
        throw limitError("Plugin blob namespace reached its stored byte limit.", params.write.env);
    }
    if (pluginRows.length + rowDelta > MAX_PLUGIN_BLOB_ENTRIES_PER_PLUGIN) {
        throw limitError("Plugin blob store reached its per-plugin row limit.", params.write.env);
    }
    if (totalBytes(pluginRows) - previousBytes + params.write.bytes.byteLength >
        MAX_PLUGIN_BLOB_BYTES_PER_PLUGIN) {
        throw limitError("Plugin blob store reached its per-plugin byte limit.", params.write.env);
    }
}
function deleteOldestUntilWithinLimits(params) {
    const namespaceRows = selectStoredDescriptors(params.db, {
        pluginId: params.write.pluginId,
        namespace: params.write.namespace,
    });
    let namespaceCount = namespaceRows.length;
    let namespaceBytes = totalBytes(namespaceRows);
    const namespaceKeysToDelete = [];
    // Owner-managed expired rows are not eviction candidates: deleting one would
    // lose metadata for an external artifact that still needs cleanup.
    const namespaceCandidates = selectLiveDescriptors(params.db, {
        pluginId: params.write.pluginId,
        namespace: params.write.namespace,
        now: params.now,
        excludeKey: params.write.key,
    });
    for (const row of namespaceCandidates) {
        if (namespaceCount <= params.write.maxEntries &&
            namespaceBytes <= params.write.maxBytesPerNamespace) {
            break;
        }
        namespaceKeysToDelete.push(row.entry_key);
        namespaceCount -= 1;
        namespaceBytes -= Number(row.size_bytes);
    }
    if (namespaceCount > params.write.maxEntries ||
        namespaceBytes > params.write.maxBytesPerNamespace) {
        throw limitError("Plugin blob namespace cannot satisfy its configured limits.", params.write.env);
    }
    deleteKeys(params.db, {
        pluginId: params.write.pluginId,
        namespace: params.write.namespace,
        keys: namespaceKeysToDelete,
    });
    const pluginRows = selectStoredDescriptors(params.db, {
        pluginId: params.write.pluginId,
    });
    let pluginCount = pluginRows.length;
    let pluginBytes = totalBytes(pluginRows);
    // Global hard-cap accounting includes every namespace, but this namespace's
    // live rows are the only entries its overflow policy may safely evict.
    const liveNamespaceCandidates = selectLiveDescriptors(params.db, {
        pluginId: params.write.pluginId,
        namespace: params.write.namespace,
        now: params.now,
        excludeKey: params.write.key,
    });
    const pluginKeysToDelete = [];
    for (const row of liveNamespaceCandidates) {
        if (pluginCount <= MAX_PLUGIN_BLOB_ENTRIES_PER_PLUGIN &&
            pluginBytes <= MAX_PLUGIN_BLOB_BYTES_PER_PLUGIN) {
            break;
        }
        pluginKeysToDelete.push(row.entry_key);
        pluginCount -= 1;
        pluginBytes -= Number(row.size_bytes);
    }
    if (pluginCount > MAX_PLUGIN_BLOB_ENTRIES_PER_PLUGIN ||
        pluginBytes > MAX_PLUGIN_BLOB_BYTES_PER_PLUGIN) {
        throw limitError("Plugin blob store cannot satisfy its per-plugin limits.", params.write.env);
    }
    deleteKeys(params.db, {
        pluginId: params.write.pluginId,
        namespace: params.write.namespace,
        keys: pluginKeysToDelete,
    });
}
function upsertBlob(db, params, now) {
    const expiresAt = (() => {
        if (params.ttlMs === undefined) {
            return null;
        }
        const resolved = resolveExpiresAtMsFromDurationMs(params.ttlMs, { nowMs: now });
        if (resolved === undefined) {
            throw createError({
                code: "PLUGIN_BLOB_INVALID_INPUT",
                operation: "register",
                message: "Plugin blob ttlMs cannot produce a valid expiry timestamp.",
                env: params.env,
            });
        }
        return resolved;
    })();
    const row = {
        plugin_id: params.pluginId,
        namespace: params.namespace,
        entry_key: params.key,
        metadata_json: params.metadataJson,
        blob: params.bytes,
        created_at: now,
        expires_at: expiresAt,
    };
    executeSqliteQuerySync(db, kysely(db)
        .insertInto("plugin_blob_entries")
        .values(row)
        .onConflict((conflict) => conflict.columns(["plugin_id", "namespace", "entry_key"]).doUpdateSet({
        metadata_json: (eb) => eb.ref("excluded.metadata_json"),
        blob: (eb) => eb.ref("excluded.blob"),
        created_at: (eb) => eb.ref("excluded.created_at"),
        expires_at: (eb) => eb.ref("excluded.expires_at"),
    })));
}
function writeBlob(params, ifAbsent) {
    try {
        openDatabase("register", params.env);
        return runOpenClawStateWriteTransaction(({ db }) => {
            const now = Date.now();
            if (ifAbsent && blobKeyExists(db, params)) {
                // Expired rows remain owner-managed until explicitly claimed. Treat
                // them as occupied so stable-key reuse cannot discard cleanup metadata.
                return false;
            }
            const existing = selectStoredKeyDescriptor(db, params);
            if (params.overflowPolicy === "reject-new") {
                assertProjectedLimits({ db, write: params, existing });
            }
            upsertBlob(db, params, now);
            if (params.overflowPolicy === "evict-oldest") {
                deleteOldestUntilWithinLimits({ db, write: params, now });
            }
            return true;
        }, params.env ? { env: params.env } : {});
    }
    catch (error) {
        throw wrapError(error, "register", "PLUGIN_BLOB_WRITE_FAILED", "Failed to register plugin blob entry.", params.env);
    }
}
export function pluginBlobRegister(params) {
    writeBlob(params, false);
}
export function pluginBlobRegisterIfAbsent(params) {
    return writeBlob(params, true);
}
export function pluginBlobLookup(params) {
    try {
        const { db } = openDatabase("lookup", params.env);
        return selectLiveBlob(db, { ...params, now: Date.now() });
    }
    catch (error) {
        throw wrapError(error, "lookup", "PLUGIN_BLOB_READ_FAILED", "Failed to read plugin blob entry.", params.env);
    }
}
export function pluginBlobEntries(params) {
    try {
        const { db } = openDatabase("entries", params.env);
        return selectLiveInfo(db, { ...params, now: Date.now() });
    }
    catch (error) {
        throw wrapError(error, "entries", "PLUGIN_BLOB_READ_FAILED", "Failed to list plugin blob entries.", params.env);
    }
}
export function pluginBlobDelete(params) {
    try {
        openDatabase("delete", params.env);
        return runOpenClawStateWriteTransaction(({ db }) => deleteKey(db, params) > 0, params.env ? { env: params.env } : {});
    }
    catch (error) {
        throw wrapError(error, "delete", "PLUGIN_BLOB_WRITE_FAILED", "Failed to delete plugin blob entry.", params.env);
    }
}
export function pluginBlobDeleteExpiredKey(params) {
    try {
        openDatabase("sweep", params.env);
        return runOpenClawStateWriteTransaction(({ db }) => {
            const row = selectExpiredKeyInfo(db, { ...params, now: Date.now() });
            if (!row) {
                return undefined;
            }
            params.validateMetadataJson(row.metadata_json);
            deleteKey(db, params);
            return row;
        }, params.env ? { env: params.env } : {});
    }
    catch (error) {
        throw wrapError(error, "sweep", "PLUGIN_BLOB_WRITE_FAILED", "Failed to delete expired plugin blob.", params.env);
    }
}
export function pluginBlobDeleteExpired(params) {
    try {
        openDatabase("sweep", params.env);
        return runOpenClawStateWriteTransaction(({ db }) => {
            const now = Date.now();
            const rows = executeSqliteQuerySync(db, kysely(db)
                .selectFrom("plugin_blob_entries")
                .select(["entry_key", "metadata_json", "created_at", "expires_at"])
                .select((eb) => eb.fn("length", ["blob"]).as("size_bytes"))
                .where("plugin_id", "=", params.pluginId)
                .where("namespace", "=", params.namespace)
                .where("expires_at", "is not", null)
                .where("expires_at", "<=", now)
                .orderBy("created_at", "asc")
                .orderBy("entry_key", "asc")).rows;
            for (const row of rows) {
                params.validateMetadataJson(row.metadata_json);
            }
            deleteExpiredNamespace(db, { ...params, now });
            return rows;
        }, params.env ? { env: params.env } : {});
    }
    catch (error) {
        throw wrapError(error, "sweep", "PLUGIN_BLOB_WRITE_FAILED", "Failed to delete expired plugin blobs.", params.env);
    }
}
export function pluginBlobClear(params) {
    try {
        openDatabase("clear", params.env);
        runOpenClawStateWriteTransaction(({ db }) => {
            executeSqliteQuerySync(db, kysely(db)
                .deleteFrom("plugin_blob_entries")
                .where("plugin_id", "=", params.pluginId)
                .where("namespace", "=", params.namespace));
        }, params.env ? { env: params.env } : {});
    }
    catch (error) {
        throw wrapError(error, "clear", "PLUGIN_BLOB_WRITE_FAILED", "Failed to clear plugin blob entries.", params.env);
    }
}
