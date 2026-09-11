// Bundled-discovery compatibility is machine-owned upgrade state.
import { readConfigMachineState } from "../state/config-machine-state.js";
import { hasActivePluginInstallRoots, resolveActivePluginInstallRoots, } from "./install-root-context.js";
export function readBundledDiscoveryMode(options = {}) {
    const resolvedOptions = options.path || options.database || !hasActivePluginInstallRoots()
        ? options
        : {
            ...options,
            env: {
                ...(options.env ?? process.env),
                OPENCLAW_STATE_DIR: resolveActivePluginInstallRoots(options.env).stateDir,
            },
        };
    const value = readConfigMachineState("plugins.bundledDiscovery", resolvedOptions);
    return value === "compat" || value === "allowlist" ? value : undefined;
}
