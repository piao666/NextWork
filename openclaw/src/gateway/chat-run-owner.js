import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { normalizeAgentId, parseAgentSessionKey } from "../routing/session-key.js";
export function resolveChatRunOwnerAgentId(params) {
    const ownerAgentId = normalizeOptionalString(params.agentId) ??
        parseAgentSessionKey(params.sessionKey)?.agentId ??
        normalizeOptionalString(params.defaultAgentId);
    return ownerAgentId ? normalizeAgentId(ownerAgentId) : undefined;
}
export function chatRunBelongsToAgent(params, agentId) {
    return resolveChatRunOwnerAgentId(params) === normalizeAgentId(agentId);
}
export function chatRunBelongsToSelectedAgent(params) {
    const selectedAgentId = normalizeOptionalString(params.selectedAgentId);
    return selectedAgentId ? chatRunBelongsToAgent(params, selectedAgentId) : false;
}
