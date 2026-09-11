/**
 * Auth-profile source probes for runtime and persisted stores.
 * These checks intentionally avoid loading secret-bearing credential payloads.
 */
import { evaluateStoredCredentialEligibility } from "./credential-state.js";
import { hasLegacyAuthProfileCredentialSource } from "./legacy-source-diagnostic.js";
import { resolveSharedAuthStorePath } from "./path-resolve.js";
import { coercePersistedAuthProfileStore } from "./persisted.js";
import { getRuntimeAuthProfileStoreSnapshotCore, hasAnyRuntimeAuthProfileStoreSource, } from "./runtime-snapshots.js";
import { inspectPersistedAuthProfileStoreRaw, readPersistedAuthProfileStateRaw, resolveAuthProfileDatabasePath, } from "./sqlite.js";
function normalizeProvider(provider) {
    return provider.trim().toLowerCase();
}
function isAuthProfileCredential(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const credential = value;
    const type = credential.type;
    return (typeof credential.provider === "string" &&
        (type === "api_key" || type === "token" || type === "oauth"));
}
function isEligibleProviderCredential(rawCredential, expectedProvider) {
    if (!isAuthProfileCredential(rawCredential)) {
        return false;
    }
    return (normalizeProvider(rawCredential.provider) === expectedProvider &&
        evaluateStoredCredentialEligibility({ credential: rawCredential }).eligible);
}
function coerceRawStoreProfiles(raw) {
    return coercePersistedAuthProfileStore(raw)?.profiles ?? null;
}
function rawStoreHasProviderProfile(raw, provider, profileIds) {
    const profiles = coerceRawStoreProfiles(raw);
    if (!profiles) {
        return false;
    }
    const expected = normalizeProvider(provider);
    const credentials = profileIds?.map((profileId) => profiles[profileId]) ?? Object.values(profiles);
    for (const rawCredential of credentials) {
        if (isEligibleProviderCredential(rawCredential, expected)) {
            return true;
        }
    }
    return false;
}
function runtimeStoreHasProviderProfile(store, provider, profileIds) {
    return rawStoreHasProviderProfile(store, provider, profileIds);
}
function canonicalStoreOwnsProviderRoute(agentDir, provider, profileIds) {
    const inspection = inspectPersistedAuthProfileStoreRaw(agentDir);
    if (inspection.status === "missing") {
        return false;
    }
    if (inspection.status === "unreadable" || !coercePersistedAuthProfileStore(inspection.raw)) {
        // A present but unreadable canonical row must route through the loader so
        // AUTH_PROFILE_STORE_UNREADABLE fails closed before env/config fallback.
        return true;
    }
    return rawStoreHasProviderProfile(inspection.raw, provider, profileIds);
}
/** Returns true when any local/runtime/main auth profile source exists. */
export function hasAnyAuthProfileStoreSource(agentDir) {
    if (hasLocalAuthProfileStoreSource(agentDir)) {
        return true;
    }
    if (hasAnyRuntimeAuthProfileStoreSource(agentDir)) {
        return true;
    }
    const authPath = agentDir
        ? resolveAuthProfileDatabasePath(agentDir)
        : resolveSharedAuthStorePath();
    const mainAuthPath = resolveSharedAuthStorePath();
    if (agentDir &&
        authPath !== mainAuthPath &&
        (hasLegacyAuthProfileCredentialSource(undefined) ||
            inspectPersistedAuthProfileStoreRaw(undefined).status !== "missing" ||
            readPersistedAuthProfileStateRaw(undefined))) {
        return true;
    }
    return false;
}
/** Returns true when the requested agent dir has a local auth profile source. */
export function hasLocalAuthProfileStoreSource(agentDir) {
    const runtimeStore = getRuntimeAuthProfileStoreSnapshotCore(agentDir);
    if (runtimeStore && Object.keys(runtimeStore.profiles).length > 0) {
        return true;
    }
    if (hasLegacyAuthProfileCredentialSource(agentDir)) {
        return true;
    }
    if (inspectPersistedAuthProfileStoreRaw(agentDir).status !== "missing") {
        return true;
    }
    return Boolean(readPersistedAuthProfileStateRaw(agentDir));
}
/** Returns true when a read-only auth-profile source contains a profile for a provider. */
export function hasAuthProfileStoreSourceForProvider(provider, agentDir, options) {
    if (!normalizeProvider(provider)) {
        return false;
    }
    const profileIds = options?.profileIds;
    if (profileIds?.length === 0) {
        return false;
    }
    const localRuntimeStore = getRuntimeAuthProfileStoreSnapshotCore(agentDir);
    if (runtimeStoreHasProviderProfile(localRuntimeStore, provider, profileIds)) {
        return true;
    }
    // A retired credential source is intentionally opaque to runtime. Treat it
    // as potentially owning the provider so the canonical loader can fail closed
    // with AUTH_PROFILE_MIGRATION_REQUIRED instead of falling through to env auth.
    if (hasLegacyAuthProfileCredentialSource(agentDir)) {
        return true;
    }
    if (canonicalStoreOwnsProviderRoute(agentDir, provider, profileIds)) {
        return true;
    }
    if (!agentDir) {
        return false;
    }
    const mainRuntimeStore = getRuntimeAuthProfileStoreSnapshotCore();
    if (runtimeStoreHasProviderProfile(mainRuntimeStore, provider, profileIds)) {
        return true;
    }
    if (hasLegacyAuthProfileCredentialSource()) {
        return true;
    }
    return canonicalStoreOwnsProviderRoute(undefined, provider, profileIds);
}
