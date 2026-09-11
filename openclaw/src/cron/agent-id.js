import { normalizeAgentId, parseAgentSessionKey } from "../routing/session-key.js";
export const CRON_AGENT_SELECTION_REQUIRED_MESSAGE = "Agent-less cron job has no resolvable owner. Pass --agent <id> when creating or editing the job, or set agents.defaults.systemAgent.agentId.";
/** Resolves cron ownership: explicit non-blank id, scoped session key, then configured default. */
export function resolveCronJobEffectiveAgentId(job, configuredDefaultAgentId) {
    const agentId = job.agentId?.trim() ||
        parseAgentSessionKey(job.sessionKey)?.agentId ||
        configuredDefaultAgentId?.trim();
    if (!agentId) {
        throw new Error(CRON_AGENT_SELECTION_REQUIRED_MESSAGE);
    }
    return normalizeAgentId(agentId);
}
