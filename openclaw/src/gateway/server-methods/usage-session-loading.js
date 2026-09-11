import { expectDefined } from "@openclaw/normalization-core";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { mergeSessionCostSummaryInto } from "../../infra/session-cost-usage-rollup.js";
import { createEmptyCostUsageTotals } from "../../infra/session-cost-usage-totals.js";
import { discoverAllSessions, loadSessionCostSummariesFromCache, } from "../../infra/session-cost-usage.js";
import { normalizeAgentId } from "../../routing/session-key.js";
import { runTasksWithConcurrency } from "../../utils/run-with-concurrency.js";
import { listGatewayAgentsBasic } from "../agent-list.js";
const USAGE_AGENT_LOAD_CONCURRENCY = 12;
export async function runUsageAgentTasks(tasks) {
    const result = await runTasksWithConcurrency({
        tasks,
        limit: USAGE_AGENT_LOAD_CONCURRENCY,
        errorMode: "stop",
    });
    // These fan-outs historically rejected as one unit. Never return partial
    // per-agent usage; successful results retain their input order.
    if (result.hasError) {
        throw result.firstError;
    }
    return result.results;
}
export async function discoverAllSessionsForUsage(params) {
    const requestedAgentId = normalizeOptionalString(params.agentId);
    const agents = requestedAgentId
        ? [{ id: normalizeAgentId(requestedAgentId) }]
        : listGatewayAgentsBasic(params.config).agents;
    const discovered = await runUsageAgentTasks(agents.map((agent) => async () => {
        const agentId = normalizeAgentId(agent.id);
        const sessions = await discoverAllSessions({
            agentId,
            startMs: params.startMs,
            endMs: params.endMs,
            includeFirstUserMessage: false,
        });
        return sessions.map((session) => Object.assign({}, session, { agentId }));
    }));
    return discovered.flat().toSorted((a, b) => b.mtime - a.mtime);
}
export function mergeUsageCacheStatus(target, source) {
    if (!target) {
        return { ...source };
    }
    const statusRank = { fresh: 0, partial: 1, stale: 2, refreshing: 3 };
    return {
        status: statusRank[source.status] > statusRank[target.status] ? source.status : target.status,
        cachedFiles: target.cachedFiles + source.cachedFiles,
        pendingFiles: target.pendingFiles + source.pendingFiles,
        staleFiles: target.staleFiles + source.staleFiles,
        refreshedAt: target.refreshedAt === undefined
            ? source.refreshedAt
            : source.refreshedAt === undefined
                ? target.refreshedAt
                : Math.max(target.refreshedAt, source.refreshedAt),
    };
}
export async function loadUsageSessionSummaries(params) {
    const { entries: mergedEntries, config, startMs, endMs, includeUntimestamped, dayBucket, } = params;
    let cacheStatus;
    const usageByEntryIndex = Array.from({ length: mergedEntries.length }, () => null);
    // Batch all included instances by agent so cache reads do not scale with the row limit.
    const sessionsByAgent = new Map();
    for (const [entryIndex, merged] of mergedEntries.entries()) {
        for (const { sessionId, sessionFile } of merged.instances) {
            const agentSessions = sessionsByAgent.get(merged.agentId) ?? [];
            agentSessions.push({
                entryIndex,
                sessionId,
                sessionFile,
            });
            sessionsByAgent.set(merged.agentId, agentSessions);
        }
    }
    const agentLoads = await runUsageAgentTasks(Array.from(sessionsByAgent.entries()).map(([agentId, agentSessions]) => async () => ({
        agentSessions,
        loaded: await loadSessionCostSummariesFromCache({
            sessions: agentSessions,
            config,
            agentId,
            startMs,
            endMs,
            includeUntimestamped,
            dayBucket,
        }),
    })));
    for (const { agentSessions, loaded } of agentLoads) {
        cacheStatus = mergeUsageCacheStatus(cacheStatus, loaded.cacheStatus);
        for (const [index, summary] of loaded.summaries.entries()) {
            if (!summary) {
                continue;
            }
            const session = expectDefined(agentSessions[index], "agent sessions entry at index");
            const merged = expectDefined(mergedEntries[session.entryIndex], "merged entries entry at session.entry index");
            const usage = usageByEntryIndex[session.entryIndex] ?? createEmptyCostUsageTotals();
            usage.sessionId = merged.sessionId;
            usage.sessionFile = merged.sessionFile;
            mergeSessionCostSummaryInto(usage, summary);
            usageByEntryIndex[session.entryIndex] = usage;
        }
    }
    return { summaries: usageByEntryIndex, cacheStatus };
}
