import { isSubagentSessionKey } from "../sessions/session-key-utils.js";
export function createRequesterYieldCallback(params) {
    const selfClaimed = isSubagentSessionKey(params.requesterSessionKey);
    const hasRegistryClaim = Boolean(params.requesterSessionKey && params.requesterTurnRunId);
    if (!params.claimYieldCompletion && !selfClaimed && !hasRegistryClaim) {
        return undefined;
    }
    return async () => {
        // Runtime claims are observational. Check them before durable registry state
        // so a runtime failure cannot record a yield that never reaches onYield.
        const runtimeClaimed = (await params.claimYieldCompletion?.()) ?? false;
        if (!hasRegistryClaim) {
            return runtimeClaimed || selfClaimed;
        }
        const { markRequesterTurnYielded } = await import("./subagents/registry/subagent-registry.js");
        const registryClaimed = markRequesterTurnYielded({
            requesterSessionKey: params.requesterSessionKey,
            requesterAgentId: params.requesterAgentId,
            requesterTurnRunId: params.requesterTurnRunId,
        }) > 0;
        return runtimeClaimed || selfClaimed || registryClaimed;
    };
}
