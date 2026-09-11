// Resolves bundled plugin source metadata from package manifests.
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { getGatewayPluginMetadataSnapshot } from "./current-plugin-metadata-state.js";
import { discoverOpenClawPlugins } from "./discovery.js";
import { loadPluginManifest } from "./manifest.js";
export function findBundledPluginSourceInMap(params) {
    const targetValue = params.lookup.value.trim();
    if (!targetValue) {
        return undefined;
    }
    if (params.lookup.kind === "pluginId") {
        return params.bundled.get(targetValue);
    }
    for (const source of params.bundled.values()) {
        if ((params.lookup.kind === "npmSpec" && source.npmSpec === targetValue) ||
            (params.lookup.kind === "localPath" &&
                path.resolve(source.localPath) === path.resolve(targetValue))) {
            return source;
        }
    }
    return undefined;
}
export function resolveBundledPluginSources(params) {
    const snapshot = params.discovery ? undefined : getGatewayPluginMetadataSnapshot();
    const sources = snapshot
        ? (snapshot.bundledManifestRegistry?.plugins ?? []).map((manifest) => ({
            candidate: manifest,
            manifest,
        }))
        : (params.discovery ??
            discoverOpenClawPlugins({ workspaceDir: params.workspaceDir, env: params.env })).candidates.flatMap((candidate) => {
            if (candidate.origin !== "bundled") {
                return [];
            }
            const loaded = loadPluginManifest(candidate.rootDir, false);
            return loaded.ok ? [{ candidate, manifest: loaded.manifest }] : [];
        });
    const bundled = new Map();
    for (const { candidate, manifest } of sources) {
        const pluginId = manifest.id;
        if (bundled.has(pluginId)) {
            continue;
        }
        const npmSpec = normalizeOptionalString(candidate.packageManifest?.install?.npmSpec) ||
            normalizeOptionalString(candidate.packageName) ||
            undefined;
        const version = normalizeOptionalString(candidate.packageVersion) ||
            normalizeOptionalString(manifest.version) ||
            undefined;
        bundled.set(pluginId, {
            pluginId,
            localPath: candidate.rootDir,
            npmSpec,
            version,
            ...(isRecord(manifest.configSchema) ? { configSchema: manifest.configSchema } : {}),
            requiresConfig: pluginConfigSchemaHasRequiredFields(manifest.configSchema),
        });
    }
    return bundled;
}
/** Projects bundled sources from the current generation's shared discovery facts. */
export function getProcessBundledPluginSources() {
    return resolveBundledPluginSources({});
}
function pluginConfigSchemaHasRequiredFields(schema) {
    if (!isRecord(schema)) {
        return false;
    }
    const required = schema.required;
    return Array.isArray(required) && required.some((entry) => typeof entry === "string");
}
export function findBundledPluginSource(params) {
    const bundled = resolveBundledPluginSources({
        workspaceDir: params.workspaceDir,
        env: params.env,
    });
    return findBundledPluginSourceInMap({
        bundled,
        lookup: params.lookup,
    });
}
export function resolveBundledPluginInstallCommandHint(params) {
    const bundledSource = findBundledPluginSource({
        lookup: { kind: "pluginId", value: params.pluginId },
        workspaceDir: params.workspaceDir,
        env: params.env,
    });
    if (!bundledSource?.localPath) {
        return null;
    }
    return `openclaw plugins install ${bundledSource.localPath}`;
}
