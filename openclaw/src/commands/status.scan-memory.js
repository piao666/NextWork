// Memory status collection for status scans.
// Runtime memory dependencies stay lazy so status paths without memory avoid loading the search manager.
import { resolveMemorySearchConfig } from "../agents/memory-search.js";
import { createLazyImportLoader } from "../shared/lazy-promise.js";
import { resolveOpenClawAgentSqlitePath } from "../state/openclaw-agent-db.paths.js";
import { resolveSharedMemoryStatusSnapshot, } from "./status.scan.shared.js";
const statusScanDepsRuntimeModuleLoader = createLazyImportLoader(() => import("./status.scan.deps.runtime.js"));
/** Returns the owning agent database path for built-in memory. */
export function resolveDefaultMemoryDatabasePath(agentId) {
    return resolveOpenClawAgentSqlitePath({ agentId });
}
/** Resolves memory index/cache status for the current status scan. */
export async function resolveStatusMemoryStatusSnapshot(params) {
    const { getMemorySearchManager } = await statusScanDepsRuntimeModuleLoader.load();
    return await resolveSharedMemoryStatusSnapshot({
        cfg: params.cfg,
        agentStatus: params.agentStatus,
        memoryPlugin: params.memoryPlugin,
        resolveMemoryConfig: resolveMemorySearchConfig,
        getMemorySearchManager,
        requireDefaultDatabasePath: params.requireDefaultDatabasePath,
    });
}
