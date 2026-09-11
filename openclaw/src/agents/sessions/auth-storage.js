/**
 * Credential storage facade for API keys and OAuth tokens.
 * Canonical persistence is the per-agent SQLite auth-profile store.
 *
 * The backend contract keeps the upstream session SDK shape while OpenClaw
 * projects provider-default profiles into it.
 */
import fs from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { findEnvKeys, getEnvApiKey } from "@openclaw/ai/internal/runtime";
import { withFileLock } from "../../infra/file-lock.js";
import { OAuthProviderConfiguredUnavailableError } from "../../plugins/provider-runtime.errors.js";
import { AUTH_STORE_VERSION, OAUTH_REFRESH_LOCK_OPTIONS } from "../auth-profiles/constants.js";
import { assertAuthProfileMigrationReady, AuthProfileMigrationRequiredError, AuthProfileStoreUnreadableError, } from "../auth-profiles/legacy-source-diagnostic.js";
import { resolveOAuthRefreshLockPath } from "../auth-profiles/paths.js";
import { loadPersistedAuthProfileStore } from "../auth-profiles/persisted.js";
import { getRuntimeAuthProfileStoreSnapshotCore } from "../auth-profiles/runtime-snapshots.js";
import { inspectPersistedAuthProfileStateRaw, inspectPersistedAuthProfileStoreRaw, resolveAuthProfileDatabasePath, runAuthProfileWriteTransaction, } from "../auth-profiles/sqlite.js";
import { loadPersistedAuthProfileState } from "../auth-profiles/state.js";
import { loadAuthProfileStoreForSecretsRuntime, saveAuthProfileStoreWithPreparedOwner, } from "../auth-profiles/store.js";
import { getAgentDir } from "../config.js";
import { getAuthStorageOAuthProviderRegistry, loginAuthStorageOAuthProvider, resolveAuthStoragePluginOAuthCredential, } from "./auth-storage-oauth-registry.js";
import { resolveConfigValue } from "./resolve-config-value.js";
export { OAuthProviderConfiguredUnavailableError };
export const AUTH_STORAGE_CREATE_DEPRECATION_CODE = "AUTH_STORAGE_CREATE_DEPRECATED";
export const FILE_AUTH_STORAGE_BACKEND_DEPRECATION_CODE = "FILE_AUTH_STORAGE_BACKEND_DEPRECATED";
let authStorageCreateWarningEmitted = false;
let fileAuthStorageBackendWarningEmitted = false;
function emitAuthStorageDeprecationWarning(params) {
    process.emitWarning(params.message, { code: params.code, type: "DeprecationWarning" });
}
class AuthStoragePersistenceError extends Error {
    constructor(message, cause) {
        super(message, { cause });
        this.name = "AuthStoragePersistenceError";
    }
}
class AuthStorageLegacyPathMigrationRequiredError extends Error {
    code = "AUTH_PROFILE_MIGRATION_REQUIRED";
    action = "migrate to AuthStorage.forAgent(agentDir)";
    constructor() {
        super("Deprecated AuthStorage path contains unmigrated credentials; run openclaw doctor --fix for standard agent auth.json or migrate plugin storage to AuthStorage.forAgent(agentDir).");
        this.name = "AuthStorageLegacyPathMigrationRequiredError";
    }
}
function assertDeprecatedAuthStoragePathAbsent(authPath) {
    // Deprecated adapters use this path only to derive the SQLite owner and
    // never create or write it. An existing file is therefore unmigrated input.
    if (authPath && fs.existsSync(authPath)) {
        throw new AuthStorageLegacyPathMigrationRequiredError();
    }
}
function projectAuthStorageData(store) {
    const projected = {};
    for (const [profileId, credential] of Object.entries(store?.profiles ?? {})) {
        if (profileId !== `${credential.provider}:default`) {
            continue;
        }
        if (credential.type === "api_key" && credential.key) {
            projected[credential.provider] = { type: "api_key", key: credential.key };
        }
        else if (credential.type === "token" && credential.token) {
            projected[credential.provider] = {
                type: "token",
                token: credential.token,
                ...(credential.expires !== undefined ? { expires: credential.expires } : {}),
            };
        }
        else if (credential.type === "oauth") {
            projected[credential.provider] = { ...credential };
        }
    }
    return projected;
}
function assertAuthStorageSecretRefsMaterialized(store) {
    for (const [profileId, credential] of Object.entries(store.profiles)) {
        if (profileId !== `${credential.provider}:default`) {
            continue;
        }
        if ((credential.type === "api_key" && credential.keyRef && !credential.key) ||
            (credential.type === "token" && credential.tokenRef && !credential.token)) {
            throw new AuthStoragePersistenceError("AuthStorage.forAgent requires the active secrets runtime to materialize SecretRef credentials.", undefined);
        }
    }
}
function projectAuthoritativeAuthStorageData(store, snapshots) {
    if (snapshots.length === 0) {
        assertAuthStorageSecretRefsMaterialized(store);
        return projectAuthStorageData(store);
    }
    const profiles = Object.fromEntries(Object.entries(store.profiles).map(([profileId, credential]) => {
        const runtimeCredential = snapshots
            .map((snapshot) => snapshot.profiles[profileId])
            .find((candidate) => credential.type === "api_key" && credential.keyRef
            ? candidate?.type === "api_key" &&
                Boolean(candidate.key) &&
                candidate.provider === credential.provider &&
                isDeepStrictEqual(candidate.keyRef, credential.keyRef)
            : credential.type === "token" && credential.tokenRef
                ? candidate?.type === "token" &&
                    Boolean(candidate.token) &&
                    candidate.provider === credential.provider &&
                    isDeepStrictEqual(candidate.tokenRef, credential.tokenRef)
                : false);
        const needsMaterializedRef = (credential.type === "api_key" && Boolean(credential.keyRef)) ||
            (credential.type === "token" && Boolean(credential.tokenRef));
        return [
            profileId,
            needsMaterializedRef && runtimeCredential ? runtimeCredential : credential,
        ];
    }));
    const materialized = { ...store, profiles };
    assertAuthStorageSecretRefsMaterialized(materialized);
    return projectAuthStorageData(materialized);
}
function applyAuthStorageData(store, data, materializedBaseline) {
    const profiles = { ...store.profiles };
    const projectedProviders = new Set([
        ...Object.keys(materializedBaseline),
        ...Object.entries(store.profiles).flatMap(([profileId, credential]) => profileId === `${credential.provider}:default` ? [credential.provider] : []),
    ]);
    for (const provider of projectedProviders) {
        if (!data[provider]) {
            delete profiles[`${provider}:default`];
        }
    }
    for (const [provider, credential] of Object.entries(data)) {
        const profileId = `${provider}:default`;
        const existing = profiles[profileId];
        if (credential.type === "api_key" &&
            existing?.type === "api_key" &&
            existing.keyRef &&
            materializedBaseline[provider]?.type === "api_key" &&
            materializedBaseline[provider].key === credential.key) {
            profiles[profileId] = existing;
            continue;
        }
        if (credential.type === "token" &&
            existing?.type === "token" &&
            existing.tokenRef &&
            materializedBaseline[provider]?.type === "token" &&
            materializedBaseline[provider].token === credential.token) {
            profiles[profileId] = existing;
            continue;
        }
        profiles[profileId] =
            credential.type === "api_key"
                ? { type: "api_key", provider, key: credential.key }
                : credential.type === "token"
                    ? { type: "token", provider, token: credential.token, expires: credential.expires }
                    : { ...credential, provider };
    }
    return { ...store, profiles };
}
function collectStateOnlyAuthProfileIds(store) {
    const referenced = new Set([
        ...Object.values(store.order ?? {}).flat(),
        ...Object.values(store.lastGood ?? {}),
        ...Object.keys(store.usageStats ?? {}),
    ]);
    return [...referenced].filter((profileId) => !store.profiles[profileId]);
}
function loadSqliteAuthStorageStore(agentDir, database) {
    const inspection = inspectPersistedAuthProfileStoreRaw(agentDir, database);
    if (inspection.status === "missing") {
        const stateInspection = inspectPersistedAuthProfileStateRaw(agentDir, database);
        if (stateInspection.status === "unreadable") {
            throw new AuthProfileStoreUnreadableError(database?.path ?? resolveAuthProfileDatabasePath(agentDir));
        }
        return {
            version: AUTH_STORE_VERSION,
            profiles: {},
            ...loadPersistedAuthProfileState(agentDir, database),
        };
    }
    const store = loadPersistedAuthProfileStore(agentDir, database ? { database } : undefined);
    if (inspection.status === "unreadable" || !store) {
        throw new AuthProfileStoreUnreadableError(database?.path ?? resolveAuthProfileDatabasePath(agentDir));
    }
    return store;
}
class SqliteAuthStorageBackend {
    agentDir;
    preparedStore;
    constructor(agentDir, preparedStore) {
        this.agentDir = agentDir;
        this.preparedStore = preparedStore;
    }
    resolveMaterializedRuntimeStores() {
        const current = getRuntimeAuthProfileStoreSnapshotCore(this.agentDir);
        // A current lifecycle snapshot is authoritative, including an unresolved
        // ref after failed/revoked secrets reload. Prepared data is bootstrap-only.
        return current ? [current] : this.preparedStore ? [this.preparedStore] : [];
    }
    readRaw() {
        assertAuthProfileMigrationReady(this.agentDir);
        return loadSqliteAuthStorageStore(this.agentDir);
    }
    withLock(fn) {
        assertAuthProfileMigrationReady(this.agentDir);
        const snapshots = this.resolveMaterializedRuntimeStores();
        assertAuthProfileMigrationReady(this.agentDir);
        return runAuthProfileWriteTransaction(this.agentDir, (database, owner) => {
            const store = loadSqliteAuthStorageStore(this.agentDir, database);
            const materializedData = projectAuthoritativeAuthStorageData(store, snapshots);
            const { result, next } = fn(JSON.stringify(materializedData));
            if (next !== undefined) {
                saveAuthProfileStoreWithPreparedOwner(applyAuthStorageData(store, JSON.parse(next), materializedData), this.agentDir, {
                    filterExternalAuthProfiles: false,
                    preserveStateProfileIds: collectStateOnlyAuthProfileIds(store),
                    syncExternalCli: false,
                }, database, owner);
            }
            return result;
        });
    }
    async withLockAsync(fn) {
        assertAuthProfileMigrationReady(this.agentDir);
        return await withFileLock(resolveAuthProfileDatabasePath(this.agentDir), OAUTH_REFRESH_LOCK_OPTIONS, async () => {
            const initialRaw = this.readRaw();
            const initialData = projectAuthoritativeAuthStorageData(initialRaw, this.resolveMaterializedRuntimeStores());
            const { result, next } = await fn(JSON.stringify(initialData));
            if (next === undefined) {
                return result;
            }
            assertAuthProfileMigrationReady(this.agentDir);
            runAuthProfileWriteTransaction(this.agentDir, (database, owner) => {
                const authoritative = loadSqliteAuthStorageStore(this.agentDir, database);
                if (!isDeepStrictEqual(authoritative.profiles, initialRaw.profiles)) {
                    throw new AuthStoragePersistenceError("Cannot update auth storage because its SQLite credentials changed concurrently.", undefined);
                }
                saveAuthProfileStoreWithPreparedOwner(applyAuthStorageData(authoritative, JSON.parse(next), initialData), this.agentDir, {
                    filterExternalAuthProfiles: false,
                    preserveStateProfileIds: collectStateOnlyAuthProfileIds(authoritative),
                    syncExternalCli: false,
                }, database, owner);
            });
            return result;
        });
    }
}
/**
 * @deprecated Use AuthStorage.forAgent(agentDir). This compatibility adapter
 * derives the owning agent directory from the old path and persists only to SQLite.
 * It is eligible for removal after 2026-10-01 and a clean published-plugin sweep.
 */
export class FileAuthStorageBackend {
    delegate;
    migrationOwnerAgentDir;
    constructor(authPath) {
        if (!fileAuthStorageBackendWarningEmitted) {
            fileAuthStorageBackendWarningEmitted = true;
            emitAuthStorageDeprecationWarning({
                code: FILE_AUTH_STORAGE_BACKEND_DEPRECATION_CODE,
                message: "FileAuthStorageBackend(path) is deprecated; use AuthStorage.forAgent(agentDir). The compatibility adapter persists to SQLite and never reads or writes auth.json.",
            });
        }
        assertDeprecatedAuthStoragePathAbsent(authPath);
        this.migrationOwnerAgentDir = authPath ? dirname(authPath) : getAgentDir();
        this.delegate = new SqliteAuthStorageBackend(this.migrationOwnerAgentDir);
    }
    withLock(fn) {
        return this.delegate.withLock(fn);
    }
    async withLockAsync(fn) {
        return await this.delegate.withLockAsync(fn);
    }
}
export class InMemoryAuthStorageBackend {
    value;
    withLock(fn) {
        const { result, next } = fn(this.value);
        if (next !== undefined) {
            this.value = next;
        }
        return result;
    }
    async withLockAsync(fn) {
        const { result, next } = await fn(this.value);
        if (next !== undefined) {
            this.value = next;
        }
        return result;
    }
}
/**
 * Provider-keyed credential facade backed by the canonical auth-profile store.
 */
export class AuthStorage {
    data = {};
    runtimeOverrides = new Map();
    fallbackResolver;
    loadError = null;
    errors = [];
    storage;
    migrationOwnerAgentDir;
    constructor(storage, migrationOwnerAgentDir) {
        this.storage = storage;
        this.migrationOwnerAgentDir = migrationOwnerAgentDir ?? storage.migrationOwnerAgentDir;
        this.reload();
    }
    static forAgent(agentDir = getAgentDir()) {
        assertAuthProfileMigrationReady(agentDir);
        const preparedStore = getRuntimeAuthProfileStoreSnapshotCore(agentDir) ??
            loadAuthProfileStoreForSecretsRuntime(agentDir);
        assertAuthStorageSecretRefsMaterialized(preparedStore);
        return new AuthStorage(new SqliteAuthStorageBackend(agentDir, preparedStore), agentDir);
    }
    /**
     * @deprecated Use AuthStorage.forAgent(agentDir). The path-taking compatibility
     * form is eligible for removal after 2026-10-01 and a clean published-plugin
     * reader sweep; it no longer reads or writes JSON.
     */
    static create(authPath) {
        if (!authStorageCreateWarningEmitted) {
            authStorageCreateWarningEmitted = true;
            emitAuthStorageDeprecationWarning({
                code: AUTH_STORAGE_CREATE_DEPRECATION_CODE,
                message: "AuthStorage.create(path) is deprecated; use AuthStorage.forAgent(agentDir). The compatibility adapter persists to SQLite and never reads or writes auth.json.",
            });
        }
        assertDeprecatedAuthStoragePathAbsent(authPath);
        return AuthStorage.forAgent(authPath ? dirname(authPath) : getAgentDir());
    }
    static fromStorage(storage) {
        return new AuthStorage(storage);
    }
    static inMemory(data = {}) {
        const storage = new InMemoryAuthStorageBackend();
        storage.withLock(() => ({ result: undefined, next: JSON.stringify(data, null, 2) }));
        return AuthStorage.fromStorage(storage);
    }
    /**
     * Set a runtime API key override (not persisted to disk).
     * Used for CLI --api-key flag.
     */
    setRuntimeApiKey(provider, apiKey) {
        this.runtimeOverrides.set(provider, apiKey);
    }
    /**
     * Remove a runtime API key override.
     */
    removeRuntimeApiKey(provider) {
        this.runtimeOverrides.delete(provider);
    }
    /**
     * Set a fallback resolver for API keys not found in auth.json or env vars.
     * Used for custom provider keys from models.json.
     */
    setFallbackResolver(resolver) {
        this.fallbackResolver = resolver;
    }
    recordError(error) {
        const normalizedError = error instanceof Error ? error : new Error(String(error));
        this.errors.push(normalizedError);
    }
    getCanonicalLoadError() {
        if (!this.loadError) {
            return null;
        }
        return this.migrationOwnerAgentDir ||
            this.loadError instanceof AuthProfileMigrationRequiredError ||
            this.loadError instanceof AuthProfileStoreUnreadableError
            ? this.loadError
            : null;
    }
    parseStorageData(content) {
        if (!content) {
            return {};
        }
        return JSON.parse(content);
    }
    /**
     * Reload credentials from storage.
     */
    reload() {
        let content;
        try {
            this.storage.withLock((current) => {
                content = current;
                return { result: undefined };
            });
            this.data = this.parseStorageData(content);
            this.loadError = null;
        }
        catch (error) {
            this.loadError = error;
            this.recordError(error);
        }
    }
    persistProviderChange(provider, credential) {
        if (this.loadError) {
            this.reload();
        }
        if (this.loadError) {
            const error = new AuthStoragePersistenceError(`Cannot update auth storage because it could not be loaded: ${this.loadError.message}`, this.loadError);
            this.recordError(error);
            throw error;
        }
        try {
            const persistedData = this.storage.withLock((current) => {
                const currentData = this.parseStorageData(current);
                const merged = { ...currentData };
                if (credential) {
                    merged[provider] = credential;
                }
                else {
                    delete merged[provider];
                }
                return { result: merged, next: JSON.stringify(merged, null, 2) };
            });
            this.loadError = null;
            this.data = persistedData;
        }
        catch (error) {
            const persistenceError = error instanceof AuthStoragePersistenceError
                ? error
                : new AuthStoragePersistenceError(`Failed to persist auth storage update for provider "${provider}": ${error instanceof Error ? error.message : String(error)}`, error);
            this.recordError(persistenceError);
            throw persistenceError;
        }
    }
    /**
     * Get credential for a provider.
     */
    get(provider) {
        return this.data[provider] ?? undefined;
    }
    /**
     * Set credential for a provider.
     */
    set(provider, credential) {
        this.persistProviderChange(provider, credential);
    }
    /**
     * Remove credential for a provider.
     */
    remove(provider) {
        this.persistProviderChange(provider, undefined);
    }
    /**
     * List all providers with credentials.
     */
    list() {
        return Object.keys(this.data);
    }
    /**
     * Check if credentials exist for a provider in auth.json.
     */
    has(provider) {
        return provider in this.data;
    }
    /**
     * Check if any form of auth is configured for a provider.
     * Unlike getApiKey(), this doesn't refresh OAuth tokens.
     */
    hasAuth(provider) {
        if (this.runtimeOverrides.has(provider)) {
            return true;
        }
        if (this.data[provider]) {
            return true;
        }
        if (getEnvApiKey(provider)) {
            return true;
        }
        if (this.fallbackResolver?.(provider)) {
            return true;
        }
        return false;
    }
    /**
     * Return auth status without exposing credential values or refreshing tokens.
     */
    getAuthStatus(provider) {
        if (this.data[provider]) {
            return { configured: true, source: "stored" };
        }
        if (this.runtimeOverrides.has(provider)) {
            return { configured: false, source: "runtime", label: "--api-key" };
        }
        const envKeys = findEnvKeys(provider);
        if (envKeys?.[0]) {
            return { configured: false, source: "environment", label: envKeys[0] };
        }
        if (this.fallbackResolver?.(provider)) {
            return { configured: false, source: "fallback", label: "custom provider config" };
        }
        return { configured: false };
    }
    /**
     * Get all credentials (for passing to getOAuthApiKey).
     */
    getAll() {
        return { ...this.data };
    }
    drainErrors() {
        const drained = [...this.errors];
        this.errors = [];
        return drained;
    }
    /**
     * Login to an OAuth provider.
     */
    async login(providerId, callbacks) {
        const credentials = await loginAuthStorageOAuthProvider(this, providerId, callbacks);
        this.set(providerId, { type: "oauth", ...credentials });
    }
    /**
     * Logout from a provider.
     */
    logout(provider) {
        this.remove(provider);
    }
    /**
     * Refresh OAuth token with backend locking to prevent race conditions.
     * Multiple agent sessions may try to refresh simultaneously when tokens expire.
     */
    async refreshOAuthTokenWithLock(providerId) {
        const provider = getAuthStorageOAuthProviderRegistry(this).get(providerId);
        const refresh = async () => await this.storage.withLockAsync(async (current) => {
            const currentData = this.parseStorageData(current);
            this.data = currentData;
            this.loadError = null;
            const cred = currentData[providerId];
            if (cred?.type !== "oauth") {
                return { result: null };
            }
            if (Date.now() < cred.expires) {
                if (provider) {
                    return { result: { apiKey: provider.getApiKey(cred), newCredentials: cred } };
                }
                return { result: await resolveAuthStoragePluginOAuthCredential(providerId, cred, false) };
            }
            const oauthCreds = {};
            for (const [key, value] of Object.entries(currentData)) {
                if (value.type === "oauth") {
                    oauthCreds[key] = value;
                }
            }
            const refreshed = provider
                ? await getAuthStorageOAuthProviderRegistry(this).getApiKey(providerId, oauthCreds)
                : await resolveAuthStoragePluginOAuthCredential(providerId, cred, true);
            if (!refreshed) {
                return { result: null };
            }
            const refreshedCredential = {
                type: "oauth",
                ...refreshed.newCredentials,
            };
            const merged = {
                ...currentData,
                [providerId]: refreshedCredential,
            };
            this.data = merged;
            this.loadError = null;
            return { result: refreshed, next: JSON.stringify(merged, null, 2) };
        });
        const result = this.migrationOwnerAgentDir
            ? await withFileLock(resolveOAuthRefreshLockPath(providerId, `${providerId}:default`), OAUTH_REFRESH_LOCK_OPTIONS, refresh)
            : await refresh();
        return result;
    }
    /**
     * Get API key for a provider.
     * Priority:
     * 1. Runtime override (CLI --api-key)
     * 2. API key from auth.json
     * 3. OAuth token from auth.json (auto-refreshed with locking)
     * 4. Environment variable
     * 5. Fallback resolver (models.json custom providers)
     */
    async getApiKey(providerId, options) {
        // Runtime override takes highest priority
        const runtimeKey = this.runtimeOverrides.get(providerId);
        if (runtimeKey) {
            return runtimeKey;
        }
        if (this.migrationOwnerAgentDir) {
            assertAuthProfileMigrationReady(this.migrationOwnerAgentDir);
        }
        const canonicalLoadError = this.getCanonicalLoadError();
        if (canonicalLoadError) {
            // Canonical-store ownership blocks implicit env/config fallback. An
            // explicit runtime override above remains the only caller-owned escape.
            throw canonicalLoadError;
        }
        const cred = this.data[providerId];
        if (cred?.type === "api_key") {
            return resolveConfigValue(cred.key);
        }
        if (cred?.type === "token") {
            if (cred.expires === undefined || Date.now() < cred.expires) {
                return resolveConfigValue(cred.token);
            }
        }
        if (cred?.type === "oauth") {
            const provider = getAuthStorageOAuthProviderRegistry(this).get(providerId);
            // Check if token needs refresh
            const needsRefresh = Date.now() >= cred.expires;
            if (needsRefresh) {
                // Use locked refresh to prevent race conditions
                try {
                    const result = await this.refreshOAuthTokenWithLock(providerId);
                    if (result) {
                        return result.apiKey;
                    }
                }
                catch (error) {
                    if (error instanceof OAuthProviderConfiguredUnavailableError) {
                        throw error;
                    }
                    this.recordError(error);
                    // Refresh failed - re-read file to check if another instance succeeded
                    this.reload();
                    const canonicalStoreError = error instanceof AuthProfileMigrationRequiredError ||
                        error instanceof AuthProfileStoreUnreadableError
                        ? error
                        : this.getCanonicalLoadError();
                    if (canonicalStoreError) {
                        throw canonicalStoreError;
                    }
                    const updatedCred = this.data[providerId];
                    if (updatedCred?.type === "oauth" && Date.now() < updatedCred.expires) {
                        // Another instance refreshed successfully, use those credentials
                        if (provider) {
                            return provider.getApiKey(updatedCred);
                        }
                        return (await resolveAuthStoragePluginOAuthCredential(providerId, updatedCred, false))
                            ?.apiKey;
                    }
                    // Refresh truly failed - return undefined so model discovery skips this provider
                    // User can /login to re-authenticate (credentials preserved for retry)
                    return undefined;
                }
            }
            else {
                if (provider) {
                    return provider.getApiKey(cred);
                }
                return (await resolveAuthStoragePluginOAuthCredential(providerId, cred, false))?.apiKey;
            }
        }
        // Fall back to environment variable
        const envKey = getEnvApiKey(providerId);
        if (envKey) {
            return envKey;
        }
        // Fall back to custom resolver (e.g., models.json custom providers)
        if (options?.includeFallback !== false) {
            return this.fallbackResolver?.(providerId) ?? undefined;
        }
        return undefined;
    }
    /**
     * Get all OAuth providers registered for this auth/session runtime.
     */
    getOAuthProviders() {
        return getAuthStorageOAuthProviderRegistry(this).getAll();
    }
}
