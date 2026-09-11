import { resolveEnabledBundledManifestContractPlugins } from "./bundled-manifest-contract-plugins.js";
import { sortPluginEntriesForAutoDetect } from "./plugin-entry-order.js";
import { loadBundledWebContentExtractorEntriesFromDir } from "./web-content-extractor-public-artifacts.js";
export function resolvePluginWebContentExtractors(params) {
    const extractors = [];
    for (const plugin of resolveEnabledBundledManifestContractPlugins({
        config: params?.config,
        workspaceDir: params?.workspaceDir,
        env: params?.env,
        onlyPluginIds: params?.onlyPluginIds,
        contract: "webContentExtractors",
    })) {
        const loaded = loadBundledWebContentExtractorEntriesFromDir({
            dirName: plugin.id,
            pluginId: plugin.id,
        });
        if (loaded) {
            extractors.push(...loaded);
        }
    }
    return sortPluginEntriesForAutoDetect(extractors);
}
