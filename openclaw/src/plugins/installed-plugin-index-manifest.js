import { pluginCacheExistsSync } from "./plugin-cache-files.js";
/** True when a Claude bundle record omits its optional manifest file. */
export function hasOptionalMissingPluginManifestFile(record) {
    return (record.format === "bundle" &&
        record.bundleFormat === "claude" &&
        !pluginCacheExistsSync(record.manifestPath));
}
