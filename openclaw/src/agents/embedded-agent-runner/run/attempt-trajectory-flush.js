import { runAgentCleanupStep } from "../../run-cleanup-timeout.js";
export async function flushEmbeddedAttemptTrajectoryRecorder(params) {
    await runAgentCleanupStep({
        runId: params.runId,
        sessionId: params.sessionId,
        step: "openclaw-trajectory-flush",
        log: params.log,
        env: params.env,
        timeoutMs: params.timeoutMs,
        getTimeoutDetails: () => params.trajectoryRecorder?.describeFlushState(),
        cleanup: async () => {
            await params.trajectoryRecorder?.flush();
        },
    });
}
