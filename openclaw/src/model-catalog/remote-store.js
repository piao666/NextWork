import { readConfigMachineState, updateConfigMachineState } from "../state/config-machine-state.js";
const REMOTE_MODEL_CATALOG_STATE_KEY = "modelCatalog.remote";
export function readRemoteModelCatalog(options = {}) {
    const snapshot = readConfigMachineState(REMOTE_MODEL_CATALOG_STATE_KEY, options);
    return snapshot ? { id: 1, ...snapshot } : undefined;
}
export function writeRemoteModelCatalog(row, options = {}) {
    let result = { status: "written" };
    updateConfigMachineState(REMOTE_MODEL_CATALOG_STATE_KEY, (current) => {
        // CLI and Gateway refreshes race across processes; compare inside the write transaction.
        if (current &&
            current.source_url === row.source_url &&
            (current.generated_at > row.generated_at ||
                (current.generated_at === row.generated_at && current.bundle_json !== row.bundle_json))) {
            result = { status: "retained-newer", row: { id: 1, ...current } };
            return current;
        }
        return row;
    }, options);
    return result;
}
export function markRemoteModelCatalogChecked(checkedAt, metadata, options = {}) {
    let matched = false;
    updateConfigMachineState(REMOTE_MODEL_CATALOG_STATE_KEY, (current) => {
        if (!current) {
            return undefined;
        }
        if (current.source_url !== metadata.expected.source_url ||
            current.generated_at !== metadata.expected.generated_at ||
            current.etag !== metadata.expected.etag ||
            current.last_modified !== metadata.expected.last_modified) {
            return current;
        }
        matched = true;
        return {
            ...current,
            checked_at: checkedAt,
            ...(metadata.etag !== undefined ? { etag: metadata.etag } : {}),
            ...(metadata.lastModified !== undefined ? { last_modified: metadata.lastModified } : {}),
        };
    }, options);
    return matched;
}
