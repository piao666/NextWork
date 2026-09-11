/**
 * Auth profile portability for agent-local copies.
 * Decides which credentials can be copied to spawned agents without leaking or
 * duplicating unsafe OAuth refresh material.
 */
import { AUTH_STORE_VERSION } from "./constants.js";
// OAuth refresh material is not copied by default because it can be tied to a
// local profile/keychain flow. Static credentials are portable unless opted out.
function hasAgentCopyOverride(credential) {
    return typeof credential.copyToAgents === "boolean" ? credential.copyToAgents : undefined;
}
function hasCopyableOAuthMaterial(credential) {
    if (credential.type !== "oauth") {
        return false;
    }
    return [credential.access, credential.refresh].some((value) => typeof value === "string" && value.trim().length > 0);
}
/** Resolves whether a credential can be copied into an agent-local store. */
export function resolveAuthProfilePortability(credential) {
    const override = hasAgentCopyOverride(credential);
    if (override === false) {
        return { portable: false, reason: "credential-opted-out" };
    }
    if (credential.type === "oauth") {
        if (!hasCopyableOAuthMaterial(credential)) {
            return { portable: false, reason: "non-portable-oauth-refresh-token" };
        }
        return override === true
            ? { portable: true, reason: "oauth-provider-opted-in" }
            : { portable: false, reason: "non-portable-oauth-refresh-token" };
    }
    return { portable: true, reason: "portable-static-credential" };
}
/** Returns true when a credential can be copied into an agent-local store. */
export function isAuthProfileCredentialPortableForAgentCopy(credential) {
    return resolveAuthProfilePortability(credential).portable;
}
/** Builds an agent-copy store containing only portable credentials and their order. */
export function buildPortableAuthProfileStoreForAgentCopy(store) {
    const copiedProfileIds = [];
    const skippedProfileIds = [];
    const profiles = Object.fromEntries(Object.entries(store.profiles).flatMap(([profileId, credential]) => {
        if (!isAuthProfileCredentialPortableForAgentCopy(credential)) {
            skippedProfileIds.push(profileId);
            return [];
        }
        copiedProfileIds.push(profileId);
        return [[profileId, credential]];
    }));
    const copiedSet = new Set(copiedProfileIds);
    const order = Object.fromEntries(Object.entries(store.order ?? {})
        .map(([provider, ids]) => [provider, ids.filter((id) => copiedSet.has(id))])
        .filter(([, ids]) => ids.length > 0));
    return {
        store: {
            version: AUTH_STORE_VERSION,
            profiles,
            ...(Object.keys(order).length > 0 ? { order } : {}),
        },
        copiedProfileIds,
        skippedProfileIds,
    };
}
