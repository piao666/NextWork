// Stores and broadcasts agent lifecycle and streaming events.
import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import { notifyListeners, registerListener } from "../shared/listeners.js";
import { hasInvalidLifecycleStartTimestamp } from "./agent-event-lifecycle.js";
import { createAgentRunStaleLifecycleError } from "./agent-lifecycle-error.js";
import { getAgentRunContext, getAgentRunContextOwnership, getAgentRunLifecycleGeneration, registerAgentRunSequenceResetHandler, resetAgentRunRegistryForTest, rotateAgentRunRegistryLifecycleGeneration, } from "./agent-run-registry.js";
const AGENT_EVENT_STATE_KEY = Symbol.for("openclaw.agentEvents.state");
const AGENT_EVENT_EXECUTION_CONTEXT_KEY = Symbol.for("openclaw.agentEvents.executionContext");
function getAgentEventState() {
    return resolveGlobalSingleton(AGENT_EVENT_STATE_KEY, () => ({
        seqByRun: new Map(),
        listeners: new Map(),
        runListeners: new Map(),
        nextListenerId: 0,
        listenerRevision: 0,
        auditListeners: new Set(),
    }));
}
registerAgentRunSequenceResetHandler((runId) => {
    getAgentEventState().seqByRun.delete(runId);
});
function getAgentEventExecutionContext() {
    return resolveGlobalSingleton(AGENT_EVENT_EXECUTION_CONTEXT_KEY, () => new AsyncLocalStorage());
}
/** Runs one execution with immutable ownership inherited by every emitted stream event. */
export function withAgentRunLifecycleGeneration(lifecycleGeneration, run) {
    const storage = getAgentEventExecutionContext();
    const parent = storage.getStore();
    const onceByRun = parent?.lifecycleGeneration === lifecycleGeneration ? parent.onceByRun : new Map();
    return storage.run({ lifecycleGeneration, onceByRun }, run);
}
/** Shares one operation across fallback attempts that belong to the same admitted run. */
export function runOncePerAgentRun(runId, operation, run) {
    const context = getAgentEventExecutionContext().getStore();
    if (!context) {
        return run();
    }
    const key = `${operation}:${runId}`;
    const existing = context.onceByRun.get(key);
    if (existing) {
        return existing;
    }
    const pending = Promise.resolve().then(run);
    context.onceByRun.set(key, pending);
    return pending;
}
export function getAgentEventLifecycleGeneration() {
    return getAgentRunLifecycleGeneration();
}
export function isAgentEventLifecycleGenerationCurrent(lifecycleGeneration) {
    return lifecycleGeneration === getAgentRunLifecycleGeneration();
}
/** Registers process-local state cleanup at the gateway lifecycle boundary. */
export function registerAgentEventLifecycleRotationHandler(key, handler) {
    const state = getAgentEventState();
    const handlers = state.lifecycleRotationHandlers ??
        (state.lifecycleRotationHandlers = new Map());
    handlers.set(key, handler);
}
/** Rejects work that no longer belongs to the active gateway lifecycle. */
export function assertAgentRunLifecycleGenerationCurrent(lifecycleGeneration) {
    if (isAgentEventLifecycleGenerationCurrent(lifecycleGeneration)) {
        return;
    }
    throw createAgentRunStaleLifecycleError();
}
/** Captures immutable lifecycle ownership for one admitted execution. */
export function captureAgentRunLifecycleGeneration(runId) {
    return (getAgentEventExecutionContext().getStore()?.lifecycleGeneration ??
        getAgentRunContext(runId)?.lifecycleGeneration ??
        getAgentRunLifecycleGeneration());
}
/** Starts a new ownership generation before an in-process gateway restart. */
export function rotateAgentEventLifecycleGeneration() {
    const state = getAgentEventState();
    const lifecycleGeneration = rotateAgentRunRegistryLifecycleGeneration();
    // Rotation is the liveness choke point: after it returns, no prior-generation
    // owner is operationally reachable. Recovery and runtime consumers therefore
    // agree that only current-generation owners can drive or receive work.
    const errors = [];
    notifyListeners(state.lifecycleRotationHandlers?.values() ?? [], lifecycleGeneration, (error) => errors.push(error));
    if (errors.length > 0) {
        throw new AggregateError(errors, "Failed to retire stale agent lifecycle owners");
    }
    return lifecycleGeneration;
}
function enrichAgentEvent(event, claimId) {
    const state = getAgentEventState();
    const currentLifecycleGeneration = getAgentRunLifecycleGeneration();
    const owners = getAgentRunContextOwnership(event.runId);
    if (claimId !== undefined) {
        if (owners?.lifecycleGeneration !== currentLifecycleGeneration ||
            owners.exclusiveClaimId !== claimId ||
            !owners.claimIds.has(claimId) ||
            owners.clearRequested) {
            return undefined;
        }
    }
    else if (owners?.lifecycleGeneration === currentLifecycleGeneration &&
        owners.exclusiveClaimId) {
        return undefined;
    }
    const context = getAgentRunContext(event.runId);
    const executionLifecycleGeneration = event.lifecycleGeneration ?? getAgentEventExecutionContext().getStore()?.lifecycleGeneration;
    const ownedLifecycleGeneration = executionLifecycleGeneration ?? context?.lifecycleGeneration;
    if (executionLifecycleGeneration &&
        context?.lifecycleGeneration &&
        executionLifecycleGeneration !== context.lifecycleGeneration) {
        return undefined;
    }
    if (ownedLifecycleGeneration && ownedLifecycleGeneration !== currentLifecycleGeneration) {
        return undefined;
    }
    if (hasInvalidLifecycleStartTimestamp(event.stream, event.data)) {
        return undefined;
    }
    let data = event.data;
    if (context && event.stream === "lifecycle") {
        if (data.phase === "start") {
            context.lifecycleStartedAt = data.startedAt;
        }
        else if ((data.phase === "end" || data.phase === "error") &&
            data.startedAt === undefined &&
            context.lifecycleStartedAt !== undefined) {
            // Preserve this run's identity after a newer run takes over its session.
            data = { ...data, startedAt: context.lifecycleStartedAt };
        }
    }
    const nextSeq = (state.seqByRun.get(event.runId) ?? 0) + 1;
    state.seqByRun.set(event.runId, nextSeq);
    if (context) {
        context.lastActiveAt = Date.now();
    }
    const isControlUiVisible = context?.isControlUiVisible ?? true;
    const eventSessionKey = typeof event.sessionKey === "string" && event.sessionKey.trim() ? event.sessionKey : undefined;
    const deliverySessionKey = eventSessionKey ?? context?.sessionKey;
    // Hidden channel-routed runs should not leak live assistant/tool traffic into
    // Control UI, but lifecycle events still need the session key so gateway
    // listeners can persist terminal session state even if run-context lookup is
    // unavailable by the time the terminal event arrives. Terminal failures are
    // emitted on the lifecycle stream with `phase: "error"`; the separate error
    // stream remains redacted for hidden runs because it is observational only.
    const preserveSessionKey = isControlUiVisible || event.stream === "lifecycle";
    const sessionKey = preserveSessionKey ? (eventSessionKey ?? context?.sessionKey) : undefined;
    // Stamp lifecycle events with the owning sessionId (see AgentEventPayload) at
    // emit time, since the run context can be cleared before the terminal persists.
    const sessionId = event.stream === "lifecycle" ? (event.sessionId ?? context?.sessionId) : event.sessionId;
    const lifecycleGeneration = event.stream === "lifecycle"
        ? (ownedLifecycleGeneration ?? currentLifecycleGeneration)
        : ownedLifecycleGeneration;
    const agentId = event.agentId ?? context?.agentId;
    const enriched = {
        ...event,
        data,
        sessionKey,
        ...(sessionId ? { sessionId } : {}),
        ...(agentId ? { agentId } : {}),
        seq: nextSeq,
        ts: Date.now(),
    };
    if (lifecycleGeneration) {
        // Persistence needs restart ownership, but agent events are also spread into
        // public payloads. Keep the internal generation readable without serializing it.
        Object.defineProperty(enriched, "lifecycleGeneration", {
            value: lifecycleGeneration,
            enumerable: false,
        });
    }
    if (context?.isControlUiVisible !== undefined) {
        Object.defineProperty(enriched, "controlUiVisible", {
            value: context.isControlUiVisible,
            enumerable: false,
        });
    }
    if (context?.projectSessionLifecycle !== undefined) {
        Object.defineProperty(enriched, "projectSessionLifecycle", {
            value: context.projectSessionLifecycle,
            enumerable: false,
        });
    }
    if (context?.projectSessionMessages !== undefined) {
        Object.defineProperty(enriched, "projectSessionMessages", {
            value: context.projectSessionMessages,
            enumerable: false,
        });
    }
    if (context?.mainSessionRestartRecovery === true) {
        Object.defineProperty(enriched, "mainSessionRestartRecovery", {
            value: true,
            enumerable: false,
        });
    }
    if (claimId !== undefined) {
        Object.defineProperty(enriched, "contextClaimId", {
            value: claimId,
            enumerable: false,
        });
        if (deliverySessionKey) {
            Object.defineProperty(enriched, "deliverySessionKey", {
                value: deliverySessionKey,
                enumerable: false,
            });
        }
    }
    return enriched;
}
function* iterateAgentEventListeners(state, enriched) {
    let lastId = -1;
    let revision = -1;
    let runId;
    let pending = [];
    let index = 0;
    while (true) {
        const currentRunId = enriched.runId;
        // Recheck even after the last yield: the original live Set sees additions,
        // deletions, and re-additions made by a callback. Each nested emit owns its cursor.
        if (revision !== state.listenerRevision || runId !== currentRunId) {
            revision = state.listenerRevision;
            runId = currentRunId;
            pending = [...state.listeners, ...(state.runListeners.get(runId) ?? [])]
                .filter(([, id]) => id > lastId)
                .toSorted(([, left], [, right]) => left - right);
            index = 0;
        }
        const next = pending[index++];
        if (!next) {
            return;
        }
        lastId = next[1];
        yield next[0];
    }
}
/** Emits an event only when its run ownership is still current. */
export function emitAgentEventIfCurrent(event) {
    const enriched = enrichAgentEvent(event);
    if (!enriched) {
        return false;
    }
    notifyListeners(iterateAgentEventListeners(getAgentEventState(), enriched), enriched);
    return true;
}
/** Emits an agent event after assigning per-run sequence, timestamp, and context metadata. */
export function emitAgentEvent(event) {
    emitAgentEventIfCurrent(event);
}
export function emitAgentEventForOwner(event, claimId) {
    const enriched = enrichAgentEvent(event, claimId);
    if (enriched) {
        notifyListeners(iterateAgentEventListeners(getAgentEventState(), enriched), enriched);
    }
}
/** Emits run metadata only to the Gateway-owned durable audit projection. */
export function emitAgentAuditEvent(event) {
    const state = getAgentEventState();
    const enriched = enrichAgentEvent(event);
    if (enriched) {
        notifyListeners(state.auditListeners, enriched);
        const phase = event.stream === "lifecycle" ? event.data.phase : undefined;
        if ((phase === "end" || phase === "error") && !getAgentRunContext(event.runId)) {
            // Private synthetic runs bypass public terminal cleanup. Release sequence state only
            // after synchronous audit listeners consume the terminal event and its final ordering.
            state.seqByRun.delete(event.runId);
        }
    }
}
/** Subscribes to sequenced agent events; returns an unsubscribe callback. */
export function onAgentEvent(listener) {
    return registerAgentEventListener(listener);
}
/** Subscribes Gateway internals that consume non-public ownership and routing metadata. */
export function onAgentRuntimeEvent(listener) {
    return registerAgentEventListener(listener);
}
/**
 * Subscribes to one run's sequenced agent events; returns an unsubscribe callback.
 * Prefer this over `onAgentEvent` for a listener that discards other runs: those
 * listeners otherwise run on every concurrent run's events.
 */
export function onAgentEventForRun(runId, listener) {
    return registerAgentEventListener(listener, runId);
}
function registerAgentEventListener(listener, runId) {
    const state = getAgentEventState();
    const bucket = runId === undefined ? state.listeners : (state.runListeners.get(runId) ?? new Map());
    if (!bucket.has(listener)) {
        bucket.set(listener, state.nextListenerId++);
        if (runId !== undefined) {
            state.runListeners.set(runId, bucket);
        }
        state.listenerRevision++;
    }
    return () => {
        if (bucket.delete(listener)) {
            state.listenerRevision++;
        }
        // Only reclaim the bucket this handle registered into; a later subscriber
        // for the same run may already have installed a replacement.
        if (runId !== undefined && bucket.size === 0 && state.runListeners.get(runId) === bucket) {
            state.runListeners.delete(runId);
        }
    };
}
/** Subscribes to private audit-only agent events; returns an unsubscribe callback. */
export function onAgentAuditEvent(listener) {
    return registerListener(getAgentEventState().auditListeners, listener);
}
/** Clears agent event state; test suites with a live Gateway can preserve its listeners. */
export function resetAgentEventsForTest(options) {
    const state = getAgentEventState();
    state.seqByRun.clear();
    resetAgentRunRegistryForTest();
    if (!options?.preserveListeners) {
        state.listeners.clear();
        for (const bucket of state.runListeners.values()) {
            bucket.clear();
        }
        state.runListeners.clear();
        state.auditListeners.clear();
        // Do not reuse IDs: an active dispatch resumes strictly after its last yield.
        state.listenerRevision++;
    }
}
