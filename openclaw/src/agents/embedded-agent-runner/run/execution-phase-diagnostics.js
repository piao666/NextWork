// Bridges embedded-runner execution milestones onto the diagnostic bus as
// session-correlated run.execution_phase events, so external status surfaces
// can observe turn startup without a control-UI subscription.
import { areDiagnosticsEnabledForProcess, emitDiagnosticEvent, } from "../../../infra/diagnostic-events.js";
/**
 * Wraps params.onExecutionPhase so every phase transition also emits a
 * run.execution_phase diagnostic event. Applied once at the runner entry;
 * downstream call sites all read the forwarded callback. Session compaction
 * can rotate the session id mid-run, so the wrapper tracks the current id via
 * onSessionIdChanged instead of capturing the initial value. The returned
 * params always carry both callbacks (the wrapper installs them), so callers
 * can invoke them unconditionally.
 */
export function withExecutionPhaseDiagnostics(params) {
    const forwardPhase = params.onExecutionPhase;
    const forwardSessionIdChanged = params.onSessionIdChanged;
    let currentSessionId = params.sessionId;
    const onSessionIdChanged = (sessionId) => {
        currentSessionId = sessionId;
        forwardSessionIdChanged?.(sessionId);
    };
    const onExecutionPhase = (info) => {
        if (areDiagnosticsEnabledForProcess()) {
            emitDiagnosticEvent({
                type: "run.execution_phase",
                runId: params.runId,
                sessionId: currentSessionId,
                sessionKey: params.sessionKey,
                ...info,
            });
        }
        forwardPhase?.(info);
    };
    return { ...params, onExecutionPhase, onSessionIdChanged };
}
