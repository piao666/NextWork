import { writeConfigMachineState } from "../state/config-machine-state.js";
// Maintains config metadata fields written alongside user config.
import { VERSION } from "../version.js";
import { materializeModelPolicyAllowlist } from "./model-policy-allowlist-migration.js";
/** Metadata keys automatically stamped on config writes. */
export const AUTO_MANAGED_CONFIG_META_PATHS = [
    ["meta", "lastTouchedVersion"],
    ["meta", "migrations", "modelPolicyAllowlist"],
];
export function stampConfigWriteMetadata(cfg, _now = new Date().toISOString(), version = VERSION, previousConfig) {
    const migrationStamped = previousConfig === undefined
        ? cfg
        : materializeModelPolicyAllowlist(cfg, previousConfig).config;
    return {
        ...migrationStamped,
        meta: {
            ...migrationStamped.meta,
            lastTouchedVersion: version,
        },
    };
}
/** Persist machine-owned metadata only after the matching config file commit succeeds. */
export function recordConfigWriteMetadata(now = new Date().toISOString(), _version = VERSION) {
    writeConfigMachineState("config.lastTouchedAt", now);
}
