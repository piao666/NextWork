// Plugin compatibility registry exposes known plugin compatibility metadata to doctor/update flows.
import { PLUGIN_COMPAT_RECORDS } from "./registry-records.js";
export function listPluginCompatRecords() {
    return PLUGIN_COMPAT_RECORDS;
}
