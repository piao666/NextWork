import { resolveCronJobEffectiveAgentId } from "../../cron/agent-id.js";
import { normalizeAgentId } from "../../routing/session-key.js";
export function filterCronRunLogJobsByAgent(jobs, agentId, defaultAgentId) {
    if (!agentId) {
        return [...jobs];
    }
    const normalizedAgentId = normalizeAgentId(agentId);
    return jobs.filter((job) => resolveCronJobEffectiveAgentId(job, defaultAgentId) === normalizedAgentId);
}
export function cronRunLogPageFilters(params) {
    return {
        limit: params.limit,
        offset: params.offset,
        statuses: params.statuses,
        status: params.status,
        runId: params.runId,
        deliveryStatuses: params.deliveryStatuses,
        deliveryStatus: params.deliveryStatus,
        query: params.query,
        sortDir: params.sortDir,
    };
}
