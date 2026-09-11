/** Protects active auth profile metadata while doctor repairs broader config state. */
import { collectConfiguredModelRefs } from "@openclaw/model-catalog-core/configured-model-refs";
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { splitTrailingAuthProfile } from "../agents/model-ref-profile.js";
import { isRecord } from "../utils.js";
const AUTH_PROFILE_MODES = new Set([
    "api_key",
    "aws-sdk",
    "oauth",
    "token",
]);
function normalizeProviderId(value) {
    return normalizeLowercaseStringOrEmpty(value);
}
function normalizeProfileId(value) {
    return normalizeOptionalString(value) ?? null;
}
function normalizeMode(value) {
    return typeof value === "string" && AUTH_PROFILE_MODES.has(value)
        ? value
        : null;
}
function extractProviderFromModelRef(value) {
    const { model } = splitTrailingAuthProfile(value);
    const slash = model.indexOf("/");
    if (slash <= 0) {
        return null;
    }
    return normalizeProviderId(model.slice(0, slash)) || null;
}
function extractProviderFromProfileId(profileId) {
    const colon = profileId.indexOf(":");
    if (colon <= 0) {
        return null;
    }
    return normalizeProviderId(profileId.slice(0, colon)) || null;
}
function collectActiveAuthHints(config) {
    const activeProviders = new Set();
    const explicitProfileIds = new Set();
    const explicitProfileProviders = new Map();
    const models = isRecord(config.models) ? config.models : {};
    const providers = isRecord(models.providers) ? models.providers : {};
    for (const providerId of Object.keys(providers)) {
        const normalized = normalizeProviderId(providerId);
        if (normalized) {
            activeProviders.add(normalized);
        }
    }
    for (const { value } of collectConfiguredModelRefs(config)) {
        const { profile } = splitTrailingAuthProfile(value);
        const provider = extractProviderFromModelRef(value);
        if (profile) {
            explicitProfileIds.add(profile);
            if (provider) {
                const providersLocal = explicitProfileProviders.get(profile) ?? new Set();
                providersLocal.add(provider);
                explicitProfileProviders.set(profile, providersLocal);
            }
        }
        if (provider) {
            activeProviders.add(provider);
        }
    }
    const auth = isRecord(config.auth) ? config.auth : {};
    const order = isRecord(auth.order) ? auth.order : {};
    for (const [providerId, profileIds] of Object.entries(order)) {
        const provider = normalizeProviderId(providerId);
        if (!provider || !activeProviders.has(provider) || !Array.isArray(profileIds)) {
            continue;
        }
        for (const profileId of profileIds) {
            const normalized = normalizeProfileId(profileId);
            if (normalized) {
                explicitProfileIds.add(normalized);
            }
        }
    }
    return { activeProviders, explicitProfileIds, explicitProfileProviders };
}
function isValidProfileMetadata(value) {
    if (!isRecord(value)) {
        return false;
    }
    return normalizeProviderId(value.provider) !== "" && normalizeMode(value.mode) !== null;
}
function buildProfileMetadata(params) {
    const before = isRecord(params.before) ? params.before : {};
    const after = isRecord(params.after) ? params.after : {};
    const provider = normalizeProviderId(after.provider) ||
        normalizeProviderId(before.provider) ||
        extractProviderFromProfileId(params.profileId) ||
        normalizeProviderId(params.providerHint);
    if (!provider) {
        return null;
    }
    const mode = normalizeMode(after.mode) ?? normalizeMode(before.mode) ?? "api_key";
    const repaired = { provider, mode };
    const email = normalizeOptionalString(after.email) ?? normalizeOptionalString(before.email);
    const displayName = normalizeOptionalString(after.displayName) ?? normalizeOptionalString(before.displayName);
    if (email) {
        repaired.email = email;
    }
    if (displayName) {
        repaired.displayName = displayName;
    }
    return repaired;
}
function ensureAuthProfiles(config) {
    const root = config;
    const auth = isRecord(root.auth) ? root.auth : {};
    if (root.auth !== auth) {
        root.auth = auth;
    }
    if (!isRecord(auth.profiles)) {
        auth.profiles = {};
    }
    return auth.profiles;
}
/**
 * Restores valid metadata for auth profiles still referenced by active model config.
 *
 * Doctor can rebuild or prune auth config; this guard keeps active profiles usable when their
 * provider/mode metadata can be inferred from the before/after config or profile id.
 */
export function protectActiveAuthProfileConfig(params) {
    const { activeProviders, explicitProfileIds, explicitProfileProviders } = collectActiveAuthHints(params.before);
    const beforeAuth = isRecord(params.before.auth) ? params.before.auth : {};
    const beforeProfiles = isRecord(beforeAuth.profiles) ? beforeAuth.profiles : {};
    if (Object.keys(beforeProfiles).length === 0) {
        return { config: params.after, repairs: [], warnings: [] };
    }
    const config = structuredClone(params.after);
    const afterAuth = isRecord(config.auth) ? config.auth : {};
    const afterProfiles = isRecord(afterAuth.profiles) ? afterAuth.profiles : {};
    const repairs = [];
    const warnings = [];
    for (const [profileId, beforeProfile] of Object.entries(beforeProfiles)) {
        const afterProfile = afterProfiles[profileId];
        const afterProfileRecord = isRecord(afterProfile) ? afterProfile : null;
        const beforeProfileRecord = isRecord(beforeProfile) ? beforeProfile : null;
        if (isValidProfileMetadata(afterProfile)) {
            continue;
        }
        const provider = normalizeProviderId(afterProfileRecord?.provider) ||
            normalizeProviderId(beforeProfileRecord?.provider) ||
            extractProviderFromProfileId(profileId);
        const protectsActiveProvider = provider !== null && activeProviders.has(provider);
        const protectsExplicitProfile = explicitProfileIds.has(profileId);
        if (!protectsActiveProvider && !protectsExplicitProfile) {
            continue;
        }
        const repaired = buildProfileMetadata({
            profileId,
            before: beforeProfile,
            after: afterProfile,
            providerHint: explicitProfileProviders.get(profileId)?.size === 1
                ? [...(explicitProfileProviders.get(profileId) ?? [])][0]
                : undefined,
        });
        if (!repaired) {
            warnings.push(`auth.profiles.${profileId}: active auth profile metadata could not be inferred; repair manually before running doctor --fix.`);
            continue;
        }
        const profiles = ensureAuthProfiles(config);
        profiles[profileId] = repaired;
        repairs.push(`Repaired auth.profiles.${profileId} metadata for active ${repaired.provider} auth.`);
    }
    return { config, repairs, warnings };
}
