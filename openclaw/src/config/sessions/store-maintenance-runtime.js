// Runtime maintenance config reads current config and falls back for narrow helpers/tests.
import { getRuntimeConfig } from "../config.js";
import { resolveMaintenanceConfigFromInput, } from "./store-maintenance.js";
export function resolveMaintenanceConfig() {
    let maintenance;
    try {
        maintenance = getRuntimeConfig().session?.maintenance;
    }
    catch {
        // Config may not be available in narrow test/runtime helpers.
    }
    return resolveMaintenanceConfigFromInput(maintenance);
}
