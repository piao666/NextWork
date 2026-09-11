import { retireSessionMcpRuntime } from "../../agents/agent-bundle-mcp-tools.js";
import { SESSION_LIFECYCLE_CHANGED_ERROR_REASON } from "../../config/sessions/lifecycle.js";
import { isCronSessionKey } from "../../routing/session-key.js";
import { createLazyImportLoader } from "../../shared/lazy-promise.js";
const gatewayCallRuntimeLoader = createLazyImportLoader(() => import("../../gateway/call.runtime.js"));
export async function cleanupCronRunSessionAfterRun(params) {
    if (!shouldDeleteCronRunSessionAfterRun(params)) {
        return "not-requested";
    }
    params.beforeDelete?.();
    try {
        const { callGateway } = await gatewayCallRuntimeLoader.load();
        const result = await callGateway({
            method: "sessions.delete",
            params: {
                key: params.agentSessionKey,
                deleteTranscript: true,
                emitLifecycleHooks: false,
                expectedSessionId: params.sessionId,
                expectedLifecycleRevision: params.lifecycleRevision,
                expectedSessionUpdatedAt: params.sessionUpdatedAt,
            },
            timeoutMs: 10000,
        });
        return result.deleted === true ? "deleted" : "changed";
    }
    catch (error) {
        if (isSessionChangedGatewayError(error)) {
            return "changed";
        }
        if (params.job.sessionTarget === "isolated") {
            await retireSessionMcpRuntime({
                sessionId: params.sessionId,
                reason: params.reason,
            });
            return "retired";
        }
        // Persistent custom targets survive transport failures. The caller may
        // restore delivery state with the same lifecycle revision as an atomic guard.
        return "survived";
    }
}
function shouldDeleteCronRunSessionAfterRun(params) {
    return params.job.deleteAfterRun === true && isCronSessionKey(params.agentSessionKey);
}
function isSessionChangedGatewayError(error) {
    if (!(error instanceof Error) || error.name !== "GatewayClientRequestError") {
        return false;
    }
    const requestError = error;
    const details = requestError.details;
    return (requestError.gatewayCode === "INVALID_REQUEST" &&
        typeof details === "object" &&
        details !== null &&
        details.reason === SESSION_LIFECYCLE_CHANGED_ERROR_REASON);
}
