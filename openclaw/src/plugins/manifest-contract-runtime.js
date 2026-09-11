// Resolves manifest contracts into runtime-facing plugin capabilities.
import { sortUniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { hasManifestContractValue, listAvailableManifestContractPlugins, } from "./manifest-contract-eligibility.js";
import { loadPluginMetadataSnapshot } from "./plugin-metadata-snapshot.js";
export function resolveManifestContractRuntimePluginResolution(params) {
    const snapshot = loadPluginMetadataSnapshot({
        config: params.cfg ?? {},
        env: process.env,
    });
    const allContractPlugins = snapshot.plugins.filter((plugin) => hasManifestContractValue({
        plugin,
        contract: params.contract,
        value: params.value,
    }));
    const bundledCompatPluginIds = allContractPlugins
        .filter((plugin) => plugin.origin === "bundled")
        .map((plugin) => plugin.id);
    const pluginIds = listAvailableManifestContractPlugins({
        snapshot: { index: snapshot.index, plugins: allContractPlugins },
        contract: params.contract,
        value: params.value,
        config: params.cfg,
    }).map((plugin) => plugin.id);
    return {
        pluginIds: sortUniqueStrings(pluginIds),
        bundledCompatPluginIds: sortUniqueStrings(bundledCompatPluginIds),
    };
}
