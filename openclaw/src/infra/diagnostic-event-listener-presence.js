/** Process-wide listener counts used to avoid telemetry work without consumers. */
const DIAGNOSTIC_EVENT_LISTENER_PRESENCE_KEY = Symbol.for("openclaw.diagnosticEventListenerPresence.v1");
function getDiagnosticEventListenerPresence() {
    const globalRecord = globalThis;
    const existing = globalRecord[DIAGNOSTIC_EVENT_LISTENER_PRESENCE_KEY];
    if (existing &&
        typeof existing === "object" &&
        existing.marker ===
            DIAGNOSTIC_EVENT_LISTENER_PRESENCE_KEY) {
        const state = existing;
        state.broadInterestCount ??= 0;
        state.eventInterestDeltas ??= new Map();
        return state;
    }
    const state = {
        broadInterestCount: 0,
        eventInterestDeltas: new Map(),
        marker: DIAGNOSTIC_EVENT_LISTENER_PRESENCE_KEY,
        internalCount: 0,
        trustedCount: 0,
    };
    Object.defineProperty(globalThis, DIAGNOSTIC_EVENT_LISTENER_PRESENCE_KEY, {
        configurable: true,
        enumerable: false,
        value: state,
        writable: false,
    });
    return state;
}
function updateEventInterestDelta(state, type, delta) {
    const next = (state.eventInterestDeltas.get(type) ?? 0) + delta;
    if (next === 0) {
        state.eventInterestDeltas.delete(type);
    }
    else {
        state.eventInterestDeltas.set(type, next);
    }
}
export function updateInternalDiagnosticEventInterest(interest, delta) {
    const state = getDiagnosticEventListenerPresence();
    if (interest?.include) {
        for (const type of new Set(interest.include)) {
            if (!interest.exclude?.includes(type)) {
                updateEventInterestDelta(state, type, delta);
            }
        }
        return;
    }
    state.broadInterestCount += delta;
    for (const type of new Set(interest?.exclude ?? [])) {
        updateEventInterestDelta(state, type, -delta);
    }
}
export function hasInternalDiagnosticEventInterest(type) {
    const state = getDiagnosticEventListenerPresence();
    return state.broadInterestCount + (state.eventInterestDeltas.get(type) ?? 0) > 0;
}
export function resetInternalDiagnosticEventListenerPresence() {
    const state = getDiagnosticEventListenerPresence();
    state.internalCount = 0;
    state.trustedCount = 0;
    state.broadInterestCount = 0;
    state.eventInterestDeltas.clear();
}
export function setInternalDiagnosticEventListenerCounts(internalCount, trustedCount) {
    const state = getDiagnosticEventListenerPresence();
    state.internalCount = internalCount;
    state.trustedCount = trustedCount;
}
export function hasInternalDiagnosticEventListeners() {
    const state = getDiagnosticEventListenerPresence();
    return state.internalCount > 0 || state.trustedCount > 0;
}
