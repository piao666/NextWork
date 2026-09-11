/** Builds and compares installed plugin index records for refresh decisions. */
import { createPluginInstallRecordMap, setPluginInstallRecordMapEntry, } from "../config/plugin-install-record-map.js";
import { clearLoadInstalledPluginIndexInstallRecordsCache, loadInstalledPluginIndexInstallRecords, loadInstalledPluginIndexInstallRecordsSync, readPersistedInstalledPluginIndexInstallRecords, readPersistedInstalledPluginIndexInstallRecordsSync, } from "./installed-plugin-index-record-reader.js";
import { resolveInstalledPluginIndexStorePath } from "./installed-plugin-index-store-path.js";
import { refreshPersistedInstalledPluginIndex, refreshPersistedInstalledPluginIndexSync, refreshPersistedInstalledPluginIndexWithLeaseSync, } from "./installed-plugin-index-store-write.js";
import { recordPluginInstall } from "./installs.js";
export { clearLoadInstalledPluginIndexInstallRecordsCache, loadInstalledPluginIndexInstallRecords, loadInstalledPluginIndexInstallRecordsSync, readPersistedInstalledPluginIndexInstallRecords, readPersistedInstalledPluginIndexInstallRecordsSync, };
/** Config path for legacy plugin install records kept for migration/doctor flows. */
export const PLUGIN_INSTALLS_CONFIG_PATH = ["plugins", "installs"];
/** Resolves the installed plugin index record store path. */
export function resolveInstalledPluginIndexRecordsStorePath(options = {}) {
    return resolveInstalledPluginIndexStorePath(options);
}
/** Refreshes persisted installed plugin index records asynchronously. */
export async function writePersistedInstalledPluginIndexInstallRecords(records, options = {}) {
    await refreshPersistedInstalledPluginIndex({
        ...options,
        reason: "source-changed",
        installRecords: records,
    });
    return resolveInstalledPluginIndexRecordsStorePath(options);
}
/** Refresh persisted install records while holding the plugin lifecycle lease. */
export async function writePersistedInstalledPluginIndexInstallRecordsWithLease(records, options) {
    return refreshPersistedInstalledPluginIndexWithLeaseSync({
        ...options,
        reason: "source-changed",
        installRecords: records,
    });
}
/** Refreshes persisted installed plugin index records synchronously. */
export function writePersistedInstalledPluginIndexInstallRecordsSync(records, options = {}) {
    refreshPersistedInstalledPluginIndexSync({
        ...options,
        reason: "source-changed",
        installRecords: records,
    });
    return resolveInstalledPluginIndexRecordsStorePath(options);
}
/** Returns config with plugin install records attached at the canonical config path. */
export function withPluginInstallRecords(config, records) {
    return {
        ...config,
        plugins: {
            ...config.plugins,
            installs: records,
        },
    };
}
/** Returns config with legacy plugin install records removed. */
export function withoutPluginInstallRecords(config, options = {}) {
    if (!config.plugins?.installs) {
        return config;
    }
    const { installs: _installs, ...plugins } = config.plugins;
    if (Object.keys(plugins).length === 0) {
        if (options.preserveEmptyPlugins) {
            return { ...config, plugins: {} };
        }
        const { plugins: _plugins, ...rest } = config;
        return rest;
    }
    return {
        ...config,
        plugins,
    };
}
/** Applies one install update to an in-memory install record map. */
export function recordPluginInstallInRecords(records, update) {
    return (recordPluginInstall({ plugins: { installs: records } }, update).plugins?.installs ??
        createPluginInstallRecordMap());
}
/** Removes one plugin install record from an in-memory record map. */
export function removePluginInstallRecordFromRecords(records, pluginId) {
    const remaining = createPluginInstallRecordMap();
    for (const [candidateId, record] of Object.entries(records)) {
        if (candidateId !== pluginId) {
            setPluginInstallRecordMapEntry(remaining, candidateId, record);
        }
    }
    return remaining;
}
