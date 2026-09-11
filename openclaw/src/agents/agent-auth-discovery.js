/** Discovers agent runtime credentials from auth profiles, env, and synthetic providers. */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { resolveProviderSyntheticAuthWithPlugin } from "../plugins/provider-runtime.js";
import { resolveRuntimeSyntheticAuthProviderRefs } from "../plugins/synthetic-auth.runtime.js";
import { resolveAgentCredentialMapFromStore, } from "./agent-auth-credentials.js";
import { addEnvBackedAgentCredentials, } from "./agent-auth-discovery-core.js";
import { isAmbientCredentialAllowedByProviderAuthPin } from "./auth-profiles/ambient-auth.js";
import { ensureAuthProfileStore, ensureAuthProfileStoreWithoutExternalProfiles, } from "./auth-profiles/store.js";
/** Resolves workspace/config/env-stable credentials independently of agent-local profiles. */
export function resolveAmbientAgentCredentialsForDiscovery(options = {}) {
    const credentials = addEnvBackedAgentCredentials({}, options);
    const syntheticAuthProviderRefs = options.syntheticAuthProviderRefs ?? resolveRuntimeSyntheticAuthProviderRefs();
    const authoritativeSyntheticAuthProviderRefs = new Set([...(options.authoritativeSyntheticAuthProviderRefs ?? [])]
        .map(normalizeProviderId)
        .filter(Boolean));
    // CLI-runtime authentication is a separate authority. Aliased provider
    // credentials must not suppress or replace native account checks.
    for (const provider of authoritativeSyntheticAuthProviderRefs) {
        delete credentials[provider];
    }
    const resolveSyntheticAuth = options.resolveSyntheticAuth ??
        ((provider) => resolveProviderSyntheticAuthWithPlugin({
            provider,
            config: options.config,
            workspaceDir: options.workspaceDir,
            env: options.env,
            context: {
                config: options.config,
                provider,
                providerConfig: options.config?.models?.providers?.[provider],
            },
        }));
    for (const provider of syntheticAuthProviderRefs) {
        const normalizedProvider = normalizeProviderId(provider);
        if (!authoritativeSyntheticAuthProviderRefs.has(normalizedProvider) && credentials[provider]) {
            continue;
        }
        if (!isAmbientCredentialAllowedByProviderAuthPin({
            config: options.config,
            authAliasLookupParams: {
                ...(options.env ? { env: options.env } : {}),
                ...(options.workspaceDir ? { workspaceDir: options.workspaceDir } : {}),
            },
            provider,
            type: "api_key",
        })) {
            continue;
        }
        const resolved = resolveSyntheticAuth(provider);
        const apiKey = resolved?.apiKey?.trim();
        if (!apiKey) {
            continue;
        }
        credentials[normalizedProvider || provider] = {
            type: "api_key",
            key: apiKey,
        };
    }
    return credentials;
}
/** Resolves the effective auth store and provider credentials for one discovery generation. */
export function resolveAgentDiscoveryAuthFacts(agentDir, options) {
    const storeOptions = {
        allowKeychainPrompt: false,
        ...(options?.config ? { config: options.config } : {}),
        ...(options?.externalCli ? { externalCli: options.externalCli } : {}),
        ...(options?.inheritedAuthDir ? { inheritedAuthDir: options.inheritedAuthDir } : {}),
    };
    const store = options?.preparedStore
        ? options.preparedStore
        : options?.skipExternalAuthProfiles === true
            ? ensureAuthProfileStoreWithoutExternalProfiles(agentDir, {
                allowKeychainPrompt: false,
                ...(options?.inheritedAuthDir ? { inheritedAuthDir: options.inheritedAuthDir } : {}),
                ...(options?.readOnly === true ? { readOnly: true } : {}),
            })
            : ensureAuthProfileStore(agentDir, {
                ...storeOptions,
                ...(options?.readOnly === true ? { readOnly: true } : {}),
            });
    const credentials = resolveAgentCredentialMapFromStore(store, {
        includeSecretRefPlaceholders: options?.readOnly === true,
        config: options?.config,
    });
    const ambientCredentials = options?.ambientCredentials ??
        resolveAmbientAgentCredentialsForDiscovery({
            config: options?.config,
            workspaceDir: options?.workspaceDir,
            env: options?.env,
            syntheticAuthProviderRefs: options?.syntheticAuthProviderRefs,
        });
    for (const [provider, credential] of Object.entries(ambientCredentials)) {
        if (credentials[provider]) {
            continue;
        }
        // Ambient auth is a lifecycle-owned fallback. Agent-local profiles remain authoritative.
        credentials[provider] = credential;
    }
    return { store, credentials };
}
