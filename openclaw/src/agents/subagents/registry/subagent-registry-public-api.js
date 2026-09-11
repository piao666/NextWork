import { ackLeasedAgentSteeringItemsFromSubagentRuns, leasePendingAgentSteeringItemsFromSubagentRuns, releaseLeasedAgentSteeringItemsFromSubagentRuns, } from "../../agent-steering-queue.js";
import { getSubagentRunsForChildSession } from "./subagent-registry-memory.js";
import { countActiveRunsForSessionFromRuns, getLatestSubagentRunByChildSessionKeyFromRuns, } from "./subagent-registry-queries.js";
import { markRequesterTurnYieldedInRuns } from "./subagent-registry-requester-yield.js";
import { getSubagentRunsSnapshotForRead } from "./subagent-registry-state.js";
export function createSubagentRegistryPublicApi(config) {
    const { runs, persist, persistOrThrow, restoreOnce, startAnnounceCleanup, settleRequesterTurn } = config;
    const readRuns = () => getSubagentRunsSnapshotForRead(runs);
    const findRunById = (records, runId) => records.get(runId) ?? [...records.values()].find((entry) => entry.swarmRunId === runId);
    function leasePendingAgentSteeringItems(params) {
        restoreOnce();
        const leased = leasePendingAgentSteeringItemsFromSubagentRuns({ ...params, runs });
        if (leased) {
            persist(...leased.runIds);
        }
        return leased;
    }
    function ackPendingAgentSteeringItems(params) {
        const updated = ackLeasedAgentSteeringItemsFromSubagentRuns({ ...params, runs });
        if (updated > 0) {
            persist(...params.runIds);
            for (const runId of params.runIds) {
                const entry = runs.get(runId);
                if (!entry || typeof entry.cleanupCompletedAt === "number") {
                    continue;
                }
                entry.cleanupHandled = false;
                startAnnounceCleanup(runId, entry);
            }
        }
        return updated;
    }
    function releasePendingAgentSteeringItems(params) {
        const updated = releaseLeasedAgentSteeringItemsFromSubagentRuns({ ...params, runs });
        if (updated > 0) {
            persist(...params.runIds);
        }
        return updated;
    }
    function getSubagentRunByRunId(runId) {
        return findRunById(readRuns(), runId.trim());
    }
    function getSubagentRunsByRunIds(runIds) {
        const byId = new Map();
        for (const entry of readRuns().values()) {
            byId.set(entry.runId, entry);
            if (entry.swarmRunId) {
                byId.set(entry.swarmRunId, entry);
            }
        }
        return {
            entries: new Map(runIds.flatMap((runId) => {
                const entry = byId.get(runId.trim());
                return entry ? [[runId, entry]] : [];
            })),
        };
    }
    function completeCollectorLaunchCleanup(runId) {
        const entry = findRunById(runs, runId.trim());
        if (!entry?.collectorLaunchCleanupPending) {
            return;
        }
        entry.collectorLaunchCleanupPending = false;
        entry.cleanupCompletedAt = Date.now();
        entry.contextEngineCleanupCompletedAt ??= entry.cleanupCompletedAt;
        persist(entry.runId);
    }
    function recordSwarmStructuredOutput(identity, state) {
        const runId = identity.runId?.trim();
        const childSessionKey = identity.childSessionKey?.trim();
        const entry = (runId ? findRunById(runs, runId) : undefined) ??
            (childSessionKey
                ? getLatestSubagentRunByChildSessionKeyFromRuns(getSubagentRunsForChildSession(childSessionKey), childSessionKey)
                : undefined);
        if (!entry?.collect || entry.collectorCompletion) {
            throw new Error("collector run is unavailable");
        }
        const previous = entry.structuredOutput;
        entry.structuredOutput = structuredClone(state);
        try {
            persistOrThrow(entry.runId);
        }
        catch (error) {
            entry.structuredOutput = previous;
            throw error;
        }
    }
    function listSwarmRunsForGroup(groupId, requesterSessionKey, requesterAgentId) {
        const key = groupId.trim();
        const requesterKey = requesterSessionKey?.trim();
        return [...readRuns().values()].filter((entry) => entry.collect === true &&
            entry.groupId === key &&
            (!requesterKey ||
                (entry.swarmRequesterSessionKey ?? entry.requesterSessionKey) === requesterKey) &&
            (!requesterAgentId || entry.requesterAgentId === requesterAgentId));
    }
    /** Resolve a collector reserved by a replay-safe host bridge request. */
    function getSwarmRunByLaunchReplayKey(replayKey, requesterSessionKey, requesterAgentId) {
        const key = replayKey.trim();
        const requesterKey = requesterSessionKey?.trim();
        if (!key) {
            return undefined;
        }
        return [...readRuns().values()].find((entry) => entry.collect === true &&
            entry.swarmLaunchReplayKey === key &&
            (!requesterKey ||
                (entry.swarmRequesterSessionKey ?? entry.requesterSessionKey) === requesterKey) &&
            (!requesterAgentId || entry.requesterAgentId === requesterAgentId));
    }
    function countActiveRunsForSession(requesterSessionKey, options) {
        return countActiveRunsForSessionFromRuns(readRuns(), requesterSessionKey, options);
    }
    /** Records sessions_yield before the active requester run is aborted. */
    function markRequesterTurnYielded(params) {
        restoreOnce();
        return markRequesterTurnYieldedInRuns({
            ...params,
            runs,
            persistOrThrow,
        });
    }
    return {
        leasePendingAgentSteeringItems,
        ackPendingAgentSteeringItems,
        releasePendingAgentSteeringItems,
        getSubagentRunByRunId,
        getSubagentRunsByRunIds,
        completeCollectorLaunchCleanup,
        recordSwarmStructuredOutput,
        listSwarmRunsForGroup,
        getSwarmRunByLaunchReplayKey,
        countActiveRunsForSession,
        settleRequesterAfterSessionSpawns: settleRequesterTurn,
        markRequesterTurnYielded,
    };
}
