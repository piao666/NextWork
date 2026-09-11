import { promises as fs } from "node:fs";
import { isFastTestRuntimeEnv } from "../../../infra/env.js";
import { deleteSubagentSessionForCleanup } from "../registry/subagent-session-cleanup.js";
import { callSubagentGateway } from "./subagent-spawn-gateway.js";
const SUBAGENT_CONTROL_GATEWAY_TIMEOUT_MS = 60000;
function isMatchingAbortResponse(response, gatewayRunId) {
    if (!response || typeof response !== "object") {
        return false;
    }
    const result = response;
    return (result.aborted === true &&
        Array.isArray(result.runIds) &&
        result.runIds.some((runId) => runId === gatewayRunId));
}
export async function retrySubagentCleanup(attempt, options) {
    for (;;) {
        try {
            if (await attempt()) {
                return true;
            }
        }
        catch (error) {
            options?.onError?.(error);
        }
        if (options?.shouldRetry?.() === false) {
            return false;
        }
        await new Promise((resolve) => {
            const timer = setTimeout(resolve, isFastTestRuntimeEnv() ? 1 : 1000);
            timer.unref?.();
        });
    }
}
function requestProvisionalSessionCleanup(childSessionKey, options) {
    return deleteSubagentSessionForCleanup({
        ...options,
        childSessionKey,
        callGateway: options?.callGateway ?? callSubagentGateway,
        deleteTranscript: options?.deleteTranscript === true,
        timeoutMs: options?.timeoutMs ?? SUBAGENT_CONTROL_GATEWAY_TIMEOUT_MS,
    });
}
export async function cleanupProvisionalSession(childSessionKey, options) {
    return (await requestProvisionalSessionCleanup(childSessionKey, options)) === "deleted";
}
async function waitForProvisionalSessionDeletion(childSessionKey, options) {
    let deleted = false;
    await retrySubagentCleanup(async () => {
        const outcome = await requestProvisionalSessionCleanup(childSessionKey, options);
        deleted = outcome === "deleted";
        return outcome !== "failed";
    });
    return deleted;
}
export async function cleanupFailedSpawnBeforeAgentStart(params) {
    const { childSessionKey, attachmentAbsDir, waitForSessionDeletion, ...sessionCleanupOptions } = params;
    let attachmentsRemoved = true;
    if (attachmentAbsDir) {
        try {
            await fs.rm(attachmentAbsDir, { recursive: true, force: true });
        }
        catch {
            attachmentsRemoved = false;
        }
    }
    return {
        attachmentsRemoved,
        sessionDeleted: await (waitForSessionDeletion ? waitForProvisionalSessionDeletion : cleanupProvisionalSession)(childSessionKey, sessionCleanupOptions),
    };
}
export async function terminateAcceptedCollectorRun(params) {
    const call = params.callGateway ?? callSubagentGateway;
    const timeoutMs = params.timeoutMs ?? SUBAGENT_CONTROL_GATEWAY_TIMEOUT_MS;
    await retrySubagentCleanup(async () => {
        try {
            const response = await call({
                method: "chat.abort",
                params: { sessionKey: params.childSessionKey, runId: params.gatewayRunId },
                timeoutMs,
            });
            if (isMatchingAbortResponse(response, params.gatewayRunId)) {
                return true;
            }
        }
        catch {
            // Fall through to exact-session deletion.
        }
        const cleanup = await requestProvisionalSessionCleanup(params.childSessionKey, {
            deleteTranscript: true,
            expectedSessionId: params.expectedSessionId,
            expectedLifecycleRevision: params.expectedLifecycleRevision,
            callGateway: call,
            timeoutMs,
        });
        // A changed lifecycle proves the accepted run no longer owns this session.
        return cleanup !== "failed";
    });
}
