import { tryResolveSessionCompatibilityOwnerAgentId } from "../session-request-agent.js";
export function resolveChatSendStopOwnerScope(params) {
    return {
        agentId: params.selectedAgentId,
        defaultAgentId: tryResolveSessionCompatibilityOwnerAgentId(params.cfg, params.sessionKey),
    };
}
