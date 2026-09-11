/**
 * Bundled channel package-state probes.
 *
 * Resolves lightweight configured/auth state checkers from package metadata and source overlays.
 */
import path from "node:path";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { normalizeTrimmedStringList } from "@openclaw/normalization-core/string-normalization";
import { formatErrorMessage } from "../../infra/errors.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { isBundledSourceOverlayPath } from "../../plugins/bundled-source-overlays.js";
import { listChannelCatalogEntries, } from "../../plugins/channel-catalog-registry.js";
import { pluginCacheExistsSync } from "../../plugins/plugin-cache-files.js";
import { getCachedPluginModuleLoader } from "../../plugins/plugin-module-loader-cache.js";
import { isSafeChannelEnvVarTriggerName } from "../../secrets/channel-env-var-names.js";
import { loadChannelPluginModule, resolveExistingPluginModulePath } from "./module-loader.js";
/**
 * Metadata keys that can declare a lightweight package-state checker.
 */
const CHANNEL_PACKAGE_STATE_METADATA_KEYS = ["configuredState", "persistedAuthState"];
const log = createSubsystemLogger("channels");
function isSourceModulePath(modulePath) {
    return /\.(?:c|m)?tsx?$/iu.test(modulePath);
}
function loadChannelPackageStateModule(params) {
    try {
        return loadChannelPluginModule(params);
    }
    catch (error) {
        if (!isSourceModulePath(params.modulePath)) {
            throw error;
        }
        // Local source checkers can run through the cached TS loader; built JS
        // paths must still load through the boundary-safe module loader above.
        const loader = getCachedPluginModuleLoader({
            modulePath: params.modulePath,
            rootDir: params.rootDir,
            importerUrl: import.meta.url,
            tryNative: true,
            cacheScopeKey: "channel-package-state",
        });
        return loader(params.modulePath);
    }
}
function hasNonEmptyEnvValue(env, key) {
    if (!env || !isSafeChannelEnvVarTriggerName(key)) {
        return false;
    }
    const normalized = key.trim();
    const value = env[normalized] ?? env[normalized.toUpperCase()];
    return typeof value === "string" && value.trim().length > 0;
}
function resolveSourceBundledPluginRoot(rootDir) {
    const pluginRoot = path.resolve(rootDir);
    const extensionsDir = path.dirname(pluginRoot);
    if (path.basename(extensionsDir) !== "extensions") {
        return null;
    }
    const packageRoot = path.dirname(extensionsDir);
    if (path.basename(packageRoot) === "dist" || path.basename(packageRoot) === "dist-runtime") {
        return null;
    }
    return {
        packageRoot,
        dirName: path.basename(pluginRoot),
    };
}
function isBundledSourceOverlayPluginRoot(rootDir) {
    const pluginRoot = path.resolve(rootDir);
    return (isBundledSourceOverlayPath({ sourcePath: pluginRoot }) ||
        (path.basename(path.dirname(pluginRoot)) === "extensions" &&
            isBundledSourceOverlayPath({ sourcePath: path.dirname(pluginRoot) })));
}
function listBuiltBundledPackageStateModules(params) {
    if (isBundledSourceOverlayPluginRoot(params.rootDir)) {
        // Source overlays intentionally shadow built artifacts; probing dist would
        // mix old built code with the active source overlay.
        return [];
    }
    const sourceRoot = resolveSourceBundledPluginRoot(params.rootDir);
    if (!sourceRoot) {
        return [];
    }
    const locations = [];
    for (const rootDir of [
        path.join(sourceRoot.packageRoot, "dist", "extensions", sourceRoot.dirName),
        path.join(sourceRoot.packageRoot, "dist-runtime", "extensions", sourceRoot.dirName),
    ]) {
        const modulePath = resolveExistingPluginModulePath(rootDir, params.specifier);
        if (pluginCacheExistsSync(modulePath) && !isSourceModulePath(modulePath)) {
            locations.push({ modulePath, rootDir });
        }
    }
    return locations;
}
function resolveChannelPackageStateModuleLocation(params) {
    return {
        modulePath: resolveExistingPluginModulePath(params.entry.rootDir, params.specifier),
        rootDir: params.entry.rootDir,
    };
}
function listChannelPackageStateModuleLocations(params) {
    const source = resolveChannelPackageStateModuleLocation(params);
    // Prefer built bundled artifacts when present so probes match shipped runtime
    // behavior, then fall back to source for local development.
    const built = listBuiltBundledPackageStateModules({
        rootDir: params.entry.rootDir,
        specifier: params.specifier,
    }).filter((location) => location.modulePath !== source.modulePath);
    return [...built, source];
}
function resolveChannelPackageStateMetadata(entry, metadataKey) {
    const metadata = entry.channel[metadataKey];
    if (!metadata || typeof metadata !== "object") {
        return null;
    }
    const specifier = normalizeOptionalString(metadata.specifier) ?? "";
    const exportName = normalizeOptionalString(metadata.exportName) ?? "";
    const envMetadata = "env" in metadata ? metadata.env : undefined;
    const allOf = normalizeTrimmedStringList(envMetadata?.allOf);
    const anyOf = normalizeTrimmedStringList(envMetadata?.anyOf);
    const env = allOf.length > 0 || anyOf.length > 0 ? { allOf, anyOf } : undefined;
    // A checker can be module-backed or env-backed. Ignore empty metadata so
    // catalog entries without usable probes do not appear as state-capable.
    if ((!specifier || !exportName) && !env) {
        return null;
    }
    return {
        ...(specifier ? { specifier } : {}),
        ...(exportName ? { exportName } : {}),
        ...(env ? { env } : {}),
    };
}
function listChannelPackageStateCatalog(metadataKey, discovery) {
    return listChannelCatalogEntries({
        origin: "bundled",
        discovery,
    }).filter((entry) => Boolean(resolveChannelPackageStateMetadata(entry, metadataKey)));
}
function resolveChannelPackageStateChecker(params) {
    const metadata = resolveChannelPackageStateMetadata(params.entry, params.metadataKey);
    if (!metadata) {
        return null;
    }
    if (metadata.env && (!metadata.specifier || !metadata.exportName)) {
        return ({ env }) => {
            const allOf = metadata.env?.allOf ?? [];
            const anyOf = metadata.env?.anyOf ?? [];
            // `allOf` expresses required credentials; `anyOf` expresses alternatives
            // where at least one non-empty value proves package state.
            return (allOf.every((key) => hasNonEmptyEnvValue(env, key)) &&
                (anyOf.length === 0 || anyOf.some((key) => hasNonEmptyEnvValue(env, key))));
        };
    }
    let loadError;
    for (const location of listChannelPackageStateModuleLocations({
        entry: params.entry,
        specifier: metadata.specifier,
    })) {
        try {
            const moduleExport = loadChannelPackageStateModule({
                modulePath: location.modulePath,
                rootDir: location.rootDir,
            });
            const checker = moduleExport[metadata.exportName];
            if (typeof checker !== "function") {
                throw new Error(`missing ${params.metadataKey} export ${metadata.exportName}`);
            }
            return checker;
        }
        catch (error) {
            loadError = error;
        }
    }
    if (loadError) {
        const detail = formatErrorMessage(loadError);
        if (params.emitWarning !== false) {
            log.warn(`[channels] failed to load ${params.metadataKey} checker for ${params.entry.pluginId}: ${detail}`);
        }
        params.onLoadError?.(detail);
    }
    return null;
}
function resolvePackageStateChannelId(entry) {
    return normalizeOptionalString(entry.channel.id);
}
/**
 * Lists bundled channel ids that declare the requested package-state metadata.
 */
export function listBundledChannelIdsForPackageState(metadataKey, discovery) {
    return listChannelPackageStateCatalog(metadataKey, discovery)
        .map((entry) => resolvePackageStateChannelId(entry))
        .filter((channelId) => Boolean(channelId))
        .toSorted((left, right) => left.localeCompare(right));
}
/** Reports declared bundled channel package-state modules that cannot load. */
export function collectBundledChannelPackageStateLoadFailures(discovery) {
    const failures = [];
    for (const metadataKey of CHANNEL_PACKAGE_STATE_METADATA_KEYS) {
        for (const entry of listChannelPackageStateCatalog(metadataKey, discovery)) {
            resolveChannelPackageStateChecker({
                entry,
                emitWarning: false,
                metadataKey,
                onLoadError: (detail) => failures.push({ detail, metadataKey, pluginId: entry.pluginId }),
            });
        }
    }
    return failures;
}
/**
 * Returns whether a bundled channel reports configured/auth package state.
 */
export function hasBundledChannelPackageState(params) {
    const requestedChannelId = normalizeOptionalString(params.channelId);
    const entry = listChannelPackageStateCatalog(params.metadataKey, params.discovery).find((candidate) => resolvePackageStateChannelId(candidate) === requestedChannelId);
    if (!entry) {
        return false;
    }
    return hasChannelPackageState({
        entry,
        metadataKey: params.metadataKey,
        cfg: params.cfg,
        env: params.env,
    });
}
/** Evaluates the exact channel package owner already selected and trusted by its caller. */
export function hasChannelPackageState(params) {
    const checker = resolveChannelPackageStateChecker({
        entry: params.entry,
        metadataKey: params.metadataKey,
    });
    return checker ? checker({ cfg: params.cfg, env: params.env }) : false;
}
