import { formatErrorMessage } from "../infra/errors.js";
import { loadInstalledPluginIndexInstallRecords } from "./installed-plugin-index-records.js";
import { createPluginCache, withPluginCache } from "./plugin-cache.js";
import { tracePluginLifecyclePhaseAsync } from "./plugin-lifecycle-trace.js";
import { refreshPluginRegistry } from "./plugin-registry-refresh.js";
/** Refresh persisted plugin registry and clear runtime discovery after a config mutation. */
export async function refreshPluginRegistryAfterConfigMutation(params) {
    try {
        // Mutations must discover post-write filesystem state without retiring the
        // Gateway's process generation or inheriting its pre-write package facts.
        await withPluginCache(createPluginCache(), async () => {
            const installRecords = params.installRecords ??
                (await tracePluginLifecyclePhaseAsync("install records load", () => loadInstalledPluginIndexInstallRecords(params.env ? { env: params.env } : {}), { command: params.traceCommand ?? "registry-refresh" }));
            await tracePluginLifecyclePhaseAsync("registry refresh", () => refreshPluginRegistry({
                config: params.config,
                reason: params.reason,
                installRecords,
                ...(params.policyPluginIds ? { policyPluginIds: params.policyPluginIds } : {}),
                ...(params.workspaceDir ? { workspaceDir: params.workspaceDir } : {}),
                ...(params.env ? { env: params.env } : {}),
            }), { command: params.traceCommand ?? "registry-refresh", reason: params.reason });
        });
    }
    catch (error) {
        params.logger?.warn?.(`Plugin registry refresh failed: ${formatErrorMessage(error)}`);
    }
    if (params.invalidateRuntimeCache !== false) {
        await invalidatePluginRuntimeDiscoveryAfterConfigMutation(params);
    }
}
export async function invalidatePluginRuntimeDiscoveryAfterConfigMutation(params) {
    try {
        const { clearPluginRegistryLoadCache } = await import("./loader.js");
        clearPluginRegistryLoadCache();
    }
    catch (error) {
        params.logger?.warn?.(`Plugin runtime cache invalidation failed: ${formatErrorMessage(error)}`);
    }
}
