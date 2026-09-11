import { isRecord } from "@openclaw/normalization-core/record-coerce";
const REPLY_DISPATCH_DELIVERY_ERROR_CODE = "REPLY_DISPATCH_DELIVERY_ERROR";
export class ReplyDispatchDeliveryError extends Error {
    outcome;
    code = REPLY_DISPATCH_DELIVERY_ERROR_CODE;
    constructor(outcome) {
        super("queued reply delivery failed");
        this.outcome = outcome;
        this.name = "ReplyDispatchDeliveryError";
    }
}
export function isReplyDispatchDeliveryError(error) {
    return (isRecord(error) &&
        error.code === REPLY_DISPATCH_DELIVERY_ERROR_CODE &&
        (error.outcome === "delivered" ||
            error.outcome === "delivered-not-visible" ||
            error.outcome === "cancelled" ||
            error.outcome === "failed-before-deliver" ||
            error.outcome === "failed-deliver"));
}
export function isReplyDispatchProvenInvisible(outcome) {
    return outcome !== "delivered" && outcome !== "failed-deliver";
}
export function isExplicitlyNonVisibleDelivery(result) {
    return isRecord(result) && result.visibleReplySent === false;
}
export function createReplyDispatchSettledCounts() {
    return {
        delivered: 0,
        deliveredNotVisible: 0,
        cancelled: 0,
        failedBeforeSend: 0,
        failedAfterSend: 0,
    };
}
