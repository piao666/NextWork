import { resolvePluginLoadCacheContext } from "./loader-load-context.js";
import { clearPluginRuntimeArtifactResolutionMemo } from "./plugin-runtime-artifact-resolution.js";
import { pluginLoaderCacheState } from "./registry-lifecycle.js";
/** Registry reuse is off for explicit opt-outs and for raw env-substituted config loads. */
export function isPluginRegistryCacheEnabled(options) {
    return options.cache !== false && options.resolveRawConfigEnvVars !== true;
}
export function clearPluginRegistryLoadCache() {
    clearPluginRuntimeArtifactResolutionMemo();
    pluginLoaderCacheState.clearCachedRegistries();
}
export function resolvePluginRegistryLoadCacheKey(options = {}) {
    return resolvePluginLoadCacheContext(options).cacheKey;
}
export function isPluginRegistryLoadInFlight(options = {}) {
    return pluginLoaderCacheState.isLoadInFlight(resolvePluginRegistryLoadCacheKey(options));
}
