import { resolveUserPath } from "../utils.js";
import { tryResolveSoleAgentId } from "./agent-scope-config.js";
import { listAgentEntries, resolveAgentWorkspaceDir } from "./agent-scope.js";
/** Lists unique workspace directories for configured agents and the default agent. */
export function listAgentWorkspaceDirs(cfg, env = process.env) {
    const dirs = new Set();
    for (const entry of listAgentEntries(cfg)) {
        dirs.add(resolveAgentWorkspaceDir(cfg, entry.id, env));
    }
    const soleAgentId = tryResolveSoleAgentId(cfg);
    if (soleAgentId) {
        dirs.add(resolveAgentWorkspaceDir(cfg, soleAgentId, env));
    }
    return [...dirs];
}
/** Lists only entry-authored workspace paths without requiring a valid default marker. */
export function listExplicitAgentWorkspaceDirs(cfg) {
    const dirs = new Set();
    for (const entry of listAgentEntries(cfg)) {
        const workspace = typeof entry.workspace === "string" ? entry.workspace.trim() : "";
        if (workspace) {
            dirs.add(resolveUserPath(workspace));
        }
    }
    return [...dirs];
}
