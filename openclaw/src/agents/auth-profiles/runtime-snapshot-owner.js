/** Canonical owner identity and nonpublishing auth snapshot composition. */
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { resolveOpenClawStateSqlitePath } from "../../state/openclaw-state-db.paths.js";
import { cloneAuthProfileStore } from "./clone.js";
import { AUTH_STORE_VERSION } from "./constants.js";
import { assertAuthProfileMigrationCandidates, assertAuthProfileMigrationStateAtDatabasePath, } from "./legacy-source-diagnostic.js";
import { resolveLegacyAuthProfileSourceCandidates, } from "./legacy-source-files.js";
import { shouldUseMainOwnerForLocalOAuthCredential } from "./ownership.js";
import { resolveSharedAuthStoreOwnership, resolveSharedAuthStorePath, } from "./path-resolve.js";
import { loadPersistedAuthProfileStoreAtDatabasePath, mergeAuthProfileStores, } from "./persisted.js";
import { setRuntimeExternalCliProfileIds } from "./runtime-external-profile-references.js";
import { resolveAuthProfileDatabasePath } from "./sqlite.js";
export function createEmptyAuthProfileStore() {
    return { version: AUTH_STORE_VERSION, profiles: {} };
}
export function stripRuntimeExternalProfileMetadata(store) {
    const stripped = { ...store };
    delete stripped.runtimeExternalProfileIds;
    delete stripped.runtimeExternalProfileIdsAuthoritative;
    setRuntimeExternalCliProfileIds(stripped, []);
    return stripped;
}
export function markRuntimePersistedProfiles(store, persistedStore = store) {
    const profileIds = Object.entries(persistedStore.profiles)
        .flatMap(([profileId, credential]) => isDeepStrictEqual(store.profiles[profileId], credential) ? [profileId] : [])
        .toSorted();
    return {
        ...store,
        runtimePersistedProfileIds: profileIds.length > 0 ? profileIds : undefined,
    };
}
export function setRuntimeLocalProfileMetadata(store, localProfileIds, runtimeInheritsMainState = false) {
    return {
        ...store,
        runtimeLocalProfileIds: [...new Set(localProfileIds)].toSorted(),
        ...(runtimeInheritsMainState ? { runtimeInheritsMainState: true } : {}),
    };
}
export function runtimeStoreInheritsMainState(store, localStore) {
    const state = ({ order, lastGood, usageStats }) => ({
        order,
        lastGood,
        usageStats,
    });
    return !isDeepStrictEqual(state(store), state(localStore));
}
export function listRuntimeLocalProfileIds(store, mainStore) {
    if (store.runtimeLocalProfileIds) {
        return store.runtimeLocalProfileIds;
    }
    return Object.entries(store.profiles).flatMap(([profileId, credential]) => mainStore &&
        shouldUseMainOwnerForLocalOAuthCredential({
            local: credential,
            main: mainStore.profiles[profileId],
        })
        ? []
        : [profileId]);
}
export function mergeLocalAuthProfileStoreWithInheritedStore(localStore, inheritedStore) {
    // Preserve local ownership so later publication never retains another owner's inherited rows.
    const merged = mergeAuthProfileStores(inheritedStore, localStore, {
        preserveBaseRuntimeExternalProfiles: true,
    });
    return setRuntimeLocalProfileMetadata(stripRuntimeExternalProfileMetadata(merged), listRuntimeLocalProfileIds(localStore, inheritedStore), runtimeStoreInheritsMainState(merged, localStore));
}
/** Compose the selected durable owner without publishing or discovering an ambient environment. */
export function loadRuntimeAuthProfileOwnerSnapshot(owner, options = {}) {
    // Only lifecycle clear owns a recorded migration refusal; a committed write cannot bypass it.
    assertAuthProfileMigrationStateAtDatabasePath(owner.databasePath);
    assertAuthProfileMigrationStateAtDatabasePath(owner.sharedDatabasePath);
    const isShared = owner.databasePath === owner.sharedDatabasePath;
    const sharedKind = owner.location === "state-db" ? "shared-state" : "agent";
    const sharedStore = isShared
        ? undefined
        : (options.inheritedStore ??
            markRuntimePersistedProfiles(loadPersistedAuthProfileStoreAtDatabasePath(owner.sharedDatabasePath, sharedKind) ??
                createEmptyAuthProfileStore()));
    if (options.candidates && sharedStore) {
        // Check committed shared facts before a fallible local read can enter publication recovery.
        assertAuthProfileMigrationCandidates({
            databasePath: owner.sharedDatabasePath,
            candidates: options.candidates.shared,
            hasCredentials: () => Object.keys(sharedStore.profiles).length > 0,
        });
    }
    const localStore = markRuntimePersistedProfiles(loadPersistedAuthProfileStoreAtDatabasePath(owner.databasePath, isShared ? sharedKind : "agent") ?? createEmptyAuthProfileStore());
    if (options.candidates) {
        assertAuthProfileMigrationCandidates({
            databasePath: owner.databasePath,
            candidates: isShared ? options.candidates.shared : options.candidates.local,
            hasCredentials: () => Object.keys(localStore.profiles).length > 0,
        });
    }
    return sharedStore
        ? mergeLocalAuthProfileStoreWithInheritedStore(localStore, sharedStore)
        : setRuntimeLocalProfileMetadata(localStore, listRuntimeLocalProfileIds(localStore));
}
/** Diagnostic source facts never participate in canonical ownership decisions. */
export function captureRuntimeAuthProfileLegacyCandidates(agentDir, env = process.env) {
    return {
        local: resolveLegacyAuthProfileSourceCandidates({ agentDir, env }),
        shared: resolveLegacyAuthProfileSourceCandidates({ env }),
    };
}
export function cloneRuntimeAuthProfileLegacyCandidates(candidates) {
    return (candidates && {
        local: candidates.local.map((source) => ({ ...source })),
        shared: candidates.shared.map((source) => ({ ...source })),
    });
}
export function prepareRuntimeAuthProfileStoreSnapshots(entries, env = process.env) {
    if (entries.length === 0) {
        return [];
    }
    const owner = captureRuntimeAuthSharedOwner(env);
    return entries.map((entry) => {
        const databasePath = entry.databasePath ??
            (entry.agentDir ? resolveAuthProfileDatabasePath(entry.agentDir) : owner.sharedDatabasePath);
        return {
            databasePath,
            agentDir: path.dirname(databasePath),
            store: cloneAuthProfileStore(entry.store),
            owner: cloneRuntimeAuthSharedOwner(owner),
            legacyCandidates: captureRuntimeAuthProfileLegacyCandidates(databasePath === owner.sharedDatabasePath
                ? undefined
                : (entry.agentDir ?? path.dirname(databasePath)), env),
        };
    });
}
export function cloneRuntimeAuthSharedOwner(owner) {
    return owner.kind === "unresolved" ? { ...owner, scope: { ...owner.scope } } : { ...owner };
}
export function captureRuntimeAuthSharedOwner(env = process.env) {
    return {
        kind: "resolved",
        sharedDatabasePath: resolveSharedAuthStorePath(env),
        location: resolveSharedAuthStoreOwnership(env).location,
    };
}
export function runtimeAuthProfileSnapshotSharesOwner(snapshot, owner) {
    if (snapshot.kind === "resolved") {
        return snapshot.sharedDatabasePath === owner.sharedDatabasePath;
    }
    // Resolve forward from captured cold facts and the known producer's storage
    // location; never open the cold scope or infer ownership from directory ancestry.
    const candidate = owner.location === "state-db"
        ? resolveOpenClawStateSqlitePath({ OPENCLAW_STATE_DIR: snapshot.scope.stateDir })
        : path.join(snapshot.scope.sharedMainDir, "openclaw-agent.sqlite");
    return candidate === owner.sharedDatabasePath;
}
export function runtimeAuthSharedOwnerRebound(previous, next) {
    return next.kind === "resolved"
        ? !runtimeAuthProfileSnapshotSharesOwner(previous, next)
        : !isDeepStrictEqual(previous, next);
}
export function runtimeAuthCredentialState(entries) {
    return Array.from(entries)
        .filter(([, store]) => Object.keys(store.profiles).length > 0)
        .map(([key, store]) => [key, store.profiles])
        .toSorted(([left], [right]) => left.localeCompare(right));
}
export function runtimeAuthOwnerState(store) {
    if (!store) {
        return undefined;
    }
    return {
        order: store.order,
        profiles: store.profiles,
        runtimePersistedProfileIds: store.runtimePersistedProfileIds,
        runtimeExternalProfileIds: store.runtimeExternalProfileIds,
        runtimeExternalProfileIdsAuthoritative: store.runtimeExternalProfileIdsAuthoritative,
        runtimeExternalCliProfileIds: store.runtimeExternalCliProfileIds,
        runtimeLocalProfileIds: store.runtimeLocalProfileIds,
        runtimeInheritsMainState: store.runtimeInheritsMainState,
    };
}
