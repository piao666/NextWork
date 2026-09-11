/** Lists manifest contribution ids from installed plugin registry snapshots. */
import { listPluginContributionIds, loadPluginRegistrySnapshot, } from "./plugin-registry.js";
/** Lists ids contributed by plugin manifests for one contribution kind. */
function listManifestContributionIds(params) {
    const env = params.env ?? process.env;
    const index = params.index ??
        loadPluginRegistrySnapshot({
            config: params.config,
            workspaceDir: params.workspaceDir,
            env,
            candidates: params.candidates,
            preferPersisted: params.preferPersisted,
        });
    return listPluginContributionIds({
        index,
        contribution: params.contribution,
        config: params.config,
        workspaceDir: params.workspaceDir,
        env,
        includeDisabled: params.includeDisabled,
    });
}
/** Lists channel ids contributed by plugin manifests. */
export function listManifestChannelContributionIds(params = {}) {
    return listManifestContributionIds({
        ...params,
        contribution: "channels",
    });
}
