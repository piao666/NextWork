import path from "node:path";
import { isOpenClawOrgNpmSpec } from "../infra/npm-registry-spec.js";
import { resolveUserPath } from "../utils.js";
import { CLAWHUB_INSTALL_ERROR_CODE } from "./clawhub-error-codes.js";
import { normalizePluginsConfig, resolveEffectiveEnableState } from "./config-state.js";
import { getExternalizedBundledPluginLegacyPathSuffix, getExternalizedBundledPluginLookupIds, } from "./externalized-bundled-plugins.js";
import { resolveDefaultPluginExtensionsDir } from "./install-paths.js";
import { resolvePluginInstallDir } from "./install.js";
import { resolvePackageExtensionEntries } from "./manifest.js";
import { validatePackageExtensionEntriesForInstall } from "./package-entry-resolution.js";
import { reconcileRegisteredOpenClawHostLinks } from "./plugin-peer-link.js";
import { resetPluginSlotsToDefaults } from "./slots.js";
import { setPluginEnabledInConfig } from "./toggle-config.js";
export async function hasRunnableInstalledNpmPayload(params) {
    const extensions = resolvePackageExtensionEntries(params.manifest);
    if (extensions.status !== "ok") {
        return false;
    }
    const validation = await validatePackageExtensionEntriesForInstall({
        packageDir: params.installPath,
        extensions: extensions.entries,
        manifest: params.manifest ?? {},
    });
    return validation.ok;
}
export function userPathsEqual(left, right, env = process.env) {
    if (!left || !right) {
        return false;
    }
    return resolveUserPath(left, env) === resolveUserPath(right, env);
}
export function resolveRecordedExtensionsDir(params) {
    const parentDir = path.dirname(params.installPath);
    try {
        const canonicalInstallPath = resolvePluginInstallDir(params.pluginId, parentDir);
        return userPathsEqual(canonicalInstallPath, params.installPath) ? parentDir : undefined;
    }
    catch {
        return undefined;
    }
}
export function buildLoadPathHelpers(existing, env = process.env) {
    let paths = [...existing];
    const resolveSet = () => new Set(paths.map((entry) => resolveUserPath(entry, env)));
    let resolved = resolveSet();
    let changed = false;
    const addPath = (value) => {
        const normalized = resolveUserPath(value, env);
        if (resolved.has(normalized)) {
            return;
        }
        paths.push(value);
        resolved.add(normalized);
        changed = true;
    };
    const removePath = (value) => {
        const normalized = resolveUserPath(value, env);
        if (!resolved.has(normalized)) {
            return;
        }
        paths = paths.filter((entry) => resolveUserPath(entry, env) !== normalized);
        resolved = resolveSet();
        changed = true;
    };
    const removeMatching = (predicate) => {
        const next = paths.filter((entry) => !predicate(entry));
        if (next.length === paths.length) {
            return;
        }
        paths = next;
        resolved = resolveSet();
        changed = true;
    };
    return {
        addPath,
        removePath,
        removeMatching,
        get changed() {
            return changed;
        },
        get paths() {
            return paths;
        },
    };
}
function normalizePathSegment(value) {
    return (value
        ?.trim()
        .replaceAll("\\", "/")
        .replace(/^\/+|\/+$/g, "") ?? "");
}
function pathEndsWithSegment(params) {
    const value = normalizePathSegment(params.value ? resolveUserPath(params.value, params.env) : "");
    const segment = normalizePathSegment(params.segment);
    return Boolean(value && segment && (value === segment || value.endsWith(`/${segment}`)));
}
export function isBridgeBundledPathRecord(params) {
    if (params.record.source !== "path") {
        return false;
    }
    if (params.bundledLocalPath &&
        (userPathsEqual(params.record.sourcePath, params.bundledLocalPath, params.env) ||
            userPathsEqual(params.record.installPath, params.bundledLocalPath, params.env))) {
        return true;
    }
    const bundledPathSuffix = getExternalizedBundledPluginLegacyPathSuffix(params.bridge);
    return (pathEndsWithSegment({
        value: params.record.sourcePath,
        segment: bundledPathSuffix,
        env: params.env,
    }) ||
        pathEndsWithSegment({
            value: params.record.installPath,
            segment: bundledPathSuffix,
            env: params.env,
        }));
}
export function removeBridgeBundledLoadPaths(params) {
    const bundledPathSuffix = getExternalizedBundledPluginLegacyPathSuffix(params.bridge);
    params.loadPaths.removeMatching((entry) => pathEndsWithSegment({
        value: entry,
        segment: bundledPathSuffix,
        env: params.env,
    }));
}
export function resolveBridgeInstallRecord(params) {
    for (const pluginId of getExternalizedBundledPluginLookupIds(params.bridge)) {
        if (!Object.hasOwn(params.installs, pluginId)) {
            continue;
        }
        const record = params.installs[pluginId];
        if (record) {
            return { pluginId, record };
        }
    }
    return undefined;
}
function isBridgeChannelEnabledByConfig(params) {
    const channels = params.config.channels;
    if (!channels || typeof channels !== "object" || Array.isArray(channels)) {
        return false;
    }
    for (const channelId of params.bridge.channelIds ?? []) {
        const entry = channels[channelId];
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            continue;
        }
        if (Object.is(entry.enabled, true)) {
            return true;
        }
    }
    return false;
}
export function isExternalizedBundledPluginEnabled(params) {
    const normalized = normalizePluginsConfig(params.config.plugins);
    if (!normalized.enabled) {
        return false;
    }
    const pluginIds = getExternalizedBundledPluginLookupIds(params.bridge);
    if (pluginIds.some((pluginId) => normalized.deny.includes(pluginId) ||
        Object.is(normalized.entries[pluginId]?.enabled, false))) {
        return false;
    }
    for (const pluginId of pluginIds) {
        if (resolveEffectiveEnableState({
            id: pluginId,
            origin: "bundled",
            config: normalized,
            rootConfig: params.config,
            enabledByDefault: params.bridge.enabledByDefault,
        }).enabled) {
            return true;
        }
    }
    if (isBridgeChannelEnabledByConfig(params)) {
        return true;
    }
    return false;
}
export function shouldFallbackClawHubBridgeToNpm(params) {
    if (!isOpenClawOrgNpmSpec(params.npmSpec)) {
        return false;
    }
    return (params.result.code === CLAWHUB_INSTALL_ERROR_CODE.PACKAGE_NOT_FOUND ||
        params.result.code === CLAWHUB_INSTALL_ERROR_CODE.VERSION_NOT_FOUND ||
        params.result.code === CLAWHUB_INSTALL_ERROR_CODE.ARTIFACT_DOWNLOAD_UNAVAILABLE ||
        params.result.code === CLAWHUB_INSTALL_ERROR_CODE.ARTIFACT_UNAVAILABLE);
}
function replacePluginIdInList(entries, fromId, toId) {
    if (!entries || entries.length === 0 || fromId === toId || !entries.includes(fromId)) {
        return entries;
    }
    const next = [];
    for (const entry of entries) {
        const value = entry === fromId ? toId : entry;
        if (!next.includes(value)) {
            next.push(value);
        }
    }
    return next;
}
export function migratePluginConfigId(cfg, fromId, toId) {
    const plugins = cfg.plugins;
    if (fromId === toId || !plugins) {
        return cfg;
    }
    let nextPlugins = plugins;
    const ensureNextPlugins = () => {
        if (nextPlugins === plugins) {
            nextPlugins = { ...plugins };
        }
        return nextPlugins;
    };
    const installs = plugins.installs;
    if (installs && Object.hasOwn(installs, fromId)) {
        const record = installs[fromId];
        const nextInstalls = { ...installs };
        if (record && !Object.hasOwn(installs, toId)) {
            // Plugin ids are record keys; define data properties so "__proto__" cannot invoke its setter.
            Object.defineProperty(nextInstalls, toId, {
                configurable: true,
                enumerable: true,
                value: record,
                writable: true,
            });
        }
        delete nextInstalls[fromId];
        ensureNextPlugins().installs = nextInstalls;
    }
    const entries = plugins.entries;
    if (entries && Object.hasOwn(entries, fromId)) {
        const entry = entries[fromId];
        const existingEntry = Object.hasOwn(entries, toId) ? entries[toId] : undefined;
        const nextEntries = { ...entries };
        if (entry) {
            Object.defineProperty(nextEntries, toId, {
                configurable: true,
                enumerable: true,
                value: existingEntry
                    ? {
                        ...entry,
                        ...existingEntry,
                    }
                    : entry,
                writable: true,
            });
        }
        delete nextEntries[fromId];
        ensureNextPlugins().entries = nextEntries;
    }
    const allow = replacePluginIdInList(plugins.allow, fromId, toId);
    if (allow !== plugins.allow) {
        ensureNextPlugins().allow = allow;
    }
    const deny = replacePluginIdInList(plugins.deny, fromId, toId);
    if (deny !== plugins.deny) {
        ensureNextPlugins().deny = deny;
    }
    const slots = plugins.slots;
    if (slots?.memory === fromId || slots?.contextEngine === fromId) {
        ensureNextPlugins().slots = {
            ...slots,
            ...(slots.memory === fromId ? { memory: toId } : {}),
            ...(slots.contextEngine === fromId ? { contextEngine: toId } : {}),
        };
    }
    return nextPlugins === plugins ? cfg : { ...cfg, plugins: nextPlugins };
}
export function withoutPluginInstallRecord(cfg, pluginId) {
    const installs = cfg.plugins?.installs;
    if (!installs || !Object.hasOwn(installs, pluginId)) {
        return cfg;
    }
    const { [pluginId]: _removed, ...nextInstalls } = installs;
    return {
        ...cfg,
        plugins: {
            ...cfg.plugins,
            installs: nextInstalls,
        },
    };
}
export function disablePluginAfterUpdateFailure(config, pluginId) {
    const disabled = setPluginEnabledInConfig(config, pluginId, false, {
        updateChannelConfig: false,
    });
    const pluginsConfig = disabled.plugins ?? {};
    return {
        ...disabled,
        plugins: {
            ...pluginsConfig,
            // Failed updates are reversible activation changes; only explicit uninstall removes trust policy.
            slots: resetPluginSlotsToDefaults(pluginsConfig.slots, pluginId),
        },
    };
}
/** Repairs a legacy npm-owned extensions-root host without reinstalling its package. */
export async function repairRegisteredOpenClawHostLink(params) {
    const result = await reconcileRegisteredOpenClawHostLinks({
        installRecords: { [params.pluginId]: params.record },
        extensionsDir: resolveDefaultPluginExtensionsDir(),
        mode: "repair",
        logger: params.logger,
    });
    return result.repaired > 0;
}
export async function repairOpenClawPeerLinksForNpmInstalls(params) {
    const result = await reconcileRegisteredOpenClawHostLinks({
        installRecords: params.config.plugins?.installs ?? {},
        extensionsDir: resolveDefaultPluginExtensionsDir(),
        mode: "repair",
        logger: params.logger,
        onPackageReadError: (error, packageDir) => {
            params.logger.warn?.(`Could not repair openclaw peer link at ${packageDir}: ${String(error)}`);
        },
    });
    return result.repaired > 0;
}
