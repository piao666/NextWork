import { refreshPreparedModelRuntimeSnapshots } from "../agents/prepared-model-runtime.js";
import { normalizeAgentId } from "../routing/session-key.js";
/** Returns affected agent ids when every meaningful reload path is agent-entry-local. */
export function resolveReloadAgentIds(changedPaths) {
    if (changedPaths.length === 0) {
        return undefined;
    }
    const agentIds = new Set();
    for (const path of changedPaths) {
        if (path === "meta" || path.startsWith("meta.")) {
            continue;
        }
        const match = /^agents\.entries\.([^.]+)(?:\.|$)/.exec(path);
        if (!match?.[1]) {
            return undefined;
        }
        agentIds.add(normalizeAgentId(match[1]));
    }
    return agentIds.size > 0 ? agentIds : undefined;
}
export function refreshModelRuntimeAfterHotReload(params) {
    return refreshPreparedModelRuntimeSnapshots(params.config, {
        catalogMode: "static",
        ...(params.isPublicationCurrent ? { isPublicationCurrent: params.isPublicationCurrent } : {}),
        allowGatewaySubagentBinding: true,
        ...(params.agentIds ? { agentIds: params.agentIds } : {}),
        ...(params.pluginMetadataSnapshot
            ? { pluginMetadataSnapshot: params.pluginMetadataSnapshot }
            : {}),
    });
}
