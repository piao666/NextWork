/** Loads bundled channel config schema metadata from source or public surface modules. */
import path from "node:path";
import { buildChannelConfigSchema, buildJsonChannelConfigSchema, } from "../channels/plugins/config-schema.js";
import { normalizeBundledPluginStringList, trimBundledPluginString, } from "./bundled-plugin-scan.js";
import { pluginCacheExistsSync } from "./plugin-cache-files.js";
import { getCachedPluginModuleLoader } from "./plugin-module-loader-cache.js";
import { PUBLIC_SURFACE_SOURCE_EXTENSIONS } from "./public-surface-runtime.js";
const SOURCE_CONFIG_SCHEMA_CANDIDATES = [
    path.join("src", "config-schema.ts"),
    path.join("src", "config-schema.js"),
    path.join("src", "config-schema.mts"),
    path.join("src", "config-schema.mjs"),
    path.join("src", "config-schema.cts"),
    path.join("src", "config-schema.cjs"),
];
const PUBLIC_CONFIG_SURFACE_BASENAMES = ["channel-config-api"];
function isBuiltChannelConfigSchema(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const candidate = value;
    return Boolean(candidate.schema && typeof candidate.schema === "object");
}
function isJsonSchemaConfigSurface(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const candidate = value;
    if (typeof candidate.safeParse === "function" || typeof candidate.toJSONSchema === "function") {
        return false;
    }
    return (typeof candidate.type === "string" ||
        Array.isArray(candidate.anyOf) ||
        Array.isArray(candidate.oneOf) ||
        Array.isArray(candidate.allOf) ||
        Array.isArray(candidate.enum) ||
        Object.hasOwn(candidate, "const"));
}
function resolveConfigSchemaExport(imported) {
    for (const [name, value] of Object.entries(imported)) {
        if (name.endsWith("ChannelConfigSchema") && isBuiltChannelConfigSchema(value)) {
            return value;
        }
    }
    for (const [name, value] of Object.entries(imported)) {
        if (!name.endsWith("ConfigSchema") || name.endsWith("AccountConfigSchema")) {
            continue;
        }
        if (isBuiltChannelConfigSchema(value)) {
            return value;
        }
        if (isJsonSchemaConfigSurface(value)) {
            return buildJsonChannelConfigSchema(value);
        }
        if (value && typeof value === "object") {
            return buildChannelConfigSchema(value);
        }
    }
    for (const value of Object.values(imported)) {
        if (isBuiltChannelConfigSchema(value)) {
            return value;
        }
    }
    return null;
}
function getModuleLoader(modulePath, rootDir) {
    return getCachedPluginModuleLoader({
        modulePath,
        rootDir,
        importerUrl: import.meta.url,
        preferBuiltDist: true,
        loaderFilename: import.meta.url,
    });
}
function resolveChannelConfigSchemaModulePath(pluginDir) {
    for (const relativePath of SOURCE_CONFIG_SCHEMA_CANDIDATES) {
        const candidate = path.join(pluginDir, relativePath);
        if (pluginCacheExistsSync(candidate)) {
            return candidate;
        }
    }
    for (const basename of PUBLIC_CONFIG_SURFACE_BASENAMES) {
        for (const extension of PUBLIC_SURFACE_SOURCE_EXTENSIONS) {
            const candidate = path.join(pluginDir, `${basename}${extension}`);
            if (pluginCacheExistsSync(candidate)) {
                return candidate;
            }
        }
    }
    return undefined;
}
function loadChannelConfigSurfaceModuleSync(modulePath, rootDir) {
    try {
        const imported = getModuleLoader(modulePath, rootDir)(modulePath);
        return resolveConfigSchemaExport(imported);
    }
    catch {
        return null;
    }
}
function resolvePackageChannelMeta(packageManifest, channelId) {
    const channelMeta = packageManifest?.channel;
    return channelMeta?.id?.trim() === channelId ? channelMeta : undefined;
}
export function collectBundledChannelConfigsCore(params) {
    const channelIds = normalizeBundledPluginStringList(params.manifest.channels);
    const existingChannelConfigs = params.manifest.channelConfigs && Object.keys(params.manifest.channelConfigs).length > 0
        ? { ...params.manifest.channelConfigs }
        : {};
    if (channelIds.length === 0) {
        return Object.keys(existingChannelConfigs).length > 0 ? existingChannelConfigs : undefined;
    }
    const surfaceModulePath = resolveChannelConfigSchemaModulePath(params.pluginDir);
    const surface = surfaceModulePath
        ? loadChannelConfigSurfaceModuleSync(surfaceModulePath, params.pluginDir)
        : null;
    for (const channelId of channelIds) {
        const existing = existingChannelConfigs[channelId];
        const channelMeta = resolvePackageChannelMeta(params.packageManifest, channelId);
        const preferOver = normalizeBundledPluginStringList(channelMeta?.preferOver);
        const uiHints = surface?.uiHints || existing?.uiHints
            ? {
                ...(surface?.uiHints && Object.keys(surface.uiHints).length > 0 ? surface.uiHints : {}),
                ...(existing?.uiHints && Object.keys(existing.uiHints).length > 0
                    ? existing.uiHints
                    : {}),
            }
            : undefined;
        if (!surface?.schema && !existing?.schema) {
            continue;
        }
        existingChannelConfigs[channelId] = {
            schema: surface?.schema ?? existing?.schema ?? {},
            ...(uiHints && Object.keys(uiHints).length > 0 ? { uiHints } : {}),
            ...((surface?.runtime ?? existing?.runtime)
                ? { runtime: surface?.runtime ?? existing?.runtime }
                : {}),
            ...((trimBundledPluginString(existing?.label) ?? trimBundledPluginString(channelMeta?.label))
                ? {
                    label: trimBundledPluginString(existing?.label) ??
                        trimBundledPluginString(channelMeta?.label),
                }
                : {}),
            ...((trimBundledPluginString(existing?.description) ??
                trimBundledPluginString(channelMeta?.blurb))
                ? {
                    description: trimBundledPluginString(existing?.description) ??
                        trimBundledPluginString(channelMeta?.blurb),
                }
                : {}),
            ...(existing?.preferOver?.length
                ? { preferOver: existing.preferOver }
                : preferOver.length > 0
                    ? { preferOver }
                    : {}),
            ...((existing?.commands ?? channelMeta?.commands)
                ? { commands: existing?.commands ?? channelMeta?.commands }
                : {}),
        };
    }
    return Object.keys(existingChannelConfigs).length > 0 ? existingChannelConfigs : undefined;
}
