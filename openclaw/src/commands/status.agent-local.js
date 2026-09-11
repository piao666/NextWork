// Reads local agent/session state for status output.
// This never contacts the gateway; it inspects configured agents and their read-only session stores.
import path from "node:path";
import { resolveAgentWorkspaceDir } from "../agents/agent-scope.js";
import { listGatewayAgentsBasic } from "../gateway/agent-list.js";
import { pathExists } from "../infra/fs-safe.js";
import { readStatusSessionStores } from "../status/session-stores.js";
/** Returns per-agent local workspace, bootstrap, session count, and last activity status. */
export async function getAgentLocalStatuses(cfg) {
    const agentList = listGatewayAgentsBasic(cfg);
    const now = Date.now();
    const sessionStores = readStatusSessionStores(cfg, agentList.agents);
    const statuses = [];
    for (const { agent, path: sessionsPath, sessions } of sessionStores.byAgent) {
        const agentId = agent.id;
        const workspaceDir = (() => {
            try {
                return resolveAgentWorkspaceDir(cfg, agentId);
            }
            catch {
                // A malformed workspace setting should not prevent status from showing other agents.
                return null;
            }
        })();
        const bootstrapPath = workspaceDir != null ? path.join(workspaceDir, "BOOTSTRAP.md") : null;
        const bootstrapPending = bootstrapPath != null ? await pathExists(bootstrapPath) : null;
        const lastUpdatedAt = sessions.reduce((max, session) => Math.max(max, session.entry.updatedAt ?? 0), 0);
        const resolvedLastUpdatedAt = lastUpdatedAt > 0 ? lastUpdatedAt : null;
        const lastActiveAgeMs = resolvedLastUpdatedAt ? now - resolvedLastUpdatedAt : null;
        statuses.push({
            id: agentId,
            name: agent.name,
            workspaceDir,
            bootstrapPending,
            sessionsPath,
            sessionsCount: sessions.length,
            lastUpdatedAt: resolvedLastUpdatedAt,
            lastActiveAgeMs,
        });
    }
    const bootstrapPendingCount = statuses.reduce((sum, s) => sum + (s.bootstrapPending ? 1 : 0), 0);
    return {
        // The gateway keeps a projected first id for wire compatibility. Local status must
        // preserve the selection state so read-only consumers never treat that id as an owner.
        defaultId: agentList.selectionRequired ? null : agentList.defaultId,
        ownership: agentList.ownership ?? (agentList.selectionRequired === true ? "explicit" : "sole"),
        selectionRequired: agentList.selectionRequired === true,
        agents: statuses,
        totalSessions: sessionStores.sessions.length,
        bootstrapPendingCount,
    };
}
