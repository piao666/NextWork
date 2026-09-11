import { isAgentEventLifecycleGenerationCurrent, registerAgentEventLifecycleRotationHandler, } from "../../infra/agent-events.js";
import { getActiveAgentRunDelegatedAuthority, validateAgentRunDelegatedAuthority, } from "../../infra/agent-run-registry.js";
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
const EMBEDDED_RUN_STATE_KEY = Symbol.for("openclaw.embeddedRunState");
const embeddedRunState = resolveGlobalSingleton(EMBEDDED_RUN_STATE_KEY, () => ({
    activeRuns: new Map(),
    activeRunsByRunId: new Map(),
    activeRunRegistrations: new WeakMap(),
    activeRunLifecycleGenerations: new WeakMap(),
    retainedAbortabilityRunIds: new Set(),
    snapshots: new Map(),
    sessionIdsByKey: new Map(),
    sessionIdsByFile: new Map(),
    abandonedRunsBySessionId: new Map(),
    abandonedRunSessionIdsByKey: new Map(),
    abandonedRunSessionIdsByFile: new Map(),
    // The exact handle owns forced cleanup so a stale session id cannot release a replacement turn.
    forcedTerminalSettlements: new WeakMap(),
    waiters: new Map(),
}));
export const ACTIVE_EMBEDDED_RUNS = embeddedRunState.activeRuns ??
    (embeddedRunState.activeRuns = new Map());
export const ACTIVE_EMBEDDED_RUNS_BY_RUN_ID = embeddedRunState.activeRunsByRunId ??
    (embeddedRunState.activeRunsByRunId = new Map());
export const ACTIVE_EMBEDDED_RUN_REGISTRATIONS = embeddedRunState.activeRunRegistrations ??
    (embeddedRunState.activeRunRegistrations = new WeakMap());
/** Only an accepted question's exact admitted owner may suppress stale-work recovery. */
export function registerActiveEmbeddedRunHumanInputWait(authority, isPending) {
    const handle = ACTIVE_EMBEDDED_RUNS_BY_RUN_ID.get(authority.operationalRunInstance.runId);
    const registration = handle && ACTIVE_EMBEDDED_RUN_REGISTRATIONS.get(handle);
    if (!handle ||
        !registration ||
        ACTIVE_EMBEDDED_RUNS.get(registration.sessionId) !== handle ||
        !validateAgentRunDelegatedAuthority(authority) ||
        registration.delegatedAuthority !==
            getActiveAgentRunDelegatedAuthority(authority.operationalRunInstance)) {
        return undefined;
    }
    const waits = (registration.humanInputWaits ??= new Set());
    waits.add(isPending);
    return (resolved) => {
        if (waits.delete(isPending) &&
            resolved &&
            ACTIVE_EMBEDDED_RUNS.get(registration.sessionId) === handle &&
            validateAgentRunDelegatedAuthority(authority) &&
            !handle.isAborted?.()) {
            registration.onHumanInputResolved?.();
        }
    };
}
/** Re-read at the recovery action, including after queued/lazy recovery dispatch. */
export function resolveActiveEmbeddedRunRecoveryBlocker(sessionId, expectedHandle) {
    const handle = ACTIVE_EMBEDDED_RUNS.get(sessionId);
    if (expectedHandle && handle !== expectedHandle) {
        return "stale_session_state";
    }
    const registration = handle && ACTIVE_EMBEDDED_RUN_REGISTRATIONS.get(handle);
    const authority = registration?.delegatedAuthority;
    if (!handle || !authority || !registration.humanInputWaits) {
        return undefined;
    }
    for (const isPending of registration.humanInputWaits) {
        // Question validation can synchronously close authority or replace the run.
        const pending = isPending() && !handle.isAborted?.();
        if (ACTIVE_EMBEDDED_RUNS.get(sessionId) !== handle ||
            !registration.humanInputWaits.has(isPending)) {
            return "stale_session_state";
        }
        if (pending && validateAgentRunDelegatedAuthority(authority)) {
            return "human_input_wait";
        }
    }
    return undefined;
}
const ACTIVE_EMBEDDED_RUN_LIFECYCLE_GENERATIONS = embeddedRunState.activeRunLifecycleGenerations ??
    (embeddedRunState.activeRunLifecycleGenerations = new WeakMap());
export const RETAINED_EMBEDDED_RUN_ABORTABILITY_RUN_IDS = embeddedRunState.retainedAbortabilityRunIds ??
    (embeddedRunState.retainedAbortabilityRunIds = new Set());
export const ACTIVE_EMBEDDED_RUN_SNAPSHOTS = embeddedRunState.snapshots ??
    (embeddedRunState.snapshots = new Map());
export const ACTIVE_EMBEDDED_RUN_SESSION_IDS_BY_KEY = embeddedRunState.sessionIdsByKey ??
    (embeddedRunState.sessionIdsByKey = new Map());
export const ACTIVE_EMBEDDED_RUN_SESSION_IDS_BY_FILE = embeddedRunState.sessionIdsByFile ??
    (embeddedRunState.sessionIdsByFile = new Map());
export const ABANDONED_EMBEDDED_RUNS_BY_SESSION_ID = embeddedRunState.abandonedRunsBySessionId ??
    (embeddedRunState.abandonedRunsBySessionId = new Map());
export const ABANDONED_EMBEDDED_RUN_SESSION_IDS_BY_KEY = embeddedRunState.abandonedRunSessionIdsByKey ??
    (embeddedRunState.abandonedRunSessionIdsByKey = new Map());
export const ABANDONED_EMBEDDED_RUN_SESSION_IDS_BY_FILE = embeddedRunState.abandonedRunSessionIdsByFile ??
    (embeddedRunState.abandonedRunSessionIdsByFile = new Map());
export const EMBEDDED_RUN_FORCED_TERMINAL_SETTLEMENTS = embeddedRunState.forcedTerminalSettlements ??
    (embeddedRunState.forcedTerminalSettlements = new WeakMap());
export const EMBEDDED_RUN_WAITERS = embeddedRunState.waiters ??
    (embeddedRunState.waiters = new Map());
function evictPriorLifecycleEmbeddedRuns() {
    const staleHandles = new Set();
    for (const [sessionId, handle] of ACTIVE_EMBEDDED_RUNS) {
        const lifecycleGeneration = ACTIVE_EMBEDDED_RUN_LIFECYCLE_GENERATIONS.get(handle);
        if (lifecycleGeneration && isAgentEventLifecycleGenerationCurrent(lifecycleGeneration)) {
            continue;
        }
        handle.closeDiagnostics?.();
        ACTIVE_EMBEDDED_RUN_REGISTRATIONS.get(handle)?.humanInputWaits?.clear();
        staleHandles.add(handle);
        if (ACTIVE_EMBEDDED_RUNS.get(sessionId) === handle) {
            ACTIVE_EMBEDDED_RUNS.delete(sessionId);
        }
        ACTIVE_EMBEDDED_RUN_SNAPSHOTS.delete(sessionId);
    }
    for (const [runId, handle] of ACTIVE_EMBEDDED_RUNS_BY_RUN_ID) {
        const lifecycleGeneration = ACTIVE_EMBEDDED_RUN_LIFECYCLE_GENERATIONS.get(handle);
        if (lifecycleGeneration && isAgentEventLifecycleGenerationCurrent(lifecycleGeneration)) {
            continue;
        }
        handle.closeDiagnostics?.();
        staleHandles.add(handle);
        // This index only gates the separately owned chat abort controller; absence
        // is abortable. Keeping it would let stale ownership influence new work.
        if (ACTIVE_EMBEDDED_RUNS_BY_RUN_ID.get(runId) === handle) {
            ACTIVE_EMBEDDED_RUNS_BY_RUN_ID.delete(runId);
            RETAINED_EMBEDDED_RUN_ABORTABILITY_RUN_IDS.delete(runId);
        }
    }
    for (const [sessionKey, sessionId] of ACTIVE_EMBEDDED_RUN_SESSION_IDS_BY_KEY) {
        if (!ACTIVE_EMBEDDED_RUNS.has(sessionId)) {
            ACTIVE_EMBEDDED_RUN_SESSION_IDS_BY_KEY.delete(sessionKey);
        }
    }
    for (const [sessionFile, sessionId] of ACTIVE_EMBEDDED_RUN_SESSION_IDS_BY_FILE) {
        if (!ACTIVE_EMBEDDED_RUNS.has(sessionId)) {
            ACTIVE_EMBEDDED_RUN_SESSION_IDS_BY_FILE.delete(sessionFile);
        }
    }
    for (const [sessionId, waiters] of EMBEDDED_RUN_WAITERS) {
        if (ACTIVE_EMBEDDED_RUNS.has(sessionId)) {
            continue;
        }
        EMBEDDED_RUN_WAITERS.delete(sessionId);
        for (const waiter of waiters) {
            if (waiter.timer) {
                clearTimeout(waiter.timer);
            }
            waiter.resolve(true);
        }
    }
    const abortErrors = [];
    // Remove stale ownership first so synchronous abort callbacks may register a
    // replacement without the cleanup above erasing that current-generation run.
    for (const handle of staleHandles) {
        try {
            handle.abort("restart");
        }
        catch (error) {
            abortErrors.push(error);
        }
    }
    if (abortErrors.length > 0) {
        throw new AggregateError(abortErrors, "Failed to abort stale embedded agent runs");
    }
}
registerAgentEventLifecycleRotationHandler("embedded-agent-runs", evictPriorLifecycleEmbeddedRuns);
export function setActiveEmbeddedRunLifecycleGeneration(handle, lifecycleGeneration) {
    // A delayed re-registration must not transfer an old driver into the new
    // Gateway lifecycle and suppress orphan recovery again.
    const existingLifecycleGeneration = ACTIVE_EMBEDDED_RUN_LIFECYCLE_GENERATIONS.get(handle);
    if (existingLifecycleGeneration !== undefined) {
        return existingLifecycleGeneration;
    }
    ACTIVE_EMBEDDED_RUN_LIFECYCLE_GENERATIONS.set(handle, lifecycleGeneration);
    return lifecycleGeneration;
}
