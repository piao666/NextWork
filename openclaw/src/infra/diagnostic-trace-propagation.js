import { formatDiagnosticTraceparent, } from "./diagnostic-trace-context.js";
const DIAGNOSTIC_TRACE_PROPAGATION_STATE_KEY = Symbol.for("openclaw.diagnosticTracePropagation.state.v1");
function createDiagnosticTracePropagationState() {
    return {
        marker: DIAGNOSTIC_TRACE_PROPAGATION_STATE_KEY,
        bridges: new Set(),
    };
}
function isDiagnosticTracePropagationState(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const candidate = value;
    return (candidate.marker === DIAGNOSTIC_TRACE_PROPAGATION_STATE_KEY && candidate.bridges instanceof Set);
}
function getDiagnosticTracePropagationState() {
    const globalRecord = globalThis;
    const existing = globalRecord[DIAGNOSTIC_TRACE_PROPAGATION_STATE_KEY];
    if (isDiagnosticTracePropagationState(existing)) {
        return existing;
    }
    const state = createDiagnosticTracePropagationState();
    Object.defineProperty(globalThis, DIAGNOSTIC_TRACE_PROPAGATION_STATE_KEY, {
        configurable: true,
        enumerable: false,
        value: state,
        writable: false,
    });
    return state;
}
function activeDiagnosticTracePropagationBridge() {
    return Array.from(getDiagnosticTracePropagationState().bridges).at(-1);
}
export function registerDiagnosticTracePropagationBridge(bridge) {
    const state = getDiagnosticTracePropagationState();
    // The global registry crosses preloaded and plugin-owned SDK copies. Erase
    // event types only inside that registry; callers keep the exact typed seam.
    const registered = bridge;
    state.bridges.add(registered);
    return () => {
        state.bridges.delete(registered);
    };
}
export function shouldPrepareDiagnosticTracePropagation(event) {
    const bridge = activeDiagnosticTracePropagationBridge();
    if (!bridge?.prepareEvent) {
        return false;
    }
    if (!bridge.shouldPrepareEvent) {
        return true;
    }
    try {
        return bridge.shouldPrepareEvent(event);
    }
    catch (error) {
        console.error(`[diagnostic-trace-propagation] prepare filter error: ${String(error)}`);
        return false;
    }
}
export function prepareDiagnosticTracePropagation(event, metadata) {
    const bridge = activeDiagnosticTracePropagationBridge();
    if (!bridge?.prepareEvent) {
        return;
    }
    try {
        bridge.prepareEvent(event, metadata);
    }
    catch (error) {
        console.error(`[diagnostic-trace-propagation] prepare error type=${event.type} seq=${event.seq}: ${String(error)}`);
    }
}
function resolveDiagnosticTraceContextForPropagation(traceContext) {
    const bridge = activeDiagnosticTracePropagationBridge();
    if (!bridge) {
        return { active: false };
    }
    try {
        return {
            active: true,
            traceContext: bridge.resolveTraceContext(traceContext),
        };
    }
    catch (error) {
        // An active exporter owns propagation. Falling back to diagnostic ids here
        // would name a parent span that the exporter never created.
        console.error(`[diagnostic-trace-propagation] resolve error: ${String(error)}`);
        return { active: true, traceContext: undefined };
    }
}
/** Formats the exporter-owned context when one is active, suppressing unresolved identities. */
export function formatPropagatedDiagnosticTraceparent(traceContext) {
    if (!traceContext) {
        return undefined;
    }
    const resolution = resolveDiagnosticTraceContextForPropagation(traceContext);
    return formatDiagnosticTraceparent(resolution.active ? resolution.traceContext : traceContext);
}
export function resetDiagnosticTracePropagationForTest() {
    getDiagnosticTracePropagationState().bridges.clear();
}
