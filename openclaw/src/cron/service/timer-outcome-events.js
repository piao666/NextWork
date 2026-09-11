import { failureNotificationDeliveryFromJobState } from "./failure-alerts.js";
import { cronFailureNotificationEventContext, emit } from "./state.js";
import { tryFinishCronTaskRun } from "./task-runs.js";
function cronOutcomeEvent(job, result, runAtMs) {
    return {
        jobId: job.id,
        action: "finished",
        job,
        status: result.status,
        completionStatus: result.completionStatus,
        error: result.error,
        summary: result.summary,
        diagnostics: result.diagnostics,
        delivered: job.state.lastDelivered,
        deliveryStatus: job.state.lastDeliveryStatus,
        deliveryError: job.state.lastDeliveryError,
        deliverySuppressionReason: job.state.deliverySuppressionReason,
        failureNotificationDelivery: failureNotificationDeliveryFromJobState(job),
        delivery: result.delivery,
        sessionId: result.sessionId,
        sessionKey: result.sessionKey,
        runAtMs,
        durationMs: job.state.lastDurationMs,
        nextRunAtMs: job.state.nextRunAtMs,
        ...(result.triggerEval?.fired ? { triggerFired: true } : {}),
        model: result.model,
        provider: result.provider,
        usage: result.usage,
    };
}
export function recordCronOutcomeForJob(state, job, result) {
    const event = cronOutcomeEvent(job, result, result.startedAt);
    tryFinishCronTaskRun(state, {
        taskRunId: result.taskRunId,
        job,
        event,
        errorClassification: result.errorClassification,
        scriptResult: {
            scriptStateChanged: result.scriptStateChanged,
            scriptState: result.scriptState,
        },
        ...(result.triggerEval ? { triggerEval: result.triggerEval } : {}),
    });
}
export function emitCronOutcomeEventForJob(state, job, result) {
    emit(state, cronOutcomeEvent(job, result, result.startedAt), cronFailureNotificationEventContext(result.failureNotificationDetail));
}
