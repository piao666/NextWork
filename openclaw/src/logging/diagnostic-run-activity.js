// Diagnostic run activity helpers summarize run lifecycle activity for diagnostics.
import { getInternalDiagnosticEventSequence, onInternalDiagnosticEvent, } from "../infra/diagnostic-events.js";
import { resolveCoreModelRequestLifecycleDiagnosticMetadata } from "../infra/diagnostic-model-request.js";
import { isCoreSemanticRunProgressDiagnosticMetadata } from "../infra/diagnostic-semantic-run-progress.js";
import { applyArgumentChurnObservation, clearArgumentChurnActivity, clearArgumentChurnPolicyWaits, mergeArgumentChurnActivity, recordDiagnosticActivityProgress, } from "./diagnostic-argument-churn-activity.js";
import { createDiagnosticEmbeddedRunIndex } from "./diagnostic-embedded-run-index.js";
import { clearRepeatedRequestActivity, mergeRepeatedRequestActivity, recordRepeatedRequestObservation, } from "./diagnostic-repeated-request-activity.js";
import { activityMarkerStartedAfter, clearRecoveredOwnerEmbeddedRuns, clearRecoveredOwnerMarkers, countActiveCoreModelCalls, hasEmbeddedRunStartedAfter, markerBelongsToRecoveredOwner, ownerRefsForRecovery, ownerRefsForStartedEvent, pruneActivityStartedBeforeRecoveryCutoff, rememberRecoveredOwnerStartEventCutoffs, shouldIgnoreRecoveredOwnerStartEvent, } from "./diagnostic-run-activity-recovery.js";
import { buildDiagnosticSessionActivitySnapshot, } from "./diagnostic-run-activity-snapshot.js";
export { BLOCKED_TOOL_CALL_ABORT_FLOOR_MS, RUN_STALE_TAKEOVER_MS, resolveRunStaleThresholdMs, } from "./diagnostic-run-activity-snapshot.js";
const activityByRef = new Map();
const activityByRunId = new Map();
const embeddedRunIndex = createDiagnosticEmbeddedRunIndex(activityByRunId);
const activeDiagnosticOwners = new Map();
const closedDiagnosticOwnerGenerations = new WeakSet();
let embeddedRunSequence = 0;
function sessionRefs(params) {
    const refs = [];
    const sessionId = params.sessionId?.trim();
    const sessionKey = params.sessionKey?.trim();
    if (sessionId) {
        refs.push(`id:${sessionId}`);
    }
    if (sessionKey) {
        refs.push(`key:${sessionKey}`);
    }
    return refs;
}
function registerSessionActivityRefs(activity, params) {
    activity.sessionId ??= params.sessionId;
    activity.sessionKey ??= params.sessionKey;
    for (const ref of sessionRefs(params)) {
        activityByRef.set(ref, activity);
    }
    if (params.runId) {
        activityByRunId.set(params.runId, activity);
    }
}
function replaceSessionActivityReferences(source, target) {
    for (const [ref, activity] of activityByRef) {
        if (activity === source) {
            activityByRef.set(ref, target);
        }
    }
    for (const [runId, activity] of activityByRunId) {
        if (activity === source) {
            activityByRunId.set(runId, target);
        }
    }
}
function mergeSessionActivity(target, source) {
    target.sessionId ??= source.sessionId;
    target.sessionKey ??= source.sessionKey;
    for (const [key, embeddedRun] of source.activeEmbeddedRuns) {
        const existing = target.activeEmbeddedRuns.get(key);
        if (existing && existing.runId !== embeddedRun.runId) {
            embeddedRunIndex.remove(target, key);
        }
        target.activeEmbeddedRuns.set(key, embeddedRun);
    }
    for (const [key, tool] of source.activeTools) {
        target.activeTools.set(key, tool);
    }
    for (const [key, modelCall] of source.activeModelCalls) {
        target.activeModelCalls.set(key, modelCall);
    }
    for (const [generation, modelCalls] of source.activeCoreModelCalls) {
        target.activeCoreModelCalls.set(generation, modelCalls);
    }
    for (const [generation, registration] of activeDiagnosticOwners) {
        if (registration.activity === source) {
            activeDiagnosticOwners.set(generation, { ...registration, activity: target });
        }
    }
    for (const [ownerRef, cutoff] of source.recoveredOwnerStartEventCutoffs) {
        target.recoveredOwnerStartEventCutoffs.set(ownerRef, Math.max(cutoff, target.recoveredOwnerStartEventCutoffs.get(ownerRef) ?? 0));
    }
    const sourceProgressIsNewer = source.lastProgressSequence !== undefined
        ? target.lastProgressSequence === undefined ||
            source.lastProgressSequence > target.lastProgressSequence
        : target.lastProgressSequence === undefined && source.lastProgressAt > target.lastProgressAt;
    if (sourceProgressIsNewer) {
        target.lastProgressAt = source.lastProgressAt;
        target.lastProgressReason = source.lastProgressReason;
        target.lastProgressSequence = source.lastProgressSequence;
    }
    mergeArgumentChurnActivity(target, source);
    mergeRepeatedRequestActivity(target, source);
    replaceSessionActivityReferences(source, target);
}
function resolveSessionActivity(params) {
    let activity;
    if (params.runId) {
        const byRun = activityByRunId.get(params.runId);
        if (byRun) {
            activity = byRun;
        }
    }
    for (const ref of sessionRefs(params)) {
        const byRef = activityByRef.get(ref);
        if (!byRef) {
            continue;
        }
        if (!activity) {
            activity = byRef;
        }
        else if (activity !== byRef) {
            mergeSessionActivity(activity, byRef);
        }
    }
    if (activity) {
        registerSessionActivityRefs(activity, params);
        return activity;
    }
    if (!params.create) {
        return undefined;
    }
    const created = {
        sessionId: params.sessionId,
        sessionKey: params.sessionKey,
        activeEmbeddedRuns: new Map(),
        activeTools: new Map(),
        activeModelCalls: new Map(),
        activeCoreModelCalls: new Map(),
        recoveredOwnerStartEventCutoffs: new Map(),
        lastProgressAt: Date.now(),
    };
    registerSessionActivityRefs(created, params);
    return created;
}
function touchSessionActivity(activity, reason, now = Date.now()) {
    activity.lastProgressAt = now;
    activity.lastProgressReason = reason;
    recordDiagnosticActivityProgress(activity);
}
function touchSemanticSessionActivity(activity, reason, params = {}) {
    clearRepeatedRequestActivity(activity, { runId: params.runId });
    touchSessionActivity(activity, reason, params.now);
}
function toolKey(event) {
    return `${event.runId ?? event.sessionId ?? event.sessionKey ?? "unknown"}:${event.toolCallId ?? event.toolName}`;
}
function modelCallKey(event) {
    return `${event.runId ?? "unknown"}:${event.provider ?? "provider"}:${event.model ?? "model"}`;
}
function recordToolStarted(event) {
    const activity = resolveSessionActivity({ ...event, create: true });
    if (!activity || shouldIgnoreRecoveredOwnerStartEvent(activity, event)) {
        return;
    }
    const now = Date.now();
    activity.activeTools.set(toolKey(event), {
        runId: event.runId,
        sessionId: event.sessionId,
        sessionKey: event.sessionKey,
        sequence: event.seq,
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        startedAt: now,
        lastProgressAt: now,
        deadlineAtMs: event.deadlineAtMs,
    });
    touchSessionActivity(activity, `tool:${event.toolName}:started`, now);
}
function recordToolEnded(event) {
    const activity = resolveSessionActivity(event);
    if (!activity) {
        return;
    }
    activity.activeTools.delete(toolKey(event));
    touchSessionActivity(activity, `tool:${event.toolName}:ended`);
}
export function markDiagnosticOwnedToolActivity(owner, event) {
    if (activeDiagnosticOwners.get(owner.generation)?.owner === owner) {
        const record = event.phase === "start" ? recordToolStarted : recordToolEnded;
        record({ ...event, ...owner });
    }
}
function recordModelStarted(event, provenance, coreRequestForTest = false) {
    const registration = provenance ? activeDiagnosticOwners.get(provenance.generation) : undefined;
    if (provenance &&
        (provenance.phase !== "started" ||
            !registration ||
            registration.owner.runId !== event.runId ||
            registration.owner.sessionId !== event.sessionId)) {
        return;
    }
    const activity = registration?.activity ?? resolveSessionActivity({ ...event, create: true });
    if (!activity) {
        return;
    }
    if (!provenance &&
        !coreRequestForTest &&
        [...activeDiagnosticOwners.values()].some(({ activity: ownerActivity }) => Object.is(ownerActivity, activity))) {
        return;
    }
    if (shouldIgnoreRecoveredOwnerStartEvent(activity, event)) {
        return;
    }
    if (provenance?.phase === "started" && registration) {
        recordRepeatedRequestObservation(activity, activity.activeEmbeddedRuns.values(), event);
        const calls = activity.activeCoreModelCalls.get(provenance.generation) ?? new Map();
        calls.set(event.callId, {
            runId: event.runId,
            sessionId: event.sessionId,
            sessionKey: event.sessionKey,
            sequence: event.seq,
            requestTimeoutMs: provenance.requestTimeoutMs,
        });
        activity.activeCoreModelCalls.set(provenance.generation, calls);
        touchSessionActivity(activity, "model_call:started");
        return;
    }
    if (coreRequestForTest) {
        recordRepeatedRequestObservation(activity, activity.activeEmbeddedRuns.values(), event);
    }
    activity.activeModelCalls.set(modelCallKey(event), {
        runId: event.runId,
        sessionId: event.sessionId,
        sessionKey: event.sessionKey,
        sequence: event.seq,
    });
    touchSessionActivity(activity, "model_call:started");
}
function recordModelEnded(event, provenance) {
    const registration = provenance ? activeDiagnosticOwners.get(provenance.generation) : undefined;
    if (provenance && (provenance.phase !== "ended" || !registration)) {
        return;
    }
    const activity = registration?.activity ?? resolveSessionActivity(event);
    if (!activity) {
        return;
    }
    if (!provenance &&
        [...activeDiagnosticOwners.values()].some(({ activity: ownerActivity }) => Object.is(ownerActivity, activity))) {
        activity.activeModelCalls.delete(modelCallKey(event));
        return;
    }
    if (provenance?.phase === "ended" && registration) {
        const calls = activity.activeCoreModelCalls.get(provenance.generation);
        if (!calls?.delete(event.callId)) {
            return;
        }
        if (calls.size === 0) {
            activity.activeCoreModelCalls.delete(provenance.generation);
        }
        touchSessionActivity(activity, "model_call:ended");
        return;
    }
    activity.activeModelCalls.delete(modelCallKey(event));
    touchSessionActivity(activity, "model_call:ended");
}
export function markDiagnosticArgumentChurnObservation(params) {
    const activity = resolveSessionActivity({ ...params, create: params.active === true });
    if (activity) {
        applyArgumentChurnObservation(activity, activity.activeEmbeddedRuns.values(), params);
    }
}
export const markDiagnosticRunProgress = applyRunProgress;
function applyRunProgress(params, semantic = false) {
    const runId = params.runId?.trim() || undefined;
    const activity = resolveSessionActivity({ ...params, runId, create: true });
    if (!activity) {
        return;
    }
    // Only an explicit fact from the current owner may clear its recovery evidence.
    if (!semantic || !runId) {
        touchSessionActivity(activity, params.reason);
        return;
    }
    touchSemanticSessionActivity(activity, params.reason, { runId });
}
function recordRunCompleted(event) {
    const activity = resolveSessionActivity(event);
    if (!activity) {
        return;
    }
    activity.activeTools.clear();
    activity.activeModelCalls.clear();
    const hasCoreOwner = [...activeDiagnosticOwners.values()].some(({ activity: ownerActivity, owner }) => ownerActivity === activity && owner.runId === event.runId);
    if (hasCoreOwner) {
        return;
    }
    activityByRunId.delete(event.runId);
    if (activity.repeatedRequestOwnerRunId === event.runId) {
        touchSessionActivity(activity, "run:attempt_completed"); // Session evidence survives retry re-arm.
        return;
    }
    embeddedRunIndex.clear(activity);
    clearArgumentChurnActivity(activity, { runId: event.runId });
    clearArgumentChurnPolicyWaits(activity, { runId: event.runId });
    touchSemanticSessionActivity(activity, "run:completed", { runId: event.runId });
}
export function createDiagnosticEmbeddedRunOwner(params) {
    return Object.freeze({
        generation: Object.freeze({}),
        sessionId: params.sessionId,
        ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
        ...(params.runId ? { runId: params.runId } : {}),
        workKey: resolveEmbeddedRunWorkKey(params),
    });
}
export function markDiagnosticEmbeddedRunStarted(params) {
    if (params.owner && closedDiagnosticOwnerGenerations.has(params.owner.generation)) {
        return;
    }
    const ownerRunId = params.runId?.trim() || params.sessionId.trim();
    const activity = resolveSessionActivity({ ...params, runId: ownerRunId, create: true });
    // New owners must not inherit the prior owner's semantic-stall clock.
    if (activity.repeatedRequestOwnerRunId !== ownerRunId) {
        clearRepeatedRequestActivity(activity);
    }
    if (activity.argumentChurnStartedAt !== undefined) {
        clearArgumentChurnActivity(activity, { runId: ownerRunId });
    }
    clearArgumentChurnPolicyWaits(activity);
    const workKey = resolveEmbeddedRunWorkKey(params);
    const existing = activity.activeEmbeddedRuns.get(workKey);
    if (existing && existing.runId !== ownerRunId) {
        embeddedRunIndex.remove(activity, workKey);
    }
    activity.activeEmbeddedRuns.set(workKey, {
        sessionId: params.sessionId,
        sessionKey: params.sessionKey,
        runId: ownerRunId,
        sequence: ++embeddedRunSequence,
        generation: params.owner?.generation,
    });
    if (params.owner) {
        activeDiagnosticOwners.set(params.owner.generation, { activity, owner: params.owner });
    }
    touchSessionActivity(activity, "embedded_run:started");
}
/** Synchronously retires one exact queue owner before its handle authority is lost. */
export function closeDiagnosticEmbeddedRunOwner(owner) {
    const registration = activeDiagnosticOwners.get(owner.generation);
    if (!registration || registration.owner !== owner) {
        return;
    }
    const { activity } = registration;
    const cutoff = getInternalDiagnosticEventSequence();
    const ownerRefs = new Set(ownerRefsForStartedEvent(owner));
    rememberRecoveredOwnerStartEventCutoffs(activity, ownerRefs, cutoff);
    activeDiagnosticOwners.delete(owner.generation);
    closedDiagnosticOwnerGenerations.add(owner.generation);
    const embeddedRun = activity.activeEmbeddedRuns.get(owner.workKey);
    if (embeddedRun?.generation === owner.generation) {
        embeddedRunIndex.remove(activity, owner.workKey);
    }
    activity.activeCoreModelCalls.delete(owner.generation);
    for (const [key, tool] of activity.activeTools) {
        if (markerBelongsToRecoveredOwner(tool, ownerRefs) &&
            !activityMarkerStartedAfter(tool, cutoff)) {
            activity.activeTools.delete(key);
        }
    }
    if (activity.activeEmbeddedRuns.size === 0) {
        clearArgumentChurnActivity(activity);
        clearArgumentChurnPolicyWaits(activity);
    }
    touchSessionActivity(activity, "embedded_run:ended");
}
export function isDiagnosticEmbeddedRunOwnerClosed(owner) {
    return closedDiagnosticOwnerGenerations.has(owner.generation);
}
export function markDiagnosticEmbeddedRunEnded(params) {
    const activity = resolveSessionActivity(params);
    if (!activity) {
        return;
    }
    embeddedRunIndex.remove(activity, resolveEmbeddedRunWorkKey(params));
    if (params.clearRunActivity !== false) {
        activity.activeTools.clear();
        activity.activeModelCalls.clear();
        activity.activeCoreModelCalls.clear();
    }
    if (activity.activeEmbeddedRuns.size === 0) {
        clearArgumentChurnActivity(activity);
        clearArgumentChurnPolicyWaits(activity);
    }
    touchSessionActivity(activity, "embedded_run:ended"); // Retained retry evidence is inert here.
}
function resolveEmbeddedRunWorkKey(params) {
    return params.workKey ?? params.sessionId;
}
// Reconciles a session's terminal embedded-run activity at once. Used when an
// authority (stuck-session recovery) declares the lane idle and the per-run
// markDiagnosticEmbeddedRunEnded may have been bypassed. Clears the embedded-run
// owners AND their tool/model markers, matching the default teardown so the lane
// cannot be left as idle + orphaned tool/model activity (which
// isIdleQueuedRecoverableSessionStall still treats as recoverable).
export function clearDiagnosticEmbeddedRunActivityForSession(params) {
    const shouldCreateCutoffActivity = params.recoveryStartedAfterDiagnosticEventSequence !== undefined;
    const activity = resolveSessionActivity({
        sessionId: params.sessionId,
        sessionKey: params.sessionKey,
        runId: params.activeSessionId,
        create: shouldCreateCutoffActivity,
    });
    if (!activity) {
        return { cleared: false, blockedByActiveEmbeddedRun: false };
    }
    if (params.activeSessionId) {
        registerSessionActivityRefs(activity, {
            sessionId: params.activeSessionId,
            sessionKey: params.sessionKey,
            runId: params.activeSessionId,
        });
    }
    const ownerRefs = ownerRefsForRecovery(params);
    rememberRecoveredOwnerStartEventCutoffs(activity, ownerRefs, params.recoveryStartedAfterDiagnosticEventSequence);
    if (activity.activeEmbeddedRuns.size === 0 &&
        activity.activeTools.size === 0 &&
        activity.activeModelCalls.size === 0 &&
        countActiveCoreModelCalls(activity) === 0) {
        const clearedChurn = clearArgumentChurnActivity(activity, {
            runId: params.activeSessionId,
        });
        const clearedPolicyWait = clearArgumentChurnPolicyWaits(activity, {
            runId: params.activeSessionId,
        });
        const clearedRepeatedRequests = clearRepeatedRequestActivity(activity);
        return {
            cleared: clearedChurn || clearedPolicyWait || clearedRepeatedRequests,
            blockedByActiveEmbeddedRun: false,
        };
    }
    clearRecoveredOwnerEmbeddedRuns(activity, ownerRefs, params.recoveryStartedAfterEmbeddedRunSequence, (key) => embeddedRunIndex.remove(activity, key));
    clearRecoveredOwnerMarkers(activity, ownerRefs, params.recoveryStartedAfterDiagnosticEventSequence);
    if (activity.activeEmbeddedRuns.size > 0) {
        if (hasEmbeddedRunStartedAfter(activity, params.recoveryStartedAfterEmbeddedRunSequence)) {
            pruneActivityStartedBeforeRecoveryCutoff(activity, params.recoveryStartedAfterEmbeddedRunSequence, params.recoveryStartedAfterDiagnosticEventSequence, (key) => embeddedRunIndex.remove(activity, key));
            touchSessionActivity(activity, "embedded_run:recovery_skipped_active_owner");
            return { cleared: false, blockedByActiveEmbeddedRun: true };
        }
        embeddedRunIndex.clear(activity);
    }
    activity.activeTools.clear();
    activity.activeModelCalls.clear();
    activity.activeCoreModelCalls.clear();
    clearArgumentChurnActivity(activity, { runId: params.activeSessionId });
    clearArgumentChurnPolicyWaits(activity, { runId: params.activeSessionId });
    clearRepeatedRequestActivity(activity);
    touchSemanticSessionActivity(activity, "embedded_run:ended");
    return { cleared: true, blockedByActiveEmbeddedRun: false };
}
export function getDiagnosticSessionActivitySnapshot(params, now = Date.now()) {
    const activity = resolveSessionActivity(params);
    if (!activity) {
        return {};
    }
    return buildDiagnosticSessionActivitySnapshot(activity, now);
}
export function getDiagnosticEmbeddedRunActivitySequence() {
    return embeddedRunSequence;
}
function markDiagnosticRunProgressForTest(params) {
    applyRunProgress(params, params.progressKind === "semantic");
}
function markDiagnosticModelStartedForTest(params) {
    recordModelStarted(params, undefined, true);
}
export function resetDiagnosticRunActivityForTest() {
    stopDiagnosticRunActivityTracking();
    installDiagnosticRunActivityTestApi();
}
function installDiagnosticRunActivityTestApi() {
    globalThis[Symbol.for("openclaw.diagnosticRunActivityTestApi")] = {
        markDiagnosticModelStartedForTest,
        markDiagnosticRunProgressForTest,
        markDiagnosticToolStartedForTest: recordToolStarted,
    };
}
let unregisterDiagnosticRunActivityListener;
export function startDiagnosticRunActivityTracking() {
    if (unregisterDiagnosticRunActivityListener) {
        return;
    }
    const startAfterEventSequence = getInternalDiagnosticEventSequence();
    unregisterDiagnosticRunActivityListener = onInternalDiagnosticEvent((event, metadata) => {
        // A prior lifecycle can leave already-sequenced events in the async queue.
        // Ignore them so a restart cannot recreate activity that stop cleared.
        if (event.seq <= startAfterEventSequence) {
            return;
        }
        switch (event.type) {
            case "tool.execution.started":
                return recordToolStarted(event);
            case "tool.execution.completed":
            case "tool.execution.error":
            case "tool.execution.blocked":
                return recordToolEnded(event);
            case "model.call.started":
                recordModelStarted(event, resolveCoreModelRequestLifecycleDiagnosticMetadata(metadata));
                return;
            case "model.call.completed":
            case "model.call.error":
                recordModelEnded(event, resolveCoreModelRequestLifecycleDiagnosticMetadata(metadata));
                return;
            case "run.progress":
                return applyRunProgress(event, isCoreSemanticRunProgressDiagnosticMetadata(metadata));
            case "run.completed":
                return recordRunCompleted(event);
            default:
                break;
        }
    }, {
        include: [
            "tool.execution.started",
            "tool.execution.completed",
            "tool.execution.error",
            "tool.execution.blocked",
            "model.call.started",
            "model.call.completed",
            "model.call.error",
            "run.progress",
            "run.completed",
        ],
    });
}
export function stopDiagnosticRunActivityTracking() {
    unregisterDiagnosticRunActivityListener?.();
    unregisterDiagnosticRunActivityListener = undefined;
    activityByRef.clear();
    activityByRunId.clear();
    activeDiagnosticOwners.clear();
    embeddedRunSequence = 0;
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    installDiagnosticRunActivityTestApi();
}
