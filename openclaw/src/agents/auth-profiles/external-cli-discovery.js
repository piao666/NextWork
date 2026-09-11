/**
 * External CLI auth discovery mode helpers.
 * Converts provider/config lookup contexts into scoped discovery options for
 * auth profile store loading.
 */
import { normalizeTrimmedStringList } from "@openclaw/normalization-core/string-normalization";
import { resolveExternalCliAuthScopeFromConfig, } from "./external-cli-scope.js";
function normalizeStringList(values) {
    return normalizeTrimmedStringList([...values]);
}
/** Disables external CLI auth discovery. */
function externalCliDiscoveryNone(params) {
    return {
        mode: "none",
        allowKeychainPrompt: false,
        ...(params?.config ? { config: params.config } : {}),
    };
}
/** Allows external CLI auth discovery for specific providers and/or profiles. */
export function externalCliDiscoveryScoped(params) {
    return {
        mode: "scoped",
        ...(params.allowKeychainPrompt !== undefined
            ? { allowKeychainPrompt: params.allowKeychainPrompt }
            : {}),
        ...(params.config ? { config: params.config } : {}),
        ...(params.providerIds ? { providerIds: params.providerIds } : {}),
        ...(params.profileIds ? { profileIds: params.profileIds } : {}),
    };
}
/** Builds external CLI discovery options for a provider auth lookup. */
export function externalCliDiscoveryForProviderAuth(params) {
    const profileIds = normalizeStringList([params.profileId, params.preferredProfile]);
    return externalCliDiscoveryScoped({
        config: params.cfg,
        allowKeychainPrompt: params.allowKeychainPrompt ?? false,
        providerIds: [params.provider],
        ...(profileIds.length > 0 ? { profileIds } : {}),
    });
}
/** Builds external CLI discovery options for config status checks. */
export function externalCliDiscoveryForConfigStatus(params) {
    const scope = resolveExternalCliAuthScopeFromConfig(params.cfg);
    return externalCliDiscoveryFromScope({
        cfg: params.cfg,
        scope,
        allowKeychainPrompt: params.allowKeychainPrompt ?? false,
    });
}
/** Builds external CLI discovery options for a provider set. */
export function externalCliDiscoveryForProviders(params) {
    const providers = normalizeStringList(params.providers);
    if (providers.length === 0) {
        return externalCliDiscoveryNone({ config: params.cfg });
    }
    return externalCliDiscoveryScoped({
        config: params.cfg,
        allowKeychainPrompt: params.allowKeychainPrompt ?? false,
        providerIds: providers,
    });
}
function externalCliDiscoveryFromScope(params) {
    if (!params.scope) {
        return externalCliDiscoveryNone({ config: params.cfg });
    }
    return externalCliDiscoveryScoped({
        config: params.cfg,
        allowKeychainPrompt: params.allowKeychainPrompt,
        providerIds: params.scope.providerIds,
        profileIds: params.scope.profileIds,
    });
}
