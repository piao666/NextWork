import { resolveExternalAuthProfilesWithPlugins } from "../../plugins/provider-runtime.js";
import { isAmbientCredentialAllowedByProviderAuthPin } from "./ambient-auth.js";
import { cloneAuthProfileStore } from "./clone.js";
import { MINIMAX_CLI_PROFILE_ID } from "./constants.js";
import * as externalCliSync from "./external-cli-sync.js";
import { areOAuthCredentialsEquivalent, overlayRuntimeExternalOAuthProfiles, } from "./oauth-shared.js";
import { getRuntimeExternalCliProfileIds, removeRuntimeExternalProfileReferences, setRuntimeExternalCliProfileIds, } from "./runtime-external-profile-references.js";
let resolveExternalAuthProfilesForRuntime;
/** Test-only resolver injection for provider external auth profiles. */
const testing = {
    resetResolveExternalAuthProfilesForTest() {
        resolveExternalAuthProfilesForRuntime = undefined;
    },
    setResolveExternalAuthProfilesForTest(resolver) {
        resolveExternalAuthProfilesForRuntime = resolver;
    },
};
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.externalAuthTestApi")] =
        testing;
}
function normalizeExternalAuthProfile(profile) {
    if (!profile?.profileId || !profile.credential) {
        return null;
    }
    return {
        ...profile,
        persistence: profile.persistence ?? "runtime-only",
    };
}
function resolveExplicitProfileIds(values) {
    if (values === undefined) {
        return undefined;
    }
    return new Set(Array.from(values, (value) => value.trim()).filter((value) => value.length > 0));
}
function isExternalAuthProfileAllowed(profile, store, config, explicitProfileIds, env) {
    // A provider pin protects its declared auth from ambient takeover. Stored and explicitly
    // bound profiles deliberately keep precedence; see runtime-plan/prepare-auth.test.ts.
    if (store.profiles[profile.profileId] || explicitProfileIds?.has(profile.profileId)) {
        return true;
    }
    return isAmbientCredentialAllowedByProviderAuthPin({
        config,
        authAliasLookupParams: { env },
        provider: profile.credential.provider,
        type: profile.credential.type,
    });
}
function resolveExternalAuthProfiles(params) {
    const env = params.env ?? process.env;
    const resolveProfiles = resolveExternalAuthProfilesForRuntime ?? resolveExternalAuthProfilesWithPlugins;
    const profiles = resolveProfiles({
        env,
        config: params.externalCli?.config,
        context: {
            config: params.externalCli?.config,
            agentDir: params.agentDir,
            workspaceDir: undefined,
            env,
            store: params.store,
        },
    });
    const externalCli = params.externalCli;
    const resolved = resolveExternalCliAuthProfileMap({ ...params, externalCli });
    const runtimeExternalCliProfileIds = new Set([...resolved.values()]
        .filter((profile) => profile.persistence !== "persisted")
        .map((profile) => profile.profileId));
    const pluginProfileIds = new Set();
    const explicitProfileIds = resolveExplicitProfileIds(params.externalCli?.externalCliProfileIds);
    for (const rawProfile of profiles) {
        const profile = normalizeExternalAuthProfile(rawProfile);
        if (!profile) {
            continue;
        }
        if (!isExternalAuthProfileAllowed(profile, params.store, params.externalCli?.config, explicitProfileIds, env)) {
            continue;
        }
        resolved.set(profile.profileId, profile);
        pluginProfileIds.add(profile.profileId);
        runtimeExternalCliProfileIds.delete(profile.profileId);
    }
    return { profiles: resolved, pluginProfileIds, runtimeExternalCliProfileIds };
}
function resolveAllowedExternalCliAuthProfiles(params) {
    const env = params.env ?? process.env;
    const explicitProfileIds = resolveExplicitProfileIds(params.externalCli?.externalCliProfileIds);
    const cliProfiles = externalCliSync.resolveExternalCliAuthProfiles?.(params.store, {
        allowKeychainPrompt: params.externalCli?.allowKeychainPrompt,
        providerIds: params.externalCli?.externalCliProviderIds,
        profileIds: explicitProfileIds,
    }) ?? [];
    return cliProfiles.flatMap((profile) => isExternalAuthProfileAllowed(profile, params.store, params.externalCli?.config, explicitProfileIds, env)
        ? [
            {
                profileId: profile.profileId,
                credential: profile.credential,
                persistence: profile.persistence ?? "runtime-only",
            },
        ]
        : []);
}
function resolveExternalCliAuthProfileMap(params) {
    return new Map(resolveAllowedExternalCliAuthProfiles(params).map((profile) => [profile.profileId, profile]));
}
/** List runtime-only and persisted external auth profiles for this store. */
export function listRuntimeExternalAuthProfiles(params) {
    return Array.from(resolveExternalAuthProfiles({
        store: params.store,
        agentDir: params.agentDir,
        env: params.env,
        externalCli: params.externalCli,
    }).profiles.values());
}
function hasPersistableExternalCliSyncCandidate(store, params) {
    if (params?.externalCliProviderIds || params?.externalCliProfileIds) {
        return true;
    }
    // MiniMax keeps its persisted external profile fresh without an explicit scope.
    for (const profileId of [MINIMAX_CLI_PROFILE_ID]) {
        const credential = store.profiles[profileId];
        if (credential?.type === "oauth") {
            return true;
        }
    }
    return false;
}
function hasScopedExternalCliOverlay(params) {
    return Boolean(params?.externalCliProviderIds || params?.externalCliProfileIds);
}
/** Overlay external auth profiles onto a cloned auth store for runtime use. */
export function overlayExternalAuthProfiles(store, params) {
    const scoped = hasScopedExternalCliOverlay(params);
    const runtimeExternalCliProfileIds = new Set(getRuntimeExternalCliProfileIds(store));
    // Provider hooks are authoritative on every combined refresh. Remove their previous
    // generation-owned rows before reevaluating them, while limiting CLI removal to its scope.
    const refreshedProfileIds = new Set((store.runtimeExternalProfileIds ?? []).filter((profileId) => !runtimeExternalCliProfileIds.has(profileId)));
    for (const profileId of runtimeExternalCliProfileIds) {
        if (scoped &&
            externalCliSync.isExternalCliAuthProfileInScope({
                store,
                profileId,
                providerIds: params?.externalCliProviderIds,
                profileIds: params?.externalCliProfileIds,
            })) {
            refreshedProfileIds.add(profileId);
        }
    }
    const base = removeRuntimeExternalProfileReferences({ store, profileIds: refreshedProfileIds });
    const resolved = resolveExternalAuthProfiles({
        store: base,
        agentDir: params?.agentDir,
        env: params?.env,
        externalCli: params,
    });
    const next = overlayRuntimeExternalOAuthProfiles(base, resolved.profiles.values(), {
        runtimeExternalProfileIdsAuthoritative: !scoped,
    });
    const retainedCliProfileIds = getRuntimeExternalCliProfileIds(base).filter((profileId) => !resolved.pluginProfileIds.has(profileId));
    setRuntimeExternalCliProfileIds(next, [
        ...retainedCliProfileIds,
        ...resolved.runtimeExternalCliProfileIds,
    ]);
    return next;
}
/** Persist safe external CLI OAuth profiles that own their local profile slot. */
export function syncPersistedExternalCliAuthProfiles(store, params) {
    if (!hasPersistableExternalCliSyncCandidate(store, params)) {
        return store;
    }
    const persistedProfiles = resolveAllowedExternalCliAuthProfiles({
        store,
        env: params?.env,
        externalCli: params,
    }).filter((profile) => profile.persistence === "persisted");
    if (persistedProfiles.length === 0) {
        return store;
    }
    let next;
    for (const profile of persistedProfiles) {
        const target = next ?? store;
        const existing = target.profiles[profile.profileId];
        if (existing?.type === "oauth" && areOAuthCredentialsEquivalent(existing, profile.credential)) {
            continue;
        }
        next ??= cloneAuthProfileStore(store);
        next.profiles[profile.profileId] = profile.credential;
    }
    return next ?? store;
}
