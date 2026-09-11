/** Applies manifest-declared model-id normalization policies to provider model refs. */
import { collectManifestModelIdNormalizationPolicies, normalizeProviderModelIdWithPolicies, } from "@openclaw/model-catalog-core/provider-model-id-normalization";
// Snapshot reads go through the registration-slot bridge so this module stays
// off the control-plane/kysely graph; doctor closures cold-load it via
// parseModelRef consumers.
import { getCurrentPluginMetadataSnapshotRuntime, resolvePluginMetadataSnapshotRuntime, } from "./plugin-metadata-snapshot.runtime.js";
import { getActivePluginRegistryWorkspaceDirFromStateCore } from "./runtime-workspace-state.js";
function resolveManifestModelIdNormalizationRecords(params = {}) {
    if (params.plugins) {
        return params.plugins;
    }
    const env = params.env ?? process.env;
    const workspaceDir = params.workspaceDir ?? getActivePluginRegistryWorkspaceDirFromStateCore();
    if (params.config === undefined) {
        const currentSnapshot = getCurrentPluginMetadataSnapshotRuntime({
            env,
            workspaceDir,
            allowWorkspaceScopedSnapshot: true,
            requireDefaultDiscoveryContext: true,
        });
        if (currentSnapshot) {
            return currentSnapshot.plugins;
        }
    }
    const snapshot = resolvePluginMetadataSnapshotRuntime({
        config: params.config ?? {},
        env,
        workspaceDir,
        allowWorkspaceScopedCurrent: true,
    });
    return snapshot?.plugins ?? [];
}
/** Normalizes a provider model id using plugin manifest-declared model-id policies. */
export function normalizeProviderModelIdWithManifest(params) {
    return normalizeProviderModelIdWithPolicies({
        provider: params.provider,
        policies: collectManifestModelIdNormalizationPolicies(resolveManifestModelIdNormalizationRecords(params)),
        context: {
            modelId: params.context.modelId,
        },
    });
}
