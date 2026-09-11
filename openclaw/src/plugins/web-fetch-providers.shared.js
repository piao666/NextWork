import { sortPluginEntriesById, sortPluginEntriesForAutoDetect } from "./plugin-entry-order.js";
import { resolveBundledWebProviderResolutionConfig } from "./web-provider-resolution-shared.js";
export function sortWebFetchProviders(providers) {
    return sortPluginEntriesById(providers);
}
export function sortWebFetchProvidersForAutoDetect(providers) {
    return sortPluginEntriesForAutoDetect(providers);
}
export function resolveBundledWebFetchResolutionConfig(params) {
    return resolveBundledWebProviderResolutionConfig({
        contract: "webFetchProviders",
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env,
        manifestRecords: params.manifestRecords,
    });
}
