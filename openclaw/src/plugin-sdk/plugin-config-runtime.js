// Plugin config runtime helpers load and normalize plugin-owned configuration at execution time.
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizePluginsConfig, resolveEffectiveEnableState } from "../plugins/config-state.js";
export { normalizePluginsConfig, resolveEffectiveEnableState };
export { mergeDeep } from "../infra/deep-merge.js";
/** Requires an already-resolved runtime config at plugin runtime boundaries. */
export function requireRuntimeConfig(config, context) {
    if (config) {
        return config;
    }
    throw new Error(`${context} requires a resolved runtime config. Load and resolve config at the command or gateway boundary, then pass cfg through the runtime path.`);
}
/** Reads a plugin's object-shaped `plugins.entries[id].config` block from resolved config. */
export function resolvePluginConfigObject(config, pluginId) {
    const pluginConfig = normalizePluginsConfig(config?.plugins).entries[pluginId]?.config;
    return asOptionalRecord(pluginConfig);
}
/** Resolves live plugin config through a loader, falling back to startup config when unavailable. */
export function resolveLivePluginConfigObject(runtimeConfigLoader, pluginId, startupPluginConfig) {
    if (typeof runtimeConfigLoader !== "function") {
        return startupPluginConfig;
    }
    return resolvePluginConfigObject(runtimeConfigLoader(), pluginId);
}
