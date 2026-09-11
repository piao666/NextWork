let mutationSequence = 0;
function nextMutationSequence() {
    mutationSequence += 1;
    return mutationSequence;
}
function currentOwner(owners) {
    let current;
    for (const owner of owners) {
        if (!current || owner.sequence > current.sequence) {
            current = owner;
        }
    }
    return current;
}
export function recordRepeatedRequestObservation(activity, owners, params) {
    if (params.observationUnit === "turn") {
        return;
    }
    const owner = currentOwner(owners);
    const runId = params.runId?.trim();
    if (!owner || !runId || owner.runId !== runId) {
        return;
    }
    if (activity.repeatedRequestOwnerRunId !== runId) {
        activity.repeatedRequestOwnerRunId = runId;
        activity.repeatedRequestFirstStartedAt = params.now ?? Date.now();
        activity.repeatedRequestCount = 1;
    }
    else {
        activity.repeatedRequestCount = (activity.repeatedRequestCount ?? 0) + 1;
    }
    activity.repeatedRequestMutationSequence = nextMutationSequence();
}
export function clearRepeatedRequestActivity(activity, params = {}) {
    if (params.runId !== undefined &&
        activity.repeatedRequestOwnerRunId !== undefined &&
        activity.repeatedRequestOwnerRunId !== params.runId) {
        return false;
    }
    const cleared = activity.repeatedRequestCount !== undefined;
    if (!cleared && params.runId !== undefined) {
        return false;
    }
    activity.repeatedRequestOwnerRunId = undefined;
    activity.repeatedRequestFirstStartedAt = undefined;
    activity.repeatedRequestCount = undefined;
    activity.repeatedRequestMutationSequence = nextMutationSequence();
    return cleared;
}
export function mergeRepeatedRequestActivity(target, source) {
    if (source.repeatedRequestMutationSequence === undefined ||
        (target.repeatedRequestMutationSequence ?? 0) >= source.repeatedRequestMutationSequence) {
        return;
    }
    target.repeatedRequestOwnerRunId = source.repeatedRequestOwnerRunId;
    target.repeatedRequestFirstStartedAt = source.repeatedRequestFirstStartedAt;
    target.repeatedRequestCount = source.repeatedRequestCount;
    target.repeatedRequestMutationSequence = source.repeatedRequestMutationSequence;
}
export function resolveRepeatedRequestNoProgressAgeMs(activity, owners, now) {
    const owner = currentOwner(owners);
    if (!owner ||
        owner.runId !== activity.repeatedRequestOwnerRunId ||
        (activity.repeatedRequestCount ?? 0) < 2 ||
        activity.repeatedRequestFirstStartedAt === undefined) {
        return undefined;
    }
    return Math.max(0, now - activity.repeatedRequestFirstStartedAt);
}
