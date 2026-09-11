import { measureDiagnosticsTimelineSpan, measureDiagnosticsTimelineSpanSync, } from "../../../infra/diagnostics-timeline.js";
function timingOptions(stage, options) {
    return {
        config: options.config,
        env: options.env,
        phase: "agent.prepare",
        attributes: { stage },
    };
}
/** Measures async pre-provider work under the canonical agent preparation span. */
export function measureEmbeddedAgentPreparation(stage, run, options = {}) {
    return measureDiagnosticsTimelineSpan("agent.prepare", run, timingOptions(stage, options));
}
/** Measures synchronous pre-provider work under the canonical agent preparation span. */
export function measureEmbeddedAgentPreparationSync(stage, run, options = {}) {
    return measureDiagnosticsTimelineSpanSync("agent.prepare", run, timingOptions(stage, options));
}
