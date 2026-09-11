export function createDiagnosticEmbeddedRunIndex(runIdIndex) {
    const remove = (activity, workKey) => {
        const embeddedRun = activity.activeEmbeddedRuns.get(workKey);
        if (!embeddedRun) {
            return undefined;
        }
        activity.activeEmbeddedRuns.delete(workKey);
        const runIdStillActive = Array.from(activity.activeEmbeddedRuns.values()).some((candidate) => candidate.runId === embeddedRun.runId);
        if (!runIdStillActive && runIdIndex.get(embeddedRun.runId) === activity) {
            runIdIndex.delete(embeddedRun.runId);
        }
        return embeddedRun;
    };
    const clear = (activity) => {
        for (const workKey of Array.from(activity.activeEmbeddedRuns.keys())) {
            remove(activity, workKey);
        }
    };
    return { clear, remove };
}
