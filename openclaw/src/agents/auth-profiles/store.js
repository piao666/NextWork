/**
 * Auth profile store orchestration.
 * Merges persisted stores, runtime snapshots, inherited main-agent OAuth
 * profiles, and external CLI overlays while keeping save paths local.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { resolveStateDir } from "../../config/paths.js";
import { isSecretRef } from "../../config/types.secrets.js";
import { isSqliteLockError } from "../../infra/sqlite-transaction.js";
import { isRecord } from "../../utils.js";
import { cloneAuthProfileStore } from "./clone.js";
import { AUTH_STORE_VERSION, authProfilesLog } from "./constants.js";
import { listRuntimeExternalAuthProfiles, overlayExternalAuthProfiles, syncPersistedExternalCliAuthProfiles, } from "./external-auth.js";
import { isLegacyOAuthRef } from "./legacy-oauth-ref.js";
import { AuthProfileMigrationRequiredError, AuthProfileStoreUnreadableError, assertAuthProfileMigrationReady, assertAuthProfileMigrationStateAtDatabasePath, clearAuthProfileMigrationRequired, listLegacyAuthProfileSources, markAuthProfileMigrationRequired, warnLegacyAuthProfileSourcesIgnored, } from "./legacy-source-diagnostic.js";
import { shouldPersistRuntimeExternalOAuthProfile, } from "./oauth-shared.js";
import { isInheritedMainOAuthCredentialFromStores, shouldUseMainOwnerForLocalOAuthCredential, } from "./ownership.js";
import { resolveSharedAuthStoreOwnership, resolveSharedAuthStorePath as resolveSharedAuthPath, } from "./path-resolve.js";
import { buildPersistedAuthProfileSecretsStore, loadPersistedAuthProfileStore, loadPersistedAuthProfileStoreAtDatabasePath, loadPersistedSharedAuthProfileStore, mergeAuthProfileStores, } from "./persisted.js";
import { resolveAuthProfilePortability } from "./portability.js";
import { getRuntimeExternalCliProfileIds, mergeRuntimeExternalProfileReferences, setRuntimeExternalCliProfileIds, } from "./runtime-external-profile-references.js";
import { captureRuntimeAuthProfileLegacyCandidates, createEmptyAuthProfileStore, listRuntimeLocalProfileIds, loadRuntimeAuthProfileOwnerSnapshot, markRuntimePersistedProfiles, mergeLocalAuthProfileStoreWithInheritedStore, runtimeAuthProfileSnapshotSharesOwner, runtimeStoreInheritsMainState, setRuntimeLocalProfileMetadata, stripRuntimeExternalProfileMetadata, } from "./runtime-snapshot-owner.js";
import { clearRuntimeAuthProfileStoreSnapshotCore, clearRuntimeAuthProfileStoreSnapshotAtDatabasePath, getPreparedRuntimeAuthProfileStoreSnapshotCore, getRuntimeAuthProfileStoreSnapshotCore, getRuntimeAuthProfileStoreSnapshotAtDatabasePath, getOwnedRuntimeAuthProfileStoreSnapshotAtDatabasePath, getRuntimeAuthProfileStoreSnapshotRevision, getRuntimeAuthProfileStoreSnapshotRevisionAtDatabasePath, noteRuntimeAuthProfileStorePersistedMutation, listOwnedRuntimeAuthProfileStoreSnapshots, listRuntimeAuthProfileStoreSnapshotsForSharedOwner, restoreOwnedRuntimeAuthProfileStoreSnapshot, setRuntimeAuthProfileStoreSnapshot, updateRuntimeAuthProfileStoreSnapshot, setRuntimeAuthProfileStoreSnapshotAtDatabasePath, } from "./runtime-snapshots.js";
import { deferAuthProfilePostCommitPublication, deletePersistedAuthProfileStoreRaw, inspectPersistedAuthProfileStoreRaw, inspectPersistedSharedAuthProfileStoreRaw, readPersistedAuthProfileStoreRaw, readPersistedAuthProfileStateRaw, resolveAuthProfileDatabasePath as resolveAgentAuthPath, resolveAuthProfileStoreOwner, runAuthProfileWriteTransaction, writePersistedAuthProfileStateRaw, writePersistedAuthProfileStoreRaw, } from "./sqlite.js";
import { buildPersistedAuthProfileState, loadPersistedAuthProfileState } from "./state.js";
const INLINE_OAUTH_TOKEN_FIELDS = ["access", "refresh", "idToken"];
const authProfileRuntimeMode = new AsyncLocalStorage();
/** Run a bounded operation without persisted or external CLI auth profiles. */
export function withEnvOnlyAuthProfileStore(run) {
    return authProfileRuntimeMode.run({ kind: "env-only" }, run);
}
/** Run a bounded operation against one existing persisted auth store. */
export function withAuthProfileStoreAgentDir(agentDir, sharedStateDir, run) {
    const env = { ...process.env, OPENCLAW_STATE_DIR: sharedStateDir };
    let sharedStore;
    if (resolveSharedAuthStoreOwnership(env).location === "state-db") {
        const shared = loadPersistedSharedAuthProfileStore(env);
        if (!shared && inspectPersistedSharedAuthProfileStoreRaw(env).status !== "missing") {
            throw new AuthProfileStoreUnreadableError(resolveSharedAuthPath(env));
        }
        sharedStore = shared ?? createEmptyAuthProfileStore();
    }
    // Temporary runs must not acquire a second OAuth refresh owner. Keep this
    // read-through view in the operation scope, never in a persisted agent store.
    if (sharedStore) {
        sharedStore.profiles = Object.fromEntries(Object.entries(sharedStore.profiles).filter(([, credential]) => resolveAuthProfilePortability(credential).reason === "portable-static-credential"));
        pruneAuthProfileStoreReferences(sharedStore, new Set(Object.keys(sharedStore.profiles)));
    }
    return authProfileRuntimeMode.run({ kind: "agent-dir", agentDir, sharedStore, env }, run);
}
function getScopedAuthProfileEnv() {
    const mode = authProfileRuntimeMode.getStore();
    return mode?.kind === "agent-dir" ? mode.env : undefined;
}
function getScopedSharedAuthStore() {
    const mode = authProfileRuntimeMode.getStore();
    return mode?.kind === "agent-dir" ? mode.sharedStore : undefined;
}
function applyScopedAuthReadThrough(store) {
    const shared = getScopedSharedAuthStore();
    if (!shared) {
        return store;
    }
    const merged = mergeAuthProfileStores(cloneAuthProfileStore(shared), store);
    return setRuntimeLocalProfileMetadata(merged, Object.keys(store.profiles), runtimeStoreInheritsMainState(merged, store));
}
function isEnvOnlyAuthProfileRuntime() {
    return authProfileRuntimeMode.getStore()?.kind === "env-only";
}
export function resolveRuntimeAuthProfileAgentDir(agentDir) {
    const mode = authProfileRuntimeMode.getStore();
    return mode?.kind === "agent-dir" ? mode.agentDir : agentDir;
}
function resolveRuntimeAuthProfileLoadOptions(options) {
    const mode = authProfileRuntimeMode.getStore();
    if (mode?.kind !== "agent-dir") {
        return options;
    }
    return { ...options, inheritedAuthDir: mode.agentDir };
}
function hasInlineOAuthTokenMaterial(credential) {
    return INLINE_OAUTH_TOKEN_FIELDS.some((field) => Reflect.get(credential, field) !== undefined);
}
function hasChangedInlineOAuthTokenMaterial(params) {
    return INLINE_OAUTH_TOKEN_FIELDS.some((field) => {
        const credentialValue = Reflect.get(params.credential, field);
        if (credentialValue === undefined) {
            return false;
        }
        return !isDeepStrictEqual(credentialValue, Reflect.get(params.existingCredential, field));
    });
}
function preserveLegacyOAuthRefsOnSave(params) {
    if (!isRecord(params.existingRaw) || !isRecord(params.existingRaw.profiles)) {
        return params.payload;
    }
    let nextProfiles;
    for (const [profileId, credential] of Object.entries(params.payload.profiles)) {
        if (credential.type !== "oauth" || credential.oauthRef !== undefined) {
            continue;
        }
        const existingCredential = params.existingRaw.profiles[profileId];
        if (!isRecord(existingCredential) ||
            !isLegacyOAuthRef(existingCredential.oauthRef) ||
            existingCredential.type !== "oauth") {
            continue;
        }
        if (hasInlineOAuthTokenMaterial(credential) &&
            hasChangedInlineOAuthTokenMaterial({ credential, existingCredential })) {
            continue;
        }
        // Preserve legacy oauthRef ownership when current save data did not replace
        // inline OAuth material; otherwise older credential references would be lost.
        nextProfiles ??= { ...params.payload.profiles };
        nextProfiles[profileId] = {
            ...credential,
            oauthRef: existingCredential.oauthRef,
        };
    }
    return nextProfiles ? { ...params.payload, profiles: nextProfiles } : params.payload;
}
let runtimeSnapshotPublisherForTest;
function publishRuntimeSnapshotsAfterCommit(publication) {
    if (!publication) {
        return true;
    }
    // A committed write can no longer roll back, so publication failure must
    // evict only the exact derived owner that could now be stale.
    try {
        let converged = false;
        const publish = () => {
            converged = publication.publish();
        };
        if (runtimeSnapshotPublisherForTest) {
            runtimeSnapshotPublisherForTest(publish);
        }
        else {
            publish();
        }
        return converged;
    }
    catch (err) {
        clearRuntimeAuthProfileStoreSnapshotAtDatabasePath(publication.databasePath, publication.agentDir);
        authProfilesLog.warn("auth profile store committed but runtime snapshot publication failed", {
            err,
        });
        return false;
    }
}
const testing = {
    resetRuntimeSnapshotPublisherForTest() {
        runtimeSnapshotPublisherForTest = undefined;
    },
    setRuntimeSnapshotPublisherForTest(publisher) {
        runtimeSnapshotPublisherForTest = publisher;
    },
};
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.authProfileStoreTestApi")] =
        testing;
}
function resolvePersistedLoadOptions(options) {
    return {
        ...(options?.allowKeychainPrompt !== undefined
            ? { allowKeychainPrompt: options.allowKeychainPrompt }
            : {}),
        ...(options?.database ? { database: options.database } : {}),
    };
}
function loadPersistedAuthProfileStores(agentDir, database, owner) {
    const localStore = loadPersistedAuthProfileStore(agentDir, database ? { database } : undefined);
    const localAuthPath = owner?.databasePath ?? (agentDir ? resolveAgentAuthPath(agentDir) : resolveSharedAuthPath());
    const isMainStore = localAuthPath === (owner?.sharedDatabasePath ?? resolveSharedAuthPath());
    return {
        isMainStore,
        localStore,
        mainStore: isMainStore
            ? localStore
            : owner
                ? loadPersistedAuthProfileStoreAtDatabasePath(owner.sharedDatabasePath, owner.location === "state-db" ? "shared-state" : "agent")
                : loadPersistedAuthProfileStore(),
    };
}
/**
 * A non-main agent store deliberately does not persist an OAuth credential the
 * main store already owns at the same or newer expiry. Callers that verify a
 * write must treat such a profile as intentionally deduped rather than lost,
 * otherwise the credential looks like it vanished during the write.
 */
export function isInheritedMainOAuthCredential(params) {
    if (!params.agentDir || params.credential.type !== "oauth") {
        return false;
    }
    return isInheritedMainOAuthCredentialFromStores({
        profileId: params.profileId,
        credential: params.credential,
        persistedStores: loadPersistedAuthProfileStores(params.agentDir),
    });
}
function resolveRuntimeAuthProfileStore(agentDir, options) {
    // Ambient snapshots may include non-portable shared profiles. A bounded exec
    // scope composes its view from the actual local store and its filtered base.
    if (getScopedSharedAuthStore()) {
        return null;
    }
    const mainKey = options?.inheritedAuthDir
        ? resolveAgentAuthPath(options.inheritedAuthDir)
        : resolveSharedAuthPath();
    const requestedKey = agentDir ? resolveAgentAuthPath(agentDir) : resolveSharedAuthPath();
    const mainStore = getRuntimeAuthProfileStoreSnapshotCore(options?.inheritedAuthDir);
    const requestedStore = getRuntimeAuthProfileStoreSnapshotCore(agentDir);
    if (!agentDir || requestedKey === mainKey) {
        if (!mainStore) {
            return null;
        }
        return mainStore;
    }
    if (mainStore && requestedStore) {
        return mergeAuthProfileStores(mainStore, requestedStore, {
            preserveBaseRuntimeExternalProfiles: true,
        });
    }
    if (requestedStore) {
        const persistedMainStore = loadAuthProfileStoreForAgent(options?.inheritedAuthDir, {
            readOnly: true,
            syncExternalCli: false,
            ...resolvePersistedLoadOptions(options),
        });
        return mergeAuthProfileStores(persistedMainStore, requestedStore, {
            preserveBaseRuntimeExternalProfiles: true,
        });
    }
    if (mainStore) {
        const persistedRequestedStore = loadAuthProfileStoreForAgent(agentDir, {
            readOnly: true,
            syncExternalCli: false,
            ...resolvePersistedLoadOptions(options),
        });
        return mergeAuthProfileStores(mainStore, persistedRequestedStore, {
            preserveBaseRuntimeExternalProfiles: true,
        });
    }
    return null;
}
function resolveExternalCliOverlayOptions(options) {
    const discovery = options?.externalCli;
    if (!discovery) {
        return {
            ...(options?.allowKeychainPrompt !== undefined
                ? { allowKeychainPrompt: options.allowKeychainPrompt }
                : {}),
            ...(options?.config ? { config: options.config } : {}),
            ...(options?.externalCliProviderIds
                ? { externalCliProviderIds: options.externalCliProviderIds }
                : {}),
            ...(options?.externalCliProfileIds
                ? { externalCliProfileIds: options.externalCliProfileIds }
                : {}),
        };
    }
    if (discovery.mode === "none") {
        const config = discovery.config ?? options?.config;
        return {
            allowKeychainPrompt: false,
            ...(config ? { config } : {}),
            externalCliProviderIds: [],
            externalCliProfileIds: [],
        };
    }
    if (discovery.mode === "existing") {
        const allowKeychainPrompt = discovery.allowKeychainPrompt ?? options?.allowKeychainPrompt;
        const config = discovery.config ?? options?.config;
        return {
            ...(allowKeychainPrompt !== undefined ? { allowKeychainPrompt } : {}),
            ...(config ? { config } : {}),
        };
    }
    const allowKeychainPrompt = discovery.allowKeychainPrompt ?? options?.allowKeychainPrompt;
    const config = discovery.config ?? options?.config;
    return {
        ...(allowKeychainPrompt !== undefined ? { allowKeychainPrompt } : {}),
        ...(config ? { config } : {}),
        ...(discovery.providerIds ? { externalCliProviderIds: discovery.providerIds } : {}),
        ...(discovery.profileIds ? { externalCliProfileIds: discovery.profileIds } : {}),
    };
}
function hasScopedExternalCliOverlay(options) {
    return (options.externalCliProviderIds !== undefined || options.externalCliProfileIds !== undefined);
}
function maybeSyncPersistedExternalCliAuthProfiles(params) {
    if (params.options?.readOnly === true ||
        params.options?.syncExternalCli === false ||
        process.env.OPENCLAW_AUTH_STORE_READONLY === "1") {
        return { store: params.store, cacheable: true };
    }
    const synced = syncPersistedExternalCliAuthProfiles(params.store, {
        agentDir: params.agentDir,
        ...resolveExternalCliOverlayOptions(params.options),
    });
    if (synced === params.store) {
        return { store: params.store, cacheable: true };
    }
    const changedProfiles = Object.entries(synced.profiles).filter(([profileId, credential]) => {
        const previous = params.store.profiles[profileId];
        return !isDeepStrictEqual(previous, credential);
    });
    if (changedProfiles.length === 0) {
        return { store: synced, cacheable: true };
    }
    // External CLI sync writes only profiles that still match the loaded
    // baseline, avoiding overwrite of concurrent local auth changes.
    let publishRuntimeSnapshots;
    let result;
    try {
        result = runAuthProfileWriteTransaction(params.agentDir, (database, owner) => {
            const latestStore = loadPersistedAuthProfileStore(params.agentDir, {
                ...resolvePersistedLoadOptions(params.options),
                database,
            }) ?? {
                version: AUTH_STORE_VERSION,
                profiles: {},
            };
            let changed = false;
            for (const [profileId, credential] of changedProfiles) {
                const previous = params.store.profiles[profileId];
                const latest = latestStore.profiles[profileId];
                if (!isDeepStrictEqual(latest, previous)) {
                    authProfilesLog.debug("skipped persisted external cli auth sync for concurrently changed profile", {
                        profileId,
                    });
                    continue;
                }
                latestStore.profiles[profileId] = credential;
                changed = true;
            }
            if (changed) {
                publishRuntimeSnapshots = saveAuthProfileStoreInTransaction(latestStore, params.agentDir, {
                    filterExternalAuthProfiles: false,
                }, database, owner);
            }
            return { store: latestStore, cacheable: true };
        }, { env: getScopedAuthProfileEnv() });
    }
    catch (err) {
        authProfilesLog.warn("skipped persisted external cli auth sync because auth store write failed", {
            err,
        });
        return { store: params.store, cacheable: false };
    }
    return publishRuntimeSnapshotsAfterCommit(publishRuntimeSnapshots)
        ? result
        : { store: result.store, cacheable: false };
}
function shouldKeepProfileInLocalStore(params) {
    const inherited = getScopedSharedAuthStore()?.profiles[params.profileId];
    if (inherited && !params.persistedStores.localStore?.profiles[params.profileId]) {
        // Runtime state updates must not turn read-through credentials into local copies.
        // Compare persisted shapes so a materialized SecretRef stays inherited too.
        const secrets = buildPersistedAuthProfileSecretsStore({
            version: AUTH_STORE_VERSION,
            profiles: { [params.profileId]: params.credential },
        });
        if (isDeepStrictEqual(secrets.profiles[params.profileId], inherited)) {
            return false;
        }
    }
    if (params.credential.type !== "oauth") {
        return true;
    }
    if (isInheritedMainOAuthCredentialFromStores({
        profileId: params.profileId,
        credential: params.credential,
        persistedStores: params.persistedStores,
    })) {
        return false;
    }
    if (params.options?.filterExternalAuthProfiles === false) {
        return true;
    }
    if (params.store.runtimeExternalProfileIds?.includes(params.profileId)) {
        // Runtime external profiles are normally overlays. Persist only when they
        // have explicit local state or differ from the runtime snapshot.
        const persistedCredential = params.persistedStores.localStore?.profiles[params.profileId];
        if (persistedCredential) {
            return shouldPersistRuntimeExternalOAuthProfile({
                profileId: params.profileId,
                credential: params.credential,
                profiles: params.externalProfiles(),
            });
        }
        const runtimeCredential = getRuntimeAuthProfileStoreSnapshotAtDatabasePath(params.owner.databasePath)?.profiles[params.profileId];
        if (!runtimeCredential || isDeepStrictEqual(runtimeCredential, params.credential)) {
            return false;
        }
    }
    return shouldPersistRuntimeExternalOAuthProfile({
        profileId: params.profileId,
        credential: params.credential,
        profiles: params.externalProfiles(),
    });
}
function pruneAuthProfileStoreReferences(store, keptProfileIds, keptOrderProfileIds = keptProfileIds) {
    store.order = store.order
        ? Object.fromEntries(Object.entries(store.order)
            .map(([provider, profileIds]) => [
            provider,
            profileIds.filter((profileId) => keptOrderProfileIds.has(profileId)),
        ])
            .filter(([, profileIds]) => Array.isArray(profileIds) && profileIds.length > 0))
        : undefined;
    store.lastGood = store.lastGood
        ? Object.fromEntries(Object.entries(store.lastGood).filter(([, profileId]) => keptProfileIds.has(profileId)))
        : undefined;
    store.usageStats = store.usageStats
        ? Object.fromEntries(Object.entries(store.usageStats).filter(([profileId]) => keptProfileIds.has(profileId) || profileId.startsWith("inline-api-key:")))
        : undefined;
    store.runtimePersistedProfileIds = store.runtimePersistedProfileIds
        ?.filter((profileId) => keptProfileIds.has(profileId))
        .toSorted();
    if (store.runtimePersistedProfileIds?.length === 0) {
        store.runtimePersistedProfileIds = undefined;
    }
    store.runtimeLocalProfileIds = store.runtimeLocalProfileIds
        ?.filter((profileId) => keptProfileIds.has(profileId))
        .toSorted();
    store.runtimeExternalProfileIds = store.runtimeExternalProfileIds
        ?.filter((profileId) => keptProfileIds.has(profileId))
        .toSorted();
    setRuntimeExternalCliProfileIds(store, getRuntimeExternalCliProfileIds(store).filter((profileId) => keptProfileIds.has(profileId)));
    if (store.runtimeExternalProfileIds?.length === 0 &&
        store.runtimeExternalProfileIdsAuthoritative !== true) {
        store.runtimeExternalProfileIds = undefined;
    }
    if (store.runtimeExternalProfileIdsAuthoritative === true) {
        store.runtimeExternalProfileIds ??= [];
    }
}
function buildLocalAuthProfileStoreForSave(params) {
    const localStore = cloneAuthProfileStore(params.store);
    let externalProfiles;
    const getExternalProfiles = () => (externalProfiles ??= listRuntimeExternalAuthProfiles({
        store: params.store,
        agentDir: params.agentDir,
    }));
    localStore.profiles = Object.fromEntries(Object.entries(localStore.profiles).filter(([profileId, credential]) => shouldKeepProfileInLocalStore({
        owner: params.owner,
        store: params.store,
        profileId,
        credential,
        agentDir: params.agentDir,
        options: params.options,
        persistedStores: params.persistedStores,
        externalProfiles: getExternalProfiles,
    })));
    const keptProfileIds = new Set(Object.keys(localStore.profiles));
    const keptOrderProfileIds = new Set(keptProfileIds);
    for (const profileId of params.options?.preserveStateProfileIds ?? []) {
        const normalizedProfileId = profileId.trim();
        if (normalizedProfileId) {
            keptProfileIds.add(normalizedProfileId);
            keptOrderProfileIds.add(normalizedProfileId);
        }
    }
    for (const profileIds of Object.values(params.persistedStores.localStore?.order ?? {})) {
        for (const profileId of profileIds) {
            keptOrderProfileIds.add(profileId);
        }
    }
    for (const profileId of params.options?.preserveOrderProfileIds ?? []) {
        const normalizedProfileId = profileId.trim();
        if (normalizedProfileId) {
            keptOrderProfileIds.add(normalizedProfileId);
        }
    }
    const prunedOrderProfileIds = new Set();
    for (const profileId of params.options?.pruneOrderProfileIds ?? []) {
        const normalizedProfileId = profileId.trim();
        if (normalizedProfileId) {
            prunedOrderProfileIds.add(normalizedProfileId);
        }
    }
    for (const profileId of prunedOrderProfileIds) {
        keptOrderProfileIds.delete(profileId);
    }
    pruneAuthProfileStoreReferences(localStore, keptProfileIds, keptOrderProfileIds);
    if (params.options?.filterExternalAuthProfiles !== false) {
        localStore.runtimeExternalProfileIds = undefined;
        localStore.runtimeExternalProfileIdsAuthoritative = undefined;
        setRuntimeExternalCliProfileIds(localStore, []);
    }
    return localStore;
}
function buildAuthProfileStoreWithoutExternalProfiles(params) {
    const runtimeExternalProfileIds = new Set(params.store.runtimeExternalProfileIds ?? []);
    const localStore = cloneAuthProfileStore(params.store);
    if (runtimeExternalProfileIds.size === 0) {
        return stripRuntimeExternalProfileMetadata(localStore);
    }
    for (const profileId of runtimeExternalProfileIds) {
        delete localStore.profiles[profileId];
    }
    const keptProfileIds = new Set(Object.keys(localStore.profiles));
    pruneAuthProfileStoreReferences(localStore, keptProfileIds);
    const persistedStore = loadAuthProfileStoreWithoutExternalProfiles(params.agentDir, params.options);
    return stripRuntimeExternalProfileMetadata(mergeAuthProfileStores(persistedStore, localStore));
}
function buildRuntimeAuthProfileStoreForSave(params) {
    return buildLocalAuthProfileStoreForSave({
        ...params,
        options: {
            ...params.options,
            filterExternalAuthProfiles: false,
        },
    });
}
function convergeRuntimeAuthProfileStoreSnapshot(databasePath, agentDir, operation) {
    try {
        operation();
        return true;
    }
    catch (err) {
        // A refused owner must not interrupt convergence of healthy sibling snapshots.
        clearRuntimeAuthProfileStoreSnapshotAtDatabasePath(databasePath, agentDir);
        authProfilesLog.warn("auth profile snapshot convergence failed", { err });
        return false;
    }
}
function setRuntimeExternalProfileMetadata(params) {
    const profileIds = [...params.profileIds].toSorted();
    params.store.runtimeExternalProfileIds =
        profileIds.length > 0 || params.authoritative ? profileIds : undefined;
    params.store.runtimeExternalProfileIdsAuthoritative = params.authoritative ? true : undefined;
    setRuntimeExternalCliProfileIds(params.store, getRuntimeExternalCliProfileIds(params.store).filter((profileId) => params.profileIds.has(profileId)));
}
export function preserveResolvedSecretBackedCredentials(params) {
    const next = cloneAuthProfileStore(params.next);
    for (const [profileId, credential] of Object.entries(next.profiles)) {
        const existing = params.existing.profiles[profileId];
        if (credential.type === "api_key" &&
            existing?.type === "api_key" &&
            credential.key === undefined &&
            existing.key !== undefined &&
            isSecretRef(credential.keyRef) &&
            isDeepStrictEqual(credential.keyRef, existing.keyRef)) {
            next.profiles[profileId] = { ...credential, key: existing.key };
        }
        else if (credential.type === "token" &&
            existing?.type === "token" &&
            credential.token === undefined &&
            existing.token !== undefined &&
            isSecretRef(credential.tokenRef) &&
            isDeepStrictEqual(credential.tokenRef, existing.tokenRef)) {
            next.profiles[profileId] = { ...credential, token: existing.token };
        }
    }
    return next;
}
function materializeRuntimeAuthProfileStoreSnapshot(next, existing) {
    return mergeRuntimeExternalProfileReferences({
        next: preserveResolvedSecretBackedCredentials({ next, existing }),
        existing,
    });
}
function mergeRuntimeExternalProfileState(params) {
    const existingRuntimeProfileIds = new Set(params.existing.runtimeExternalProfileIds ?? []);
    if (existingRuntimeProfileIds.size === 0) {
        return params.next;
    }
    const merged = cloneAuthProfileStore(params.next);
    const mergedRuntimeProfileIds = new Set(merged.runtimeExternalProfileIds ?? []);
    const existingRuntimeExternalCliProfileIds = new Set(getRuntimeExternalCliProfileIds(params.existing));
    const mergedRuntimeExternalCliProfileIds = new Set(getRuntimeExternalCliProfileIds(merged));
    const activeRuntimeProfileIds = new Set();
    const nextRuntimeProfileIdsAuthoritative = params.next.runtimeExternalProfileIdsAuthoritative === true;
    for (const profileId of existingRuntimeProfileIds) {
        if (nextRuntimeProfileIdsAuthoritative && !mergedRuntimeProfileIds.has(profileId)) {
            continue;
        }
        const existingCredential = params.existing.profiles[profileId];
        if (!existingCredential) {
            continue;
        }
        const nextCredential = merged.profiles[profileId];
        if (nextCredential) {
            if (mergedRuntimeProfileIds.has(profileId) ||
                isDeepStrictEqual(nextCredential, existingCredential)) {
                mergedRuntimeProfileIds.add(profileId);
                activeRuntimeProfileIds.add(profileId);
                if (existingRuntimeExternalCliProfileIds.has(profileId)) {
                    mergedRuntimeExternalCliProfileIds.add(profileId);
                }
            }
            continue;
        }
        merged.profiles[profileId] = existingCredential;
        mergedRuntimeProfileIds.add(profileId);
        activeRuntimeProfileIds.add(profileId);
        if (existingRuntimeExternalCliProfileIds.has(profileId)) {
            mergedRuntimeExternalCliProfileIds.add(profileId);
        }
    }
    if (activeRuntimeProfileIds.size === 0) {
        return params.next;
    }
    for (const profileId of activeRuntimeProfileIds) {
        if (params.existing.usageStats?.[profileId]) {
            merged.usageStats = {
                ...merged.usageStats,
                [profileId]: params.existing.usageStats[profileId],
            };
        }
    }
    for (const [provider, profileIds] of Object.entries(params.existing.order ?? {})) {
        const externalProfileIds = profileIds.filter((profileId) => activeRuntimeProfileIds.has(profileId));
        if (externalProfileIds.length === 0 || merged.order?.[provider]) {
            continue;
        }
        merged.order = {
            ...merged.order,
            [provider]: externalProfileIds,
        };
    }
    for (const [provider, profileId] of Object.entries(params.existing.lastGood ?? {})) {
        if (!activeRuntimeProfileIds.has(profileId) || merged.lastGood?.[provider]) {
            continue;
        }
        merged.lastGood = {
            ...merged.lastGood,
            [provider]: profileId,
        };
    }
    setRuntimeExternalProfileMetadata({
        store: merged,
        profileIds: mergedRuntimeProfileIds,
        authoritative: params.existing.runtimeExternalProfileIdsAuthoritative === true,
    });
    setRuntimeExternalCliProfileIds(merged, mergedRuntimeExternalCliProfileIds);
    return merged;
}
/** Apply an auth store update inside the SQLite write lock; null only on lock contention. */
export async function updateAuthProfileStoreWithLock(params) {
    const agentDir = resolveRuntimeAuthProfileAgentDir(params.agentDir);
    let publishRuntimeSnapshots;
    let store;
    try {
        store = runAuthProfileWriteTransaction(agentDir, (database, owner) => {
            const loadedStore = loadAuthProfileStoreForAgent(agentDir, {
                database,
                readOnly: true,
                syncExternalCli: false,
            }, owner.env);
            const shouldSave = params.updater(loadedStore);
            if (shouldSave) {
                publishRuntimeSnapshots = saveAuthProfileStoreInTransaction(loadedStore, agentDir, params.saveOptions, database, owner);
            }
            return loadedStore;
        }, {
            sharedStoreWrite: params.sharedStoreWrite,
            stateDir: params.stateDir,
            env: params.stateDir ? undefined : getScopedAuthProfileEnv(),
        });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        authProfilesLog.warn(`auth profile store update failed: ${message}`, {
            agentDir,
            error: message,
        });
        if (!isSqliteLockError(error)) {
            throw error;
        }
        return null;
    }
    publishRuntimeSnapshotsAfterCommit(publishRuntimeSnapshots);
    return store;
}
/** Load the main auth profile store with runtime external profiles overlaid. */
export function loadAuthProfileStore() {
    if (isEnvOnlyAuthProfileRuntime()) {
        return createEmptyAuthProfileStore();
    }
    const agentDir = resolveRuntimeAuthProfileAgentDir();
    const store = loadPersistedAuthProfileStore(agentDir) ?? createEmptyAuthProfileStore();
    return overlayExternalAuthProfiles(applyScopedAuthReadThrough(markRuntimePersistedProfiles(store)), { agentDir });
}
function loadAuthProfileStoreForAgent(agentDir, options, env) {
    if (isEnvOnlyAuthProfileRuntime()) {
        return createEmptyAuthProfileStore();
    }
    const effectiveAgentDir = resolveRuntimeAuthProfileAgentDir(agentDir);
    const effectiveOptions = resolveRuntimeAuthProfileLoadOptions(options);
    assertAuthProfileMigrationReady(effectiveAgentDir, env);
    const store = !effectiveAgentDir && env && !effectiveOptions?.database
        ? loadPersistedSharedAuthProfileStore(env)
        : loadPersistedAuthProfileStore(effectiveAgentDir, resolvePersistedLoadOptions(effectiveOptions));
    if (!store &&
        (!effectiveAgentDir && env && !effectiveOptions?.database
            ? inspectPersistedSharedAuthProfileStoreRaw(env)
            : inspectPersistedAuthProfileStoreRaw(effectiveAgentDir, effectiveOptions?.database)).status !== "missing") {
        throw new AuthProfileStoreUnreadableError(effectiveOptions?.database?.path ??
            (effectiveAgentDir ? resolveAgentAuthPath(effectiveAgentDir) : resolveSharedAuthPath(env)));
    }
    const legacySources = listLegacyAuthProfileSources({
        agentDir: effectiveAgentDir,
        env,
    });
    const credentialSources = legacySources.filter((source) => source.kind !== "auth-state");
    // A populated canonical store owns credentials; retired files beside it are
    // unarchived bytes. An empty or absent store still requires migration.
    if (credentialSources.length > 0 && (!store || Object.keys(store.profiles).length === 0)) {
        const migrationError = new AuthProfileMigrationRequiredError({
            agentDir: effectiveAgentDir,
            env,
            sources: credentialSources,
        });
        if (store) {
            markAuthProfileMigrationRequired(effectiveAgentDir, migrationError, env);
        }
        throw migrationError;
    }
    warnLegacyAuthProfileSourcesIgnored({
        agentDir: effectiveAgentDir,
        env,
        sources: legacySources,
    });
    clearAuthProfileMigrationRequired(effectiveAgentDir, env);
    const synced = maybeSyncPersistedExternalCliAuthProfiles({
        store: store ?? createEmptyAuthProfileStore(),
        agentDir: effectiveAgentDir,
        options: effectiveOptions,
    });
    return applyScopedAuthReadThrough(markRuntimePersistedProfiles(synced.store));
}
/** Loads the effective runtime store for an agent, including inherited main profiles. */
export function loadAuthProfileStoreForRuntime(agentDir, options) {
    if (isEnvOnlyAuthProfileRuntime()) {
        return createEmptyAuthProfileStore();
    }
    const effectiveAgentDir = resolveRuntimeAuthProfileAgentDir(agentDir);
    const effectiveOptions = resolveRuntimeAuthProfileLoadOptions(options);
    const store = loadAuthProfileStoreForAgent(effectiveAgentDir, effectiveOptions);
    const authPath = effectiveAgentDir
        ? resolveAgentAuthPath(effectiveAgentDir)
        : resolveSharedAuthPath();
    const mainAuthPath = effectiveOptions?.inheritedAuthDir
        ? resolveAgentAuthPath(effectiveOptions.inheritedAuthDir)
        : resolveSharedAuthPath();
    const externalCli = resolveExternalCliOverlayOptions(effectiveOptions);
    if (!effectiveAgentDir || authPath === mainAuthPath) {
        return setRuntimeLocalProfileMetadata(overlayExternalAuthProfiles(store, {
            agentDir: effectiveAgentDir,
            ...externalCli,
        }), listRuntimeLocalProfileIds(store));
    }
    const mainStore = loadAuthProfileStoreForAgent(effectiveOptions?.inheritedAuthDir, effectiveOptions);
    const mergedStore = mergeAuthProfileStores(mainStore, store, {
        preserveBaseRuntimeExternalProfiles: true,
    });
    return setRuntimeLocalProfileMetadata(overlayExternalAuthProfiles(mergedStore, {
        agentDir: effectiveAgentDir,
        ...externalCli,
    }), listRuntimeLocalProfileIds(store, mainStore), runtimeStoreInheritsMainState(mergedStore, store));
}
/** Load auth profiles for secret resolution without keychain prompts or writes. */
export function loadAuthProfileStoreForSecretsRuntime(agentDir, options) {
    return loadAuthProfileStoreForRuntime(agentDir, {
        ...options,
        readOnly: true,
        allowKeychainPrompt: false,
    });
}
/** Load auth profiles with runtime external profiles removed from the result. */
export function loadAuthProfileStoreWithoutExternalProfiles(agentDir, loadOptions) {
    const effectiveAgentDir = resolveRuntimeAuthProfileAgentDir(agentDir);
    const effectiveLoadOptions = resolveRuntimeAuthProfileLoadOptions(loadOptions);
    const options = {
        readOnly: true,
        allowKeychainPrompt: effectiveLoadOptions?.allowKeychainPrompt ?? false,
        ...(effectiveLoadOptions?.inheritedAuthDir
            ? { inheritedAuthDir: effectiveLoadOptions.inheritedAuthDir }
            : {}),
    };
    const store = loadAuthProfileStoreForAgent(effectiveAgentDir, options);
    const authPath = effectiveAgentDir
        ? resolveAgentAuthPath(effectiveAgentDir)
        : resolveSharedAuthPath();
    const mainAuthPath = options.inheritedAuthDir
        ? resolveAgentAuthPath(options.inheritedAuthDir)
        : resolveSharedAuthPath();
    if (!effectiveAgentDir || authPath === mainAuthPath) {
        return setRuntimeLocalProfileMetadata(stripRuntimeExternalProfileMetadata(store), listRuntimeLocalProfileIds(store));
    }
    const mainStore = loadAuthProfileStoreForAgent(options.inheritedAuthDir, options);
    return mergeLocalAuthProfileStoreWithInheritedStore(store, mainStore);
}
/** Ensure an auth store is available, including runtime/external profile overlays. */
export function ensureAuthProfileStore(agentDir, options) {
    if (isEnvOnlyAuthProfileRuntime()) {
        return createEmptyAuthProfileStore();
    }
    const effectiveAgentDir = resolveRuntimeAuthProfileAgentDir(agentDir);
    const effectiveOptions = resolveRuntimeAuthProfileLoadOptions(options);
    const externalCli = resolveExternalCliOverlayOptions(effectiveOptions);
    const runtimeStore = resolveRuntimeAuthProfileStore(effectiveAgentDir, effectiveOptions);
    const store = overlayExternalAuthProfiles(ensureAuthProfileStoreWithoutExternalProfiles(effectiveAgentDir, effectiveOptions), {
        agentDir: effectiveAgentDir,
        ...externalCli,
    });
    if (!runtimeStore) {
        if (!getScopedSharedAuthStore() &&
            hasScopedExternalCliOverlay(externalCli) &&
            (store.runtimeExternalProfileIds?.length ?? 0) > 0) {
            setRuntimeAuthProfileStoreSnapshot(store, effectiveAgentDir);
        }
        return store;
    }
    if (hasScopedExternalCliOverlay(externalCli)) {
        // Scoped turn/control-plane resolution returns only the requested overlay, but the lifecycle
        // snapshot must retain unrelated external profiles. Publish the merged owner fact so prepared
        // model and chat metadata generations converge without reopening credential sources.
        const materialized = mergeRuntimeExternalProfileState({ next: store, existing: runtimeStore });
        if (!isDeepStrictEqual(materialized, runtimeStore)) {
            updateRuntimeAuthProfileStoreSnapshot(materialized, effectiveAgentDir);
        }
        return store;
    }
    return mergeRuntimeExternalProfileState({
        next: store,
        existing: runtimeStore,
    });
}
/** Ensure an auth store is available without external profile overlays. */
export function ensureAuthProfileStoreWithoutExternalProfiles(agentDir, options) {
    if (isEnvOnlyAuthProfileRuntime()) {
        return createEmptyAuthProfileStore();
    }
    const effectiveAgentDir = resolveRuntimeAuthProfileAgentDir(agentDir);
    const effectiveOptions = resolveRuntimeAuthProfileLoadOptions(options) ?? { ...options };
    const runtimeStore = resolveRuntimeAuthProfileStore(effectiveAgentDir, effectiveOptions);
    if (runtimeStore) {
        return buildAuthProfileStoreWithoutExternalProfiles({
            store: runtimeStore,
            agentDir: effectiveAgentDir,
            options: effectiveOptions,
        });
    }
    const store = loadAuthProfileStoreForAgent(effectiveAgentDir, effectiveOptions);
    const authPath = effectiveAgentDir
        ? resolveAgentAuthPath(effectiveAgentDir)
        : resolveSharedAuthPath();
    const mainAuthPath = effectiveOptions.inheritedAuthDir
        ? resolveAgentAuthPath(effectiveOptions.inheritedAuthDir)
        : resolveSharedAuthPath();
    if (!effectiveAgentDir || authPath === mainAuthPath) {
        return stripRuntimeExternalProfileMetadata(store);
    }
    const mainStore = loadAuthProfileStoreForAgent(effectiveOptions.inheritedAuthDir, effectiveOptions);
    return stripRuntimeExternalProfileMetadata(mergeAuthProfileStores(mainStore, store, {
        preserveBaseRuntimeExternalProfiles: true,
    }));
}
/** Whether an agent dir resolves to the shared main auth-profile owner. */
export function isSharedMainAuthProfileAgentDir(agentDir) {
    const effectiveAgentDir = resolveRuntimeAuthProfileAgentDir(agentDir);
    if (!effectiveAgentDir) {
        return true;
    }
    const mainAgentDir = resolveRuntimeAuthProfileAgentDir();
    const mainPath = mainAgentDir ? resolveAgentAuthPath(mainAgentDir) : resolveSharedAuthPath();
    return resolveAgentAuthPath(effectiveAgentDir) === mainPath;
}
/** Find a persisted credential in the scoped store, falling back to the main store. */
export function findPersistedAuthProfileCredential(params) {
    if (isEnvOnlyAuthProfileRuntime()) {
        return undefined;
    }
    const agentDir = resolveRuntimeAuthProfileAgentDir(params.agentDir);
    const requestedStore = loadPersistedAuthProfileStore(agentDir);
    const requestedProfile = requestedStore?.profiles[params.profileId];
    const scopedSharedStore = getScopedSharedAuthStore();
    if (scopedSharedStore) {
        return requestedProfile ?? scopedSharedStore.profiles[params.profileId];
    }
    if (requestedProfile || !agentDir) {
        return requestedProfile;
    }
    if (isSharedMainAuthProfileAgentDir(agentDir)) {
        return requestedProfile;
    }
    return loadPersistedAuthProfileStore(resolveRuntimeAuthProfileAgentDir())?.profiles[params.profileId];
}
/** Resolve which agent dir owns a persisted profile, accounting for inherited OAuth. */
export function resolvePersistedAuthProfileOwnerAgentDir(params) {
    if (isEnvOnlyAuthProfileRuntime()) {
        return undefined;
    }
    const agentDir = resolveRuntimeAuthProfileAgentDir(params.agentDir);
    if (!agentDir) {
        return undefined;
    }
    const requestedStore = loadPersistedAuthProfileStore(agentDir);
    if (isSharedMainAuthProfileAgentDir(agentDir)) {
        return undefined;
    }
    const mainAgentDir = resolveRuntimeAuthProfileAgentDir();
    const mainStore = loadPersistedAuthProfileStore(mainAgentDir);
    const requestedProfile = requestedStore?.profiles[params.profileId];
    if (requestedProfile) {
        return shouldUseMainOwnerForLocalOAuthCredential({
            local: requestedProfile,
            main: mainStore?.profiles[params.profileId],
        })
            ? undefined
            : agentDir;
    }
    return mainStore?.profiles[params.profileId] ? undefined : agentDir;
}
/** Load the store shape used when applying local-only auth updates. */
export function ensureAuthProfileStoreForLocalUpdate(agentDir) {
    if (isEnvOnlyAuthProfileRuntime()) {
        return createEmptyAuthProfileStore();
    }
    const effectiveAgentDir = resolveRuntimeAuthProfileAgentDir(agentDir);
    const options = { syncExternalCli: false };
    const store = loadAuthProfileStoreForAgent(effectiveAgentDir, options);
    const authPath = effectiveAgentDir
        ? resolveAgentAuthPath(effectiveAgentDir)
        : resolveSharedAuthPath();
    const mainAgentDir = resolveRuntimeAuthProfileAgentDir();
    const mainAuthPath = mainAgentDir ? resolveAgentAuthPath(mainAgentDir) : resolveSharedAuthPath();
    if (!effectiveAgentDir || authPath === mainAuthPath) {
        return store;
    }
    const mainStore = loadAuthProfileStoreForAgent(undefined, {
        readOnly: true,
        syncExternalCli: false,
    });
    return mergeAuthProfileStores(mainStore, store, {
        preserveBaseRuntimeExternalProfiles: true,
    });
}
export { hasAnyAuthProfileStoreSource, hasAuthProfileStoreSourceForProvider, hasLocalAuthProfileStoreSource, } from "./source-check.js";
/** Return the current runtime auth-profile snapshot for an agent dir. */
export function getRuntimeAuthProfileStoreSnapshot(agentDir) {
    return getRuntimeAuthProfileStoreSnapshotCore(agentDir);
}
/** Return the lifecycle-published effective auth store without persisted fallback reads. */
export function getPreparedRuntimeAuthProfileStoreSnapshot(agentDir, inheritedAuthDir) {
    return getPreparedRuntimeAuthProfileStoreSnapshotCore(agentDir, inheritedAuthDir);
}
export { getRuntimeAuthProfileStoreSnapshotRevision };
/** Clear one runtime auth-profile snapshot. */
export function clearRuntimeAuthProfileStoreSnapshot(agentDir) {
    return clearRuntimeAuthProfileStoreSnapshotCore(agentDir);
}
function saveAuthProfileStoreInTransaction(store, agentDir, options, database, owner, publishFromSuppliedStore = false) {
    // Shared-state rows are global: never scope their persistence or runtime snapshots to an
    // agent, or shared credentials are published and cached as agent-local state.
    const persistenceAgentDir = "agentId" in database ? agentDir : undefined;
    const savedAuthPath = owner.databasePath;
    const mainAuthPath = owner.sharedDatabasePath;
    const savesMainStore = savedAuthPath === mainAuthPath;
    const loadedPersistedStores = loadPersistedAuthProfileStores(persistenceAgentDir, database, owner);
    const persistedStores = {
        ...loadedPersistedStores,
        localStore: loadedPersistedStores.localStore ?? {
            version: AUTH_STORE_VERSION,
            profiles: {},
            ...loadPersistedAuthProfileState(persistenceAgentDir, database),
        },
    };
    const localStore = buildLocalAuthProfileStoreForSave({
        owner,
        store,
        agentDir: persistenceAgentDir,
        options,
        persistedStores,
    });
    const existingRaw = readPersistedAuthProfileStoreRaw(persistenceAgentDir, database);
    const payload = preserveLegacyOAuthRefsOnSave({
        payload: buildPersistedAuthProfileSecretsStore(localStore),
        existingRaw,
    });
    const existingProfiles = isRecord(existingRaw) && isRecord(existingRaw.profiles) ? existingRaw.profiles : {};
    const changedProfileIds = [
        ...new Set([...Object.keys(existingProfiles), ...Object.keys(payload.profiles)]),
    ].filter((profileId) => !isDeepStrictEqual(existingProfiles[profileId], payload.profiles[profileId]));
    const profileSetChanged = changedProfileIds.some((profileId) => Object.hasOwn(existingProfiles, profileId) !== Object.hasOwn(payload.profiles, profileId));
    const credentialsChanged = !isDeepStrictEqual(existingRaw, payload);
    const statePayload = buildPersistedAuthProfileState(localStore);
    const stateChanged = !isDeepStrictEqual(readPersistedAuthProfileStateRaw(persistenceAgentDir, database), statePayload);
    const suppliedRuntimeStore = publishFromSuppliedStore
        ? markRuntimePersistedProfiles(buildRuntimeAuthProfileStoreForSave({
            owner,
            store,
            agentDir: persistenceAgentDir,
            options,
            persistedStores,
        }), localStore)
        : undefined;
    if (credentialsChanged) {
        writePersistedAuthProfileStoreRaw(payload, persistenceAgentDir, database);
    }
    if (stateChanged) {
        writePersistedAuthProfileStateRaw(statePayload, persistenceAgentDir, database);
    }
    const committedSharedStore = savesMainStore
        ? setRuntimeLocalProfileMetadata(markRuntimePersistedProfiles(localStore), listRuntimeLocalProfileIds(localStore))
        : undefined;
    const publishRuntimeSnapshots = () => {
        // Main-store publication invalidates derived stores. Capture the latest
        // overlays at the publication edge so post-commit refreshes are retained.
        const derivedSnapshots = savesMainStore
            ? listRuntimeAuthProfileStoreSnapshotsForSharedOwner(owner)
            : [];
        if (credentialsChanged || stateChanged) {
            noteRuntimeAuthProfileStorePersistedMutation(persistenceAgentDir, {
                credentialsChanged,
                profileSetChanged,
                stateChanged,
                profileIds: changedProfileIds,
            }, owner);
        }
        try {
            assertAuthProfileMigrationStateAtDatabasePath(savedAuthPath);
        }
        catch (error) {
            // A refused materialization does not undo committed mutation facts. State-only
            // writes need explicit eviction too; credential mutation already invalidates them.
            for (const derived of derivedSnapshots) {
                clearRuntimeAuthProfileStoreSnapshotAtDatabasePath(derived.databasePath, derived.agentDir);
            }
            throw error;
        }
        if (suppliedRuntimeStore) {
            const existing = getOwnedRuntimeAuthProfileStoreSnapshotAtDatabasePath(savedAuthPath);
            if (existing) {
                const materialized = runtimeAuthProfileSnapshotSharesOwner(existing.owner, owner)
                    ? materializeRuntimeAuthProfileStoreSnapshot(suppliedRuntimeStore, existing.store)
                    : suppliedRuntimeStore;
                setRuntimeAuthProfileStoreSnapshotAtDatabasePath(materialized, savedAuthPath, persistenceAgentDir, owner);
            }
            if (!credentialsChanged && !stateChanged) {
                return true;
            }
        }
        else if (savesMainStore) {
            const existing = getOwnedRuntimeAuthProfileStoreSnapshotAtDatabasePath(savedAuthPath);
            if (existing) {
                setRuntimeAuthProfileStoreSnapshotAtDatabasePath(runtimeAuthProfileSnapshotSharesOwner(existing.owner, owner)
                    ? materializeRuntimeAuthProfileStoreSnapshot(committedSharedStore, existing.store)
                    : committedSharedStore, savedAuthPath, persistenceAgentDir, owner);
            }
        }
        else {
            refreshRuntimeAuthProfileStoreSnapshot(persistenceAgentDir, owner);
        }
        let converged = true;
        for (const derived of derivedSnapshots) {
            converged =
                convergeRuntimeAuthProfileStoreSnapshot(derived.databasePath, derived.agentDir, () => rebuildRuntimeAuthProfileStoreSnapshot(derived.agentDir, derived, { ...owner, databasePath: derived.databasePath }, undefined, committedSharedStore, derived.store.runtimeLocalProfileIds)) && converged;
        }
        return converged;
    };
    return {
        ...(persistenceAgentDir ? { agentDir: persistenceAgentDir } : {}),
        databasePath: savedAuthPath,
        publish: publishRuntimeSnapshots,
    };
}
/** Save the auth profile store plus sidecar state, preserving runtime overlay metadata. */
export function saveAuthProfileStore(store, agentDir, options, database) {
    const effectiveAgentDir = resolveRuntimeAuthProfileAgentDir(agentDir);
    if (database) {
        // Retain a prepared transaction owner, or use a shared connection's canonical identity.
        saveAuthProfileStoreWithPreparedOwner(store, effectiveAgentDir, options, database, resolveAuthProfileStoreOwner(database, getScopedAuthProfileEnv()));
        return;
    }
    let publishRuntimeSnapshots;
    runAuthProfileWriteTransaction(effectiveAgentDir, (transactionDatabase, owner) => {
        publishRuntimeSnapshots = saveAuthProfileStoreInTransaction(store, effectiveAgentDir, options, transactionDatabase, owner);
    }, { sharedStoreWrite: options?.sharedStoreWrite, env: getScopedAuthProfileEnv() });
    publishRuntimeSnapshotsAfterCommit(publishRuntimeSnapshots);
}
/** Core transaction callers carry the owner already selected before opening SQLite. */
export function saveAuthProfileStoreWithPreparedOwner(store, agentDir, options, database, owner) {
    const publish = saveAuthProfileStoreInTransaction(store, agentDir, options, database, owner, true);
    const publishAfterCommit = () => {
        publishRuntimeSnapshotsAfterCommit(publish);
    };
    if (!deferAuthProfilePostCommitPublication(database, publishAfterCommit)) {
        publishAfterCommit();
    }
}
function assertAuthProfilePersistenceOwner(owner, agentDir, stateDir) {
    if (stateDir &&
        path.resolve(resolveStateDir({ ...owner.env, OPENCLAW_STATE_DIR: stateDir })) !==
            path.resolve(resolveStateDir(owner.env))) {
        throw new Error("explicit auth state directory does not match the captured owner");
    }
    const requestedPath = agentDir ? resolveAgentAuthPath(agentDir) : owner.sharedDatabasePath;
    if (requestedPath !== owner.databasePath) {
        throw new Error("auth profile persistence snapshot belongs to another owner");
    }
}
function captureRuntimeAuthProfileStorePersistenceSnapshot(owner) {
    const capturedAuthPath = owner.databasePath;
    const mainAuthPath = owner.sharedDatabasePath;
    return {
        runtimeCaptured: true,
        runtimeRevision: getRuntimeAuthProfileStoreSnapshotRevisionAtDatabasePath(capturedAuthPath),
        runtimeEntry: getOwnedRuntimeAuthProfileStoreSnapshotAtDatabasePath(capturedAuthPath),
        derivedRuntimeStores: capturedAuthPath === mainAuthPath
            ? listRuntimeAuthProfileStoreSnapshotsForSharedOwner(owner).map((entry) => Object.assign(entry, {
                runtimeRevision: getRuntimeAuthProfileStoreSnapshotRevisionAtDatabasePath(entry.databasePath),
            }))
            : [],
    };
}
function recordRuntimeAuthProfileStoreOwnership(owned, runtime) {
    // The raw rows are the compare-and-swap token captured under the SQLite
    // transaction. Never replace them with a later persistence read.
    owned.runtimeCaptured = runtime.runtimeCaptured;
    if (runtime.runtimeRevision !== undefined) {
        owned.runtimeRevision = runtime.runtimeRevision;
    }
    if (runtime.runtimeEntry !== undefined) {
        owned.runtimeEntry = runtime.runtimeEntry;
    }
    if (runtime.derivedRuntimeStores !== undefined) {
        owned.derivedRuntimeStores = runtime.derivedRuntimeStores;
    }
}
function recordRuntimeAuthProfileStorePublicationEdge(owned, runtime) {
    if (runtime.runtimeRevision !== undefined) {
        owned.runtimeRevisionBeforePublication = runtime.runtimeRevision;
    }
    if (runtime.derivedRuntimeStores !== undefined) {
        owned.derivedRuntimeRevisionsBeforePublication = runtime.derivedRuntimeStores.flatMap((entry) => typeof entry.runtimeRevision === "number"
            ? [
                {
                    databasePath: entry.databasePath,
                    agentDir: entry.agentDir,
                    runtimeRevision: entry.runtimeRevision,
                },
            ]
            : []);
    }
}
function replaceRuntimeAuthProfileStoreSnapshot(entry, agentDir, owner) {
    if (entry) {
        assertAuthProfileMigrationStateAtDatabasePath(entry.databasePath);
        if (entry.owner.kind === "resolved") {
            assertAuthProfileMigrationStateAtDatabasePath(entry.owner.sharedDatabasePath);
        }
        restoreOwnedRuntimeAuthProfileStoreSnapshot(entry, agentDir);
        return;
    }
    clearRuntimeAuthProfileStoreSnapshotAtDatabasePath(owner.databasePath, agentDir);
}
function refreshRuntimeAuthProfileStoreSnapshot(agentDir, owner) {
    const existing = getOwnedRuntimeAuthProfileStoreSnapshotAtDatabasePath(owner.databasePath);
    if (!existing) {
        return;
    }
    rebuildRuntimeAuthProfileStoreSnapshot(agentDir, existing, owner);
}
function rebuildRuntimeAuthProfileStoreSnapshot(agentDir, existing, owner, predecessor, inheritedStore, capturedLocalProfileIds) {
    const isShared = owner.databasePath === owner.sharedDatabasePath;
    const candidates = "env" in owner
        ? captureRuntimeAuthProfileLegacyCandidates(isShared ? undefined : agentDir, owner.env)
        : runtimeAuthProfileSnapshotSharesOwner(existing.owner, owner)
            ? existing.legacyCandidates
            : undefined;
    let refreshed;
    try {
        // Publication reads the complete canonical owner, never a bounded run's
        // portable-only view or a shared base selected from the current environment.
        refreshed = loadRuntimeAuthProfileOwnerSnapshot(owner, { candidates, inheritedStore });
    }
    catch (err) {
        if (!inheritedStore || err instanceof AuthProfileMigrationRequiredError) {
            throw err;
        }
        // Preserve only proven local rows when the committed shared store cannot be reread.
        const localProfileIds = new Set(capturedLocalProfileIds);
        const localStore = cloneAuthProfileStore(existing.store);
        localStore.profiles = Object.fromEntries(Object.entries(localStore.profiles).filter(([profileId]) => localProfileIds.has(profileId)));
        pruneAuthProfileStoreReferences(localStore, localProfileIds);
        refreshed = mergeLocalAuthProfileStoreWithInheritedStore(localStore, inheritedStore);
        authProfilesLog.warn("derived auth profile snapshot refresh failed; preserving captured local profiles", { err });
    }
    if (!runtimeAuthProfileSnapshotSharesOwner(existing.owner, owner)) {
        // Resolved secrets and external profiles belong to their producer, not just a matching ref.
        setRuntimeAuthProfileStoreSnapshotAtDatabasePath(refreshed, owner.databasePath, agentDir, owner, candidates);
        return;
    }
    const currentMaterialized = preserveResolvedSecretBackedCredentials({
        next: refreshed,
        existing: existing.store,
    });
    const materialized = predecessor
        ? preserveResolvedSecretBackedCredentials({
            next: currentMaterialized,
            existing: predecessor,
        })
        : currentMaterialized;
    const rebuilt = mergeRuntimeExternalProfileReferences({
        next: materialized,
        existing: existing.store,
    });
    setRuntimeAuthProfileStoreSnapshotAtDatabasePath(rebuilt, owner.databasePath, agentDir, owner, candidates);
}
/** Capture both persisted auth rows under one database lock. */
export function captureAuthProfileStorePersistenceSnapshot(agentDir, options = {}) {
    const effectiveAgentDir = resolveRuntimeAuthProfileAgentDir(agentDir);
    return runAuthProfileWriteTransaction(effectiveAgentDir, (database, owner) => {
        return {
            owner,
            credentialsRaw: readPersistedAuthProfileStoreRaw(effectiveAgentDir, database),
            stateRaw: readPersistedAuthProfileStateRaw(effectiveAgentDir, database),
            ...captureRuntimeAuthProfileStorePersistenceSnapshot(owner),
        };
    }, { ...options, env: options.env ?? (options.stateDir ? undefined : getScopedAuthProfileEnv()) });
}
/**
 * Commit only while both persisted auth rows still match the captured baseline.
 * The caller claims `owned` before publishing because publication is fallible.
 */
export function saveAuthProfileStoreIfPersistenceSnapshotMatches(params) {
    const agentDir = resolveRuntimeAuthProfileAgentDir(params.agentDir);
    assertAuthProfilePersistenceOwner(params.snapshot.owner, agentDir, params.stateDir);
    let publishRuntimeSnapshots;
    const owned = runAuthProfileWriteTransaction(agentDir, (database, owner) => {
        if (params.snapshot.owner.databasePath !== database.path) {
            throw new Error("auth profile persistence snapshot belongs to another database");
        }
        const currentCredentials = readPersistedAuthProfileStoreRaw(agentDir, database);
        const currentState = readPersistedAuthProfileStateRaw(agentDir, database);
        if (!isDeepStrictEqual(currentCredentials, params.snapshot.credentialsRaw) ||
            !isDeepStrictEqual(currentState, params.snapshot.stateRaw)) {
            throw new Error("auth profile store changed after secrets apply captured it");
        }
        const runtimeAtSaveEdge = captureRuntimeAuthProfileStorePersistenceSnapshot(owner);
        const derivedRuntimeRevisionsAtSaveEdge = runtimeAtSaveEdge.derivedRuntimeStores?.flatMap((entry) => typeof entry.runtimeRevision === "number"
            ? [
                {
                    databasePath: entry.databasePath,
                    agentDir: entry.agentDir,
                    runtimeRevision: entry.runtimeRevision,
                },
            ]
            : []);
        publishRuntimeSnapshots = saveAuthProfileStoreInTransaction(params.store, agentDir, params.options, database, owner);
        return {
            owner,
            credentialsRaw: readPersistedAuthProfileStoreRaw(agentDir, database),
            stateRaw: readPersistedAuthProfileStateRaw(agentDir, database),
            runtimeCaptured: false,
            runtimeRevisionAtSaveEdge: runtimeAtSaveEdge.runtimeRevision,
            derivedRuntimeRevisionsAtSaveEdge,
        };
    }, { env: params.snapshot.owner.env });
    return {
        owned,
        publishRuntimeSnapshots: () => {
            if (!publishRuntimeSnapshots) {
                return true;
            }
            const publication = publishRuntimeSnapshots;
            return publishRuntimeSnapshotsAfterCommit({
                ...publication,
                publish: () => {
                    const owner = owned.owner;
                    recordRuntimeAuthProfileStorePublicationEdge(owned, captureRuntimeAuthProfileStorePersistenceSnapshot(owner));
                    const converged = publication.publish();
                    recordRuntimeAuthProfileStoreOwnership(owned, captureRuntimeAuthProfileStorePersistenceSnapshot(owner));
                    return converged;
                },
            });
        },
    };
}
function reconcileRuntimeAuthProfileStorePersistenceSnapshot(params) {
    if (!params.snapshot.runtimeCaptured || !params.owned.runtimeCaptured) {
        return true;
    }
    const rowsFullyOwned = params.credentialsOwned && params.stateOwned;
    const rowsRestored = params.credentialsRestored || params.stateRestored;
    const reconcileOne = (databasePath, agentDir, snapshotEntry, snapshotRuntimeRevision, runtimeRevisionAtSaveEdge, runtimeRevisionBeforePublication, ownedEntry, ownedRuntimeRevision, currentEntry, currentRuntimeRevision) => convergeRuntimeAuthProfileStoreSnapshot(databasePath, agentDir, () => {
        const runtimeGenerationOwned = typeof snapshotRuntimeRevision === "number" &&
            typeof runtimeRevisionAtSaveEdge === "number" &&
            typeof runtimeRevisionBeforePublication === "number" &&
            typeof ownedRuntimeRevision === "number" &&
            snapshotRuntimeRevision === runtimeRevisionAtSaveEdge &&
            runtimeRevisionAtSaveEdge === runtimeRevisionBeforePublication &&
            currentRuntimeRevision === ownedRuntimeRevision;
        if (rowsFullyOwned &&
            runtimeGenerationOwned &&
            isDeepStrictEqual(currentEntry?.store, ownedEntry?.store) &&
            isDeepStrictEqual(currentEntry?.owner, ownedEntry?.owner)) {
            replaceRuntimeAuthProfileStoreSnapshot(snapshotEntry, agentDir, {
                ...params.owner,
                databasePath,
            });
        }
        else if (rowsRestored && currentEntry) {
            // Current overlays win, while the predecessor can still supply materialized
            // values. A newer runtime owner is independent of the transaction being undone.
            const runtimeOwner = currentEntry.owner.kind === "resolved"
                ? currentEntry.owner
                : runtimeAuthProfileSnapshotSharesOwner(currentEntry.owner, params.owner)
                    ? params.owner
                    : undefined;
            if (!runtimeOwner) {
                return;
            }
            const owner = {
                databasePath,
                sharedDatabasePath: runtimeOwner.sharedDatabasePath,
                location: runtimeOwner.location,
            };
            rebuildRuntimeAuthProfileStoreSnapshot(agentDir, currentEntry, owner, snapshotEntry && runtimeAuthProfileSnapshotSharesOwner(snapshotEntry.owner, runtimeOwner)
                ? snapshotEntry.store
                : undefined);
        }
    });
    const restoredAuthPath = params.owner.databasePath;
    const mainAuthPath = params.owner.sharedDatabasePath;
    const currentRuntimeStores = new Map(params.currentRuntimeStores.map((entry) => [entry.databasePath, entry]));
    let converged = reconcileOne(restoredAuthPath, params.agentDir, params.snapshot.runtimeEntry, params.snapshot.runtimeRevision, params.owned.runtimeRevisionAtSaveEdge, params.owned.runtimeRevisionBeforePublication, params.owned.runtimeEntry, params.owned.runtimeRevision, currentRuntimeStores.get(restoredAuthPath), params.currentRuntimeRevision);
    if (restoredAuthPath !== mainAuthPath) {
        return converged;
    }
    const snapshotDerived = new Map((params.snapshot.derivedRuntimeStores ?? []).map((entry) => [entry.databasePath, entry]));
    const ownedDerived = new Map((params.owned.derivedRuntimeStores ?? []).map((entry) => [entry.databasePath, entry]));
    const saveEdgeDerivedRevisions = new Map((params.owned.derivedRuntimeRevisionsAtSaveEdge ?? []).map((entry) => [
        entry.databasePath,
        entry.runtimeRevision,
    ]));
    const publicationEdgeDerivedRevisions = new Map((params.owned.derivedRuntimeRevisionsBeforePublication ?? []).map((entry) => [
        entry.databasePath,
        entry.runtimeRevision,
    ]));
    for (const [pathname, currentEntry] of currentRuntimeStores) {
        if (pathname === mainAuthPath) {
            continue;
        }
        const snapshotEntry = snapshotDerived.get(pathname);
        const ownedEntry = ownedDerived.get(pathname);
        converged =
            reconcileOne(pathname, currentEntry.agentDir, snapshotEntry, snapshotEntry?.runtimeRevision, saveEdgeDerivedRevisions.get(pathname), publicationEdgeDerivedRevisions.get(pathname), ownedEntry, ownedEntry?.runtimeRevision, currentEntry, currentEntry.runtimeRevision) && converged;
    }
    return converged;
}
/** Restore each persisted row and runtime snapshot only while apply still owns it. */
export function restoreAuthProfileStorePersistenceSnapshot(snapshot, owned, agentDir, options = {}) {
    assertAuthProfilePersistenceOwner(owned.owner, agentDir, options.stateDir);
    if (snapshot.owner.databasePath !== owned.owner.databasePath ||
        snapshot.owner.sharedDatabasePath !== owned.owner.sharedDatabasePath) {
        throw new Error("auth profile rollback snapshots belong to different owners");
    }
    let credentialsOwned = false;
    let stateOwned = false;
    let credentialsRestored = false;
    let stateRestored = false;
    let publishRuntimeSnapshots;
    runAuthProfileWriteTransaction(agentDir, (database, owner) => {
        if (owned.owner.databasePath !== database.path) {
            throw new Error("auth profile rollback belongs to another database");
        }
        const existingRaw = readPersistedAuthProfileStoreRaw(agentDir, database);
        const existingState = readPersistedAuthProfileStateRaw(agentDir, database);
        credentialsOwned = isDeepStrictEqual(existingRaw, owned.credentialsRaw);
        stateOwned = isDeepStrictEqual(existingState, owned.stateRaw);
        const beforeProfiles = isRecord(existingRaw) && isRecord(existingRaw.profiles) ? existingRaw.profiles : {};
        const restoredProfiles = isRecord(snapshot.credentialsRaw) && isRecord(snapshot.credentialsRaw.profiles)
            ? snapshot.credentialsRaw.profiles
            : {};
        const changedProfileIds = [
            ...new Set([...Object.keys(beforeProfiles), ...Object.keys(restoredProfiles)]),
        ].filter((profileId) => !isDeepStrictEqual(beforeProfiles[profileId], restoredProfiles[profileId]));
        const profileSetChanged = changedProfileIds.some((profileId) => Object.hasOwn(beforeProfiles, profileId) !== Object.hasOwn(restoredProfiles, profileId));
        credentialsRestored =
            credentialsOwned && !isDeepStrictEqual(existingRaw, snapshot.credentialsRaw);
        stateRestored = stateOwned && !isDeepStrictEqual(existingState, snapshot.stateRaw);
        if (credentialsRestored) {
            if (snapshot.credentialsRaw === null) {
                deletePersistedAuthProfileStoreRaw(agentDir, database);
            }
            else {
                writePersistedAuthProfileStoreRaw(snapshot.credentialsRaw, agentDir, database);
            }
        }
        if (stateRestored) {
            writePersistedAuthProfileStateRaw(snapshot.stateRaw, agentDir, database);
        }
        publishRuntimeSnapshots = {
            ...(agentDir ? { agentDir } : {}),
            databasePath: owner.databasePath,
            publish: () => {
                // Main credential mutation lineage invalidates derived snapshots. Capture
                // them first so exact-owned entries can restore and newer entries rebuild.
                const currentRuntimeStores = [
                    ...listOwnedRuntimeAuthProfileStoreSnapshots().filter((entry) => entry.databasePath === owner.databasePath),
                    ...(owner.databasePath === owner.sharedDatabasePath
                        ? listRuntimeAuthProfileStoreSnapshotsForSharedOwner(owner)
                        : []),
                ].map((entry) => Object.assign(entry, {
                    runtimeRevision: getRuntimeAuthProfileStoreSnapshotRevisionAtDatabasePath(entry.databasePath),
                }));
                const currentRuntimePath = owner.databasePath;
                const currentRuntimeRevision = getRuntimeAuthProfileStoreSnapshotRevisionAtDatabasePath(currentRuntimePath);
                if (credentialsRestored || stateRestored) {
                    noteRuntimeAuthProfileStorePersistedMutation(agentDir, {
                        credentialsChanged: credentialsRestored,
                        profileSetChanged: credentialsRestored && profileSetChanged,
                        stateChanged: stateRestored,
                        profileIds: credentialsRestored ? changedProfileIds : [],
                    }, owner);
                }
                return reconcileRuntimeAuthProfileStorePersistenceSnapshot({
                    owner,
                    snapshot,
                    owned,
                    agentDir,
                    credentialsOwned,
                    stateOwned,
                    credentialsRestored,
                    stateRestored,
                    currentRuntimeStores,
                    currentRuntimeRevision,
                });
            },
        };
    }, { env: owned.owner.env });
    publishRuntimeSnapshotsAfterCommit(publishRuntimeSnapshots);
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
