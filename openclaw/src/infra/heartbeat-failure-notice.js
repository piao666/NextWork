import { emitHeartbeatEvent, resolveIndicatorType } from "./heartbeat-events.js";
/** Deliver a heartbeat failure notice without acknowledging the underlying work. */
export async function handleHeartbeatFailureNotice(params) {
    await params.restoreUpdatedAt();
    const finish = (channel, silent) => {
        emitHeartbeatEvent({
            status: "failed",
            reason: params.reason,
            preview: params.preview(params.normalized.text || params.previewText),
            durationMs: Date.now() - params.startedAt,
            channel,
            accountId: params.delivery.accountId,
            ...(silent === true ? { silent: true } : {}),
            indicatorType: params.useIndicator ? resolveIndicatorType("failed") : undefined,
        });
        return { status: "failed", reason: params.reason };
    };
    if (params.shouldSkipMain || params.delivery.channel === "none" || !params.delivery.to) {
        return finish(params.delivery.channel !== "none" ? params.delivery.channel : undefined, true);
    }
    if (!params.showAlerts) {
        return finish(params.delivery.channel, true);
    }
    let readiness;
    try {
        readiness = await params.checkReady?.();
    }
    catch (error) {
        params.onDeliveryError?.(error);
        return finish(params.delivery.channel, true);
    }
    if (readiness && !readiness.ok) {
        params.onChannelNotReady(readiness.reason);
        return finish(params.delivery.channel, true);
    }
    let deliveryStatus;
    try {
        deliveryStatus = await params.deliver?.();
    }
    catch (error) {
        params.onDeliveryError?.(error);
    }
    if (deliveryStatus === "sent") {
        await params.clearSatisfiedPendingFinalDelivery?.();
    }
    return finish(params.delivery.channel, deliveryStatus !== "sent" || params.normalized.silent === true);
}
