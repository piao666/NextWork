import { normalizeAgentId } from "@openclaw/normalization-core/agent-id";
import { tryResolveLegacyCompatibilityAgentId } from "../agents/agent-scope-config.js";
import { getRetainedLegacyDefaultAgentId, setRetainedLegacyDefaultAgentId, } from "./legacy.default-agent-owner-state.js";
export function retainLegacyDefaultAgentId(config, agentId) {
    setRetainedLegacyDefaultAgentId(config, agentId ? normalizeAgentId(agentId) : undefined);
    return config;
}
export function inheritLegacyDefaultAgentId(source, target) {
    return retainLegacyDefaultAgentId(target, tryGetLegacyDefaultAgentId(source));
}
export function tryGetLegacyDefaultAgentId(config) {
    return getRetainedLegacyDefaultAgentId(config);
}
export { tryResolveLegacyCompatibilityAgentId } from "../agents/agent-scope-config.js";
export function resolveSessionStoreCompatibilityAgentId(config) {
    const persistedAgentId = config.agents?.defaults?.sessionStore?.agentId?.trim();
    return persistedAgentId
        ? normalizeAgentId(persistedAgentId)
        : (tryResolveLegacyCompatibilityAgentId(config) ?? "main");
}
