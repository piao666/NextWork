import { getRuntimeConfig } from "../../../config/config.js";
import { callGateway } from "../../../gateway/call.js";
import { onAgentEvent } from "../../../infra/agent-events.js";
import { createLazyImportLoader, createLazyPromiseLoader } from "../../../shared/lazy-promise.js";
import { importRuntimeModule } from "../../../shared/runtime-import.js";
import { resolveAgentTimeoutMs } from "../../timeout.js";
import { persistSubagentRunsToDisk, persistSubagentRunsToDiskOrThrow, restoreSubagentRunsFromDisk, } from "./subagent-registry-state.js";
const subagentAnnounceLoader = createLazyImportLoader(() => import("../announce/subagent-announce.js"));
const browserCleanupLoader = createLazyImportLoader(() => import("../../../browser-lifecycle-cleanup.js"));
async function loadSubagentAnnounceModule() {
    return await subagentAnnounceLoader.load();
}
async function loadCleanupBrowserSessionsForLifecycleEnd() {
    return (await browserCleanupLoader.load()).cleanupBrowserSessionsForLifecycleEnd;
}
const defaultSubagentRegistryDeps = {
    callGateway,
    captureSubagentCompletionReply: async (sessionKey, options) => (await loadSubagentAnnounceModule()).captureSubagentCompletionReply(sessionKey, options),
    cleanupBrowserSessionsForLifecycleEnd: async (params) => (await loadCleanupBrowserSessionsForLifecycleEnd())(params),
    getRuntimeConfig,
    onAgentEvent,
    persistSubagentRunsToDisk,
    persistSubagentRunsToDiskOrThrow,
    resolveAgentTimeoutMs,
    restoreSubagentRunsFromDisk,
    runSubagentAnnounceFlow: async (params) => (await loadSubagentAnnounceModule()).runSubagentAnnounceFlow(params),
    maybeWakeRequesterAfterAllChildrenSettled: async (params) => (await import("../announce/subagent-announce.requester-settle-wake.js")).maybeWakeRequesterAfterAllChildrenSettled(params),
};
export let subagentRegistryDeps = defaultSubagentRegistryDeps;
const SUBAGENT_REGISTRY_RUNTIME_SPEC = ["./subagent-registry.runtime", ".js"];
// All three capabilities belong to the same lazy runtime module and lifecycle.
const subagentRegistryRuntimeLoader = createLazyPromiseLoader(() => importRuntimeModule(import.meta.url, SUBAGENT_REGISTRY_RUNTIME_SPEC));
const subagentRegistryPluginRuntimeLoader = createLazyPromiseLoader(() => import("../../runtime-plugins.js"));
export async function loadSubagentRegistryPluginRuntimeHandle(params) {
    const configuredLoader = subagentRegistryDeps.loadAgentRuntimePluginRegistryHandle;
    if (configuredLoader) {
        return configuredLoader(params);
    }
    return (await subagentRegistryPluginRuntimeLoader.load()).loadAgentRuntimePluginRegistryHandle(params);
}
export async function resolveSubagentRegistryContextEngine(cfg, options) {
    const runtime = await subagentRegistryRuntimeLoader.load();
    const ensureContextEnginesInitialized = subagentRegistryDeps.ensureContextEnginesInitialized ?? runtime.ensureContextEnginesInitialized;
    const resolveContextEngine = subagentRegistryDeps.resolveContextEngine ?? runtime.resolveContextEngine;
    ensureContextEnginesInitialized();
    return await resolveContextEngine(cfg, options);
}
export function setSubagentRegistryDepsForTest(overrides) {
    subagentRegistryDeps = overrides
        ? { ...defaultSubagentRegistryDeps, ...overrides }
        : defaultSubagentRegistryDeps;
}
export function resetSubagentRegistryRuntimeLoadersForTests() {
    subagentRegistryRuntimeLoader.clear();
    subagentRegistryPluginRuntimeLoader.clear();
    subagentAnnounceLoader.clear();
    browserCleanupLoader.clear();
}
