import { createSubsystemLogger } from "../../logging/subsystem.js";
import { createReplyTimingTracker } from "./reply-timing-tracker.js";
const agentTurnTimingLog = createSubsystemLogger("auto-reply/agent-turn-timing");
export function createAgentTurnTimingTracker(options = {}) {
    const timing = createReplyTimingTracker({
        log: agentTurnTimingLog,
        enabled: options.profilerEnabled === true,
        formatMessage: (params, summary, stages) => {
            const identity = `runId=${params.runId} sessionId=${params.sessionId ?? "unknown"} sessionKey=${params.sessionKey ?? "unknown"}`;
            return "milestone" in params
                ? `agent turn milestone ${identity} milestone=${params.milestone} totalMs=${summary.totalMs} stages=${stages}`
                : `agent turn timings ${identity} outcome=${params.outcome} totalMs=${summary.totalMs} stages=${stages}${params.error ? ` error="${params.error}"` : ""}`;
        },
        detailKeys: (params) => "milestone" in params
            ? ["runId", "sessionId", "sessionKey", "milestone"]
            : ["runId", "sessionId", "sessionKey", "outcome", "error"],
    });
    return {
        measure: timing.measure,
        measureSync: timing.measureSync,
        logIfSlow(params) {
            const { runId, sessionId, sessionKey, outcome, error } = params;
            timing.logIfSlow({ runId, sessionId, sessionKey, outcome, error });
        },
        logMilestoneIfSlow(params) {
            const { runId, sessionId, sessionKey, milestone } = params;
            timing.logIfSlow({ runId, sessionId, sessionKey, milestone }, { repeat: true });
        },
    };
}
