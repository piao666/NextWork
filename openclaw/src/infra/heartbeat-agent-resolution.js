import { tryResolveAmbientOwnerAgentId } from "../agents/agent-scope-config.js";
export function tryResolveAmbientHeartbeatAgentId(cfg) {
    return tryResolveAmbientOwnerAgentId(cfg, cfg.agents?.defaults?.heartbeat?.agentId);
}
