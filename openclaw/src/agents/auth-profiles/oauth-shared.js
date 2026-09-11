/**
 * Shared OAuth credential replacement and identity policy.
 * Used by manager, external CLI overlays, and persistence paths to decide when
 * incoming runtime credentials may replace or bootstrap stored profiles.
 */
import { asDateTimestampMs } from "@openclaw/normalization-core/number-coercion";
import { cloneAuthProfileStore } from "./clone.js";
import { hasUsableOAuthCredential } from "./credential-state.js";
import { isSafeToCopyOAuthIdentity, normalizeAuthEmailToken, normalizeAuthIdentityToken, } from "./oauth-identity.js";
export { normalizeAuthEmailToken, normalizeAuthIdentityToken } from "./oauth-identity.js";
/** Returns true when two OAuth credentials contain the same token/identity data. */
export function areOAuthCredentialsEquivalent(a, b) {
    if (!a || a.type !== "oauth") {
        return false;
    }
    return (a.provider === b.provider &&
        a.access === b.access &&
        a.refresh === b.refresh &&
        a.expires === b.expires &&
        a.email === b.email &&
        a.enterpriseUrl === b.enterpriseUrl &&
        a.projectId === b.projectId &&
        a.accountId === b.accountId &&
        a.idToken === b.idToken);
}
// Keep newer usable stored credentials over incoming runtime imports to avoid
// replacing a fresh access token with stale external CLI state.
function hasNewerStoredOAuthCredential(existing, incoming) {
    const existingExpires = asDateTimestampMs(existing?.expires);
    const incomingExpires = asDateTimestampMs(incoming.expires);
    return Boolean(existing &&
        existing.provider === incoming.provider &&
        existingExpires !== undefined &&
        (incomingExpires === undefined || existingExpires > incomingExpires));
}
/** Returns true when an incoming OAuth credential should replace stored state. */
export function shouldReplaceStoredOAuthCredential(existing, incoming) {
    if (!existing || existing.type !== "oauth") {
        return true;
    }
    if (areOAuthCredentialsEquivalent(existing, incoming)) {
        return false;
    }
    return !hasNewerStoredOAuthCredential(existing, incoming);
}
/** Returns true when an OAuth credential has account or email identity. */
export function hasOAuthIdentity(credential) {
    return (normalizeAuthIdentityToken(credential.accountId) !== undefined ||
        normalizeAuthEmailToken(credential.email) !== undefined);
}
/** Returns true when OAuth identity fields match by account id or email. */
export function hasMatchingOAuthIdentity(existing, incoming) {
    return hasOAuthIdentity(existing) && isSafeToCopyOAuthIdentity(existing, incoming);
}
function isSafeOAuthIdentityTransition(existing, incoming, policy) {
    if (!existing || existing.type !== "oauth") {
        return policy.whenExistingCredentialMissing;
    }
    if (existing.provider !== incoming.provider) {
        return false;
    }
    if (areOAuthCredentialsEquivalent(existing, incoming)) {
        return true;
    }
    if (!hasOAuthIdentity(existing)) {
        return policy.whenExistingIdentityMissing;
    }
    return hasMatchingOAuthIdentity(existing, incoming);
}
/** Returns true when bootstrap may adopt an external OAuth identity. */
export function isSafeToAdoptBootstrapOAuthIdentity(existing, incoming) {
    return isSafeOAuthIdentityTransition(existing, incoming, {
        whenExistingCredentialMissing: true,
        whenExistingIdentityMissing: true,
    });
}
/** Returns true when agent-local state may adopt a main-store OAuth identity. */
export function isSafeToAdoptMainStoreOAuthIdentity(existing, incoming) {
    return isSafeOAuthIdentityTransition(existing, incoming, {
        whenExistingCredentialMissing: false,
        whenExistingIdentityMissing: true,
    });
}
/** Returns true when an external CLI credential should bootstrap stored OAuth. */
export function shouldBootstrapFromExternalCliCredential(params) {
    const now = params.now ?? Date.now();
    if (hasUsableOAuthCredential(params.existing, { now })) {
        return false;
    }
    return hasUsableOAuthCredential(params.imported, { now });
}
/** Overlays runtime external OAuth profiles on a cloned store. */
export function overlayRuntimeExternalOAuthProfiles(store, profiles, options) {
    const externalProfiles = Array.from(profiles);
    const next = cloneAuthProfileStore(store);
    const overlaidProfileIds = new Set(externalProfiles.map((profile) => profile.profileId));
    for (const profile of externalProfiles) {
        next.profiles[profile.profileId] = profile.credential;
    }
    next.runtimePersistedProfileIds = store.runtimePersistedProfileIds
        ?.filter((profileId) => next.profiles[profileId] && !overlaidProfileIds.has(profileId))
        .toSorted();
    if (next.runtimePersistedProfileIds?.length === 0) {
        next.runtimePersistedProfileIds = undefined;
    }
    const runtimeOnlyProfileIds = new Set(externalProfiles
        .filter((profile) => profile.persistence !== "persisted")
        .map((profile) => profile.profileId));
    // Preserve previous runtime-only profile ids that still exist so repeated
    // overlays do not accidentally persist or drop external profile metadata.
    for (const profileId of store.runtimeExternalProfileIds ?? []) {
        if (next.profiles[profileId]) {
            runtimeOnlyProfileIds.add(profileId);
        }
    }
    next.runtimeExternalProfileIds =
        runtimeOnlyProfileIds.size > 0 || options?.runtimeExternalProfileIdsAuthoritative === true
            ? [...runtimeOnlyProfileIds].toSorted()
            : undefined;
    next.runtimeExternalProfileIdsAuthoritative =
        options?.runtimeExternalProfileIdsAuthoritative === true ? true : undefined;
    return next;
}
/** Returns true when a runtime external OAuth profile should be persisted. */
export function shouldPersistRuntimeExternalOAuthProfile(params) {
    for (const profile of params.profiles) {
        if (profile.profileId !== params.profileId) {
            continue;
        }
        if (profile.persistence === "persisted") {
            return true;
        }
        return !areOAuthCredentialsEquivalent(profile.credential, params.credential);
    }
    return true;
}
