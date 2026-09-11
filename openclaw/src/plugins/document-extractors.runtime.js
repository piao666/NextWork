/** Resolves bundled document extractor providers from enabled manifest contracts. */
import { normalizeStringEntries, sortUniqueStrings, } from "@openclaw/normalization-core/string-normalization";
import { resolveEnabledBundledManifestContractPlugins } from "./bundled-manifest-contract-plugins.js";
import { loadBundledDocumentExtractorEntriesFromDir } from "./document-extractor-public-artifacts.js";
import { sortPluginEntriesForAutoDetect } from "./plugin-entry-order.js";
import { createPluginIdScopeSet } from "./plugin-scope.js";
function resolveExplicitAllowedDocumentExtractorPluginIds(params) {
    const allow = params.config?.plugins?.allow;
    if (!Array.isArray(allow) || allow.length === 0) {
        return null;
    }
    const onlyPluginIdSet = createPluginIdScopeSet(params.onlyPluginIds);
    const deniedPluginIds = new Set(params.config?.plugins?.deny ?? []);
    const entries = params.config?.plugins?.entries ?? {};
    return sortUniqueStrings(normalizeStringEntries(allow)
        .filter((pluginId) => !onlyPluginIdSet || onlyPluginIdSet.has(pluginId))
        .filter((pluginId) => !deniedPluginIds.has(pluginId))
        .filter((pluginId) => entries[pluginId]?.enabled !== false));
}
/** Returns enabled document extractors in deterministic auto-detect order. */
export function resolvePluginDocumentExtractors(params) {
    const extractors = [];
    const loadErrors = [];
    const explicitAllowedPluginIds = resolveExplicitAllowedDocumentExtractorPluginIds({
        config: params?.config,
        onlyPluginIds: params?.onlyPluginIds,
    });
    const pluginIds = explicitAllowedPluginIds ??
        resolveEnabledBundledManifestContractPlugins({
            config: params?.config,
            workspaceDir: params?.workspaceDir,
            env: params?.env,
            onlyPluginIds: params?.onlyPluginIds,
            contract: "documentExtractors",
        }).map((plugin) => plugin.id);
    for (const pluginId of pluginIds) {
        let loaded;
        try {
            loaded = loadBundledDocumentExtractorEntriesFromDir({
                dirName: pluginId,
                pluginId,
            });
        }
        catch (error) {
            loadErrors.push(error);
            continue;
        }
        if (loaded) {
            extractors.push(...loaded);
        }
    }
    if (extractors.length === 0 && loadErrors.length > 0) {
        throw new Error("Unable to load document extractor plugins", {
            cause: loadErrors.length === 1 ? loadErrors[0] : new AggregateError(loadErrors),
        });
    }
    return sortPluginEntriesForAutoDetect(extractors);
}
