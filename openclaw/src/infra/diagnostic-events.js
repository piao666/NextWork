// Defines and sanitizes runtime diagnostic event payloads.
import { randomUUID } from "node:crypto";
import { resetInternalDiagnosticEventListenerPresence, setInternalDiagnosticEventListenerCounts, updateInternalDiagnosticEventInterest, } from "./diagnostic-event-listener-presence.js";
import { consumeCoreModelRequestLifecycleDiagnosticEvent, CORE_MODEL_REQUEST_LIFECYCLE_METADATA_KEY, } from "./diagnostic-model-request-provenance.js";
import { isTrustedOtelDiagnosticListener } from "./diagnostic-otel-listener-provenance.js";
import { consumeHostPluginUsageDiagnosticEvent } from "./diagnostic-plugin-usage-provenance.js";
import { consumeCoreSemanticRunProgressDiagnosticEvent, CORE_SEMANTIC_RUN_PROGRESS_METADATA_KEY, } from "./diagnostic-semantic-run-progress-provenance.js";
import { getActiveDiagnosticTraceContext, } from "./diagnostic-trace-context.js";
import { prepareDiagnosticTracePropagation, resetDiagnosticTracePropagationForTest, shouldPrepareDiagnosticTracePropagation, } from "./diagnostic-trace-propagation.js";
import { isBlockedObjectKey } from "./prototype-keys.js";
const MAX_ASYNC_DIAGNOSTIC_EVENTS = 10000;
const MAX_ASYNC_DIAGNOSTIC_EVENTS_PER_TURN = 100;
const DIAGNOSTIC_EVENTS_STATE_KEY = Symbol.for("openclaw.diagnosticEvents.state.v1");
const ASYNC_DIAGNOSTIC_EVENT_TYPES = new Set([
    "tool.execution.started",
    "tool.execution.completed",
    "tool.execution.error",
    "tool.execution.blocked",
    "skill.used",
    "exec.process.completed",
    "exec.approval.followup_suppressed",
    "message.delivery.started",
    "message.delivery.completed",
    "message.delivery.error",
    "talk.event",
    "model.call.started",
    "model.call.completed",
    "model.call.error",
    "run.progress",
    "run.execution_phase",
    "harness.run.completed",
    "harness.run.error",
    "context.assembled",
    "log.record",
]);
const PRIORITY_ASYNC_DIAGNOSTIC_EVENT_TYPES = new Set([
    // Trusted lifecycle terminals must displace best-effort diagnostics; dropping one
    // can strand the recorder's active span after its producer already finished.
    "tool.execution.completed",
    "tool.execution.error",
    "tool.execution.blocked",
    "model.call.completed",
    "model.call.error",
    "harness.run.completed",
    "harness.run.error",
]);
function createDiagnosticEventsState() {
    return {
        marker: DIAGNOSTIC_EVENTS_STATE_KEY,
        enabled: true,
        seq: 0,
        listeners: new Map(),
        trustedListeners: new Map(),
        toolExecutionListeners: new Set(),
        toolExecutionSeq: 0,
        dispatchDepth: 0,
        asyncQueue: [],
        asyncDrainScheduled: false,
        asyncDroppedEvents: 0,
        asyncDroppedTrustedEvents: 0,
        asyncDroppedUntrustedEvents: 0,
        asyncDroppedPriorityEvents: 0,
    };
}
function isDiagnosticEventsState(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const candidate = value;
    return (candidate.marker === DIAGNOSTIC_EVENTS_STATE_KEY &&
        typeof candidate.enabled === "boolean" &&
        typeof candidate.seq === "number" &&
        candidate.listeners instanceof Map &&
        candidate.trustedListeners instanceof Map &&
        (candidate.toolExecutionListeners === undefined ||
            candidate.toolExecutionListeners instanceof Set) &&
        typeof candidate.dispatchDepth === "number" &&
        Array.isArray(candidate.asyncQueue) &&
        typeof candidate.asyncDrainScheduled === "boolean");
}
function getDiagnosticEventsState() {
    const globalRecord = globalThis;
    const existing = globalRecord[DIAGNOSTIC_EVENTS_STATE_KEY];
    if (isDiagnosticEventsState(existing)) {
        existing.asyncDroppedEvents ??= 0;
        existing.asyncDroppedTrustedEvents ??= 0;
        existing.asyncDroppedUntrustedEvents ??= 0;
        existing.asyncDroppedPriorityEvents ??= 0;
        existing.toolExecutionListeners ??= new Set();
        existing.toolExecutionSeq ??= 0;
        return existing;
    }
    const state = createDiagnosticEventsState();
    Object.defineProperty(globalThis, DIAGNOSTIC_EVENTS_STATE_KEY, {
        configurable: true,
        enumerable: false,
        value: state,
        writable: false,
    });
    return state;
}
/** Returns whether diagnostics are enabled for a loaded config; missing config defaults enabled. */
export function isDiagnosticsEnabled(config) {
    return config?.diagnostics?.enabled !== false;
}
/** Sets the process-wide diagnostic dispatcher enable flag. */
export function setDiagnosticsEnabledForProcess(enabled) {
    getDiagnosticEventsState().enabled = enabled;
}
/** Returns the current process-wide diagnostic dispatcher enable flag. */
export function areDiagnosticsEnabledForProcess() {
    return getDiagnosticEventsState().enabled;
}
function isDiagnosticEventListenerInterested(interest, type) {
    return ((!interest?.include || interest.include.includes(type)) && !interest?.exclude?.includes(type));
}
function dispatchDiagnosticEvent(state, enriched, metadata, privateData, options = {}) {
    if (state.dispatchDepth > 100) {
        console.error(`[diagnostic-events] recursion guard tripped at depth=${state.dispatchDepth}, dropping type=${enriched.type}`);
        return;
    }
    state.dispatchDepth += 1;
    try {
        if (!options.trustedListenersOnly) {
            for (const [listener, interest] of state.listeners) {
                if (!isDiagnosticEventListenerInterested(interest, enriched.type)) {
                    continue;
                }
                try {
                    listener(cloneDiagnosticEventForListener(enriched), createDiagnosticMetadataForListener(metadata));
                }
                catch (err) {
                    const errorMessage = err instanceof Error
                        ? (err.stack ?? err.message)
                        : typeof err === "string"
                            ? err
                            : String(err);
                    console.error(`[diagnostic-events] listener error type=${enriched.type} seq=${enriched.seq}: ${errorMessage}`);
                    // Ignore listener failures.
                }
            }
        }
        for (const [listener, interest] of state.trustedListeners) {
            if (!isDiagnosticEventListenerInterested(interest, enriched.type)) {
                continue;
            }
            try {
                const eventForListener = cloneDiagnosticEventForListener(enriched);
                const metadataForListener = createDiagnosticMetadataForListener(metadata);
                if (isTrustedOtelDiagnosticListener(listener)) {
                    listener(eventForListener, metadataForListener, cloneDiagnosticPrivateDataForOtelListener(privateData, options.hostPluginId));
                }
                else {
                    listener(eventForListener, metadataForListener, cloneDiagnosticPrivateDataForListener(privateData));
                }
            }
            catch (err) {
                const errorMessage = err instanceof Error
                    ? (err.stack ?? err.message)
                    : typeof err === "string"
                        ? err
                        : String(err);
                console.error(`[diagnostic-events] trusted listener error type=${enriched.type} seq=${enriched.seq}: ${errorMessage}`);
                // Ignore listener failures.
            }
        }
    }
    finally {
        state.dispatchDepth -= 1;
    }
}
function createDiagnosticMetadataForListener(metadata) {
    return Object.freeze({ ...metadata });
}
function cloneDiagnosticEventForListener(event) {
    return deepFreezeDiagnosticValue(structuredClone(event));
}
function cloneDiagnosticPrivateDataForListener(privateData) {
    if (!privateData) {
        return Object.freeze({});
    }
    return deepFreezeDiagnosticValue(structuredClone(privateData));
}
function cloneDiagnosticPrivateDataForOtelListener(privateData, hostPluginId) {
    // Keep the third-argument transport for independently updated official OTel installs.
    // Only the marked OTel listener receives this host-owned field.
    const cloned = structuredClone(privateData ?? {});
    delete cloned.hostPluginId;
    if (hostPluginId) {
        cloned.hostPluginId = hostPluginId;
    }
    return deepFreezeDiagnosticValue(cloned);
}
function isPriorityAsyncDiagnosticEvent(entry) {
    return entry.metadata.trusted && PRIORITY_ASYNC_DIAGNOSTIC_EVENT_TYPES.has(entry.event.type);
}
function noteAsyncDiagnosticDrop(state, entry) {
    state.asyncDroppedEvents += 1;
    if (entry.metadata.trusted) {
        state.asyncDroppedTrustedEvents += 1;
    }
    else {
        state.asyncDroppedUntrustedEvents += 1;
    }
    if (isPriorityAsyncDiagnosticEvent(entry)) {
        state.asyncDroppedPriorityEvents += 1;
    }
}
function makeRoomForPriorityAsyncDiagnosticEvent(state) {
    const nonPriorityIndex = state.asyncQueue.findIndex((entry) => !isPriorityAsyncDiagnosticEvent(entry));
    if (nonPriorityIndex >= 0) {
        return state.asyncQueue.splice(nonPriorityIndex, 1)[0];
    }
    return state.asyncQueue.shift();
}
function deepFreezeDiagnosticValue(value, seen = new WeakSet()) {
    if (!value || typeof value !== "object") {
        return value;
    }
    if (seen.has(value)) {
        return value;
    }
    seen.add(value);
    if (Array.isArray(value)) {
        for (const item of value) {
            deepFreezeDiagnosticValue(item, seen);
        }
        return Object.freeze(value);
    }
    for (const nested of Object.values(value)) {
        deepFreezeDiagnosticValue(nested, seen);
    }
    return Object.freeze(value);
}
function scheduleAsyncDiagnosticDrain(state) {
    if (state.asyncDrainScheduled) {
        return;
    }
    state.asyncDrainScheduled = true;
    setImmediate(() => {
        state.asyncDrainScheduled = false;
        const batch = state.asyncQueue.splice(0, MAX_ASYNC_DIAGNOSTIC_EVENTS_PER_TURN);
        for (const entry of batch) {
            dispatchDiagnosticEvent(state, entry.event, entry.metadata, entry.privateData, {
                hostPluginId: entry.hostPluginId,
                trustedListenersOnly: entry.trustedListenersOnly,
            });
        }
        if (state.asyncQueue.length > 0) {
            scheduleAsyncDiagnosticDrain(state);
            return;
        }
        dispatchAsyncDiagnosticDropSummary(state);
    });
}
function dispatchAsyncDiagnosticDropSummary(state) {
    if (state.asyncDroppedEvents <= 0) {
        return;
    }
    const droppedEvents = state.asyncDroppedEvents;
    const droppedTrustedEvents = state.asyncDroppedTrustedEvents;
    const droppedUntrustedEvents = state.asyncDroppedUntrustedEvents;
    const droppedPriorityEvents = state.asyncDroppedPriorityEvents;
    state.asyncDroppedEvents = 0;
    state.asyncDroppedTrustedEvents = 0;
    state.asyncDroppedUntrustedEvents = 0;
    state.asyncDroppedPriorityEvents = 0;
    const event = enrichDiagnosticEvent(state, {
        type: "diagnostic.async_queue.dropped",
        droppedEvents,
        ...(droppedTrustedEvents > 0 ? { droppedTrustedEvents } : {}),
        ...(droppedUntrustedEvents > 0 ? { droppedUntrustedEvents } : {}),
        ...(droppedPriorityEvents > 0 ? { droppedPriorityEvents } : {}),
        queueLength: state.asyncQueue.length,
        maxQueueLength: MAX_ASYNC_DIAGNOSTIC_EVENTS,
        drainBatchSize: MAX_ASYNC_DIAGNOSTIC_EVENTS_PER_TURN,
    });
    dispatchDiagnosticEvent(state, event, createInternalDiagnosticMetadata(false));
}
/** Waits until async diagnostic events queued when called are no longer pending. */
export async function waitForDiagnosticEventsDrained() {
    const state = getDiagnosticEventsState();
    const targetSeq = state.asyncQueue.at(-1)?.event.seq;
    if (targetSeq === undefined) {
        return;
    }
    // The queue is append-ordered by seq, so a newer head means this snapshot drained or dropped.
    while ((state.asyncQueue[0]?.event.seq ?? Number.POSITIVE_INFINITY) <= targetSeq) {
        await new Promise((resolve) => {
            setImmediate(resolve);
        });
    }
}
function enrichDiagnosticEvent(state, event) {
    const enriched = {};
    for (const [key, value] of Object.entries(event)) {
        if (isBlockedObjectKey(key)) {
            continue;
        }
        enriched[key] = value;
    }
    enriched.trace ??= getActiveDiagnosticTraceContext();
    state.seq += 1;
    enriched.seq = state.seq;
    enriched.ts = Date.now();
    return enriched;
}
function createInternalDiagnosticMetadata(trusted) {
    return { internal: true, trusted };
}
function emitDiagnosticEventWithTrust(event, trusted, options = {}) {
    const state = getDiagnosticEventsState();
    if (trusted && isToolExecutionEventInput(event)) {
        dispatchTrustedToolExecutionEvent(state, event);
    }
    if (!state.enabled) {
        return;
    }
    if (event.type === "security.event" && options.allowSecurityEvent !== true) {
        return;
    }
    const enriched = enrichDiagnosticEvent(state, event);
    const { hostPluginId, internal = false, privateData } = options;
    const trustedTraceContext = options.trustedTraceContext === true;
    const metadata = {
        ...(internal ? createInternalDiagnosticMetadata(trusted) : { trusted }),
        ...(options.coreModelRequestLifecycle
            ? { [CORE_MODEL_REQUEST_LIFECYCLE_METADATA_KEY]: options.coreModelRequestLifecycle }
            : {}),
        ...(options.coreSemanticRunProgress === true
            ? { [CORE_SEMANTIC_RUN_PROGRESS_METADATA_KEY]: true }
            : {}),
        ...(trustedTraceContext ? { trustedTraceContext } : {}),
    };
    const prepareTracePropagation = trusted && shouldPrepareDiagnosticTracePropagation(enriched);
    if (ASYNC_DIAGNOSTIC_EVENT_TYPES.has(enriched.type)) {
        if (state.asyncQueue.length >= MAX_ASYNC_DIAGNOSTIC_EVENTS) {
            if (!trusted || !PRIORITY_ASYNC_DIAGNOSTIC_EVENT_TYPES.has(enriched.type)) {
                noteAsyncDiagnosticDrop(state, { event: enriched, metadata, privateData, hostPluginId });
                return;
            }
            const droppedEntry = makeRoomForPriorityAsyncDiagnosticEvent(state);
            if (droppedEntry) {
                noteAsyncDiagnosticDrop(state, droppedEntry);
            }
        }
        state.asyncQueue.push({ event: enriched, metadata, privateData, hostPluginId });
        if (prepareTracePropagation) {
            prepareDiagnosticTracePropagation(cloneDiagnosticEventForListener(enriched), createDiagnosticMetadataForListener(metadata));
        }
        scheduleAsyncDiagnosticDrain(state);
        return;
    }
    if (prepareTracePropagation) {
        prepareDiagnosticTracePropagation(cloneDiagnosticEventForListener(enriched), createDiagnosticMetadataForListener(metadata));
    }
    dispatchDiagnosticEvent(state, enriched, metadata, privateData, { hostPluginId });
}
function isToolExecutionEventInput(event) {
    return (event.type === "tool.execution.started" ||
        event.type === "tool.execution.completed" ||
        event.type === "tool.execution.error" ||
        event.type === "tool.execution.blocked");
}
function dispatchTrustedToolExecutionEvent(state, event) {
    state.toolExecutionSeq += 1;
    let enriched;
    try {
        enriched = deepFreezeDiagnosticValue(structuredClone({ ...event, seq: state.toolExecutionSeq, ts: Date.now() }));
    }
    catch (error) {
        console.error(`[diagnostic-events] tool execution clone error type=${event.type}: ${String(error)}`);
        return;
    }
    for (const listener of state.toolExecutionListeners) {
        try {
            listener(enriched);
        }
        catch (error) {
            console.error(`[diagnostic-events] tool execution listener error type=${enriched.type} seq=${enriched.seq}: ${String(error)}`);
        }
    }
}
/** Emits an untrusted diagnostic event from external/plugin-facing code. */
export function emitDiagnosticEvent(event) {
    emitDiagnosticEventWithTrust(event, false);
}
/** Emits an untrusted event whose trace context came from OpenClaw-owned scope. */
export function emitDiagnosticEventWithTrustedTraceContext(event) {
    emitDiagnosticEventWithTrust(event, false, { trustedTraceContext: true });
}
/** Emits an untrusted diagnostic event tagged as internal dispatcher provenance. */
export function emitInternalDiagnosticEvent(event) {
    emitDiagnosticEventWithTrust(event, false, { internal: true });
}
/** Returns the latest diagnostic event sequence number assigned in this process. */
export function getInternalDiagnosticEventSequence() {
    return getDiagnosticEventsState().seq;
}
/** Emits a trusted diagnostic event from core/runtime-owned instrumentation. */
export function emitTrustedDiagnosticEvent(event) {
    const hostPluginId = consumeHostPluginUsageDiagnosticEvent(event);
    const coreSemanticRunProgress = consumeCoreSemanticRunProgressDiagnosticEvent(event);
    emitDiagnosticEventWithTrust(event, true, {
        ...(hostPluginId ? { hostPluginId, internal: true } : {}),
        ...(coreSemanticRunProgress ? { coreSemanticRunProgress: true } : {}),
    });
}
/** Keeps trusted internal skill accounting alive when optional diagnostics are disabled. */
export function emitTrustedSkillUsedDiagnosticEvent(event, privateData) {
    const state = getDiagnosticEventsState();
    if (state.enabled) {
        emitDiagnosticEventWithTrust(event, true, { privateData });
        return;
    }
    const queued = {
        event: enrichDiagnosticEvent(state, event),
        metadata: { trusted: true },
        privateData,
        trustedListenersOnly: true,
    };
    if (state.asyncQueue.length >= MAX_ASYNC_DIAGNOSTIC_EVENTS) {
        noteAsyncDiagnosticDrop(state, queued);
        return;
    }
    state.asyncQueue.push(queued);
    scheduleAsyncDiagnosticDrain(state);
}
/** Emits a trusted diagnostic event with private listener-only payload data. */
export function emitTrustedDiagnosticEventWithPrivateData(event, privateData) {
    const coreModelRequestLifecycle = consumeCoreModelRequestLifecycleDiagnosticEvent(event);
    if (!privateData || !Object.hasOwn(privateData, "hostPluginId")) {
        emitDiagnosticEventWithTrust(event, true, { coreModelRequestLifecycle, privateData });
        return;
    }
    // Plugin-facing emitters may provide trusted private content, but host attribution
    // is reserved for the object-identity provenance consumed above.
    const sanitized = {
        ...privateData,
    };
    delete sanitized.hostPluginId;
    emitDiagnosticEventWithTrust(event, true, {
        coreModelRequestLifecycle,
        privateData: sanitized,
    });
}
/** Emits a trusted canonical security event from core-owned enforcement boundaries. */
export function emitTrustedSecurityEvent(event) {
    emitDiagnosticEventWithTrust({
        type: "security.event",
        ...event,
        eventId: event.eventId ?? randomUUID(),
    }, true, { allowSecurityEvent: true });
}
/** Emits a trusted model failover diagnostic event. */
export function emitFailoverEvent(event) {
    emitTrustedDiagnosticEvent({
        type: "model.failover",
        ...event,
    });
}
/** Subscribes to diagnostic events with dispatcher metadata. */
export function onInternalDiagnosticEvent(listener, filter) {
    const state = getDiagnosticEventsState();
    if (state.listeners.has(listener)) {
        updateInternalDiagnosticEventInterest(state.listeners.get(listener), -1);
    }
    state.listeners.set(listener, filter);
    updateInternalDiagnosticEventInterest(filter, 1);
    setInternalDiagnosticEventListenerCounts(state.listeners.size, state.trustedListeners.size);
    return () => {
        const interest = state.listeners.get(listener);
        if (state.listeners.delete(listener)) {
            updateInternalDiagnosticEventInterest(interest, -1);
        }
        setInternalDiagnosticEventListenerCounts(state.listeners.size, state.trustedListeners.size);
    };
}
/** Subscribes to diagnostic events plus trusted private payload data. */
export function onTrustedInternalDiagnosticEvent(listener, filter) {
    const state = getDiagnosticEventsState();
    if (state.trustedListeners.has(listener)) {
        updateInternalDiagnosticEventInterest(state.trustedListeners.get(listener), -1);
    }
    state.trustedListeners.set(listener, filter);
    updateInternalDiagnosticEventInterest(filter, 1);
    setInternalDiagnosticEventListenerCounts(state.listeners.size, state.trustedListeners.size);
    return () => {
        const interest = state.trustedListeners.get(listener);
        if (state.trustedListeners.delete(listener)) {
            updateInternalDiagnosticEventInterest(interest, -1);
        }
        setInternalDiagnosticEventListenerCounts(state.listeners.size, state.trustedListeners.size);
    };
}
/** Subscribes to trusted metadata-only tool execution events, even when diagnostics are disabled. */
export function onTrustedToolExecutionEvent(listener) {
    const state = getDiagnosticEventsState();
    state.toolExecutionListeners.add(listener);
    return () => {
        state.toolExecutionListeners.delete(listener);
    };
}
/** Checks currently queued async diagnostic events without draining the queue. */
export function hasPendingInternalDiagnosticEvent(predicate) {
    const state = getDiagnosticEventsState();
    for (const entry of state.asyncQueue) {
        let event;
        try {
            event = cloneDiagnosticEventForListener(entry.event);
        }
        catch {
            continue;
        }
        if (predicate(event, createDiagnosticMetadataForListener(entry.metadata))) {
            return true;
        }
    }
    return false;
}
/** Subscribes to public untrusted diagnostic events only. */
export function onDiagnosticEvent(listener) {
    return onInternalDiagnosticEvent((event, metadata) => {
        if (metadata.trusted) {
            return;
        }
        listener(event);
    }, { exclude: ["log.record"] });
}
/** Returns whether listener metadata marks dispatcher-internal provenance. */
export function isInternalDiagnosticEventMetadata(metadata) {
    return metadata.internal === true;
}
/** Resets dispatcher state between tests. */
export function resetDiagnosticEventsForTest() {
    const state = getDiagnosticEventsState();
    state.enabled = true;
    state.seq = 0;
    state.listeners.clear();
    state.trustedListeners.clear();
    resetInternalDiagnosticEventListenerPresence();
    state.toolExecutionListeners.clear();
    state.toolExecutionSeq = 0;
    state.dispatchDepth = 0;
    state.asyncQueue = [];
    state.asyncDrainScheduled = false;
    state.asyncDroppedEvents = 0;
    state.asyncDroppedTrustedEvents = 0;
    state.asyncDroppedUntrustedEvents = 0;
    state.asyncDroppedPriorityEvents = 0;
    resetDiagnosticTracePropagationForTest();
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
