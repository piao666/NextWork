export function ownerRefsForRecovery(params) {
    return new Set([params.activeSessionId?.trim(), params.sessionId?.trim()].filter((ref) => Boolean(ref)));
}
export function ownerRefsForStartedEvent(event) {
    return [event.runId?.trim(), event.sessionId?.trim()].filter((ref) => Boolean(ref));
}
export function markerBelongsToRecoveredOwner(marker, ownerRefs) {
    return ((marker.runId !== undefined && ownerRefs.has(marker.runId)) ||
        (marker.sessionId !== undefined && ownerRefs.has(marker.sessionId)));
}
function embeddedRunStartedAfter(embeddedRun, sequence) {
    return sequence !== undefined && embeddedRun.sequence > sequence;
}
export function activityMarkerStartedAfter(marker, sequence) {
    return sequence !== undefined && marker.sequence !== undefined && marker.sequence > sequence;
}
export function clearRecoveredOwnerEmbeddedRuns(activity, ownerRefs, recoveryStartedAfterSequence, removeEmbeddedRun) {
    if (ownerRefs.size === 0) {
        return;
    }
    for (const [key, embeddedRun] of activity.activeEmbeddedRuns) {
        if (embeddedRun.sessionId !== undefined &&
            ownerRefs.has(embeddedRun.sessionId) &&
            !embeddedRunStartedAfter(embeddedRun, recoveryStartedAfterSequence)) {
            removeEmbeddedRun(key);
        }
    }
}
export function hasEmbeddedRunStartedAfter(activity, sequence) {
    if (sequence === undefined) {
        return activity.activeEmbeddedRuns.size > 0;
    }
    for (const embeddedRun of activity.activeEmbeddedRuns.values()) {
        if (embeddedRun.sequence > sequence) {
            return true;
        }
    }
    return false;
}
export function clearRecoveredOwnerMarkers(activity, ownerRefs, recoveryStartedAfterSequence) {
    if (ownerRefs.size === 0) {
        return;
    }
    for (const [key, tool] of activity.activeTools) {
        if (markerBelongsToRecoveredOwner(tool, ownerRefs) &&
            !activityMarkerStartedAfter(tool, recoveryStartedAfterSequence)) {
            activity.activeTools.delete(key);
        }
    }
    for (const [key, modelCall] of activity.activeModelCalls) {
        if (markerBelongsToRecoveredOwner(modelCall, ownerRefs) &&
            !activityMarkerStartedAfter(modelCall, recoveryStartedAfterSequence)) {
            activity.activeModelCalls.delete(key);
        }
    }
    for (const [generation, modelCalls] of activity.activeCoreModelCalls) {
        for (const [callId, modelCall] of modelCalls) {
            if (markerBelongsToRecoveredOwner(modelCall, ownerRefs) &&
                !activityMarkerStartedAfter(modelCall, recoveryStartedAfterSequence)) {
                modelCalls.delete(callId);
            }
        }
        if (modelCalls.size === 0) {
            activity.activeCoreModelCalls.delete(generation);
        }
    }
}
export function pruneActivityStartedBeforeRecoveryCutoff(activity, recoveryStartedAfterEmbeddedRunSequence, recoveryStartedAfterDiagnosticEventSequence, removeEmbeddedRun) {
    if (recoveryStartedAfterEmbeddedRunSequence === undefined &&
        recoveryStartedAfterDiagnosticEventSequence === undefined) {
        return;
    }
    for (const [key, embeddedRun] of activity.activeEmbeddedRuns) {
        if (!embeddedRunStartedAfter(embeddedRun, recoveryStartedAfterEmbeddedRunSequence)) {
            removeEmbeddedRun(key);
        }
    }
    for (const [key, tool] of activity.activeTools) {
        if (!activityMarkerStartedAfter(tool, recoveryStartedAfterDiagnosticEventSequence)) {
            activity.activeTools.delete(key);
        }
    }
    for (const [key, modelCall] of activity.activeModelCalls) {
        if (!activityMarkerStartedAfter(modelCall, recoveryStartedAfterDiagnosticEventSequence)) {
            activity.activeModelCalls.delete(key);
        }
    }
    for (const [generation, modelCalls] of activity.activeCoreModelCalls) {
        for (const [callId, modelCall] of modelCalls) {
            if (!activityMarkerStartedAfter(modelCall, recoveryStartedAfterDiagnosticEventSequence)) {
                modelCalls.delete(callId);
            }
        }
        if (modelCalls.size === 0) {
            activity.activeCoreModelCalls.delete(generation);
        }
    }
}
export function countActiveCoreModelCalls(activity) {
    let count = 0;
    for (const calls of activity.activeCoreModelCalls.values()) {
        count += calls.size;
    }
    return count;
}
export function rememberRecoveredOwnerStartEventCutoffs(activity, ownerRefs, recoveryStartedAfterSequence) {
    if (recoveryStartedAfterSequence === undefined) {
        return;
    }
    for (const ownerRef of ownerRefs) {
        // Recovery can close an owner before its async start drains. The watermark
        // prevents that already-sequenced event from recreating stale activity.
        activity.recoveredOwnerStartEventCutoffs.set(ownerRef, Math.max(recoveryStartedAfterSequence, activity.recoveredOwnerStartEventCutoffs.get(ownerRef) ?? 0));
    }
}
export function shouldIgnoreRecoveredOwnerStartEvent(activity, event) {
    if (event.seq === undefined) {
        return false;
    }
    for (const ownerRef of ownerRefsForStartedEvent(event)) {
        const cutoff = activity.recoveredOwnerStartEventCutoffs.get(ownerRef);
        if (cutoff !== undefined && event.seq <= cutoff) {
            return true;
        }
    }
    return false;
}
