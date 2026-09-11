import { isDeliverySuspended } from "./subagent-delivery-state.js";
import { compareSubagentRunGeneration } from "./subagent-run-generation.js";
import { hasSubagentRunEnded, isLiveUnendedSubagentRun } from "./subagent-run-liveness.js";
function resolveControllerSessionKey(entry) {
    return entry.controllerSessionKey?.trim() || entry.requesterSessionKey;
}
function resolveConcurrencyOwnerSessionKey(entry) {
    return entry.collect
        ? entry.swarmRequesterSessionKey?.trim() || resolveControllerSessionKey(entry)
        : resolveControllerSessionKey(entry);
}
function isDeliveryTerminalForRequesterSettle(entry) {
    return (isDeliverySuspended(entry) ||
        entry.delivery?.disposition === "delivered" ||
        entry.delivery?.disposition === "intentional_non_delivery" ||
        entry.delivery?.disposition === "permanent_failure");
}
/** Lists requester-owned runs, optionally scoped to the lifetime of a requester run. */
export function listRunsForRequesterFromRuns(runs, requesterSessionKey, options) {
    const key = requesterSessionKey.trim();
    if (!key) {
        return [];
    }
    const requesterRunId = options?.requesterRunId?.trim();
    const requesterRun = requesterRunId ? runs.get(requesterRunId) : undefined;
    const requesterRunMatchesScope = requesterRun && requesterRun.childSessionKey === key ? requesterRun : undefined;
    // When a requester run is provided, only include children created while that run was active.
    const lowerBound = requesterRunMatchesScope?.execution.startedAt ?? requesterRunMatchesScope?.createdAt;
    const upperBound = requesterRunMatchesScope?.execution.endedAt;
    const results = [];
    for (const entry of runs.values()) {
        if (entry.requesterSessionKey === key &&
            (!options?.requesterAgentId || entry.requesterAgentId === options.requesterAgentId) &&
            (typeof lowerBound !== "number" || entry.createdAt >= lowerBound) &&
            (typeof upperBound !== "number" || entry.createdAt <= upperBound)) {
            results.push(entry);
        }
    }
    return results;
}
/** Lists runs controlled by the normalized controller session key. */
export function listRunsForControllerFromRuns(runs, controllerSessionKey, controllerAgentId) {
    const key = controllerSessionKey.trim();
    const results = [];
    if (!key) {
        return results;
    }
    for (const entry of runs.values()) {
        if (resolveControllerSessionKey(entry) === key &&
            (!controllerAgentId || entry.requesterAgentId === controllerAgentId)) {
            results.push(entry);
        }
    }
    return results;
}
function rememberLatestRunEntry(map, key, entry) {
    const existing = map.get(key);
    if (!existing || compareSubagentRunGeneration(entry, existing) > 0) {
        map.set(key, entry);
    }
}
/** Builds a reusable latest-generation lookup from one registry snapshot. */
export function buildLatestSubagentRunReadIndexFromRuns(runs) {
    const latestRunByChildSessionKey = new Map();
    for (const entry of runs.values()) {
        const childSessionKey = entry.childSessionKey.trim();
        if (!childSessionKey) {
            continue;
        }
        rememberLatestRunEntry(latestRunByChildSessionKey, childSessionKey, entry);
    }
    return {
        getLatestSubagentRun: (childSessionKey) => latestRunByChildSessionKey.get(childSessionKey.trim()) ?? null,
    };
}
/** Builds a read index from snapshot and optional in-memory runs. */
export function buildSubagentRunReadIndexFromRuns(params) {
    const { runs } = params;
    const now = params.now ?? Date.now();
    const inMemoryDisplayByChildSessionKey = new Map();
    const latestSnapshotActiveByChildSessionKey = new Map();
    const latestSnapshotEndedByChildSessionKey = new Map();
    const latestRunsByChildSessionKey = new Map();
    const runsByControllerSessionKey = new Map();
    const latestRunByRequesterAndChildSessionKey = new Map();
    const activeDescendantCountBySessionKey = new Map();
    const pendingDescendantCountBySessionKey = new Map();
    for (const entry of params.inMemoryRuns ?? []) {
        const childSessionKey = entry.childSessionKey.trim();
        if (!childSessionKey) {
            continue;
        }
        rememberLatestRunEntry(inMemoryDisplayByChildSessionKey, childSessionKey, entry);
    }
    for (const [, entry] of runs.entries()) {
        const childSessionKey = entry.childSessionKey.trim();
        const controllerSessionKey = resolveControllerSessionKey(entry);
        if (controllerSessionKey) {
            let controllerRuns = runsByControllerSessionKey.get(controllerSessionKey);
            if (!controllerRuns) {
                controllerRuns = [];
                runsByControllerSessionKey.set(controllerSessionKey, controllerRuns);
            }
            controllerRuns.push(entry);
        }
        if (!childSessionKey) {
            continue;
        }
        const displayRuns = isLiveUnendedSubagentRun(entry, now)
            ? latestSnapshotActiveByChildSessionKey
            : latestSnapshotEndedByChildSessionKey;
        rememberLatestRunEntry(displayRuns, childSessionKey, entry);
        rememberLatestRunEntry(latestRunsByChildSessionKey, childSessionKey, entry);
        const requesterSessionKey = entry.requesterSessionKey;
        if (!requesterSessionKey) {
            continue;
        }
        let latestByChild = latestRunByRequesterAndChildSessionKey.get(requesterSessionKey);
        if (!latestByChild) {
            latestByChild = new Map();
            latestRunByRequesterAndChildSessionKey.set(requesterSessionKey, latestByChild);
        }
        rememberLatestRunEntry(latestByChild, childSessionKey, entry);
    }
    const getDisplaySubagentRun = (childSessionKey) => {
        const key = childSessionKey.trim();
        if (!key) {
            return null;
        }
        return (inMemoryDisplayByChildSessionKey.get(key) ??
            latestSnapshotActiveByChildSessionKey.get(key) ??
            latestSnapshotEndedByChildSessionKey.get(key) ??
            null);
    };
    const forEachDescendantRun = (rootSessionKey, visitor) => {
        const root = rootSessionKey.trim();
        if (!root) {
            return;
        }
        const pending = [root];
        const visited = new Set([root]);
        for (const requester of pending) {
            for (const [childSessionKey, entry] of latestRunByRequesterAndChildSessionKey.get(requester) ?? []) {
                // Only traverse the latest run per child; older retries should not keep descendants alive.
                if (latestRunsByChildSessionKey.get(childSessionKey) !== entry) {
                    continue;
                }
                if (visitor(entry) === true) {
                    return;
                }
                if (visited.has(childSessionKey)) {
                    continue;
                }
                visited.add(childSessionKey);
                pending.push(childSessionKey);
            }
        }
    };
    const countActiveDescendantRuns = (rootSessionKey) => {
        const root = rootSessionKey.trim();
        if (!root) {
            return 0;
        }
        if (activeDescendantCountBySessionKey.has(root)) {
            return activeDescendantCountBySessionKey.get(root) ?? 0;
        }
        let count = 0;
        forEachDescendantRun(root, (entry) => {
            if (isLiveUnendedSubagentRun(entry, now)) {
                count += 1;
            }
        });
        activeDescendantCountBySessionKey.set(root, count);
        return count;
    };
    const countPendingDescendantRunsInternal = (rootSessionKey, options) => {
        const excludedRunId = options?.excludeRunId?.trim();
        let count = 0;
        forEachDescendantRun(rootSessionKey, (entry) => {
            if (entry.runId === excludedRunId) {
                return false;
            }
            const runPending = hasSubagentRunEnded(entry)
                ? typeof entry.cleanupCompletedAt !== "number" &&
                    !(options?.treatSuspendedDeliveryAsSettled === true &&
                        isDeliveryTerminalForRequesterSettle(entry))
                : isLiveUnendedSubagentRun(entry, now);
            if (runPending) {
                count += 1;
                if (options?.stopAtFirst === true) {
                    return true;
                }
            }
            return false;
        });
        return count;
    };
    const countPendingDescendantRuns = (rootSessionKey) => {
        const root = rootSessionKey.trim();
        if (!root) {
            return 0;
        }
        if (pendingDescendantCountBySessionKey.has(root)) {
            return pendingDescendantCountBySessionKey.get(root) ?? 0;
        }
        const count = countPendingDescendantRunsInternal(root);
        pendingDescendantCountBySessionKey.set(root, count);
        return count;
    };
    const hasDescendantRunAwaitingSettle = (rootSessionKey, excludeRunId) => countPendingDescendantRunsInternal(rootSessionKey, {
        excludeRunId,
        treatSuspendedDeliveryAsSettled: true,
        stopAtFirst: true,
    }) > 0;
    const listDescendantRunsForRequester = (rootSessionKey) => {
        const descendants = [];
        forEachDescendantRun(rootSessionKey, (entry) => {
            descendants.push(entry);
        });
        return descendants;
    };
    return {
        getDisplaySubagentRun,
        latestRunsByChildSessionKey,
        countActiveDescendantRuns,
        countPendingDescendantRuns,
        hasDescendantRunAwaitingSettle,
        listDescendantRunsForRequester,
        runsByControllerSessionKey,
    };
}
/**
 * Returns the latest-generation run for a child session.
 *
 * `matches` narrows the candidates before the generation comparison, so callers
 * that own a specific row class (a paused continuation target, say) select the
 * newest row of that class rather than the newest row overall. Without it a
 * sibling registered at a higher generation hides the row the caller owns.
 */
export function getLatestSubagentRunByChildSessionKeyFromRuns(runs, childSessionKey, matches) {
    const key = childSessionKey.trim();
    if (!key) {
        return undefined;
    }
    let latest;
    for (const entry of runs instanceof Map ? runs.values() : runs) {
        if (entry.childSessionKey !== key) {
            continue;
        }
        if (matches && !matches(entry)) {
            continue;
        }
        if (!latest || compareSubagentRunGeneration(entry, latest) > 0) {
            latest = entry;
        }
    }
    return latest;
}
/** Returns whether the latest run for a child session is still live. */
export function isSubagentSessionRunActiveFromRuns(runs, childSessionKey) {
    const latest = getLatestSubagentRunByChildSessionKeyFromRuns(runs, childSessionKey);
    return Boolean(latest && isLiveUnendedSubagentRun(latest));
}
/** Returns the preferred run for a child session, active first then latest ended. */
export function getSubagentRunByChildSessionKeyFromRuns(runs, childSessionKey) {
    const key = childSessionKey.trim();
    if (!key) {
        return null;
    }
    let latestActive = null;
    let latestEnded = null;
    for (const entry of runs.values()) {
        if (entry.childSessionKey !== key) {
            continue;
        }
        if (isLiveUnendedSubagentRun(entry)) {
            if (!latestActive || compareSubagentRunGeneration(entry, latestActive) > 0) {
                latestActive = entry;
            }
            continue;
        }
        if (!latestEnded || compareSubagentRunGeneration(entry, latestEnded) > 0) {
            latestEnded = entry;
        }
    }
    return latestActive ?? latestEnded;
}
/** Resolves the requester and delivery origin for the latest child-session run. */
export function resolveRequesterForChildSessionFromRuns(runs, childSessionKey) {
    const latest = getLatestSubagentRunByChildSessionKeyFromRuns(runs, childSessionKey);
    if (!latest) {
        return null;
    }
    return {
        requesterSessionKey: latest.requesterSessionKey,
        requesterAgentId: latest.requesterAgentId,
        requesterOrigin: latest.requesterOrigin,
    };
}
/** Returns whether post-completion announce should be skipped for a cleaned-up run. */
export function shouldIgnorePostCompletionAnnounceForSessionFromRuns(runs, childSessionKey) {
    const latest = getLatestSubagentRunByChildSessionKeyFromRuns(runs, childSessionKey);
    return Boolean(latest &&
        latest.spawnMode !== "session" &&
        typeof latest.execution.endedAt === "number" &&
        typeof latest.cleanupCompletedAt === "number" &&
        latest.cleanupCompletedAt >= latest.execution.endedAt);
}
/** Counts active direct child runs plus completed children that still have pending descendants. */
export function countActiveRunsForSessionFromRuns(runs, controllerSessionKey, options) {
    const key = controllerSessionKey.trim();
    if (!key) {
        return 0;
    }
    const readIndex = buildSubagentRunReadIndexFromRuns({ runs });
    const latestByChildSessionKey = new Map();
    // Records already carry collect, and spawn admission is not request-hot, so a
    // filtered snapshot is simpler than maintaining a second registry index.
    for (const entry of runs.values()) {
        if (options?.collect !== undefined && (entry.collect === true) !== options.collect) {
            continue;
        }
        if (resolveConcurrencyOwnerSessionKey(entry) !== key) {
            continue;
        }
        if (options?.requesterAgentId && entry.requesterAgentId !== options.requesterAgentId) {
            continue;
        }
        rememberLatestRunEntry(latestByChildSessionKey, entry.childSessionKey, entry);
    }
    let count = 0;
    for (const entry of latestByChildSessionKey.values()) {
        if (isLiveUnendedSubagentRun(entry)) {
            count += 1;
            continue;
        }
        if (readIndex.countPendingDescendantRuns(entry.childSessionKey) > 0) {
            count += 1;
        }
    }
    return count;
}
/** Counts live descendants under a requester/session tree. */
export function countActiveDescendantRunsFromRuns(runs, rootSessionKey) {
    return buildSubagentRunReadIndexFromRuns({ runs }).countActiveDescendantRuns(rootSessionKey);
}
/** Counts descendants that are live or ended but not yet cleaned up. */
export function countPendingDescendantRunsFromRuns(runs, rootSessionKey) {
    return buildSubagentRunReadIndexFromRuns({ runs }).countPendingDescendantRuns(rootSessionKey);
}
/**
 * True when any descendant below a root session has not reached a terminal
 * settle. Differs from the pending count in one way: a run whose final
 * delivery was suspended counts as settled — suspension is terminal for
 * automatic announce retries, so requester-drain decisions must not wait on it.
 */
export function hasDescendantRunAwaitingSettleFromRuns(runs, rootSessionKey, excludeRunId, requesterAgentId) {
    const scopedRuns = requesterAgentId
        ? new Map([...runs].filter(([, entry]) => entry.requesterSessionKey !== rootSessionKey ||
            entry.requesterAgentId === requesterAgentId))
        : runs;
    return buildSubagentRunReadIndexFromRuns({ runs: scopedRuns }).hasDescendantRunAwaitingSettle(rootSessionKey, excludeRunId);
}
/** Lists latest descendant runs under a requester/session tree. */
export function listDescendantRunsForRequesterFromRuns(runs, rootSessionKey) {
    return buildSubagentRunReadIndexFromRuns({ runs }).listDescendantRunsForRequester(rootSessionKey);
}
