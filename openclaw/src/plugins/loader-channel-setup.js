import { isChannelConfigured } from "../config/channel-configured.js";
import { unwrapDefaultModuleExport } from "./module-export.js";
function mergeChannelPluginSection(baseValue, overrideValue) {
    if (baseValue &&
        overrideValue &&
        typeof baseValue === "object" &&
        typeof overrideValue === "object") {
        const merged = {
            ...baseValue,
        };
        for (const [key, value] of Object.entries(overrideValue)) {
            if (value !== undefined) {
                merged[key] = value;
            }
        }
        return {
            ...merged,
        };
    }
    return overrideValue ?? baseValue;
}
export function mergeSetupRuntimeChannelPlugin(runtimePlugin, setupPlugin) {
    return {
        ...runtimePlugin,
        ...setupPlugin,
        meta: mergeChannelPluginSection(runtimePlugin.meta, setupPlugin.meta),
        capabilities: mergeChannelPluginSection(runtimePlugin.capabilities, setupPlugin.capabilities),
        commands: mergeChannelPluginSection(runtimePlugin.commands, setupPlugin.commands),
        doctor: mergeChannelPluginSection(runtimePlugin.doctor, setupPlugin.doctor),
        reload: mergeChannelPluginSection(runtimePlugin.reload, setupPlugin.reload),
        config: mergeChannelPluginSection(runtimePlugin.config, setupPlugin.config),
        setup: mergeChannelPluginSection(runtimePlugin.setup, setupPlugin.setup),
        messaging: mergeChannelPluginSection(runtimePlugin.messaging, setupPlugin.messaging),
        actions: mergeChannelPluginSection(runtimePlugin.actions, setupPlugin.actions),
        secrets: mergeChannelPluginSection(runtimePlugin.secrets, setupPlugin.secrets),
    };
}
export function resolveBundledRuntimeChannelRegistration(moduleExport) {
    const resolved = unwrapDefaultModuleExport(moduleExport);
    if (!resolved || typeof resolved !== "object") {
        return {};
    }
    const entryRecord = resolved;
    if (entryRecord.kind !== "bundled-channel-entry" ||
        typeof entryRecord.id !== "string" ||
        typeof entryRecord.loadChannelPlugin !== "function") {
        return {};
    }
    return {
        id: entryRecord.id,
        loadChannelPlugin: entryRecord.loadChannelPlugin,
        ...(typeof entryRecord.loadChannelSecrets === "function"
            ? {
                loadChannelSecrets: entryRecord.loadChannelSecrets,
            }
            : {}),
        ...(typeof entryRecord.setChannelRuntime === "function"
            ? {
                setChannelRuntime: entryRecord.setChannelRuntime,
            }
            : {}),
    };
}
export function loadBundledRuntimeChannelPlugin(params) {
    if (typeof params.registration.loadChannelPlugin !== "function") {
        return {};
    }
    try {
        const loadedPlugin = params.registration.loadChannelPlugin();
        const loadedSecrets = params.registration.loadChannelSecrets?.();
        if (!loadedPlugin || typeof loadedPlugin !== "object") {
            return {};
        }
        const mergedSecrets = mergeChannelPluginSection(loadedPlugin.secrets, loadedSecrets);
        return {
            plugin: {
                ...loadedPlugin,
                ...(mergedSecrets !== undefined ? { secrets: mergedSecrets } : {}),
            },
        };
    }
    catch (err) {
        return { loadError: err };
    }
}
export function resolveSetupChannelRegistration(moduleExport) {
    const resolved = unwrapDefaultModuleExport(moduleExport);
    if (!resolved || typeof resolved !== "object") {
        return {};
    }
    const setupEntryRecord = resolved;
    if (setupEntryRecord.kind === "bundled-channel-setup-entry" &&
        typeof setupEntryRecord.loadSetupPlugin === "function") {
        try {
            const loadedPlugin = setupEntryRecord.loadSetupPlugin();
            const loadedSecrets = typeof setupEntryRecord.loadSetupSecrets === "function"
                ? setupEntryRecord.loadSetupSecrets()
                : undefined;
            if (loadedPlugin && typeof loadedPlugin === "object") {
                const mergedSecrets = mergeChannelPluginSection(loadedPlugin.secrets, loadedSecrets);
                return {
                    plugin: {
                        ...loadedPlugin,
                        ...(mergedSecrets !== undefined ? { secrets: mergedSecrets } : {}),
                    },
                    usesBundledSetupContract: true,
                    ...(typeof setupEntryRecord.setChannelRuntime === "function"
                        ? {
                            setChannelRuntime: setupEntryRecord.setChannelRuntime,
                        }
                        : {}),
                    ...(typeof setupEntryRecord.registerSetupRuntime === "function"
                        ? {
                            registerSetupRuntime: setupEntryRecord.registerSetupRuntime,
                        }
                        : {}),
                };
            }
        }
        catch (err) {
            return { loadError: err };
        }
    }
    const setup = resolved;
    if (!setup.plugin || typeof setup.plugin !== "object") {
        return {};
    }
    return {
        plugin: setup.plugin,
        ...(typeof setup.setChannelRuntime === "function"
            ? {
                setChannelRuntime: setup.setChannelRuntime,
            }
            : {}),
    };
}
export function shouldLoadChannelPluginInSetupRuntime(params) {
    if (params.channelPluginLoadIntent !== "setup" ||
        !params.setupSource ||
        params.manifestChannels.length === 0) {
        return false;
    }
    return !params.manifestChannels.some((channelId) => isChannelConfigured(params.cfg, channelId, params.env));
}
export function channelPluginIdBelongsToManifest(params) {
    if (!params.channelId) {
        return true;
    }
    return params.channelId === params.pluginId || params.manifestChannels.includes(params.channelId);
}
