import { resolveAgentConfig } from "./agent-scope.js";
/** Resolves effective tool loop-detection config by overlaying agent settings on globals. */
export function resolveToolLoopDetectionConfig(params) {
    const global = params.cfg?.tools?.loopDetection;
    const agent = params.agentId && params.cfg
        ? resolveAgentConfig(params.cfg, params.agentId)?.tools?.loopDetection
        : undefined;
    if (!agent) {
        return global;
    }
    if (!global) {
        return agent;
    }
    return { enabled: agent.enabled ?? global.enabled };
}
