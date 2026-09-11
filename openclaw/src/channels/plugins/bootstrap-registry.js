/**
 * Bundled channel bootstrap registry.
 *
 * Provides channel plugin metadata before the full runtime registry is installed.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { getBundledChannelPlugin, getBundledChannelSecrets, getBundledChannelSetupPlugin, getBundledChannelSetupSecrets, } from "./bundled.js";
function resolveBootstrapChannelId(id) {
    return normalizeOptionalString(id) ?? "";
}
function mergePluginSection(runtimeValue, setupValue) {
    if (runtimeValue &&
        setupValue &&
        typeof runtimeValue === "object" &&
        typeof setupValue === "object") {
        // Setup artifacts can add lightweight setup/docs/secrets fields on top of
        // runtime artifacts; undefined setup values should not erase runtime data.
        const merged = {
            ...runtimeValue,
        };
        for (const [key, value] of Object.entries(setupValue)) {
            if (value !== undefined) {
                merged[key] = value;
            }
        }
        return {
            ...merged,
        };
    }
    return setupValue ?? runtimeValue;
}
function mergeBootstrapPlugin(runtimePlugin, setupPlugin) {
    return {
        ...runtimePlugin,
        ...setupPlugin,
        meta: mergePluginSection(runtimePlugin.meta, setupPlugin.meta),
        capabilities: mergePluginSection(runtimePlugin.capabilities, setupPlugin.capabilities),
        commands: mergePluginSection(runtimePlugin.commands, setupPlugin.commands),
        doctor: mergePluginSection(runtimePlugin.doctor, setupPlugin.doctor),
        reload: mergePluginSection(runtimePlugin.reload, setupPlugin.reload),
        config: mergePluginSection(runtimePlugin.config, setupPlugin.config),
        messaging: mergePluginSection(runtimePlugin.messaging, setupPlugin.messaging),
        actions: mergePluginSection(runtimePlugin.actions, setupPlugin.actions),
        secrets: mergePluginSection(runtimePlugin.secrets, setupPlugin.secrets),
    };
}
/**
 * Loads a bundled channel plugin for bootstrap, merging runtime and setup artifacts.
 */
export function getBootstrapChannelPlugin(id) {
    const resolvedId = resolveBootstrapChannelId(id);
    if (!resolvedId) {
        return undefined;
    }
    let runtimePlugin;
    let setupPlugin;
    try {
        runtimePlugin = getBundledChannelPlugin(resolvedId);
        setupPlugin = getBundledChannelSetupPlugin(resolvedId);
    }
    catch {
        // Bootstrap discovery treats broken/missing bundled channel artifacts as
        // absent so install/doctor flows can continue scanning other channels.
        return undefined;
    }
    const merged = runtimePlugin && setupPlugin
        ? mergeBootstrapPlugin(runtimePlugin, setupPlugin)
        : (setupPlugin ?? runtimePlugin);
    return merged;
}
/**
 * Loads bootstrap secret metadata from bundled runtime and setup artifacts.
 */
export function getBootstrapChannelSecrets(id) {
    const resolvedId = resolveBootstrapChannelId(id);
    if (!resolvedId) {
        return undefined;
    }
    try {
        const runtimeSecrets = getBundledChannelSecrets(resolvedId);
        const setupSecrets = getBundledChannelSetupSecrets(resolvedId);
        return mergePluginSection(runtimeSecrets, setupSecrets);
    }
    catch {
        return undefined;
    }
}
