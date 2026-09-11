import { callGateway, dispatchGatewayMethodInProcess, ensureContextEnginesInitialized, forkSessionEntryFromParent, getGlobalHookRunner, getRuntimeConfig, hasInProcessGatewayContext, loadPreparedModelCatalog, resolveProviderRefOwnership, resolveContextEngine, } from "./subagent-spawn.runtime.js";
const defaultSubagentSpawnDeps = {
    callGateway,
    dispatchGatewayMethodInProcess,
    forkSessionEntryFromParent,
    getGlobalHookRunner,
    getRuntimeConfig,
    hasInProcessGatewayContext,
    ensureContextEnginesInitialized,
    loadPreparedModelCatalog,
    resolveProviderRefOwnership,
    resolveContextEngine,
};
let subagentSpawnDeps = defaultSubagentSpawnDeps;
export function getSubagentSpawnDeps() {
    return subagentSpawnDeps;
}
export function setSubagentSpawnDepsForTest(overrides) {
    subagentSpawnDeps = overrides
        ? {
            ...defaultSubagentSpawnDeps,
            ...overrides,
        }
        : defaultSubagentSpawnDeps;
}
