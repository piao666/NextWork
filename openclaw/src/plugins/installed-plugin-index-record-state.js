import path from "node:path";
import { safeParseJson } from "@openclaw/normalization-core/json-coercion";
import { inspectPluginInstallRecordMap, } from "../config/plugin-install-record-map.js";
import { readPersistedInstalledPluginIndexRowSync } from "./installed-plugin-index-row.js";
import { resolveInstalledPluginIndexStorePath, } from "./installed-plugin-index-store-path.js";
import { getPluginCache } from "./plugin-cache.js";
function readPersistedInstalledPluginIndexState(options) {
    // The row reader owns unreadable-state failures; never cache them as missing or invalid.
    const row = readPersistedInstalledPluginIndexRowSync(options);
    return row ? { status: "present", value: safeParseJson(row.value_json) } : { status: "missing" };
}
/** Share the SQLite row while validating install records independently from index metadata. */
export function getPersistedInstalledPluginIndexCacheEntry(options) {
    const cache = getPluginCache().persistedInstalledIndex;
    const key = path.resolve(resolveInstalledPluginIndexStorePath(options));
    let entry = cache.get(key);
    if (!entry) {
        entry = { state: readPersistedInstalledPluginIndexState(options) };
        cache.set(key, entry);
    }
    return entry;
}
export function inspectPersistedInstalledPluginIndexInstallRecordsSync(options = {}) {
    const entry = getPersistedInstalledPluginIndexCacheEntry(options);
    if (!entry.records) {
        const state = entry.state;
        // The full index can be invalid while its canonical install ledger remains usable.
        const value = state.status === "present" ? state.value : undefined;
        const records = value?.index
            ?.installRecords;
        entry.records =
            state.status === "missing"
                ? { status: "missing" }
                : records === undefined
                    ? { status: "invalid" }
                    : inspectPluginInstallRecordMap(records);
    }
    return entry.records;
}
