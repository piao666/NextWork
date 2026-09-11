/**
 * Cleanup helper for subagent sessions. It deletes child session state through
 * the gateway and preserves lifecycle-hook behavior for session-mode spawns.
 */
import { SESSION_LIFECYCLE_CHANGED_ERROR_REASON } from "../../../config/sessions/lifecycle.js";
function isSessionLifecycleChangedGatewayError(error) {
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
/** Deletes a child subagent session and optionally emits session-mode lifecycle hooks. */
export async function deleteSubagentSessionForCleanup(params) {
    if (!params.expectedSessionId || !params.expectedLifecycleRevision) {
        return "failed";
    }
    try {
        await params.callGateway({
            method: "sessions.delete",
            params: {
                key: params.childSessionKey,
                deleteTranscript: params.deleteTranscript ?? true,
                emitLifecycleHooks: params.emitLifecycleHooks ?? params.spawnMode === "session",
                expectedSessionId: params.expectedSessionId,
                expectedLifecycleRevision: params.expectedLifecycleRevision,
            },
            timeoutMs: params.timeoutMs ?? 10000,
        });
        return "deleted";
    }
    catch (error) {
        if (isSessionLifecycleChangedGatewayError(error)) {
            return "changed";
        }
        params.onError?.(error);
        return "failed";
    }
}
