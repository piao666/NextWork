// Shares bundled plugin config merge behavior across setup and runtime code.
import { applyMergePatch } from "../config/merge-patch.js";
import { matchRootFileOpenFailure } from "../infra/boundary-file-read.js";
import { isRecord } from "../utils.js";
import { normalizePluginsConfig, resolveEffectivePluginActivationState } from "./config-state.js";
import { parsePluginCacheJson, readPluginCacheFile } from "./plugin-cache-files.js";
import { loadPluginManifestRegistryForPluginRegistry } from "./plugin-registry.js";
export function readBundleJsonObject(params) {
    const file = readPluginCacheFile({
        rootDir: params.rootDir,
        relativePath: params.relativePath,
        rejectHardlinks: true,
        maxBytes: null,
    });
    if (!file.ok && file.failurePhase !== "read") {
        const result = params.onOpenFailure?.(file.failure) ?? { ok: true, raw: {} };
        return result.ok ? result : { ...result, reason: "open" };
    }
    const parsed = file.ok
        ? parsePluginCacheJson(file)
        : { ok: false, error: file.failure.error };
    if (!parsed.ok) {
        return { ok: false, error: `failed to parse ${params.relativePath}: ${String(parsed.error)}` };
    }
    return isRecord(parsed.value)
        ? { ok: true, raw: structuredClone(parsed.value) }
        : { ok: false, error: `${params.relativePath} must contain a JSON object` };
}
export function resolveBundleJsonOpenFailure(params) {
    return matchRootFileOpenFailure(params.failure, {
        path: () => {
            if (params.allowMissing) {
                return { ok: true, raw: {} };
            }
            return { ok: false, error: `unable to read ${params.relativePath}: path` };
        },
        fallback: (failure) => ({
            ok: false,
            error: `unable to read ${params.relativePath}: ${failure.reason}`,
        }),
    });
}
export function inspectBundleServerRuntimeSupport(params) {
    const supportedServerNames = [];
    const unsupportedServerNames = [];
    let hasSupportedServer = false;
    for (const [serverName, server] of Object.entries(params.resolveServers(params.loaded.config))) {
        if (typeof server.command === "string" && server.command.trim().length > 0) {
            hasSupportedServer = true;
            supportedServerNames.push(serverName);
            continue;
        }
        unsupportedServerNames.push(serverName);
    }
    return {
        hasSupportedServer,
        supportedServerNames,
        unsupportedServerNames,
        diagnostics: params.loaded.diagnostics,
    };
}
export function loadEnabledBundleConfig(params) {
    const normalizedPlugins = normalizePluginsConfig(params.cfg?.plugins);
    if (!normalizedPlugins.enabled) {
        return { config: params.createEmptyConfig(), diagnostics: [] };
    }
    const registry = params.manifestRegistry ??
        loadPluginManifestRegistryForPluginRegistry({
            workspaceDir: params.workspaceDir,
            config: params.cfg,
            includeDisabled: true,
        });
    const diagnostics = [];
    let merged = params.createEmptyConfig();
    for (const record of registry.plugins) {
        const canLoadBundle = record.format === "bundle" && Boolean(record.bundleFormat);
        const canLoadNative = record.format !== "bundle" && params.loadNativePluginConfig !== undefined;
        if (!canLoadBundle && !canLoadNative) {
            continue;
        }
        const activationState = resolveEffectivePluginActivationState({
            id: record.id,
            origin: record.origin,
            config: normalizedPlugins,
            rootConfig: params.cfg,
            enabledByDefault: record.enabledByDefault,
        });
        if (!activationState.activated) {
            continue;
        }
        const loaded = canLoadBundle && record.bundleFormat
            ? params.loadBundleConfig({
                pluginId: record.id,
                rootDir: record.rootDir,
                bundleFormat: record.bundleFormat,
            })
            : params.loadNativePluginConfig?.({ record });
        if (!loaded) {
            continue;
        }
        merged = applyMergePatch(merged, loaded.config);
        for (const message of loaded.diagnostics) {
            diagnostics.push(params.createDiagnostic(record.id, message));
        }
    }
    return { config: merged, diagnostics };
}
