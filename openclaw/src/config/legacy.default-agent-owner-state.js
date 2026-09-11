// Config materialization carries this upgrade-only fact without restoring the retired marker.
const legacyDefaultAgentIdByConfig = new WeakMap();
export function setRetainedLegacyDefaultAgentId(config, agentId) {
    if (agentId) {
        legacyDefaultAgentIdByConfig.set(config, agentId);
    }
    else {
        legacyDefaultAgentIdByConfig.delete(config);
    }
}
export function getRetainedLegacyDefaultAgentId(config) {
    return legacyDefaultAgentIdByConfig.get(config);
}
