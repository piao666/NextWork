import { evaluateRuntimeEligibility, hasBinary, isConfigPathTruthyWithDefaults, } from "../shared/config-eval.js";
import { resolveHookConfig, resolveHookEnableState } from "./policy.js";
const DEFAULT_CONFIG_VALUES = {
    "browser.enabled": true,
    "browser.evaluateEnabled": true,
    "workspace.dir": true,
};
export { hasBinary };
/** Evaluate a config path with hook-specific defaults for legacy runtime requirements. */
export function isHookConfigPathTruthy(config, pathStr) {
    return isConfigPathTruthyWithDefaults(config, pathStr, DEFAULT_CONFIG_VALUES);
}
export { resolveHookConfig };
export function isHookEnvSatisfied(envName, hookConfig) {
    return Boolean(process.env[envName]?.trim() || hookConfig?.env?.[envName]?.trim());
}
function evaluateHookRuntimeEligibility(params) {
    const { entry, config, hookConfig, eligibility } = params;
    const remote = eligibility?.remote;
    // Hook metadata uses the same requirement language as plugins, but hook env
    // can also come from the per-hook config block.
    const base = {
        os: entry.metadata?.os,
        remotePlatforms: remote?.platforms,
        always: entry.metadata?.always,
        requires: entry.metadata?.requires,
        hasRemoteBin: remote?.hasBin,
        hasAnyRemoteBin: remote?.hasAnyBin,
    };
    return evaluateRuntimeEligibility({
        ...base,
        hasBin: hasBinary,
        hasEnv: (envName) => isHookEnvSatisfied(envName, hookConfig),
        isConfigPathTruthy: (configPath) => isHookConfigPathTruthy(config, configPath),
    });
}
/** Return true when a hook passes enable policy and runtime requirements. */
export function shouldIncludeHook(params) {
    const { entry, config, eligibility } = params;
    const hookConfig = resolveHookConfig(config, params.entry.metadata?.hookKey ?? params.entry.hook.name);
    if (!resolveHookEnableState({ entry, config, hookConfig }).enabled) {
        return false;
    }
    return evaluateHookRuntimeEligibility({
        entry,
        config,
        hookConfig,
        eligibility,
    });
}
