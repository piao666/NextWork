/** Converts auth-profile credentials into agent runtime credential maps. */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { asDateTimestampMs } from "@openclaw/normalization-core/number-coercion";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { coerceSecretRef } from "../config/types.secrets.js";
import { resolveAuthProfileOrder } from "./auth-profiles/order.js";
const AGENT_SECRET_REF_CONFIGURED_MARKER = "openclaw-secret-ref-configured";
/** Records only credential modes whose secret material is usable by a prepared runtime owner. */
export function resolveUsableAgentCredentialModes(credentials) {
    const modes = {};
    for (const [rawProvider, credential] of Object.entries(credentials)) {
        const provider = normalizeProviderId(rawProvider);
        if (!provider) {
            continue;
        }
        if (credential.type === "api_key" &&
            credential.key &&
            credential.key !== AGENT_SECRET_REF_CONFIGURED_MARKER) {
            modes[provider] = "api_key";
        }
        else if (credential.type === "token" &&
            credential.token &&
            (credential.expires === undefined || credential.expires > Date.now())) {
            modes[provider] = "token";
        }
        else if (credential.type === "oauth" &&
            credential.access &&
            credential.refresh &&
            credential.expires > 0) {
            modes[provider] = "oauth";
        }
    }
    return Object.freeze(modes);
}
function hasConfiguredSecretRef(value) {
    return coerceSecretRef(value) !== null;
}
function secretRefPlaceholder(options) {
    if (options?.includeSecretRefPlaceholders === true) {
        return { type: "api_key", key: AGENT_SECRET_REF_CONFIGURED_MARKER };
    }
    return null;
}
function convertAuthProfileCredentialToAgent(cred, options) {
    if (cred.type === "api_key") {
        const key = normalizeOptionalString(cred.key) ?? "";
        if (!key) {
            // A configured secret ref proves the credential exists, but this converter
            // must not resolve or leak the actual secret value.
            return hasConfiguredSecretRef(cred.keyRef) ? secretRefPlaceholder(options) : null;
        }
        return { type: "api_key", key };
    }
    if (cred.type === "token") {
        if (cred.expires !== undefined) {
            const expires = asDateTimestampMs(cred.expires);
            if (expires === undefined || Date.now() >= expires) {
                return null;
            }
        }
        const token = normalizeOptionalString(cred.token) ?? "";
        if (!token) {
            return hasConfiguredSecretRef(cred.tokenRef) ? secretRefPlaceholder(options) : null;
        }
        return { type: "api_key", key: token };
    }
    if (cred.type === "oauth") {
        const access = normalizeOptionalString(cred.access) ?? "";
        const refresh = normalizeOptionalString(cred.refresh) ?? "";
        const expires = asDateTimestampMs(cred.expires);
        if (!access || !refresh || expires === undefined || expires <= 0) {
            return null;
        }
        return {
            type: "oauth",
            access,
            refresh,
            expires,
        };
    }
    return null;
}
/** Build one canonically selected credential per normalized provider. */
export function resolveAgentCredentialMapFromStore(store, options) {
    const credentials = {};
    for (const credential of Object.values(store.profiles)) {
        const provider = normalizeProviderId(credential.provider ?? "");
        if (!provider) {
            continue;
        }
        if (credentials[provider]) {
            continue;
        }
        // Discovery must not grow a second auth policy: explicit order, provider
        // aliases, eligibility, and automatic preference all belong to this resolver.
        const profileIds = resolveAuthProfileOrder({
            cfg: options?.config,
            store,
            provider,
            ...(options?.includeSecretRefPlaceholders === true ? { readinessMode: "read-only" } : {}),
        });
        for (const profileId of profileIds) {
            const profile = store.profiles[profileId];
            if (!profile) {
                continue;
            }
            const converted = convertAuthProfileCredentialToAgent(profile, options);
            if (converted) {
                credentials[provider] = converted;
                break;
            }
        }
    }
    return credentials;
}
