import { sortPluginEntriesById, sortPluginEntriesForAutoDetect } from "./plugin-entry-order.js";
import { resolveBundledWebProviderResolutionConfig } from "./web-provider-resolution-shared.js";
export function sortWebSearchProviders(providers) {
    return sortPluginEntriesById(providers);
}
export function sortWebSearchProvidersForAutoDetect(providers) {
    return sortPluginEntriesForAutoDetect(providers);
}
export function resolveBundledWebSearchResolutionConfig(params) {
    return resolveBundledWebProviderResolutionConfig({
        contract: "webSearchProviders",
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env,
        manifestRecords: params.manifestRecords,
    });
}
