import { runAgentFallbackCandidates } from "./agent-runner-fallback-candidate.js";
import { settleAgentFallbackCycle } from "./agent-runner-fallback-settlement.js";
/** Runs one fallback chain, then settles its terminal lifecycle state. */
export async function executeAgentFallbackCycle(params) {
    const fallbackResult = await runAgentFallbackCandidates(params);
    params.timing.logIfSlow({
        runId: params.runId,
        sessionId: params.turn.followupRun.run.sessionId,
        sessionKey: params.turn.sessionKey,
        outcome: "completed",
    });
    return settleAgentFallbackCycle({ cycle: params, fallbackResult });
}
