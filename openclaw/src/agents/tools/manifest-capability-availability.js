import { getCurrentPluginMetadataSnapshot } from "../../plugins/current-plugin-metadata-snapshot.js";
import { isManifestPluginAvailableForControlPlane } from "../../plugins/manifest-contract-eligibility.js";
import { hasNonEmptyManifestEnvCandidate, manifestConfigSignalPasses, manifestPluginSetupProviderEnvVars, manifestProviderBaseUrlGuardPasses, } from "../../plugins/manifest-tool-availability.js";
import { resolvePluginMetadataSnapshot } from "../../plugins/plugin-metadata-snapshot.js";
import { getActivePluginRegistryWorkspaceDirFromState } from "../../plugins/runtime-state.js";
import { listProfilesForProvider } from "../auth-profiles/profile-list.js";
function metadataKeyForCapabilityContract(key) {
    switch (key) {
        case "imageGenerationProviders":
            return "imageGenerationProviderMetadata";
        case "videoGenerationProviders":
            return "videoGenerationProviderMetadata";
        case "musicGenerationProviders":
            return "musicGenerationProviderMetadata";
        case "mediaUnderstandingProviders":
            return undefined;
    }
    return undefined;
}
function listCapabilityAuthSignals(params) {
    const metadataKey = metadataKeyForCapabilityContract(params.key);
    const metadata = metadataKey ? params.plugin[metadataKey]?.[params.providerId] : undefined;
    if (metadata?.authSignals?.length) {
        return metadata.authSignals;
    }
    // Older manifests only declare provider ids; derive auth signals from aliases/providers.
    return [params.providerId, ...(metadata?.aliases ?? []), ...(metadata?.authProviders ?? [])].map((provider) => ({ provider }));
}
function isPluginAvailableForCapability(params) {
    return isManifestPluginAvailableForControlPlane({
        snapshot: params.snapshot,
        plugin: params.plugin,
        config: params.config,
    });
}
function hasAvailableCapabilityPlugin(params, accepts) {
    if (params.config?.plugins?.enabled === false) {
        return false;
    }
    for (const plugin of params.snapshot.plugins) {
        if (!isPluginAvailableForCapability({
            snapshot: params.snapshot,
            plugin,
            config: params.config,
        })) {
            continue;
        }
        if (accepts(plugin)) {
            return true;
        }
    }
    return false;
}
function hasConfiguredCapabilityProviderSignal(params) {
    const metadataKey = metadataKeyForCapabilityContract(params.key);
    const metadata = metadataKey ? params.plugin[metadataKey]?.[params.providerId] : undefined;
    if (metadata?.configSignals?.some((signal) => manifestConfigSignalPasses({
        config: params.config,
        env: process.env,
        signal,
    }))) {
        return true;
    }
    for (const signal of listCapabilityAuthSignals({
        plugin: params.plugin,
        key: params.key,
        providerId: params.providerId,
    })) {
        if (!manifestProviderBaseUrlGuardPasses({
            config: params.config,
            guard: signal.providerBaseUrl,
        })) {
            continue;
        }
        // A provider is available when either profile auth or a declared env candidate exists.
        if (params.authStore && listProfilesForProvider(params.authStore, signal.provider).length > 0) {
            return true;
        }
        if (hasNonEmptyManifestEnvCandidate(process.env, manifestPluginSetupProviderEnvVars(params.plugin, signal.provider))) {
            return true;
        }
    }
    return false;
}
/** Returns the active capability metadata snapshot when one is already loaded. */
export function getCurrentCapabilityMetadataSnapshot(params) {
    const workspaceDir = params.workspaceDir ?? getActivePluginRegistryWorkspaceDirFromState();
    return getCurrentPluginMetadataSnapshot({
        config: params.config,
        ...(workspaceDir ? { workspaceDir } : {}),
    });
}
/** Loads capability metadata from current config/workspace plugin state. */
export function loadCapabilityMetadataSnapshot(params) {
    const workspaceDir = params.workspaceDir ?? getActivePluginRegistryWorkspaceDirFromState();
    return resolvePluginMetadataSnapshot({
        config: params.config ?? {},
        env: params.env ?? process.env,
        ...(workspaceDir ? { workspaceDir } : {}),
    });
}
/** Checks whether any available plugin has a configured provider for a capability contract. */
export function hasSnapshotCapabilityAvailability(params) {
    return hasAvailableCapabilityPlugin(params, (plugin) => (plugin.contracts?.[params.key] ?? []).some((providerId) => hasConfiguredCapabilityProviderSignal({
        plugin,
        key: params.key,
        providerId,
        config: params.config,
        authStore: params.authStore,
    })));
}
/** Checks whether any available plugin exposes env-backed auth for a provider id. */
export function hasSnapshotProviderEnvAvailability(params) {
    return hasAvailableCapabilityPlugin(params, (plugin) => hasNonEmptyManifestEnvCandidate(process.env, manifestPluginSetupProviderEnvVars(plugin, params.providerId)));
}
/** Checks whether a specific provider id is available for a capability contract. */
export function hasSnapshotCapabilityProviderAvailability(params) {
    return hasAvailableCapabilityPlugin(params, (plugin) => {
        if (!plugin.contracts?.[params.key]?.includes(params.providerId)) {
            return false;
        }
        return hasConfiguredCapabilityProviderSignal({
            plugin,
            key: params.key,
            providerId: params.providerId,
            config: params.config,
            authStore: params.authStore,
        });
    });
}
