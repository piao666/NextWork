// Selects the resolved runtime snapshot for agent tool surfaces.
import { getRuntimeConfigSnapshot, getRuntimeConfigSourceSnapshot, selectApplicableRuntimeConfig, } from "../config/config.js";
export function resolveAgentRuntimeToolConfig(inputConfig) {
    const runtimeConfig = getRuntimeConfigSnapshot() ?? undefined;
    if (!runtimeConfig) {
        return inputConfig;
    }
    if (!inputConfig || inputConfig === runtimeConfig) {
        return runtimeConfig;
    }
    const runtimeSourceConfig = getRuntimeConfigSourceSnapshot() ?? undefined;
    // Without source identity, a process-global snapshot must not replace an explicit run config.
    if (!runtimeSourceConfig) {
        return inputConfig;
    }
    return selectApplicableRuntimeConfig({
        inputConfig,
        runtimeConfig,
        runtimeSourceConfig,
    });
}
