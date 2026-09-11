// Pure interruption-outcome mapping for cron runs; kept separate so the
// cancellation/timeout branches and their invariants are directly testable.
import { resolveCronDeliveryPlan } from "../delivery-plan.js";
export function withPrimaryWebhookTrace(params) {
    const plan = resolveCronDeliveryPlan(params.job);
    const intended = params.result.delivery?.intended ?? {
        to: plan.to,
        source: "explicit",
    };
    return {
        ...params.result,
        deliveryState: {
            status: params.delivered ? "delivered" : "not-delivered",
            delivered: params.delivered,
            error: params.error,
            deliverySuppressionReason: params.deliverySuppressionReason,
            failureNotification: { status: "not-requested" },
        },
        delivered: params.delivered,
        deliverySuppressionReason: params.deliverySuppressionReason,
        deliveryAttempted: params.deliverySuppressionReason === undefined,
        ...(params.error ? { deliveryError: params.error } : { deliveryError: undefined }),
        delivery: {
            ...params.result.delivery,
            intended,
            delivered: params.delivered,
            resolved: {
                to: plan.to,
                source: "explicit",
                ok: params.delivered,
                ...(params.error ? { error: params.error } : {}),
            },
        },
    };
}
export function withPrimaryWebhookInterruption(params) {
    // Mirror deliverPrimaryWebhook's unfired-trigger gate: a trigger that
    // evaluated false never requested delivery, so an interruption must not
    // downgrade its intentional non-outcome to a delivery failure.
    return resolveCronDeliveryPlan(params.job).mode === "webhook" &&
        params.result.triggerEval?.fired !== false
        ? withPrimaryWebhookTrace({ ...params, delivered: false })
        : params.result;
}
export function resolveInterruptedRunProgress(params) {
    if (params.progress.settledDeliveryResult) {
        return params.progress.settledDeliveryResult;
    }
    if (params.progress.completedCoreResult) {
        return withPrimaryWebhookInterruption({
            job: params.job,
            result: params.progress.completedCoreResult,
            error: params.error,
        });
    }
    return undefined;
}
