import { listAgentIds, resolveAgentWorkspaceDir, resolveDefaultAgentId, } from "../agents/agent-scope.js";
/** Resolves every configured agent workspace while preserving invalid empty-roster failures. */
export function resolveDoctorWorkspaceSuggestionScopes(cfg) {
    const listedAgentIds = listAgentIds(cfg);
    const agentIds = listedAgentIds.length > 0 ? listedAgentIds : [resolveDefaultAgentId(cfg)];
    const labelAgent = agentIds.length > 1;
    return agentIds.map((agentId) => ({
        agentId,
        workspaceDir: resolveAgentWorkspaceDir(cfg, agentId),
        labelAgent,
    }));
}
