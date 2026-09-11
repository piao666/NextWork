// Maintains channel catalog entries advertised by plugins.
import { normalizeOptionalString as resolveOptionalString } from "@openclaw/normalization-core/string-coerce";
import { getGatewayPluginMetadataSnapshot } from "./current-plugin-metadata-state.js";
import { discoverOpenClawPlugins } from "./discovery.js";
import { loadInstalledPluginIndexInstallRecordsSync } from "./installed-plugin-index-record-reader.js";
export function listChannelCatalogEntries(params = {}) {
    // Preserve the ledger-read behavior for callers supplying an exact discovery.
    if (params.discovery) {
        resolveInstallRecords(params);
    }
    const snapshot = !params.discovery && !params.installRecords ? getGatewayPluginMetadataSnapshot() : undefined;
    // Keep bundled owners available to callers that exclude untrusted workspace shadows.
    const candidates = snapshot
        ? [
            ...snapshot.plugins,
            ...(snapshot.bundledManifestRegistry?.plugins ?? []).filter((bundled) => snapshot.byPluginId.get(bundled.id)?.rootDir !== bundled.rootDir),
        ]
        : (params.discovery ?? resolveChannelCatalogDiscovery(params)).candidates;
    return candidates.flatMap((candidate) => {
        if (params.origin && candidate.origin !== params.origin) {
            return [];
        }
        const channel = candidate.packageManifest?.channel;
        if (!channel?.id) {
            return [];
        }
        const pluginId = "id" in candidate ? candidate.id : resolveChannelCatalogPluginId(candidate);
        if (!pluginId) {
            return [];
        }
        return [
            {
                pluginId,
                origin: candidate.origin,
                packageName: candidate.packageName,
                workspaceDir: candidate.workspaceDir,
                rootDir: candidate.rootDir,
                channel,
                ...(candidate.packageManifest?.install
                    ? { install: candidate.packageManifest.install }
                    : {}),
            },
        ];
    });
}
function resolveChannelCatalogDiscovery(params) {
    const installRecords = resolveInstallRecords(params);
    return discoverOpenClawPlugins({
        workspaceDir: params.workspaceDir,
        env: params.env,
        extraPaths: params.extraPaths,
        ...(installRecords && Object.keys(installRecords).length > 0 ? { installRecords } : {}),
    });
}
function resolveChannelCatalogPluginId(candidate) {
    return (resolveOptionalString(candidate.bundledManifest?.id) ??
        resolveOptionalString(candidate.bundledManifestId) ??
        resolveOptionalString(candidate.packageManifest?.plugin?.id) ??
        resolveOptionalString(candidate.idHint));
}
function resolveInstallRecords(params) {
    if (params.installRecords || params.origin === "bundled") {
        return params.installRecords;
    }
    try {
        return loadInstalledPluginIndexInstallRecordsSync(params.env ? { env: params.env } : {});
    }
    catch {
        // Failed ledger reads remain retryable within the operation owner.
        return undefined;
    }
}
