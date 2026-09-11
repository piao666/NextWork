import { isRecord } from "@openclaw/normalization-core/record-coerce";
/** Normalizes plugin config and resolves effective enablement, slots, and activation sources. */
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { resolveMemorySlotDecisionShared, resolvePluginActivationDecisionShared, toPluginActivationState, } from "./config-activation-shared.js";
import { isBundledChannelEnabledByChannelConfig as isBundledChannelEnabledByChannelConfigShared, normalizePluginsConfigWithResolverCore, } from "./config-normalization-shared.js";
import { defaultSlotIdForKey } from "./slots.js";
const BUILT_IN_PLUGIN_ALIAS_FALLBACKS = [
    ["google-gemini-cli", "google"],
    ["minimax-portal", "minimax"],
    ["minimax-portal-auth", "minimax"],
];
const BUILT_IN_PLUGIN_ALIAS_LOOKUP = new Map([
    ...BUILT_IN_PLUGIN_ALIAS_FALLBACKS,
    ...BUILT_IN_PLUGIN_ALIAS_FALLBACKS.map(([, pluginId]) => [pluginId, pluginId]),
]);
/** Normalizes user/config plugin ids into the canonical lowercase key form. */
export function normalizePluginId(id) {
    const normalized = normalizeOptionalLowercaseString(id) ?? "";
    return BUILT_IN_PLUGIN_ALIAS_LOOKUP.get(normalized) ?? normalized;
}
export const normalizePluginsConfig = (config) => {
    return normalizePluginsConfigWithResolverCore(config, normalizePluginId);
};
/** Resolves the enabled plugin selected to own the context-engine slot. */
export function resolveSelectedContextEnginePluginId(config) {
    const plugins = normalizePluginsConfig(config?.plugins);
    return resolveSelectedContextEnginePluginIdFromConfig(plugins, plugins.slots.contextEngine);
}
export function resolveSelectedContextEnginePluginIdFromConfig(plugins, pluginId) {
    if (!plugins.enabled ||
        !pluginId ||
        pluginId === defaultSlotIdForKey("contextEngine") ||
        plugins.deny.includes(pluginId) ||
        plugins.entries[pluginId]?.enabled === false) {
        return undefined;
    }
    return pluginId;
}
/** Canonicalizes one plugin entry and its policy-list ids before a targeted mutation. */
export function normalizePluginTargetConfig(config, pluginId) {
    const normalizedId = normalizePluginId(pluginId);
    const normalized = normalizePluginsConfig(config.plugins);
    const rawEntries = config.plugins?.entries ?? {};
    const hasTargetEntry = Object.keys(rawEntries).some((entryId) => normalizePluginId(entryId) === normalizedId);
    const entries = Object.fromEntries(Object.entries(rawEntries).filter(([entryId]) => normalizePluginId(entryId) !== normalizedId));
    if (hasTargetEntry) {
        const { config: pluginConfig, ...entry } = normalized.entries[normalizedId] ?? {};
        entries[normalizedId] = {
            ...entry,
            ...(isRecord(pluginConfig) ? { config: pluginConfig } : {}),
        };
    }
    return {
        ...config,
        plugins: {
            ...config.plugins,
            ...(Array.isArray(config.plugins?.allow) ? { allow: normalized.allow } : {}),
            ...(Array.isArray(config.plugins?.deny) ? { deny: normalized.deny } : {}),
            entries,
        },
    };
}
export function createPluginActivationSource(params) {
    return {
        plugins: params.plugins ?? normalizePluginsConfig(params.config?.plugins),
        rootConfig: params.config,
    };
}
const hasExplicitMemorySlot = (plugins) => Boolean(plugins?.slots && Object.hasOwn(plugins.slots, "memory"));
const hasExplicitMemoryEntry = (plugins) => Boolean(plugins?.entries && Object.hasOwn(plugins.entries, defaultSlotIdForKey("memory")));
export function hasExplicitPluginConfig(plugins) {
    if (!plugins) {
        return false;
    }
    if (typeof plugins.enabled === "boolean") {
        return true;
    }
    if (Array.isArray(plugins.allow) && plugins.allow.length > 0) {
        return true;
    }
    if (Array.isArray(plugins.deny) && plugins.deny.length > 0) {
        return true;
    }
    if (plugins.load?.paths && Array.isArray(plugins.load.paths) && plugins.load.paths.length > 0) {
        return true;
    }
    if (plugins.slots && Object.keys(plugins.slots).length > 0) {
        return true;
    }
    if (plugins.entries && Object.keys(plugins.entries).length > 0) {
        return true;
    }
    return false;
}
export function applyTestPluginDefaults(cfg, env = process.env) {
    if (!env.VITEST) {
        return cfg;
    }
    const plugins = cfg.plugins;
    const explicitConfig = hasExplicitPluginConfig(plugins);
    if (explicitConfig) {
        if (hasExplicitMemorySlot(plugins) || hasExplicitMemoryEntry(plugins)) {
            return cfg;
        }
        return {
            ...cfg,
            plugins: {
                ...plugins,
                slots: {
                    ...plugins?.slots,
                    memory: "none",
                },
            },
        };
    }
    return {
        ...cfg,
        plugins: {
            ...plugins,
            enabled: false,
            slots: {
                ...plugins?.slots,
                memory: "none",
            },
        },
    };
}
export function isTestDefaultMemorySlotDisabled(cfg, env = process.env) {
    if (!env.VITEST) {
        return false;
    }
    const plugins = cfg.plugins;
    if (hasExplicitMemorySlot(plugins) || hasExplicitMemoryEntry(plugins)) {
        return false;
    }
    return true;
}
export function resolvePluginActivationState(params) {
    return toPluginActivationState(resolvePluginActivationDecisionShared({
        ...params,
        activationSource: params.activationSource ??
            createPluginActivationSource({
                config: params.rootConfig,
                plugins: params.config,
            }),
        allowBundledChannelExplicitBypassesAllowlist: true,
        isBundledChannelEnabledByChannelConfig: isBundledChannelEnabledByChannelConfigShared,
    }));
}
function toEnableStateResult(state) {
    return state.enabled ? { enabled: true } : { enabled: false, reason: state.reason };
}
export const resolveEnableState = (id, origin, config, enabledByDefault) => toEnableStateResult(resolvePluginActivationState({ id, origin, config, enabledByDefault }));
export const resolveEffectiveEnableState = (params) => toEnableStateResult(resolveEffectivePluginActivationState(params));
export function resolveEffectivePluginActivationState(params) {
    return resolvePluginActivationState(params);
}
export function resolveMemorySlotDecision(params) {
    return resolveMemorySlotDecisionShared(params);
}
