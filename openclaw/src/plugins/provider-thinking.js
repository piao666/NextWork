// Resolves provider thinking-level policy from active plugins or plugin metadata.
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { getCurrentPluginMetadataSnapshot } from "./current-plugin-metadata-snapshot.js";
import { getPluginMetadataSnapshotCache, withPluginCache } from "./plugin-cache.js";
import { resolveProviderPolicySurface } from "./provider-public-artifacts.js";
import { matchesProviderPluginRef } from "./provider-registry-shared.js";
import { resolveActiveProviderThinkingProfile } from "./provider-thinking-active.js";
import { PREPARED_THINKING_POLICY, } from "./provider-thinking-catalog.js";
/** Capture policy before publication; row projections cannot activate a lazy provider. */
export function prepareModelCatalogThinkingPolicies(params) {
    const policies = new Map();
    withPluginCache(getPluginMetadataSnapshotCache(params.metadataSnapshot), () => {
        const ownedEntries = new Map();
        const capture = (entry) => {
            const existing = ownedEntries.get(entry);
            if (existing) {
                return existing;
            }
            const provider = normalizeProviderId(entry.thinkingPolicyProvider ?? entry.provider);
            if (!policies.has(provider)) {
                const runtimeProvider = params.providers?.find(({ provider: candidate }) => matchesProviderPluginRef(candidate, provider))?.provider;
                policies.set(provider, runtimeProvider?.resolveThinkingProfile ??
                    resolveProviderPolicySurface(provider, {
                        manifestRegistry: params.metadataSnapshot.manifestRegistry,
                    })?.resolveThinkingProfile ??
                    null);
            }
            // Configured rows can be shared across generations. Bind a private copy so
            // publishing another owner cannot replace the policy behind retained rows.
            const owned = { ...entry, [PREPARED_THINKING_POLICY]: policies.get(provider) ?? null };
            ownedEntries.set(entry, owned);
            return owned;
        };
        params.catalog.entries = params.catalog.entries.map(capture);
        params.catalog.routeVariants = params.catalog.routeVariants.map(capture);
        if (params.catalog.staticEntries) {
            params.catalog.staticEntries = params.catalog.staticEntries.map(capture);
        }
    });
}
function resolveProviderPublicPolicySurface(providerId) {
    const metadataSnapshot = getCurrentPluginMetadataSnapshot({
        allowScopedSnapshot: true,
        allowWorkspaceScopedSnapshot: true,
    });
    return resolveProviderPolicySurface(providerId, {
        manifestRegistry: metadataSnapshot?.manifestRegistry,
    });
}
/** Resolves a provider thinking profile from active plugins or bundled policy surface. */
export function resolveEffectiveThinkingProfile(params, options) {
    // The catalog's exact provider owner outranks ambient runtime registration.
    // Keep this process-local so worker transport and public catalog JSON stay data-only.
    const preparedPolicy = params.catalogEntry?.[PREPARED_THINKING_POLICY];
    if (preparedPolicy !== undefined) {
        return preparedPolicy?.(params.context);
    }
    const activeProfile = resolveActiveProviderThinkingProfile(params, options?.registry);
    if (activeProfile !== undefined) {
        return activeProfile;
    }
    // A captured owner is authoritative even when its registry has no matching hook.
    if (options?.registry || options?.allowPublicArtifactFallback === false) {
        return undefined;
    }
    return resolveProviderPublicPolicySurface(params.provider)?.resolveThinkingProfile?.(params.context);
}
