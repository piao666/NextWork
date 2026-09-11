import { resolvePairingSetupAccess, } from "../shared/device-bootstrap-profile.js";
import { ensureDevicePairSetupBootstrapSchema, ensureDevicePairSetupCompletionSchema, } from "../state/openclaw-state-db-schema-additive.js";
import { tableExists, tableHasColumn } from "../state/openclaw-state-db-schema-helpers.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../state/openclaw-state-db.js";
import { bindCloudWorkerSetupCompletion } from "./device-pairing-cloud-worker.js";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "./kysely-sync.js";
import { clearApnsRegistrationFromDatabase } from "./push-apns-store-transaction.js";
const DEVICE_BOOTSTRAP_TOKEN_COLUMNS_WITHOUT_SETUP = [
    "device_id",
    "issued_at_ms",
    "last_used_at_ms",
    "pending_profile_json",
    "profile_json",
    "public_key",
    "redeemed_profile_json",
    "token",
    "token_key",
    "ts",
];
// One materialized pairing snapshot avoids rescanning both tables for every node catalog read.
// The connection token detects other-process writes, and store-owned writes clear it post-commit;
// without both paths, Gateway and CLI pairing mutations could leave node.list serving stale rows.
let devicePairingStoreCache;
/** Route an explicit pairing base dir (tests, alternate state roots) to that dir's DB. */
function resolveDevicePairingStateDbOptions(baseDir) {
    return baseDir ? { env: { ...process.env, OPENCLAW_STATE_DIR: baseDir } } : {};
}
function readDataVersion(database) {
    const row = database.prepare("PRAGMA data_version").get();
    if (typeof row.data_version !== "number") {
        throw new Error("SQLite did not return a numeric PRAGMA data_version");
    }
    return row.data_version;
}
function readTotalChanges(database) {
    const row = database.prepare("SELECT total_changes() AS value").get();
    if (typeof row.value !== "number") {
        throw new Error("SQLite did not return a numeric total_changes() value");
    }
    return row.value;
}
function readDevicePairingStoreValidityToken(database) {
    return {
        dataVersion: readDataVersion(database),
        totalChanges: readTotalChanges(database),
    };
}
function devicePairingStoreValidityTokensEqual(left, right) {
    return left.dataVersion === right.dataVersion && left.totalChanges === right.totalChanges;
}
function invalidateDevicePairingStoreCache(database) {
    if (devicePairingStoreCache?.connection === database.db &&
        devicePairingStoreCache.path === database.path) {
        devicePairingStoreCache = undefined;
    }
}
function runDevicePairingStoreMutation(baseDir, mutate) {
    const databaseOptions = resolveDevicePairingStateDbOptions(baseDir);
    const database = openOpenClawStateDatabase(databaseOptions);
    const result = runOpenClawStateWriteTransaction(mutate, { ...databaseOptions, database });
    if (result.mutated) {
        invalidateDevicePairingStoreCache(database);
    }
    return result.value;
}
// Read-back allowlist for the approved_via column. The Record type forces
// every PairedDeviceApprovalKind to appear here at compile time: omit one and
// this object is a type error, instead of the stored provenance silently
// dropping to undefined on load (which mergeApprovalKind treats as a legacy
// record). Keep this in sync when adding an approval kind.
const APPROVAL_KIND_MEMBERS = {
    owner: true,
    silent: true,
    "trusted-cidr": true,
    "trusted-proxy": true,
    "ssh-verified": true,
    bootstrap: true,
};
const APPROVAL_KINDS = new Set(Object.keys(APPROVAL_KIND_MEMBERS));
function toJsonColumn(value) {
    return value === undefined ? null : JSON.stringify(value);
}
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Persisted JSON columns are typed by the receiving field.
function fromJsonColumn(value) {
    return value === null ? undefined : JSON.parse(value);
}
function toBooleanColumn(value) {
    return value === undefined ? null : value ? 1 : 0;
}
// Column null means the optional record key was absent; keep it absent on read
// so records round-trip byte-identical to the retired JSON store.
function optional(key, value) {
    return value === null ? {} : { [key]: value };
}
function toPendingRow(record) {
    return {
        request_id: record.requestId,
        device_id: record.deviceId,
        public_key: record.publicKey,
        display_name: record.displayName ?? null,
        platform: record.platform ?? null,
        device_family: record.deviceFamily ?? null,
        client_id: record.clientId ?? null,
        client_mode: record.clientMode ?? null,
        browser_origin: record.browserOrigin ?? null,
        role: record.role ?? null,
        roles_json: toJsonColumn(record.roles),
        scopes_json: toJsonColumn(record.scopes),
        remote_ip: record.remoteIp ?? null,
        silent: toBooleanColumn(record.silent),
        is_repair: toBooleanColumn(record.isRepair),
        ts: record.ts,
        refreshed_at_ms: record.refreshedAtMs ?? null,
    };
}
function fromPendingRow(row) {
    return {
        requestId: row.request_id,
        deviceId: row.device_id,
        publicKey: row.public_key,
        ...optional("displayName", row.display_name),
        ...optional("platform", row.platform),
        ...optional("deviceFamily", row.device_family),
        ...optional("clientId", row.client_id),
        ...optional("clientMode", row.client_mode),
        ...optional("browserOrigin", row.browser_origin),
        ...optional("role", row.role),
        ...optional("roles", fromJsonColumn(row.roles_json) ?? null),
        ...optional("scopes", fromJsonColumn(row.scopes_json) ?? null),
        ...optional("remoteIp", row.remote_ip),
        ...optional("silent", row.silent === null ? null : row.silent !== 0),
        ...optional("isRepair", row.is_repair === null ? null : row.is_repair !== 0),
        ts: row.ts,
        ...optional("refreshedAtMs", row.refreshed_at_ms),
    };
}
function toPairedRow(device) {
    return {
        device_id: device.deviceId,
        public_key: device.publicKey,
        display_name: device.displayName ?? null,
        operator_label: device.operatorLabel ?? null,
        platform: device.platform ?? null,
        device_family: device.deviceFamily ?? null,
        client_id: device.clientId ?? null,
        client_mode: device.clientMode ?? null,
        browser_origin: device.browserOrigin ?? null,
        role: device.role ?? null,
        roles_json: toJsonColumn(device.roles),
        scopes_json: toJsonColumn(device.scopes),
        approved_scopes_json: toJsonColumn(device.approvedScopes),
        remote_ip: device.remoteIp ?? null,
        tokens_json: toJsonColumn(device.tokens),
        approved_via: device.approvedVia ?? null,
        node_surface_json: toJsonColumn(device.nodeSurface),
        pending_node_surface_json: toJsonColumn(device.pendingNodeSurface),
        created_at_ms: device.createdAtMs,
        approved_at_ms: device.approvedAtMs,
        last_seen_at_ms: device.lastSeenAtMs ?? null,
        last_seen_reason: device.lastSeenReason ?? null,
    };
}
function fromApprovedViaColumn(value) {
    return value !== null && APPROVAL_KINDS.has(value) ? value : null;
}
// Same compile-time exhaustiveness contract as APPROVAL_KIND_MEMBERS: the
// completion access level is presented to the operator, so an unrecognized
// stored value must fall back to the least-privilege label, never leak through.
const PAIRING_SETUP_ACCESS_MEMBERS = {
    full: true,
    limited: true,
    node: true,
};
const PAIRING_SETUP_ACCESS_VALUES = new Set(Object.keys(PAIRING_SETUP_ACCESS_MEMBERS));
function fromSetupCompletionAccessColumn(value) {
    return PAIRING_SETUP_ACCESS_VALUES.has(value) ? value : "limited";
}
function fromSetupCompletionDeliveryStateColumn(value) {
    return value === "confirmed" ? "confirmed" : "uncertain";
}
function fromPairedRow(row) {
    return {
        deviceId: row.device_id,
        publicKey: row.public_key,
        ...optional("displayName", row.display_name),
        ...optional("operatorLabel", row.operator_label),
        ...optional("platform", row.platform),
        ...optional("deviceFamily", row.device_family),
        ...optional("clientId", row.client_id),
        ...optional("clientMode", row.client_mode),
        ...optional("browserOrigin", row.browser_origin),
        ...optional("role", row.role),
        ...optional("roles", fromJsonColumn(row.roles_json) ?? null),
        ...optional("scopes", fromJsonColumn(row.scopes_json) ?? null),
        ...optional("approvedScopes", fromJsonColumn(row.approved_scopes_json) ?? null),
        ...optional("remoteIp", row.remote_ip),
        ...optional("tokens", fromJsonColumn(row.tokens_json) ?? null),
        ...optional("approvedVia", fromApprovedViaColumn(row.approved_via)),
        ...optional("nodeSurface", fromJsonColumn(row.node_surface_json) ?? null),
        ...optional("pendingNodeSurface", fromJsonColumn(row.pending_node_surface_json) ?? null),
        createdAtMs: row.created_at_ms,
        approvedAtMs: row.approved_at_ms,
        ...optional("lastSeenAtMs", row.last_seen_at_ms),
        ...optional("lastSeenReason", row.last_seen_reason),
    };
}
function toBootstrapRow(tokenKey, record) {
    return {
        token_key: tokenKey,
        token: record.token,
        setup_id: record.setupId ?? null,
        ts: record.ts,
        device_id: record.deviceId ?? null,
        public_key: record.publicKey ?? null,
        profile_json: toJsonColumn(record.profile),
        redeemed_profile_json: toJsonColumn(record.redeemedProfile),
        pending_profile_json: toJsonColumn(record.pendingProfile),
        issued_at_ms: record.issuedAtMs,
        last_used_at_ms: record.lastUsedAtMs ?? null,
    };
}
function fromBootstrapRow(row) {
    return {
        token: row.token,
        ...optional("setupId", row.setup_id),
        ts: row.ts,
        ...optional("deviceId", row.device_id),
        ...optional("publicKey", row.public_key),
        ...optional("profile", fromJsonColumn(row.profile_json) ?? null),
        ...optional("redeemedProfile", fromJsonColumn(row.redeemed_profile_json) ??
            null),
        ...optional("pendingProfile", fromJsonColumn(row.pending_profile_json) ??
            null),
        issuedAtMs: row.issued_at_ms,
        ...optional("lastUsedAtMs", row.last_used_at_ms),
    };
}
export function readDevicePairingStoreStateFromDatabase(db) {
    const kysely = getNodeSqliteKysely(db);
    const pendingById = {};
    for (const row of executeSqliteQuerySync(db, kysely.selectFrom("device_pairing_pending").selectAll()).rows) {
        pendingById[row.request_id] = fromPendingRow(row);
    }
    const pairedByDeviceId = {};
    for (const row of executeSqliteQuerySync(db, kysely.selectFrom("device_pairing_paired").selectAll()).rows) {
        pairedByDeviceId[row.device_id] = fromPairedRow(row);
    }
    return { pendingById, pairedByDeviceId };
}
/** Load the full pending + paired device snapshot from the shared state DB. */
export function loadDevicePairingStoreState(baseDir) {
    const database = openOpenClawStateDatabase(resolveDevicePairingStateDbOptions(baseDir));
    const { db } = database;
    const validityToken = readDevicePairingStoreValidityToken(db);
    if (devicePairingStoreCache?.connection === db &&
        devicePairingStoreCache.path === database.path &&
        devicePairingStoreValidityTokensEqual(devicePairingStoreCache.validityToken, validityToken)) {
        return structuredClone(devicePairingStoreCache.state);
    }
    const state = readDevicePairingStoreStateFromDatabase(db);
    devicePairingStoreCache = {
        connection: db,
        path: database.path,
        state: structuredClone(state),
        validityToken,
    };
    return state;
}
/** Load one paired-device row without materializing either pairing table. */
export function loadPairedDevicePairingStoreRecord(deviceId, baseDir) {
    const { db } = openOpenClawStateDatabase(resolveDevicePairingStateDbOptions(baseDir));
    return loadPairedDevicePairingStoreRecordFromDatabase(db, deviceId);
}
/** Load one paired-device row from an existing shared-state transaction. */
export function loadPairedDevicePairingStoreRecordFromDatabase(db, deviceId) {
    const normalizedDeviceId = deviceId.trim();
    if (!normalizedDeviceId) {
        return null;
    }
    const kysely = getNodeSqliteKysely(db);
    const row = executeSqliteQueryTakeFirstSync(db, kysely
        .selectFrom("device_pairing_paired")
        .selectAll()
        .where("device_id", "=", normalizedDeviceId));
    return row ? fromPairedRow(row) : null;
}
/** Read, validate, and update one paired node surface in a single cross-process transaction. */
export function updatePairedDeviceNodeSurfaceInTransaction(deviceId, baseDir, update) {
    return runDevicePairingStoreMutation(baseDir, ({ db }) => {
        const normalizedDeviceId = deviceId.trim();
        const device = normalizedDeviceId
            ? loadPairedDevicePairingStoreRecordFromDatabase(db, normalizedDeviceId)
            : null;
        const result = update(device);
        if (!result.persist) {
            return { mutated: false, value: result.value };
        }
        if (!device) {
            throw new Error("cannot update a missing paired-device node surface");
        }
        const kysely = getNodeSqliteKysely(db);
        executeSqliteQuerySync(db, kysely
            .updateTable("device_pairing_paired")
            .set({ node_surface_json: toJsonColumn(result.nodeSurface) })
            .where("device_id", "=", normalizedDeviceId));
        return { mutated: true, value: result.value };
    });
}
/** Read, validate, and update one paired-device presence row in one transaction. */
export function updatePairedDevicePresenceInTransaction(deviceId, baseDir, update) {
    return runDevicePairingStoreMutation(baseDir, ({ db }) => {
        const normalizedDeviceId = deviceId.trim();
        const device = normalizedDeviceId
            ? loadPairedDevicePairingStoreRecordFromDatabase(db, normalizedDeviceId)
            : null;
        const result = update(device);
        if (!result.persist) {
            return { mutated: false, value: result.value };
        }
        if (!device) {
            throw new Error("cannot update presence for a missing paired device");
        }
        const kysely = getNodeSqliteKysely(db);
        executeSqliteQuerySync(db, kysely
            .updateTable("device_pairing_paired")
            .set({
            last_seen_at_ms: result.lastSeenAtMs,
            last_seen_reason: result.lastSeenReason,
        })
            .where("device_id", "=", normalizedDeviceId));
        return { mutated: true, value: result.value };
    });
}
/** Replace the pending and/or paired table contents with the given snapshot. */
export function persistDevicePairingStoreState(state, baseDir, target, options) {
    runDevicePairingStoreMutation(baseDir, ({ db }) => {
        const kysely = getNodeSqliteKysely(db);
        if (target !== "paired") {
            executeSqliteQuerySync(db, kysely.deleteFrom("device_pairing_pending"));
            const rows = Object.values(state.pendingById).map(toPendingRow);
            if (rows.length > 0) {
                executeSqliteQuerySync(db, kysely.insertInto("device_pairing_pending").values(rows));
            }
        }
        if (target !== "pending") {
            executeSqliteQuerySync(db, kysely.deleteFrom("device_pairing_paired"));
            const rows = Object.values(state.pairedByDeviceId).map(toPairedRow);
            if (rows.length > 0) {
                executeSqliteQuerySync(db, kysely.insertInto("device_pairing_paired").values(rows));
            }
        }
        for (const nodeId of new Set(options?.clearApnsNodeIds ?? [])) {
            clearApnsRegistrationFromDatabase(db, nodeId);
        }
        return { mutated: true, value: undefined };
    });
}
/** Load all bootstrap token records keyed by token key. */
export function loadDeviceBootstrapTokenRecords(baseDir) {
    const { db } = openOpenClawStateDatabase(resolveDevicePairingStateDbOptions(baseDir));
    const kysely = getNodeSqliteKysely(db);
    const state = {};
    const hasSetupId = tableHasColumn(db, "device_bootstrap_tokens", "setup_id");
    const rows = hasSetupId
        ? executeSqliteQuerySync(db, kysely.selectFrom("device_bootstrap_tokens").selectAll()).rows
        : executeSqliteQuerySync(db, kysely
            .selectFrom("device_bootstrap_tokens")
            .select(DEVICE_BOOTSTRAP_TOKEN_COLUMNS_WITHOUT_SETUP)).rows.map((row) => Object.assign(row, { setup_id: null }));
    for (const row of rows) {
        state[row.token_key] = fromBootstrapRow(row);
    }
    return state;
}
/** Replace the bootstrap token table contents with the given snapshot. */
export function persistDeviceBootstrapTokenRecords(state, baseDir) {
    runOpenClawStateWriteTransaction(({ db }) => {
        const rows = Object.entries(state).map(([tokenKey, record]) => toBootstrapRow(tokenKey, record));
        if (rows.some((row) => row.setup_id !== null)) {
            ensureDevicePairSetupBootstrapSchema(db);
        }
        const kysely = getNodeSqliteKysely(db);
        executeSqliteQuerySync(db, kysely.deleteFrom("device_bootstrap_tokens"));
        if (rows.length > 0) {
            if (tableHasColumn(db, "device_bootstrap_tokens", "setup_id")) {
                executeSqliteQuerySync(db, kysely.insertInto("device_bootstrap_tokens").values(rows));
            }
            else {
                const rowsWithoutSetup = rows.map(({ setup_id: _setupId, ...row }) => row);
                executeSqliteQuerySync(db, kysely.insertInto("device_bootstrap_tokens").values(rowsWithoutSetup));
            }
        }
    }, resolveDevicePairingStateDbOptions(baseDir));
}
/** Consume one bound bootstrap credential and record its setup outcome atomically. */
export function consumeDeviceBootstrapTokenWithSetupCompletionInTransaction(params) {
    const token = params.token.trim();
    const deviceId = params.deviceId.trim();
    if (!token || !deviceId) {
        return null;
    }
    return runOpenClawStateWriteTransaction(({ db }) => {
        ensureDevicePairSetupBootstrapSchema(db);
        ensureDevicePairSetupCompletionSchema(db);
        const kysely = getNodeSqliteKysely(db);
        // Verification precedes async pairing work, so expiry must be checked again
        // against the authoritative row before consumption becomes terminal.
        const tokenRow = executeSqliteQueryTakeFirstSync(db, kysely
            .selectFrom("device_bootstrap_tokens")
            .selectAll()
            .where("token_key", "=", token)
            .where("issued_at_ms", ">=", params.oldestValidIssuedAtMs));
        if (!tokenRow || tokenRow.token !== token || tokenRow.device_id?.trim() !== deviceId) {
            return null;
        }
        const record = fromBootstrapRow(tokenRow);
        const paired = record.setupId || params.pairedDeviceMatches
            ? loadPairedDevicePairingStoreRecordFromDatabase(db, deviceId)
            : null;
        if (params.pairedDeviceMatches && !params.pairedDeviceMatches(paired)) {
            return null;
        }
        const deviceName = paired?.operatorLabel ?? paired?.displayName;
        const completion = record.setupId
            ? {
                setupId: record.setupId,
                deviceId,
                ...(deviceName ? { deviceName } : {}),
                access: resolvePairingSetupAccess(record.profile),
                completedAtMs: params.completedAtMs,
                deliveryState: "uncertain",
                retainUntilMs: params.retainUntilMs,
            }
            : undefined;
        // Cloud workers can retry an undelivered hello only with this exact bound bearer;
        // delivery confirmation retires it atomically with the confirmed completion.
        if (!completion || record.profile?.purpose !== "cloud-worker") {
            executeSqliteQuerySync(db, kysely.deleteFrom("device_bootstrap_tokens").where("token_key", "=", tokenRow.token_key));
        }
        if (completion) {
            if (record.profile?.purpose === "cloud-worker") {
                bindCloudWorkerSetupCompletion({ db, completion });
            }
            executeSqliteQuerySync(db, kysely
                .deleteFrom("device_pair_setup_completions")
                .where((eb) => eb.or([
                eb("retain_until_ms", "<=", params.retentionNowMs),
                eb("setup_id", "=", completion.setupId),
            ])));
            executeSqliteQuerySync(db, kysely.insertInto("device_pair_setup_completions").values({
                setup_id: completion.setupId,
                device_id: completion.deviceId,
                device_name: completion.deviceName ?? null,
                access: completion.access,
                completed_at_ms: completion.completedAtMs,
                delivery_state: completion.deliveryState,
                retain_until_ms: completion.retainUntilMs,
            }));
        }
        return { record, ...(completion ? { completion } : {}) };
    }, resolveDevicePairingStateDbOptions(params.baseDir));
}
/** Mark one consumed setup handoff as delivered without reviving an expired or replaced row. */
export function confirmDevicePairSetupCompletionDeliveryInTransaction(params) {
    const setupId = params.setupId.trim();
    const deviceId = params.deviceId.trim();
    if (!setupId || !deviceId) {
        return null;
    }
    return runOpenClawStateWriteTransaction(({ db }) => {
        ensureDevicePairSetupCompletionSchema(db);
        const kysely = getNodeSqliteKysely(db);
        const row = executeSqliteQueryTakeFirstSync(db, kysely
            .updateTable("device_pair_setup_completions")
            .set({ delivery_state: "confirmed" })
            .where("setup_id", "=", setupId)
            .where("device_id", "=", deviceId)
            .where("retain_until_ms", ">", params.nowMs)
            .returningAll());
        if (!row) {
            return null;
        }
        executeSqliteQuerySync(db, kysely
            .deleteFrom("device_bootstrap_tokens")
            .where("setup_id", "=", setupId)
            .where("device_id", "=", deviceId));
        return {
            setupId: row.setup_id,
            deviceId: row.device_id,
            ...optional("deviceName", row.device_name),
            access: fromSetupCompletionAccessColumn(row.access),
            completedAtMs: row.completed_at_ms,
            deliveryState: fromSetupCompletionDeliveryStateColumn(row.delivery_state),
            retainUntilMs: row.retain_until_ms,
        };
    }, resolveDevicePairingStateDbOptions(params.baseDir));
}
/** Prune retained setup outcomes when the Gateway maintenance owner ticks. */
export function pruneExpiredDevicePairSetupCompletionRecords(nowMs, baseDir) {
    const databaseOptions = resolveDevicePairingStateDbOptions(baseDir);
    const database = openOpenClawStateDatabase(databaseOptions);
    if (!tableExists(database.db, "device_pair_setup_completions")) {
        return 0;
    }
    return runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = getNodeSqliteKysely(db);
        const result = executeSqliteQuerySync(db, kysely.deleteFrom("device_pair_setup_completions").where("retain_until_ms", "<=", nowMs));
        return Number(result.numAffectedRows ?? 0);
    }, { ...databaseOptions, database });
}
/** Prune elapsed setup completions, then read one live record. */
export function loadDevicePairSetupCompletionRecord(setupId, nowMs, baseDir) {
    const databaseOptions = resolveDevicePairingStateDbOptions(baseDir);
    const database = openOpenClawStateDatabase(databaseOptions);
    ensureDevicePairSetupCompletionSchema(database.db);
    return runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = getNodeSqliteKysely(db);
        executeSqliteQuerySync(db, kysely.deleteFrom("device_pair_setup_completions").where("retain_until_ms", "<=", nowMs));
        const row = executeSqliteQueryTakeFirstSync(db, kysely
            .selectFrom("device_pair_setup_completions")
            .selectAll()
            .where("setup_id", "=", setupId));
        return row
            ? {
                setupId: row.setup_id,
                deviceId: row.device_id,
                ...optional("deviceName", row.device_name),
                access: fromSetupCompletionAccessColumn(row.access),
                completedAtMs: row.completed_at_ms,
                deliveryState: fromSetupCompletionDeliveryStateColumn(row.delivery_state),
                retainUntilMs: row.retain_until_ms,
            }
            : null;
    }, { ...databaseOptions, database });
}
