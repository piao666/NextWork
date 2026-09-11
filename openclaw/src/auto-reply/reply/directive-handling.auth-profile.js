// Parses auth profile directives into provider-scoped runtime overrides.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { ensureAuthProfileStore, findPersistedAuthProfileCredential, } from "../../agents/auth-profiles/store.js";
/** Resolves a user-selected auth profile override for the requested provider. */
export function resolveProfileOverride(params) {
    const raw = normalizeOptionalString(params.rawProfile);
    if (!raw) {
        return {};
    }
    // Persisted credentials are checked first because they avoid keychain prompts.
    const persistedProfile = findPersistedAuthProfileCredential({
        agentDir: params.agentDir,
        profileId: raw,
    });
    if (persistedProfile) {
        if (persistedProfile.provider !== params.provider) {
            return {
                error: `Auth profile "${raw}" is for ${persistedProfile.provider}, not ${params.provider}.`,
            };
        }
        return { profileId: raw };
    }
    const store = ensureAuthProfileStore(params.agentDir, {
        allowKeychainPrompt: false,
    });
    const profile = store.profiles[raw];
    if (!profile) {
        return { error: `Auth profile "${raw}" not found.` };
    }
    if (profile.provider !== params.provider) {
        return {
            error: `Auth profile "${raw}" is for ${profile.provider}, not ${params.provider}.`,
        };
    }
    return { profileId: raw };
}
