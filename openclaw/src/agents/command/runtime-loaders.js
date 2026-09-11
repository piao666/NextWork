import { createLazyImportLoader } from "../../shared/lazy-promise.js";
const attemptExecutionRuntimeLoader = createLazyImportLoader(() => import("./attempt-execution.runtime.js"));
const acpManagerRuntimeLoader = createLazyImportLoader(() => import("../../acp/control-plane/manager.js"));
const acpPolicyRuntimeLoader = createLazyImportLoader(() => import("../../acp/policy.js"));
const acpRuntimeErrorsRuntimeLoader = createLazyImportLoader(() => import("../../acp/runtime/errors.js"));
const acpSessionIdentifiersRuntimeLoader = createLazyImportLoader(() => import("@openclaw/acp-core/runtime/session-identifiers"));
const deliveryRuntimeLoader = createLazyImportLoader(() => import("./delivery.runtime.js"));
const sessionStoreRuntimeLoader = createLazyImportLoader(() => import("./session-store.runtime.js"));
const cliCompactionRuntimeLoader = createLazyImportLoader(() => import("./cli-compaction.js"));
const agentRunnerMemoryRuntimeLoader = createLazyImportLoader(() => import("../../auto-reply/reply/agent-runner-memory.js"));
const transcriptResolveRuntimeLoader = createLazyImportLoader(() => import("../../config/sessions/transcript-resolve.runtime.js"));
const transcriptAppendRuntimeLoader = createLazyImportLoader(() => import("../../config/sessions/transcript.runtime.js"));
const cliDepsRuntimeLoader = createLazyImportLoader(() => import("../../cli/deps.js"));
const execDefaultsRuntimeLoader = createLazyImportLoader(() => import("../exec-defaults.js"));
const skillsRuntimeLoader = createLazyImportLoader(async () => {
    const [remote, sessionSnapshot] = await Promise.all([
        import("../../skills/runtime/remote.js"),
        import("../../skills/runtime/session-snapshot.js"),
    ]);
    return {
        getRemoteSkillEligibility: remote.getRemoteSkillEligibility,
        resolveReusableWorkspaceSkillSnapshot: sessionSnapshot.resolveReusableWorkspaceSkillSnapshot,
    };
});
export function loadAttemptExecutionRuntime() {
    return attemptExecutionRuntimeLoader.load();
}
export function loadAcpManagerRuntime() {
    return acpManagerRuntimeLoader.load();
}
export function loadAcpPolicyRuntime() {
    return acpPolicyRuntimeLoader.load();
}
export function loadAcpRuntimeErrorsRuntime() {
    return acpRuntimeErrorsRuntimeLoader.load();
}
export function loadAcpSessionIdentifiersRuntime() {
    return acpSessionIdentifiersRuntimeLoader.load();
}
export function loadDeliveryRuntime() {
    return deliveryRuntimeLoader.load();
}
export function loadSessionStoreRuntime() {
    return sessionStoreRuntimeLoader.load();
}
export function loadCliCompactionRuntime() {
    return cliCompactionRuntimeLoader.load();
}
export function loadAgentRunnerMemoryRuntime() {
    return agentRunnerMemoryRuntimeLoader.load();
}
export function loadTranscriptResolveRuntime() {
    return transcriptResolveRuntimeLoader.load();
}
export function loadTranscriptAppendRuntime() {
    return transcriptAppendRuntimeLoader.load();
}
export function loadExecDefaultsRuntime() {
    return execDefaultsRuntimeLoader.load();
}
export function loadSkillsRuntime() {
    return skillsRuntimeLoader.load();
}
export async function resolveAgentCommandDeps(deps) {
    if (deps) {
        return deps;
    }
    const { createDefaultDeps } = await cliDepsRuntimeLoader.load();
    return createDefaultDeps();
}
