import { measureDiagnosticsTimelineSpan } from "../infra/diagnostics-timeline.js";
/** Measures local agent startup work before the canonical provider-preparation spans begin. */
export function measureAgentStartup(stage, run, options = {}) {
    return measureDiagnosticsTimelineSpan("agent.startup", run, {
        config: options.config,
        env: options.env,
        phase: "agent.startup",
        attributes: { stage },
    });
}
