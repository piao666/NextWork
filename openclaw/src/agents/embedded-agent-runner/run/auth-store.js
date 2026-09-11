export function resolveAttemptDispatchApiKey(params) {
    if (params.runtimeAuthState) {
        // Core streaming consumes the provider-prepared runtime credential from
        // authStorage. A transport-owning harness instead needs the original
        // resolved profile credential promised by its attempt contract.
        return params.pluginHarnessOwnsTransport ? params.runtimeAuthState.sourceApiKey : undefined;
    }
    return params.apiKeyInfo?.apiKey;
}
function createEmptyAuthProfileStore() {
    return {
        version: 1,
        profiles: {},
    };
}
export function createScopedAuthProfileStore(store, profileIds) {
    const profiles = store.profiles ?? {};
    const normalizedProfileIds = (Array.isArray(profileIds) ? profileIds : [profileIds])
        .map((profileId) => profileId?.trim())
        .filter((profileId) => Boolean(profileId));
    const scopedProfiles = Object.fromEntries(normalizedProfileIds.flatMap((profileId) => {
        const credential = profiles[profileId];
        return credential ? [[profileId, credential]] : [];
    }));
    const scopedRuntimeExternalProfileIds = (store.runtimeExternalProfileIds ?? []).filter((profileId) => scopedProfiles[profileId]);
    const scopedRuntimePersistedProfileIds = (store.runtimePersistedProfileIds ?? []).filter((profileId) => scopedProfiles[profileId]);
    return Object.keys(scopedProfiles).length > 0
        ? {
            version: store.version,
            profiles: scopedProfiles,
            ...(scopedRuntimePersistedProfileIds.length > 0
                ? { runtimePersistedProfileIds: scopedRuntimePersistedProfileIds }
                : {}),
            ...(scopedRuntimeExternalProfileIds.length > 0 ||
                store.runtimeExternalProfileIdsAuthoritative === true
                ? { runtimeExternalProfileIds: scopedRuntimeExternalProfileIds }
                : {}),
            ...(store.runtimeExternalProfileIdsAuthoritative === true
                ? { runtimeExternalProfileIdsAuthoritative: true }
                : {}),
        }
        : createEmptyAuthProfileStore();
}
