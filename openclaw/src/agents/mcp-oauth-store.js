import { OAuthClientInformationSchema, OAuthMetadataSchema, OAuthProtectedResourceMetadataSchema, OAuthTokensSchema, OpenIdProviderDiscoveryMetadataSchema, } from "@modelcontextprotocol/sdk/shared/auth.js";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../infra/kysely-sync.js";
import { withExistingOpenClawStateDatabaseReadOnly } from "../state/openclaw-state-db-readonly.js";
import { ensureMcpOAuthPendingSchema } from "../state/openclaw-state-db-schema-additive.js";
import { tableExists } from "../state/openclaw-state-db-schema-helpers.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../state/openclaw-state-db.js";
const MCP_OAUTH_STORE_FORMAT_VERSION = 1;
const UNINITIALIZED_STORE_FIELDS = new Set(["credentialState", "pendingAuthorizationChallenge"]);
const pendingSchemaDatabases = new WeakSet();
class McpOAuthStoreCorruptionError extends Error {
    constructor(storeKey, detail, options) {
        super(`MCP OAuth store ${storeKey} is invalid: ${detail}`, options);
        this.name = "McpOAuthStoreCorruptionError";
    }
}
function assertOptionalString(storeKey, store, field) {
    const value = store[field];
    if (value !== undefined && (typeof value !== "string" || value.length === 0)) {
        throw new McpOAuthStoreCorruptionError(storeKey, `${field} must be a non-empty string`);
    }
}
function assertDiscoveryState(storeKey, value) {
    if (value === undefined) {
        return;
    }
    if (!isRecord(value) || typeof value.authorizationServerUrl !== "string") {
        throw new McpOAuthStoreCorruptionError(storeKey, "discoveryState is invalid");
    }
    if (!URL.canParse(value.authorizationServerUrl)) {
        throw new McpOAuthStoreCorruptionError(storeKey, "discoveryState URLs are invalid");
    }
    if (value.resourceMetadataUrl !== undefined &&
        (typeof value.resourceMetadataUrl !== "string" || !URL.canParse(value.resourceMetadataUrl))) {
        throw new McpOAuthStoreCorruptionError(storeKey, "discoveryState URLs are invalid");
    }
    if (value.resourceMetadata !== undefined &&
        !OAuthProtectedResourceMetadataSchema.safeParse(value.resourceMetadata).success) {
        throw new McpOAuthStoreCorruptionError(storeKey, "discoveryState resource metadata is invalid");
    }
    if (value.authorizationServerMetadata !== undefined &&
        !OAuthMetadataSchema.safeParse(value.authorizationServerMetadata).success &&
        !OpenIdProviderDiscoveryMetadataSchema.safeParse(value.authorizationServerMetadata).success) {
        throw new McpOAuthStoreCorruptionError(storeKey, "discoveryState authorization server metadata is invalid");
    }
}
function assertAuthorizationChallenge(storeKey, value) {
    if (value === undefined) {
        return;
    }
    if (!isRecord(value)) {
        throw new McpOAuthStoreCorruptionError(storeKey, "pendingAuthorizationChallenge is invalid");
    }
    const resourceMetadataUrl = value.resourceMetadataUrl;
    if (resourceMetadataUrl !== undefined &&
        (typeof resourceMetadataUrl !== "string" || !URL.canParse(resourceMetadataUrl))) {
        throw new McpOAuthStoreCorruptionError(storeKey, "pendingAuthorizationChallenge URL is invalid");
    }
    const scope = value.scope;
    if (scope !== undefined && (typeof scope !== "string" || scope.length === 0)) {
        throw new McpOAuthStoreCorruptionError(storeKey, "pendingAuthorizationChallenge scope is invalid");
    }
    if (value.requiresAuthorization !== undefined && value.requiresAuthorization !== true) {
        throw new McpOAuthStoreCorruptionError(storeKey, "pendingAuthorizationChallenge requiresAuthorization must be true");
    }
}
/** Parse a canonical row without discarding SDK extension fields. */
export function parseMcpOAuthStoreJson(storeKey, raw) {
    let value;
    try {
        value = JSON.parse(raw);
    }
    catch (error) {
        throw new McpOAuthStoreCorruptionError(storeKey, "store_json is not valid JSON", {
            cause: error,
        });
    }
    if (!isRecord(value)) {
        throw new McpOAuthStoreCorruptionError(storeKey, "store_json must contain an object");
    }
    if (value.clientInformation !== undefined &&
        !OAuthClientInformationSchema.safeParse(value.clientInformation).success) {
        throw new McpOAuthStoreCorruptionError(storeKey, "clientInformation is invalid");
    }
    if (value.tokens !== undefined && !OAuthTokensSchema.safeParse(value.tokens).success) {
        throw new McpOAuthStoreCorruptionError(storeKey, "tokens are invalid");
    }
    if (value.credentialState !== undefined &&
        value.credentialState !== "uninitialized" &&
        value.credentialState !== "cleared") {
        throw new McpOAuthStoreCorruptionError(storeKey, "credentialState is invalid");
    }
    if (value.credentialState !== undefined && value.tokens !== undefined) {
        throw new McpOAuthStoreCorruptionError(storeKey, "credentialState cannot coexist with tokens");
    }
    if (value.credentialState === "uninitialized" &&
        Object.keys(value).some((field) => !UNINITIALIZED_STORE_FIELDS.has(field))) {
        throw new McpOAuthStoreCorruptionError(storeKey, "uninitialized credential state contains authoritative OAuth fields");
    }
    if (value.tokenExpiresAt !== undefined &&
        (!Number.isFinite(value.tokenExpiresAt) || value.tokenExpiresAt < 0)) {
        throw new McpOAuthStoreCorruptionError(storeKey, "tokenExpiresAt is invalid");
    }
    if (value.tokenExpiresAt !== undefined && value.tokens === undefined) {
        throw new McpOAuthStoreCorruptionError(storeKey, "tokenExpiresAt requires tokens");
    }
    if (value.tokensAuthorizationServerUrl !== undefined &&
        (typeof value.tokensAuthorizationServerUrl !== "string" ||
            !URL.canParse(value.tokensAuthorizationServerUrl))) {
        throw new McpOAuthStoreCorruptionError(storeKey, "tokensAuthorizationServerUrl is invalid");
    }
    if (value.tokensAuthorizationServerUrl !== undefined && value.tokens === undefined) {
        throw new McpOAuthStoreCorruptionError(storeKey, "tokensAuthorizationServerUrl requires tokens");
    }
    assertOptionalString(storeKey, value, "codeVerifier");
    assertOptionalString(storeKey, value, "lastAuthorizationUrl");
    assertOptionalString(storeKey, value, "redirectUrl");
    assertDiscoveryState(storeKey, value.discoveryState);
    assertAuthorizationChallenge(storeKey, value.pendingAuthorizationChallenge);
    return value;
}
function storeFromRow(storeKey, row) {
    if (!row) {
        return {};
    }
    if (row.format_version !== MCP_OAUTH_STORE_FORMAT_VERSION) {
        throw new McpOAuthStoreCorruptionError(storeKey, `unsupported format version ${row.format_version}`);
    }
    return parseMcpOAuthStoreJson(storeKey, row.store_json);
}
function readFromDatabase(database, storeKey) {
    const row = executeSqliteQueryTakeFirstSync(database, getNodeSqliteKysely(database)
        .selectFrom("mcp_oauth_stores")
        .select(["format_version", "store_json"])
        .where("store_key", "=", storeKey));
    return storeFromRow(storeKey, row);
}
/** Read canonical state, opening the writable lifecycle when runtime owns it. */
export function readMcpOAuthStore(storeKey) {
    return readFromDatabase(openOpenClawStateDatabase().db, storeKey);
}
/** Read status state without creating or repairing the shared database. */
export function readMcpOAuthStoreReadOnly(storeKey) {
    return (withExistingOpenClawStateDatabaseReadOnly(({ db }) => {
        if (!tableExists(db, "mcp_oauth_stores")) {
            return {};
        }
        return readFromDatabase(db, storeKey);
    }) ?? {});
}
/** List canonical store keys matching one server/principal prefix without creating state. */
export function listMcpOAuthStoreKeysByPrefix(prefix) {
    return (withExistingOpenClawStateDatabaseReadOnly(({ db }) => {
        if (!tableExists(db, "mcp_oauth_stores")) {
            return [];
        }
        const rows = executeSqliteQuerySync(db, getNodeSqliteKysely(db)
            .selectFrom("mcp_oauth_stores")
            .select("store_key")
            .orderBy("store_key", "asc")).rows;
        return rows.map((row) => row.store_key).filter((storeKey) => storeKey.startsWith(prefix));
    }) ?? []);
}
function ensurePendingSchema(database) {
    if (pendingSchemaDatabases.has(database)) {
        return;
    }
    ensureMcpOAuthPendingSchema(database);
    pendingSchemaDatabases.add(database);
}
function runPendingWrite(run) {
    ensurePendingSchema(openOpenClawStateDatabase().db);
    return runOpenClawStateWriteTransaction(({ db }) => run(db));
}
function deletePendingForStore(database, storeKey, assertOwnedInTransaction) {
    assertOwnedInTransaction?.(database);
    executeSqliteQuerySync(database, getNodeSqliteKysely(database)
        .deleteFrom("mcp_oauth_pending_authorizations")
        .where("store_key", "=", storeKey));
}
/**
 * Sign-in links are channel-visible bearer state; a bounded lifetime caps how
 * long a copied link stays completable. Enforced at lookup AND claim.
 */
const MCP_OAUTH_PENDING_STATE_TTL_MS = 10 * 60 * 1000;
/** Resolve one OAuth callback state without scanning credential JSON. */
export function readMcpOAuthPendingAuthorization(state) {
    // Public unauthenticated callback path: must stay read-only. Table creation
    // belongs to start-authorization; an unknown state must not write anything.
    return withExistingOpenClawStateDatabaseReadOnly(({ db }) => {
        if (!tableExists(db, "mcp_oauth_pending_authorizations")) {
            return undefined;
        }
        return executeSqliteQueryTakeFirstSync(db, getNodeSqliteKysely(db)
            .selectFrom("mcp_oauth_pending_authorizations")
            .select("store_key")
            .where("state", "=", state)
            .where("create_time", ">", Date.now() - MCP_OAUTH_PENDING_STATE_TTL_MS))?.store_key;
    });
}
/** Claim one exact unexpired callback state while its store lease is still owned. */
export function consumeOAuthState(storeKey, state, assertOwnedInTransaction) {
    return runPendingWrite((database) => {
        assertOwnedInTransaction?.(database);
        return (executeSqliteQuerySync(database, getNodeSqliteKysely(database)
            .deleteFrom("mcp_oauth_pending_authorizations")
            .where("store_key", "=", storeKey)
            .where("state", "=", state)
            // Expired rows are unclaimable; supersede/clear paths delete them.
            .where("create_time", ">", Date.now() - MCP_OAUTH_PENDING_STATE_TTL_MS)).numAffectedRows === 1n);
    });
}
/** Replace one store's pending callback state after OAuth persisted its session. */
export function writeMcpOAuthPendingAuthorization(storeKey, state, assertOwnedInTransaction) {
    runPendingWrite((database) => {
        const now = Date.now();
        assertOwnedInTransaction?.(database);
        executeSqliteQuerySync(database, getNodeSqliteKysely(database)
            .deleteFrom("mcp_oauth_pending_authorizations")
            .where("create_time", "<=", now - MCP_OAUTH_PENDING_STATE_TTL_MS));
        deletePendingForStore(database, storeKey);
        executeSqliteQuerySync(database, getNodeSqliteKysely(database)
            .insertInto("mcp_oauth_pending_authorizations")
            .values({ state, store_key: storeKey, create_time: now }));
    });
}
/** Delete callback correlation for one settled or cleared OAuth store. */
export function deleteMcpOAuthPendingAuthorization(storeKey, assertOwnedInTransaction) {
    runPendingWrite((database) => {
        deletePendingForStore(database, storeKey, assertOwnedInTransaction);
    });
}
/** Delete callback correlation for every requester store under one server key prefix. */
export function deleteMcpOAuthPendingAuthorizationsByPrefix(prefix) {
    runPendingWrite((database) => {
        // Requester store-key grammar excludes SQL wildcard bytes; changing it without
        // escaping here could clear unrelated principals.
        executeSqliteQuerySync(database, getNodeSqliteKysely(database)
            .deleteFrom("mcp_oauth_pending_authorizations")
            .where("store_key", "like", `${prefix}%`));
    });
}
function replaceMcpOAuthStore(database, storeKey, next, assertOwnedInTransaction) {
    const storeJson = JSON.stringify(next);
    parseMcpOAuthStoreJson(storeKey, storeJson);
    assertOwnedInTransaction?.(database);
    const updatedAt = Date.now();
    executeSqliteQuerySync(database, getNodeSqliteKysely(database)
        .insertInto("mcp_oauth_stores")
        .values({
        store_key: storeKey,
        format_version: MCP_OAUTH_STORE_FORMAT_VERSION,
        store_json: storeJson,
        updated_at: updatedAt,
    })
        .onConflict((conflict) => conflict.column("store_key").doUpdateSet({
        format_version: MCP_OAUTH_STORE_FORMAT_VERSION,
        store_json: storeJson,
        updated_at: updatedAt,
    })));
    return next;
}
/** Atomically read, modify, and replace one OAuth session row. */
export function updateMcpOAuthStore(storeKey, update, assertOwnedInTransaction) {
    return runOpenClawStateWriteTransaction(({ db }) => {
        const current = readFromDatabase(db, storeKey);
        return replaceMcpOAuthStore(db, storeKey, update(current), assertOwnedInTransaction);
    });
}
/** Clear one OAuth session while retaining an authoritative canonical row. */
export function clearMcpOAuthStore(storeKey, assertOwnedInTransaction) {
    // Explicit provenance distinguishes logout from challenge-only bootstrap state.
    // Doctor imports retired credentials only into an `uninitialized` row.
    runPendingWrite((db) => {
        replaceMcpOAuthStore(db, storeKey, { credentialState: "cleared" }, assertOwnedInTransaction);
        deletePendingForStore(db, storeKey, assertOwnedInTransaction);
    });
}
