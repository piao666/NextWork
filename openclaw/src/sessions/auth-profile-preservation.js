import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { findPersistedAuthProfileCredential, getRuntimeAuthProfileStoreSnapshot, } from "../agents/auth-profiles/store.js";
import { resolveProviderIdForAuth } from "../agents/provider-auth-aliases.js";
import { applyModelOverrideToSessionEntry } from "./model-overrides.js";
function resolvePinnedAuthProfileProvider(params) {
    const storedProvider = getRuntimeAuthProfileStoreSnapshot(params.agentDir)?.profiles[params.profileId]?.provider ??
        findPersistedAuthProfileCredential({
            agentDir: params.agentDir,
            profileId: params.profileId,
        })?.provider;
    return storedProvider ?? params.cfg.auth?.profiles?.[params.profileId]?.provider;
}
/** Checks whether a pinned session auth profile can authenticate the selected provider. */
export function shouldPreserveSessionAuthProfileOverride(params) {
    const profileOverride = normalizeOptionalString(params.entry.authProfileOverride);
    const provider = normalizeOptionalLowercaseString(params.provider);
    if (!profileOverride || !provider) {
        return false;
    }
    const resolvesToTargetProvider = (rawProvider) => {
        const candidate = normalizeOptionalLowercaseString(rawProvider);
        const lookupParams = {
            config: params.cfg,
            ...(params.metadataSnapshot ? { metadataSnapshot: params.metadataSnapshot } : {}),
        };
        return Boolean(candidate &&
            resolveProviderIdForAuth(candidate, lookupParams) ===
                resolveProviderIdForAuth(provider, lookupParams));
    };
    const recordedProvider = resolvePinnedAuthProfileProvider({
        cfg: params.cfg,
        agentDir: params.agentDir,
        profileId: profileOverride,
    });
    if (recordedProvider) {
        return resolvesToTargetProvider(recordedProvider);
    }
    const delimiterIndex = profileOverride.indexOf(":");
    if (delimiterIndex < 0) {
        return resolvesToTargetProvider(params.currentProvider);
    }
    return resolvesToTargetProvider(profileOverride.slice(0, delimiterIndex));
}
/** Applies a user model selection without dropping a compatible pinned auth profile. */
export function applyModelOverrideWithAuthProfileCompatibility(params) {
    return applyModelOverrideToSessionEntry({
        entry: params.entry,
        selection: params.selection,
        ...(params.profileOverride ? { profileOverride: params.profileOverride } : {}),
        ...(params.profileOverrideSource
            ? { profileOverrideSource: params.profileOverrideSource }
            : {}),
        ...(params.selectionSource ? { selectionSource: params.selectionSource } : {}),
        ...(params.markLiveSwitchPending !== undefined
            ? { markLiveSwitchPending: params.markLiveSwitchPending }
            : {}),
        preserveAuthProfileOverride: !params.profileOverride &&
            shouldPreserveSessionAuthProfileOverride({
                cfg: params.cfg,
                agentDir: params.agentDir,
                entry: params.entry,
                currentProvider: params.currentProvider,
                provider: params.selection.provider,
                ...(params.metadataSnapshot ? { metadataSnapshot: params.metadataSnapshot } : {}),
            }),
    });
}
