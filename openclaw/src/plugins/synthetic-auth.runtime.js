/** Resolves synthetic and external auth provider refs from active runtime state or persisted manifests. */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { loadPluginRegistrySnapshotWithMetadata } from "./plugin-registry.js";
import { getPluginRegistryState } from "./runtime-state.js";
function uniqueProviderRefs(values) {
    const seen = new Set();
    const next = [];
    for (const raw of values) {
        const trimmed = raw.trim();
        const normalized = normalizeProviderId(trimmed);
        if (!trimmed || seen.has(normalized)) {
            continue;
        }
        seen.add(normalized);
        next.push(trimmed);
    }
    return next;
}
function resolveManifestSyntheticAuthProviderRefState(params = {}) {
    if (params.index && (params.registryDiagnostics?.length ?? 0) > 0) {
        return { refs: [], complete: false };
    }
    const result = loadPluginRegistrySnapshotWithMetadata(params);
    if (result.source !== "persisted" && result.source !== "provided") {
        return { refs: [], complete: false };
    }
    return {
        refs: uniqueProviderRefs(result.snapshot.plugins.flatMap((plugin) => plugin.syntheticAuthRefs ?? [])),
        complete: true,
    };
}
/** Lists provider refs that can satisfy synthetic auth profile lookups. */
export function resolveRuntimeSyntheticAuthProviderRefs(params = {}) {
    return resolveRuntimeSyntheticAuthProviderRefState(params).refs;
}
/** Returns synthetic-auth refs plus whether the control-plane data source was complete. */
export function resolveRuntimeSyntheticAuthProviderRefState(params = {}) {
    const registry = getPluginRegistryState()?.activeRegistry;
    if (registry) {
        return {
            refs: uniqueProviderRefs([
                ...registry.plugins.flatMap((plugin) => plugin.syntheticAuthRefs ?? []),
                ...(registry.providers ?? [])
                    .filter((entry) => "resolveSyntheticAuth" in entry.provider &&
                    typeof entry.provider.resolveSyntheticAuth === "function")
                    .map((entry) => entry.provider.id),
                ...registry.cliBackends
                    .filter((entry) => "resolveSyntheticAuth" in entry.backend &&
                    typeof entry.backend.resolveSyntheticAuth === "function")
                    .map((entry) => entry.backend.id),
            ]),
            complete: true,
        };
    }
    return resolveManifestSyntheticAuthProviderRefState(params);
}
